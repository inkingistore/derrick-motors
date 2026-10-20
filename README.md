# DERRICK Motors - AI Car Dealership

A modern electric-vehicle dealership website for DERRICK Motors in Rwanda, with an **AI sales assistant**, vehicle listing tools, charging-station information, and vehicle-specific payment options. The dealership focuses on battery-electric vehicles (BEVs) and displays prices in Rwandan Francs (RWF). Payment options may include Cash, Tunga Taxi (10% deposit), Tunga Iyawe (20% deposit), and Without Bank direct installments only when enabled for the specific vehicle. Final terms and approval must be confirmed in writing.

Built with Node.js, Express, and vanilla HTML/CSS/JS. The AI assistant speaks Kinyarwanda, French and English, and can search cars, calculate installment plans, and save customer leads directly from the website chat widget.

## Tech Stack

- **Backend:** Node.js + Express (Helmet security, gzip compression, CORS, morgan logging, sessions, uploads)
- **AI provider:** Google Gemini (free tier) by default, switchable to OpenAI
- **Storage:** SQLite locally (`data/db.sqlite`) and PostgreSQL via Supabase in production — one schema shared by both, selected automatically by `DATABASE_URL`
- **Sessions:** file-backed locally, Postgres-backed (`connect-pg-simple`) on Vercel so admin logins survive cold starts
- **Images:** Supabase Storage in production; local `public/images/` in development
- **Charging sync:** Vercel Cron endpoint (`/api/cron/charging`) replaces the in-process timer
- **Frontend:** HTML5, CSS3 (custom light design system), Vanilla JavaScript
- **Scraping:** Cheerio + JSON-LD extraction (domain-generic, no per-site config)

## Features

- **AI chat widget** (bottom-right) — 24/7 Kinyarwanda/French/English sales assistant
  - Searches your live inventory (`search_cars`)
  - Computes installment/ideni plans (`loan_plan`)
  - Saves test-drive and call-back leads (`save_lead`)
- **Car listing scraper** — paste any car-listing URL in the admin panel, preview cars, import them into stock
  - JSON-LD (Product/Vehicle schema) → HTML card patterns → detail-page follow
  - Extracts name, year, price (RWF/Fr/$, incl. `RF 29,500,000` and `11M RWF`), mileage, fuel, transmission, image
- **AI enrichment** — one click fills in Kinyarwanda descriptions, keywords, fuel/transmission/category for each car
- **Admin panel** with scraper, AI enrichment and saved-leads views
- **Public lead form** that saves test-drive requests directly (no AI key needed)

## Getting Started

### Install & Run Locally

```bash
# 1. Install dependencies
npm install

# 2. Create your config (add real passwords and your AI key!)
copy .env.example .env

# 3. Start the server
npm start

# or for development with auto-reload
npm run dev
```

Then open:
- **Website:** http://localhost:3000
- **Admin panel:** http://localhost:3000/admin

### Environment Variables

```bash
PORT=3000
ADMIN_PASSWORD=your_secret_admin_password
SESSION_SECRET=another_long_random_string

# AI brain
AI_PROVIDER=gemini            # "gemini" (free) or "openai"
GEMINI_API_KEY=PASTE_KEY_HERE # free key from https://aistudio.google.com/apikey
OPENAI_API_KEY=               # only if AI_PROVIDER=openai

# Business details (used by the AI agent)
BUSINESS_NAME=DERRICK Motors
BUSINESS_PHONE=+250 796 882 681
BUSINESS_ADDRESS=Kigali, Rwanda

# Loan / ideni payment plan
DOWN_PAYMENT_PERCENT=30
LOAN_MONTHS_MIN=3
LOAN_MONTHS_MAX=6
```

## Using the Admin Panel

1. Open `/admin` and sign in with the password from `.env`.
2. **Add / Edit / Delete cars** — name, category, price in RWF, photo, location, etc.
3. **Car Listing Scraper** — paste a URL (e.g. a marketplace listing page), click **Scan**, tick the cars you want, then **Import Selected**.
4. **Enrich with AI** — after importing (or on the whole stock) click the enrich buttons to write descriptions and fill in missing specs.
5. **Saved Leads** — customers who asked for a test drive or callback appear here.

## API

