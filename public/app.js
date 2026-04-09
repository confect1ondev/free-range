const MAX_PIN_LENGTH = 8;
let currentPin = "";
let userName = "";
let isAdmin = false;

// pin pad
function renderPinDots() {
  const display = document.getElementById("pin-display");
  display.innerHTML = "";
  for (let i = 0; i < MAX_PIN_LENGTH; i++) {
    const dot = document.createElement("div");
    dot.className = "pin-dot" + (i < currentPin.length ? " filled" : "");
    display.appendChild(dot);
  }
}

function pinPress(digit) {
  if (currentPin.length >= MAX_PIN_LENGTH) return;
  currentPin += digit;
  renderPinDots();
  document.getElementById("pin-feedback").textContent = "";
  document.getElementById("pin-feedback").className = "";
}

function pinClear() {
  currentPin = "";
  renderPinDots();
  document.getElementById("pin-feedback").textContent = "";
  document.getElementById("pin-feedback").className = "";
}

async function pinSubmit() {
  if (!currentPin) return;
  const fb = document.getElementById("pin-feedback");
  try {
    const res = await fetch("/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin: currentPin }),
    });
    const data = await res.json();
    if (res.ok) {
      userName = data.name;
      isAdmin = data.admin || false;
      showUnlockScreen();
    } else {
      fb.textContent = data.error || "Invalid PIN";
      fb.className = "err";
      document.getElementById("pin-display").classList.add("shake");
      setTimeout(() => document.getElementById("pin-display").classList.remove("shake"), 400);
      currentPin = "";
      renderPinDots();
    }
  } catch {
    fb.textContent = "Network error";
    fb.className = "err";
  }
}

// keyboard
document.addEventListener("keydown", (e) => {
  if (document.getElementById("pin-screen").classList.contains("hidden")) return;
  if (e.key >= "0" && e.key <= "9") pinPress(e.key);
  else if (e.key === "Backspace") {
    currentPin = currentPin.slice(0, -1);
    renderPinDots();
  }
  else if (e.key === "Enter") pinSubmit();
  else if (e.key === "Escape") pinClear();
});

// greeting
function getGreeting() {
  const h = new Date().getHours();
  if (h < 12) return "Good morning";
  if (h < 17) return "Good afternoon";
  return "Good evening";
}

// screen transitions
function showPinScreen() {
  document.getElementById("pin-screen").classList.remove("hidden");
  document.getElementById("unlock-screen").classList.add("hidden");
  document.getElementById("logout-btn").classList.add("hidden");
  document.getElementById("admin-panel").classList.add("hidden");
  isAdmin = false;
  currentPin = "";
  renderPinDots();
}

function showUnlockScreen() {
  document.getElementById("pin-screen").classList.add("hidden");
  document.getElementById("unlock-screen").classList.remove("hidden");
  document.getElementById("logout-btn").classList.remove("hidden");
  const g = document.getElementById("greeting");
  g.textContent = `${getGreeting()}, ${userName}`;
  g.classList.remove("hidden");
  loadLog();

  if (isAdmin) {
    document.getElementById("admin-panel").classList.remove("hidden");
    loadUsers();
  } else {
    document.getElementById("admin-panel").classList.add("hidden");
  }
}

// logout
async function logout() {
  await fetch("/api/logout", { method: "POST" });
  userName = "";
  isAdmin = false;
  showPinScreen();
}

// unlock
async function unlock() {
  const btn = document.getElementById("unlock-btn");
  const feedback = document.getElementById("feedback");

  btn.disabled = true;
  feedback.textContent = "";
  feedback.className = "";

  try {
    const res = await fetch("/unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
    });
    const data = await res.json();

    if (res.ok) {
      feedback.textContent = "\u2713 Door unlocked";
      feedback.className = "ok";
      loadLog();
      setTimeout(() => { feedback.textContent = ""; }, 3000);
    } else if (res.status === 401) {
      showPinScreen();
      return;
    } else {
      feedback.textContent = `\u2717 ${data.error ?? "Failed"}`;
      feedback.className = "err";
      if (res.status === 429) {
        const retryAfter = parseInt(res.headers.get("Retry-After") || "60", 10);
        let remaining = retryAfter;
        const countdown = setInterval(() => {
          remaining--;
          btn.querySelector("span").textContent = `Wait ${remaining}s`;
          if (remaining <= 0) {
            clearInterval(countdown);
            btn.querySelector("span").textContent = "Unlock";
            btn.disabled = false;
          }
        }, 1000);
        btn.querySelector("span").textContent = `Wait ${remaining}s`;
        return;
      }
    }
  } catch {
    feedback.textContent = "\u2717 Network error";
    feedback.className = "err";
  }

  btn.disabled = false;
}

