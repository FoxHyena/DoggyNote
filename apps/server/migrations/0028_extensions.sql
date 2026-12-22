-- Extensions people publish (docs/extensions-prototype.md). The code itself is in R2, by its hash.
CREATE TABLE extensions (
  id TEXT PRIMARY KEY,
  -- Only this person can publish new versions. If their account goes, an admin can still turn it off.
  owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  height INTEGER NOT NULL,
  live_version INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  -- Once approved, later versions go live by themselves.
  approved_at INTEGER,
  off_at INTEGER
);
CREATE TABLE extension_versions (
  extension_id TEXT NOT NULL REFERENCES extensions(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  hash TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (extension_id, version)
);
-- One key per person. It can publish that person's extensions and nothing else.
CREATE TABLE extension_keys (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  last_used_at INTEGER
);
