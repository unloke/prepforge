"""Put the Stockfish nets the manifest names into a static engine tree.

The nets are not in git (the full one is 94 MB). The Python image stage has no Node, so this
reads each net from the engine's repository at the manifest's commit and checks it against
the manifest's sha256.

    python fetch_stockfish_net.py <stockfish.manifest.json> <engine dir> [base url or folder]
"""
from __future__ import annotations

import hashlib
import json
import sys
import urllib.request
from pathlib import Path


def raw_base(manifest: dict) -> str:
    # https://github.com/<owner>/<repo>/tree/<commit> -> its raw dist/ folder
    owner_repo, commit = manifest["source"].removeprefix("https://github.com/").split("/tree/")
    return f"https://raw.githubusercontent.com/{owner_repo}/{commit}/dist"


def fetch(manifest_path: Path, out_dir: Path, source: str | None = None) -> None:
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    base = source or raw_base(manifest)
    for engine in manifest["engines"].values():
        name = engine["net"]
        location = f"{base}/{name}"
        stream = urllib.request.urlopen(location) if "://" in location else open(location, "rb")
        with stream:
            data = stream.read()
        if hashlib.sha256(data).hexdigest() != manifest["files"][name]:
            raise SystemExit(f"{name} does not match the manifest sha256")
        target = out_dir / manifest["dir"] / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)


if __name__ == "__main__":
    fetch(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3] if len(sys.argv) > 3 else None)
