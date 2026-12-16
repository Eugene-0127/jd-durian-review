"""查询缓存测试：数据写入之后，再次读取必须立即看到新结果（不能返回旧缓存）。"""

import tempfile
import unittest

from backend.repository.records import mutate, query
from backend.repository.store import Store
from backend.services.dashboard import dashboard_state


class NoTask:
    last_result = None  # 模拟没有刚结束的采集任务


class CacheTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.store = Store(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def test_writes_invalidate_cached_reads(self):
        before = query(self.store, "products", {})["total"]
        # 连续两次读取应得到相同结果（第二次来自缓存）。
        self.assertEqual(query(self.store, "products", {})["total"], before)
        mutate(self.store, {"kind": "products", "action": "create", "sku": "10001"})
        self.assertEqual(query(self.store, "products", {})["total"], before + 1)
        self.assertEqual(dashboard_state(self.store, NoTask(), "t", True)["counts"]["products"], 1)
        mutate(self.store, {"kind": "products", "action": "delete", "sku": "10001"})
        self.assertEqual(dashboard_state(self.store, NoTask(), "t", True)["counts"]["products"], 0)

    def test_failed_write_keeps_cache(self):
        # 写入失败（回滚）不应递增数据代数，缓存结果保持有效。
        generation = self.store.generation
        with self.assertRaises(ValueError):
            mutate(self.store, {"kind": "products", "action": "update", "sku": "10001"})
        self.assertEqual(self.store.generation, generation)


if __name__ == "__main__":
    unittest.main()
