"""Row ids stored as native 16-byte UUIDs.

Every id the application mints is a random UUID, kept in its canonical text
form (lowercase, dashed) in Python and JSON, and as a native ``uuid`` column
in PostgreSQL (``CHAR(32)`` hex on SQLite).
"""
from __future__ import annotations

import re

from sqlalchemy.types import TypeDecorator, Uuid

_CANONICAL = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


class UnknownId(ValueError):
    """An id that is not a canonical UUID: it names no row."""


def is_id(value: object) -> bool:
    """Whether ``value`` could name a row."""
    return isinstance(value, str) and _CANONICAL.fullmatch(value) is not None


class Id(TypeDecorator):
    impl = Uuid(as_uuid=False)
    cache_ok = True

    def process_bind_param(self, value, dialect):  # noqa: ANN001, ANN201
        if value is None or is_id(value):
            return value
        raise UnknownId(value)
