CREATE TABLE media_link_recency (
    media_link_id INTEGER PRIMARY KEY REFERENCES media_links(id) ON DELETE CASCADE,
    last_opened_at_ms INTEGER NOT NULL CHECK (last_opened_at_ms BETWEEN 0 AND 8640000000000000)
) STRICT;

CREATE INDEX media_link_recency_latest ON media_link_recency(last_opened_at_ms DESC, media_link_id);

CREATE TRIGGER media_links_reset_recency AFTER UPDATE OF url ON media_links
WHEN OLD.url <> NEW.url
BEGIN
    DELETE FROM media_link_recency WHERE media_link_id = NEW.id;
END;
