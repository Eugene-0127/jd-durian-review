from urllib.parse import parse_qs

from fastapi import APIRouter, Request

from backend.analysis.research import analyze, annotate
from backend.schemas.requests import Annotation

router = APIRouter(prefix="/api", tags=["消费喜好分析"])


@router.get("/research")
def report(request: Request, variety: str = "", page: int = 1, q: str = "", status: str = "flagged"):
    return analyze(request.app.state.store, parse_qs(request.url.query))


@router.post("/research")
def audit(body: Annotation, request: Request):
    return annotate(request.app.state.store, body.model_dump())
