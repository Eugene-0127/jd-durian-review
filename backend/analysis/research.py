"""消费喜好分析：对本地有效评价样本做可复现的统计。

流程：排除树苗等无关商品 → 按评价标识归并同一评价的多份副本 → 判定品种与喜好等级
→ 标记需要复核的记录（无有效正文、重复长文）→ 按筛选条件输出统计结果。"""

import html
import json
import re
import unicodedata
from collections import Counter, defaultdict

from backend.pipeline.text import normalized, review_text

LEVELS = ("极其厌恶", "不喜欢", "不是很喜欢", "一般", "喜欢", "很喜欢", "超级喜欢")
REGIONS = (
    "北京",
    "天津",
    "河北",
    "山西",
    "内蒙古",
    "辽宁",
    "吉林",
    "黑龙江",
    "上海",
    "江苏",
    "浙江",
    "安徽",
    "福建",
    "江西",
    "山东",
    "河南",
    "湖北",
    "湖南",
    "广东",
    "广西",
    "海南",
    "重庆",
    "四川",
    "贵州",
    "云南",
    "西藏",
    "陕西",
    "甘肃",
    "青海",
    "宁夏",
    "新疆",
    "台湾",
    "香港",
    "澳门",
    "境外",
)
VARIETIES = {
    "金枕": ("金枕", "金枕头"),
    "猫山王": ("猫山王", "D197"),
    "干尧": ("干尧", "干腰"),
    "黑刺": ("黑刺", "D200"),
    "托曼尼": ("托曼尼",),
    "红虾": ("红虾",),
    "青尼": ("青尼",),
    "甲仑": ("甲仑", "甲伦"),
}
SENSORY = {
    "甜味": ("甜度", "香甜", "清甜", "甘甜", "齁甜", "甜味", "很甜", "不甜"),
    "苦味": ("微苦", "发苦", "苦味", "苦涩", "回苦", "太苦", "很苦", "不苦"),
    "酸味": ("发酸", "酸味", "酸涩", "很酸", "酸臭", "不酸"),
    "果香与香气": ("果香", "香味", "香气", "香浓", "浓郁", "闻着香", "不香"),
    "发酵与异味": ("酒味", "酒香", "酒精味", "臭味", "异味", "发酵味"),
    "软糯与绵密": ("软糯", "软绵", "绵密", "绵软", "糯叽叽", "细腻"),
    "滑润与奶油感": ("顺滑", "丝滑", "奶油", "冰淇淋", "奶香"),
    "干硬与纤维感": ("干巴", "干硬", "硬邦邦", "纤维", "粗糙", "夹生"),
}
FACTORS = {
    "成熟度": ("成熟", "熟度", "没熟", "不熟", "太生", "过熟", "夹生", "死包", "生的"),
    "出肉率与果核": ("出肉", "肉少", "肉厚", "空房", "核大", "核小", "小核", "大核"),
    "新鲜度与缺陷": ("新鲜", "变质", "发霉", "坏果", "腐烂", "坏了", "烂了"),
    "价格与分量": ("价格", "性价比", "太贵", "便宜", "划算", "缺斤", "净重", "称重"),
    "物流与包装": ("物流", "快递", "配送", "送达", "发货", "包装", "破损"),
    "售后服务": ("售后", "退款", "退货", "客服", "赔偿", "补发"),
}
EMPTY_TEXT = {
    "此用户未填写评价内容",
    "用户未填写评价内容",
    "默认好评",
    "系统默认好评",
    "此用户没有填写评价",
}


def product_form(row):
    title = row["title"] or ""
    if re.search(r"榴莲.{0,8}(?:树苗|果苗|种苗|苗木|盆栽)|(?:树苗|果苗|种苗|苗木).{0,8}榴莲", title):
        return "榴莲树苗"
    try:
        declared = json.loads(row["detail"] or "{}").get("product_form", "")
    except (ValueError, AttributeError, TypeError):
        declared = ""
    if declared in ("榴莲树苗", "鲜整果", "鲜果肉", "冷冻榴莲"):
        return declared
    for pattern, form in (
        (r"冷冻|液氮|冻果", "冷冻榴莲"),
        (r"鲜果肉|鲜榴莲肉|冰鲜果肉|鲜切果肉", "鲜果肉"),
        (r"鲜整果|新鲜整|鲜榴莲整果|整颗果|整果|1个装|只发1个果", "鲜整果"),
    ):
        if re.search(pattern, title):
            return form
    return "形态未确定"


