# DERRICK Motors - AI Car Dealership

A modern car dealership website for DERRICK Motors with an **AI sales assistant**, a **car listing scraper**, and AI auto-enrichment of inventory. Browse used and new petrol, diesel and electric cars in Kigali — priced in Rwandan Francs (RWF) — with cash or installment (ideni) payment options.

Built with Node.js, Express, and vanilla HTML/CSS/JS. The AI assistant speaks Kinyarwanda, French and English, and can search cars, calculate installment plans, and save customer leads directly from the website chat widget.

## Tech Stack

- **Backend:** Node.js + Express (Helmet security, gzip compression, CORS, morgan logging, sessions, file uploads)
- **AI provider:** Google Gemini (free tier) by default, switchable to OpenAI
- **Storage:** JSON files (`data/cars.json`, `data/leads.json`) — easy to back up, no database to install
- **Frontend:** HTML5, CSS3 (custom light design system), Vanilla JavaScript
- **Scraping:** Cheerio + JSON-LD extraction (domain-generic, no per-site config)
- **Images:** Uploads stored in `public/images/cars/`; scraped listings keep their source image URLs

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
Derick Motors/
├── public/               # Static site (served at root)
│   ├── index.html        # Landing page
│   ├── css/style.css
│   ├── js/main.js
│   ├── js/car-agent-config.js
│   ├── widget.js         # AI chat widget (bottom-right)
│   ├── widget.css
│   ├── admin/            # Admin panel (login + cars + AI tools)
│   └── images/cars/      # Uploaded car photos
├── data/cars.json        # Car inventory (edit via admin, or manually)
├── data/leads.json       # Saved customer leads
├── src/
│   ├── ai-agent.js       # Gemini/OpenAI tool-calling agent
│   ├── ai-enrich.js      # AI enrichment for listings
│   ├── whatsapp.js       # Meta Cloud API webhook + sender
│   └── scraper.js        # Generic car listing scraper
├── server.js             # Express application + API
├── package.json
├── .env                  # local config (not committed)
├── .env.example
└── smoke-test.js         # end-to-end endpoint smoke test
```

## Tests

```bash
npm test   # runs smoke-test.js (spins up the server on :3999, exercises APIs, restores data/)
```

## Deployment

- **Railway / Render / Heroku** — persistent disk hosts are best (JSON files + uploads): connect the repo, set `NODE_ENV=production`, `ADMIN_PASSWORD`, `SESSION_SECRET`, `GEMINI_API_KEY`, and run `npm start`.
- **Vercel** — not recommended: serverless functions don't support persistent file writes or sessions.