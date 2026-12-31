"""The text PostgreSQL can store: no NUL character, no half of a surrogate pair."""
from __future__ import annotations

import re
import unicodedata
from typing import Any

UNSTORABLE_TEXT = "This text contains characters that cannot be saved"


# Letters by their category that no font draws: Hangul fillers and the empty braille cell.
_BLANKS = "\u115f\u1160\u3164\uffa0\u2800"


def clean_name(value: Any) -> Any:
    """A name as other people see it: no invisible character, none that turns the
    text around, single spaces. The joiners stay where a script or an emoji needs
    them, beside something other than plain letters."""
    if not isinstance(value, str):
        return value
    kept = "".join(
        ch for ch in unicodedata.normalize("NFC", value)
        if ch.isspace() or ch in "\u200c\u200d" or unicodedata.category(ch) not in ("Cc", "Cf") and ch not in _BLANKS
    )
    kept = re.sub(r"(?<![^\x00-\x7f])[\u200c\u200d]+|[\u200c\u200d]+(?![^\x00-\x7f])", "", kept)
    return " ".join(kept.split())


def is_storable(value: Any) -> bool:
    """True when every string in a decoded JSON value can be stored."""
    stack = [value]
    while stack:
        item = stack.pop()
        if isinstance(item, dict):
            stack.extend(item)
            stack.extend(item.values())
        elif isinstance(item, list):
            stack.extend(item)
        elif isinstance(item, str) and ("\x00" in item or not _encodes(item)):
            return False
    return True


def _encodes(text: str) -> bool:
    try:
        text.encode("utf-8")
    except UnicodeEncodeError:
        return False
    return True
