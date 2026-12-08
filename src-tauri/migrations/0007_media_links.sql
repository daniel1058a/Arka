CREATE TABLE media_link_categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 60),
    normalized_name TEXT NOT NULL UNIQUE CHECK (length(normalized_name) > 0)
) STRICT;

CREATE TABLE media_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    content_id INTEGER NOT NULL REFERENCES contents(id) ON DELETE CASCADE,
    category_id INTEGER NOT NULL REFERENCES media_link_categories(id) ON DELETE RESTRICT,
    name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
    url TEXT NOT NULL CHECK (length(url) BETWEEN 1 AND 4096 AND substr(url, 1, 8) = 'https://'),
    sort_order INTEGER NOT NULL CHECK (sort_order >= 0)
) STRICT;

CREATE INDEX media_links_content_order ON media_links(content_id, sort_order, id);
CREATE INDEX media_links_category ON media_links(category_id);
