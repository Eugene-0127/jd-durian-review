"""在本机启动临时 HTTP 服务和独立的无头 Edge，拦截所有外部页面请求。"""

import json
import socket
import sys
import tempfile
import threading
import time
from contextlib import contextmanager
from pathlib import Path

import uvicorn
from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend.api.app import create_app
from backend.collection.browser_link import EDGE_PATHS
from backend.collection.collector import BrowserCollector
from backend.collection.page_scripts import DOM_REVIEWS_JS


@contextmanager
def local_server(directory):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        app = create_app(directory, port, False)
        server = uvicorn.Server(
            uvicorn.Config(app, host="127.0.0.1", port=port, access_log=False, log_level="error")
        )
        app.state.server = server
        thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
        thread.start()
        try:
            for _ in range(200):
                if server.started:
                    break
                time.sleep(0.05)
            assert server.started
            yield f"http://127.0.0.1:{port}"
        finally:
            server.should_exit = True
            thread.join(10)


def smoke(url, browser):
    errors = []
    page = browser.new_page(timezone_id="Asia/Shanghai")
    page.route(
        "**/*",
        lambda route: route.continue_() if route.request.url.startswith(url + "/") else route.abort(),
    )
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.set_default_timeout(6000)
    page.goto(url)
    page.wait_for_function("() => typeof hydrated !== 'undefined' && hydrated")
    token = page.request.get(url + "/api/state").json()["token"]
    assert page.request.get(url + "/api/health").json()["app"] == "jd-durian-v2"
    assert page.request.post(url + "/api/start", data={}).status == 403
    assert (
        page.request.get(url + "/api/state", headers={"Origin": "https://example.invalid"}).status == 403
    )
    assert page.request.get(url + "/openapi.json").ok
    page.locator("[data-tab=settings]").click()
    page.locator("[name=filter][value=全部]").uncheck()
    page.locator("[name=filter][value=好评]").check()
    page.locator("[name=filter][value=差评]").check()
    page.locator("[data-name=差评]").fill("10")
    page.locator("#settings-form button[type=submit]").click()
    page.wait_for_function(
        "() => document.querySelector('#save-status').textContent.includes('设置已保存')"
    )
    assert page.request.get(url + "/api/state").json()["settings"]["filter_limits"] == {"差评": 10}
    page.locator("[data-tab=data]").click()
    dataset = {
        "products": [
            {
                "sku": "10001",
                "title": "鲜榴莲",
                "parameters": {"品种": "测试新品种"},
                "priceHistory": [{"capturedAt": "2026-12-11T08:10:00Z", "price": ""}],
            }
        ],
        "reviews": [
            {
                "sku": "10001",
                "id": "100000000000000000",
                "content": "香甜",
                "spec": "2斤",
                "score": 5,
                "categories": ["好评"],
                "images": ["https://example.invalid/photo.jpg"],
            }
        ],
    }
    page.set_input_files(
        "#dataset-file",
        {"name": "test.json", "mimeType": "application/json", "buffer": json.dumps(dataset).encode()},
    )
    with page.expect_response(url + "/api/import") as result:
        page.locator("#import-data").click()
    assert result.value.ok
    page.locator("[data-tab=products]").click()
    page.locator("#products-table").get_by_text("鲜榴莲").wait_for()
    page.locator("[data-tab=reviews]").click()
    page.locator("#reviews-table .detail-button").click()
    assert page.locator("#detail-fields img").count() == 1
    page.locator("#close-details").click()
    page.locator("[data-tab=tags]").click()
    page.locator("#tag-table").get_by_text("好评").wait_for()
    page.locator("[data-tab=history]").click()
    page.locator("#snapshots-table").get_by_text("2026-12-11 16:10:00").wait_for()
    assert "未采集到价格" in page.locator("#snapshots-table").inner_text()
    page.locator("[data-tab=research]").click()
    page.locator("#research-summary strong").first.wait_for()
    assert page.locator("#research-summary strong").first.inner_text() == "1"
    with page.expect_response("**/api/research?*"):
        page.select_option("#research-variety", value="测试新品种")
    page.locator("#research-groups").get_by_text("测试新品种").wait_for()
    for kind in ["products", "reviews", "tags", "snapshots", "tag_history"]:
        assert page.request.get(url + "/api/export?kind=" + kind).ok
    result = page.request.post(url + "/api/import", data=dataset, headers={"X-Local-Token": token})
    assert result.json()["duplicate"]
    assert not errors, errors
    page.set_content("""<div class="comment-item"><div class="comment-con">preview</div></div>
        <div id="comment"><button aria-selected="true">好评</button>
        <div class="comment-item" hidden><div class="comment-con">hidden</div></div>
        <div class="comment-item"><div class="comment-con">wanted</div></div></div>""")
    assert [row["content"] for row in page.evaluate(DOM_REVIEWS_JS)] == ["wanted"]
    assert BrowserCollector.filter_selected(None, page.locator("#comment"), "好评")
    page.close()
    print("Edge and HTTP smoke checks passed")


if __name__ == "__main__":
    with (
        tempfile.TemporaryDirectory(dir=Path(__file__).parent) as temp,
        local_server(temp) as url,
        sync_playwright() as pw,
    ):
        edge = next(p for p in EDGE_PATHS if p.is_file())
        browser = pw.chromium.launch(executable_path=str(edge), headless=True)
        try:
            smoke(url, browser)
        finally:
            browser.close()
