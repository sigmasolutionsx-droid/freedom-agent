# Freedom Agent — Autonomous Multi-Model AI Agent
**Built by Jerald Wright / Freedom Uprise**

## Architecture Overview

```
Slack (UI + Command Center)
   │  /agent, /task, /run slash commands
   │  Events API (mentions, file uploads, reactions)
   ▼
Cloudflare Worker (freedom-agent-worker)
   │  • Verifies Slack signatures
   │  • Routes slash commands & events
   │  • Multi-model inference via CF AI Gateway
   │  • Stores files in R2, caches in KV, logs to D1
   │  • Proxies tool calls to Railway
   ▼
Cloudflare AI Gateway
   │  Model fallback chain:
   │  Groq → DeepSeek → Cerebras → Workers AI →
   │  Cohere → Gemini → Mistral → GPT-4o → Claude
   ▼
Railway MCP Gateway (Node.js / TypeScript / Docker)
   │  Always-on, no sleep, auto-deploys from Git
   │  Postgres connection pool
   │  Stripe webhook endpoint
   │  n8n / Make / Zapier callback endpoint
   ├── postgres.*    → Neon / Railway Postgres addon
   ├── stripe.*      → Stripe API
   ├── slack.*       → Slack Web API
   ├── automation.*  → n8n, Make, Zapier webhooks
   ├── wp.*          → WordPress REST API
   ├── file.*        → Temp file R/W
   ├── http.*        → Generic HTTP
   └── security.*    → Tokens, HMAC, hashing
   ▼
Postgres (Neon recommended, or Railway addon)
   agent_tasks, agent_memory, stripe_events,
   automation_logs, model_routing_log
   ▼
n8n / Make / Zapier → WordPress / CRMs / APIs / Email
```

---

## Quick Setup

### 1. Prerequisites

```bash
# Cloudflare CLI
npm install -g wrangler
wrangler login

# Railway CLI (optional — dashboard works fine too)
npm install -g @railway/cli
railway login
```

### 2. Database

**Option A — Neon (recommended, generous free tier)**
1. Create a project at https://neon.tech
2. Copy your connection string
3. Run the schema: `psql $DATABASE_URL -f fly-mcp-server/schema.sql`

**Option B — Railway Postgres addon**
Add a Postgres plugin inside your Railway project (one click).
Railway auto-injects `DATABASE_URL` into your service.

---

### 3. Deploy to Railway

Railway is the simplest option — connect your repo and it deploys automatically on every push. No CLI needed for a first deploy.

#### Option A — Dashboard (easiest)

1. Go to https://railway.app → **New Project**
2. **Deploy from GitHub repo** → select your repo
3. Railway auto-detects the `Dockerfile` in `fly-mcp-server/` — set the **Root Directory** to `fly-mcp-server`
4. Go to **Variables** and add all secrets (see list below)
5. Railway builds and deploys automatically
6. Go to **Settings → Networking → Generate Domain** to get your public URL:
   `https://freedom-agent.up.railway.app`

#### Option B — CLI

```bash
cd fly-mcp-server

railway login
railway init          # creates a new project
railway up            # builds and deploys

# Set all secrets at once
railway variables set \
  DATABASE_URL="postgresql://..." \
  NF_MCP_SECRET="$(openssl rand -hex 32)" \
  SLACK_BOT_TOKEN="xoxb-..." \
  STRIPE_SECRET_KEY="sk_live_..." \
  STRIPE_WEBHOOK_SECRET="whsec_..." \
  WP_URL="https://yourdomain.com" \
  WP_USER="your-wp-user" \
  WP_APP_PASSWORD="xxxx xxxx xxxx" \
  N8N_WEBHOOK_URL="https://your-n8n.app/webhook/..." \
  MAKE_WEBHOOK_URL="https://hook.us1.make.com/..." \
  ZAPIER_WEBHOOK_URL="https://hooks.zapier.com/..."

# Open the dashboard to grab your public URL
railway open
```

#### Railway environment variables reference

| Variable | Where to get it |
|---|---|
| `DATABASE_URL` | Neon dashboard or Railway Postgres addon |
| `NF_MCP_SECRET` | Generate: `openssl rand -hex 32` — use same value in Cloudflare |
| `SLACK_BOT_TOKEN` | api.slack.com/apps → OAuth & Permissions |
| `STRIPE_SECRET_KEY` | Stripe dashboard → Developers → API keys |
| `STRIPE_WEBHOOK_SECRET` | Stripe dashboard → Webhooks → signing secret |
| `WP_URL` | Your WordPress site URL |
| `WP_USER` | WordPress username |
| `WP_APP_PASSWORD` | WordPress → Users → Application Passwords |
| `N8N_WEBHOOK_URL` | n8n → your webhook node URL |
| `MAKE_WEBHOOK_URL` | Make → your webhook module URL |
| `ZAPIER_WEBHOOK_URL` | Zapier → your webhook trigger URL |

#### Verify the deploy

```bash
curl https://freedom-agent.up.railway.app/health
# → {"status":"ok",...}
```

---

### 4. Deploy Cloudflare Worker

