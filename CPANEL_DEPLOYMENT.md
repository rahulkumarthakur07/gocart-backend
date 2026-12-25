# GoCart / YetiWize API — Prabhu Host cPanel deployment

This guide matches **this repository’s backend** (`gocart-backend`: Express 4, Prisma **6**, PostgreSQL, ESM).

| Item | Value |
|------|--------|
| Package name | `gocart-backend` |
| Express entry (routes & middleware) | `src/app.js` |
| Standalone HTTP server (`npm start`) | `src/index.js` |
| **cPanel / Passenger startup file** | **`app.js`** (project root) |
| Health check | `GET /api/health` |
| API base URL (intended) | `https://api.yetiwize.com` |

**Hosting context (YetiWize / Prabhu MCloud):**

- Server: `s17247.sgp1.stableserver.net` (`209.42.27.164`)
- PostgreSQL database: `yetiwize_mainDatabase`
- PostgreSQL user: `yetiwize_ubuntu_yetiwize`
- PostgreSQL port: `5432` (confirm in cPanel; remote access is usually **not** allowed)
- Prisma major version: **6** (`schema.prisma` uses `url` + `directUrl` — correct for Prisma 6, not Prisma 7)

---

## 1. Create the Node.js application in cPanel

1. Log in to **cPanel** on Prabhu Host.
2. Open **Setup Node.js App** (CloudLinux Node.js Selector / Passenger).
3. Click **Create Application**.

| Setting | Value |
|---------|--------|
| **Node.js version** | **20.x** LTS (minimum **18.18**) |
| **Application mode** | **Production** (`NODE_ENV=production`) |
| **Application root** | Directory containing this backend after upload, e.g. `yeti-backend` or `api` (must contain root `app.js`, `package.json`, `src/`, `prisma/`) |
| **Application URL** | `api.yetiwize.com` (create subdomain first if needed) |
| **Application startup file** | **`app.js`** |

> **Why `app.js`?** Passenger loads this file and waits for `http.Server#listen()`. Root `app.js` imports `src/app.js` and listens on `process.env.PORT` (or `'passenger'` if PORT is unset). Do not point the startup file at `src/index.js` (that would duplicate listen logic). Local `npm start` still uses `src/index.js` only.

4. Save the application (do not start until env and `npm install` are done).

