"""PGN reading and writing: headers, mainline, variations, comments and NAGs.

A game is a tree of ``GameNode`` (one per move, UCI-keyed). ``read_games`` collects
problems on ``Game.errors`` instead of raising and drops the rest of a variation
after its first bad move, so one typo never loses the rest of a paste. Text that
does not look like a move is skipped. ``str(game)`` writes the seven-tag roster,
the other headers, then the movetext on one line.
"""
from __future__ import annotations

import re
from typing import Dict, Iterator, List, Optional, Tuple

from prepforge_chess.core.board import STARTING_FEN, Board

ROSTER = ("Event", "Site", "Date", "Round", "White", "Black", "Result")
_ROSTER_DEFAULTS = ("?", "?", "????.??.??", "?", "?", "?", "*")
_GLYPHS = {"!": 1, "?": 2, "!!": 3, "??": 4, "!?": 5, "?!": 6}
_STANDARD = ("", "standard", "chess", "from position")
_CHESS960 = ("chess960", "chess 960", "fischerandom", "fischer random", "chess960 (fischerandom)")
_MOVE = re.compile(
    r"^(?:[NBRQK]?[a-h]?[1-8]?x?-?[a-h][1-8](?:=?[nbrqNBRQ])?|[O0]-[O0](?:-[O0])?|--|Z0)[+#]?$"
)
_TOKEN = re.compile(
    r"""
      ^\[(?P<tag>[A-Za-z0-9][A-Za-z0-9_+\#=:-]*)\s+"(?P<value>[^\r\n]*)"\]\s*?$
    | (?P<escape>^[%\[][^\n]*)
    | \{(?P<comment>[^}]*)\}?
    | ;[^\n]*
    | \$(?P<nag>\d+)
    | (?P<open>\()
    | (?P<close>\))
    | (?P<result>1-0|0-1|1/2-1/2|\*)(?![\w/-])
    | \d+\.+
    | (?P<glyph>!!|\?\?|!\?|\?!|!|\?)
    | (?P<word>[A-Za-z0-9][A-Za-z0-9=+\#/-]*|--)
    | \S
    """,
    re.MULTILINE | re.VERBOSE,
)


class GameNode:
    __slots__ = ("parent", "move", "variations", "comment", "starting_comment", "nags")

    def __init__(self, parent: Optional["GameNode"] = None, move: Optional[str] = None) -> None:
        self.parent = parent
        self.move = move  # UCI; None on the game root
        self.variations: List[GameNode] = []
        self.comment = ""
        self.starting_comment = ""
        self.nags: List[int] = []

    def board(self) -> Board:
        """The position after this node's move."""
        path = []
        node = self
        while node.parent is not None:
            path.append(node.move)
            node = node.parent
        board = node.board()
        for uci in reversed(path):
            board.push(uci)
        return board.copy()

    def add_variation(self, uci: str) -> "GameNode":
        child = GameNode(self, uci)
        self.variations.append(child)
        return child

    def add_main_variation(self, uci: str) -> "GameNode":
        child = GameNode(self, uci)
        self.variations.insert(0, child)
        return child

    def next(self) -> Optional["GameNode"]:
        return self.variations[0] if self.variations else None

    def mainline(self) -> Iterator["GameNode"]:
        node = self.next()
        while node is not None:
            yield node
            node = node.next()

    def mainline_moves(self) -> List[str]:
        return [node.move for node in self.mainline()]


class Game(GameNode):
    __slots__ = ("headers", "errors")

    def __init__(self) -> None:
        super().__init__()
        self.headers: Dict[str, str] = dict(zip(ROSTER, _ROSTER_DEFAULTS))
        self.errors: List[str] = []

    def board(self) -> Board:
        variant = self.headers.get("Variant", "").lower()
        if variant not in _STANDARD and variant not in _CHESS960:
            raise ValueError("unsupported variant: {0}".format(self.headers["Variant"]))
        return Board(self.headers.get("FEN") or STARTING_FEN)

    def setup(self, board: Board) -> None:
        fen = board.fen()
        if fen == STARTING_FEN:
            self.headers.pop("FEN", None)
            self.headers.pop("SetUp", None)
        else:
            self.headers["FEN"] = fen
            self.headers["SetUp"] = "1"

    def __str__(self) -> str:
        return export(self)


# -- reading ------------------------------------------------------------------


class _Reader:
    """One game's movetext state: the current node and board, and the lines to
    return to at each ``)``."""

    def __init__(self, game: Game) -> None:
        self.game = game
        self.node: GameNode = game
        self.board: Optional[Board] = None
        self.stack: List[Tuple[GameNode, Board]] = []
        self.branch_from: Optional[GameNode] = None  # set just inside "(": the next move's parent
        self.starting: List[str] = []
        self.skip = 0  # >0 while dropping the rest of a broken line: its open-paren depth + 1
        self.moved = False

    def start(self) -> None:
        if self.board is None:
            self.moved = True
            try:
                self.board = self.game.board()
            except ValueError as exc:
                self.fail(str(exc))
                self.board = Board()

    def fail(self, message: str) -> None:
        self.game.errors.append(message)
        self.skip = 1
        self.branch_from = None
        self.starting = []

    def finish(self) -> Game:
        if self.stack:
            self.game.errors.append("Unmatched opening parenthesis")
        return self.game

    def close(self) -> None:
        if self.stack:
            self.node, self.board = self.stack.pop()
        self.branch_from = None
        self.starting = []


