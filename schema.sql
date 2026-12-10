CREATE TABLE IF NOT EXISTS matches (
  code TEXT PRIMARY KEY,
  game TEXT NOT NULL DEFAULT 'conquest',
  state JSONB NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'waiting',
  result TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_matches_updated ON matches (updated_at);
