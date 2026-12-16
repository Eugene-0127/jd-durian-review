"""从停止写入的旧版数据库创建 v2 副本。任何已有的目标文件都不会被覆盖。"""

import hashlib
import json
import os
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

from backend.core.settings import DATA, ROOT
from backend.pipeline.media import followup_text
from backend.repository.store import Store

TABLES = (
    "products",
    "active_products",
    "reviews",
    "active_reviews",
    "snapshots",
    "review_observations",
    "review_followups",
    "review_seller_replies",
    "tag_runs",
    "browser_filter_history",
    "imports",
    "record_flags",
    "record_overrides",
    "research_annotations",
    "runs",
    "run_items",
    "settings",
    "edit_log",
)


def counts(db):
    return {table: db.execute(f"SELECT count(*) FROM {table}").fetchone()[0] for table in TABLES}


def digest(source):
    with source.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def migrate(source, target_dir):
    source = Path(source).absolute()
    if not source.is_file():
        raise FileNotFoundError("未找到原数据库")
    target_dir = Path(target_dir).resolve()
    dest = target_dir / "durian.sqlite3"
    if dest.exists():
        raise FileExistsError("目标库已存在，已停止迁移以免覆盖新版数据")
    if any(Path(str(source) + suffix).exists() for suffix in ("-wal", "-journal")):
        raise ValueError("请先正常关闭原服务，待数据库完成提交后再迁移，不要手动删除日志")
    initial = digest(source)
    target_dir.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="migration-", dir=target_dir) as work:
        temp = Path(work) / dest.name
        with closing(sqlite3.connect(source.as_uri() + "?mode=ro&immutable=1", uri=True)) as old:
            before = counts(old)
            with closing(sqlite3.connect(temp)) as new:
                old.backup(new)
        store = Store(work)
        repaired = 0
        with store.connect() as db:
            rows = db.execute("""SELECT sku,review_key,entries FROM reviews JOIN review_followups
                USING(sku,review_key) WHERE trim(coalesce(append_text,''))=''
                AND NOT EXISTS(SELECT 1 FROM record_overrides x WHERE x.entity='reviews'
                  AND x.sku=reviews.sku AND x.record_key=reviews.review_key
                  AND json_type(x.fields,'$.append_text') IS NOT NULL)""").fetchall()
            for sku, key, entries in rows:
                text = followup_text(json.loads(entries))
                if text:
                    db.execute(
                        "UPDATE reviews SET append_text=? WHERE sku=? AND review_key=?", (text, sku, key)
                    )
                    repaired += 1
        with store.connect() as db:
            after = counts(db)
            links = db.execute("SELECT count(*) FROM review_links").fetchone()[0]
            unique = db.execute("SELECT count(*) FROM standard_reviews").fetchone()[0]
            health = db.execute("PRAGMA integrity_check").fetchone()[0]
            if health != "ok" or before != after or links != after["active_reviews"]:
                raise RuntimeError("新库与原库核对失败，停止迁移")
            db.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        if initial != digest(source) or any(
            Path(str(source) + suffix).exists() for suffix in ("-wal", "-journal")
        ):
            raise RuntimeError("旧库在复制时发生变化，未发布新库")
        # Staging is on the same volume. A hard link fails atomically if another process created dest.
        if os.name == "nt":
            os.rename(temp, dest)  # Windows refuses to replace a file at dest.
        else:
            os.link(temp, dest)
        return {
            "integrity": health,
            "source_unchanged": True,
            "counts": after,
            "links": links,
            "standard_reviews": unique,
            "recovered_followup_text": repaired,
        }


if __name__ == "__main__":
    try:
        result = migrate(ROOT.parent / "data" / "durian.sqlite3", DATA)
        print(json.dumps(result, ensure_ascii=False, indent=2))
    except (OSError, ValueError, RuntimeError, sqlite3.Error) as exc:
        raise SystemExit(str(exc)) from None
