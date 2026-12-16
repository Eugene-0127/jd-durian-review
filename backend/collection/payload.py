"""页面附件补全与会话格式解析。"""

import json
import math
import re
import time

from backend.pipeline.media import review_photos


def parse_payload(text):
    text = text.strip()
    try:
        return json.loads(text)
    except (ValueError, TypeError):
        match = re.match(r"^[\w.$]+\s*\(([\s\S]*)\)\s*;?$", text)
        if match:
            try:
                return json.loads(match.group(1))
            except ValueError:
                pass
    return None


def parse_cookies(text):
    """解析本地 Cookie 字符串或浏览器导出的 JSON 数组。不得把 Cookie 值写入日志。"""
    text = str(text).strip()
    if not text or len(text) > 90000:
        raise ValueError("请在本地输入有效的京东 Cookie，最大 90 KB")
    try:
        raw = json.loads(text)
    except ValueError:
        raw = []
        text = re.sub(r"^cookie\s*:\s*", "", text, flags=re.I)
        for piece in text.split(";"):
            if "=" not in piece:
                continue
            name, value = piece.strip().split("=", 1)
            if name.lower() in ["path", "domain", "expires", "max-age", "samesite"]:
                continue
            raw.append(
                {
                    "name": name,
                    "value": value,
                    "domain": ".jd.com",
                    "path": "/",
                    "secure": True,
                    "httpOnly": name in ["thor", "pt_key"],
                }
            )
    if isinstance(raw, dict):
        raw = raw.get("cookies", [])
    if not isinstance(raw, list):
        raise ValueError("Cookie JSON 应为数组，或包含 cookies 数组的对象")
    result = []
    for item in raw:
        if not isinstance(item, dict):
            continue
        domain = str(item.get("domain", ".jd.com")).lower()
        if domain.lstrip(".") != "jd.com" and not domain.lstrip(".").endswith(".jd.com"):
            continue
        name, value = str(item.get("name", "")), str(item.get("value", ""))
        if (
            not re.fullmatch(r"[!#$%&'*+.^_`|~0-9a-zA-Z-]+", name)
            or not value
            or any(c in value for c in "\r\n")
        ):
            continue
        cookie = {
            "name": name,
            "value": value,
            "domain": domain,
            "path": str(item.get("path", "/")),
            "secure": bool(item.get("secure", True)),
            "httpOnly": bool(item.get("httpOnly", name in ["thor", "pt_key"])),
        }
        same_site = str(item.get("sameSite", "Lax")).capitalize()
        cookie["sameSite"] = same_site if same_site in ["Strict", "Lax", "None"] else "Lax"
        expires = item.get("expires", item.get("expirationDate"))
        if expires is not None:
            try:
                expires = float(expires)
                if math.isfinite(expires) and expires > 0:
                    if expires <= time.time():
                        continue
                    cookie["expires"] = expires
            except (ValueError, TypeError):
                pass
        result.append(cookie)
    if not any(c["name"] in ["thor", "pt_key"] for c in result):
        raise ValueError(
            "未找到京东会话 Cookie（thor / pt_key）。请复制已登录京东请求的完整 Cookie，或使用扫码登录"
        )
    return result


PICTURE_FIELDS = (
    "pictureInfoList",
    "images",
    "pictures",
    "picList",
    "imageList",
    "pictureList",
    "picURL",
    "picUrl",
    "imageUrl",
)
VIDEO_FIELDS = ("videoInfoList", "videos", "videoList", "videoInfo", "videoUrl", "playUrl")
PICTURE_URL_FIELDS = (
    "url",
    "picURL",
    "picUrl",
    "imgUrl",
    "imageUrl",
    "bigImgUrl",
    "originalUrl",
    "mainUrl",
)
VIDEO_URL_FIELDS = ("url", "videoUrl", "videoURL", "playUrl", "playURL", "mainUrl")
MEDIA_TAG = "图/视频"  # 带图片或视频的评价额外使用的分类名


