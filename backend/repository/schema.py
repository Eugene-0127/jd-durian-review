"""原有表保留为 SKU 级来源记录，新建去重视图和查询索引。"""


def initialize(db):
    db.executescript("""
    CREATE TABLE IF NOT EXISTS record_flags(entity TEXT,sku TEXT,record_key TEXT,deleted_at TEXT,PRIMARY KEY(entity,sku,record_key));
    CREATE TABLE IF NOT EXISTS record_overrides(entity TEXT,sku TEXT,record_key TEXT,fields TEXT,PRIMARY KEY(entity,sku,record_key));
    CREATE TABLE IF NOT EXISTS edit_log(id INTEGER PRIMARY KEY,entity TEXT,sku TEXT,record_key TEXT,action TEXT,before_data TEXT,after_data TEXT,created_at TEXT);
    CREATE VIEW IF NOT EXISTS active_products AS SELECT p.* FROM products p WHERE NOT EXISTS(SELECT 1 FROM record_flags f WHERE f.entity='products' AND f.sku=p.sku AND f.deleted_at IS NOT NULL);
    CREATE VIEW IF NOT EXISTS active_reviews AS SELECT r.* FROM reviews r WHERE NOT EXISTS(SELECT 1 FROM record_flags f WHERE f.sku=r.sku AND f.deleted_at IS NOT NULL AND (f.entity='products' OR (f.entity='reviews' AND f.record_key=r.review_key)));
    """)
    db.executescript("""
    CREATE INDEX IF NOT EXISTS observation_lookup ON review_observations(sku,review_key,filter_name);
    CREATE INDEX IF NOT EXISTS tag_run_lookup ON tag_runs(run_id DESC,sku,name);
    CREATE INDEX IF NOT EXISTS active_review_display ON reviews(last_seen DESC,sku,review_key);
    CREATE TABLE IF NOT EXISTS raw_reviews(
        run_id INTEGER NOT NULL, sku TEXT NOT NULL, review_key TEXT NOT NULL,
        digest TEXT NOT NULL, payload TEXT NOT NULL, captured_at TEXT NOT NULL,
        PRIMARY KEY(run_id,sku,review_key,digest));
    CREATE VIEW IF NOT EXISTS review_links AS
      SELECT CASE WHEN trim(coalesce(platform_id,''))<>'' AND coalesce(identity_quality,'')<>'manual'
                  THEN 'jd:'||trim(platform_id) ELSE 'local:'||sku||':'||review_key END identity,
             sku,review_key,reference_sku
      FROM active_reviews;
    CREATE VIEW IF NOT EXISTS standard_reviews AS
      SELECT * FROM (
        SELECT l.identity,r.*,row_number() OVER (
          PARTITION BY l.identity ORDER BY (coalesce(r.append_text,'')<>'') DESC,
          length(r.content) DESC,r.last_seen DESC,r.sku,r.review_key) AS position
        FROM review_links l JOIN active_reviews r USING(sku,review_key)
      ) WHERE position=1;
    PRAGMA user_version=2;
    """)
