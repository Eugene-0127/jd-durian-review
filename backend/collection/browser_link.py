"""采集浏览器连接层：以普通进程启动 Edge（仅带调试端口和独立档案目录），Playwright 通过 CDP 连接。

不由 Playwright 直接启动浏览器：Playwright 启动时会加入自动化标记（navigator.webdriver=true），
京东风控会据此返回「当前页面异常」页面。
"""

import os
import subprocess
import time
from pathlib import Path
from urllib.error import URLError
from urllib.request import urlopen

from playwright.sync_api import Error

CDP_PORT = 9333
ENDPOINT = f"http://127.0.0.1:{CDP_PORT}"
EDGE_PATHS = (
    Path(os.environ.get("DURIAN_EDGE", "")),
    Path(os.environ.get("LOCALAPPDATA", "")) / "Microsoft/Edge/Application/msedge.exe",
    Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"),
    Path(r"C:\Program Files\Microsoft\Edge\Application\msedge.exe"),
)
STARTUP_SECONDS = 20


class BrowserConnectionError(Exception):
    pass


class _Session:
    def __init__(self, process, browser):
        self.process = process
        self.browser = browser


_session = None


def _endpoint_alive():
    try:
        with urlopen(ENDPOINT + "/json/version", timeout=1):
            return True
    except (OSError, URLError, ValueError):
        return False


def _owned_process():
    if _session is not None and _session.process.poll() is None:
        return _session.process
    return None


def _launch(root):
    edge = next((path for path in EDGE_PATHS if path.is_file()), None)
    if edge is None:
        raise BrowserConnectionError("未找到 Microsoft Edge，请安装后重试。")
    profile = Path(root).resolve() / "browser-profile"
    process = subprocess.Popen(
        [
            str(edge),
            f"--remote-debugging-port={CDP_PORT}",
            f"--user-data-dir={profile}",
            "--no-first-run",
            "--no-default-browser-check",
            "--lang=zh-CN",
        ]
    )
    for _ in range(STARTUP_SECONDS * 2):
        if process.poll() is not None:
            break
        if _endpoint_alive():
            return process
        time.sleep(0.5)
    _kill(process)
    raise BrowserConnectionError(
        "无法启动采集用 Edge。请关闭仍打开的旧采集窗口，再点击「连接 / 登录」。"
    )


def _kill(process):
    if process is None or process.poll() is not None:
        return
    # Edge 会派生多个子进程，/T 参数会一并结束整个进程树。
    subprocess.run(
        ["taskkill", "/PID", str(process.pid), "/T", "/F"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
    )


def open_browser(playwright, root):
    """返回采集用 Edge 的默认浏览器上下文；需要时先启动 Edge。
    若调试端口已被其他程序占用，则拒绝接入，避免误操作别人的浏览器。"""
    global _session
    process = _owned_process()
    if process is None:
        if _endpoint_alive():
            # 调试端口已开，但不是本服务启动的：可能是上次遗留的窗口，也可能是其他程序。不接入。
            raise BrowserConnectionError(
                f"端口 {CDP_PORT} 已被其他 Edge 或程序占用。请关闭旧的采集窗口后再点击「连接 / 登录」。"
            )
        process = _launch(root)
    try:
        browser = playwright.chromium.connect_over_cdp(ENDPOINT, timeout=15000)
    except Error as exc:
        _kill(process)
        raise BrowserConnectionError("无法连接采集用 Edge，请关闭旧采集窗口后重试。") from exc
    if not browser.contexts:
        _kill(process)
        raise BrowserConnectionError("采集用 Edge 没有可用的浏览器上下文，请关闭后重试。")
    _session = _Session(process, browser)
    return browser.contexts[0]


def close_browser():
    """断开 Playwright 连接，并关闭由本服务启动的采集 Edge。"""
    global _session
    if _session is None:
        return
    session, _session = _session, None
    try:
        session.browser.close()
    except Exception:
        pass
    _kill(session.process)
