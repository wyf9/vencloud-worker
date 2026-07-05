CREATE TABLE IF NOT EXISTS user_secrets (
  secret_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  secret TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_secrets_user_id ON user_secrets(user_id);

CREATE TABLE IF NOT EXISTS user_settings (
  settings_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  value BLOB NOT NULL,
  written INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_user_settings_user_id ON user_settings(user_id);
