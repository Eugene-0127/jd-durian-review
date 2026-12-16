"""任务调度。只有一个后台线程持有 Playwright 浏览器，网页路由仅把命令放入队列。
导入 JSON 不进入浏览器调度，直接写入数据库。"""

import json
import logging
import threading

from backend.collection.browser_link import close_browser
from backend.collection.collector import BrowserCollector, Cancelled, NeedsAttention
from backend.core.settings import DEFAULTS, MAX_PRODUCTS_PER_BATCH, now


def recover_interrupted(store):
    with store.connect() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""UPDATE runs SET status='needs_attention',message='上次任务中断，点击继续恢复'
            WHERE kind='crawl' AND status IN ('queued','running','waiting')""")
        db.execute("""UPDATE runs SET status='cancelled',message='上次进程已退出'
            WHERE kind<>'crawl' AND status IN ('queued','running','waiting')""")
        db.execute("UPDATE run_items SET status='pending' WHERE status='running'")
    store.prune_tasks()


class Coordinator:
    def __init__(self, store, start_worker=True):
        self.store = store
        self.cancel = threading.Event()
        self.shutdown = threading.Event()
        self.current = None
        self.last_result = None
        self.lock = threading.Lock()
        self.thread = None
        self.pending_imports = {}
        self.playwright = None
        self.browser_context = None
        if start_worker:
            self.thread = threading.Thread(target=self.loop, daemon=True, name="collector-worker")
            self.thread.start()

    def enqueue(self, kind="crawl", cookies=None):
        if kind not in {"crawl", "login", "session"}:
            raise ValueError("不支持的浏览器任务")
        with self.lock:
            run_id = self.store.create_run(kind)
            if cookies:
                self.pending_imports[run_id] = cookies
            # 独立任务（登录、会话导入）不得清除已暂停采集任务的断点。
            self.last_result = None
            return run_id

    def stop(self):
        with self.lock:
            self.cancel.set()
            self.pending_imports.clear()
            self.store.execute(
                "UPDATE runs SET status='cancelled',message='已取消排队任务' WHERE status='queued'"
            )
            self.store.prune_tasks()

    def resume(self):
        with self.lock, self.store.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            if db.execute(
                "SELECT id FROM runs WHERE status IN ('queued','running','waiting')"
            ).fetchone():
                raise ValueError("已有任务正在执行")
            row = db.execute(
                "SELECT id FROM runs WHERE kind='crawl' AND status IN ('needs_attention','cancelled','failed','partial') ORDER BY id DESC LIMIT 1"
            ).fetchone()
            if not row:
                raise ValueError("没有可恢复的采集任务")
            items = db.execute("SELECT status FROM run_items WHERE run_id=?", (row["id"],)).fetchall()
            if items and not any(item["status"] == "pending" for item in items):
                changed = db.execute(
                    "UPDATE run_items SET status='pending' WHERE run_id=? AND status IN ('failed','partial')",
                    (row["id"],),
                ).rowcount
                if not changed:
                    raise ValueError("该任务的商品已处理完毕，可启动新一轮采集")
            db.execute("UPDATE runs SET status='queued',message='等待恢复' WHERE id=?", (row["id"],))
            self.last_result = None
            return row["id"]

    def loop(self):
        from playwright.sync_api import sync_playwright

        with sync_playwright() as playwright:
            self.playwright = playwright
            try:
                while not self.shutdown.is_set():
                    try:
                        with self.store.connect() as db:
                            row = db.execute(
                                "SELECT * FROM runs WHERE kind IN ('crawl','login','session') AND status='queued' ORDER BY id LIMIT 1"
                            ).fetchone()
                        if row:
                            self.execute(dict(row))
                        elif self.browser_context:
                            # 空闲时也轮询浏览器事件，以便及时发现用户手动关闭了窗口。
                            try:
                                pages = self.browser_context.pages
                                if pages:
                                    pages[0].wait_for_timeout(100)
                                else:
                                    self.browser_context = None
                            except Exception:
                                self.browser_context = None
                    except Exception:
                        logging.exception("Worker loop")
                    self.shutdown.wait(1)
            finally:
                close_browser()
                self.browser_context = None
                self.playwright = None

    def execute(self, run):
        if run["kind"] not in {"crawl", "login", "session"}:
            return
        with self.lock:
            with self.store.connect() as db:
                claimed = db.execute(
                    "UPDATE runs SET status='running',started_at=?,message='启动采集浏览器' WHERE id=? AND status='queued'",
                    (now(), run["id"]),
                ).rowcount
            if not claimed:
                return
            self.current = run["id"]
            self.cancel.clear()
        config = {**DEFAULTS, **json.loads(run["config"])}
        config["max_products"] = min(config["max_products"], MAX_PRODUCTS_PER_BATCH)
        collector = BrowserCollector(self.store, run["id"], config, self.cancel)
        status, message = "done", "任务完成"
        try:
            try:
                collector.open(self.playwright, context=self.browser_context)
            except NeedsAttention:
                self.browser_context = None
                raise
            self.browser_context = collector.ctx
            try:
                if run["kind"] == "session":
                    cookies = self.pending_imports.pop(run["id"], None)
                    collector.import_session(cookies)
                    message = "京东会话已导入；浏览器保留，可试采验证商品访问权限"
                elif run["kind"] == "login":
                    collector.login()
                    message = "登录资料已保存；浏览器保留"
                else:
                    self.crawl(collector, run, config)
                    with self.store.connect() as db:
                        counts = {
                            r["status"]: r["n"]
                            for r in db.execute(
                                "SELECT status,count(*) n FROM run_items WHERE run_id=? GROUP BY status",
                                (run["id"],),
                            )
                        }
                    status = (
                        "partial"
                        if any(counts.get(x) for x in ["partial", "failed", "skipped"])
                        else "done"
                    )
                    labels = {
                        "done": "完成",
                        "partial": "部分完成（已保存采集数据）",
                        "failed": "失败",
                        "skipped": "已跳过",
                        "pending": "待采集",
                        "running": "采集中",
                    }
                    message = "；".join(f"{labels.get(k, k)}：{v} 件商品" for k, v in counts.items())
            finally:
                collector.close(keep_open=True)
        except Cancelled:
            status, message = "cancelled", "已停止；已收到的数据已保存，可恢复任务"
        except NeedsAttention as exc:
            status, message = "needs_attention", str(exc)
        except Exception as exc:
            status, message = "failed", str(exc)[:1500]
            logging.exception("Run failed")
        finally:
            self.pending_imports.pop(run["id"], None)
            self.store.execute(
                "UPDATE run_items SET status='pending' WHERE run_id=? AND status='running'", (run["id"],)
            )
            with self.lock:
                self.store.execute(
                    "UPDATE runs SET status=?,message=?,finished_at=? WHERE id=?",
                    (status, message, now(), run["id"]),
                )
                rows = self.store.rows(
                    "SELECT id,kind,status,created_at,message,new_reviews FROM runs WHERE id=?",
                    (run["id"],),
                )
                self.last_result = rows[0] if rows else None
                self.current = None
                self.store.prune_tasks()

    def crawl(self, collector, run, config):
        """执行一轮采集：先发现商品（或使用手动输入的 SKU），再逐个商品采集。
        每个商品的结果立即写入 run_items，中断后可从断点继续。单轮最多处理 max_products 件。"""
        with self.store.connect() as db:
            count = db.execute("SELECT count(*) FROM run_items WHERE run_id=?", (run["id"],)).fetchone()[
                0
            ]
        if not count:
            products = collector.discover()
            for item in products:
                self.store.save_product(run["id"], item, config["region_note"])
            # 一次提交完整的 SKU 队列，避免中断后把部分队列当成完整断点。
            with self.store.connect() as db:
                db.executemany(
                    "INSERT OR IGNORE INTO run_items(run_id,sku,status) VALUES(?,?,'pending')",
                    [(run["id"], item["sku"]) for item in products],
                )
        with self.store.connect() as db:
            items = [
                dict(r)
                for r in db.execute(
                    "SELECT * FROM run_items WHERE run_id=? AND status='pending' ORDER BY rowid",
                    (run["id"],),
                )
            ]
        batch = items[: config["max_products"]]
        for index, item in enumerate(batch):
            if self.cancel.is_set():
                raise Cancelled()
            sku = item["sku"]
            self.store.execute(
                "UPDATE runs SET message=? WHERE id=?",
                (f"处理 {index + 1}/{len(batch)}：SKU {sku}", run["id"]),
            )
            self.store.execute(
                "UPDATE run_items SET status='running',attempts=attempts+1 WHERE run_id=? AND sku=?",
                (run["id"], sku),
            )
            try:
                status, note = collector.collect_product(sku)
            except (Cancelled, NeedsAttention):
                raise
            except Exception as exc:
                collector.check_access()
                status, note = "failed", str(exc)[:2000]
            # 商品和评价在采集时提交。这里保存 SKU 结果，已跳过的商品不会重新排队。
            self.store.execute(
                "UPDATE run_items SET status=?,message=? WHERE run_id=? AND sku=?",
                (status, note, run["id"], sku),
            )
            collector.check_stop()
            if index < len(batch) - 1:
                collector.wait(config["delay_seconds"])
        if len(items) > len(batch):
            raise NeedsAttention(f"已达到本轮 {len(batch)} 件商品上限。剩余商品可手动继续任务。")
