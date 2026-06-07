/**
 * Freedom Agent — Automation Tools
 * n8n, Make, Zapier webhook triggers and polling
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

interface AutomationDeps {
  n8nWebhook:     string;
  makeWebhook:    string;
  zapierWebhook:  string;
}

async function postWebhook(url: string, payload: Record<string, unknown>): Promise<unknown> {
  if (!url) throw new Error("Webhook URL not configured");
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  if (!res.ok) throw new Error(`Webhook failed: ${res.status} ${await res.text()}`);
  try { return await res.json(); } catch { return { status: res.status }; }
}

export function registerAutomationTools(server: McpServer, deps: AutomationDeps): void {
  const { n8nWebhook, makeWebhook, zapierWebhook } = deps;

  // ── automation.trigger_n8n ────────────────────────────────────────────────
  server.registerTool(
    "automation.trigger_n8n",
    {
      title: "Trigger n8n Workflow",
      description: `Send a webhook to n8n to trigger a workflow.
Pass any payload; n8n will receive it as the trigger node data.
Returns n8n's response (usually the execution result or ID).`,
      inputSchema: z.object({
        workflow:   z.string().describe("Workflow name or ID (for logging)"),
        payload:    z.record(z.unknown()).describe("Data to send to n8n"),
        user_id:    z.string().optional().describe("Originating Slack user ID")
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    async ({ workflow, payload, user_id }) => {
      try {
        const result = await postWebhook(n8nWebhook, { workflow, user_id, ...payload, _source: "freedom-agent" });
        return { content: [{ type: "text", text: JSON.stringify({ triggered: true, workflow, result }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : err}` }] };
      }
    }
  );

  // ── automation.trigger_make ────────────────────────────────────────────────
  server.registerTool(
    "automation.trigger_make",
    {
      title: "Trigger Make (Integromat) Scenario",
      description: `Fire a Make.com webhook to trigger a scenario.
Returns Make's response (usually execution ID or acknowledgment).`,
      inputSchema: z.object({
        scenario:   z.string().describe("Scenario name or label (for logging)"),
        payload:    z.record(z.unknown()).describe("Data to send to Make"),
        user_id:    z.string().optional()
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    async ({ scenario, payload, user_id }) => {
      try {
        const result = await postWebhook(makeWebhook, { scenario, user_id, ...payload, _source: "freedom-agent" });
        return { content: [{ type: "text", text: JSON.stringify({ triggered: true, scenario, result }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : err}` }] };
      }
    }
  );

  // ── automation.trigger_zapier ──────────────────────────────────────────────
  server.registerTool(
    "automation.trigger_zapier",
    {
      title: "Trigger Zapier Zap",
      description: `Fire a Zapier webhook (Catch Hook trigger) to start a Zap.
Returns Zapier's response.`,
      inputSchema: z.object({
        zap:        z.string().describe("Zap name or label (for logging)"),
        payload:    z.record(z.unknown()).describe("Data to pass to Zapier"),
        user_id:    z.string().optional()
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    async ({ zap, payload, user_id }) => {
      try {
        const result = await postWebhook(zapierWebhook, { zap, user_id, ...payload, _source: "freedom-agent" });
        return { content: [{ type: "text", text: JSON.stringify({ triggered: true, zap, result }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : err}` }] };
      }
    }
  );

  // ── automation.trigger_webhook ─────────────────────────────────────────────
  server.registerTool(
    "automation.trigger_webhook",
    {
      title: "Trigger Any Webhook",
      description: `POST to any arbitrary webhook URL with a JSON payload.
Use for custom integrations not covered by n8n/Make/Zapier.`,
      inputSchema: z.object({
        url:        z.string().url().describe("Full HTTPS webhook URL"),
        payload:    z.record(z.unknown()).describe("JSON body"),
        headers:    z.record(z.string()).optional().describe("Extra HTTP headers")
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    async ({ url, payload, headers }) => {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(headers ?? {}) },
          body: JSON.stringify(payload)
        });
        const body = await res.text();
        return { content: [{ type: "text", text: JSON.stringify({ status: res.status, body }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : err}` }] };
      }
    }
  );
}
