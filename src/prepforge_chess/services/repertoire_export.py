from __future__ import annotations

import json
import re
import uuid
from typing import Any, Dict, List, Optional, Sequence, Tuple

from prepforge_chess.core import pgn as pgn_format
from prepforge_chess.core.board import STARTING_FEN, Board
from prepforge_chess.services.scheduler import path_to_node
from prepforge_chess.core.models import (
    Color,
    EngineEvaluation,
    MoveClassification,
    MoveRecord,
    MoveSource,
    OpeningNode,
    Repertoire,
)


PACKAGE_KIND = "prepforge_repertoire_package"
PACKAGE_SCHEMA_VERSION = 2

_ID_PATTERN = re.compile(r"^[A-Za-z0-9._-]{1,80}$")
_TAG_PATTERN = re.compile(r"^[A-Za-z0-9 _\-]{1,40}$")
_NAME_MAX = 200
# The tree code recurses once per move. No real line comes near this.
MAX_LINE_PLIES = 600

# A move's NAGs have no column: they open its note, spelled as people type them.
_SPELLED = {nag: text for text, nag in reversed(pgn_format.SYMBOLS.items())}
_NOT_MARKS = (0, 220, 221)  # "no annotation" and print-a-diagram: nothing about the move
# A letter is not read back as an annotation: a note may begin with that word.
_MARKS_PATTERN = re.compile(r"(?:(?:{0}|\$\d+)(?:\s+|$))*".format(
    "|".join(re.escape(text) for text in sorted(pgn_format.SYMBOLS, key=len, reverse=True) if text != "N")
))

_DRAWING_PATTERN = re.compile(r"\[%(cal|csl)\s+([^\]]*)\]")
# Any other comment command: [%clk ...], [%eval ...]. Data about a game, not a note.
_COMMAND_PATTERN = re.compile(r"\s*\[%[^\]]*\]")
_ARROW_DRAWING_RE = re.compile(r"^([GRBY])?([a-h][1-8])([a-h][1-8])$")
_CIRCLE_DRAWING_RE = re.compile(r"^([GRBY])?([a-h][1-8])$")


def _normalize_arrow_token(token: str) -> Optional[str]:
    match = _ARROW_DRAWING_RE.match(token.strip())
    if not match or match.group(2) == match.group(3):
        return None
    brush = match.group(1) or "G"
    return f"{brush}{match.group(2)}{match.group(3)}"


def _normalize_circle_token(token: str) -> Optional[str]:
    match = _CIRCLE_DRAWING_RE.match(token.strip())
    if not match:
        return None
    brush = match.group(1) or "G"
    return f"{brush}{match.group(2)}"


def valid_arrows(tokens: Any) -> List[str]:
    """The arrows a board can draw; anything else in the list is dropped."""
    return [token for token in tokens or [] if isinstance(token, str) and _normalize_arrow_token(token)]


def valid_circles(tokens: Any) -> List[str]:
    return [token for token in tokens or [] if isinstance(token, str) and _normalize_circle_token(token)]


def _split_marks(note: str) -> Tuple[List[int], str]:
    """The annotations a note begins with ("!? \u00b1 The point"), as NAGs, and the rest."""
    marks = _MARKS_PATTERN.match(note).group(0)
    return [int(mark[1:]) if mark[0] == "$" else pgn_format.SYMBOLS[mark] for mark in marks.split()], note[len(marks):]


def _with_marks(nags: List[int], note: str) -> str:
    return " ".join([*(_SPELLED.get(nag, "${0}".format(nag)) for nag in nags), *([note] if note else [])])


def _position_key(board: Board) -> str:
    """The position without its move clocks."""
    return " ".join(board.fen().split()[:4])


def _extract_drawings(comment: Optional[str]) -> Tuple[Optional[str], List[str], List[str]]:
    """Pull Lichess/PGN [%cal ...] arrows and [%csl ...] circles out of a comment.

    Preserves the four standard PGN brush letters (G, R, B, Y), defaulting bare
    square tokens to G so four-colour drawings survive PGN import/export intact."""
    if not comment:
        return None, [], []
    arrows: List[str] = []
    circles: List[str] = []

    def _take(match: "re.Match[str]") -> str:
        kind = match.group(1)
        for raw in match.group(2).split(","):
            if kind == "cal":
                parsed = _normalize_arrow_token(raw)
                if parsed and parsed not in arrows:
                    arrows.append(parsed)
            else:
                parsed = _normalize_circle_token(raw)
                if parsed and parsed not in circles:
                    circles.append(parsed)
        return ""

    cleaned = _DRAWING_PATTERN.sub(_take, comment).strip()
    return (cleaned or None), arrows, circles


