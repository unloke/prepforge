from prepforge_chess.services.pgn_import import PgnImportService
from prepforge_chess.storage.database import apply_schema, connect_database
from prepforge_chess.storage.repositories.workspace import WorkspaceRepository
from prepforge_chess.storage import codec
from ids import tid


def _service() -> PgnImportService:
    connection = connect_database()
    apply_schema(connection)
    return PgnImportService(WorkspaceRepository(connection))


def test_import_service_persists_multiple_pgn_games():
    service = _service()
    pgn = """
[Event "One"]
[Site "https://lichess.org/importsvc1"]
[Date "2026.05.25"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 1-0

[Event "Two"]
[Site "https://lichess.org/importsvc2"]
[Date "2026.05.25"]
[White "Carol"]
[Black "Dan"]
[Result "0-1"]

1. d4 Nf6 2. c4 e6 0-1
"""

    result = service.import_text(pgn)

    assert result.total_games == 2
    assert result.imported_count == 2
    assert result.skipped_count == 0
    assert result.errors == []

    loaded = [service.repository.load_game(game_id) for game_id in result.imported_game_ids]
    assert [game.white for game in loaded if game is not None] == ["Alice", "Carol"]
    assert [len(game.moves) for game in loaded if game is not None] == [4, 4]


def test_import_service_skips_duplicate_lichess_games():
    service = _service()
    pgn = """
[Event "Duplicate"]
[Site "https://lichess.org/dupgame1"]
[Date "2026.05.25"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 c5 2. Nf3 d6 1-0
"""

    first = service.import_text(pgn)
    second = service.import_text(pgn)

    assert first.imported_count == 1
    assert second.imported_count == 0
    assert second.skipped_game_ids == first.imported_game_ids
    assert len(service.repository.list_games()) == 1


def test_import_service_reports_empty_pgn():
    service = _service()

    result = service.import_text("")

    assert result.total_games == 0
    assert result.imported_game_ids == []
    assert result.errors == ["No PGN games found."]


def test_import_service_skips_duplicate_content_without_lichess_id():
    service = _service()
    pgn = """
[Event "Local game"]
[White "Eve"]
[Black "Mallory"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0
"""

    first = service.import_text(pgn)
    second = service.import_text(pgn)

    assert first.imported_count == 1
    assert second.imported_count == 0
    assert second.skipped_count == 1
    assert len(service.repository.list_games()) == 1


def test_import_service_rejects_garbage_text():
    service = _service()

    result = service.import_text("this is not a pgn at all")

    assert result.imported_count == 0
    assert result.errors  # a clear error, not a silent success
    assert "valid PGN" in result.errors[0]


def test_import_service_rejects_headers_without_moves():
    service = _service()
    pgn = """
[Event "Headers only"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]
"""

    result = service.import_text(pgn)

    assert result.imported_count == 0
    assert result.errors
    assert "No moves found" in result.errors[0]


def test_import_service_imports_valid_and_flags_broken_game():
    service = _service()
    pgn = """
[Event "Good"]
[Site "https://lichess.org/goodgame1"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 1-0

[Event "Broken"]
[White "Carol"]
[Black "Dan"]
[Result "*"]
"""

    result = service.import_text(pgn)

    assert result.total_games == 2
    assert result.imported_count == 1
    assert len(result.errors) == 1
    assert "game 2" in result.errors[0]


def test_import_service_signature_dedupe_includes_initial_position():
    """Same UCI moves from a different starting position are different games.

    Regression: the move-sequence-only dedupe signature ignored ``initial_fen``,
    so a FEN-tagged game sharing its moves with a stored game was silently
    skipped as a duplicate."""
    service = _service()
    standard = """
[Event "Standard start"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 1-0
"""
    custom = """
[Event "Custom start"]
[White "Carol"]
[Black "Dan"]
[Result "1-0"]
[FEN "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w Kkq - 0 1"]
[SetUp "1"]

1. e4 e5 2. Nf3 Nc6 1-0
"""

    first = service.import_text(standard)
    second = service.import_text(custom)

    assert first.imported_count == 1
    assert second.imported_count == 1  # NOT skipped as a duplicate
    assert second.skipped_count == 0
    assert len(service.repository.list_games()) == 2

    # ...while the same game from the same custom position still dedupes.
    third = service.import_text(custom)
    assert third.imported_count == 0
    assert third.skipped_game_ids == second.imported_game_ids
    assert len(service.repository.list_games()) == 2


def test_batch_import_loads_existing_signatures_once():
    service = _service()
    calls = []
    load = service.repository.existing_move_signature_ids
    service.repository.existing_move_signature_ids = lambda owner=None, **kw: calls.append(owner) or load(owner, **kw)
    pgn = '[Event "x"]\n\n1. e4 e5 2. Nf3 *\n\n' * 20
    statuses = service.import_parsed(service.parse_text(pgn), owner_user_id=tid("batch-owner"))
    assert [s.status for s in statuses].count("imported") == 1
    assert len(statuses) == 20
    assert calls == [tid("batch-owner")]


def test_signature_read_covers_only_matching_move_sequences():
    service = _service()
    first = service.import_text('[Event "a"]\n\n1. e4 e5 *\n', owner_user_id=tid("sig-owner"))
    service.import_text('[Event "b"]\n\n1. d4 d5 *\n', owner_user_id=tid("sig-owner"))
    repo = service.repository
    e4 = codec.move_signature(None, ["e2e4", "e7e5"])
    assert repo.existing_move_signature_ids(tid("sig-owner"), [e4, codec.move_signature(None, ["c2c4"])]) == {
        e4: first.imported_game_ids[0]
    }
    assert repo.existing_move_signature_ids(tid("someone-else"), [e4]) == {}
    assert repo.existing_move_signature_ids(tid("sig-owner"), []) == {}
    # Re-pasting a stored game still resolves to the stored id.
    again = service.import_text('[Event "a"]\n\n1. e4 e5 *\n', owner_user_id=tid("sig-owner"))
    assert again.imported_count == 0 and again.skipped_count == 1
