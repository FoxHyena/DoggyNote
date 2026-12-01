-- Indexed board pages and visible comment authors. The revision lets idle clients
-- reuse a roster without re-reading any objects, including after a profile rename.
CREATE INDEX objects_board_page ON objects(board_id, id);
DROP INDEX objects_board;
CREATE INDEX objects_board_comment_authors ON objects(kind, board_id, json_extract(data,'$.authorId'), owner_id)
  WHERE kind='comment' AND COALESCE(json_extract(data,'$.purged'),0)=0;

INSERT INTO counters(name,value) VALUES('profile_revision',1);

CREATE TRIGGER profile_user_insert AFTER INSERT ON users BEGIN
  UPDATE counters SET value=value+1 WHERE name='profile_revision';
END;
CREATE TRIGGER profile_user_delete AFTER DELETE ON users BEGIN
  UPDATE counters SET value=value+1 WHERE name='profile_revision';
END;
CREATE TRIGGER profile_user_update AFTER UPDATE OF username,display_name ON users
WHEN OLD.username COLLATE BINARY IS NOT NEW.username OR OLD.display_name IS NOT NEW.display_name BEGIN
  UPDATE counters SET value=value+1 WHERE name='profile_revision';
END;

CREATE TRIGGER profile_comment_insert AFTER INSERT ON objects WHEN NEW.kind='comment' BEGIN
  UPDATE counters SET value=value+1 WHERE name='profile_revision';
END;
CREATE TRIGGER profile_comment_delete AFTER DELETE ON objects WHEN OLD.kind='comment' BEGIN
  UPDATE counters SET value=value+1 WHERE name='profile_revision';
END;
CREATE TRIGGER profile_comment_update AFTER UPDATE OF kind,board_id,owner_id,data ON objects
WHEN (OLD.kind='comment' OR NEW.kind='comment') AND (
  OLD.kind IS NOT NEW.kind OR OLD.board_id IS NOT NEW.board_id OR OLD.owner_id IS NOT NEW.owner_id OR
  json_extract(OLD.data,'$.authorId') IS NOT json_extract(NEW.data,'$.authorId') OR
  COALESCE(json_extract(OLD.data,'$.purged'),0) IS NOT COALESCE(json_extract(NEW.data,'$.purged'),0)
) BEGIN
  UPDATE counters SET value=value+1 WHERE name='profile_revision';
END;
