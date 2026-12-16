"""双击入口。先占用本机端口，保证只有一个工作线程运行。"""

import argparse
import json
import socket
import threading
import time
import webbrowser
from urllib.request import ProxyHandler, build_opener

import uvicorn

from backend.api.app import create_app
from backend.core.settings import DATA, PORT

URL = f"http://127.0.0.1:{PORT}"
opener = build_opener(ProxyHandler({}))


def is_running():
    try:
        with opener.open(URL + "/api/health", timeout=1) as r:
            return json.load(r).get("app") == "jd-durian-v2"
    except (OSError, ValueError, AttributeError):
        return False


def open_when_ready():
    for _ in range(60):
        if is_running():
            webbrowser.open(URL)
            return
        time.sleep(0.5)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--no-open", action="store_true", help="不自动打开管理页")
    parser.add_argument("--no-worker", action="store_true", help="仅用于界面测试")
    args = parser.parse_args()
    with socket.socket() as sock:
        try:
            sock.bind(("127.0.0.1", PORT))
        except OSError as exc:
            if not is_running():
                raise SystemExit(f"端口 {PORT} 不可用，请检查是否被占用") from exc
            if not args.no_open:
                webbrowser.open(URL)
            return
        app = create_app(DATA, PORT, not args.no_worker)
        server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=PORT, access_log=False))
        app.state.server = server
        print("工作台地址", URL, "，按 Ctrl+C 停止。")
        if not args.no_open:
            threading.Thread(target=open_when_ready, daemon=True).start()
        server.run(sockets=[sock])


if __name__ == "__main__":
    main()
