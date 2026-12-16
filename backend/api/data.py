"""商品、评价、历史记录与 JSON / CSV。"""

from urllib.parse import parse_qs

from fastapi import APIRouter, Request, Response

from backend.pipeline.importer import import_dataset
from backend.repository.export import export_csv
from backend.repository.records import mutate, query
from backend.schemas.requests import RecordChange

router = APIRouter(prefix="/api", tags=["数据管理"])


@router.get("/records")
def records(
    request: Request,
    kind: str = "products",
    page: int = 1,
    size: int = 20,
    q: str = "",
    sku: str = "",
    tag: str = "",
    rating: str = "",
    append: str = "",
    start: str = "",
    end: str = "",
):
    return query(request.app.state.store, kind, parse_qs(request.url.query))


@router.post("/record")
def record(request: Request, body: RecordChange):
    state = request.app.state
    with state.coordinator.lock:
        return mutate(state.store, body.model_dump())


@router.post("/import")
def import_json(body: dict, request: Request):
    state = request.app.state
    with state.coordinator.lock:
        return import_dataset(state.store, body)


@router.get("/export")
def export(request: Request, kind: str = "reviews"):
    content = export_csv(request.app.state.store, kind)
    return Response(
        content,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="jd-durian-{kind}.csv"'},
    )