def media_urls(value, url_fields):
    result = []
    if isinstance(value, str):
        if value.startswith("//"):
            value = "https:" + value
        if value.startswith(("https://", "http://")):
            result.append(value)
    elif isinstance(value, list):
        for item in value:
            result.extend(media_urls(item, url_fields))
    elif isinstance(value, dict):
        for key in url_fields:
            if key in value:
                result.extend(media_urls(value[key], url_fields))
    return list(dict.fromkeys(result))


def review_media(*records):
    def attachments(fields, url_fields):
        return media_urls([record.get(field) for record in records for field in fields], url_fields)

    return {
        "images": review_photos(attachments(PICTURE_FIELDS, PICTURE_URL_FIELDS)),
        "videos": attachments(VIDEO_FIELDS, VIDEO_URL_FIELDS),
    }


def review_followups(value):
    entries = value if isinstance(value, list) else [value]
    return [
        {
            "id": str(entry.get("commentId") or entry.get("id") or ""),
            "time": str(
                entry.get("commentDate") or entry.get("creationTime") or entry.get("commentTime") or ""
            ),
            "content": text_value(entry),
            **review_media(entry),
        }
        for entry in entries
        if isinstance(entry, dict)
    ]


def text_value(value):
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "\n".join(filter(None, (text_value(v) for v in value)))
    if isinstance(value, dict):
        return str(
            value.get("commentData") or value.get("content") or value.get("afterCommentData") or ""
        )
    return ""


def normalize_review(raw):
    c = raw.get("commentInfo", raw)
    content = c.get("commentData", c.get("content", ""))
    if not isinstance(content, str):
        return None
    score = c.get("commentScore", c.get("score", c.get("star")))
    try:
        score = int(score) if float(score).is_integer() and 1 <= float(score) <= 5 else None
    except (ValueError, TypeError):
        score = None
    variant = c.get("wareAttribute") or c.get("productSpecifications") or ""
    if not isinstance(variant, str):
        variant = json.dumps(variant, ensure_ascii=False)
    variant = " ".join(str(x) for x in [variant, c.get("productColor"), c.get("productSize")] if x)
    appendix = (
        c.get("afterComment")
        or c.get("appendComment")
        or c.get("afterUserComment")
        or c.get("afterUserCommentVo")
        or c.get("afterComments")
    )
    return {
        "platform_id": str(c.get("commentId") or c.get("id") or c.get("guid") or c.get("cid") or ""),
        "content": content.strip(),
        "rating": score,
        "review_date": str(c.get("commentDate") or c.get("creationTime") or c.get("creationDate") or ""),
        "variant": variant,
        "append_text": text_value(appendix),
        "reference_sku": str(c.get("referenceId") or c.get("skuId") or ""),
        **(review_media(c, raw) if c is not raw else review_media(c)),
        "followups": review_followups(appendix),
        "source": "network",
    }


def extract_reviews(payload):
    result = []
    seen = set()

    def walk(node, depth=0):
        if depth > 16:
            return
        if isinstance(node, list):
            for child in node:
                walk(child, depth + 1)
        elif isinstance(node, dict):
            candidate = node.get("commentInfo")
            if candidate is None and (
                "commentData" in node
                or (
                    "content" in node
                    and any(k in node for k in ["creationTime", "score", "guid", "referenceId"])
                )
            ):
                candidate = node
            if isinstance(candidate, dict):
                review = normalize_review(node)
                if review is not None:
                    fingerprint = json.dumps(review, ensure_ascii=False, sort_keys=True)
                    if fingerprint not in seen:
                        seen.add(fingerprint)
                        result.append(review)
            for key, child in node.items():
                if key not in [
                    "commentInfo",
                    "afterComment",
                    "appendComment",
                    "afterUserComment",
                    "afterUserCommentVo",
                    "afterComments",
                    "replies",
                ] and isinstance(child, (list, dict)):
                    walk(child, depth + 1)

    walk(payload)
    return result
