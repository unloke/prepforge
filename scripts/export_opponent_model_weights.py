#!/usr/bin/env python3
"""Export a Maia3-5M (or better-maia) PyTorch policy checkpoint for browser WebGPU Track B.

Outputs:
  - <out-dir>/opponent-policy-fp16-<sha12>.bin  (~10.2 MB raw float16, policy tensors only)
  - <out-dir>/opponent-model.manifest.json      (model-agnostic manifest for OpponentModelWorker)

Swapping Maia3-5M -> better-maia later requires only re-running this script on the new checkpoint.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import torch

INACTIVE_PREFIX = ("last_ln.", "fc_value", "fc_ponder")


def export_checkpoint(ckpt_path: Path, out_dir: Path, model_id: str, asset_base: str) -> dict:
    ck = torch.load(ckpt_path, map_location="cpu", weights_only=False)
    raw = ck.get("model") or ck.get("model_state_dict") or ck if isinstance(ck, dict) else ck
    sd = {k.replace("smolgen", "gab"): v for k, v in raw.items()}

    tensors: dict[str, dict] = {}
    chunks: list[bytes] = []
    offset = 0
    total_params = 0

    for name, tensor in sd.items():
        if name.startswith(INACTIVE_PREFIX) or name.endswith(".self_attn.gab_weight"):
            continue
        arr = tensor.detach().cpu().float().numpy()
        # Browser matMul kernels expect [in, out] for 2D weight matrices (except elo_embedding).
        transposed = arr.ndim == 2 and not name.startswith("elo_embedding")
        if transposed:
            arr = arr.T
        arr16 = np.ascontiguousarray(arr, dtype="<f2")
        tensors[name] = {
            "shape": [int(d) for d in arr16.shape],
            "offset": offset,
            "size": int(arr16.size),
            "transposed": bool(transposed),
        }
        chunks.append(arr16.tobytes())
        offset += int(arr16.size)
        total_params += int(arr16.size)

    blob = b"".join(chunks)
    sha256 = hashlib.sha256(blob).hexdigest()
    filename = f"opponent-policy-fp16-{sha256[:12]}.bin"

    out_dir.mkdir(parents=True, exist_ok=True)
    # Remove any older opponent-policy-fp16-*.bin in out_dir so only current artifact stays.
    for old in out_dir.glob("opponent-policy-fp16-*.bin"):
        if old.name != filename:
            old.unlink()

    (out_dir / filename).write_bytes(blob)

    manifest = {
        "schema_version": 1,
        "generated_utc": datetime.now(timezone.utc).isoformat(),
        "model_id": model_id,
        "history": 8,
        "num_squares": 64,
        "num_blocks": 8,
        "dim_vit": 256,
        "dim_emb": 128,
        "head_hid_dim": 256,
        "num_heads": 8,
        "logits_move_dim": 4352,
        "dtype": "float16",
        # Public model host revision the browser fetches `file` from (never our server).
        "asset_base": asset_base.rstrip("/") + "/",
        "file": filename,
        "bytes": len(blob),
        "sha256": sha256,
        "total_params": total_params,
        "tensors": tensors,
    }
    (out_dir / "opponent-model.manifest.json").write_text(
        json.dumps(manifest, indent=2), encoding="utf-8"
    )
    return manifest


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--ckpt", required=True, type=Path)
    parser.add_argument("--out-dir", default=Path("web-src/public/maia3"), type=Path)
    parser.add_argument("--model-id", default="maia3-5m")
    parser.add_argument("--asset-base", required=True, help="Hugging Face resolve/<revision>/ URL holding the .bin")
    args = parser.parse_args()

    manifest = export_checkpoint(args.ckpt, args.out_dir, args.model_id, args.asset_base)
    print(
        f"Exported {manifest['model_id']}: {manifest['file']} "
        f"({manifest['bytes'] / (1024*1024):.2f} MB, {manifest['total_params']:,} params, "
        f"{len(manifest['tensors'])} tensors, sha256={manifest['sha256'][:12]})"
    )


if __name__ == "__main__":
    main()