def clean_name(text):
    return " ".join(unicodedata.normalize("NFKC", text).split())


def declared_variety(row):
    try:
        detail = json.loads(row["detail"] or "{}")
        value = next(
            (
                params.get("品种") or params.get("榴莲品种")
                for params in (detail.get("attributes"), detail.get("parameters"))
                if isinstance(params, dict) and (params.get("品种") or params.get("榴莲品种"))
            ),
            "",
        )
        declared = clean_name(value) if isinstance(value, str) else ""
    except (ValueError, TypeError, AttributeError):
        declared = ""
    declared = declared.removesuffix("榴莲").strip()
    if declared.casefold() in {
        "未知",
        "其他",
        "其它",
        "暂无",
        "无",
        "不限",
        "未指定",
        "品种未确定",
        "不详",
        "null",
        "n/a",
        "混合",
        "多品种",
    }:
        return ""
    if not re.search(r"[a-zA-Z\u4e00-\u9fff]", declared) or len(declared) > 50:
        return ""
    if re.search(r"[/、,;+|]|混合装|随机发", declared):
        return "品种未确定"
    return declared


def variety_catalog(products):
    """每次分析从有效商品重建名称表，内置词表只提供已知别名。"""
    aliases = {term.casefold(): name for name, terms in VARIETIES.items() for term in terms}
    declared = {}
    for product in products:
        name = declared_variety(product)
        if name and name != "品种未确定":
            for canonical, terms in VARIETIES.items():
                if name.casefold() in {f"{canonical}({term})".casefold() for term in terms}:
                    name = canonical
                    break
            name = aliases.setdefault(name.casefold(), name)
        declared[product["sku"]] = name
    pattern = re.compile("|".join(re.escape(k) for k in sorted(aliases, key=len, reverse=True)))

    def identify(text):
        hits = {aliases[hit] for hit in pattern.findall(clean_name(text or "").casefold())}
        return next(iter(hits)) if len(hits) == 1 else "品种未确定"

    return {p["sku"]: declared[p["sku"]] or identify(p["title"]) for p in products}, identify


def resolve_variety(copies, catalog, identify):
    """判定一条评价的品种，依据优先级：购买规格 > 购买商品 > 来源商品。
    任一层级出现多个不同品种即视为冲突，记为"品种未确定"。"""
    specs = {identify(r["variant"]) for r in copies} - {"品种未确定"}
    purchases = {r["reference_sku"] for r in copies if r["reference_sku"]}
    if specs:
        candidates, basis = specs, "购买规格"
    elif purchases:
        candidates = {catalog.get(s, "品种未确定") for s in purchases}
        basis = "购买商品"
    else:
        candidates = {catalog.get(r["sku"], "品种未确定") for r in copies}
        basis = "来源商品推断"
    if len(candidates) != 1 or "品种未确定" in candidates:
        return "品种未确定", "依据不足或冲突"
    return next(iter(candidates)), basis


def preference(group, manual):
    """判定喜好等级（1–7）。优先级：人工复核 > 正文明确表态 > 星级换算（星级 + 1）。
    正文中"不超级喜欢"这类否定语先被去掉，避免误判为强烈喜欢。"""
    if manual is not None:
        return manual, "人工复核"
    ratings = {row["rating"] for row in group if row["rating"] in (1, 2, 3, 4, 5)}
    if len(ratings) > 1:
        return None, "评分冲突"
    rating = next(iter(ratings), None)
    text = group[0]["content"] + " " + (group[0]["append_text"] or "")
    text = re.sub(
        r"(?:不|没|没有|并非|谈不上|算不上|不是|不算|没有那么|没那么)[\u4e00-\u9fff]{0,2}"
        r"(超级喜欢|特别喜欢|非常喜欢|爱死了|太爱吃了|极其厌恶|非常讨厌|恶心死了|难吃死了|难吃至极)",
        "",
        text,
    )
    very_good = re.search(r"超级喜欢|特别喜欢|非常喜欢|爱死了|太爱吃了", text)
    very_bad = re.search(r"极其厌恶|非常讨厌|恶心死了|难吃死了|难吃至极", text)
    if very_good and not very_bad and rating in (None, 5):
        return 7, "正文强烈喜欢"
    if very_bad and not very_good and rating in (None, 1):
        return 1, "正文强烈厌恶"
    if rating is not None:
        return rating + 1, "星级代理"
    return None, "缺少分级依据"


