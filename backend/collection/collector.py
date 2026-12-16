"""浏览器采集。只处理用户指定的评价分类，并在每批提交后核对断点。"""

import re
import time
from collections import deque
from urllib.parse import quote, urlparse

from playwright.sync_api import Error as PlaywrightError

from backend.core.settings import filter_quotas, parse_targets, sku_from
from backend.pipeline.media import merge_followups, review_photos

from .browser_link import BrowserConnectionError, close_browser, open_browser
from .incremental import Frontier
from .page_scripts import DETAIL_JS, DOM_REVIEWS_JS, PRODUCTS_JS, TAGS_JS
from .payload import MEDIA_TAG, extract_reviews, parse_payload
from .star_rating import rating_from_image, rating_from_url


class Cancelled(Exception):
    pass


class NeedsAttention(Exception):
    pass


class ProductSkipped(Exception):
    pass


RISK_HOST = "pc-frequent-pro.pf.jd.com"
REVIEW_CARDS = ".jdc-pc-rate-card, .comment-item, [class*=rateListContainer]"


class BrowserCollector:
    def __init__(self, store, run_id, config, stop):
        self.store, self.run_id, self.config, self.stop = store, run_id, config, stop
        self.ctx = None
        self.page = None
        self.current_sku = None
        self.product_redirected = False
        self.tag_cap = None
        self.tag_keys = set()
        self.write_error = None
        self.rate_limited = False
        self.star_image_cache = {}
        self.review_requests = deque(maxlen=16)
        self.network_reviews = {}

    def check_stop(self):
        if self.write_error is not None:
            raise NeedsAttention(
                "评价写入失败，本轮已暂停。请检查本地磁盘和数据库后恢复。"
            ) from self.write_error
        if self.rate_limited:
            raise NeedsAttention("京东返回了访问频率限制，本轮已暂停。")
        if self.stop.is_set():
            raise Cancelled()

    def wait(self, seconds):
        until = time.monotonic() + seconds
        while time.monotonic() < until:
            if self.current_sku:
                self.check_access()
            else:
                self.check_stop()
            self.page.wait_for_timeout(min(500, max(1, int((until - time.monotonic()) * 1000))))
        self.check_stop()

    def open(self, playwright, context=None):
        if context is None:
            try:
                context = open_browser(playwright, self.store.root)
            except BrowserConnectionError as exc:
                raise NeedsAttention(str(exc)) from exc
        self.ctx = context
        try:
            self.page = self.collector_page(context)
            self.page.set_default_timeout(5000)
            self.page.on("framenavigated", self.frame_navigated)
            self.page.on("load", self.record_product_redirect)
            self.page.on("response", self.observe_rate_limit)
            self.page.on("requestfinished", self.observe_review_request)
        except PlaywrightError:
            raise NeedsAttention("采集页面已关闭，请重新点击「连接 / 登录」。") from None

    def collector_page(self, context):
        # 优先复用上次标记过的采集标签页；否则使用空白页，最后才新开一个。
        for page in context.pages:
            if page.is_closed():
                continue
            try:
                if page.evaluate("window.name") == "durian-collector":
                    return page
            except PlaywrightError:
                continue
        page = next((p for p in context.pages if not p.is_closed() and p.url == "about:blank"), None)
        if page is None:
            page = context.new_page()
        page.evaluate("window.name='durian-collector'")
        return page

    def frame_navigated(self, frame):
        if frame == self.page.main_frame:
            self.record_product_redirect()

    def record_product_redirect(self, _page=None):
        # 保留本商品曾命中风控的事实，即使页面随后自行跳走也照样跳过。
        if self.current_sku and urlparse(self.page.url).hostname == RISK_HOST:
            self.product_redirected = True

    def observe_rate_limit(self, response):
        # 只读取响应状态与域名，供访问保护使用。
        if response.status == 429:
            host = urlparse(response.url).hostname or ""
            if host == "jd.com" or host.endswith(".jd.com"):
                self.rate_limited = True

    def observe_review_request(self, request):
        if not self.current_sku or request.resource_type not in ("xhr", "fetch", "script"):
            return
        url = urlparse(request.url)
        host = url.hostname or ""
        if (host == "jd.com" or host.endswith(".jd.com")) and re.search(
            r"comment|pc-rate|review", url.path + "?" + url.query, re.I
        ):
            self.review_requests.append(request)

    def enrich_review_media(self, rows):
        for _ in range(len(self.review_requests)):
            request = self.review_requests.popleft()
            try:
                response = request.response()
                if not response or not response.ok:
                    continue
                payload = parse_payload(response.text())
            except (PlaywrightError, UnicodeError):
                continue
            for review in extract_reviews(payload):
                if not (review["images"] or review["videos"] or review["followups"]):
                    continue
                platform_id = review["platform_id"]
                date = re.match(r"^(?:\d{4}-)?(\d{2}-\d{2})", review["review_date"])
                text = review["content"].strip()
                lookup = (platform_id, text, date[1] if date else "")
                previous = self.network_reviews.get(lookup)
                if previous:
                    for kind in ("images", "videos"):
                        review[kind] = list(dict.fromkeys(previous[kind] + review[kind]))
                    review["followups"] = merge_followups(previous["followups"], review["followups"])
                self.network_reviews[lookup] = review

        for row in rows:
            platform_id = row["platform_id"]
            date = re.match(r"^(?:\d{4}-)?(\d{2}-\d{2})", row["review_date"])
            if platform_id:
                matches = [
                    review for (key, _, _), review in self.network_reviews.items() if key == platform_id
                ]
            else:
                text = row["content"].strip()
                matches = [
                    review
                    for (_, body, day), review in self.network_reviews.items()
                    if date
                    and day == date[1]
                    and len(text) >= 12
                    and body == text
                    and (
                        len(row["review_date"]) < 10
                        or len(review["review_date"]) < 10
                        or row["review_date"][:10] == review["review_date"][:10]
                    )
                ]
                if len(matches) != 1:
                    continue
            for review in matches:
                for kind in ("images", "videos"):
                    row[kind] = list(dict.fromkeys((row.get(kind) or []) + review[kind]))
                row["followups"] = merge_followups(row.get("followups") or [], review["followups"])

    def close(self, keep_open=False):
        if self.page:
            try:
                self.page.remove_listener("framenavigated", self.frame_navigated)
                self.page.remove_listener("load", self.record_product_redirect)
                self.page.remove_listener("response", self.observe_rate_limit)
                self.page.remove_listener("requestfinished", self.observe_review_request)
            except PlaywrightError:
                pass
        if not keep_open:
            close_browser()

    def blocked(self):
        url = self.page.url.lower()
        if any(
            x in url for x in ["passport.jd.com", "login.jd.com", "safe.jd.com", "captcha", "pf.jd.com"]
        ):
            return True
        notice = self.page.get_by_text(
            re.compile(r"请完成.{0,6}(?:安全验证|人机验证|验证)|请.{0,8}(?:拖动|滑动)滑块|^安全验证$")
        ).first
        challenge = self.page.locator(
            'iframe[src*="captcha"], iframe[src*="verify"], .JDJRV-wrap, .JDJRV-slide'
        ).first
        return notice.is_visible() or challenge.is_visible()

    def check_jd_error_page(self):
        host = urlparse(self.page.url).hostname or ""
        if (host == "jd.com" or host.endswith(".jd.com")) and self.page.get_by_text(
            "当前页面异常", exact=True
        ).first.is_visible():
            raise NeedsAttention(
                "专用 Edge 显示京东「当前页面异常」。已暂停，请在该窗口手动刷新检查。"
                "京东页面恢复后，再点击「连接 / 登录」或「继续任务」。"
            )

    def check_access(self):
        self.record_product_redirect()
        if self.product_redirected:
            raise ProductSkipped(f"检测到京东风控跳转 {RISK_HOST}，已跳过该商品。")
        self.check_stop()
        self.check_jd_error_page()
        unavailable = self.page.get_by_text(
            re.compile(r"^页面正在维修中[，,]?\s*请稍后重试$")
        ).first.is_visible()
        if unavailable:
            raise NeedsAttention("京东网页评价暂不可用（页面提示维修中）。已保留本轮进度，稍后可恢复。")
        rate_limited = (
            "pf.jd.com" in self.page.url.lower()
            or self.page.get_by_text(
                re.compile(r"访问频繁导致无法搜索|访问过于频繁|访问太频繁|请求过于频繁")
            ).first.is_visible()
        )
        if rate_limited:
            raise NeedsAttention(
                "京东提示访问频繁，已停止本轮请求。请稍后再试；系统不会自动反复重试该限制。"
            )
        if self.blocked():
            raise NeedsAttention(
                "检测到京东登录或安全验证，本轮已暂停。请在采集窗口手动完成后点击「继续任务」。"
            )

    def login(self):
        try:
            self.page.bring_to_front()
            response = self.page.goto(
                "https://www.jd.com/", wait_until="domcontentloaded", timeout=30000
            )
        except PlaywrightError as exc:
            if self.page.is_closed():
                raise NeedsAttention("采集窗口已关闭，请重新点击「连接 / 登录」。") from exc
            raise NeedsAttention(
                "浏览器已打开，但京东页面未能加载。请在采集窗口检查网络并重新打开京东。"
            ) from exc
        if response and response.status >= 400:
            raise NeedsAttention(
                f"京东暂时无法打开（HTTP {response.status}），请在采集窗口查看页面提示。"
            )
        self.check_jd_error_page()
        self.store.execute(
            "UPDATE runs SET status='waiting',message='请在打开的 Edge 中登录京东' WHERE id=?",
            (self.run_id,),
        )
        for _ in range(300):
            self.wait(2)
            self.check_jd_error_page()
            cookies = self.ctx.cookies("https://www.jd.com")
            if (
                any(c["name"] in ["thor", "pt_key"] and c.get("value") for c in cookies)
                and not self.blocked()
            ):
                try:
                    self.page.evaluate(
                        """()=>{const note=document.createElement('div');note.textContent='榴莲观察：登录资料已保存。此窗口将保留，可回到管理页面开始采集。';Object.assign(note.style,{position:'fixed',top:'15px',left:'10%',width:'80%',padding:'20px',background:'#285b40',color:'white',zIndex:'2147483647',fontSize:'18px'});document.body.append(note);setTimeout(()=>note.remove(),15000)}"""
                    )
                except Cancelled:
                    raise
                except Exception:
                    pass
                return
        raise NeedsAttention("登录等待超时，可再次点击登录")

    def import_session(self, cookies):
        if not cookies:
            raise NeedsAttention("会话导入内容未保留，请在本地管理页重新导入")
        try:
            self.ctx.add_cookies(cookies)
        except Exception:
            raise ValueError("会话导入失败，请检查 Cookie JSON 格式或改用扫码登录") from None
        self.page.goto("https://www.jd.com/", wait_until="domcontentloaded", timeout=30000)
        self.wait(4)
        self.check_jd_error_page()

    def discover(self):
        explicit = parse_targets(self.config["sku_input"])
        if self.config["sku_input"].strip() and not explicit:
            raise ValueError("没有识别到有效商品 ID 或 item.jd.com 商品链接")
        if explicit:
            return [{"sku": sku, "url": f"https://item.jd.com/{sku}.html"} for sku in explicit]
        self.check_access()
        result = {}
        excludes = [x.strip() for x in re.split(r"[,，\n]", self.config["exclude_words"]) if x.strip()]
        for index in range(self.config["search_pages"]):
            url = f"https://search.jd.com/Search?keyword={quote(self.config['keyword'])}&enc=utf-8&page={index * 2 + 1}"
            response = self.page.goto(url, wait_until="domcontentloaded", timeout=45000)
            if response and response.status == 429:
                self.rate_limited = True
            self.check_access()
            self.wait(4)
            for _ in range(5):
                self.check_access()
                for item in self.page.evaluate(PRODUCTS_JS):
                    if any(word in item.get("title", "") for word in excludes):
                        continue
                    result[item["sku"]] = item
                if len(result) >= self.config["max_products"]:
                    break
                self.page.mouse.wheel(0, 800)
                self.wait(2)
            if len(result) >= self.config["max_products"]:
                break
            self.wait(self.config["delay_seconds"])
        if not result:
            raise NeedsAttention(
                "未提取到商品。请检查浏览器中的登录、验证和搜索页面；也可手动填写商品 ID 后采集"
            )
        return list(result.values())[: self.config["max_products"]]

    def click_text(self, labels, scope=None, settle=2):
        for label in labels:
            candidates = (scope if scope is not None else self.page).get_by_text(label, exact=True)
            for i in range(min(candidates.count(), 10)):
                loc = candidates.nth(i)
                if loc.is_visible():
                    self.check_access()
                    # 由 Playwright 等待控件可点击并执行原生点击。
                    loc.click(timeout=4000)
                    self.check_access()
                    if settle:
                        self.wait(settle)
                        self.check_access()
                    return True
        return False

    def filter_selected(self, area, label):
        # 切换未得到确认时，绝不能把上一个分类的结果记到当前分类名下。
        return area.evaluate(
            """(root, label) => {
            const labels = [...root.querySelectorAll('button,li,span,div,a')].filter(
                n => n.getClientRects().length && n.textContent.trim()===label);
            return labels.some(n=>{
                for(let i=0; n && n!==root && i<4; i++,n=n.parentElement){
                    if(n.matches('[aria-selected="true"],[aria-pressed="true"],[aria-checked="true"],[data-active="true"]')
                      || /(^|[-_\\s])(active|selected|checked)([-_\\s]|$)/i.test(n.className))return true;
                }
                return false;
            });
        }""",
            label,
        )

    def open_reviews(self):
        labels = [
            re.compile(r"^(?:全部评价|查看全部评价)(?:\s*[（(]?\s*\d.*)?$"),
            re.compile(r"^(?:商品评价|评价)(?:\s*[（(]?\s*\d.*)?$"),
        ]
        self.check_access()
        if self.page.locator(REVIEW_CARDS).first.is_visible():
            return True
        if not self.click_text(labels, settle=0):
            return False
        # 只检查加载结果，等待期间不再次点击评价入口。
        for delay in (2, 1, 1):
            self.wait(delay)
            self.check_access()
            if self.page.locator(REVIEW_CARDS).first.is_visible():
                return True
        return False

    def is_delisted(self):
        return self.page.get_by_text(re.compile(r"商品已下架")).first.is_visible()

    def overlay(self):
        for selector in ['[class*="_rateListBox"]', ".jdc-page-overlay", "#comment"]:
            loc = self.page.locator(selector).first
            if loc.count() and loc.is_visible():
                return loc
        return None

    def resolve_ratings(self, rows):
        # 先按已知图片地址取星数；未知地址则在页面环境中下载图片，按内容统计红色星位。
        for row in rows:
            src = row.pop("star_image", "")
            if row.get("rating") is not None or not src:
                continue
            rating = rating_from_url(src)
            if rating is None:
                if src not in self.star_image_cache:
                    self.star_image_cache[src] = rating_from_image(self.fetch_bytes(src))
                rating = self.star_image_cache[src]
            row["rating"] = rating

    def fetch_bytes(self, url):
        import base64

        try:
            encoded = self.page.evaluate(
                """async (u) => {
                const r = await fetch(u);
                if (!r.ok) return '';
                const buf = new Uint8Array(await r.arrayBuffer());
                let s = ''; for (const x of buf) s += String.fromCharCode(x);
                return btoa(s);}""",
                url,
            )
        except PlaywrightError:
            return b""
        return base64.b64decode(encoded) if encoded else b""

    def save_reviews(self, batch, keys, filter_name):
        """把本次可见的一批评价写入数据库。超过商品上限或分类上限的评价直接丢弃；
        有图片或视频的评价额外标记为"带媒体"分类。写入失败会记下错误，由 check_stop 暂停本轮。"""
        if not batch:
            return
        stored = set()
        product_count, tag_count = len(keys), len(self.tag_keys)
        try:
            with self.store.review_batch(self.run_id, self.current_sku, filter_name) as save:
                for review in batch:
                    fingerprint = save.key_for(review)
                    product_new = fingerprint not in keys and fingerprint not in stored
                    tag_new = fingerprint not in self.tag_keys and fingerprint not in stored
                    if (product_new and product_count >= self.config["max_reviews"]) or (
                        tag_new and self.tag_cap and tag_count >= self.tag_cap
                    ):
                        continue
                    try:
                        filters = (filter_name,)
                        photos = review_photos(review.get("images") or [])
                        followups = review.get("followups") or []
                        if (
                            photos
                            or review.get("videos")
                            or any(
                                review_photos(entry["images"]) or entry["videos"] for entry in followups
                            )
                        ):
                            filters = tuple(dict.fromkeys((filter_name, MEDIA_TAG)))
                        fingerprint = save(review, filters)
                    except Exception as exc:
                        self.write_error = exc
                        break
                    product_count += product_new
                    tag_count += tag_new
                    stored.add(fingerprint)
        except Exception as exc:
            self.write_error = exc
            return
        keys.update(stored)
        self.tag_keys.update(stored)

    def collect_product(self, sku):
        """采集单个商品：打开商品页 → 保存详情与价格快照 → 逐个评价分类滚动采集。
        返回 (状态, 说明)，状态为 done / partial / skipped 之一。
        增量模式下遇到上次已采集的评价即停止翻页；每类都受配额限制。"""
        self.product_redirected = False
        self.tag_cap = None
        self.tag_keys = set()
        previous = self.store.rows(
            "SELECT review_key,filter_name FROM review_observations WHERE run_id=? AND sku=?",
            (self.run_id, sku),
        )
        keys = {row["review_key"] for row in previous}
        self.write_error = None
        try:
            self.check_stop()
            # 清除上一个商品留下的风控页，再开始记录新 SKU 的导航。
            if urlparse(self.page.url).hostname == RISK_HOST:
                self.page.goto("about:blank", wait_until="domcontentloaded", timeout=5000)
            else:
                self.check_access()
            self.review_requests.clear()
            self.network_reviews.clear()
            self.current_sku = sku
            response = self.page.goto(
                f"https://item.jd.com/{sku}.html", wait_until="domcontentloaded", timeout=45000
            )
            if response and response.status == 429:
                self.rate_limited = True
            self.check_access()
            if response and response.status >= 400:
                raise ProductSkipped(f"商品页返回 HTTP {response.status}，已跳过。")
            if sku_from(self.page.url) != sku:
                raise ProductSkipped("商品页未停留在预期商品，已跳过。")
            ready = False
            for _ in range(15):
                self.check_access()
                ready = self.page.evaluate(
                    """()=>!![...document.querySelectorAll('.sku-title-name,.sku-name,[class*=itemName],[class*=productName],.p-price,[class*=summaryPrice]')].find(e=>e.textContent.trim().length>1)"""
                )
                if ready:
                    break
                self.wait(2)
            if not ready:
                raise ProductSkipped("商品内容在 30 秒内未出现，已跳过。")
            self.click_text(["商品详情"])
            self.wait(2)
            self.check_access()
            item = self.page.evaluate(DETAIL_JS)
            self.check_access()
            if not item.get("title") or "登录" in item["title"]:
                raise ValueError("商品标题缺失或页面不正确")
            item["sku"] = sku
            delisted = self.is_delisted()
            if delisted:
                # 下架商品本就没有价格，记录为下架状态，不作为采集异常。
                item.setdefault("detail", {})["listing_status"] = "已下架"
            self.store.save_product(self.run_id, item, self.config["region_note"], snapshot=True)
            warnings = []
            if not item.get("price") and not delisted:
                warnings.append("详情页未识别价格；该次价格快照留空")
            self.check_access()
            if not self.open_reviews():
                return "skipped", "评价区未加载，已跳过该商品。"
            area = self.overlay()
            tags = {tag["name"]: tag for tag in area.evaluate(TAGS_JS)} if area else {}
            configured = self.config["filters"]
            default = ["全部"] if "全部" in configured and "全部" not in tags else []
            plan = list(dict.fromkeys([*default, *tags, *configured]))
            limits = filter_quotas({**self.config, "filters": plan}, allow_empty=True)
            for name in plan:
                self.store.execute(
                    "INSERT OR REPLACE INTO tag_runs VALUES(?,?,?,?,?)",
                    (self.run_id, sku, name, tags.get(name, {}).get("count", ""), "等待"),
                )
            stop_notes = []
            for filter_name in plan:
                self.check_access()
                if len(keys) >= self.config["max_reviews"]:
                    break
                self.tag_cap = limits[filter_name]
                aliases = {filter_name, "页面点击:" + filter_name}
                if filter_name == "全部":
                    aliases.add("页面默认")
                self.tag_keys = {row["review_key"] for row in previous if row["filter_name"] in aliases}
                if not self.tag_cap:
                    self.store.execute(
                        "UPDATE tag_runs SET status='未分配样本额度' WHERE run_id=? AND sku=? AND name=?",
                        (self.run_id, sku, filter_name),
                    )
                    continue
                if len(self.tag_keys) >= self.tag_cap:
                    self.store.execute(
                        "UPDATE tag_runs SET status='已达到分类上限' WHERE run_id=? AND sku=? AND name=?",
                        (self.run_id, sku, filter_name),
                    )
                    continue
                area = self.overlay()
                label = tags.get(filter_name, {}).get("label", filter_name)
                if filter_name != "全部" or "全部" in tags or plan.index(filter_name) > 0:
                    if (
                        not area
                        or not self.click_text([label], area)
                        or not self.filter_selected(area, label)
                    ):
                        warnings.append(f"未切换到{filter_name}，未将默认结果标记为该分类")
                        self.store.execute(
                            "UPDATE tag_runs SET status='未切换' WHERE run_id=? AND sku=? AND name=?",
                            (self.run_id, sku, filter_name),
                        )
                        continue

                names = sorted(aliases)
                marks = ",".join("?" for _ in names)
                known = self.store.rows(
                    f"""SELECT DISTINCT r.platform_id FROM active_reviews r
                    JOIN review_observations o USING(sku,review_key)
                    WHERE r.sku=? AND o.filter_name IN ({marks}) AND r.platform_id<>'' AND o.run_id<>?""",
                    (sku, *names, self.run_id),
                )
                incremental = self.config.get("incremental", True) and filter_name != "追评"
                frontier = Frontier([row["platform_id"] for row in known], enabled=incremental)
                area = self.overlay()
                if (
                    not frontier.enabled
                    or not area
                    or not self.click_text(["最新", "最新评论", "时间排序"], area)
                ):
                    frontier.enabled = False

                stalled = 0
                seen_ids = set()

                def reached_limit():
                    return (
                        frontier.reached
                        or len(keys) >= self.config["max_reviews"]
                        or (self.tag_cap and len(self.tag_keys) >= self.tag_cap)
                    )

                for _ in range(self.config["scroll_rounds"]):
                    self.check_access()
                    if reached_limit():
                        break

                    before = len(self.tag_keys)
                    rows = self.page.evaluate(DOM_REVIEWS_JS)
                    self.enrich_review_media(rows)
                    self.resolve_ratings(rows)
                    self.check_access()
                    self.save_reviews(rows, keys, filter_name)
                    self.check_stop()
                    # DOM 可能保留之前的卡片，只用新出现的评价检查日期顺序和增量边界。
                    new_rows = [row for row in rows if row["platform_id"] not in seen_ids]
                    frontier.feed(new_rows)
                    seen_ids.update(row["platform_id"] for row in rows if row["platform_id"])
                    if reached_limit():
                        break
                    area = self.overlay()
                    if area is not None:
                        scroller = area.locator(
                            '[class*="rateListContainer"], [data-viewport-type]'
                        ).first
                        (scroller if scroller.is_visible() else area).hover(timeout=3000)
                    self.check_access()
                    self.page.mouse.wheel(0, 800)
                    self.wait(3)
                    self.check_access()

                    stalled = stalled + 1 if len(self.tag_keys) == before else 0
                    if stalled >= 5:
                        break

                if frontier.reached:
                    tag_status = "增量检查到已知评价，停止翻页"
                    stop_notes.append(f"{filter_name}：增量遇到已知评价")
                elif len(keys) >= self.config["max_reviews"]:
                    tag_status = "达到单商品评价上限"
                    stop_notes.append(f"{filter_name}：达到单商品上限 {self.config['max_reviews']}")
                elif self.tag_cap and len(self.tag_keys) >= self.tag_cap:
                    tag_status = f"达到标签样本上限 {self.tag_cap}"
                    stop_notes.append(f"{filter_name}：达到标签样本上限 {self.tag_cap}")
                elif stalled >= 5:
                    tag_status = "连续 5 轮未新增，未确认全量"
                    stop_notes.append(f"{filter_name}：连续 5 轮未新增")
                else:
                    tag_status = f"达到滚动上限 {self.config['scroll_rounds']}，未确认全量"
                    stop_notes.append(f"{filter_name}：达到滚动上限 {self.config['scroll_rounds']}")
                self.store.execute(
                    "UPDATE tag_runs SET status=? WHERE run_id=? AND sku=? AND name=?",
                    (tag_status, self.run_id, sku, filter_name),
                )
            self.store.execute(
                "UPDATE tag_runs SET status='达到总上限，未采' WHERE run_id=? AND sku=? AND status='等待'",
                (self.run_id, sku),
            )
            if not keys:
                warnings.append("未取得评价；不能据此判断该商品没有评价")
            note = f"本轮已保存 {len(keys)} 条不同评价"
            if delisted:
                note = "商品已下架；" + note
            if stop_notes:
                note += "；停止原因：" + "；".join(dict.fromkeys(stop_notes[:4]))
            if warnings:
                note += "；" + "；".join(dict.fromkeys(warnings))
            return "partial" if warnings else "done", note
        except ProductSkipped as exc:
            return "skipped", str(exc)
        except PlaywrightError:
            # 即使导航报错，也优先辨别风控地址和需要人工处理的验证页。
            try:
                self.check_access()
            except ProductSkipped as exc:
                return "skipped", str(exc)
            except PlaywrightError:
                if self.page.is_closed():
                    raise NeedsAttention("采集窗口已关闭，请重新连接后继续任务。") from None
            return "skipped", "页面操作超时或出现浏览器网络异常，已跳过该商品。"
        finally:
            self.current_sku = None
            self.product_redirected = False
            self.tag_cap = None
            self.tag_keys = set()
