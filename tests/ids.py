"""Readable test ids as the UUIDs the schema stores (every row id is a native UUID)."""
import uuid

_NAMESPACE = uuid.UUID("6f1d3c52-7a0e-4b8e-9d61-2f5a8c4e0b17")


def tid(name: str) -> str:
    """The fixed UUID that stands for ``name`` in a test."""
    return str(uuid.uuid5(_NAMESPACE, name))
