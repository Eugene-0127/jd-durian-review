"""分页查询与可恢复的人工修改。"""

import json
import uuid
from datetime import datetime

from backend.core.settings import now, sku_from

from .tags import review_tag_sql, tag_counts_sql


def page_rows(db, table, where, params, page, size, order, select=None):
    count = db.execute(f"SELECT count(*) FROM {table} WHERE {where}", params).fetchone()[0]
    statement = select or f"SELECT * FROM {table}"
    rows = db.execute(
        f"{statement} WHERE {where} ORDER BY {order} LIMIT ? OFFSET ?",
        [*params, size, (page - 1) * size],
    )
    return {"rows": [dict(row) for row in rows], "total": count, "page": page, "size": size}


def like_pattern(value):
    return "%" + value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


def query(store, kind, args):
    """分页查询。结果按数据代数缓存，页面轮询和重复翻页不会重复查询数据库。"""
    key = ("records", kind, tuple(sorted((k, tuple(v)) for k, v in args.items())))
    return store.memo(key, lambda: _query(store, kind, args))


def _query(store, kind, args):
    if kind not in ["products", "reviews", "trash", "tags", "snapshots", "tag_history"]:
        raise ValueError("记录类型无效")
    page = max(1, int(args.get("page", ["1"])[0]))
    size = min(100, max(1, int(args.get("size", ["20"])[0])))
    q = str(args.get("q", [""])[0]).strip()[:300]
    where, params = "1=1", []
    if kind == "snapshots":
        where += " AND EXISTS(SELECT 1 FROM active_products p WHERE p.sku=snapshots.sku)"
        if q:
            where += " AND (sku LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\' OR json_extract(CASE WHEN json_valid(detail) THEN detail ELSE '{}' END,'$.selected_variant') LIKE ? ESCAPE '\\')"
            params.extend([like_pattern(q)] * 3)
        bounds = {}
        for key in ["start", "end"]:
            value = args.get(key, [""])[0].strip()
            if value:
                try:
                    bounds[key] = datetime.fromisoformat(value).astimezone()
                except ValueError:
                    raise ValueError("采集时间格式无效") from None
                where += (
                    " AND julianday(captured_at) " + (">=" if key == "start" else "<=") + " julianday(?)"
                )
                params.append(bounds[key].isoformat())
        if len(bounds) == 2 and bounds["start"] > bounds["end"]:
            raise ValueError("开始时间不能晚于结束时间")
        with store.connect() as db:
            return page_rows(
                db, "snapshots", where, params, page, size, "julianday(captured_at) DESC,id DESC"
            )
    if kind == "tags":
        with store.connect() as db:
            where = "t.run_id=(SELECT max(t2.run_id) FROM tag_runs t2 WHERE t2.sku=t.sku) AND EXISTS(SELECT 1 FROM active_products p WHERE p.sku=t.sku)"
            if q:
                where += " AND (t.sku LIKE ? OR t.name LIKE ?)"
                params.extend(["%" + q + "%"] * 2)
            sku = args.get("sku", [""])[0]
            if sku:
                where += " AND t.sku=?"
                params.append(sku)
            return page_rows(
                db,
                "tag_runs t",
                where,
                params,
                page,
                size,
                "t.sku,t.name",
                tag_counts_sql(),
            )
    if kind == "tag_history":
        where = "EXISTS(SELECT 1 FROM active_products p WHERE p.sku=h.sku)"
        if q:
            where += " AND (h.sku LIKE ? ESCAPE '\\' OR h.name LIKE ? ESCAPE '\\')"
            params.extend([like_pattern(q)] * 2)
        if sku := args.get("sku", [""])[0]:
            where += " AND h.sku=?"
            params.append(sku)
        with store.connect() as db:
            return page_rows(
                db,
                "browser_filter_history h",
                where,
                params,
                page,
                size,
                "julianday(h.captured_at) DESC,h.rowid DESC",
            )
    with store.connect() as db:
        columns = "*"
        tag_name = review_tag_sql("o.filter_name")
        tag_filter = f"{tag_name} NOT LIKE '页面%' AND {tag_name} NOT IN ('浏览器导入','全部')"
        if kind == "trash":
            table = "record_flags"
            where = "deleted_at IS NOT NULL"
        else:
            table = "active_" + kind
            if kind == "reviews":
                columns = f"""*,(SELECT group_concat(DISTINCT {tag_name}) FROM review_observations o
                           WHERE o.sku=active_reviews.sku AND o.review_key=active_reviews.review_key
                             AND {tag_filter}) tags,
                           (SELECT content FROM review_seller_replies s
                            WHERE s.sku=active_reviews.sku AND s.review_key=active_reviews.review_key) seller_reply,
                           (SELECT entries FROM review_followups f
                            WHERE f.sku=active_reviews.sku AND f.review_key=active_reviews.review_key) followups"""
            if q:
                cols = (
                    ["sku", "title", "shop"]
                    if kind == "products"
                    else ["sku", "content", "append_text", "variant", "platform_id"]
                )
                where += " AND (" + " OR ".join(c + " LIKE ? ESCAPE '\\'" for c in cols) + ")"
                term = like_pattern(q)
                params.extend([term] * len(cols))
                if kind == "reviews":
                    where = (
                        where[:-1]
                        + " OR EXISTS(SELECT 1 FROM review_observations o WHERE o.sku=active_reviews.sku AND o.review_key=active_reviews.review_key AND o.filter_name LIKE ? ESCAPE '\\'))"
                    )
                    params.append(term)
            rating = args.get("rating", [""])[0]
            if kind == "reviews" and rating:
                if rating not in ["1", "2", "3", "4", "5"]:
                    raise ValueError("评分无效")
                where += " AND rating=?"
                params.append(int(rating))
            if kind == "reviews":
                appended = args.get("append", [""])[0]
                entries = "EXISTS(SELECT 1 FROM review_followups f WHERE f.sku=active_reviews.sku AND f.review_key=active_reviews.review_key AND json_array_length(f.entries)>0)"
                body = """(trim(coalesce(append_text,''))<>'' OR EXISTS(
                    SELECT 1 FROM review_followups f, json_each(f.entries) j
                    WHERE f.sku=active_reviews.sku AND f.review_key=active_reviews.review_key
                    AND trim(coalesce(json_extract(j.value,'$.content'),''))<>''))"""
                tagged = "EXISTS(SELECT 1 FROM review_observations o WHERE o.sku=active_reviews.sku AND o.review_key=active_reviews.review_key AND o.filter_name IN ('追评','页面点击:追评'))"
                if appended == "has":
                    where += " AND (" + body + " OR " + entries + " OR " + tagged + ")"
                elif appended == "body":
                    where += " AND " + body
                elif appended == "tag":
                    where += " AND " + tagged
                elif appended == "none":
                    where += " AND NOT (" + body + " OR " + entries + " OR " + tagged + ")"
                elif appended:
                    raise ValueError("追评筛选无效")
                tag = args.get("tag", [""])[0].strip()[:100]
                if tag:
                    where += f" AND EXISTS(SELECT 1 FROM review_observations o WHERE o.sku=active_reviews.sku AND o.review_key=active_reviews.review_key AND {tag_filter} AND {tag_name} LIKE ? ESCAPE '\\')"
                    params.append(like_pattern(tag))
        order = (
            "deleted_at DESC"
            if kind == "trash"
            else ("last_seen DESC,sku,review_key" if kind == "reviews" else "last_seen DESC,sku")
        )
        result = page_rows(db, table, where, params, page, size, order, f"SELECT {columns} FROM {table}")
        result["available_tags"] = (
            [
                r[0]
                for r in db.execute(
                    f"SELECT DISTINCT {tag_name} AS tag FROM review_observations o JOIN active_reviews r ON r.sku=o.sku AND r.review_key=o.review_key WHERE {tag_filter} ORDER BY tag"
                )
            ]
            if kind == "reviews"
            else []
        )
        return result


