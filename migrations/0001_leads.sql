CREATE TABLE IF NOT EXISTS leads (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  name TEXT NOT NULL,
  contact TEXT NOT NULL,
  industry TEXT,
  comment TEXT,
  lang TEXT,
  source_url TEXT
);

CREATE INDEX IF NOT EXISTS idx_leads_created_at ON leads (created_at);