Official reference: [Prabhu Host Node.js Application Setup Guide](https://portal.prabhuhost.com/knowledgebase/30/-Node.js-Application-Setup-Guide.html).

---

## 2. Upload backend files

Upload the **backend** folder contents (not the whole monorepo unless you only point the app root at `backend/`):

- `app.js`
- `package.json`, `package-lock.json`
- `src/`
- `prisma/` (including `prisma/migrations/`)
- `scripts/`

Do **not** upload `node_modules/` or `.env` from your laptop.

Use **File Manager** or **Git**/**SSH** if your plan includes it.

---

## 3. Install dependencies (cPanel npm environment)

In cPanel → your Node.js app → **Run NPM Install**, or open the app terminal:

```bash
cd ~/yeti-backend   # your application root
npm install --omit=dev
```

`postinstall` runs `prisma generate` automatically. **Always run `prisma generate` on the server** so the Prisma query engine matches the host OS (Linux/OpenSSL).

If the panel’s button fails, use the same Node version the app uses:

```bash
source /home/USERNAME/nodevenv/yeti-backend/20/bin/activate   # path shown in cPanel UI
npm install --omit=dev
```

(Exact `nodevenv` path is shown on the Setup Node.js App page.)

---

## 4. Environment variables

In **Setup Node.js App** → your application → **Environment variables**, add (see `.env.production.example`):

| Variable | Example / notes |
|----------|------------------|
| `NODE_ENV` | `production` (often set by Production mode) |
| `PORT` | Usually injected by cPanel/Passenger; leave empty unless support says otherwise |
| `DATABASE_URL` | `postgresql://yetiwize_ubuntu_yetiwize:YOUR_PASSWORD@localhost:5432/yetiwize_mainDatabase?schema=public` |
| `DIRECT_URL` | Same as `DATABASE_URL` |
| `JWT_SECRET` | Long random string (**required** — app throws on boot if missing) |
| `JWT_EXPIRES_IN` | `7d` (optional) |
| `CORS_ORIGIN` | `https://yetiwize.com,https://www.yetiwize.com` |
| `SMTP_ENCRYPTION_KEY` | Optional; defaults to `JWT_SECRET` for encrypted SMTP settings in DB |

**Database hostname:** use the host shown in cPanel **PostgreSQL Databases** (often `localhost`). Do not use your server’s public IP from outside the server.

Never put database passwords in the frontend or in git.

---

## 5. PostgreSQL connection (cPanel)

1. Confirm **PostgreSQL Databases** or **PostgreSQL Database Wizard** exists.
2. Database `yetiwize_mainDatabase` and user `yetiwize_ubuntu_yetiwize` must be linked with **ALL** privileges.
3. Build `DATABASE_URL` from cPanel’s connection details (user, database name, password, host, port **5432**).

Test from the app root (after `npm install`):

```bash
npm run db:check
```

---

## 6. Prisma Client and production migrations

**Do not run `prisma migrate dev` on production.**

From the application root:

```bash
npm run db:generate
npm run db:migrate:deploy
```

Do **not** run `npm run db:seed` on production. It deletes every row. A production wipe runs only from the **Reset production database** GitHub Action, started by hand, after typing `RESET`.

This repo ships an initial migration: `prisma/migrations/20251222120000_init/`.

**If the database already has tables** from an earlier `db push`, `migrate deploy` may fail with “already exists”. Ask Prabhu support or use a fresh database, or align with DBA before resolving migration history. Do not run destructive commands without a backup.

---

## 7. Start / restart the application

1. cPanel → **Setup Node.js App** → **Restart** (or **Stop** / **Start**).
2. Confirm the startup file is still **`app.js`**.

---

## 8. Test the API

```bash
curl -sS https://api.yetiwize.com/api/health
```

Expected when DB is connected:

```json
{"status":"ok","database":"connected"}
```

Also:

```bash
curl -sS https://api.yetiwize.com/
```

---

## 9. Logs

- cPanel → **Setup Node.js App** → your app → **Open log** / **Passenger log** (wording varies).
- Or **Metrics** / **Errors** in cPanel, or log files under your home directory as documented by Prabhu Host.

---

## 10. SSL and `api.yetiwize.com`

1. **Subdomains** → create `api` → document root can match the Node app mapping (follow Prabhu’s Node + subdomain docs).
2. **SSL/TLS Status** → run **AutoSSL** for `yetiwize.com` and `api.yetiwize.com`.
3. Ensure DNS for `api.yetiwize.com` points to `209.42.27.164` (or Prabhu’s advised A record).
4. Confirm nameservers with Prabhu support (do not assume example NS records).

---

## Deployment checklist

- [ ] **Setup Node.js App** is available on the account
- [ ] **PostgreSQL** wizard/databases are available (or external Postgres + allowlisted IP)
- [ ] Node.js app created: Production, Node 20, startup **`app.js`**, URL `api.yetiwize.com`
- [ ] Files uploaded; no `.env` secrets in git
- [ ] `npm install --omit=dev` succeeded; `prisma generate` ran on server
- [ ] `DATABASE_URL` / `DIRECT_URL` / `JWT_SECRET` / `CORS_ORIGIN` set in cPanel
- [ ] `npm run db:migrate:deploy` completed (or migration conflict resolved with support)
- [ ] Restart app; `GET /api/health` returns `ok`
- [ ] SSL active on `api.yetiwize.com`
- [ ] Frontend uses `NEXT_PUBLIC_API_URL=https://api.yetiwize.com`

---

## Local development (unchanged)

```bash
cp .env.example .env
npm install
npm run dev          # node --watch src/index.js
```

`npm start` runs `src/index.js` (binds port **4000** by default).

---

## Compatibility notes (shared cPanel)

| Topic | Status |
|-------|--------|
| Docker / PM2 / root | Not assumed; use cPanel Node.js + Passenger |
| Native `bcrypt` | Not used — **`bcryptjs`** (pure JS) |
| Prisma query engine | Must be generated **on the server** (`postinstall` / `db:generate`) |
| Outbound SMTP | Configure via Admin → SMTP in app, or Prabhu mail limits may apply |
| `prisma migrate dev` | Development only |
| Prisma 7 config file | Not required; project uses Prisma **6** |

---

## If Passenger cannot load ESM `export default`

Some older configurations expect CommonJS. Contact Prabhu support to confirm **ES modules** (`"type": "module"`) with Node 20. Alternative workaround (only if support recommends): use **`src/index.js`** as startup on hosts that run Node directly without Passenger export semantics — verify you do not get double-binding errors.

---

## Commands summary (run on server, app root)

```bash
npm install --omit=dev
npm run db:generate
npm run db:migrate:deploy
npm run db:check
```

Then **Restart** the Node.js application in cPanel.