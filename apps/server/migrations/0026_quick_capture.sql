-- A receipt outlives edits, moves and deletions without retaining the captured content.
CREATE TABLE quick_captures (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, request_hash TEXT NOT NULL);
CREATE TRIGGER quick_capture_replay BEFORE INSERT ON quick_captures
WHEN EXISTS (SELECT 1 FROM quick_captures WHERE id=NEW.id AND (user_id<>NEW.user_id OR request_hash<>NEW.request_hash))
BEGIN
  SELECT RAISE(ABORT, 'Capture ID unavailable');
END;
-- Validate the destination and uploaded image in the same transaction as creation.
-- Replayed receipts are ignored and never revalidate the card's current location.
CREATE TRIGGER quick_capture_destination AFTER INSERT ON quick_captures
BEGIN
  SELECT RAISE(ABORT, 'Capture Inbox unavailable') WHERE NOT EXISTS (
    SELECT 1 FROM objects WHERE id='toybox:' || NEW.user_id AND kind='board'
      AND (owner_id IS NULL OR owner_id=NEW.user_id) AND json_extract(data,'$.parentId') IS NULL
      AND NOT COALESCE(json_extract(data,'$.deletedAt'),0) AND NOT COALESCE(json_extract(data,'$.purged'),0)
  );
  SELECT RAISE(ABORT, 'Capture image unavailable') WHERE EXISTS (
    SELECT 1 FROM objects card, json_each(card.data,'$.content.sizes') rendition
    WHERE card.id=NEW.id AND json_extract(card.data,'$.type')='image' AND NOT EXISTS (
      SELECT 1 FROM assets WHERE id=json_extract(card.data,'$.content.assetId') AND assets.size=rendition.value AND created_by=NEW.user_id
    )
  );
END;
