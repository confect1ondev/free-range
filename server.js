import "dotenv/config";
import express from "express";
import helmet from "helmet";
import fetch from "node-fetch";
import crypto from "crypto";
import Database from "better-sqlite3";
import { fileURLToPath } from "url";
import { dirname, join } from "path";
import { appendFile, mkdir, readFile } from "fs/promises";

const __dirname = dirname(fileURLToPath(import.meta.url));
const app = express();
app.set("trust proxy", 1);
app.use(helmet());
app.use(express.json({ limit: "1kb" }));
app.use(express.static(join(__dirname, "public")));

const {
  DOORBIRD_HOST = "apius03.doorbird.net",
  DOORBIRD_USER,
  DOORBIRD_PASS,
  PORT = 3000,
  RATE_LIMIT_MAX = "3",
  RATE_LIMIT_WINDOW = "300",
  ADMIN_PIN,
  ADMIN_NAME = "Admin",
} = process.env;

if (!ADMIN_PIN) {
  console.error("ADMIN_PIN is required in .env");
  process.exit(1);
}

// --- db setup ---
const DATA_DIR = join(__dirname, "data");
await mkdir(DATA_DIR, { recursive: true });

const db = new Database(join(DATA_DIR, "users.db"));
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    pin TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    one_time INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )
`);

// sessions (in-memory, wiped on restart)
const sessions = new Map(); // token → { name, admin, expiresAt }
const SESSION_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 1 week

function createSession(name, { admin = false, oneTime = false } = {}) {
  const token = crypto.randomBytes(32).toString("hex");
  sessions.set(token, { name, admin, oneTime, expiresAt: Date.now() + SESSION_MAX_AGE });
  return token;
}

function getSession(req) {
  const cookie = req.headers.cookie || "";
  const match = cookie.match(/(?:^|;\s*)session=([^;]+)/);
  if (!match) return null;
  const token = match[1];
  const sess = sessions.get(token);
  if (!sess) return null;
  if (Date.now() > sess.expiresAt) {
    sessions.delete(token);
    return null;
  }
  return sess;
}

setInterval(() => {
  const now = Date.now();
  for (const [tok, s] of sessions) {
    if (now > s.expiresAt) sessions.delete(tok);
  }
}, 30 * 60 * 1000).unref();

// unlock log
const LOG_PATH = join(DATA_DIR, "unlock.log");

async function logEvent(type, detail) {
  const ts = new Date().toISOString();
  const label = type === "unlock" ? detail : `FAILED LOGIN (${detail})`;
  const line = `${ts}  ${label}\n`;
  await appendFile(LOG_PATH, line).catch(err =>
    console.error("Failed to write log:", err.message)
  );
  console.log(`[${ts}] ${label}`);
}

async function logUnlock(name) { return logEvent("unlock", name); }

// rate limiting
const rateMap = new Map();
const rlMax = parseInt(RATE_LIMIT_MAX, 10);
const rlWindow = parseInt(RATE_LIMIT_WINDOW, 10) * 1000;

function rateLimit(req, res, next) {
  const ip = req.ip;
  const now = Date.now();
  let entry = rateMap.get(ip);

  if (!entry || now >= entry.resetAt) {
    entry = { count: 0, resetAt: now + rlWindow };
    rateMap.set(ip, entry);
  }

  entry.count++;

  const remaining = Math.max(0, rlMax - entry.count);
  res.set("X-RateLimit-Limit", String(rlMax));
  res.set("X-RateLimit-Remaining", String(remaining));
  res.set("X-RateLimit-Reset", String(Math.ceil(entry.resetAt / 1000)));

  if (entry.count > rlMax) {
    const retryAfter = Math.ceil((entry.resetAt - now) / 1000);
    res.set("Retry-After", String(retryAfter));
    return res.status(429).json({
      error: `Too many attempts — try again in ${retryAfter}s`,
    });
  }

  next();
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of rateMap) {
    if (now >= entry.resetAt) rateMap.delete(ip);
  }
}, 5 * 60 * 1000).unref();

const MAX_PIN_LENGTH = 8;

// login
app.post("/api/login", rateLimit, (req, res) => {
  const { pin } = req.body ?? {};
  if (typeof pin !== "string" || pin.length === 0 || pin.length > MAX_PIN_LENGTH || !/^\d+$/.test(pin)) {
    logEvent("failed_login", req.ip);
    return res.status(401).json({ error: "Invalid PIN" });
  }

  // check admin PIN
  if (pin === ADMIN_PIN) {
    const token = createSession(ADMIN_NAME, { admin: true });
    res.setHeader(
      "Set-Cookie",
      `session=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.floor(SESSION_MAX_AGE / 1000)}`
    );
    return res.json({ name: ADMIN_NAME, admin: true });
  }

  // check database
  const user = db.prepare("SELECT id, name, one_time FROM users WHERE pin = ?").get(pin);
  if (!user) {
    logEvent("failed_login", req.ip);
    return res.status(401).json({ error: "Invalid PIN" });
  }

  if (user.one_time) {
    db.prepare("DELETE FROM users WHERE id = ?").run(user.id);
  }

  const token = createSession(user.name, { oneTime: !!user.one_time });
  res.setHeader(
    "Set-Cookie",
    `session=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${Math.floor(SESSION_MAX_AGE / 1000)}`
  );
  res.json({ name: user.name });
});

// session check
app.get("/api/session", (req, res) => {
  const sess = getSession(req);
  if (!sess) return res.status(401).json({ error: "No session" });
  res.json({ name: sess.name, admin: sess.admin || false });
});

// logout
app.post("/api/logout", (req, res) => {
  const cookie = req.headers.cookie || "";
  const match = cookie.match(/(?:^|;\s*)session=([^;]+)/);
  if (match) sessions.delete(match[1]);
  res.setHeader("Set-Cookie", "session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0");
  res.json({ ok: true });
});

// auth middleware
function requireSession(req, res, next) {
  const sess = getSession(req);
  if (!sess) return res.status(401).json({ error: "Not authenticated" });
  req.userName = sess.name;
  req.isAdmin = sess.admin || false;
  next();
}

function requireAdmin(req, res, next) {
  const sess = getSession(req);
  if (!sess) return res.status(401).json({ error: "Not authenticated" });
  if (!sess.admin) return res.status(403).json({ error: "Admin access required" });
  req.userName = sess.name;
  req.isAdmin = true;
  next();
}

// unlock
app.post("/unlock", rateLimit, requireSession, async (req, res) => {
  if (!DOORBIRD_USER || !DOORBIRD_PASS) {
    return res.status(500).json({ error: "Server not configured — check env vars" });
  }

  const url = `https://${DOORBIRD_HOST}/intercom/proxy/local/Doorcom/door.cgi?r=1`;
  const credentials = Buffer.from(`${DOORBIRD_USER}:${DOORBIRD_PASS}`).toString("base64");

  try {
    const response = await fetch(url, {
      headers: { Authorization: `Basic ${credentials}` },
    });

    if (!response.ok) {
      const text = await response.text();
      console.error("DoorBird error:", response.status, text);
      return res.status(502).json({ error: `DoorBird returned ${response.status}` });
    }

    await logUnlock(req.userName);

    // one-time users get a single unlock, then their session is destroyed
    const sess = getSession(req);
    if (sess && sess.oneTime) {
      const cookie = req.headers.cookie || "";
      const match = cookie.match(/(?:^|;\s*)session=([^;]+)/);
      if (match) sessions.delete(match[1]);
      res.setHeader("Set-Cookie", "session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0");
    }

    res.json({ ok: true });
  } catch (err) {
    console.error("Fetch error:", err.message);
    res.status(500).json({ error: "Could not reach DoorBird" });
  }
});

