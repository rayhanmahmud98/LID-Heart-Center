# LID Heart Center — Clinic ERP & Management System

**Clinic:** LID Heart Center, Nawab Sirajuddaula Road, Chattogram, Bangladesh  
**Therapy Focus:** Non-Invasive 35-Session EECP Therapy · Currency: `BDT (৳)` · Timezone: `Asia/Dhaka`

## Technology Stack

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS v4, React Router, Recharts, Lucide Icons, `date-fns`
- **Backend:** Node.js, Express (`server.ts`), Zod validation, `scrypt` password hashing, HMAC-SHA256 bearer sessions
- **Database:** PostgreSQL (`pg`, Drizzle ORM schema in `src/db/schema.ts`, SQL migration in `src/db/migrations/0001_initial_schema.sql`)

## Environment Setup

Copy `.env.example` to `.env` and configure PostgreSQL and runtime secrets:

- `SQL_HOST`, `SQL_PORT`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `SQL_SSL`
- `SESSION_SECRET`: secret key for HMAC session tokens
- `MAIN_ADMIN_INITIAL_PASSWORD`: optional owner bootstrap password (otherwise claimed once in the login UI)
- `ERP_ENV_MODE`: `demo` or `production` (Demo Quick Sign-In and Reset Demo Data are disabled in `production`)

### Database Schema Migration

Apply the normalized PostgreSQL schema (tables, check constraints, partial unique indexes, immutable audit triggers, and Main Admin protection triggers):

```bash
psql "$DATABASE_URL" -f src/db/migrations/0001_initial_schema.sql
# or push Drizzle schema:
npm run db:push
```

> **Preview Sandbox Disclosure:** If `SQL_HOST` / `SQL_USER` / `SQL_PASSWORD` / `SQL_DB_NAME` are not configured in the current container, the backend starts in **Preview Sandbox Mode** (`MemoryPreviewRepository`) and discloses that status in the UI banner and `/api/health`.

## Commands

- `npm run dev` — Starts Express + Vite middleware server on port `3000`
- `npm run build` — Compiles production client bundle (`dist/`)
- `npm run lint` — Runs TypeScript type-checking (`tsc --noEmit`)
- `npm test` — Runs unit and transactional workflow tests (`tsx --test`)

## Security & Accounting Notes

- Auth tokens live strictly in React/JS memory (never `localStorage`).
- Monetary calculations use integer `paisa` arithmetic (`1 BDT = 100 paisa`).
- Only `Verified` payments, `Verified` refunds, and `Approved` expenses affect net balances and cash-basis reports.
- `audit_logs` is append-only; Main Admin (`is_main_admin = true`) cannot be deleted, suspended, demoted, or stripped of permissions.
