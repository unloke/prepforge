"""Hint text for a trainer card: the author's note and the piece to move."""
from __future__ import annotations

from typing import Optional

from prepforge_chess.core.board import PIECE_NAMES, Board, parse_square
from prepforge_chess.core.models import OpeningNode
from prepforge_chess.services.repertoire_export import split_marks


def piece_name_at(fen: str, uci: str) -> Optional[str]:
    """Name of the piece a UCI move picks up ("knight", ...); ``None`` when the
    FEN/square doesn't resolve — a missing hint, not an error."""
    try:
        piece = Board(fen).piece_at(parse_square(uci[:2]))
    except Exception:  # noqa: BLE001 - malformed FEN/UCI just means no hint
        return None
    return PIECE_NAMES[piece[0]] if piece is not None else None


def node_annotation(node: OpeningNode) -> str:
    """The author's own strategy note for a move: its idea, plan or comment. The signs
    a comment opens with ("!") grade the move and hint at nothing."""
    return (node.strategic_idea or node.typical_plan or split_marks(node.comment or "")[1]).strip()
