/**
 * Freedom Agent — WordPress Tools
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

interface WPDeps { wpUrl: string; wpUser: string; wpAppPass: string; }

function wpAuth(user: string, pass: string): string {
  return "Basic " + Buffer.from(`${user}:${pass}`).toString("base64");
}

export function registerWordPressTools(server: McpServer, deps: WPDeps): void {
  const { wpUrl, wpUser, wpAppPass } = deps;
  const headers = { "Content-Type": "application/json", "Authorization": wpAuth(wpUser, wpAppPass) };
  const api = `${wpUrl}/wp-json/wp/v2`;

  server.registerTool(
    "wp.create_post",
    {
      title: "Create WordPress Post",
      description: "Publish or draft a new post on WordPress. Returns the new post ID and URL.",
      inputSchema: z.object({
        title:   z.string().describe("Post title"),
        content: z.string().describe("Post content (HTML or Gutenberg blocks)"),
        status:  z.enum(["publish","draft","pending"]).default("draft"),
        tags:    z.array(z.string()).optional().describe("Tag slugs or IDs"),
        categories: z.array(z.number()).optional()
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    async ({ title, content, status, tags, categories }) => {
      try {
        const res = await fetch(`${api}/posts`, {
          method: "POST", headers,
          body: JSON.stringify({ title, content, status, tags, categories })
        });
        const post = await res.json() as any;
        return { content: [{ type: "text", text: JSON.stringify({ id: post.id, link: post.link, status: post.status }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : err}` }] };
      }
    }
  );

  server.registerTool(
    "wp.list_posts",
    {
      title: "List WordPress Posts",
      description: "Retrieve recent posts from WordPress, optionally filtered by status.",
      inputSchema: z.object({
        status: z.enum(["publish","draft","pending","any"]).default("publish"),
        limit:  z.number().int().min(1).max(100).default(20),
        search: z.string().optional()
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ status, limit, search }) => {
      const params = new URLSearchParams({ per_page: String(limit), status });
      if (search) params.set("search", search);
      const res  = await fetch(`${api}/posts?${params}`, { headers });
      const posts = await res.json() as any[];
      const out  = posts.map(p => ({ id: p.id, title: p.title?.rendered, status: p.status, link: p.link, date: p.date }));
      return { content: [{ type: "text", text: JSON.stringify(out) }] };
    }
  );

  server.registerTool(
    "wp.update_post",
    {
      title: "Update WordPress Post",
      description: "Edit title, content, or status of an existing post.",
      inputSchema: z.object({
        post_id: z.number().int().describe("WordPress post ID"),
        title:   z.string().optional(),
        content: z.string().optional(),
        status:  z.enum(["publish","draft","pending"]).optional()
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ post_id, title, content, status }) => {
      const body: Record<string, unknown> = {};
      if (title)   body.title   = title;
      if (content) body.content = content;
      if (status)  body.status  = status;
      const res  = await fetch(`${api}/posts/${post_id}`, { method: "POST", headers, body: JSON.stringify(body) });
      const post = await res.json() as any;
      return { content: [{ type: "text", text: JSON.stringify({ id: post.id, link: post.link, status: post.status }) }] };
    }
  );
}
