"""SQLite 事务、采集断点与写入。"""

import hashlib
import json
import re
import sqlite3
import threading
from contextlib import contextmanager, nullcontext
from pathlib import Path

from backend.core.settings import (
    DEFAULTS,
    MAX_PRODUCTS_PER_BATCH,
    now,
    validate_settings,
)
from backend.pipeline.identity import resolve_key
from backend.pipeline.media import followup_text, merge_followups, review_photos

from .schema import initialize


class Store:
    """本地 SQLite 数据库的唯一入口：负责连接、事务、断点和写入。"""

    def __init__(self, root):
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)
        self.path = self.root / "durian.sqlite3"
        # 数据代数：每次提交写入都会递增，用于让查询缓存失效。
        self.generation = 0
        self._lock = threading.Lock()
        self._memo = {}
        with self.connect() as db:
            db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY,value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS products(
              sku TEXT PRIMARY KEY,title TEXT NOT NULL DEFAULT '',shop TEXT NOT NULL DEFAULT '',
              url TEXT NOT NULL,price TEXT,first_seen TEXT NOT NULL,last_seen TEXT NOT NULL,
              detail TEXT NOT NULL DEFAULT '{}');
            CREATE TABLE IF NOT EXISTS snapshots(
              id INTEGER PRIMARY KEY,run_id INTEGER,sku TEXT NOT NULL,captured_at TEXT NOT NULL,
              title TEXT,price TEXT,shop TEXT,region_note TEXT,detail TEXT);
            CREATE INDEX IF NOT EXISTS snapshot_sku ON snapshots(sku,captured_at);
            CREATE TABLE IF NOT EXISTS reviews(
              sku TEXT NOT NULL,review_key TEXT NOT NULL,platform_id TEXT,identity_quality TEXT,
              content TEXT NOT NULL,rating INTEGER,review_date TEXT,variant TEXT,append_text TEXT,
              images TEXT,videos TEXT,reference_sku TEXT,first_seen TEXT,last_seen TEXT,
              source TEXT NOT NULL,PRIMARY KEY(sku,review_key));
            CREATE TABLE IF NOT EXISTS review_observations(
              run_id INTEGER,sku TEXT,review_key TEXT,filter_name TEXT,captured_at TEXT,
              PRIMARY KEY(run_id,sku,review_key,filter_name));
            CREATE INDEX IF NOT EXISTS observations_by_tag
              ON review_observations(sku,filter_name,review_key,run_id);
            CREATE INDEX IF NOT EXISTS reviews_platform_identity ON reviews(sku,platform_id);
            CREATE TABLE IF NOT EXISTS review_seller_replies(
              sku TEXT,review_key TEXT,content TEXT NOT NULL,PRIMARY KEY(sku,review_key));
            CREATE TABLE IF NOT EXISTS review_followups(
              sku TEXT,review_key TEXT,entries TEXT NOT NULL,PRIMARY KEY(sku,review_key));
            CREATE TABLE IF NOT EXISTS browser_filter_history(
              entry_key TEXT PRIMARY KEY,run_id INTEGER,sku TEXT NOT NULL,name TEXT NOT NULL,
              captured_at TEXT,display_count TEXT,sample_count INTEGER,local_count INTEGER,status TEXT,reason TEXT);
            CREATE INDEX IF NOT EXISTS browser_filter_history_sku ON browser_filter_history(sku,name);
            CREATE TABLE IF NOT EXISTS runs(
              id INTEGER PRIMARY KEY,kind TEXT NOT NULL,status TEXT NOT NULL,created_at TEXT,
              started_at TEXT,finished_at TEXT,config TEXT,message TEXT,new_reviews INTEGER DEFAULT 0);
            CREATE TABLE IF NOT EXISTS run_items(
              run_id INTEGER,sku TEXT,status TEXT NOT NULL DEFAULT 'pending',attempts INTEGER DEFAULT 0,
              message TEXT DEFAULT '',review_count INTEGER DEFAULT 0,new_reviews INTEGER DEFAULT 0,
              PRIMARY KEY(run_id,sku));
            CREATE TABLE IF NOT EXISTS imports(digest TEXT PRIMARY KEY,run_id INTEGER);
            CREATE TABLE IF NOT EXISTS tag_runs(run_id INTEGER,sku TEXT,name TEXT,display_count TEXT,status TEXT,PRIMARY KEY(run_id,sku,name));
            CREATE INDEX IF NOT EXISTS tag_runs_by_sku ON tag_runs(sku,run_id);
            CREATE TABLE IF NOT EXISTS research_annotations(
              identity TEXT PRIMARY KEY,decision TEXT NOT NULL,score INTEGER,region TEXT NOT NULL,note TEXT NOT NULL);
            """)
            initialize(db)

    @contextmanager
    def connect(self):
        """打开一个连接：正常结束则提交，异常则回滚。提交了写入就递增数据代数。"""
        db = sqlite3.connect(self.path, timeout=30)
        db.row_factory = sqlite3.Row
        try:
            yield db
            db.commit()
            if db.total_changes:
                with self._lock:
                    self.generation += 1
        except BaseException:
            db.rollback()
            raise
        finally:
            db.close()

    def memo(self, key, build):
        """按数据代数缓存只读查询结果。数据未变化时直接返回上次结果。
        注意：必须先读取代数再查询；提交后才递增代数，因此不会缓存到旧数据。"""
        generation = self.generation
        hit = self._memo.get(key)
        if hit and hit[0] == generation:
            return hit[1]
        value = build()
        if len(self._memo) >= 64:  # 条目数量有上限，防止内存无限增长
            self._memo.clear()
        self._memo[key] = (generation, value)
        return value

    def rows(self, sql, args=()):
        with self.connect() as db:
            return [dict(r) for r in db.execute(sql, args)]

    def execute(self, sql, args=()):
        with self.connect() as db:
            return db.execute(sql, args).lastrowid

    def settings(self):
        rows = self.rows("SELECT value FROM settings WHERE key='config'")
        saved = json.loads(rows[0]["value"]) if rows else {}
        settings = {key: saved.get(key, value) for key, value in DEFAULTS.items()}
        settings["max_products"] = min(settings["max_products"], MAX_PRODUCTS_PER_BATCH)
        return settings

    def save_settings(self, data):
        config = validate_settings(data)
        self.execute(
            "INSERT OR REPLACE INTO settings VALUES('config',?)",
            (json.dumps(config, ensure_ascii=False),),
        )
        return config

    @staticmethod
    def last_run_id(db):
        sequence = db.execute("SELECT value FROM settings WHERE key='run_sequence'").fetchone()
        if sequence:
            return int(sequence[0])
        return db.execute("""SELECT coalesce(max(id),0) FROM (
            SELECT max(id) AS id FROM runs UNION ALL SELECT max(run_id) FROM snapshots
            UNION ALL SELECT max(run_id) FROM tag_runs UNION ALL SELECT max(run_id) FROM review_observations
            UNION ALL SELECT max(run_id) FROM browser_filter_history UNION ALL SELECT max(run_id) FROM imports
        )""").fetchone()[0]

    @staticmethod
    def task_number_base(db):
        saved = db.execute("SELECT value FROM settings WHERE key='task_number_base'").fetchone()
        return int(saved[0]) if saved else 0

    def prune_tasks(self, *, cleanup_legacy=False):
        """清理已结束的任务记录。保留仍可恢复的采集断点（未完成的采集任务），删除其余记录。"""
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if cleanup_legacy:
                db.execute("PRAGMA secure_delete=ON")
                db.execute(
                    "INSERT OR REPLACE INTO settings VALUES('run_sequence',?)",
                    (str(self.last_run_id(db)),),
                )
                db.execute("DROP TABLE IF EXISTS events")
                db.execute("DROP TABLE IF EXISTS cleared_task_events")
            db.execute("""DELETE FROM runs WHERE status NOT IN ('queued','running','waiting')
                AND NOT (kind='crawl' AND status IN ('needs_attention','cancelled','failed','partial')
                    AND (NOT EXISTS(SELECT 1 FROM run_items WHERE run_id=runs.id)
                         OR EXISTS(SELECT 1 FROM run_items WHERE run_id=runs.id
                                   AND status IN ('pending','failed','partial'))))""")
            db.execute(
                "DELETE FROM run_items WHERE NOT EXISTS(SELECT 1 FROM runs WHERE id=run_items.run_id)"
            )
            if cleanup_legacy:
                db.execute("""UPDATE runs SET message='有待继续的采集断点'
                           WHERE status IN ('needs_attention','cancelled','failed','partial')""")
                db.execute("UPDATE run_items SET message=''")

    def create_run(self, kind="crawl", config=None):
        """新建一个任务（排队状态）。同一时间只允许一个未结束的任务，任务编号单调递增。"""
        if config is None:
            config = self.settings()
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            active = db.execute(
                "SELECT id FROM runs WHERE status IN ('queued','running','waiting') LIMIT 1"
            ).fetchone()
            if active:
                number = active["id"] - self.task_number_base(db)
                raise ValueError(f"任务 #{number} 尚未结束，请等待或停止当前任务")
            run_id = self.last_run_id(db) + 1
            db.execute("INSERT OR REPLACE INTO settings VALUES('run_sequence',?)", (str(run_id),))
            db.execute(
                "INSERT INTO runs(id,kind,status,created_at,config,message) VALUES(?,?,'queued',?,?,?)",
                (run_id, kind, now(), json.dumps(config, ensure_ascii=False), "等待执行"),
            )
            return run_id

    def save_product(self, run_id, item, region_note, snapshot=False, *, connection=None):
        stamp = now()
        with self.connect() if connection is None else nullcontext(connection) as db:
            old = db.execute("SELECT * FROM products WHERE sku=?", (item["sku"],)).fetchone()
            merged = dict(old) if old else {}
            for key in ["title", "shop", "url", "price"]:
                if item.get(key) not in (None, ""):
                    merged[key] = item[key]
            merged.setdefault("url", f"https://item.jd.com/{item['sku']}.html")
            detail = item.get("detail", {})
            if not detail and old:
                detail = json.loads(old["detail"] or "{}")
            db.execute(
                """INSERT INTO products VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(sku) DO UPDATE SET
                       title=excluded.title,shop=excluded.shop,url=excluded.url,price=excluded.price,
                       last_seen=excluded.last_seen,detail=excluded.detail""",
                (
                    item["sku"],
                    merged.get("title", ""),
                    merged.get("shop", ""),
                    merged["url"],
                    merged.get("price"),
                    stamp,
                    stamp,
                    json.dumps(detail, ensure_ascii=False),
                ),
            )
            if snapshot:
                # 记录本次观察到的价格（即使为空）。不得把旧价格当作新观察值写入。
                db.execute(
                    "INSERT INTO snapshots(run_id,sku,captured_at,title,price,shop,region_note,detail) VALUES(?,?,?,?,?,?,?,?)",
                    (
                        run_id,
                        item["sku"],
                        item.get("captured_at") or stamp,
                        merged.get("title"),
                        item.get("snapshot_price", item.get("price")),
                        merged.get("shop"),
                        region_note,
                        json.dumps(detail, ensure_ascii=False),
                    ),
                )
            override = db.execute(
                "SELECT fields FROM record_overrides WHERE entity='products' AND sku=? AND record_key=''",
                (item["sku"],),
            ).fetchone()
            if override:
                manual = json.loads(override[0])
                fields = {k: manual[k] for k in ["title", "shop", "price"] if k in manual}
                attrs = manual.get("attributes") or json.loads(manual.get("detail") or "{}").get(
                    "attributes"
                )
                if attrs:
                    detail["attributes"] = {**detail.get("attributes", {}), **attrs}
                    fields["detail"] = json.dumps(detail, ensure_ascii=False)
                if fields:
                    db.execute(
                        "UPDATE products SET " + ",".join(k + "=?" for k in fields) + " WHERE sku=?",
                        list(fields.values()) + [item["sku"]],
                    )

    def save_review(
        self, run_id, sku, review, filter_name, *, connection=None, existing_key=None, track_count=False
    ):
        """保存一条评价及其分类标签。
        单条调用（connection 为空）会立即刷新本轮计数；批量调用由 review_batch 统一提交并刷新。
        身份判定见 resolve_key：同一平台评价 ID 合并为一条；无 ID 时用内容指纹区分。"""
        stamp = now()
        platform_id = str(review.get("platform_id") or "").strip()
        quality = "platform_id" if platform_id else "fallback_hash"
        with self.connect() if connection is None else nullcontext(connection) as db:
            key = resolve_key(db, sku, review, existing_key)
            raw = json.dumps(review, ensure_ascii=False, sort_keys=True)
            db.execute(
                "INSERT OR IGNORE INTO raw_reviews VALUES(?,?,?,?,?,?)",
                (run_id, sku, key, hashlib.sha256(raw.encode()).hexdigest(), raw, stamp),
            )
            old = db.execute("SELECT * FROM reviews WHERE sku=? AND review_key=?", (sku, key)).fetchone()
            if old and not platform_id:
                platform_id, quality = old["platform_id"], old["identity_quality"]
            values = dict(review)
            if old:
                if (
                    values.get("source") == "normal_browser_import"
                    and re.match(r"^\d{4}-", old["review_date"] or "")
                    and re.match(r"^\d{2}-\d{2}(?:\s|$)", values.get("review_date") or "")
                ):
                    values["review_date"] = old["review_date"]
                if (
                    values.get("source") == "normal_browser_import"
                    and old["append_text"]
                    and values.get("append_text")
                ):
                    values["append_text"] = "\n".join(
                        dict.fromkeys((old["append_text"] + "\n" + values["append_text"]).splitlines())
                    )
                for k in ["content", "rating", "review_date", "variant", "append_text", "reference_sku"]:
                    if values.get(k) in (None, ""):
                        values[k] = old[k]
                for k in ["images", "videos"]:
                    values[k] = list(dict.fromkeys(json.loads(old[k] or "[]") + (values.get(k) or [])))
            values["images"] = review_photos(values.get("images") or [])
            override = db.execute(
                "SELECT fields FROM record_overrides WHERE entity='reviews' AND sku=? AND record_key=?",
                (sku, key),
            ).fetchone()
            if override:
                values.update(json.loads(override[0]))
            db.execute(
                """INSERT INTO reviews VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(sku,review_key)
            DO UPDATE SET content=excluded.content,rating=excluded.rating,review_date=excluded.review_date,
            variant=excluded.variant,append_text=excluded.append_text,images=excluded.images,videos=excluded.videos,
            reference_sku=excluded.reference_sku,last_seen=excluded.last_seen,
            platform_id=excluded.platform_id,identity_quality=excluded.identity_quality""",
                (
                    sku,
                    key,
                    platform_id,
                    quality,
                    values.get("content", ""),
                    values.get("rating"),
                    values.get("review_date", ""),
                    values.get("variant", ""),
                    values.get("append_text", ""),
                    json.dumps(values.get("images") or [], ensure_ascii=False),
                    json.dumps(values.get("videos") or [], ensure_ascii=False),
                    values.get("reference_sku", ""),
                    stamp,
                    stamp,
                    values.get("source", "network"),
                ),
            )
            if old and platform_id and not old["platform_id"]:
                db.execute(
                    """INSERT OR IGNORE INTO research_annotations
                           SELECT ?,decision,score,region,note FROM research_annotations WHERE identity=?""",
                    ("jd:" + platform_id, f"local:{sku}:{key}"),
                )
            if review.get("seller_reply"):
                db.execute(
                    """INSERT INTO review_seller_replies VALUES(?,?,?)
                           ON CONFLICT(sku,review_key) DO UPDATE SET content=excluded.content""",
                    (sku, key, review["seller_reply"]),
                )
            if review.get("followups"):
                saved = db.execute(
                    "SELECT entries FROM review_followups WHERE sku=? AND review_key=?", (sku, key)
                ).fetchone()
                incoming = [
                    {**entry, "images": review_photos(entry["images"])} for entry in review["followups"]
                ]
                entries = merge_followups(json.loads(saved[0]) if saved else [], incoming)
                db.execute(
                    """INSERT INTO review_followups VALUES(?,?,?)
                           ON CONFLICT(sku,review_key) DO UPDATE SET entries=excluded.entries""",
                    (sku, key, json.dumps(entries, ensure_ascii=False)),
                )
                text = followup_text(entries)
                if text and not (override and "append_text" in json.loads(override[0])):
                    pieces = list(
                        dict.fromkeys(((values.get("append_text") or "") + "\n" + text).splitlines())
                    )
                    db.execute(
                        "UPDATE reviews SET append_text=? WHERE sku=? AND review_key=?",
                        ("\n".join(filter(None, pieces)), sku, key),
                    )
            filters = (filter_name,) if isinstance(filter_name, str) else filter_name
            first_observation = (
                track_count
                and not db.execute(
                    "SELECT 1 FROM review_observations WHERE run_id=? AND sku=? AND review_key=? LIMIT 1",
                    (run_id, sku, key),
                ).fetchone()
            )
            observed = db.executemany(
                "INSERT OR IGNORE INTO review_observations VALUES(?,?,?,?,?)",
                ((run_id, sku, key, name, stamp) for name in filters),
            ).rowcount
            if not old:
                db.execute("UPDATE runs SET new_reviews=new_reviews+1 WHERE id=?", (run_id,))
                db.execute(
                    "UPDATE run_items SET new_reviews=new_reviews+1 WHERE run_id=? AND sku=?",
                    (run_id, sku),
                )
            if observed and connection is None:
                self.refresh_review_counts(db, run_id, sku)
            elif observed and first_observation:
                db.execute(
                    "UPDATE run_items SET review_count=review_count+1 WHERE run_id=? AND sku=?",
                    (run_id, sku),
                )
        return not bool(old), key

    @staticmethod
    def refresh_review_counts(db, run_id, sku=None):
        where = "run_id=?" if sku is None else "run_id=? AND sku=?"
        args = (run_id,) if sku is None else (run_id, sku)
        db.execute(
            """UPDATE run_items SET review_count=(
                       SELECT count(DISTINCT review_key) FROM review_observations o
                       WHERE o.run_id=run_items.run_id AND o.sku=run_items.sku)
                      WHERE """
            + where,
            args,
        )

    @contextmanager
    def review_batch(self, run_id, sku, filter_name):
        """在一个事务中批量保存评价：浏览器继续前先提交已收到的数据。
        单条失败只回滚该条（SAVEPOINT），不影响同批其他评价。"""
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")

            def save(review, filters=filter_name):
                key = resolve_key(db, sku, review)
                db.execute("SAVEPOINT one_review")
                try:
                    return self.save_review(
                        run_id, sku, review, filters, connection=db, existing_key=key, track_count=True
                    )[1]
                except Exception:
                    db.execute("ROLLBACK TO one_review")
                    raise
                finally:
                    db.execute("RELEASE one_review")

            save.key_for = lambda review: resolve_key(db, sku, review)
            yield save
