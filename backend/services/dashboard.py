"""管理页概览数据。前端每 3 秒轮询一次，所以数据库部分按数据代数缓存。"""

from backend.core.settings import now
from backend.repository.tags import tag_counts_sql


def _database_part(store, brief):
    """读取概览所需的数据库内容（不含当前进程里的任务状态）。"""
    with store.connect() as db:
        counts = {
            "products": db.execute("SELECT count(*) FROM active_products").fetchone()[0],
            "reviews": db.execute("SELECT count(*) FROM active_reviews").fetchone()[0],
            "snapshots": db.execute(
                "SELECT count(*) FROM snapshots s JOIN active_products p USING(sku)"
            ).fetchone()[0],
        }
        runs = [
            dict(r)
            for r in db.execute(
                "SELECT id,kind,status,created_at,message,new_reviews FROM runs ORDER BY id DESC LIMIT 15"
            )
        ]
        products = [
            dict(r)
            for r in db.execute(
                "SELECT p.*,(SELECT count(*) FROM active_reviews r WHERE r.sku=p.sku) review_count "
                "FROM active_products p ORDER BY last_seen DESC LIMIT 100"
            )
        ]
        tag_query = tag_counts_sql()
        if brief:
            tag_query += (
                " WHERE t.run_id = (SELECT max(tr.run_id) FROM tag_runs tr JOIN active_products USING(sku))"
            )
        tags = [dict(r) for r in db.execute(tag_query + " ORDER BY t.run_id DESC" + ("" if brief else " LIMIT 100"))]
        records = {}
        if not brief:
            records = {
                "reviews": [
                    dict(r)
                    for r in db.execute(
                        "SELECT sku,platform_id,identity_quality,content,rating,review_date,variant,"
                        "append_text,first_seen,source FROM active_reviews ORDER BY first_seen DESC LIMIT 100"
                    )
                ],
                "snapshots": [
                    dict(r) for r in db.execute("SELECT * FROM snapshots ORDER BY id DESC LIMIT 100")
                ],
            }
        return {
            "counts": counts,
            "runs": runs,
            "task_number_base": store.task_number_base(db),
            "products": products,
            "tags": tags,
            "records": records,
            "settings": store.settings(),
        }


def dashboard_state(store, coordinator, token, brief):
    data = store.memo(("dashboard", brief), lambda: _database_part(store, brief))
    runs = data["runs"]
    # 当前进程刚结束的任务可能尚未写入列表，补到最前面。
    latest = coordinator.last_result
    if latest and not any(run["id"] == latest["id"] for run in runs):
        runs = sorted([{**latest, "resumable": False}, *runs], key=lambda run: -run["id"])
    return {
        "token": token,
        "counts": data["counts"],
        "runs": runs,
        "task_number_base": data["task_number_base"],
        "products": data["products"],
        **data["records"],
        "settings": data["settings"],
        "server_time": now(),
        "tags": data["tags"],
    }