| **Endpoint**            | Method | Auth  | Description                                    |
|-------------------------|--------|-------|------------------------------------------------|
| `/api/health`           | GET    | no    | Health check for uptime monitors               |
| `/api/cars`             | GET    | no    | List all cars                                  |
| `/api/cars`             | POST   | admin | Add a car                                      |
| `/api/cars/:id`         | PUT    | admin | Update a car                                   |
| `/api/cars/:id`         | DELETE | admin | Delete a car                                   |
| `/api/chat`             | POST   | no    | AI chat (streamed replies w/ tool calls)       |
| `/api/leads`            | GET    | admin | List saved customer leads                      |
| `/api/leads`            | POST   | no    | Save a lead from the contact form              |
| `/api/scrape/scan`      | POST   | admin | Scan a listing URL and return candidate cars   |
| `/api/scrape/import`    | POST   | admin | Import scanned cars into stock                 |
| `/api/ai/enrich`        | POST   | admin | AI-enrich cars (all, or by ids)                |
| `/api/admin/login`      | POST   | no    | Sign in (password from `.env`)                 |
| `/api/admin/logout`     | POST   | admin | Sign out                                       |
| `/api/admin/me`         | GET    | no    | Check session status                           |
| `/api/admin/upload`     | POST   | admin | Upload a car photo (multipart)                 |

### Scraper notes

Many big marketplaces (cars.co.za, jiji, carmudi) block automated traffic with 403/bot checks, so the scraper is best used with sites that serve static HTML — e.g. `https://cars.rw.cari.africa/cars/car-sale`. Listing pages that embed JSON-LD (Shopify stores, schema-marked marketplaces) work best. The price parser handles `RF 29,500,000`, `RWF`, `KSh`, `$` (approx USD→RWF), and shorthand like `11M RWF`.

### EV catalogue discovery

The admin panel has an **EV Catalogue Discovery** card that finds battery-electric vehicles on configured sources (Chinese sites, manufacturer sites, authorized partner feeds) and imports them as drafts. Two things are deliberately never automated: the retail price and publishing. A discovery is only visible to customers after an administrator sets a price and presses Publish, which copies it into the ordinary `cars` inventory.

Sources ship switched **off** and are enabled one at a time from the Sources tab; each carries an access note explaining what is and is not permitted for that site. See [docs/DISCOVERY.md](docs/DISCOVERY.md) for source configuration, the draft-to-published workflow, the API reference, and the deployment and compliance notes.

## AI WhatsApp Assistant (Meta Cloud API)

The website's AI concierge also runs over WhatsApp — customers message your number and get the same car search, ideni calculator and lead capture, in Kinyarwanda/French/English.

### Setup

