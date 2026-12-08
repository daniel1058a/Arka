ALTER TABLE media_links ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0 CHECK (favorite IN (0, 1));
ALTER TABLE media_links ADD COLUMN global_order INTEGER NOT NULL DEFAULT 0 CHECK (global_order >= 0);
ALTER TABLE media_links ADD COLUMN created_at TEXT;
ALTER TABLE media_links ADD COLUMN updated_at TEXT;

UPDATE media_links SET global_order = id;
CREATE INDEX media_links_global_order ON media_links(global_order, id);
CREATE INDEX media_links_url ON media_links(url);

DROP TRIGGER contents_start_watch_session;
CREATE TABLE current_watch (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    content_id INTEGER NOT NULL UNIQUE REFERENCES contents(id) ON DELETE CASCADE,
    watched_episodes INTEGER NOT NULL DEFAULT 0 CHECK (watched_episodes BETWEEN 0 AND 4294967295),
    status TEXT NOT NULL DEFAULT 'to_watch' CHECK (status IN ('to_watch', 'watching', 'finished')),
    started_on TEXT,
    finished_on TEXT,
    activity_at TEXT,
    CHECK (started_on IS NULL OR finished_on IS NULL OR started_on <= finished_on),
    CHECK (status <> 'to_watch' OR watched_episodes = 0)
) STRICT;

INSERT INTO current_watch (id, content_id, watched_episodes, status, started_on, finished_on, activity_at)
SELECT id, content_id, watched_episodes, status, started_on, finished_on, activity_at
FROM watch_sessions WHERE active = 1;

DROP TABLE watch_sessions;
ALTER TABLE current_watch RENAME TO watch_sessions;
CREATE INDEX watch_sessions_continue ON watch_sessions(activity_at DESC, id DESC) WHERE status = 'watching';

CREATE TRIGGER contents_start_watch_session AFTER INSERT ON contents
BEGIN
    INSERT INTO watch_sessions (content_id) VALUES (NEW.id);
END;

CREATE TRIGGER watch_sessions_record_activity
AFTER UPDATE OF watched_episodes, status ON watch_sessions
WHEN NEW.watched_episodes <> OLD.watched_episodes OR NEW.status <> OLD.status
BEGIN
    UPDATE watch_sessions SET activity_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
    WHERE id = NEW.id;
END;
