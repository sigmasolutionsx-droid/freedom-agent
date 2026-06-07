/**
 * Freedom Agent — HTTP Tools
 * Generic HTTP requests, URL inspection, JSON fetching
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

export function registerHttpTools(server: McpServer): void {

  server.registerTool(
    "http.get",
    {
      title: "HTTP GET Request",
      description: "Fetch any public URL and return its content. Truncates to 8000 chars.",
      inputSchema: z.object({
        url:     z.string().url(),
        headers: z.record(z.string()).optional()
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true }
    },
    async ({ url, headers }) => {
      try {
        const res  = await fetch(url, { headers: headers as HeadersInit });
        const body = await res.text();
        const truncated = body.length > 8000 ? body.slice(0, 8000) + "... [truncated]" : body;
        return { content: [{ type: "text", text: JSON.stringify({ status: res.status, body: truncated }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : err}` }] };
      }
    }
  );

  server.registerTool(
    "http.post",
    {
      title: "HTTP POST Request",
      description: "POST JSON to any URL. Returns status and response body.",
      inputSchema: z.object({
        url:     z.string().url(),
        body:    z.record(z.unknown()),
        headers: z.record(z.string()).optional()
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
    },
    async ({ url, body, headers }) => {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...(headers ?? {}) } as HeadersInit,
          body: JSON.stringify(body)
        });
        const text = await res.text();
        return { content: [{ type: "text", text: JSON.stringify({ status: res.status, body: text.slice(0, 4000) }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : err}` }] };
      }
    }
  );
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * Freedom Agent — File Tools
 * Read/write from local tmp, encode/decode base64
 */
import fs from "fs/promises";
import path from "path";
import os from "os";

const TMP_DIR = path.join(os.tmpdir(), "freedom-agent");

export function registerFileTools(server: McpServer): void {

  server.registerTool(
    "file.write",
    {
      title: "Write Temp File",
      description: "Write text content to a named temp file. Returns the file path.",
      inputSchema: z.object({
        filename: z.string().describe("Filename (no path separators)"),
        content:  z.string().describe("File content")
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ filename, content }) => {
      await fs.mkdir(TMP_DIR, { recursive: true });
      const safeName = path.basename(filename);
      const filePath = path.join(TMP_DIR, safeName);
      await fs.writeFile(filePath, content, "utf-8");
      return { content: [{ type: "text", text: JSON.stringify({ path: filePath, bytes: content.length }) }] };
    }
  );

  server.registerTool(
    "file.read",
    {
      title: "Read Temp File",
      description: "Read a file from the agent's temp directory.",
      inputSchema: z.object({
        filename: z.string()
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ filename }) => {
      try {
        const safeName = path.basename(filename);
        const filePath = path.join(TMP_DIR, safeName);
        const content  = await fs.readFile(filePath, "utf-8");
        return { content: [{ type: "text", text: content.slice(0, 10_000) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : err}` }] };
      }
    }
  );

  server.registerTool(
    "file.list",
    {
      title: "List Temp Files",
      description: "List all files in the agent's temp directory.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async () => {
      try {
        await fs.mkdir(TMP_DIR, { recursive: true });
        const files = await fs.readdir(TMP_DIR);
        return { content: [{ type: "text", text: JSON.stringify(files) }] };
      } catch {
        return { content: [{ type: "text", text: "[]" }] };
      }
    }
  );
}

// ─────────────────────────────────────────────────────────────────────────────

/**
 * Freedom Agent — Security Tools
 * Token generation, signature verification, rate-limit helpers
 */
import crypto from "crypto";

export function registerSecurityTools(server: McpServer): void {

  server.registerTool(
    "security.generate_token",
    {
      title: "Generate Secure Token",
      description: "Generate a cryptographically secure random token (hex string).",
      inputSchema: z.object({
        bytes: z.number().int().min(8).max(128).default(32).describe("Number of random bytes")
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    async ({ bytes }) => {
      const token = crypto.randomBytes(bytes).toString("hex");
      return { content: [{ type: "text", text: token }] };
    }
  );

  server.registerTool(
    "security.hmac_sign",
    {
      title: "HMAC-SHA256 Sign",
      description: "Sign a payload string with a secret using HMAC-SHA256. Returns hex digest.",
      inputSchema: z.object({
        payload: z.string(),
        secret:  z.string()
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ payload, secret }) => {
      const sig = crypto.createHmac("sha256", secret).update(payload).digest("hex");
      return { content: [{ type: "text", text: sig }] };
    }
  );

  server.registerTool(
    "security.hash",
    {
      title: "Hash String",
      description: "Hash a string with SHA-256 or SHA-512. Returns hex digest.",
      inputSchema: z.object({
        input:     z.string(),
        algorithm: z.enum(["sha256","sha512"]).default("sha256")
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ input, algorithm }) => {
      const hash = crypto.createHash(algorithm).update(input).digest("hex");
      return { content: [{ type: "text", text: hash }] };
    }
  );
}