1. **Meta setup** (their dashboard, one-time):
   - Go to [developers.facebook.com](https://developers.facebook.com) → create an app → add **WhatsApp** product → **Get started**.
   - Grab a **test number** (or connect/pair your business number `+250796882681` once ready). Copy the **Phone number ID**.
   - Generate a **token** with `whatsapp_business_messaging` permission (recommended: a permanent system-user token).
   - In `.env` set `WA_PHONE_NUMBER_ID`, `WA_ACCESS_TOKEN`, and invent a secret `WA_VERIFY_TOKEN`.

2. **Make the server reachable**: Meta calls `GET /` + `POST /` on your webhook, so the app must be on a public HTTPS domain (`https://YOUR-DOMAIN`), not localhost. Deploy, or tunnel via ngrok/cloudflared locally.

3. **Register the webhook**:
   - In Meta → WhatsApp → Configuration → Webhook: URL `https://YOUR-DOMAIN/api/whatsapp/webhook`, verify token = `WA_VERIFY_TOKEN`.
   - Subscribe to the **`messages`** field.
   - Meta will hit the GET endpoint; it replies with your challenge string and the webhook becomes active.
   - Check readiness: `GET https://YOUR-DOMAIN/api/whatsapp/status` → `{"configured": true}`.

4. **AI brain**: the same `GEMINI_API_KEY` / `OPENAI_API_KEY` used by the website widget powers WhatsApp. If the widget replies, the assistant will too.

### How it works

- Incoming WhatsApp text → `POST /api/whatsapp/webhook` → `agentReply()` (same tools: `search_cars`, `loan_plan`, `save_lead`) → free-form text reply sent back. Replies stay inside the 24-hour customer-service window, which allows free text.
- Conversation memory is per customer (last 40 messages), kept in memory and reset on server restart.
- When a lead is saved without a phone, the customer's WhatsApp number is filled in automatically.
- `WA_API_VERSION` defaults to `v21.0`; bump to a currently supported Graph API version if Meta stops accepting it.

## Project Structure

```
Derrick Motors/
├── public/               # Static site (served at root)
│   ├── index.html        # Landing page
│   ├── css/style.css
│   ├── js/main.js
│   ├── js/charging.js    # Charging map + station list
│   ├── widget.js         # AI chat widget (bottom-right)
│   ├── admin/            # Admin panel (login + cars + AI tools)
│   └── images/cars/      # Local uploads (development only)
├── data/db.sqlite        # Local SQLite database (never modify manually)
├── api/index.js          # Vercel serverless entry
├── src/
│   ├── app.ts            # Express app (helmet, sessions, routes)
│   ├── config.ts         # All environment config in one place
│   ├── db/               # SQLite + Postgres drivers, schema, repositories
│   ├── routes/           # /api handlers including /api/cron/charging
│   ├── services/         # AI agent, scraper, enrichment, charging sync
│   ├── lib/              # storage, sessions, rate limiting, paths
│   └── tests/            # Vitest suite (11 files, 123 tests)
├── scripts/
│   └── seed-supabase.ts  # SQLite → Supabase export + image upload
├── vercel.json           # Build, rewrite, function config, crons
├── package.json
├── .env                  # local config (not committed)
└── .env.example
```

## Tests

```bash
npm test          # vitest suite — 11 files / 123 tests (src/tests/**/*.test.ts)
npm run typecheck # tsc --noEmit
```

## Deployment (Vercel + Supabase)

Vercel serverless functions have no persistent filesystem, so production runs
against **Supabase** (PostgreSQL + Storage + Postgres-backed sessions) while
local development keeps using the SQLite file untouched.

### 1. Create the Supabase project

1. Sign up at [supabase.com](https://supabase.com) → **New project** (any region
   near your users; the free tier is enough to start).
2. Under **SQL Editor** you can later paste `supabase-seed.sql` to import data —
   but the tables are also created automatically by the app on first use, so
   nothing has to be done by hand.

### 2. Gather credentials

| Variable | Where to find it |
|---|---|
| `SUPABASE_URL` | Project Settings → API → Project URL (`https://<ref>.supabase.co`) |
| `SUPABASE_SERVICE_ROLE_KEY` | Project Settings → API → `service_role` key (**server secret**, never ship it to a browser) |
| `SUPABASE_DB_URL` | Project Settings → Database → Connection string. Use the **Transaction pooler** for serverless (port 6543). If the password contains special characters, replace them with URL-encoded equivalents (`@`→`%40`, `#`→`%23`) |
| `CRON_SECRET` | Any long random string; Vercel sends it as a Bearer token when it invokes the cron |

### 3. Create the storage buckets

Storage → **New bucket** twice: `cars` (private? no — **public**, since the
website loads photos straight from the CDN URL) and `hero`. Bucket names are
hard-coded, do not rename them.

### 4. Set Vercel environment variables

In the Vercel project → **Settings → Environment Variables** add **all** of:

```
NODE_ENV=production
ADMIN_PASSWORD=<strong password>
SESSION_SECRET=<long random string>
SUPABASE_URL=...
SUPABASE_SERVICE_ROLE_KEY=...
SUPABASE_DB_URL=...              (or DATABASE_URL)
CRON_SECRET=...
GEMINI_API_KEY=...               (or OPENAI_API_KEY + AI_PROVIDER=openai)
CHARGING_OCM_API_KEY=...         (only if you want the charging map)
MAPBOX_TOKEN=...                 (only if you want a map; restrict to your domain)
CORS_ORIGINS=                    (optional; blank = same-origin only)
```

Set them for **Production**, **Preview** and **Development** so custom builds
work too. `npm run build` runs `tsc`; the `api/index.js` handler re-exports
`dist/index.js`.

### 5. Move your existing data

Back up first — `data/db.sqlite` is your source of truth and this script only
ever reads a checkpointed copy of it:

```bash
# Dry run: writes supabase-seed.sql without touching anything
npx tsx scripts/seed-supabase.ts

# Upload local photos to Supabase Storage and rewrite the image URLs in the dump
# (requires SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY in the environment)
npx tsx scripts/seed-supabase.ts --upload-images

# Apply the resulting SQL directly to Supabase
npx tsx scripts/seed-supabase.ts --apply
```

You can also paste the generated `supabase-seed.sql` into the Supabase SQL
editor — same result, no client needed.

### 6. Deploy and verify

1. Push to GitHub and import the repo into Vercel (framework preset: **Other**;
   the existing `vercel.json` sets the build and the rewrite to `api/index.js`).
2. Open the site → `/api/health`, then `/admin` → sign in, add/edit a car and
   upload a photo (it should land in Supabase Storage).
3. The charging sync runs on the `0 1 * * *` schedule. The Hobby plan allows
   one run per day; on Pro you can make it more frequent by editing the
   `crons` block in `vercel.json`.

> **Cron security:** the endpoint only accepts calls with `CRON_SECRET` as a
> Bearer token (Vercel sends this automatically). In development with no secret
> set it stays callable so you can exercise it manually.