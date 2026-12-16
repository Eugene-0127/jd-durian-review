"""导入油猴脚本导出的 JSON，写入与 Python 采集器相同的数据表。"""

import hashlib
import html
import json
import re
from collections import defaultdict
from datetime import datetime

from backend.core.settings import now, sku_from
from backend.pipeline.text import normalized, review_text


def objects(value, error):
    if not isinstance(value, list) or any(not isinstance(item, dict) for item in value):
        raise ValueError(error)
    return value


def item_sku(item, error):
    sku = sku_from(item.get("sku", ""))
    if not sku:
        raise ValueError(error)
    return sku


def media_urls(item, key):
    values = item.get(key)
    return (
        [url for url in values if isinstance(url, str) and url.startswith(("https://", "http://"))]
        if isinstance(values, list)
        else []
    )


def review_fields(row):
    content = row.get("content", "")
    if not isinstance(content, str):
        raise ValueError("评价正文必须为文本")
    body, seller_reply = review_text(html.unescape(content))
    append = row.get("append")
    parts = [item for item in append if isinstance(item, dict)] if isinstance(append, list) else []
    follow_up = (
        append
        if isinstance(append, str)
        else "\n".join(str(item.get("content") or item.get("text") or "") for item in parts)
    )
    followups = [
        {
            "id": str(item.get("id") or ""),
            "time": str(item.get("time") or ""),
            "content": str(item.get("content") or item.get("text") or ""),
            "images": media_urls(item, "images"),
            "videos": media_urls(item, "videos"),
        }
        for item in parts
    ]
    score = str(row.get("score"))
    fields = {
        "platform_id": str(row.get("id") or "").strip(),
        "content": body,
        "rating": int(score) if score in {"1", "2", "3", "4", "5"} else None,
        "review_date": str(row.get("time") or ""),
        "variant": str(row.get("spec") or ""),
        "append_text": follow_up,
        "reference_sku": sku_from(row.get("referenceId", "")) or "",
        "seller_reply": str(row.get("sellerReply") or seller_reply),
        "followups": [item for item in followups if any(item.values())],
        "source": "normal_browser_import",
    }
    for key in ("images", "videos"):
        fields[key] = list(dict.fromkeys(url for item in (row, *parts) for url in media_urls(item, key)))
    if parts:
        fields["identity_images"] = media_urls(row, "images")
        fields["identity_videos"] = media_urls(row, "videos")
    categories = row.get("categories")
    tags = (
        tuple(dict.fromkeys(tag.strip() for tag in categories if isinstance(tag, str) and tag.strip()))
        if isinstance(categories, list)
        else ()
    )
    return fields, tags or ("浏览器导入",)


def matching_review(candidates, review, claimed):
    """旧记录此前没有平台 ID，导入时若能唯一对应，则把平台 ID 补到旧记录上。
    只有证据充分且唯一时才补齐（正文、日期、规格、图片、视频一致），否则保持分开。"""
    if not review["platform_id"]:
        return None
    body = normalized(review["content"])
    matches = []
    for old in candidates.get(body, ()):
        if old["platform_id"] or old["review_key"] in claimed:
            continue
        if not body or old["content"] != review["content"]:
            continue
        if any((old[k] or "") != (review[k] or "") for k in ("review_date", "variant", "reference_sku")):
            continue
        if old["rating"] and review["rating"] and old["rating"] != review["rating"]:
            continue
        photos = set(review.get("identity_images", review["images"]))
        videos = set(review.get("identity_videos", review["videos"]))
        if photos != set(json.loads(old["images"] or "[]")) or videos != set(
            json.loads(old["videos"] or "[]")
        ):
            continue
        if (
            photos
            or videos
            or (
                len(body) >= 12
                and review["variant"]
                and re.fullmatch(r"\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d", review["review_date"])
            )
        ):
            matches.append(old["review_key"])
    if len(matches) == 1:
        claimed[matches[0]] = review["platform_id"]
        return matches[0]
    return None


def browser_shop(product):
    reported = str(product.get("shop") or "").strip()
    if reported and re.search(r"[^\d\s]", reported):
        return reported
    lines = [line.strip() for line in str(product.get("detailText") or "").splitlines() if line.strip()]
    for index, line in enumerate(lines):
        match = re.fullmatch(r"(?:店铺|店铺名称)(?:[：:]\s*(.*))?", line)
        if match:
            name = match[1] or (lines[index + 1] if index + 1 < len(lines) else "")
            if (
                len(name) <= 100
                and re.search(r"店|京东|官方|自营", name)
                and name not in {"店铺", "店铺名称"}
            ):
                return name
    return ""


