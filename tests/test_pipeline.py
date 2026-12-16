"""Regression tests on temporary databases. No JD access or installed browser required."""

import csv
import io
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from backend.analysis.research import analyze
from backend.collection import collector
from backend.collection.collector import BrowserCollector, NeedsAttention
from backend.core.settings import filter_quotas
from backend.pipeline.importer import import_dataset
from backend.repository.export import export_csv
from backend.repository.records import mutate, query
from backend.repository.store import Store
from backend.services.coordinator import Coordinator, recover_interrupted
from migrate import migrate

SKU = "10001"


class PageFixture(BrowserCollector):
    def __init__(self, store, run, categories, pause=False):
        super().__init__(store, run["id"], store.settings(), MagicMock())
        self.stop.is_set.return_value = False
        self.page = MagicMock()
        self.page.url = "https://item.jd.com/10001.html"
        self.page.goto.return_value.status = 200
        self.page.evaluate.side_effect = self.evaluate
        self.categories = categories
        self.active = "全部"
        self.visited = []
        self.pause = pause

    def open(self, *args, **kwargs):
        pass

    def evaluate(self, js, *args):
        if js == collector.DETAIL_JS:
            return dict(title="fresh", price="88")
        if js == collector.TAGS_JS:
            return [dict(name=x, count="1200") for x in self.categories]
        if js == collector.DOM_REVIEWS_JS:
            self.visited.append(self.active)
            return [
                dict(
                    platform_id=str(i), content=str(i), rating=5, review_date="2026-12-05", source="dom"
                )
                for i in self.categories[self.active]
            ]
        return True

    def check_access(self):
        self.check_stop()

    def is_delisted(self):
        return False

    def open_reviews(self):
        return True

    def overlay(self):
        return self.page

    def click_text(self, labels, scope=None, settle=2):
        if labels[0] in self.categories:
            self.active = labels[0]
        return True

    def wait(self, n):
        if n == 3 and self.pause:
            raise NeedsAttention("simulated stop")


class PipelineTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(dir=Path(__file__).parent)
        self.addCleanup(self.temp.cleanup)
        self.store = Store(self.temp.name)
        self.co = Coordinator(self.store, False)

    def begin(self, **settings):
        self.store.save_settings({"sku_input": SKU, "max_reviews": 2, "scroll_rounds": 3, **settings})
        self.co.enqueue()
        return self.store.rows("select * from runs")[0]

    def execute(self, fixture):
        with patch("backend.services.coordinator.BrowserCollector", return_value=fixture):
            self.co.execute(self.store.rows("select * from runs where status='queued'")[0])

    def test_collects_discovered_tags_beyond_configured_filters(self):
        categories = {"差评": [1], "好评": [2], "果肉饱满": [3], "甜度适中": [4],
                      "香气浓郁": [5], "包装完好": [6]}
        run = self.begin(filters=["好评"], max_reviews=len(categories))
        fixture = PageFixture(self.store, run, categories)
        self.execute(fixture)
        self.assertEqual(fixture.visited, list(categories))
        rows = query(self.store, "tags", {})["rows"]
        self.assertEqual({row["name"]: row["collected"] for row in rows},
                         dict.fromkeys(categories, 1))
        self.assertEqual(self.co.last_result["status"], "done")

    def test_caps(self):
        run = self.begin(filters=["好评", "差评"], max_reviews=5, filter_limits={"差评": 2})
        self.assertEqual(filter_quotas(self.store.settings()), {"差评": 2, "好评": 3})
        self.execute(PageFixture(self.store, run, {"差评": [1, 2, 3], "好评": [4, 5, 6, 7]}))
        self.assertEqual(self.co.last_result["new_reviews"], 5)
        self.assertEqual(
            filter_quotas({"filters": ["好评", "差评"], "max_reviews": 4}), {"好评": 2, "差评": 2}
        )

    def test_resume_quota(self):
        run = self.begin()
        self.execute(PageFixture(self.store, run, {"全部": [1]}, True))
        self.assertEqual(self.co.last_result["status"], "needs_attention")
        self.co.resume()
        self.execute(PageFixture(self.store, run, {"全部": [2, 3, 1]}))
        self.assertEqual(self.co.last_result["new_reviews"], 2)
        self.assertEqual(query(self.store, "tags", {})["rows"][0]["collected"], 2)

    def test_unfinished_discovery_can_resume(self):
        run = self.begin()
        f = PageFixture(self.store, run, {})
        f.discover = MagicMock(side_effect=NeedsAttention("simulated verification"))
        self.execute(f)
        self.assertEqual(self.co.resume(), run["id"])

    def test_sku_batch(self):
        run = self.begin(sku_input="10001 10002 10003", max_products=2)
        f = PageFixture(self.store, run, {})
        f.collect_product = MagicMock(return_value=("done", ""))
        self.execute(f)
        self.assertEqual(self.co.last_result["status"], "needs_attention")
        self.co.resume()
        self.execute(f)
        self.assertEqual(
            [a.args[0] for a in f.collect_product.call_args_list], ["10001", "10002", "10003"]
        )

    def test_import_never_starts_browser(self):
        self.store.create_run("import")
        recover_interrupted(self.store)
        self.assertFalse(self.store.rows("select id from runs where status='queued'"))

    def test_preserve_conflicts(self):
        for t, r, image in [("10:00:00", 5, "one"), ("16:00:00", 1, "two")]:
            row = dict(
                sku=SKU,
                content="我第一次买这款榴莲",
                time="2026-12-01 " + t,
                spec="3kg",
                score=r,
                images=["https://example.invalid/" + image],
            )
            import_dataset(self.store, {"reviews": [row]})
        self.assertEqual(query(self.store, "reviews", {})["total"], 2)
        self.assertTrue(import_dataset(self.store, {"reviews": [row]})["duplicate"])

    def test_video_only_reviews(self):
        rows = [dict(sku=SKU, time="12-01", videos=["https://example.invalid/" + v]) for v in ["a", "b"]]
        import_dataset(self.store, {"reviews": rows})
        self.assertEqual(query(self.store, "reviews", {})["total"], 2)

    def test_dynamic_catalog(self):
        import_dataset(
            self.store,
            {"products": [{"sku": SKU, "parameters": {"品种": " 暹罗红榴莲 "}}], "reviews": []},
        )
        self.assertEqual(analyze(self.store, {})["varieties"], ["暹罗红"])
        import_dataset(
            self.store,
            {
                "products": [{"sku": "20002", "variety": "金枕头"}],
                "reviews": [
                    dict(sku=SKU, content="好吃", spec="三斤"),
                    dict(sku="20002", content="香甜", spec="暹罗红 2斤"),
                ],
            },
        )
        report = analyze(self.store, {"variety": ["暹罗红"]})
        self.assertEqual(report["preference"]["total"], 2)
        self.assertEqual(set(report["varieties"]), {"暹罗红", "金枕"})
        mutate(self.store, {"kind": "products", "action": "delete", "sku": SKU})
        self.assertEqual(analyze(self.store, {})["varieties"], ["金枕"])

    def test_variety_from_product_and_shared_pool(self):
        products = [
            {"sku": "10001", "parameters": {"品种": "黑刺"}, "title": "榴莲"},
            {"sku": "10002", "parameters": {"品种": "猫山王"}, "title": "榴莲"},
        ]
        rows = [
            dict(sku=sku, id=key, content="香甜", spec=spec)
            for sku, key, spec in [
                ("10001", "1", "尝鲜2.1-2.5斤"),
                ("10002", "2", "【保底5房】AA级珍品5.1-5.5斤"),
                ("10001", "3", "3斤"),
                ("10002", "3", "3斤"),
                ("10001", "4", "金枕头"),
            ]
        ]
        import_dataset(self.store, {"products": products, "reviews": rows})
        report = analyze(self.store, {})
        self.assertEqual(set(report["varieties"]), {"黑刺", "猫山王", "金枕", "品种未确定"})
        self.assertEqual(report["preference"]["total"], 4)
        for name in ("黑刺", "猫山王"):
            data = analyze(self.store, {"variety": [name]})
            self.assertEqual(data["preference"]["total"], 1)
            self.assertEqual(data["variety_basis"]["来源商品推断"], 1)

    def test_cross_sku_and_trash(self):
        dataset = {
            "reviews": [
                dict(sku=k, id="101", content="香甜", categories=["好评"]) for k in [SKU, "20002"]
            ]
        }
        import_dataset(self.store, dataset)
        self.assertEqual(len(self.store.rows("select * from standard_reviews")), 1)
        self.assertEqual(len(self.store.rows("select * from review_links")), 2)
        self.assertEqual(analyze(self.store, {})["preference"]["total"], 1)
        mutate(self.store, {"kind": "reviews", "action": "delete", "sku": SKU, "review_key": "id:101"})
        rows = list(csv.DictReader(io.StringIO(export_csv(self.store, "tags").decode("utf-8-sig"))))
        self.assertEqual(next(x["local_count"] for x in rows if x["sku"] == SKU), "0")
        self.assertEqual(query(self.store, "tags", {"sku": [SKU]})["rows"][0]["local_count"], 0)

    def test_old_snapshot_does_not_overwrite(self):
        for d, p, v in [(11, "120", "3kg"), (10, "55", "1kg")]:
            item = dict(
                sku=SKU, title=v, price=p, selectedVariant=v, capturedAt=f"2026-12-{d}T10:00:00Z"
            )
            import_dataset(self.store, dict(products=[item], reviews=[]))
        self.assertEqual(
            self.store.rows("select title,price from products"), [dict(title="3kg", price="120")]
        )
        self.assertEqual(query(self.store, "snapshots", {})["total"], 2)

    def test_migration_safe(self):
        self.begin()
        target = Path(self.temp.name) / "destination"
        result = migrate(self.store.path, target)
        self.assertEqual(result["integrity"], "ok")
        self.assertEqual(result["counts"]["runs"], 1)
        with self.assertRaises(FileExistsError):
            migrate(self.store.path, target)


if __name__ == "__main__":
    unittest.main()
