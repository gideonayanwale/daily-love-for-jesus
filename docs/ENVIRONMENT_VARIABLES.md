# 🔐 Environment Variables & Secrets Reference Guide

This comprehensive reference document lists all environment variables, API keys, database connection strings, and secrets used across **Daily Love For Jesus** (Web, Backend, and Mobile).

---

## 📌 Quick Summary Table

| Variable Name | Required? | Exposure | Purpose / Description | Where to find it |
| :--- | :---: | :---: | :--- | :--- |
| `SUPABASE_URL` | **Yes** | Public/Server | Supabase project endpoint | [Supabase Dashboard](#1-supabase-configuration) &rarr; Settings &rarr; API |
| `VITE_SUPABASE_URL` | **Yes** | Client (Vite) | Frontend Supabase URL (same as above) | [Supabase Dashboard](#1-supabase-configuration) &rarr; Settings &rarr; API |
| `SUPABASE_ANON_KEY` | **Yes** | Public/Server | Client anonymous access key | [Supabase Dashboard](#1-supabase-configuration) &rarr; Settings &rarr; API |
| `VITE_SUPABASE_ANON_KEY` | **Yes** | Client (Vite) | Frontend Anon Key (same as above) | [Supabase Dashboard](#1-supabase-configuration) &rarr; Settings &rarr; API |
| `SUPABASE_SERVICE_ROLE_KEY` | **Yes** | **SECRET** (Server) | Admin access for sync & bypass RLS | [Supabase Dashboard](#1-supabase-configuration) &rarr; Settings &rarr; API |
| `DATABASE_URL` | **Yes** | **SECRET** (Server) | Supabase Postgres pooled connection | [Supabase Dashboard](#2-database-connection-strings) &rarr; Settings &rarr; Database |
| `NEON_DATABASE_URL` | **Yes** | **SECRET** (Server) | Neon Serverless Postgres connection | [Neon Console](#3-neon-serverless-postgresql) &rarr; Dashboard &rarr; Connection Details |
| `APP_SECRET` | Required in production | **SECRET** (Server) | High-entropy server secret for signing and keyed pseudonyms | Generate with `openssl rand -hex 32` |
| `TELEGRAM_BOT_TOKEN` | Optional | **SECRET** (Server) | Telegram bot token for devotional sync | [@BotFather on Telegram](#5-telegram-integration-optional) |
| `TELEGRAM_CHANNEL_ID` | Required for Telegram ingestion | Server | Exact Telegram channel ID (preferred) or @username | Channel info / Forward message |
| `TELEGRAM_WEBHOOK_SECRET` | Required in production for webhook ingestion | **SECRET** (Server) | Telegram webhook secret token checked before parsing updates | Generate a random 32-character URL-safe secret |
| `CLOUDINARY_CLOUD_NAME` | Required for Cloudinary media | Server config | Cloudinary cloud identifier; not a credential | Cloudinary Console → Product Environment |
| `CLOUDINARY_API_KEY` | Required for signed uploads | **SECRET** (Server) | Cloudinary API key used to sign uploads | Cloudinary Console → Settings → API Keys |
| `CLOUDINARY_API_SECRET` / `CLOUDINARY_URL` | Required for signed uploads | **SECRET** (Server) | API secret or full credential URL; never expose in browser/mobile bundles | Cloudinary Console → Settings → API Keys |
| `GATHERING_IDENTITY_ENCRYPTION_KEY` | Required to enable anonymous posting | **SECRET** (Backend only) | 32-byte base64 key for AES-256-GCM identity mapping; never expose to clients | Generate with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"` |
| `API_BIBLE_KEY` | Optional | **SECRET** (Server) | American Bible Society API Key | [scripture.api.bible](#6-bible-api-integration-optional) |

---

## 1. Supabase Configuration

### Where to obtain:
1. Log in to [Supabase Dashboard](https://supabase.com/dashboard).
2. Select your project (e.g. `daily-love-for-jesus`).
3. In the left sidebar, click the **Settings** gear icon &rarr; **API**.
4. You will see:
   - **Project URL**: Copy this value &rarr; paste into `SUPABASE_URL` and `VITE_SUPABASE_URL`.
   - **Project API Keys**:
     - `anon` / `public`: Copy this value &rarr; paste into `SUPABASE_ANON_KEY` and `VITE_SUPABASE_ANON_KEY`.
     - `service_role` / `secret`: Click "Reveal" and copy &rarr; paste into `SUPABASE_SERVICE_ROLE_KEY`.

> [!CAUTION]
> **Never** expose `SUPABASE_SERVICE_ROLE_KEY` in the frontend codebase, Git commits, or mobile bundles. It completely bypasses PostgreSQL Row-Level Security (RLS).

---

## 2. Database Connection Strings

### Supabase PostgreSQL (`DATABASE_URL`)
1. In your Supabase project dashboard, navigate to **Settings** &rarr; **Database**.
2. Scroll to the **Connection string** section.
3. Select the **Transaction Pooler** (recommended for serverless environments like Vercel and Neon sync):
   - Mode: `Transaction` (Port `6543`)
   - URI format:
     ```text
     postgresql://postgres.[YOUR-PROJECT-REF]:[YOUR-PASSWORD]@aws-0-[REGION].pooler.supabase.com:6543/postgres?sslmode=require
     ```
4. Replace `[YOUR-PASSWORD]` with your actual database database password.

---

## 3. Neon Serverless PostgreSQL (`NEON_DATABASE_URL`)

Neon provides ultra-fast cold starts and autoscaling serverless Postgres instances, serving as the primary fast data layer for the app.

### Where to obtain:
1. Log in to [Neon Console](https://console.neon.tech).
2. Create or select your project (e.g. `daily-love-for-jesus`).
3. On the project **Dashboard**, locate the **Connection Details** card.
4. Set the dropdown to **Pooled connection** or standard connection.
5. Copy the connection string:
   ```text
   postgresql://neondb_owner:[PASSWORD]@[HOST].neon.tech/neondb?sslmode=require
   ```
6. Set this as `NEON_DATABASE_URL` in your `.env` and Vercel Environment Variables.

---

## 4. Admin Access & Sync Control

- `APP_SECRET`: A high-entropy secret string used to protect admin endpoints such as `/api/sync/run`. Generate one locally:
  ```bash
  openssl rand -hex 32
  ```
- `ADMIN_USER_ID`: Required server-only Supabase Auth user UUID for the sole Super Admin. The verified Supabase Auth subject must match this exact value; never expose it to client bundles.
- `ADMIN_EMAIL`: Required server-only consistency pin. The verified Supabase Auth email must also match this address (case-insensitively). Email alone never grants a role.

---

## 5. Telegram Integration (Optional)

Used to ingest devotionals directly from church Telegram channels into the database.

1. Open Telegram and message **@BotFather**.
2. Run `/newbot`, follow prompts, and copy the HTTP API token &rarr; `TELEGRAM_BOT_TOKEN`.
3. Add the bot as an administrator to your target Telegram Channel with permission to read channel posts.
4. Set `TELEGRAM_CHANNEL_ID` to the channel's numeric ID (recommended; @username is supported).
5. Generate and set `TELEGRAM_WEBHOOK_SECRET` as a high-entropy secret. Configure Telegram's `setWebhook` method with the deployed `/api/telegram/webhook` URL and the `secret_token` value matching that environment variable.
6. The bot imports messages as unpublished drafts. An elevated administrator reviews and publishes them from Devotional Admin; only published devotionals appear in the public feed.

---

## 6. Bible API Integration (Optional)

The application includes built-in offline KJV and connects to the **Bolls Life API** by default without requiring an API key (completely free, covering 50+ languages).

If you wish to use the official American Bible Society collection:
1. Sign up at [scripture.api.bible](https://scripture.api.bible/signup).
2. Generate an API Key under your Developer Applications.
3. Paste the key into `API_BIBLE_KEY`.

---

## 7. Deployment provider responsibilities

- **Vercel is the canonical full-stack deployment.** Keep the repository-root `vercel.json` as the source of truth: it defines the frontend and backend services. Do not replace it with `app/vercel.json`, which is only for deploying the Vite app directory on its own.
- **Netlify is a secondary deployment target.** Its base directory is `app`; use `app/netlify.toml` for the Vite build and Hono function routing. Set server-only credentials in Netlify site environment variables, not in the Vite client bundle.
- **Cloudflare is a separate Worker target, not currently the public app host.** The root `wrangler.toml` is the canonical deployment config; build `app/dist/public` before deploying so the `ASSETS` binding is populated. Both Wrangler configs use the same compatibility date and explicitly enable `nodejs_compat_populate_process_env` because the Hono API reads configuration through `process.env`. The connected Worker currently serves a `Hello world` placeholder, so do not route production traffic to it until the repository Worker has been built, deployed as a separate preview, and smoke-tested. Cloudflare deployment credentials (`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`) are CI/deployment credentials, not browser variables; keep them in the deployment environment only.
- **Cloudinary stores media bytes.** Clients should upload directly to Cloudinary using short-lived server-signed upload parameters. Keep API secrets in server environments only; store only Cloudinary asset metadata and IDs in the application database.

## 7.1 Provider environment matrix

Keep these values consistent across the deployments that serve the application:

| Variable | Vercel | Netlify | Cloudflare Worker |
| :--- | :--- | :--- | :--- |
| `ADMIN_USER_ID` | Server environment variable | Server environment variable | Worker secret |
| `CLOUDINARY_CLOUD_NAME` | Server environment variable | Server environment variable | Worker variable/secret |
| `CLOUDINARY_API_KEY` | Server-only secret | Server-only secret | Worker secret |
| `CLOUDINARY_API_SECRET` | Server-only secret | Server-only secret | Worker secret |
| `CLOUDINARY_URL` | Optional server-only alternative | Optional server-only alternative | Optional Worker secret |

Do not create `VITE_ADMIN_USER_ID`, `VITE_ADMIN_EMAIL`, `VITE_CLOUDINARY_API_KEY`, or `VITE_CLOUDINARY_API_SECRET`. Browser bundles must never receive the Super Admin identity settings or Cloudinary API secret.

**Super Admin setup:** set `ADMIN_USER_ID` to the account's exact Supabase Auth **User UID** and `ADMIN_EMAIL` to the same account's Supabase Auth email in every server deployment. The verified Supabase Auth identity must match both values. A matching email alone never grants access. If either setting is missing or does not match, the account is treated as an ordinary user and cannot appoint Elevated Admins.

**Cloudinary setup:** copy the Cloud Name, API Key, and API Secret from Cloudinary Console → Settings → API Keys. The API Key and API Secret are required by the server to sign direct uploads. The ChatGPT Cloudinary connection can inspect/manage assets, but it does not automatically inject these credentials into Vercel, Netlify, or Cloudflare.

**Netlify access:** if the Netlify environment-variable API denies writes, add these values through Site configuration → Environment variables, then trigger a new deploy. The current connected Netlify integration denied environment-variable updates, so this part requires your dashboard action.

**Cloudflare deployment:** the connected Worker currently serves a placeholder rather than this repository's application. Do not point production traffic at it. Connect the GitHub repository to Workers Builds or deploy the repository's root `wrangler.toml` from a controlled build after the required Worker secrets are configured.

---

## 8. Configuring in Vercel

When deploying on Vercel:
1. Go to your project on the [Vercel Dashboard](https://vercel.com/dashboard).
2. Click **Settings** &rarr; **Environment Variables**.
3. Add each of the following variables for **Production**, **Preview**, and **Development**:
   - `SUPABASE_URL`
   - `VITE_SUPABASE_URL`
   - `SUPABASE_ANON_KEY`
   - `VITE_SUPABASE_ANON_KEY`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `DATABASE_URL`
   - `NEON_DATABASE_URL`
   - `APP_SECRET`
   - `ADMIN_USER_ID`
   - `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHANNEL_ID`, and `TELEGRAM_WEBHOOK_SECRET` when Telegram ingestion is enabled
   - `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` (or `CLOUDINARY_URL`) when signed Cloudinary uploads are enabled
4. Trigger a **Redeploy** (or push a commit to `main`).


## The Gathering identity encryption

Set `GATHERING_IDENTITY_ENCRYPTION_KEY` in the **backend runtime only**. Generate a 32-byte key encoded as base64:

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Do not prefix this variable with `VITE_` or `EXPO_PUBLIC_`, commit its value, or put it in a client-side environment file. The server uses AES-256-GCM for the account-to-thread-alias mapping and a separately derived keyed lookup index. Keep a secure backup of the key; rotating it requires re-encrypting existing identity mappings before replacing the old key. Anonymous posting remains disabled when the key is absent or invalid.