def matches(text, lexicon):
    """返回文本命中的各类词（单遍扫描，未命中的类别不返回）。"""
    found = {}
    for label, terms in lexicon.items():
        hits = [word for word in terms if word in text]
        if hits:
            found[label] = hits
    return found


def distribution(rows):
    counts = Counter(row["score"] for row in rows)
    scored = len(rows) - counts[None]
    return {
        "total": len(rows),
        "scored": scored,
        "unknown": counts[None],
        "counts": [counts[i] for i in range(1, 8)],
    }


def groups(rows, key):
    grouped = defaultdict(list)
    for row in rows:
        grouped[row[key]].append(row)
    return [
        {"name": name, **distribution(items)}
        for name, items in sorted(grouped.items(), key=lambda item: (-len(item[1]), item[0]))
    ]


def _base(store):
    """按评价标识归并全部有效评价，并判定品种与模板重复。只依赖数据库，与筛选条件无关，因此可以缓存。"""
    with store.connect() as db:
        db.execute("BEGIN")
        products = list(db.execute("SELECT sku,title,detail FROM active_products"))
        forms = {row["sku"]: product_form(row) for row in products}
        annotations = {row["identity"]: row for row in db.execute("SELECT * FROM research_annotations")}
        records = defaultdict(list)
        for row in db.execute(
            "SELECT r.*,l.identity FROM active_reviews r JOIN review_links l USING(sku,review_key) ORDER BY r.sku,r.review_key"
        ):
            if "榴莲树苗" in (forms.get(row["sku"]), forms.get(row["reference_sku"])):
                continue
            review = dict(row)
            if review["source"] == "normal_browser_import":
                review["content"] = review_text(html.unescape(review["content"]))[0]
            records[row["identity"]].append(review)
    sku_variety, identify = variety_catalog([p for p in products if forms[p["sku"]] != "榴莲树苗"])
    resolved = []
    template_counts = Counter()
    for key, copies in records.items():
        copies.sort(
            key=lambda r: (bool(r["append_text"]), len(r["content"]), r["last_seen"] or ""), reverse=True
        )
        row = copies[0]
        body = normalized(row["content"])
        appendix = normalized(row["append_text"] or "")
        blank = (not body or body in EMPTY_TEXT) and not appendix
        fingerprint = (body if body not in EMPTY_TEXT else "", appendix)
        # 不同评价标识下出现相同文字，属于需要复核的证据，与是否共用商品无关。
        if not blank and key.startswith("jd:") and sum(map(len, fingerprint)) >= 15:
            template_counts[fingerprint] += 1
        name, row["variety_basis"] = resolve_variety(copies, sku_variety, identify)
        resolved.append((key, copies, blank, fingerprint, name))
    return {
        "forms": forms,
        "annotations": annotations,
        "resolved": resolved,
        "template_counts": template_counts,
        "sku_variety": sku_variety,
    }


def analyze(store, args):
    """按当前筛选条件生成分析结果。同一条件在数据未变化时直接返回缓存。"""
    key = ("research", tuple(sorted((k, tuple(v)) for k, v in args.items())))
    return store.memo(key, lambda: _analyze(store, args))


