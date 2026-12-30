-- One shared row for all locations. Reapplying this file cannot rearm a buyer.
CREATE TABLE IF NOT EXISTS guard (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  phase TEXT NOT NULL DEFAULT 'ready' CHECK (phase IN ('ready','sealed','submitted')),
  token TEXT,
  lease INTEGER NOT NULL DEFAULT 0,
  site TEXT,
  order_id TEXT
);
INSERT OR IGNORE INTO guard (id) VALUES (1);
