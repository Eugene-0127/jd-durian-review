import re
from urllib.parse import urlsplit

from backend.collection.star_rating import KNOWN_IMAGES


def merge_followups(saved, incoming):
    """合并追评：按追评 ID 或（内容 + 时间 + 图片/视频）匹配已保存的追评，
    能唯一匹配的就更新补充字段（图片、视频去重合并），否则作为新追评追加。"""
    for entry in incoming:
        matches = [
            item
            for item in saved
            if (
                item["id"] == entry["id"]
                if item["id"] and entry["id"]
                else item["content"] == entry["content"]
                and (
                    entry["content"]
                    or set(item["images"] + item["videos"]).intersection(
                        entry["images"] + entry["videos"]
                    )
                )
                and (item["time"] == entry["time"] or not item["time"] or not entry["time"])
            )
        ]
        if len(matches) != 1:
            if entry not in saved:
                saved.append(entry)
            continue
        item = matches[0]
        for field in ("id", "time", "content"):
            if entry[field]:
                item[field] = entry[field]
        for field in ("images", "videos"):
            item[field] = list(dict.fromkeys(item[field] + entry[field]))
    return saved


REVIEW_ICON_FILES = {*KNOWN_IMAGES, "78da30018004a708.png", "5b7f9b7bn3ccd29ab.png"}


def review_photos(urls):
    return [
        url
        for url in urls
        if re.sub(
            r"\.(?:dpg|avif)$", "", re.split(r"[?#]", url, maxsplit=1)[0].rsplit("/", 1)[-1].lower()
        )
        not in REVIEW_ICON_FILES
    ]


def media_keys(images, videos):
    photos = set()
    for url in review_photos(images):
        parsed = urlsplit(url)
        if (parsed.hostname or "").endswith(".360buyimg.com") and "jfs/" in parsed.path:
            path = parsed.path.split("jfs/", 1)[1]
            photos.add(re.sub(r"(\.(?:jpg|jpeg|png|webp))\.dpg$", r"\1", path, flags=re.I))
        else:
            photos.add(url)
    return photos | set(videos)


def followup_text(entries):
    return "\n".join(
        dict.fromkeys(x["content"].strip() for x in entries if x.get("content", "").strip())
    )
