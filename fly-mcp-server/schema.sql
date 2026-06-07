-- Freedom Agent — Postgres Schema
-- Run via: psql $DATABASE_URL -f schema.sql
-- Works with: Neon, Supabase, Fly Postgres

-- ── Agent task queue ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS agent_tasks (
  id           SERIAL PRIMARY KEY,
  description  TEXT        NOT NULL,
  created_by   VARCHAR(64) NOT NULL,
  status       VARCHAR(20) NOT NULL DEFAULT 'pending'
                 CHECK (status IN ('pending','running','done','failed')),
  priority     VARCHAR(20) NOT NULL DEFAULT 'normal'
                 CHECK (priority IN ('low','normal','high','critical')),
  metadata     JSONB       NOT NULL DEFAULT '{}',
  result       TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at   TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_status    ON agent_tasks(status);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_created_by ON agent_tasks(created_by);
CREATE INDEX IF NOT EXISTS idx_agent_tasks_priority  ON agent_tasks(priority, created_at DESC);

-- ── Agent memory (key-value with TTL) ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS agent_memory (
  key         VARCHAR(255) PRIMARY KEY,
  value       JSONB        NOT NULL,
  expires_at  TIMESTAMPTZ,
  updated_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_agent_memory_expires ON agent_memory(expires_at)
  WHERE expires_at IS NOT NULL;

-- ── Stripe event log ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS stripe_events (
  id          VARCHAR(64)  PRIMARY KEY,
  type        VARCHAR(100) NOT NULL,
  data        JSONB        NOT NULL,
  created_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_stripe_events_type ON stripe_events(type);
CREATE INDEX IF NOT EXISTS idx_stripe_events_created ON stripe_events(created_at DESC);

-- ── Automation webhook log ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS automation_logs (
  id          SERIAL      PRIMARY KEY,
  source      VARCHAR(50) NOT NULL,  -- n8n, make, zapier, custom
  workflow    VARCHAR(255),
  task_id     INTEGER REFERENCES agent_tasks(id),
  result      JSONB       NOT NULL DEFAULT '{}',
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_auto_logs_source  ON automation_logs(source);
CREATE INDEX IF NOT EXISTS idx_auto_logs_received ON automation_logs(received_at DESC);

-- ── Model routing log ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS model_routing_log (
  id           SERIAL      PRIMARY KEY,
  provider     VARCHAR(50) NOT NULL,
  model        VARCHAR(100) NOT NULL,
  prompt_tokens INTEGER,
  latency_ms   INTEGER,
  success      BOOLEAN     NOT NULL,
  error        TEXT,
  user_id      VARCHAR(64),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_model_log_provider ON model_routing_log(provider, created_at DESC);

-- ── Cleanup: purge expired memory entries (run periodically) ─────────────────
-- CREATE EXTENSION IF NOT EXISTS pg_cron;  -- If using Neon/Supabase with cron
-- SELECT cron.schedule('purge-agent-memory', '0 * * * *',
--   'DELETE FROM agent_memory WHERE expires_at < NOW()');

-- ── Seed: initial memory namespace examples ────────────────────────────────────
-- INSERT INTO agent_memory (key, value) VALUES
--   ('agent:config:version',  '"1.0.0"'),
--   ('agent:config:timezone', '"America/New_York"')
-- ON CONFLICT DO NOTHING;