def product_details(db, sku, product, shop):
    if not product:
        return {}
    saved = db.execute("SELECT detail FROM products WHERE sku=?", (sku,)).fetchone()
    detail = json.loads(saved[0] or "{}") if saved else {}
    parameters = product.get("parameters")
    attributes = dict(detail.get("attributes") or detail.get("parameters") or {})
    if isinstance(parameters, dict):
        attributes.update({name: value for name, value in parameters.items() if value not in (None, "")})
    if shop:
        attributes["店铺"] = shop
    elif re.fullmatch(r"[\d\s]+", str(attributes.get("店铺", ""))):
        attributes.pop("店铺", None)
    for field, label in {
        "variety": "品种",
        "origin": "原产地",
        "storage": "贮存条件",
        "brand": "品牌",
    }.items():
        if product.get(field):
            attributes[label] = str(product[field])
    detail["attributes"] = attributes
    for incoming, column in (
        ("selectedVariant", "selected_variant"),
        ("delivery", "delivery"),
        ("promotion", "promotion"),
        ("productForm", "product_form"),
        ("originalPrice", "original_price"),
        ("couponPrice", "coupon_price"),
    ):
        if product.get(incoming):
            detail[column] = str(product[incoming])
    images = [
        item["url"]
        for item in product.get("media") or []
        if isinstance(item, dict)
        and item.get("kind") == "image"
        and isinstance(item.get("url"), str)
        and item["url"].startswith(("https://", "http://"))
    ]
    if images:
        detail["images"] = list(dict.fromkeys([*(detail.get("images") or []), *images]))
    capture = detail.setdefault("browser_capture", {})
    capture.update(
        {
            key: product[key]
            for key in (
                "capturedAt",
                "media",
                "detailText",
                "detailScope",
                "detailEndReached",
                "reviewTotalDisplay",
            )
            if key in product
        }
    )
    return detail


def captured_time(value):
    try:
        return datetime.fromisoformat(str(value)).isoformat()
    except ValueError:
        return ""


def browser_snapshots(db, run, sku, product, item):
    history = objects(product.get("priceHistory", []), "价格历史应为数组")
    if not history and product.get("price"):
        history = [product]
    for offer in history:
        time = captured_time(offer.get("capturedAt"))
        if not time:
            continue
        price = str(offer.get("price") or "").strip()
        region = str(offer.get("deliveryRegion") or "浏览器导入（配送地区未取得）")
        details = {
            column: str(offer.get(field) or "")
            for field, column in (
                ("selectedVariant", "selected_variant"),
                ("delivery", "delivery"),
                ("promotion", "promotion"),
                ("originalPrice", "original_price"),
                ("couponPrice", "coupon_price"),
                ("productForm", "product_form"),
            )
        }
        if offer is product:
            details = {**item["detail"], **details}
        existing = db.execute(
            """SELECT id,detail FROM snapshots WHERE sku=? AND
                              julianday(captured_at)=julianday(?) AND coalesce(price,'')=? AND region_note=?""",
            (sku, time, price, region),
        ).fetchall()
        for row in existing:
            saved = json.loads(row["detail"] or "{}")
            if saved.get("selected_variant", "") == details["selected_variant"]:
                extras = {key: value for key, value in details.items() if value and not saved.get(key)}
                if extras:
                    db.execute(
                        "UPDATE snapshots SET detail=? WHERE id=?",
                        (json.dumps({**saved, **extras}, ensure_ascii=False), row["id"]),
                    )
                break
        else:
            db.execute(
                """INSERT INTO snapshots(run_id,sku,captured_at,title,price,shop,region_note,detail)
                          VALUES(?,?,?,?,?,?,?,?)""",
                (
                    run,
                    sku,
                    time,
                    item["title"],
                    price or None,
                    item["shop"],
                    region,
                    json.dumps(details, ensure_ascii=False),
                ),
            )


def tag_count(value):
    return int(value) if str(value).isdecimal() else None


