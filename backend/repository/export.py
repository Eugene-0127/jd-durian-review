"""CSV 导出使用与管理页一致的有效记录范围。"""

import csv
import io
import json
import re

from .tags import tag_counts_sql


def export_csv(store, kind):
    queries = {
        "products": "SELECT * FROM active_products ORDER BY last_seen DESC",
        "reviews": """SELECT r.*,s.content AS seller_reply,f.entries AS followups FROM active_reviews r
                      LEFT JOIN review_seller_replies s USING (sku,review_key)
                      LEFT JOIN review_followups f USING (sku,review_key) ORDER BY r.first_seen DESC""",
        "snapshots": "SELECT s.* FROM snapshots s JOIN active_products p USING(sku) ORDER BY julianday(s.captured_at) DESC,s.id DESC",
        "tags": tag_counts_sql() + " ORDER BY run_id DESC,sku,name",
        "tag_history": """SELECT h.run_id,h.sku,h.name,h.captured_at,h.display_count,h.sample_count,
                          h.local_count,h.status,h.reason FROM browser_filter_history h
                          JOIN active_products p ON p.sku=h.sku ORDER BY julianday(h.captured_at) DESC,h.rowid DESC""",
    }
    if kind not in queries:
        raise ValueError("导出类型无效")
    stream = io.StringIO(newline="")
    stream.write("\ufeff")
    writer = csv.writer(stream)
    with store.connect() as db:
        cur = db.execute(queries[kind])
        rows = cur.fetchall()
        extras = []
        attributes = []
        if kind == "products":
            for row in rows:
                detail = json.loads(row["detail"] or "{}")
                attrs = detail.get("attributes") or detail.get("parameters") or {}
                attributes.append(attrs)
                for key in attrs:
                    if key not in extras:
                        extras.append(key)
        writer.writerow(
            [d[0] for d in cur.description]
            + [("'" + x if re.match(r"^\s*[=+@-]", x) else x) for x in extras]
        )
        for index, row in enumerate(rows):
            safe = []
            for cell in list(row) + (
                [attributes[index].get(k, "") for k in extras] if kind == "products" else []
            ):
                value = "" if cell is None else str(cell)
                if re.match(r"^[\s]*[=+@-]", value):
                    value = "'" + value
                safe.append(value)
            writer.writerow(safe)
    return stream.getvalue().encode("utf-8")
