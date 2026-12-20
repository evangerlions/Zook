-- No triggers, foreign keys or extra indexes on the online write path.
CREATE TABLE IF NOT EXISTS sync_storage_usage (
 region text NOT NULL, uid text NOT NULL, book text NOT NULL,
 bytes bigint NOT NULL, details jsonb NOT NULL,
 PRIMARY KEY(region,uid,book)
);
CREATE INDEX IF NOT EXISTS sync_storage_rank ON sync_storage_usage(region,(book<>''),(-bytes),uid,book);
CREATE INDEX IF NOT EXISTS sync_storage_book ON sync_storage_usage(region,book,(-bytes),uid);
CREATE TABLE IF NOT EXISTS sync_storage_daily (
 region text NOT NULL, day date NOT NULL, report jsonb NOT NULL,
 PRIMARY KEY(region,day)
);
