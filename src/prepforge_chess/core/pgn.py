"""PGN reading and writing: headers, mainline, variations, comments and NAGs.

A game is a tree of ``GameNode`` (one per move, UCI-keyed). ``read_games`` collects
problems instead of raising. A bad move or an unreadable word in a variation cuts
that variation there and is named on ``Game.cut``; in the main line it makes the
game unreadable and is named on ``Game.errors``. Nothing that could be a move is
skipped in silence. The browser reads by the same rules (web-src/analyze-pgn.js);
tests/fixtures/pgn_cases.json holds both to them. ``str(game)`` writes the
seven-tag roster, the other headers, then the movetext on one line.
"""
from __future__ import annotations

import re
from typing import Dict, Iterator, List, Optional, Tuple

from prepforge_chess.core.board import STARTING_FEN, Board
from prepforge_chess.core.limits import MAX_MOVES, check_size

ROSTER = ("Event", "Site", "Date", "Round", "White", "Black", "Result")
_ROSTER_DEFAULTS = ("?", "?", "????.??.??", "?", "?", "?", "*")
_STANDARD = ("", "standard", "chess", "from position")
_CHESS960 = ("chess960", "chess 960", "fischerandom", "fischer random", "chess960 (fischerandom)")
# Each annotation as people type it, and its NAG. The first spelling of a NAG is
# the one shown in a note.
SYMBOLS = {
    "!": 1, "?": 2, "!!": 3, "??": 4, "!?": 5, "?!": 6, "\u25a1": 7, "=": 10, "\u221e": 13,
    "\u2a72": 14, "+=": 14, "+/=": 14, "\u2a71": 15, "=+": 15, "=/+": 15,
    "\u00b1": 16, "+/-": 16, "\u2213": 17, "-/+": 17, "+-": 18, "-+": 19,
    "\u2a00": 22, "\u27f3": 32, "\u2192": 36, "\u2191": 40, "\u21c6": 132, "N": 146,
}
_SAN = r"[NBRQK]?[a-h]?[1-8]?x?-?[a-h][1-8](?:=?[nbrqNBRQ])?|[O0]-[O0](?:-[O0])?"
_SYMBOL = "|".join(re.escape(text) for text in sorted(SYMBOLS, key=len, reverse=True) if text != "N")
_MOVE = re.compile(rf"^({_SAN})(?:\+\+?|#|mate|ch|e\.?p\.?)*?((?:{_SYMBOL})*)$")
_ANNOTATION = re.compile(_SYMBOL)
_ANNOTATIONS = re.compile(rf"^(?:N|(?:{_SYMBOL})+)$")
_ASIDE = re.compile(r"^(?:e\.?p\.?|mate|ch|[^\w]*)$")  # said about a move already read
_NULL = re.compile(r"^(?:--|Z0)[+#!?]*$")
_RESULT = re.compile(r"^(.*?)(1-0|0-1|1/2(?:-1/2)?|\*)$")
_NUMBER = re.compile(r"^\d*\.+|^\d+$")
_SPELLING = str.maketrans({
    "\u2010": "-", "\u2011": "-", "\u2012": "-", "\u2013": "-", "\u2014": "-", "\u2212": "-",
    "\u00bd": "1/2", "\u2026": "...",
    **dict(zip("\u2654\u2655\u2656\u2657\u2658\u2659", ("K", "Q", "R", "B", "N", ""))),
    **dict(zip("\u265a\u265b\u265c\u265d\u265e\u265f", ("K", "Q", "R", "B", "N", ""))),
})
_TOKEN = re.compile(
    r"""
      \[(?P<tag>[A-Za-z0-9][\w+\#=:-]*)[ \t]+"(?P<value>(?:[^"\\\r\n]|\\.)*)"[ \t]*\]
    | ^[ \t]*\[(?P<tag2>[A-Za-z0-9][\w+\#=:-]*)[ \t]+"(?P<value2>[^\r\n]*)"\][ \t]*\r?$
    | (?P<escape>^%[^\r\n]*|^[ \t]*\[[^\r\n]*\][ \t]*\r?$)
    | \{(?P<comment>[^}]*)\}
    | ;(?P<line>[^\r\n]*)
    | \$(?P<nag>\d+)
    | (?P<open>\()
    | (?P<close>\))
    | (?P<unclosed>\{)
    | (?P<word>[^\s(){};$]+)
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
    __slots__ = ("headers", "errors", "cut")

    def __init__(self) -> None:
        super().__init__()
        self.headers: Dict[str, str] = dict(zip(ROSTER, _ROSTER_DEFAULTS))
        self.errors: List[str] = []  # why the game cannot be read
        self.cut: List[str] = []  # where a variation was cut short: "3... --"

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
        self.stack: List[Tuple[GameNode, Board, Optional[GameNode]]] = []
        self.branch_from: Optional[GameNode] = None  # set just inside "(": the next move's parent
        self.starting: List[str] = []
        self.skip = 0  # >0 while dropping the rest of a broken line: its open-paren depth + 1
        self.tags: set = set()
        self.done = False  # the result was read: only a trailing comment still belongs here

    def start(self) -> None:
        if self.board is None:
            try:
                self.board = self.game.board()
            except ValueError as exc:
                self.board = Board()
                self.game.errors.append(str(exc))
                self.skip = 1

    def fail(self, problem: str, token: str = "") -> None:
        """Stop reading this line, at ``token`` when one is to blame."""
        at = "{0}.{1} {2}".format(self.board.fullmove_number, "" if self.board.turn else "..", token)
        if self.stack:
            self.game.cut.append(at if token else problem)
        else:
            self.game.errors.append("{0} {1}".format(problem, at) if token else problem)
        self.skip = 1
        self.branch_from = None
        self.starting = []

    def finish(self) -> Game:
        if self.stack:
            self.game.errors.append("Unmatched opening parenthesis")
        return self.game

    def open(self) -> None:
        self.stack.append((self.node, self.board, self.branch_from))
        if self.node is self.game or self.branch_from is not None:
            self.fail("a line with no move before it")
            return
        self.board = self.board.before_last()
        self.branch_from = self.node.parent

    def close(self) -> None:
        if self.stack:
            self.node, self.board, self.branch_from = self.stack.pop()
            self.starting = []
        else:
            self.fail("Unmatched closing parenthesis")

    def comment(self, body: str) -> None:
        body = body.strip()
        if self.branch_from is not None:
            self.starting.append(body)
        else:
            self.node.comment = _join(self.node.comment, body)

    def annotate(self, nag: int) -> None:
        if self.node is not self.game and self.branch_from is None:
            self.node.nags.append(nag)

    def symbols(self, text: str) -> None:
        for symbol in [text] if text == "N" else _ANNOTATION.findall(text):
            self.annotate(SYMBOLS[symbol])

    def word(self, token: str) -> None:
        """A move, its number, an annotation, or something this cannot be."""
        text = _NUMBER.sub("", token.translate(_SPELLING))
        if _ANNOTATIONS.match(text):
            self.symbols(text)
            return
        if _NULL.match(text):
            self.fail("Null moves are not supported:", text)
            return
        move = _MOVE.match(text)
        if move is None:
            if not _ASIDE.match(text):
                self.fail("Unreadable move", token)
            return
        san = move.group(1)
        try:
            uci = self.board.parse_san(san if san[0] in "O0" else san.replace("-", ""))
        except ValueError as exc:
            self.fail("Ambiguous move" if str(exc).startswith("ambiguous") else "Illegal move", san)
            return
        parent = self.branch_from if self.branch_from is not None else self.node
        child = parent.add_variation(uci)
        if self.starting:
            child.starting_comment = " ".join(part for part in self.starting if part)
        self.branch_from = None
        self.starting = []
        self.board.push(uci)
        self.node = child
        self.symbols(move.group(2))


def read_games(text: str) -> Iterator[Game]:
    """Every game in ``text``, in order. ``TooLarge`` once it runs past ``MAX_MOVES``."""
    reader: Optional[_Reader] = None
    moves = 0
    for match in _TOKEN.finditer((text or "").lstrip("\ufeff")):
        kind = match.lastgroup
        if kind == "escape":
            continue
        if kind in ("value", "value2"):
            name = match.group("tag") or match.group("tag2")
            if reader is not None and (reader.board is not None or reader.done or name in reader.tags):
                yield reader.finish()
                reader = None
            if reader is None:
                reader = _Reader(Game())
            reader.tags.add(name)
            reader.game.headers[name] = re.sub(r'\\(["\\])', r'\1', match.group(kind))
            continue
        said = match.group(kind) if kind in ("comment", "line") else None
        if reader is not None and reader.done and said is None:
            yield reader.finish()
            reader = None
        if reader is None:
            reader = _Reader(Game())
        if said is not None:
            if not reader.skip:
                reader.comment(said)
            continue
        token, result = match.group(0), None
        if kind == "word":
            ending = _RESULT.match(token.translate(_SPELLING))
            if ending:
                token, result = ending.groups()
        reader.start()
        if reader.skip:
            if kind == "open":
                reader.skip += 1
            elif kind == "close":
                reader.skip -= 1
                if not reader.skip:
                    reader.close()
        elif kind == "nag":
            reader.annotate(int(match.group("nag")))
        elif kind == "open":
            reader.open()
        elif kind == "close":
            reader.close()
        elif kind == "unclosed":
            reader.game.errors.append("Unclosed comment")
            reader.skip = 1
        elif token:
            before = reader.node
            reader.word(token)
            moves += reader.node is not before
            check_size("A PGN", moves, MAX_MOVES, "moves")
        if result and not reader.stack:
            if reader.game.headers["Result"] == "*":
                reader.game.headers["Result"] = "1/2-1/2" if result == "1/2" else result
            reader.done = True
    if reader is not None:
        yield reader.finish()


def _join(existing: str, body: str) -> str:
    if not body:
        return existing
    return "{0} {1}".format(existing, body) if existing else body


def read_game(text: str) -> Optional[Game]:
    return next(read_games(text), None)


# -- writing ------------------------------------------------------------------


# PGN has no way to write "}" inside a comment: write the full-width brace.
def _comment(text: str) -> str:
    return "{ " + text.replace("}", "\uff5d").strip() + " }"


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
