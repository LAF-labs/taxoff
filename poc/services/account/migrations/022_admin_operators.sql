ALTER TABLE admin_users ADD COLUMN removed_at {{BIGINT}};
ALTER TABLE admin_log ADD COLUMN target TEXT;
CREATE TABLE admin_links (
  token_hash TEXT PRIMARY KEY,
  name TEXT NOT NULL REFERENCES admin_users(name) ON DELETE CASCADE,
  expires_at {{BIGINT}} NOT NULL
);
