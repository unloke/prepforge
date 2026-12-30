"""The text PostgreSQL can store: no NUL character, no half of a surrogate pair."""
from __future__ import annotations

from typing import Any

UNSTORABLE_TEXT = "This text contains characters that cannot be saved"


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
