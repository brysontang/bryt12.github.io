-- The weekly poll (brysontang.com/poll): one question at a time, two answers.
-- Voters pick an answer and guess which one most visitors will pick.
-- Questions are loaded ahead of time with `npm run poll` and live only here, so the
-- public repo never holds an unopened one. The API serves a poll once starts_at has passed.
-- Run with: wrangler d1 execute brysontang-guestbook --remote --file=./migrations/0005_polls.sql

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