# What ``export_tree_pgn`` writes for a disabled branch and for tags. They use
# the PGN comment-command form (``[%cmd ...]``, like Lichess's ``[%cal ...]``) so
# that a note's own text, "[disabled]" or "[critical]" included, is never read
# back as one.
_DISABLED_MARKER = "[%pf-disabled]"
_MARKER_PATTERN = re.compile(r"\s*\[%pf-(disabled|tags)(?: ([^\]]*))?\]")


def _tags_marker(tags: List[str]) -> str:
    return "[%pf-tags " + ",".join(tags) + "]"


def _extract_markers(comment: Optional[str]) -> Tuple[Optional[str], bool, List[str]]:
    """Read back the markers ``export_tree_pgn`` writes into a comment. Returns
    the comment without them, whether the branch was disabled, and its tags (an
    item that is not a valid tag is skipped). Any other text, brackets included,
    stays as written."""
    found = {"disabled": False, "tags": []}

    def _take(match: "re.Match[str]") -> str:
        if match.group(1) == "disabled":
            found["disabled"] = True
        else:
            items = [item.strip() for item in (match.group(2) or "").split(",")]
            found["tags"].extend(item for item in items if _TAG_PATTERN.match(item))
        return ""

    text = _MARKER_PATTERN.sub(_take, comment or "").strip()
    return (text or None), found["disabled"], found["tags"]


def _validate_id(value: Any, label: str) -> str:
    if not isinstance(value, str) or not _ID_PATTERN.match(value):
        raise ValueError("invalid {0}".format(label))
    return value


def _validate_tags(values: Any) -> List[str]:
    if values is None:
        return []
    if not isinstance(values, list):
        raise ValueError("tags must be a list")
    result: List[str] = []
    for item in values:
        if not isinstance(item, str) or not _TAG_PATTERN.match(item):
            raise ValueError("invalid tag value: {0!r}".format(item))
        result.append(item)
    return result


def _validate_text(value: Any, label: str, max_len: Optional[int] = None) -> str:
    if value is None:
        return ""
    if not isinstance(value, str):
        raise ValueError("{0} must be a string".format(label))
    if max_len is not None and len(value) > max_len:
        raise ValueError("{0} exceeds {1} characters".format(label, max_len))
    return value


