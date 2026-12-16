"""采集控制。由单个后台线程持有浏览器，路由只提交命令。"""

from fastapi import APIRouter, Request

from backend.collection.payload import parse_cookies
from backend.schemas.requests import Session, Settings

router = APIRouter(prefix="/api", tags=["采集任务"])


@router.post("/settings")
def settings(body: Settings, request: Request):
    request.app.state.store.save_settings(body.model_dump())
    return {"ok": True}


@router.post("/start")
def start(request: Request):
    return {"ok": True, "run_id": request.app.state.coordinator.enqueue()}


@router.post("/login")
def login(request: Request):
    return {"ok": True, "run_id": request.app.state.coordinator.enqueue("login")}


@router.post("/session")
def load_session(body: Session, request: Request):
    cookies = parse_cookies(body.cookie_text.get_secret_value())
    return {"ok": True, "run_id": request.app.state.coordinator.enqueue("session", cookies=cookies)}


@router.post("/stop")
def stop(request: Request):
    request.app.state.coordinator.stop()
    return {"ok": True}


@router.post("/resume")
def resume(request: Request):
    return {"ok": True, "run_id": request.app.state.coordinator.resume()}


@router.post("/shutdown")
def shutdown(request: Request):
    state = request.app.state
    state.coordinator.stop()
    if state.server is not None:
        state.server.should_exit = True
    return {"ok": True}
