-- Polishd Hub initial D1 schema (v1)
-- Note: app_memberships is intentionally deferred from v1; OWNER_EMAILS is the single authorization mechanism.

CREATE TABLE IF NOT EXISTS apps (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  origins TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  retention_days INTEGER NOT NULL DEFAULT 30,
  capture_sample_rate REAL NOT NULL DEFAULT 1,
  settings TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  disabled_at INTEGER
);

CREATE TABLE IF NOT EXISTS ingest_keys (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id),
  prefix TEXT NOT NULL,
  secret_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  rotated_at INTEGER,
  revoked_at INTEGER,
  last_used_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_ingest_keys_app_id ON ingest_keys(app_id, created_at);

CREATE TABLE IF NOT EXISTS ingest_batches (
  app_id TEXT NOT NULL REFERENCES apps(id),
  batch_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  event_count INTEGER NOT NULL,
  build TEXT,
  received_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  reason TEXT,
  PRIMARY KEY (app_id, batch_id)
);

CREATE INDEX IF NOT EXISTS idx_ingest_batches_app_received ON ingest_batches(app_id, received_at);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id TEXT NOT NULL REFERENCES apps(id),
  batch_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  type TEXT NOT NULL,
  ts INTEGER NOT NULL,
  path TEXT NOT NULL,
  selector TEXT,
  component TEXT,
  text TEXT,
  value REAL,
  meta TEXT,
  received_at INTEGER NOT NULL,
  build TEXT
);

CREATE INDEX IF NOT EXISTS idx_events_app_received ON events(app_id, received_at);
CREATE INDEX IF NOT EXISTS idx_events_app_path_received ON events(app_id, path, received_at);
CREATE INDEX IF NOT EXISTS idx_events_app_type_received ON events(app_id, type, received_at);
CREATE INDEX IF NOT EXISTS idx_events_app_session_received ON events(app_id, session_id, received_at);
CREATE INDEX IF NOT EXISTS idx_events_app_build_received ON events(app_id, build, received_at);

CREATE TABLE IF NOT EXISTS app_meta (
  app_id TEXT NOT NULL REFERENCES apps(id),
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, key)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  app_id TEXT,
  target_type TEXT,
  target_id TEXT,
  meta TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_log_app_created ON audit_log(app_id, created_at);

CREATE TABLE IF NOT EXISTS security_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  app_id TEXT,
  key_prefix TEXT,
  reason TEXT NOT NULL,
  ip_hash TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_security_events_created ON security_events(created_at);

CREATE TABLE IF NOT EXISTS daily_page_rollups (
  app_id TEXT NOT NULL REFERENCES apps(id),
  day TEXT NOT NULL,
  path TEXT NOT NULL,
  daily_sessions INTEGER NOT NULL DEFAULT 0,
  page_views INTEGER NOT NULL DEFAULT 0,
  rage_clicks INTEGER NOT NULL DEFAULT 0,
  dead_clicks INTEGER NOT NULL DEFAULT 0,
  scroll_depth_sum REAL NOT NULL DEFAULT 0,
  scroll_depth_count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (app_id, day, path)
);

CREATE INDEX IF NOT EXISTS idx_daily_page_rollups_app_day ON daily_page_rollups(app_id, day);

CREATE TABLE IF NOT EXISTS daily_type_rollups (
  app_id TEXT NOT NULL REFERENCES apps(id),
  day TEXT NOT NULL,
  type TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (app_id, day, type)
);

CREATE INDEX IF NOT EXISTS idx_daily_type_rollups_app_day ON daily_type_rollups(app_id, day);

CREATE TABLE IF NOT EXISTS snapshot_runs (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id),
  actor TEXT NOT NULL,
  origin TEXT NOT NULL,
  status TEXT NOT NULL,
  requested_routes TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  error_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_snapshot_runs_app_created ON snapshot_runs(app_id, created_at);

CREATE TABLE IF NOT EXISTS snapshots (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES snapshot_runs(id),
  app_id TEXT NOT NULL REFERENCES apps(id),
  route TEXT NOT NULL,
  device TEXT NOT NULL,
  theme TEXT NOT NULL,
  status TEXT NOT NULL,
  object_key TEXT,
  width INTEGER,
  height INTEGER,
  hash TEXT,
  created_at INTEGER NOT NULL,
  failure_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_snapshots_app_run ON snapshots(app_id, run_id);

CREATE TABLE IF NOT EXISTS ai_runs (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id),
  actor TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  status TEXT NOT NULL,
  input_hash TEXT NOT NULL,
  output_json TEXT,
  token_usage_json TEXT,
  created_at INTEGER NOT NULL,
  completed_at INTEGER,
  error_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_runs_app_created ON ai_runs(app_id, created_at);

CREATE TABLE IF NOT EXISTS exports (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id),
  actor TEXT NOT NULL,
  status TEXT NOT NULL,
  object_key TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  error_reason TEXT
);

CREATE INDEX IF NOT EXISTS idx_exports_app_created ON exports(app_id, created_at);