def import_dataset(store, dataset):
    if not isinstance(dataset, dict):
        raise ValueError("请选择油猴导出的 JSON")
    reviews = objects(dataset.get("reviews"), "油猴 JSON 需包含有效的 reviews 数组")
    products = {
        item_sku(p, "商品编号无效"): p
        for p in objects(dataset.get("products", []), "products 应为商品数组")
    }
    prepared, tags = [], {}
    for sku, product in products.items():
        for tag in objects(product.get("tags") or [], "商品标签格式无效"):
            if isinstance(tag.get("name"), str) and (name := tag["name"].strip()):
                tags[sku, name] = (str(tag.get("count") or ""), "浏览器导入")
    for row in reviews:
        sku = item_sku(row, "评价缺少有效商品编号")
        products.setdefault(sku, {})
        review, categories = review_fields(row)
        prepared.append((sku, review, categories))
        for name in categories:
            if name != "浏览器导入":
                tags.setdefault((sku, name), ("", "浏览器导入"))
    filter_history, latest = {}, {}
    for item in objects(dataset.get("filterRuns") or [], "标签采集记录格式无效"):
        key = (sku_from(item.get("sku", "")), str(item.get("filter") or "").strip())
        if key[0] in products and key[1]:
            captured = captured_time(item.get("time"))
            displayed = item.get("displayCount")
            display = "" if displayed is None else str(displayed)
            status, reason = (str(item.get(field) or "") for field in ("status", "reason"))
            values = (
                *key,
                captured,
                display,
                tag_count(item.get("sampleCount")),
                tag_count(item.get("count")),
                status,
                reason,
            )
            digest = hashlib.sha256(json.dumps(values, ensure_ascii=False).encode()).hexdigest()
            filter_history[digest] = values
            if captured >= latest.get(key, ""):
                count, prior = tags.get(key, ("", "浏览器导入"))
                tags[key] = (display or count, "；".join(filter(None, (status, reason))) or prior)
                latest[key] = captured
    if not products:
        raise ValueError("文件中没有商品或评价")
    # 旧版导入器忽略了标签。指纹中加入版本前缀，使旧文件可以按新规则重新导入一次。
    digest = (
        "browser-v4:"
        + hashlib.sha256(
            json.dumps(
                [
                    {
                        sku: {key: value for key, value in product.items() if key != "detailHtml"}
                        for sku, product in products.items()
                    },
                    prepared,
                    sorted(tags.items()),
                    filter_history,
                ],
                ensure_ascii=False,
                sort_keys=True,
            ).encode()
        ).hexdigest()
    )
    with store.connect() as db:
        prior = db.execute("SELECT run_id FROM imports WHERE digest=?", (digest,)).fetchone()
    if prior:
        return {"run_id": prior[0], "duplicate": True}
    run = store.create_run("import", config={"source": "userscript"})
    try:
        with store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            for sku, product in products.items():
                price = str(product.get("price") or "").strip()
                captured_at = captured_time(product.get("capturedAt"))
                region = str(product.get("deliveryRegion") or "浏览器导入（配送地区未取得）")
                old = db.execute("SELECT 1 FROM products WHERE sku=?", (sku,)).fetchone()
                historical = old and (
                    not captured_at
                    or db.execute(
                        "SELECT 1 FROM snapshots WHERE sku=? AND julianday(captured_at)>julianday(?) LIMIT 1",
                        (sku, captured_at),
                    ).fetchone()
                )
                shop = browser_shop(product)
                item = {
                    "sku": sku,
                    "title": str(product.get("title") or ""),
                    "shop": shop,
                    "price": price,
                    "snapshot_price": price,
                    "captured_at": captured_at,
                    "detail": product_details(db, sku, product, shop),
                }
                if not historical and (product or not old):
                    if item["captured_at"] and (price or product.get("selectedVariant")):
                        item["detail"].pop("listing_status", None)
                    store.save_product(run, item, region, connection=db)
                browser_snapshots(db, run, sku, product, item)
            db.executemany(
                "INSERT INTO run_items(run_id,sku,status) VALUES(?,?,'done')",
                ((run, sku) for sku in products),
            )
            existing, claimed = {}, defaultdict(dict)
            for sku, review, categories in prepared:
                if sku not in existing:
                    index = defaultdict(list)
                    for old in db.execute(
                        """SELECT * FROM reviews WHERE sku=?
                                            AND coalesce(identity_quality,'')<>'manual'""",
                        (sku,),
                    ):
                        index[normalized(review_text(html.unescape(old["content"]))[0])].append(old)
                    existing[sku] = index
                key = matching_review(existing[sku], review, claimed[sku])
                store.save_review(run, sku, review, categories, connection=db, existing_key=key)
            db.executemany(
                "INSERT INTO tag_runs VALUES(?,?,?,?,?)",
                ((run, sku, name, count, status) for (sku, name), (count, status) in tags.items()),
            )
            db.executemany(
                "INSERT OR IGNORE INTO browser_filter_history VALUES(?,?,?,?,?,?,?,?,?,?)",
                ((key, run, *values) for key, values in filter_history.items()),
            )
            store.refresh_review_counts(db, run)
            message = f"导入 {len(products)} 件商品、{len(prepared)} 条评价（数据库自动去重）"
            db.execute(
                "UPDATE runs SET status='done',message=?,finished_at=? WHERE id=?", (message, now(), run)
            )
            db.execute("INSERT INTO imports VALUES(?,?)", (digest, run))
        store.prune_tasks()
        coverage = {
            "rated": sum(review["rating"] is not None for _, review, _ in prepared),
            "tagged": sum(
                any(tag not in {"全部", "浏览器导入"} for tag in names) for _, _, names in prepared
            ),
            "priced": sum(
                bool(p.get("price") or any(offer.get("price") for offer in p.get("priceHistory", [])))
                for p in products.values()
            ),
        }
        return {
            "run_id": run,
            "duplicate": False,
            "products": len(products),
            "reviews": len(prepared),
            "coverage": coverage,
        }
    except Exception:
        store.execute(
            "UPDATE runs SET status='failed',message=?,finished_at=? WHERE id=?",
            ("导入失败，请检查文件", now(), run),
        )
        store.prune_tasks()
        raise