// log endpoint
app.get("/api/log", requireSession, async (req, res) => {
  try {
    const data = await readFile(LOG_PATH, "utf-8").catch(() => "");
    const lines = data.trim().split("\n").filter(Boolean).slice(-20).reverse();
    const entries = lines.map(line => {
      const ts = line.slice(0, 24);
      const raw = line.slice(26).trim();
      if (raw.startsWith("FAILED LOGIN")) {
        return { ts, name: "failed login", type: "failed_login" };
      }
      return { ts, name: raw };
    });
    res.json({ entries });
  } catch {
    res.json({ entries: [] });
  }
});

// admin routes
app.get("/api/admin/users", requireAdmin, (req, res) => {
  const users = db.prepare("SELECT id, pin, name, one_time, created_at FROM users ORDER BY one_time, name").all();
  res.json({ users });
});

app.post("/api/admin/users", requireAdmin, (req, res) => {
  const { pin, name, one_time } = req.body ?? {};

  if (typeof pin !== "string" || !/^\d{1,8}$/.test(pin)) {
    return res.status(400).json({ error: "PIN must be 1-8 digits" });
  }
  if (typeof name !== "string" || name.trim().length === 0 || name.length > 50) {
    return res.status(400).json({ error: "Name is required (max 50 chars)" });
  }
  if (pin === ADMIN_PIN) {
    return res.status(400).json({ error: "PIN conflicts with admin PIN" });
  }

  try {
    const result = db.prepare("INSERT INTO users (pin, name, one_time) VALUES (?, ?, ?)").run(
      pin, name.trim(), one_time ? 1 : 0
    );
    res.json({ id: result.lastInsertRowid, pin, name: name.trim(), one_time: !!one_time });
  } catch (err) {
    if (err.code === "SQLITE_CONSTRAINT_UNIQUE") {
      return res.status(409).json({ error: "PIN already in use" });
    }
    throw err;
  }
});

app.delete("/api/admin/users/:id", requireAdmin, (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (isNaN(id)) return res.status(400).json({ error: "Invalid ID" });
  const result = db.prepare("DELETE FROM users WHERE id = ?").run(id);
  if (result.changes === 0) return res.status(404).json({ error: "User not found" });
  res.json({ ok: true });
});

app.listen(PORT, () => console.log(`Listening on :${PORT}`));
