from __future__ import annotations

import hashlib
import importlib.util
import json
from pathlib import Path

import pytest

_spec = importlib.util.spec_from_file_location(
    "fetch_stockfish_net", Path(__file__).parents[1] / "scripts" / "fetch_stockfish_net.py"
)
fetch_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(fetch_mod)
_manifest = json.loads((
    Path(__file__).parents[1] / "web-src/public/engine/stockfish.manifest.json"
).read_text(encoding="utf-8"))
_big = _manifest["engines"]["big"]["net"]
_lite = _manifest["engines"]["lite"]["net"]


def _setup(tmp_path: Path, files: dict[str, bytes], sha_override: str | None = None):
    source = tmp_path / "dist"
    source.mkdir()
    for name, data in files.items():
        (source / name).write_bytes(data)
    manifest = tmp_path / "stockfish.manifest.json"
    manifest.write_text(json.dumps({
        "source": "https://github.com/owner/repo/tree/abc",
        "dir": "aaaa0000",
        "engines": {"big": {"net": _big}, "lite": {"net": _lite}},
        "files": {name: sha_override or hashlib.sha256(files.get(name, b"")).hexdigest() for name in (_big, _lite)},
    }), encoding="utf-8")
    return manifest, source


def test_reads_nets_from_the_pinned_commit():
    assert fetch_mod.raw_base(_manifest) == (
        f"https://raw.githubusercontent.com/unloke/fast-web-stockfish/{_manifest['commit']}/dist"
    )


def test_fetch_writes_each_named_net(tmp_path):
    manifest, source = _setup(tmp_path, {_big: b"big", _lite: b"lite", "unrelated.nnue": b"other"})
    fetch_mod.fetch(manifest, tmp_path / "out", str(source))
    assert (tmp_path / "out" / "aaaa0000" / _big).read_bytes() == b"big"
    assert (tmp_path / "out" / "aaaa0000" / _lite).read_bytes() == b"lite"
    assert sorted(p.name for p in (tmp_path / "out" / "aaaa0000").iterdir()) == sorted([_big, _lite])


def test_fetch_rejects_a_changed_file(tmp_path):
    manifest, source = _setup(tmp_path, {_big: b"big", _lite: b"lite"}, "0" * 64)
    with pytest.raises(SystemExit, match="sha256"):
        fetch_mod.fetch(manifest, tmp_path / "out", str(source))


def test_fetch_rejects_a_missing_file(tmp_path):
    manifest, source = _setup(tmp_path, {_big: b"big"})
    with pytest.raises(FileNotFoundError):
        fetch_mod.fetch(manifest, tmp_path / "out", str(source))
