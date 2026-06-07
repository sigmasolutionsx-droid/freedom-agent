/**
 * Freedom Agent — Slack Tools
 * Send messages, DMs, files, threads, channel management
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const SLACK_API = "https://slack.com/api";

async function slackPost(token: string, method: string, body: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`${SLACK_API}/${method}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${token}`
    },
    body: JSON.stringify(body)
  });
  const data = await res.json() as any;
  if (!data.ok) throw new Error(`Slack error: ${data.error}`);
  return data;
}

export function registerSlackTools(server: McpServer, slackToken: string): void {

  // ── slack.post_message ────────────────────────────────────────────────────
  server.registerTool(
    "slack.post_message",
    {
      title: "Post Slack Message",
      description: `Send a message to a Slack channel or thread.
Supports Slack Block Kit (blocks) or plain text.
Returns ts (timestamp) for threading replies.`,
      inputSchema: z.object({
        channel:   z.string().describe("Channel ID (C...) or name (#channel)"),
        text:      z.string().describe("Message text (used as fallback for blocks)"),
        thread_ts: z.string().optional().describe("Thread timestamp to reply in thread"),
        blocks:    z.array(z.record(z.unknown())).optional().describe("Slack Block Kit blocks array")
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    async ({ channel, text, thread_ts, blocks }) => {
      try {
        const body: Record<string, unknown> = { channel, text };
        if (thread_ts) body.thread_ts = thread_ts;
        if (blocks)    body.blocks    = blocks;
        const data = await slackPost(slackToken, "chat.postMessage", body) as any;
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, ts: data.ts, channel: data.channel }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : err}` }] };
      }
    }
  );

  // ── slack.send_dm ─────────────────────────────────────────────────────────
  server.registerTool(
    "slack.send_dm",
    {
      title: "Send Direct Message",
      description: "Send a direct message to a Slack user by their user ID.",
      inputSchema: z.object({
        user_id: z.string().describe("Slack user ID (U...)"),
        text:    z.string().describe("Message content")
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    async ({ user_id, text }) => {
      try {
        // Open DM channel first
        const open = await slackPost(slackToken, "conversations.open", { users: user_id }) as any;
        const channelId = open.channel?.id;
        const data = await slackPost(slackToken, "chat.postMessage", { channel: channelId, text }) as any;
        return { content: [{ type: "text", text: JSON.stringify({ ok: true, ts: data.ts }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : err}` }] };
      }
    }
  );

  // ── slack.get_channel_history ─────────────────────────────────────────────
  server.registerTool(
    "slack.get_channel_history",
    {
      title: "Get Channel Message History",
      description: "Retrieve recent messages from a Slack channel.",
      inputSchema: z.object({
        channel: z.string().describe("Channel ID"),
        limit:   z.number().int().min(1).max(200).default(20),
        oldest:  z.string().optional().describe("Oldest message timestamp (Unix seconds)")
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ channel, limit, oldest }) => {
      try {
        const body: Record<string, unknown> = { channel, limit };
        if (oldest) body.oldest = oldest;
        const data = await slackPost(slackToken, "conversations.history", body) as any;
        const msgs = (data.messages ?? []).map((m: any) => ({
          ts: m.ts, user: m.user, text: m.text, thread_ts: m.thread_ts
        }));
        return { content: [{ type: "text", text: JSON.stringify(msgs) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : err}` }] };
      }
    }
  );

  // ── slack.list_channels ───────────────────────────────────────────────────
  server.registerTool(
    "slack.list_channels",
    {
      title: "List Slack Channels",
      description: "List public and private channels the bot has access to.",
      inputSchema: z.object({
        limit: z.number().int().min(1).max(200).default(50)
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ limit }) => {
      const data = await slackPost(slackToken, "conversations.list", { limit, types: "public_channel,private_channel" }) as any;
      const channels = (data.channels ?? []).map((c: any) => ({ id: c.id, name: c.name, is_private: c.is_private, num_members: c.num_members }));
      return { content: [{ type: "text", text: JSON.stringify(channels) }] };
    }
  );

  // ── slack.add_reaction ────────────────────────────────────────────────────
  server.registerTool(
    "slack.add_reaction",
    {
      title: "Add Emoji Reaction",
      description: "Add an emoji reaction to a Slack message.",
      inputSchema: z.object({
        channel:  z.string().describe("Channel ID"),
        ts:       z.string().describe("Message timestamp"),
        emoji:    z.string().describe("Emoji name without colons (e.g. 'white_check_mark')")
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ channel, ts, emoji }) => {
      try {
        await slackPost(slackToken, "reactions.add", { channel, timestamp: ts, name: emoji });
        return { content: [{ type: "text", text: "Reaction added" }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : err}` }] };
      }
    }
  );
}
