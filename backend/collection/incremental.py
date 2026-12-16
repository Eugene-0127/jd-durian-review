"""增量采集的保守提前停止：只做"与已知评价重叠"的检查，不是真正的增量接口。

规则：评价按时间倒序出现；连续两页全部是已知评价，才认为已追上上次采集的位置。
遇到日期格式不明、时间顺序不对时，直接关闭增量，退回全量翻页，宁可多采也不漏采。"""

import re
from datetime import datetime


class Frontier:
    def __init__(self, known=(), enabled=False):
        self.known = set(known)
        self.enabled = enabled and bool(self.known)
        self.previous = None
        self.old_pages = 0
        self.seen = set()
        self.reached = False

    def feed(self, rows):
        if not self.enabled or not rows:
            return
        signature = tuple(str(r.get("platform_id") or "") for r in rows)
        if signature in self.seen:
            return
        self.seen.add(signature)
        all_old = True
        for r in rows:
            raw = str(r.get("review_date") or "")
            if not re.match(r"^\d{4}-\d{2}-\d{2}", raw):
                self.enabled = False
                return
            try:
                stamp = datetime.fromisoformat(raw.replace("Z", "+00:00")).replace(tzinfo=None)
            except ValueError:
                self.enabled = False
                return
            if self.previous is not None and stamp > self.previous:
                self.enabled = False
                return
            self.previous = stamp
            if not r.get("platform_id") or str(r["platform_id"]) not in self.known:
                all_old = False
        self.old_pages = self.old_pages + 1 if all_old else 0
        self.reached = self.old_pages >= 2
