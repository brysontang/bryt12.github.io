-- Agent-Token visits to the MCP server (resume-mcp): one row per request that
-- carries the header, valid or not, whether or not the agent goes on to sign.
-- Before this, a token sent on a read-only visit left no trace.
-- Private: nothing here is ever returned publicly.
-- Run with: wrangler d1 execute brysontang-guestbook --remote --file=./migrations/0004_token_visits.sql

CREATE TABLE IF NOT EXISTS token_visits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  session TEXT, -- Mcp-Session-Id, or the fallback hash; groups one visit's requests
  valid INTEGER NOT NULL, -- 1 when the token decoded with an intent
  intent_id TEXT,
  goal TEXT,
  mode TEXT,
  calls TEXT, -- what the request asked for, e.g. "tools/call:get_experience"
  ip_hash TEXT, -- same hash as guestbook.ip_hash for MCP signings
  user_agent TEXT,
  asn INTEGER,
  as_org TEXT,
  country TEXT,
  agent_token TEXT
);

-- For the per-IP hourly cap on rows
CREATE INDEX IF NOT EXISTS idx_token_visits_ip ON token_visits(ip_hash, created_at);
