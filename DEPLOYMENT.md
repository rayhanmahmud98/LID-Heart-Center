# LID Heart Center ERP — Deployment, Hosting Independence & Recovery Guide

This application is built on standard, portable technologies: **Node.js**, **Express**, **React 19 (Vite)**, **PostgreSQL**, and **Drizzle ORM**. There are **no Gmail, SMTP, or external email provider dependencies** and no vendor-locked runtime services.

> **Verification Note:** Until the application is deployed and tested against a live Render PostgreSQL or Hostinger VPS environment, do not treat either target as verified purely from automated mock tests.

---

## 1. Required Environment Variables

Configure these variables in your hosting platform's environment settings (or `.env` on a VPS). Never commit real secrets to Git.

| Variable | Purpose | Example |
| :--- | :--- | :--- |
| `APP_ENV` | Explicit runtime environment: `preview`, `development`, or `production` (`NODE_ENV=production` alone does not activate production mode; legacy `ERP_ENV_MODE=production` is still honored as production) | `production` |
| `NODE_ENV` | Enables static asset serving from `dist/` (build/runtime mode only) | `production` |
| `PORT` | HTTP listen port (bound to `0.0.0.0`) | `3000` (or platform-assigned) |
| `DATABASE_URL` | PostgreSQL connection string (mandatory when `APP_ENV=production`) | `postgresql://user:pass@host:5432/dbname?sslmode=require` |
| `SESSION_SECRET` | Min 32-char random hex for sessions and CSRF tokens | `openssl rand -hex 32` |
| `PROFILE_PHOTO_STORAGE_DIR` | Persistent filesystem directory for uploaded profile photos | `/var/data/lid-heart-center/profile-photos` |

### Environment Matrix
| Environment | `APP_ENV` | Storage Behavior |
| :--- | :--- | :--- |
| Google AI Studio Preview | `preview` (or unset on `ais-dev-*`/`ais-pre-*` preview URL without DB) | `Environment: PREVIEW` · `Storage: Temporary Preview Memory` (resets on restart; no PostgreSQL required) |
| Local Development | `development` (or unset locally without DB) | `Environment: DEVELOPMENT` · `Storage: Local Development Storage` (or `PostgreSQL Connected` when local DB is configured) |
| Render / Hostinger VPS | `production` | `Environment: PRODUCTION` · `Storage: PostgreSQL Connected` (mandatory; returns HTTP 503 and refuses memory fallback if missing/unreachable) |

### First-Run Super Admin Setup
Leave `MAIN_ADMIN_INITIAL_PASSWORD` unset on fresh installs. Opening the ERP displays the **First-Run Super Admin Setup** screen where the clinic owner enters:
1. Super Admin Email Address (normalized to lowercase)
2. Full Name (optional)
3. Strong Super Admin Password & Confirm Password (hashed with `scrypt`)

Once created inside a locked PostgreSQL transaction, the setup screen is **permanently locked**. No default password is ever created.

---

## 2. Authorized Server-Side Super Admin Password Recovery

Public email-based password recovery and unauthenticated reset endpoints are **intentionally disabled**.

If the clinic owner forgets the Super Admin password, an operator with authorized server/shell access to the production environment and PostgreSQL credentials must run:

```bash
npm run recover:super-admin -- --email owner@yourdomain.com --reason "Owner lockout recovery"
```

### What the recovery command enforces
1. Requires configured PostgreSQL environment variables (`DATABASE_URL` or `PG*`).
2. Reads the new password and confirmation securely from stdin (hidden prompt when interactive). **Refuses `--password` CLI flags** so passwords never appear in shell history or process lists.
3. Acquires a PostgreSQL transaction advisory lock and verifies that **exactly one** legitimate, active, already-claimed `SUPER_ADMIN` (`role = 'SUPER_ADMIN'` and `is_main_admin = TRUE`) exists.
4. Verifies `--email` matches the registered owner email (when provided).
5. Validates the strong password policy (min 8 chars, uppercase, lowercase, number).
6. Updates `password_hash` with `scrypt`, clears `must_change_password = false`, revokes **all** existing sessions in `user_sessions`, and appends immutable audit records (`SUPER_ADMIN_SERVER_RECOVERY` and `SESSION_REVOKED`).
7. Never logs or prints the plaintext password or hash.

**On Render:** Run the command from the Render Web Service **Shell** tab.  
**On Hostinger VPS:** Run it over SSH from `/opt/lid-heart-center-erp` as the service user.

