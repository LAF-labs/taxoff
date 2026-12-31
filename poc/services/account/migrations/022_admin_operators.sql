ALTER TABLE admin_users ADD COLUMN removed_at {{BIGINT}};
UPDATE admin_users SET removed_at = set_at WHERE EXISTS (SELECT 1 FROM admin_log l WHERE l.name = admin_users.name AND l.act = 'operator_removed' AND l.at >= admin_users.set_at);
ALTER TABLE admin_log ADD COLUMN target TEXT;
CREATE TABLE admin_links (
  token_hash TEXT PRIMARY KEY,
  name TEXT NOT NULL REFERENCES admin_users(name) ON DELETE CASCADE,
  expires_at {{BIGINT}} NOT NULL
);
