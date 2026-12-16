"""接口参数。业务相关的跨字段检查统一由 core.settings 处理。"""

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, SecretStr

from backend.core.settings import DEFAULTS


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    keyword: str = DEFAULTS["keyword"]
    sku_input: str = Field(default="", max_length=20000)
    max_products: int = Field(default=35, ge=1, le=40)
    search_pages: int = Field(default=2, ge=1, le=30)
    max_reviews: int = Field(default=200, ge=1, le=5000)
    scroll_rounds: int = Field(default=40, ge=1, le=500)
    delay_seconds: int = Field(default=10, ge=5, le=600)
    incremental: bool = True
    filters: list[Literal["全部", "好评", "中评", "差评", "追评"]] = Field(
        default_factory=lambda: ["全部"], min_length=1
    )
    filter_limits: dict[str, int] = Field(default_factory=dict)
    exclude_words: str = DEFAULTS["exclude_words"]
    region_note: str = DEFAULTS["region_note"]


class Session(BaseModel):
    cookie_text: SecretStr


class RecordChange(BaseModel):
    kind: Literal["products", "reviews"]
    action: Literal["create", "update", "delete", "restore"]
    sku: str
    review_key: str = ""
    fields: dict[str, Any] = Field(default_factory=dict)


class Annotation(BaseModel):
    identity: str
    decision: Literal["keep", "auto", "exclude"]
    score: int | None = Field(default=None, ge=1, le=7, strict=True)
    region: str = ""
    note: str = Field(default="", max_length=300)
