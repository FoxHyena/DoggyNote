-- One row per browser that turned notifications on. It belongs to the session, so signing out,
-- a password reset or removing the account stops that device's notifications.
CREATE TABLE push_devices (
  endpoint TEXT PRIMARY KEY,
  session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX push_devices_session ON push_devices(session_hash);
-- Notifications waiting for their time. Saving the same id again replaces the earlier one.
CREATE TABLE notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  board_id TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  fire_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX notifications_fire ON notifications(fire_at);
