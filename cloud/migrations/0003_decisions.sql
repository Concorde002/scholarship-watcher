-- Decisions made from the daily email ("Save", "Applied", "Later", "Not for me").
-- The local watcher pulls these on every run; newest decision per item wins.
CREATE TABLE IF NOT EXISTS decisions (
  item_key TEXT PRIMARY KEY,
  action TEXT NOT NULL,
  title TEXT,
  until TEXT,
  created_at TEXT NOT NULL
);
