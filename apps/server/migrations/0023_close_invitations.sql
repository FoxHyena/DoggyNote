-- Closed invitations retain their accepted grants. Legacy revocations keep
-- their original meaning. Existing access checks continue to use revoked_at.
ALTER TABLE shares ADD COLUMN closed_at INTEGER;
CREATE TRIGGER board_grant_source_open BEFORE INSERT ON board_grants
WHEN NEW.source_token IS NOT NULL AND EXISTS (
  SELECT 1 FROM shares WHERE token=NEW.source_token AND closed_at IS NOT NULL
)
BEGIN
  SELECT RAISE(ABORT, 'Board invitation is unavailable');
END;
