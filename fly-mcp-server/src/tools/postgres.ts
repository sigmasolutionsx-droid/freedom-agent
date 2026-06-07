/**
 * Freedom Agent — Postgres Tools
 * Task management, agent memory, query execution, schema inspection
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Pool } from "pg";
import { z } from "zod";

export function registerPostgresTools(server: McpServer, pool: Pool): void {

  // ── postgres.query — raw SQL (read-only guard) ────────────────────────────
  server.registerTool(
    "postgres.query",
    {
      title: "Run SQL Query",
      description: `Execute a SQL query against the agent's Postgres database.
SAFETY: Only SELECT statements are allowed. Use postgres.execute for writes.
Returns rows as JSON array. Limit to 500 rows max.`,
      inputSchema: z.object({
        sql:    z.string().describe("SELECT SQL statement"),
        params: z.array(z.unknown()).optional().describe("Parameterized values ($1, $2...)")
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ sql, params }) => {
      if (!/^\s*SELECT/i.test(sql)) {
        return { content: [{ type: "text", text: "Error: Only SELECT queries allowed. Use postgres.execute for writes." }] };
      }
      try {
        const result = await pool.query(sql, params as unknown[]);
        return { content: [{ type: "text", text: JSON.stringify({ rows: result.rows, rowCount: result.rowCount }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : err}` }] };
      }
    }
  );

  // ── postgres.execute — write operations ───────────────────────────────────
  server.registerTool(
    "postgres.execute",
    {
      title: "Execute SQL (Write)",
      description: `Execute INSERT, UPDATE, DELETE, or DDL against Postgres.
Returns rowCount and any RETURNING data.`,
      inputSchema: z.object({
        sql:    z.string().describe("SQL statement"),
        params: z.array(z.unknown()).optional().describe("Parameterized values")
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false }
    },
    async ({ sql, params }) => {
      try {
        const result = await pool.query(sql, params as unknown[]);
        return { content: [{ type: "text", text: JSON.stringify({ rowCount: result.rowCount, rows: result.rows }) }] };
      } catch (err) {
        return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : err}` }] };
      }
    }
  );

  // ── postgres.create_task ──────────────────────────────────────────────────
  server.registerTool(
    "postgres.create_task",
    {
      title: "Create Agent Task",
      description: `Create a task in the agent's task queue.
Status flow: pending → running → done | failed
Returns the created task record.`,
      inputSchema: z.object({
        description: z.string().describe("What needs to be done"),
        created_by:  z.string().describe("Slack user ID or system name"),
        priority:    z.enum(["low", "normal", "high", "critical"]).default("normal"),
        metadata:    z.record(z.unknown()).optional().describe("Extra JSON data")
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
    },
    async ({ description, created_by, priority, metadata }) => {
      const result = await pool.query(
        `INSERT INTO agent_tasks (description, created_by, priority, status, metadata, created_at)
         VALUES ($1, $2, $3, 'pending', $4, NOW())
         RETURNING *`,
        [description, created_by, priority, JSON.stringify(metadata ?? {})]
      );
      return { content: [{ type: "text", text: JSON.stringify(result.rows[0]) }] };
    }
  );

  // ── postgres.list_tasks ───────────────────────────────────────────────────
  server.registerTool(
    "postgres.list_tasks",
    {
      title: "List Agent Tasks",
      description: "Retrieve tasks from the agent queue, filtered by status or user.",
      inputSchema: z.object({
        status:     z.enum(["pending", "running", "done", "failed", "all"]).default("pending"),
        created_by: z.string().optional().describe("Filter by Slack user ID"),
        limit:      z.number().int().min(1).max(100).default(25)
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ status, created_by, limit }) => {
      const conditions: string[] = [];
      const params: unknown[]    = [];
      let i = 1;

      if (status !== "all") { conditions.push(`status = $${i++}`); params.push(status); }
      if (created_by)       { conditions.push(`created_by = $${i++}`); params.push(created_by); }

      const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
      params.push(limit);

      const result = await pool.query(
        `SELECT * FROM agent_tasks ${where} ORDER BY created_at DESC LIMIT $${i}`,
        params
      );
      return { content: [{ type: "text", text: JSON.stringify(result.rows) }] };
    }
  );

  // ── postgres.update_task_status ───────────────────────────────────────────
  server.registerTool(
    "postgres.update_task_status",
    {
      title: "Update Task Status",
      description: "Move a task to a new status and optionally store a result.",
      inputSchema: z.object({
        task_id: z.number().int().describe("Task ID"),
        status:  z.enum(["pending", "running", "done", "failed"]),
        result:  z.string().optional().describe("Result or error message")
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ task_id, status, result }) => {
      const res = await pool.query(
        `UPDATE agent_tasks SET status=$1, result=$2, updated_at=NOW() WHERE id=$3 RETURNING *`,
        [status, result ?? null, task_id]
      );
      if (res.rowCount === 0) return { content: [{ type: "text", text: `Error: Task ${task_id} not found` }] };
      return { content: [{ type: "text", text: JSON.stringify(res.rows[0]) }] };
    }
  );

  // ── postgres.memory_store ─────────────────────────────────────────────────
  server.registerTool(
    "postgres.memory_store",
    {
      title: "Store Agent Memory",
      description: `Persist a key-value memory entry for the agent.
Used for long-term context, user preferences, and state.`,
      inputSchema: z.object({
        key:     z.string().max(255).describe("Memory key (namespaced like 'user:U123:pref')"),
        value:   z.unknown().describe("Any JSON-serializable value"),
        ttl_sec: z.number().int().optional().describe("Seconds until expiry (omit for permanent)")
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ key, value, ttl_sec }) => {
      const expiresAt = ttl_sec ? `NOW() + INTERVAL '${ttl_sec} seconds'` : "NULL";
      await pool.query(
        `INSERT INTO agent_memory (key, value, expires_at, updated_at)
         VALUES ($1, $2, ${expiresAt}, NOW())
         ON CONFLICT (key) DO UPDATE SET value=$2, expires_at=${expiresAt}, updated_at=NOW()`,
        [key, JSON.stringify(value)]
      );
      return { content: [{ type: "text", text: `Memory stored: ${key}` }] };
    }
  );

  // ── postgres.memory_get ───────────────────────────────────────────────────
  server.registerTool(
    "postgres.memory_get",
    {
      title: "Retrieve Agent Memory",
      description: "Look up a stored memory by key. Returns null if not found or expired.",
      inputSchema: z.object({
        key: z.string().describe("Memory key")
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ key }) => {
      const res = await pool.query(
        `SELECT value FROM agent_memory WHERE key=$1 AND (expires_at IS NULL OR expires_at > NOW())`,
        [key]
      );
      if (res.rowCount === 0) return { content: [{ type: "text", text: "null" }] };
      return { content: [{ type: "text", text: res.rows[0].value }] };
    }
  );

  // ── postgres.schema_inspect ───────────────────────────────────────────────
  server.registerTool(
    "postgres.schema_inspect",
    {
      title: "Inspect Database Schema",
      description: "List all tables and their columns. Useful for dynamic query building.",
      inputSchema: z.object({
        table_name: z.string().optional().describe("Filter to a specific table (omit for all)")
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    },
    async ({ table_name }) => {
      const params: string[] = [];
      const where = table_name ? `AND t.table_name = $1` : "";
      if (table_name) params.push(table_name);

      const result = await pool.query(
        `SELECT t.table_name, c.column_name, c.data_type, c.is_nullable
         FROM information_schema.tables t
         JOIN information_schema.columns c ON c.table_name = t.table_name
         WHERE t.table_schema = 'public' ${where}
         ORDER BY t.table_name, c.ordinal_position`,
        params
      );
      return { content: [{ type: "text", text: JSON.stringify(result.rows) }] };
    }
  );
}