```bash
cd cloudflare-worker

# One-time: create KV, D1, R2 resources
wrangler kv namespace create "AGENT_KV"
wrangler d1 create freedom-agent-logs
wrangler r2 bucket create freedom-agent-files
# Paste the returned IDs into wrangler.toml

# Set secrets
wrangler secret put SLACK_SIGNING_SECRET
wrangler secret put SLACK_BOT_TOKEN
wrangler secret put NF_MCP_URL       # https://freedom-agent.up.railway.app
wrangler secret put NF_MCP_SECRET    # same value as in Railway variables

wrangler deploy
```

---

### 5. Configure Slack App

**At https://api.slack.com/apps → Your App:**

#### OAuth Scopes (Bot Token)
- `chat:write`, `chat:write.public`
- `channels:history`, `channels:read`
- `files:read`, `reactions:write`
- `users:read`, `im:write`, `mpim:write`
- `commands`

#### Slash Commands
| Command  | Request URL                                 |
|----------|---------------------------------------------|
| /agent   | https://agent.yourdomain.com/slack/commands |
| /task    | https://agent.yourdomain.com/slack/commands |
| /run     | https://agent.yourdomain.com/slack/commands |

#### Event Subscriptions
- Request URL: `https://agent.yourdomain.com/slack/events`
- Subscribe to: `app_mention`, `file_shared`, `message.im`

#### Stripe Webhooks
Point `https://freedom-agent.up.railway.app/webhooks/stripe` at:
- `customer.subscription.created/updated/deleted`
- `invoice.payment_succeeded/failed`
- `checkout.session.completed`

---

## Why Railway

| | Railway | Render | Northflank Sandbox |
|---|---|---|---|
| Always-on (no sleep) | ✅ | ❌ Free tier sleeps | ✅ |
| Credit card required | ❌ Hobby = no CC | ❌ | ✅ |
| Free egress | ✅ | ✅ | ❌ $0.15/GB |
| Auto-deploy from Git | ✅ | ✅ | ✅ |
| Free monthly credit | $5 Hobby | $0 (sleep only) | 2 services |
| Postgres addon | ✅ built-in | ✅ built-in | ❌ |
| Stripe webhook reliable | ✅ | ❌ (sleeps) | ✅ |

---

## Model Routing Reference

| Priority | Provider   | Model                         | Speed  | Use Case          |
|----------|-----------|-------------------------------|--------|-------------------|
| 1        | Groq       | llama-3.3-70b-versatile       | Fast   | Default           |
| 2        | Groq       | deepseek-r1-distill-llama-70b | Fast   | Deep reasoning    |
| 3        | Cerebras   | llama3.1-70b                  | Fast   | OSS fallback      |
| 4        | Workers AI | llama-3.1-8b-instruct         | Fast   | CF-native         |
| 5        | Cohere     | command-r-plus                | Medium | Enterprise text   |
| 6        | Google     | gemini-1.5-pro                | Medium | Big context       |
| 7        | Mistral    | mistral-large-latest          | Medium | Code              |
| 8        | OpenAI     | gpt-4o                        | Slow   | Premium fallback  |
| 9        | Anthropic  | claude-opus-4-5               | Slow   | Rare premium      |

---

## Slash Command Reference

| Command            | Action                          |
|--------------------|---------------------------------|
| `/agent <prompt>`  | Ask the agent anything          |
| `/task <desc>`     | Create a task in the DB queue   |
| `/run <workflow>`  | Trigger an automation workflow  |

---

## MCP Tool Reference

| Namespace      | Tools |
|----------------|-------|
| `postgres.*`   | query, execute, create_task, list_tasks, update_task_status, memory_store, memory_get, schema_inspect |
| `stripe.*`     | list_customers, get_customer, create_customer, list_subscriptions, cancel_subscription, create_payment_link, create_refund, get_mrr |
| `slack.*`      | post_message, send_dm, get_channel_history, list_channels, add_reaction |
| `automation.*` | trigger_n8n, trigger_make, trigger_zapier, trigger_webhook |
| `wp.*`         | create_post, list_posts, update_post |
| `file.*`       | write, read, list |
| `http.*`       | get, post |
| `security.*`   | generate_token, hmac_sign, hash |

---

## Extending the Agent

**Add a new tool domain:**
1. Create `src/tools/myservice.ts`
2. Export `registerMyServiceTools(server, deps)`
3. Import and call in `src/index.ts`

**Add a new model:**
Add an entry to `MODEL_TIERS` in `cloudflare-worker/index.ts`

**Add a new slash command:**
Add a `case "/yourcommand":` block in `processCommandAsync()` in the Worker

---

## Project Structure

```
freedom-agent/
├── cloudflare-worker/
│   ├── index.ts        # Worker: Slack router, multi-model inference, MCP proxy
│   └── wrangler.toml   # CF Worker config (KV, R2, D1, AI binding)
│
└── fly-mcp-server/     # folder name kept — now deploys to Railway
    ├── src/
    │   ├── index.ts    # Express app, MCP server, webhook endpoints
    │   └── tools/
    │       ├── postgres.ts
    │       ├── stripe.ts
    │       ├── slack.ts
    │       ├── automation.ts
    │       ├── wordpress.ts
    │       └── http.ts  # + file.ts + security.ts
    ├── schema.sql       # Postgres migrations
    ├── package.json
    ├── tsconfig.json
    ├── Dockerfile
    └── railway.toml     # Railway deployment config
```
# freedom-agent
