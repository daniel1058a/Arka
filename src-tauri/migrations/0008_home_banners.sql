ALTER TABLE series ADD COLUMN banner_x INTEGER NOT NULL DEFAULT 50 CHECK (banner_x BETWEEN 0 AND 100);
ALTER TABLE series ADD COLUMN banner_y INTEGER NOT NULL DEFAULT 50 CHECK (banner_y BETWEEN 0 AND 100);
ALTER TABLE series ADD COLUMN banner_width INTEGER CHECK (banner_width BETWEEN 1 AND 6000);
ALTER TABLE series ADD COLUMN banner_height INTEGER CHECK (banner_height BETWEEN 1 AND 6000);
ALTER TABLE series ADD COLUMN banner_key TEXT CHECK (
    (banner_key IS NULL AND banner_width IS NULL AND banner_height IS NULL AND banner_x = 50 AND banner_y = 50)
    OR (banner_key IS NOT NULL AND banner_width IS NOT NULL AND banner_height IS NOT NULL
        AND banner_width * banner_height <= 24000000)
);
CREATE UNIQUE INDEX series_banner_key ON series(banner_key) WHERE banner_key IS NOT NULL;
