-- Whether a version's code uses dn.notify, so "Notify me" shows only on cards that may notify.
ALTER TABLE extension_versions ADD COLUMN notifies INTEGER NOT NULL DEFAULT 0;
-- Times an extension card asked for. Kept apart from the notifications they become, so someone who
-- turns notifications on later still gets the ones already set.
CREATE TABLE extension_alarms (
  card_id TEXT NOT NULL,
  key TEXT NOT NULL,
  text TEXT NOT NULL,
  fire_at INTEGER NOT NULL,
  PRIMARY KEY (card_id, key)
);
-- Who chose to be notified by a card. Nobody else can choose it for them.
CREATE TABLE extension_followers (
  card_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (card_id, user_id)
);
CREATE INDEX extension_followers_user ON extension_followers(user_id);
-- Set for a notification from an extension card: everything is checked again as it's sent.
ALTER TABLE notifications ADD COLUMN card_id TEXT;
