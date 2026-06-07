/**
 * Freedom Agent — Fly.io MCP Gateway
 * Node.js / TypeScript / Hono
 * Unified tool layer: Postgres, Stripe, Slack, Automation, WordPress, HTTP, Security
 */

import express from "express";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { Pool } from "pg";

// Tool registrars
import { registerPostgresTools }    from "./tools/postgres.js";
import { registerStripeTools }      from "./tools/stripe.js";
import { registerSlackTools }       from "./tools/slack.js";
import { registerAutomationTools }  from "./tools/automation.js";
import { registerWordPressTools }   from "./tools/wordpress.js";
import { registerFileTools }        from "./tools/file.js";
import { registerHttpTools }        from "./tools/http.js";
import { registerSecurityTools }    from "./tools/security.js";

// ─── Environment ─────────────────────────────────────────────────────────────
const PORT           = parseInt(process.env.PORT ?? "3000");
const MCP_SECRET     = process.env.NF_MCP_SECRET ?? "";
const DATABASE_URL   = process.env.DATABASE_URL ?? "";
const STRIPE_KEY     = process.env.STRIPE_SECRET_KEY ?? "";
const SLACK_TOKEN    = process.env.SLACK_BOT_TOKEN ?? "";
const WP_URL         = process.env.WP_URL ?? "";
const WP_USER        = process.env.WP_USER ?? "";
const WP_APP_PASS    = process.env.WP_APP_PASSWORD ?? "";
const N8N_WEBHOOK    = process.env.N8N_WEBHOOK_URL ?? "";
const MAKE_WEBHOOK   = process.env.MAKE_WEBHOOK_URL ?? "";
const ZAPIER_WEBHOOK = process.env.ZAPIER_WEBHOOK_URL ?? "";
const STRIPE_WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET ?? "";

// ─── Postgres connection pool ─────────────────────────────────────────────────
const pool = new Pool({
  connectionString: DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
});

// ─── MCP Server ───────────────────────────────────────────────────────────────
const server = new McpServer({
  name: "freedom-agent-mcp-server",
  version: "1.0.0"
});

// ─── Register all tool domains ────────────────────────────────────────────────
const toolDeps = {
  pool,
  stripeKey:      STRIPE_KEY,
  slackToken:     SLACK_TOKEN,
  wpUrl:          WP_URL,
  wpUser:         WP_USER,
  wpAppPass:      WP_APP_PASS,
  n8nWebhook:     N8N_WEBHOOK,
  makeWebhook:    MAKE_WEBHOOK,
  zapierWebhook:  ZAPIER_WEBHOOK,
};

registerPostgresTools(server, pool);
registerStripeTools(server, STRIPE_KEY);
registerSlackTools(server, SLACK_TOKEN);
registerAutomationTools(server, { n8nWebhook: N8N_WEBHOOK, makeWebhook: MAKE_WEBHOOK, zapierWebhook: ZAPIER_WEBHOOK });
registerWordPressTools(server, { wpUrl: WP_URL, wpUser: WP_USER, wpAppPass: WP_APP_PASS });
registerFileTools(server);
registerHttpTools(server);
registerSecurityTools(server);

// ─── Express app ─────────────────────────────────────────────────────────────
const app = express();

// ── Auth middleware for Worker→Fly calls ──────────────────────────────────────
function requireSecret(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!MCP_SECRET) return next(); // Skip in dev if not set
  const incoming = req.headers["x-agent-secret"];
  if (incoming !== MCP_SECRET) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  next();
}

// ── Health check ──────────────────────────────────────────────────────────────
app.get("/health", async (_req, res) => {
  let dbOk = false;
  try {
    await pool.query("SELECT 1");
    dbOk = true;
  } catch {}
  res.json({ status: "ok", service: "freedom-agent-mcp", db: dbOk });
});

// ── MCP endpoint ──────────────────────────────────────────────────────────────
app.post("/mcp", requireSecret, express.json(), async (req, res) => {
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true
  });
  res.on("close", () => transport.close());
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
});

// ── Stripe webhook (must be raw body) ────────────────────────────────────────
app.post("/webhooks/stripe",
  express.raw({ type: "application/json" }),
  async (req, res) => {
    const sig = req.headers["stripe-signature"] as string;
    if (!sig) { res.status(400).send("Missing signature"); return; }

    try {
      // Dynamically import Stripe to keep startup fast
      const Stripe = (await import("stripe")).default;
      const stripe = new Stripe(STRIPE_KEY, { apiVersion: "2025-02-24.acacia" });
      const event  = stripe.webhooks.constructEvent(req.body, sig, STRIPE_WEBHOOK_SECRET);

      // Store raw event in Postgres for agent memory
      await pool.query(
        "INSERT INTO stripe_events (id, type, data, created_at) VALUES ($1, $2, $3, NOW()) ON CONFLICT DO NOTHING",
        [event.id, event.type, JSON.stringify(event.data.object)]
      );

      console.log(`[stripe] event received: ${event.type}`);
      res.json({ received: true });
    } catch (err) {
      console.error("[stripe] webhook error:", err);
      res.status(400).send(`Webhook error: ${err instanceof Error ? err.message : err}`);
    }
  }
);

// ── n8n / Make / Zapier callback endpoint ─────────────────────────────────────
app.post("/webhooks/automation", express.json(), requireSecret, async (req, res) => {
  const { source, workflow, result, task_id } = req.body;
  await pool.query(
    "INSERT INTO automation_logs (source, workflow, result, task_id, received_at) VALUES ($1, $2, $3, $4, NOW())",
    [source ?? "unknown", workflow ?? "unknown", JSON.stringify(result ?? {}), task_id ?? null]
  );
  console.log(`[automation] callback from ${source}: ${workflow}`);
  res.json({ ok: true });
});

// ── Start ─────────────────────────────────────────────────────────────────────
pool.connect()
  .then(client => { client.release(); console.log("[db] Postgres connected"); })
  .catch(err => console.error("[db] Connection failed:", err));

app.listen(PORT, "0.0.0.0", () => {
  console.log(`[mcp] Freedom Agent MCP Gateway listening on port ${PORT}`);
});

export { pool };
