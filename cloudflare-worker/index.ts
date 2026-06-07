/**
 * Freedom Agent — Cloudflare Worker
 * Unified API Gateway + Multi-Model Router
 * Routes: Slack → Worker → Railway MCP Gateway → Tools
 */

export interface Env {
  // Secrets
  SLACK_SIGNING_SECRET: string;
  SLACK_BOT_TOKEN: string;
  NF_MCP_URL: string;  // e.g. https://freedom-agent.up.railway.app
  NF_MCP_SECRET: string;

  // AI Gateway (Cloudflare)
  AI: Ai;

  // KV for short-lived caching (conversation context, rate limits)
  AGENT_KV: KVNamespace;

  // R2 for file storage (Slack uploads, artifacts)
  AGENT_R2: R2Bucket;

  // D1 for lightweight routing logs
  AGENT_D1: D1Database;
}

// ─── Model Priority List ──────────────────────────────────────────────────────
// Each entry: { provider, model, gatewayId, maxTokens, priority }
const MODEL_TIERS = [
  { provider: "groq",     model: "llama-3.3-70b-versatile",        priority: 1, fast: true  },
  { provider: "groq",     model: "deepseek-r1-distill-llama-70b",  priority: 2, fast: true  },
  { provider: "cerebras", model: "llama3.1-70b",                   priority: 3, fast: true  },
  { provider: "workers-ai", model: "@cf/meta/llama-3.1-8b-instruct", priority: 4, fast: true },
  { provider: "cohere",   model: "command-r-plus",                  priority: 5, fast: false },
  { provider: "google",   model: "gemini-1.5-pro",                  priority: 6, fast: false },
  { provider: "mistral",  model: "mistral-large-latest",            priority: 7, fast: false },
  { provider: "openai",   model: "gpt-4o",                          priority: 8, fast: false },
  { provider: "anthropic",model: "claude-opus-4-5",                 priority: 9, fast: false },
] as const;

// ─── Cloudflare AI Gateway base URL ──────────────────────────────────────────
const CF_AI_GATEWAY = "https://gateway.ai.cloudflare.com/v1";
// Your CF Account ID + gateway name go here:
const CF_ACCOUNT_ID = "YOUR_CF_ACCOUNT_ID";
const CF_GATEWAY_ID = "freedom-agent-gateway";

// ─── Slack signature verification ────────────────────────────────────────────
async function verifySlackSignature(
  request: Request,
  body: string,
  signingSecret: string
): Promise<boolean> {
  const timestamp = request.headers.get("x-slack-request-timestamp") ?? "";
  const slackSig  = request.headers.get("x-slack-signature") ?? "";

  // Reject stale requests (> 5 min old)
  if (Math.abs(Date.now() / 1000 - parseInt(timestamp)) > 300) return false;

  const sigBase = `v0:${timestamp}:${body}`;
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(signingSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(sigBase));
  const hex = "v0=" + Array.from(new Uint8Array(sig))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");

  return hex === slackSig;
}

// ─── Multi-model inference with fallback ─────────────────────────────────────
async function runWithFallback(
  prompt: string,
  systemPrompt: string,
  env: Env,
  preferFast = true
): Promise<string> {
  const tiers = preferFast
    ? MODEL_TIERS.filter(m => m.fast)
    : [...MODEL_TIERS];

  for (const model of tiers) {
    try {
      if (model.provider === "workers-ai") {
        // Native Cloudflare Workers AI — no gateway needed
        const resp = await (env.AI as any).run(model.model, {
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user",   content: prompt }
          ]
        });
        return (resp as any).response ?? resp.toString();
      }

      // Route through Cloudflare AI Gateway
      const gatewayUrl = `${CF_AI_GATEWAY}/${CF_ACCOUNT_ID}/${CF_GATEWAY_ID}/${model.provider}`;
      const response = await fetch(gatewayUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: model.model,
          messages: [
            { role: "system", content: systemPrompt },
            { role: "user",   content: prompt }
          ],
          max_tokens: 1024
        })
      });

      if (!response.ok) {
        console.warn(`[router] ${model.provider}/${model.model} → ${response.status}, trying next`);
        continue;
      }

      const data = await response.json() as any;
      return data?.choices?.[0]?.message?.content
        ?? data?.generations?.[0]?.text
        ?? data?.content?.[0]?.text
        ?? JSON.stringify(data);

    } catch (err) {
      console.warn(`[router] ${model.provider} failed:`, err);
    }
  }

  return "⚠️ All model providers failed. Please try again.";
}

