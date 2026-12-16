"""FastAPI 入口。所有写请求只在本机同源且持有本次启动令牌时受理。"""

import secrets
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from backend.core.settings import DATA, FRONTEND, PORT
from backend.repository.store import Store
from backend.services.coordinator import Coordinator, recover_interrupted
from backend.services.dashboard import dashboard_state

from . import data, research, tasks


def error(message, code=400):
    return JSONResponse({"error": message}, status_code=code)


def create_app(data_dir=DATA, port=PORT, start_worker=True):
    @asynccontextmanager
    async def lifespan(app):
        store = Store(data_dir)
        if start_worker:
            recover_interrupted(store)
        app.state.store = store
        co = Coordinator(store, start_worker=start_worker)
        app.state.coordinator = co
        try:
            yield
        finally:
            co.cancel.set()
            co.shutdown.set()
            if co.thread:
                co.thread.join(timeout=55)

    app = FastAPI(title="京东榴莲评价工作台", version="1.0.0", lifespan=lifespan, redoc_url=None)
    app.state.token = secrets.token_urlsafe(32)
    app.state.server = None
    hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}

    @app.middleware("http")
    async def local_only(request: Request, call_next):
        # 安全检查：只接受本机 Host；带 Origin 的请求必须同源；
        # 所有 POST 必须带本次启动生成的令牌，并限制请求体大小。
        headers = request.headers
        if headers.get("host") not in hosts:
            return error("仅限本机访问", 403)
        if "origin" in headers and headers["origin"] not in {f"http://{x}" for x in hosts}:
            return error("拒绝跨站请求", 403)
        if request.method == "POST":
            if not secrets.compare_digest(
                headers.get("X-Local-Token", "").encode(), app.state.token.encode()
            ):
                return error("请刷新本地管理页面", 403)
            limit = 20_000_000 if request.url.path == "/api/import" else 100_000
            length = headers.get("content-length", "")
            if not length.isascii() or not length.isdecimal() or len(length) > 10 or int(length) > limit:
                return error("请求体过大或缺少长度", 413)
        response = await call_next(request)
        response.headers.update(
            {
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
                "Referrer-Policy": "no-referrer",
                "X-Frame-Options": "DENY",
            }
        )
        return response

    @app.exception_handler(ValueError)
    async def bad_value(request: Request, exc: ValueError):
        return error(str(exc))

    @app.exception_handler(RequestValidationError)
    async def invalid_input(request: Request, exc: RequestValidationError):
        field = ".".join(str(k) for k in exc.errors()[0]["loc"])
        return error(f"输入参数格式或范围有误（{field}）", 422)

    @app.get("/", include_in_schema=False)
    def index():
        return FileResponse(FRONTEND / "index.html")

    @app.get("/api/health")
    def health():
        return {"app": "jd-durian-v2", "version": app.version}

    @app.get("/api/state")
    def state(view: str = ""):
        s = app.state
        return dashboard_state(s.store, s.coordinator, s.token, view == "dashboard")

    for routes in (tasks.router, data.router, research.router):
        app.include_router(routes)
    app.mount("/assets", StaticFiles(directory=FRONTEND), name="assets")
    return app
