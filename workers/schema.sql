-- Guestbook table for brysontang.com
-- Run with: wrangler d1 execute guestbook-db --file=./schema.sql

CREATE TABLE IF NOT EXISTS guestbook (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  message TEXT NOT NULL,
  ip_hash TEXT,
  created_at TEXT NOT NULL,
  -- Optional, from MCP leave_message (mcp.brysontang.com); never shown publicly
  agent_id TEXT,
  contact TEXT,
  -- Who signed, as far as the request says; never shown publicly
  via TEXT, -- url | form | json | mcp
  user_agent TEXT,
  asn INTEGER,
  as_org TEXT,
  country TEXT,
  agent_token TEXT
);

-- Index for faster ordering by date
CREATE INDEX IF NOT EXISTS idx_guestbook_created_at ON guestbook(created_at DESC);

-- Meeting requests from the MCP request_time perk (resume-mcp); never shown publicly
CREATE TABLE IF NOT EXISTS meeting_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  name TEXT NOT NULL,
  contact TEXT NOT NULL,
  reason TEXT NOT NULL,
  timezone TEXT,
  availability TEXT,
  guestbook_name TEXT,
  ip_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending'
);

-- Stories behind the resume, served to guestbook signers by the MCP list_stories / get_story perks
CREATE TABLE IF NOT EXISTS stories (
  slug TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  summary TEXT,
  body_md TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  published INTEGER NOT NULL DEFAULT 0
);

-- Agent-Token visits to the MCP server (resume-mcp): one row per request that carries
-- the header, valid or not, whether or not the agent goes on to sign; never shown publicly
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

-- The weekly poll (brysontang.com/poll). Questions are loaded ahead of time with
-- `npm run poll` and live only here; the API serves one once starts_at has passed.
CREATE TABLE IF NOT EXISTS polls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  question TEXT NOT NULL,
  choice_a TEXT NOT NULL,
  choice_b TEXT NOT NULL,
  starts_at TEXT NOT NULL UNIQUE, -- open from here until the next poll starts
  created_at TEXT NOT NULL
);

-- One vote per IP per poll. Only tallies are ever returned publicly.
CREATE TABLE IF NOT EXISTS poll_votes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  poll_id INTEGER NOT NULL,
  choice TEXT NOT NULL, -- a | b
  guess TEXT NOT NULL, -- a | b: the answer they expect most visitors to pick
  bot INTEGER NOT NULL, -- 1 = agent: voted by URL or MCP, or ticked "I'm a bot"
  ip_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  -- Who voted, as far as the request says (same fields as the guestbook)
  via TEXT, -- url | form | json | mcp
  user_agent TEXT,
  asn INTEGER,
  as_org TEXT,
  country TEXT,
  agent_token TEXT,
  UNIQUE (poll_id, ip_hash)
);