class RepertoireExportService:
    def export_package(self, repertoire: Repertoire) -> Dict[str, Any]:
        nodes = [
            self._node_to_dict(node, depth)
            for node, depth in repertoire.root_node.walk_with_depth()
        ]
        return {
            "kind": PACKAGE_KIND,
            "schema_version": PACKAGE_SCHEMA_VERSION,
            "repertoire": {
                "id": repertoire.id,
                "name": repertoire.name,
                "color": repertoire.color.value,
                "root_fen": repertoire.root_fen,
                "root_node_id": repertoire.root_node.id,
                "notes": repertoire.notes,
                "tags": list(repertoire.tags),
            },
            "nodes": nodes,
        }

    def export_package_json(self, repertoire: Repertoire, *, indent: int = 2) -> str:
        return json.dumps(
            self.export_package(repertoire),
            ensure_ascii=True,
            indent=indent,
            sort_keys=True,
        )

    def import_package_json(self, text: str) -> Repertoire:
        return self.import_package(json.loads(text))

    def import_package(self, package: Dict[str, Any]) -> Repertoire:
        if package.get("kind") != PACKAGE_KIND:
            raise ValueError("not a PrepForge repertoire package")
        if package.get("schema_version") != PACKAGE_SCHEMA_VERSION:
            raise ValueError("unsupported repertoire package schema")

        repertoire_payload = package["repertoire"]
        repertoire_id = _validate_id(repertoire_payload.get("id"), "repertoire id")
        nodes: Dict[str, OpeningNode] = {}

        for payload in package.get("nodes", []):
            node_id = _validate_id(payload.get("id"), "node id")
            payload = dict(payload)
            payload["id"] = node_id
            if payload.get("parent_id") is not None:
                payload["parent_id"] = _validate_id(payload["parent_id"], "node parent_id")
            payload["tags"] = _validate_tags(payload.get("tags"))
            payload["comment"] = _validate_text(payload.get("comment"), "comment")
            nodes[node_id] = self._node_from_dict(payload, repertoire_id)

        for payload in package.get("nodes", []):
            parent = nodes[payload["id"]]
            for child_id in payload.get("children", []):
                if not isinstance(child_id, str):
                    continue
                child = nodes.get(child_id)
                if child is not None and child.parent_id == parent.id:
                    parent.children.append(child)

        root_node_id = _validate_id(repertoire_payload.get("root_node_id"), "root_node_id")
        root_node = nodes.get(root_node_id)
        if root_node is None:
            raise ValueError("package root node is missing")

        # Training keys must come from the played position, even when an
        # imported package has inconsistent derived FEN or mover fields.
        stack = [(root_node, Board(repertoire_payload["root_fen"]))]
        visited = set()
        while stack:
            parent, board = stack.pop()
            if parent.id in visited:
                raise ValueError("duplicate node in repertoire tree")
            visited.add(parent.id)
            parent.fen = board.fen()
            parent.side_to_move = Color.WHITE if board.turn else Color.BLACK
            for child in parent.children:
                if child.move is None:
                    raise ValueError("missing move in repertoire tree")
                after = board.copy()
                after.push(child.move.uci)
                child.move.fen_before = parent.fen
                child.move.fen_after = after.fen()
                child.move.side_to_move = parent.side_to_move
                stack.append((child, after))

        return Repertoire(
            id=repertoire_id,
            name=_validate_text(repertoire_payload.get("name"), "name", _NAME_MAX) or "Untitled",
            color=Color(repertoire_payload["color"]),
            root_fen=repertoire_payload["root_fen"],
            root_node=root_node,
            notes=_validate_text(repertoire_payload.get("notes"), "notes") or None,
            tags=_validate_tags(repertoire_payload.get("tags")),
        )

    def export_mainline_pgn(
        self,
        repertoire: Repertoire,
        *,
        include_disabled: bool = False,
    ) -> str:
        return self._format_pgn(
            repertoire,
            self._mainline_nodes(repertoire.root_node, include_disabled=include_disabled),
        )

    def export_node_path_pgn(
        self,
        repertoire: Repertoire,
        node_id: str,
        *,
        include_disabled: bool = False,
    ) -> str:
        nodes = path_to_node(repertoire.root_node, node_id)
        if not include_disabled and any(not node.is_enabled for node in nodes):
            raise ValueError("node path contains a disabled branch")
        return self._format_pgn(repertoire, nodes)

    def export_tree_pgn(self, repertoire: Repertoire) -> str:
        """Export the whole repertoire as PGN with variations (RAVs)."""
        game = pgn_format.Game()
        game.headers["Event"] = "PrepForge Repertoire"
        game.headers["Site"] = "PrepForge"
        game.headers["White"] = repertoire.name if repertoire.color is Color.WHITE else "Opponent"
        game.headers["Black"] = repertoire.name if repertoire.color is Color.BLACK else "Opponent"
        game.headers["Result"] = "*"
        game.headers["PrepForgeColor"] = repertoire.color.value
        game.headers["PrepForgeId"] = repertoire.id

        try:
            board = Board(repertoire.root_fen or STARTING_FEN)
        except ValueError:
            board = Board()
        game.setup(board)

        def annotate(pgn_node, node):
            pgn_node.nags, note = _split_marks(node.comment or "")
            parts = [note] if note else []
            cal = [t for raw in node.arrows if (t := _normalize_arrow_token(raw))]
            csl = [t for raw in node.circles if (t := _normalize_circle_token(raw))]
            if cal:
                parts.append("[%cal " + ",".join(cal) + "]")
            if csl:
                parts.append("[%csl " + ",".join(csl) + "]")
            if not node.is_enabled:
                parts.append(_DISABLED_MARKER)
            if node.tags:
                parts.append(_tags_marker(node.tags))
            pgn_node.comment = " ".join(parts)

        annotate(game, repertoire.root_node)

        def add_subtree(parent_pgn_node, opening_node):
            children = sorted(
                [c for c in opening_node.children if c.move is not None],
                key=lambda c: (not c.is_mainline, not c.is_enabled),
            )
            for index, child in enumerate(children):
                if index == 0:
                    new_node = parent_pgn_node.add_main_variation(child.move.uci)
                else:
                    new_node = parent_pgn_node.add_variation(child.move.uci)
                annotate(new_node, child)
                add_subtree(new_node, child)

        add_subtree(game, repertoire.root_node)
        return str(game)

    def import_tree_pgn(
        self,
        pgn_text: str,
        *,
        name: str,
        color: Color,
    ) -> Tuple[Repertoire, List[str]]:
        """One Repertoire from every game in a PGN, plus what was left out: the games by
        name, and each variation that breaks off at the move it could not read.

        A Lichess study is one game per chapter. Chapters merge into one tree; one
        that starts from a position hangs from that position once another chapter
        reaches it. One that cannot be read, that is text alone, or whose position no
        chapter reaches is left out and named."""
        if not pgn_text or not pgn_text.strip():
            raise ValueError("PGN text is empty")

        games = list(pgn_format.read_games(pgn_text))
        broken = [game for game in games if game.errors]
        playable = [game for game in games if not game.errors and game.variations]
        if not playable:
            if broken:
                raise ValueError("Couldn't read this PGN: {0}".format(broken[0].errors[0]))
            raise ValueError("PGN must contain at least one legal move.")

        # The tree starts where the first chapter from the initial position does.
        first = next((game for game in playable if not game.headers.get("FEN")), playable[0])
        repertoire_id = str(uuid.uuid4())
        starting_fen = first.headers.get("FEN") or STARTING_FEN
        root = OpeningNode(
            id=str(uuid.uuid4()),
            repertoire_id=repertoire_id,
            parent_id=None,
            move=None,
            fen=starting_fen,
            side_to_move=Color.WHITE if "w" in (starting_fen.split(" ")[1:2] or ["w"])[0] else Color.BLACK,
            is_mainline=False,
            is_user_prepared_move=False,
            is_enabled=True,
            source=MoveSource.IMPORTED_PGN,
        )
        # The first node to reach each position, where a later chapter may start.
        reached = {_position_key(first.board()): root}

        def annotate(node: OpeningNode, texts: List[str], nags: Sequence[int] = (), *, ours: bool) -> bool:
            """Add a chapter's annotations; True when it marks the move disabled."""
            disabled = False
            marks, body = _split_marks(node.comment or "")
            marks += [nag for nag in dict.fromkeys(nags) if nag not in (*marks, *_NOT_MARKS)]
            for text in texts:
                note, arrows, circles = _extract_drawings(text)
                if ours:
                    note, marked, tags = _extract_markers(note)
                    disabled = disabled or marked
                    node.tags += [tag for tag in tags if tag not in node.tags]
                    note = (note or "").replace("\uff5d", "}")  # core.pgn writes "}" so
                note = _COMMAND_PATTERN.sub("", note or "").strip()
                if note and note not in body:
                    body = "\n\n".join(part for part in (body, note) if part)
                node.arrows += [arrow for arrow in arrows if arrow not in node.arrows]
                node.circles += [circle for circle in circles if circle not in node.circles]
            node.comment = _with_marks(marks, body) or None
            return disabled

        def attach(pgn_node, parent: OpeningNode, board: Board, chapter: pgn_format.Game, depth: int = 1) -> None:
            ours = "PrepForgeColor" in chapter.headers
            for variation in pgn_node.variations:
                if depth > MAX_LINE_PLIES:
                    chapter.cut.append("{0}.{1} {2}".format(
                        board.fullmove_number, "" if board.turn else "..", board.san(variation.move)))
                    continue
                node = next((c for c in parent.children if c.move.uci == variation.move), None)
                after = board.copy()
                after.push(variation.move)
                known = node is not None
                if node is None:
                    mover = Color.WHITE if board.turn else Color.BLACK
                    node = OpeningNode(
                        id=str(uuid.uuid4()),
                        repertoire_id=repertoire_id,
                        parent_id=parent.id,
                        move=MoveRecord(
                            uci=variation.move,
                            san=board.san(variation.move),
                            fen_before=board.fen(),
                            fen_after=after.fen(),
                            move_number=board.fullmove_number,
                            ply=board.ply() + 1,
                            side_to_move=mover,
                            source=MoveSource.IMPORTED_PGN,
                        ),
                        fen=after.fen(),
                        side_to_move=Color.BLACK if board.turn else Color.WHITE,
                        is_mainline=not parent.children,
                        is_user_prepared_move=mover is color,
                        is_enabled=True,
                        source=MoveSource.IMPORTED_PGN,
                    )
                    parent.children.append(node)
                    reached.setdefault(_position_key(after), node)
                # The introduction stays with its branch, ahead of the move's own note.
                disabled = annotate(node, [variation.starting_comment, variation.comment], variation.nags, ours=ours)
                if not known:
                    node.is_enabled = not disabled
                attach(variation, node, after, chapter, depth + 1)

        waiting = sorted(playable, key=lambda game: game is not first)
        progress = True
        while waiting and progress:
            progress, rest = False, []
            for game in waiting:
                board = game.board()
                anchor = reached.get(_position_key(board))
                if anchor is None:
                    rest.append(game)
                    continue
                progress = True
                # A PGN this app exported (export_tree_pgn) marks disabled branches
                # and tags at the end of each comment. Other PGNs keep their text.
                ours = "PrepForgeColor" in game.headers
                annotate(anchor, [game.comment], ours=ours)
                if anchor is not root:
                    # Continue this tree's move numbers, not the chapter's.
                    board = Board(anchor.fen)
                attach(game, anchor, board, game)
            waiting = rest

        repertoire = Repertoire(
            id=repertoire_id,
            name=name.strip() or "Imported repertoire",
            color=color,
            root_fen=starting_fen,
            root_node=root,
            notes=first.headers.get("Annotator") or None,
            tags=[],
            is_active=True,
        )
        left_out = []
        for game in games:
            chapter = game.headers.get("ChapterName") or game.headers["Event"]
            if game in broken or game in waiting or (game.comment and not game.variations):
                left_out.append(chapter)
            else:
                left_out += ["{0} {1}".format(chapter, line) if len(games) > 1 else line for line in game.cut]
        return repertoire, left_out

    def _node_to_dict(self, node: OpeningNode, depth: int) -> Dict[str, Any]:
        return {
            "id": node.id,
            "repertoire_id": node.repertoire_id,
            "parent_id": node.parent_id,
            "depth": depth,
            "fen": node.fen,
            "side_to_move": node.side_to_move.value,
            "move": self._move_to_dict(node.move),
            "engine_evaluation": self._evaluation_to_dict(node.engine_evaluation),
            "maia_probability": node.maia_probability,
            "is_mainline": node.is_mainline,
            "is_user_prepared_move": node.is_user_prepared_move,
            "is_enabled": node.is_enabled,
            "comment": node.comment,
            "tags": list(node.tags),
            "arrows": list(node.arrows),
            "circles": list(node.circles),
            "tactical_warning": node.tactical_warning,
            "strategic_idea": node.strategic_idea,
            "typical_plan": node.typical_plan,
            "source": node.source.value,
            "children": [child.id for child in node.children],
        }

    def _node_from_dict(self, payload: Dict[str, Any], repertoire_id: str) -> OpeningNode:
        return OpeningNode(
            id=payload["id"],
            repertoire_id=repertoire_id,
            parent_id=payload.get("parent_id"),
            move=self._move_from_dict(payload.get("move")),
            fen=payload["fen"],
            side_to_move=Color(payload["side_to_move"]),
            engine_evaluation=self._evaluation_from_dict(payload.get("engine_evaluation")),
            maia_probability=payload.get("maia_probability"),
            is_mainline=payload.get("is_mainline", False),
            is_user_prepared_move=payload.get("is_user_prepared_move", False),
            is_enabled=payload.get("is_enabled", True),
            comment=payload.get("comment"),
            tags=list(payload.get("tags", [])),
            arrows=valid_arrows(payload.get("arrows")),
            circles=valid_circles(payload.get("circles")),
            tactical_warning=payload.get("tactical_warning"),
            strategic_idea=payload.get("strategic_idea"),
            typical_plan=payload.get("typical_plan"),
            source=MoveSource(payload.get("source", MoveSource.MANUAL.value)),
        )

    def _move_to_dict(self, move: Optional[MoveRecord]) -> Optional[Dict[str, Any]]:
        if move is None:
            return None
        return {
            "uci": move.uci,
            "san": move.san,
            "fen_before": move.fen_before,
            "fen_after": move.fen_after,
            "move_number": move.move_number,
            "ply": move.ply,
            "side_to_move": move.side_to_move.value,
            "source": move.source.value,
            "engine_eval_before": self._evaluation_to_dict(move.engine_eval_before),
            "engine_eval_after": self._evaluation_to_dict(move.engine_eval_after),
            "best_move_uci": move.best_move_uci,
            "best_move_eval": self._evaluation_to_dict(move.best_move_eval),
            "classification": move.classification.value,
            "comment": move.comment,
            "tags": list(move.tags),
        }

    def _move_from_dict(self, payload: Optional[Dict[str, Any]]) -> Optional[MoveRecord]:
        if payload is None:
            return None
        return MoveRecord(
            uci=payload["uci"],
            san=payload["san"],
            fen_before=payload["fen_before"],
            fen_after=payload["fen_after"],
            move_number=payload["move_number"],
            ply=payload["ply"],
            side_to_move=Color(payload["side_to_move"]),
            source=MoveSource(payload.get("source", MoveSource.MANUAL.value)),
            engine_eval_before=self._evaluation_from_dict(payload.get("engine_eval_before")),
            engine_eval_after=self._evaluation_from_dict(payload.get("engine_eval_after")),
            best_move_uci=payload.get("best_move_uci"),
            best_move_eval=self._evaluation_from_dict(payload.get("best_move_eval")),
            classification=MoveClassification(
                payload.get("classification", MoveClassification.UNKNOWN.value)
            ),
            comment=payload.get("comment"),
            tags=list(payload.get("tags", [])),
        )

    def _evaluation_to_dict(
        self,
        evaluation: Optional[EngineEvaluation],
    ) -> Optional[Dict[str, Any]]:
        if evaluation is None:
            return None
        return {
            "engine": evaluation.engine,
            "depth": evaluation.depth,
            "nodes": evaluation.nodes,
            "time_ms": evaluation.time_ms,
            "score_cp": evaluation.score_cp,
            "mate_in": evaluation.mate_in,
            "best_move_uci": evaluation.best_move_uci,
            "pv": list(evaluation.pv),
            "wdl": dict(evaluation.wdl) if evaluation.wdl is not None else None,
        }

    def _evaluation_from_dict(
        self,
        payload: Optional[Dict[str, Any]],
    ) -> Optional[EngineEvaluation]:
        if payload is None:
            return None
        return EngineEvaluation(
            engine=payload["engine"],
            depth=payload.get("depth"),
            nodes=payload.get("nodes"),
            time_ms=payload.get("time_ms"),
            score_cp=payload.get("score_cp"),
            mate_in=payload.get("mate_in"),
            best_move_uci=payload.get("best_move_uci"),
            pv=list(payload.get("pv", [])),
            wdl=payload.get("wdl"),
        )

    def _mainline_nodes(
        self,
        root: OpeningNode,
        *,
        include_disabled: bool,
    ) -> List[OpeningNode]:
        path: List[OpeningNode] = []
        node = root
        while True:
            candidates = [
                child for child in node.children if include_disabled or child.is_enabled
            ]
            mainline = [child for child in candidates if child.is_mainline]
            if mainline:
                node = mainline[0]
            elif len(candidates) == 1:
                node = candidates[0]
            else:
                break
            path.append(node)
        return path

    def _format_pgn(self, repertoire: Repertoire, nodes: List[OpeningNode]) -> str:
        headers = [
            ("Event", repertoire.name),
            ("Site", "PrepForge Chess"),
            ("White", "Repertoire" if repertoire.color is Color.WHITE else "?"),
            ("Black", "Repertoire" if repertoire.color is Color.BLACK else "?"),
            ("Result", "*"),
        ]
        if repertoire.root_fen != STARTING_FEN:
            headers.append(("SetUp", "1"))
            headers.append(("FEN", repertoire.root_fen))

        header_text = "\n".join(
            '[{0} "{1}"]'.format(name, self._escape_header(value))
            for name, value in headers
        )
        moves = [node.move for node in nodes if node.move is not None]
        return "{0}\n\n{1}".format(header_text, self._format_movetext(moves))

    def _format_movetext(self, moves: List[MoveRecord]) -> str:
        if not moves:
            return "*"

        parts: List[str] = []
        for index, move in enumerate(moves):
            previous = moves[index - 1] if index > 0 else None
            if move.side_to_move is Color.WHITE:
                parts.append("{0}.".format(move.move_number))
            elif previous is None or previous.move_number != move.move_number:
                parts.append("{0}...".format(move.move_number))
            parts.append(move.san)
        parts.append("*")
        return " ".join(parts)

    def _escape_header(self, value: str) -> str:
        return str(value).replace("\\", "\\\\").replace('"', '\\"')