def mutate(store, data):
    """人工修改记录：新增、编辑、删除（进入回收站）、恢复。
    每次操作都在同一事务中完成，并写入 edit_log 以便追溯前后数据。
    编辑只记录 record_overrides，导入或重新采集时会按此覆盖，人工修改不会丢失。"""
    kind = data.get("kind")
    if kind not in ["products", "reviews"]:
        raise ValueError("类型无效")
    action = data.get("action")
    if action not in ["create", "update", "delete", "restore"]:
        raise ValueError("操作无效")
    sku = sku_from(data.get("sku", ""))
    if not sku:
        raise ValueError("请填写有效的京东 SKU 或商品链接")
    key = str(data.get("review_key") or "") if kind == "reviews" else ""
    fields = data.get("fields", {})
    if not isinstance(fields, dict):
        raise ValueError("字段格式无效")
    with store.connect() as db:
        db.execute("BEGIN IMMEDIATE")
        where = "sku=?" + (" AND review_key=?" if kind == "reviews" else "")
        params = [sku] + ([key] if kind == "reviews" else [])
        before = db.execute(f"SELECT * FROM {kind} WHERE {where}", params).fetchone()
        if action == "create":
            stamp = now()
            if kind == "products":
                if before:
                    raise ValueError("该 SKU 已存在；若已删除请先从回收站恢复")
                db.execute(
                    "INSERT INTO products VALUES(?,?,?,?,?,?,?,?)",
                    (sku, "", "", "https://item.jd.com/" + sku + ".html", None, stamp, stamp, "{}"),
                )
            else:
                if not db.execute("SELECT sku FROM active_products WHERE sku=?", (sku,)).fetchone():
                    raise ValueError("请先新增或恢复商品")
                key = "manual:" + uuid.uuid4().hex
                params = [sku, key]
                db.execute(
                    "INSERT INTO reviews VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        sku,
                        key,
                        "",
                        "manual",
                        "",
                        None,
                        "",
                        "",
                        "",
                        "[]",
                        "[]",
                        "",
                        stamp,
                        stamp,
                        "manual",
                    ),
                )
        elif not before:
            raise ValueError("记录不存在")
        if action in ["delete", "restore"]:
            db.execute(
                "INSERT INTO record_flags VALUES(?,?,?,?) ON CONFLICT(entity,sku,record_key) DO UPDATE SET deleted_at=excluded.deleted_at",
                (kind, sku, key, now() if action == "delete" else None),
            )
        else:
            allowed = (
                ["title", "shop", "price", "attributes"]
                if kind == "products"
                else ["content", "rating", "review_date", "variant", "append_text"]
            )
            values = {k: fields[k] for k in allowed if k in fields}
            for k, v in list(values.items()):
                if k not in ["rating", "attributes"]:
                    if v is None:
                        values[k] = ""
                    elif not isinstance(v, str) or len(v) > 20000:
                        raise ValueError("文本过长或格式无效")
            if "rating" in values:
                v = values["rating"]
                if v in [None, ""]:
                    values["rating"] = None
                elif str(v) in ["1", "2", "3", "4", "5"]:
                    values["rating"] = int(v)
                else:
                    raise ValueError("评分应为 1 至 5，未知请留空")
            if kind == "products" and "attributes" in values:
                attrs = values.pop("attributes")
                if not isinstance(attrs, dict) or any(
                    not isinstance(k, str) or not isinstance(v, str) or len(v) > 2000
                    for k, v in attrs.items()
                ):
                    raise ValueError("参数格式无效")
                current = db.execute("SELECT detail FROM products WHERE sku=?", (sku,)).fetchone()
                detail = json.loads(current["detail"] or "{}")
                detail["attributes"] = {**detail.get("attributes", {}), **attrs}
                values["detail"] = json.dumps(detail, ensure_ascii=False)
            if values:
                db.execute(
                    f"UPDATE {kind} SET " + ",".join(k + "=?" for k in values) + " WHERE " + where,
                    list(values.values()) + params,
                )
            prior = db.execute(
                "SELECT fields FROM record_overrides WHERE entity=? AND sku=? AND record_key=?",
                (kind, sku, key),
            ).fetchone()
            override = {**(json.loads(prior[0]) if prior else {}), **values}
            if kind == "products" and "attributes" in fields:
                override.pop("detail", None)
                override["attributes"] = {**override.get("attributes", {}), **attrs}
            db.execute(
                "INSERT OR REPLACE INTO record_overrides VALUES(?,?,?,?)",
                (kind, sku, key, json.dumps(override, ensure_ascii=False)),
            )
        after = db.execute(f"SELECT * FROM {kind} WHERE {where}", params).fetchone()
        db.execute(
            "INSERT INTO edit_log(entity,sku,record_key,action,before_data,after_data,created_at) VALUES(?,?,?,?,?,?,?)",
            (
                kind,
                sku,
                key,
                action,
                json.dumps(dict(before), ensure_ascii=False) if before else None,
                json.dumps(dict(after), ensure_ascii=False),
                now(),
            ),
        )
    return {"ok": True, "sku": sku, "review_key": key}
