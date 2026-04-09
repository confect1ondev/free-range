# Free Range

*A glorified replay attack because I'm tired of babysitting my phone to approve entry for deliveries and the building didn't respond to my request for a code that just opens the door...*

A lightweight Node.js web app that proxies the DoorBird cloud API behind
PIN-based authentication. Credentials stay on the server; users just
enter a numeric PIN.

<p align="center">
  <img src="screenshot.png" alt="Free Range UI: unlock screen with event log and admin panel" width="400">
</p>

## Features

- PIN-based multi-user authentication
- Admin panel for managing users and viewing the event log
- One-time PINs for temporary guest access
- Per-IP rate limiting on login and unlock
- Persistent event log (unlocks + failed logins)
- Security headers via helmet
- Installable as a PWA (add to home screen)
- Dark-mode UI optimized for mobile

## Quick start

```bash
git clone <repo> doorbird-proxy
cd doorbird-proxy
npm install
cp .env.example .env
nano .env          # fill in your values
node server.js     # or use pm2, see below
```

## Configuration

All config lives in `.env`:

| Variable | Required | Default | Description |
|---|---|---|---|
| `DOORBIRD_HOST` | yes | `apius03.doorbird.net` | DoorBird cloud relay host |
| `DOORBIRD_USER` | yes | — | DoorBird account username |
| `DOORBIRD_PASS` | yes | — | DoorBird account password |
| `ADMIN_PIN` | yes | — | Admin login PIN (manages users) |
| `ADMIN_NAME` | no | `Admin` | Admin display name |
| `PORT` | no | `3000` | Listen port |
| `RATE_LIMIT_MAX` | no | `3` | Max attempts per IP per window |
| `RATE_LIMIT_WINDOW` | no | `300` | Rate limit window in seconds |

**Finding your DoorBird credentials:**
Open the DoorBird app > tap the device > Preferences > Device Information.
The serial number is the numeric part of something like `12345678.doorbird.com`.

## User management

The admin (defined by `ADMIN_PIN` in `.env`) manages all other users
through the in-app admin panel. There are two types of users:

- **Permanent users**: standard accounts with a PIN and name
- **One-time PINs**: auto-deleted after a single successful login, ideal
  for guests, deliveries, or temporary access

Users are stored in a SQLite database at `data/users.db`. The admin PIN
is the only credential that lives in `.env`.

## Deployment with pm2

```bash
# install pm2 globally
npm install -g pm2

# start the app
pm2 start server.js --name free-range

# enable watch mode for development (auto-restart on file changes)
pm2 restart free-range --watch --ignore-watch="node_modules data .env"

# save process list and enable startup on boot
pm2 save
pm2 startup
```

## Reverse proxy (nginx)

```nginx
server {
    server_name door.yourdomain.com;

    location / {
        proxy_pass http://localhost:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection 'upgrade';
    }

    listen 80;
}
```

Then add HTTPS with Certbot:

```bash
sudo certbot --nginx -d door.yourdomain.com
```

The `X-Forwarded-For` header is required since the app uses `trust proxy` to
read the real client IP for rate limiting and failed login logging.

## API endpoints

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/api/login` | rate-limited | Authenticate with `{ pin }`, sets session cookie |
| `GET` | `/api/session` | — | Check if current session is valid |
| `POST` | `/api/logout` | — | Clear session cookie |
| `POST` | `/unlock` | session + rate-limited | Trigger door unlock via DoorBird API |
| `GET` | `/api/log` | session | Last 20 events (unlocks + failed logins) |
| `GET` | `/api/admin/users` | admin | List all users |
| `POST` | `/api/admin/users` | admin | Add user: `{ pin, name, one_time }` |
| `DELETE` | `/api/admin/users/:id` | admin | Remove a user |

## Security

**What's in place:**
- DoorBird credentials are server-side only, never exposed to the browser
- Session cookies: `HttpOnly`, `Secure`, `SameSite=Strict`
- Security headers via helmet (CSP, HSTS, X-Content-Type-Options, etc.)
- Per-IP rate limiting on login and unlock endpoints
- Server-side PIN validation (digits only, max 8 chars)
- Failed login attempts logged with client IP
- Request body size limited to 1 KB
- Static files isolated in `public/` (`.env` and `server.js` not servable)
- Admin endpoints require admin session (403 for non-admin users)
- One-time PINs are deleted from the database immediately after use

**Trade-offs:**
- PINs are stored as plaintext in SQLite. This is intentional so admins
  can view and share/reshare PINs with guests easily. Given the threat model, this is fine for now and is a convenience trade-off.
- Sessions and rate limits are in-memory (lost on server restart, better for testing)
- Session TTL is 7 days (again, for convenience)

For personal use behind HTTPS, this is a reasonable set of
trade-offs. For higher-security deployments, consider additional hardening such as shortening session TTL and using persistent storage for rate limit state.