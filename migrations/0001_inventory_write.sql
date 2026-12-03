CREATE TABLE IF NOT EXISTS inventory_write_drafts (
  key TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('add', 'edit')),
  record_id INTEGER,
  revision TEXT,
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS inventory_write_drafts_expiry ON inventory_write_drafts(expires);

CREATE TABLE IF NOT EXISTS inventory_write_history (
  key TEXT PRIMARY KEY,
  actor TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('add', 'edit')),
  record_id INTEGER NOT NULL,
  before_json TEXT NOT NULL,
  after_json TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS inventory_write_history_record ON inventory_write_history(record_id, created_at);