def _analyze(store, args):
    # 基础数据按数据代数缓存；切换品种、状态、翻页只需在内存中过滤。
    base = store.memo("research-base", lambda: _base(store))
    forms, annotations = base["forms"], base["annotations"]
    resolved, template_counts, sku_variety = base["resolved"], base["template_counts"], base["sku_variety"]
    selected = args.get("variety", [""])[0]
    status = args.get("status", ["flagged"])[0]
    page = max(1, int(args.get("page", ["1"])[0]))
    keyword = args.get("q", [""])[0].strip().casefold()[:200]
    samples, audit = [], []
    reasons = Counter()
    for key, copies, blank, fingerprint, name in resolved:
        if selected and name != selected:
            continue
        row = copies[0]
        annotation = annotations.get(key)
        decision = annotation["decision"] if annotation else "auto"
        reason = (
            "无有效正文"
            if blank
            else "重复长文（不同评价 ID）"
            if template_counts[fingerprint] >= 2
            else ""
        )
        excluded = decision == "exclude" or (decision == "auto" and bool(reason))
        score, basis = preference(copies, annotation["score"] if annotation else None)
        text = row["content"] + "\n" + (row["append_text"] or "")
        form_options = {forms.get(copy["reference_sku"], "形态未确定") for copy in copies}
        form = next(iter(form_options)) if len(form_options) == 1 else "形态未确定"
        item = {
            "identity": key,
            "variety": name,
            "variety_basis": row["variety_basis"],
            "form": form,
            "region": annotation["region"] if annotation and annotation["region"] else "未知",
            "score": score,
            "basis": basis,
            "rating": row["rating"],
            "copy_count": len(copies),
            "content": row["content"],
            "append_text": row["append_text"],
            "sku": row["sku"],
            "sensory": matches(text, SENSORY),
            "factors": matches(text, FACTORS),
            "flag": reason,
            "excluded": excluded,
            "decision": decision,
            "manual_score": annotation["score"] if annotation else None,
            "note": annotation["note"] if annotation else "",
        }
        if excluded:
            reasons["人工排除" if decision == "exclude" else reason] += 1
        else:
            samples.append(item)
        if (
            status == "all"
            or (status == "flagged" and (reason or excluded))
            or (status == "included" and not excluded)
            or (status == "excluded" and excluded)
        ):
            if not keyword or any(
                keyword in str(item[field] or "").casefold()
                for field in ("content", "append_text", "sku", "identity", "region")
            ):
                audit.append(item)

    words = Counter(
        word for row in samples for word in {word for terms in row["sensory"].values() for word in terms}
    )
    return {
        "levels": LEVELS,
        "regions": REGIONS,
        "varieties": sorted(
            {entry[-1] for entry in resolved} | (set(sku_variety.values()) - {"品种未确定"})
        ),
        "raw": sum(
            len(copies) for _, copies, _, _, name in resolved if not selected or name == selected
        ),
        "excluded": sum(reasons.values()),
        "reasons": reasons,
        "preference": distribution(samples),
        "basis": Counter(row["basis"] for row in samples),
        "by_variety": groups(samples, "variety"),
        "variety_basis": Counter(row["variety_basis"] for row in samples),
        "by_form": groups(samples, "form"),
        "by_region": groups(samples, "region"),
        "words": sorted(words.items(), key=lambda item: (-item[1], item[0])),
        "glossary": list(SENSORY.items()),
        "sensory": [
            {"name": label, "count": sum(label in row["sensory"] for row in samples)}
            for label in SENSORY
        ],
        "factors": [
            {"name": label, **distribution([row for row in samples if label in row["factors"]])}
            for label in FACTORS
        ],
        "review_count": len(audit),
        "page": page,
        "reviews": audit[(page - 1) * 10 : page * 10],
    }


def annotate(store, data):
    key = data.get("identity")
    decision = data.get("decision")
    score = data.get("score")
    region = data.get("region", "")
    note = data.get("note", "")
    if (
        not isinstance(key, str)
        or not key
        or len(key) > 450
        or decision not in ("auto", "keep", "exclude")
    ):
        raise ValueError("评价 ID 或复核状态无效")
    if score is not None and (type(score) is not int or not 1 <= score <= 7):
        raise ValueError("人工喜好等级应为 1 至 7")
    if (
        not isinstance(region, str)
        or (region and region not in REGIONS)
        or not isinstance(note, str)
        or len(note) > 300
    ):
        raise ValueError("地区或复核依据格式无效")
    region, note = region.strip(), note.strip()
    if (region or score is not None or decision != "auto") and not note:
        raise ValueError("请填写复核依据")
    with store.connect() as db:
        db.execute("BEGIN IMMEDIATE")
        if key.startswith("jd:"):
            found = db.execute(
                "SELECT 1 FROM active_reviews WHERE trim(platform_id)=? AND coalesce(identity_quality,'')<>'manual'",
                (key[3:],),
            ).fetchone()
        else:
            prefix, _, parts = key.partition(":")
            sku, _, review_key = parts.partition(":")
            found = (
                prefix == "local"
                and db.execute(
                    "SELECT 1 FROM active_reviews WHERE sku=? AND review_key=? AND (trim(coalesce(platform_id,''))='' OR identity_quality='manual')",
                    (sku, review_key),
                ).fetchone()
            )
        if not found:
            raise ValueError("评价已不存在，请刷新")
        if decision == "auto" and score is None and not region and not note:
            db.execute("DELETE FROM research_annotations WHERE identity=?", (key,))
        else:
            db.execute(
                "INSERT OR REPLACE INTO research_annotations VALUES(?,?,?,?,?)",
                (key, decision, score, region, note),
            )
    return {"ok": True}
