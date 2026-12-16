"""全局配置、采集参数校验与评价配额计算。"""

import re
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # 项目根目录
DATA = ROOT / "data"  # 数据库与浏览器档案所在目录
FRONTEND = ROOT / "frontend"
PORT = 8080  # 本机管理页端口


def now():
    """当前本地时间（带时区，精确到秒）。"""
    return datetime.now().astimezone().isoformat(timespec="seconds")


MAX_PRODUCTS_PER_BATCH = 40  # 单轮最多处理的商品数
# 采集默认参数；保存到数据库的设置会覆盖这里的值。
DEFAULTS = {
    "incremental": True,
    "filter_limits": {},
    "keyword": "榴莲",
    "sku_input": "",
    "max_products": 35,
    "search_pages": 2,
    "max_reviews": 200,
    "scroll_rounds": 40,
    "delay_seconds": 10,
    "filters": ["全部"],
    "exclude_words": "榴莲饼,榴莲酥,榴莲糖,榴莲蛋糕,榴莲披萨,榴莲冰淇淋,榴莲干",
    "region_note": "以采集浏览器当前配送地区及页面显示价格为准",
}


def validate_settings(data):
    """校验并规范化用户提交的采集设置，非法值直接抛出 ValueError。"""
    out = dict(DEFAULTS)
    for key in DEFAULTS:
        if key in data:
            out[key] = data[key]
    for key, lo, hi in [
        ("max_products", 1, MAX_PRODUCTS_PER_BATCH),
        ("search_pages", 1, 30),
        ("max_reviews", 1, 5000),
        ("scroll_rounds", 1, 500),
        ("delay_seconds", 5, 600),
    ]:
        if isinstance(out[key], bool):
            raise ValueError(f"{key} 必须为整数")
        n = int(out[key])
        if not lo <= n <= hi:
            raise ValueError(f"{key} 应在 {lo}–{hi} 之间")
        out[key] = n
    for key in ["keyword", "sku_input", "exclude_words", "region_note"]:
        out[key] = str(out[key]).strip()[: 20000 if key == "sku_input" else 1000]
    if not out["keyword"] and not out["sku_input"]:
        raise ValueError("请填写搜索词或商品 ID / 链接")
    if not isinstance(out["incremental"], bool):
        raise ValueError("采集方式格式错误")
    if not isinstance(out["filters"], list) or not out["filters"]:
        raise ValueError("至少选择一种评价分类")
    if any(x not in ["全部", "好评", "中评", "差评", "追评"] for x in out["filters"]):
        raise ValueError("评价分类无效")
    out["filters"] = list(dict.fromkeys(out["filters"]))
    overrides = out["filter_limits"]
    if not isinstance(overrides, dict) or any(
        key not in out["filters"] or type(n) is not int or n < 1 for key, n in overrides.items()
    ):
        raise ValueError("每类上限应为已选择分类的正整数")
    filter_quotas(out)
    return out


def filter_quotas(config, *, allow_empty=False):
    """计算每个评价分类的采集上限。
    用户指定了上限的分类直接使用；其余分类把"总上限 - 已指定之和"均分，余数按界面顺序分配。"""
    selected = config["filters"]
    limits = dict(config.get("filter_limits", {}))
    automatic = [k for k in selected if k not in limits]
    rest = config["max_reviews"] - sum(limits.values())
    if rest < 0 or (not allow_empty and rest < len(automatic)):
        raise ValueError("总上限不足，请为每个自动分类至少预留 1 条")
    if automatic:
        count, extra = divmod(rest, len(automatic))
        limits.update({k: count + int(i < extra) for i, k in enumerate(automatic)})
    return limits


def sku_from(value):
    """从纯数字 SKU 或商品链接中取出商品编号，无法识别时返回 None。"""
    value = str(value).strip()
    if re.fullmatch(r"\d{5,20}", value):
        return value
    match = re.search(r"https?://item\.(?:m\.)?jd\.com/(\d{5,20})\.html", value, re.I)
    return match.group(1) if match else None


def parse_targets(value):
    return list(dict.fromkeys(filter(None, (sku_from(x) for x in re.split(r"[\s,，;；]+", value)))))