// log
function formatEntry(e) {
  const li = document.createElement("li");
  const d = new Date(e.ts);
  const time = d.toLocaleString(undefined, {
    month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
  if (e.type === "failed_login" || e.name.startsWith("FAILED LOGIN")) {
    li.innerHTML = `<span class="time">${time}</span><span class="fail">failed login</span>`;
  } else {
    li.innerHTML = `<span class="time">${time}</span><span class="who">${e.name}</span> unlocked`;
  }
  return li;
}

async function loadLog() {
  try {
    const res = await fetch("/api/log");
    if (!res.ok) return;
    const { entries } = await res.json();
    const ul = document.getElementById("log-entries");
    ul.innerHTML = "";
    for (const e of entries) {
      ul.appendChild(formatEntry(e));
    }
  } catch { /* ignore */ }
}

// admin
async function loadUsers() {
  try {
    const res = await fetch("/api/admin/users");
    if (!res.ok) return;
    const { users } = await res.json();
    const ul = document.getElementById("user-list");
    ul.innerHTML = "";
    if (users.length === 0) {
      const li = document.createElement("li");
      li.textContent = "No users yet";
      li.style.justifyContent = "center";
      ul.appendChild(li);
      return;
    }
    for (const u of users) {
      const li = document.createElement("li");
      const info = document.createElement("div");
      info.className = "user-info";
      info.innerHTML = `<span class="user-name">${esc(u.name)}</span><span class="user-pin">${esc(u.pin)}</span>`;
      if (u.one_time) {
        const badge = document.createElement("span");
        badge.className = "user-badge";
        badge.textContent = "one-time";
        info.appendChild(badge);
      }
      li.appendChild(info);

      const del = document.createElement("button");
      del.className = "delete-btn";
      del.textContent = "\u2715";
      del.title = "Remove user";
      del.addEventListener("click", () => deleteUser(u.id));
      li.appendChild(del);

      ul.appendChild(li);
    }
  } catch { /* ignore */ }
}

async function addUser() {
  const nameInput = document.getElementById("new-name");
  const pinInput = document.getElementById("new-pin");
  const oneTimeInput = document.getElementById("new-onetime");
  const fb = document.getElementById("admin-feedback");

  const name = nameInput.value.trim();
  const pin = pinInput.value.trim();
  const one_time = oneTimeInput.checked;

  if (!name || !pin) {
    fb.textContent = "Name and PIN are required";
    fb.className = "err";
    return;
  }

  try {
    const res = await fetch("/api/admin/users", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ pin, name, one_time }),
    });
    const data = await res.json();
    if (res.ok) {
      fb.textContent = `Added ${data.name}`;
      fb.className = "ok";
      nameInput.value = "";
      pinInput.value = "";
      oneTimeInput.checked = false;
      loadUsers();
      setTimeout(() => { fb.textContent = ""; }, 3000);
    } else {
      fb.textContent = data.error;
      fb.className = "err";
    }
  } catch {
    fb.textContent = "Network error";
    fb.className = "err";
  }
}

async function deleteUser(id) {
  try {
    const res = await fetch(`/api/admin/users/${id}`, { method: "DELETE" });
    if (res.ok) loadUsers();
  } catch { /* ignore */ }
}

function esc(str) {
  const d = document.createElement("div");
  d.textContent = str;
  return d.innerHTML;
}

// wire up buttons
document.querySelectorAll(".pin-key[data-digit]").forEach((btn) => {
  btn.addEventListener("click", () => pinPress(btn.dataset.digit));
});
document.querySelector("[data-action=clear]").addEventListener("click", pinClear);
document.querySelector("[data-action=submit]").addEventListener("click", pinSubmit);
document.getElementById("unlock-btn").addEventListener("click", unlock);
document.getElementById("logout-btn").addEventListener("click", logout);
document.getElementById("refresh-log-btn").addEventListener("click", loadLog);
document.getElementById("add-user-btn").addEventListener("click", addUser);

// check if already logged in
(async () => {
  try {
    const res = await fetch("/api/session");
    if (res.ok) {
      const data = await res.json();
      userName = data.name;
      isAdmin = data.admin || false;
      showUnlockScreen();
    } else {
      showPinScreen();
    }
  } catch {
    showPinScreen();
  }
})();
