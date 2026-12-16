"""同一来源内的稳定键。跨 SKU 由 review_links 关联，冲突记录分开保存。"""

import hashlib
import json

from .media import media_keys


def fallback_key(record, *, legacy=False):
    """无平台 ID 时，用正文、日期、规格、参考商品、图片/视频和星级生成内容指纹（SHA-256）。"""
    parts = [record.get(k) or "" for k in ("content", "review_date", "variant", "reference_sku")]
    images = record.get("identity_images", record.get("images")) or []
    if legacy:
        parts.append(images)
    else:
        parts.extend(
            [
                sorted(media_keys(images, record.get("identity_videos", record.get("videos")) or [])),
                record.get("rating"),
            ]
        )
    return (
        "hash:"
        + hashlib.sha256(json.dumps(parts, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    )


def resolve_key(db, sku, review, existing_key=None):
    """确定一条评价在本商品下的主键（review_key）。
    1. 有平台 ID：优先复用已有记录的键，否则用 "id:平台ID"。
    2. 无平台 ID：先尝试旧版指纹（兼容历史数据），再退回新版指纹。"""
    pid = str(review.get("platform_id") or "").strip()
    if pid:
        old = db.execute(
            """SELECT review_key FROM reviews WHERE sku=? AND platform_id=?
            AND coalesce(identity_quality,'')<>'manual' ORDER BY (review_key=?) DESC,first_seen LIMIT 1""",
            (sku, pid, "id:" + pid),
        ).fetchone()
        return old[0] if old else existing_key or "id:" + pid
    if existing_key:
        return existing_key
    legacy = fallback_key(review, legacy=True)
    saved = db.execute(
        "SELECT rating,videos,platform_id FROM reviews WHERE sku=? AND review_key=?", (sku, legacy)
    ).fetchone()
    if (
        saved
        and not saved["platform_id"]
        and saved["rating"] == review.get("rating")
        and (sorted(json.loads(saved["videos"] or "[]")) == sorted(review.get("videos") or []))
    ):
        return legacy
    return fallback_key(review)