// ─── Forward tool calls to Railway MCP Gateway ────────────────────────────────
async function callMCPTool(
  toolName: string,
  params: Record<string, unknown>,
  nfUrl: string,
  secret: string
): Promise<unknown> {
  const response = await fetch(`${flyUrl}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-agent-secret": secret
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: crypto.randomUUID(),
      method: "tools/call",
      params: { name: toolName, arguments: params }
    })
  });

  if (!response.ok) throw new Error(`MCP call failed: ${response.status}`);
  const data = await response.json() as any;
  return data?.result ?? data?.error;
}

// ─── Slack slash-command handler ──────────────────────────────────────────────
async function handleSlashCommand(
  body: URLSearchParams,
  env: Env
): Promise<Response> {
  const command    = body.get("command") ?? "";
  const text       = body.get("text") ?? "";
  const userId     = body.get("user_id") ?? "";
  const channelId  = body.get("channel_id") ?? "";
  const responseUrl = body.get("response_url") ?? "";

  // Immediately acknowledge (Slack requires < 3s response)
  const ack = new Response(
    JSON.stringify({ response_type: "ephemeral", text: "⚙️ Agent thinking..." }),
    { headers: { "Content-Type": "application/json" } }
  );

  // Process async, post back via response_url
  const ctx = { command, text, userId, channelId, responseUrl, env };
  processCommandAsync(ctx);

  return ack;
}

async function processCommandAsync(ctx: {
  command: string;
  text: string;
  userId: string;
  channelId: string;
  responseUrl: string;
  env: Env;
}) {
  const { command, text, userId, env, responseUrl } = ctx;
  let replyText = "";

  try {
    switch (command) {
      case "/agent": {
        const systemPrompt = `You are Freedom Agent — an autonomous AI system built by Jerry Wright (Freedom Uprise). 
You help with NFL content, marketing automation, SaaS operations, and business intelligence.
You have access to tools for Postgres, Stripe, Slack, WordPress, and automation webhooks.
Be direct, intelligent, and action-oriented.`;
        replyText = await runWithFallback(text, systemPrompt, env, true);
        break;
      }

      case "/task": {
        // Delegate to MCP task tool
        const result = await callMCPTool(
          "postgres.create_task",
          { description: text, created_by: userId, status: "pending" },
          env.NF_MCP_URL,
          env.NF_MCP_SECRET
        );
        replyText = `✅ Task created: \`${JSON.stringify(result)}\``;
        break;
      }

      case "/run": {
        // Trigger an automation webhook
        const result = await callMCPTool(
          "automation.trigger_webhook",
          { workflow: text, user_id: userId },
          env.NF_MCP_URL,
          env.NF_MCP_SECRET
        );
        replyText = `🚀 Workflow triggered: \`${JSON.stringify(result)}\``;
        break;
      }

      default:
        replyText = `Unknown command: ${command}`;
    }
  } catch (err) {
    replyText = `❌ Error: ${err instanceof Error ? err.message : String(err)}`;
  }

  // Post result back to Slack
  await fetch(responseUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ response_type: "in_channel", text: replyText })
  });
}

// ─── Slack Events API handler ─────────────────────────────────────────────────
async function handleSlackEvent(payload: any, env: Env): Promise<void> {
  const event = payload?.event;
  if (!event) return;

  // Handle app mentions: @Freedom Agent <message>
  if (event.type === "app_mention") {
    const text = event.text.replace(/<@[^>]+>/g, "").trim();
    const systemPrompt = `You are Freedom Agent. Respond concisely and helpfully.`;
    const reply = await runWithFallback(text, systemPrompt, env, true);

    await fetch("https://slack.com/api/chat.postMessage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${env.SLACK_BOT_TOKEN}`
      },
      body: JSON.stringify({
        channel: event.channel,
        thread_ts: event.thread_ts ?? event.ts,
        text: reply
      })
    });
  }

  // Handle file uploads — store in R2
  if (event.type === "file_shared") {
    const fileInfo = await fetch(`https://slack.com/api/files.info?file=${event.file_id}`, {
      headers: { "Authorization": `Bearer ${env.SLACK_BOT_TOKEN}` }
    }).then(r => r.json()) as any;

    if (fileInfo.ok) {
      const fileUrl = fileInfo.file?.url_private_download;
      if (fileUrl) {
        const fileData = await fetch(fileUrl, {
          headers: { "Authorization": `Bearer ${env.SLACK_BOT_TOKEN}` }
        });
        await env.AGENT_R2.put(
          `slack-uploads/${event.file_id}/${fileInfo.file.name}`,
          fileData.body!,
          { httpMetadata: { contentType: fileInfo.file.mimetype } }
        );
      }
    }
  }
}

// ─── Main fetch handler ───────────────────────────────────────────────────────
export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url    = new URL(request.url);
    const path   = url.pathname;
    const method = request.method;

    // ── Health check ──
    if (path === "/health") {
      return Response.json({ status: "ok", service: "freedom-agent-worker" });
    }

    // ── Slack Events & Commands ──
    if (path === "/slack/events" && method === "POST") {
      const body = await request.text();

      if (!await verifySlackSignature(request, body, env.SLACK_SIGNING_SECRET)) {
        return new Response("Unauthorized", { status: 401 });
      }

      const payload = JSON.parse(body);

      // Slack URL verification challenge
      if (payload.type === "url_verification") {
        return Response.json({ challenge: payload.challenge });
      }

      // Fire-and-forget event handling
      env.AGENT_KV.get("_").then(() => handleSlackEvent(payload, env));
      return new Response("OK");
    }

    if (path === "/slack/commands" && method === "POST") {
      const body = await request.text();

      if (!await verifySlackSignature(request, body, env.SLACK_SIGNING_SECRET)) {
        return new Response("Unauthorized", { status: 401 });
      }

      return handleSlashCommand(new URLSearchParams(body), env);
    }

    // ── Inference endpoint (for internal/API use) ──
    if (path === "/infer" && method === "POST") {
      const { prompt, system, fast } = await request.json() as any;
      const result = await runWithFallback(prompt, system ?? "You are a helpful assistant.", env, fast ?? true);
      return Response.json({ result });
    }

    // ── MCP proxy (Worker → Railway) ──
    if (path.startsWith("/tools/") && method === "POST") {
      const toolName = path.replace("/tools/", "").replace(/\//g, ".");
      const params   = await request.json() as Record<string, unknown>;
      const result   = await callMCPTool(toolName, params, env.NF_MCP_URL, env.NF_MCP_SECRET);
      return Response.json({ result });
    }

    return new Response("Not found", { status: 404 });
  }
} satisfies ExportedHandler<Env>;
