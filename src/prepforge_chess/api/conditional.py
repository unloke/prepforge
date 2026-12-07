"""Conditional GET for the tree reads (Build's load, the Scout/Analyze book).

Those bodies are 1-2 MB of JSON that cost ~150 ms to build, and the browser
re-asks for the same tree every time a view opens. Each carries an ETag drawn
from the rows that decide its content (the repertoire ``revision``, which every
tree and metadata write bumps, plus whatever else the route names) and is served
``private, no-cache``: the browser keeps the body and revalidates on its own, and
an unchanged tree is answered with a header-only 304 after one small query.
"""
from __future__ import annotations

import hashlib
from pathlib import Path
from typing import Any

from fastapi import Request, Response

from prepforge_chess.api.static import _not_modified, _not_modified_response

CACHE_CONTROL = "private, no-cache"


def _code_version() -> bytes:
    """Digest of the package's sources: a deploy that changes a payload's shape
    changes every tag, so no browser is told its old-shape body is current."""
    digest = hashlib.blake2b(digest_size=8)
    root = Path(__file__).resolve().parents[1]
    for path in sorted(root.rglob("*.py")):
        digest.update(path.relative_to(root).as_posix().encode())
        digest.update(path.read_bytes())
    return digest.digest()


_CODE_VERSION = _code_version()


def conditional_get(request: Request, response: Response, *key: Any) -> Response | None:
    """Tag ``response`` with an ETag over ``key``; return the 304 to send when the
    request already holds that body, else ``None`` (build and return the body)."""
    digest = hashlib.blake2b(_CODE_VERSION, digest_size=16)
    digest.update(repr(key).encode())
    etag = '"' + digest.hexdigest() + '"'
    if _not_modified(request, etag):
        return _not_modified_response(etag, CACHE_CONTROL, {})
    response.headers["ETag"] = etag
    response.headers["Cache-Control"] = CACHE_CONTROL
    return None