def read_games(text: str) -> Iterator[Game]:
    """Every game in ``text``, in order."""
    reader: Optional[_Reader] = None
    for match in _TOKEN.finditer((text or "").lstrip("\ufeff")):
        token = match.group(0)
        kind = "tag" if match.group("tag") is not None else match.lastgroup
        if kind == "tag":
            if reader is not None and reader.moved:
                yield reader.finish()
                reader = None
            if reader is None:
                reader = _Reader(Game())
            reader.game.headers[match.group("tag")] = re.sub(r'\\(["\\])', r'\1', match.group("value"))
            continue
        if kind == "escape" or token.startswith(";") or token[0].isdigit() and token.endswith("."):
            continue
        if reader is None:
            reader = _Reader(Game())
        reader.start()
        if reader.skip:
            if kind == "open":
                reader.skip += 1
            elif kind == "close":
                reader.skip -= 1
                if not reader.skip:
                    reader.close()
            elif kind == "result" and not reader.stack:
                yield reader.finish()
                reader = None
            continue
        if kind == "comment":
            body = match.group("comment").strip()
            if reader.branch_from is not None:
                reader.starting.append(body)
            elif reader.node is reader.game:
                reader.game.comment = _join(reader.game.comment, body)
            else:
                reader.node.comment = _join(reader.node.comment, body)
        elif kind in ("nag", "glyph"):
            if reader.node is not reader.game and reader.branch_from is None:
                reader.node.nags.append(int(match.group("nag")) if kind == "nag" else _GLYPHS[token])
        elif kind == "open":
            if reader.node is reader.game or reader.branch_from is not None:
                reader.skip = 1  # nothing to branch from
                continue
            reader.stack.append((reader.node, reader.board))
            reader.board = reader.board.before_last()
            reader.branch_from = reader.node.parent
        elif kind == "close":
            reader.close()
        elif kind == "result":
            if not reader.stack:
                if reader.game.headers["Result"] == "*":
                    reader.game.headers["Result"] = token
                yield reader.finish()
                reader = None
        elif kind == "word" and _MOVE.match(token):
            if token.startswith(("--", "Z0")):
                reader.fail("null moves are not supported")
                continue
            try:
                uci = reader.board.parse_san(token)
            except ValueError as exc:
                reader.fail(str(exc))
                continue
            parent = reader.branch_from if reader.branch_from is not None else reader.node
            child = parent.add_variation(uci)
            if reader.starting:
                child.starting_comment = " ".join(part for part in reader.starting if part)
            reader.branch_from = None
            reader.starting = []
            reader.board.push(uci)
            reader.node = child
    if reader is not None:
        yield reader.finish()


def _join(existing: str, body: str) -> str:
    if not body:
        return existing
    return "{0} {1}".format(existing, body) if existing else body


def read_game(text: str) -> Optional[Game]:
    return next(read_games(text), None)


# -- writing ------------------------------------------------------------------


def _comment(text: str) -> str:
    return "{ " + text.replace("}", "").strip() + " }"


def _header(key: str, value: str) -> str:
    escaped = value.replace("\\", "\\\\").replace('"', '\\"')
    return f'[{key} "{escaped}"]'


def export(game: Game) -> str:
    lines = [_header(key, game.headers.get(key, default))
             for key, default in zip(ROSTER, _ROSTER_DEFAULTS)]
    lines += [_header(key, value)
              for key, value in game.headers.items() if key not in ROSTER]
    tokens: List[str] = []
    if game.comment:
        tokens.append(_comment(game.comment))
    if game.variations:
        _export_line(game, game.board(), tokens, force=True)
    tokens.append(game.headers.get("Result", "*"))
    return "\n".join(lines) + "\n\n" + " ".join(tokens)


def _export_move(node: GameNode, board: Board, tokens: List[str], force: bool) -> bool:
    """Write one move; return whether a following black move must repeat its number."""
    if node.starting_comment:
        tokens.append(_comment(node.starting_comment))
        force = True
    if board.turn:
        tokens.append("{0}.".format(board.fullmove_number))
    elif force:
        tokens.append("{0}...".format(board.fullmove_number))
    tokens.append(board.san(node.move))
    tokens.extend("${0}".format(nag) for nag in node.nags)
    if node.comment:
        tokens.append(_comment(node.comment))
        return True
    return False


def _export_line(parent: GameNode, board: Board, tokens: List[str], force: bool) -> None:
    """Write ``parent``'s mainline and its side lines; ``board`` stands at
    ``parent`` on entry and is left there."""
    node = parent
    pushed = 0
    while node.variations:
        main = node.variations[0]
        force = _export_move(main, board, tokens, force)
        for side in node.variations[1:]:
            tokens.append("(")
            after = _export_move(side, board, tokens, True)
            board.push(side.move)
            _export_line(side, board, tokens, after)
            board.pop()
            tokens.append(")")
            force = True
        board.push(main.move)
        pushed += 1
        node = main
    for _ in range(pushed):
        board.pop()