### Staff Password Resets
Staff accounts do not have self-service password recovery. Authorized administrators reset staff passwords from **Administration** inside the ERP:
- `SUPER_ADMIN`: can reset `ADMIN`, `MANAGER`, `EMPLOYEE`.
- `ADMIN`: can reset `MANAGER`, `EMPLOYEE`.
- `MANAGER` / `EMPLOYEE`: no password reset permission.
- No user can reset their own password via the administrative reset endpoint.
- Every administrative reset revokes the user's active sessions and sets `must_change_password = true`, requiring them to set a new personal password on their next sign-in.

---

## 3. Current Deployment: Render Web Service + Render PostgreSQL

- **Build command:** `npm ci && npm run build`
- **Start command:** `npm start` (`tsx server.ts`)
- **Health check path:** `/api/health`
- **Database:** Attach Render PostgreSQL internal `DATABASE_URL` (append `?sslmode=require` if using external URL).
- **Persistent disk:** Mount a Render Persistent Disk (e.g., `/var/data/lid-heart-center`) and set `PROFILE_PHOTO_STORAGE_DIR=/var/data/lid-heart-center/profile-photos`.
- **Migrations:** On startup, `src/db/migrationRunner.ts` tracks applied migrations in `schema_migrations` and atomically applies only pending migrations (`0001`–`0004`). Existing users and audit history are preserved. Legacy unused tables from `0004` (`email_verification_otps`, `password_reset_tokens`) are left intact for migration checksum compatibility.

---

## 4. Future Migration to Hostinger VPS

This codebase is ready for deployment on a Linux VPS (e.g., Ubuntu 22.04/24.04 on Hostinger VPS). Note that Hostinger compatibility must be validated on the actual target server before switching DNS.

### A. Server Prerequisites
1. Install Node.js LTS (20 or 22), PostgreSQL 15+, Nginx, and Certbot.
2. Create a non-root service user (e.g., `liderp`) and persistent upload directory:
   ```bash
   sudo mkdir -p /var/data/lid-heart-center/profile-photos
   sudo chown -R liderp:liderp /var/data/lid-heart-center
   ```
3. Configure UFW firewall to allow only SSH (`22`), HTTP (`80`), and HTTPS (`443`). Keep PostgreSQL (`5432`) bound to `127.0.0.1` only.

### B. Export & Restore PostgreSQL Database
```bash
# 1. Backup from current PostgreSQL
pg_dump "$SOURCE_DATABASE_URL" --format=custom --no-owner --no-acl --file=lid_heart_erp.dump

# 2. Restore into target PostgreSQL on Hostinger VPS
createdb lid_heart_erp
pg_restore --dbname="$TARGET_DATABASE_URL" --no-owner --no-acl --clean --if-exists lid_heart_erp.dump
```
Verify row counts across `users`, `patients`, `payments`, `audit_logs`, and `schema_migrations`.

### C. Migrate Persistent Uploads
Copy `PROFILE_PHOTO_STORAGE_DIR` contents to `/var/data/lid-heart-center/profile-photos` on the VPS (`rsync` or `scp`) and match ownership to `liderp`.

### D. Configure & Run Application
1. Clone repository into `/opt/lid-heart-center-erp`.
2. Create `/opt/lid-heart-center-erp/.env` with `APP_ENV=production`, `NODE_ENV=production`, `PORT=3000`, `DATABASE_URL`, `SESSION_SECRET`, and `PROFILE_PHOTO_STORAGE_DIR`.
3. Install dependencies and build:
   ```bash
   npm ci && npm run build
   ```
4. Run under **systemd** or **PM2** (graceful `SIGTERM`/`SIGINT` shutdown closes HTTP and PostgreSQL pools cleanly). Example systemd unit:
   ```ini
   [Unit]
   Description=LID Heart Center ERP
   After=network.target postgresql.service

   [Service]
   Type=simple
   User=liderp
   WorkingDirectory=/opt/lid-heart-center-erp
   EnvironmentFile=/opt/lid-heart-center-erp/.env
   ExecStart=/usr/bin/npm start
   Restart=always
   RestartSec=5
   KillSignal=SIGTERM
   TimeoutStopSec=15

   [Install]
   WantedBy=multi-user.target
   ```

### E. Nginx Reverse Proxy + TLS
```nginx
server {
  server_name erp.yourdomain.com;

  client_max_body_size 8M;

  location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```
Enable HTTPS with Let's Encrypt:
```bash
sudo certbot --nginx -d erp.yourdomain.com
```

### F. Automated Backups
```bash
0 3 * * * pg_dump "$DATABASE_URL" --format=custom --no-owner --no-acl -f /var/backups/lid-erp/lid_erp_$(date +\%F).dump
```
Copy backups off-server to encrypted external storage and test restores periodically.
