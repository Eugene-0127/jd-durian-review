import re
import unicodedata


def normalized(value):
    return re.sub(r"[\W_]+", "", unicodedata.normalize("NFKC", value).casefold())


def review_text(value):
    parts = re.split(
        r"\n[ \t]*(?:商家[ \t]*\n|(?:商家|店铺|卖家)回复[：: \t]*)(?:\n)?", value, maxsplit=1
    )
    return parts[0].strip(), parts[1].strip() if len(parts) > 1 else ""
