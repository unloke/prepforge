from types import SimpleNamespace

from prepforge_chess.services.pgn_import import PgnImportService
from prepforge_chess.storage.database import apply_schema, connect_database
from prepforge_chess.storage.repositories.workspace import WorkspaceRepository
from prepforge_chess.storage import codec
from ids import tid


def _service() -> PgnImportService:
    connection = connect_database()
    apply_schema(connection)
    return PgnImportService(WorkspaceRepository(connection))


def keep_all(service, text, owner_user_id=None):
    """Store every game of ``text`` one by one, as reviews of them would."""
    kept = SimpleNamespace(total_games=0, imported_game_ids=[], skipped_game_ids=[], errors=[])
    for status in service.look_up(service.parse_text(text), owner_user_id):
        kept.total_games += 1
        if status.error:
            kept.errors.append(status.error)
            continue
        game_id = status.game_id or service.keep(status.game, owner_user_id)
        (kept.skipped_game_ids if status.game_id else kept.imported_game_ids).append(game_id)
    kept.imported_count, kept.skipped_count = len(kept.imported_game_ids), len(kept.skipped_game_ids)
    return kept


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

    result = keep_all(service, pgn)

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

    first = keep_all(service, pgn)
    second = keep_all(service, pgn)

    assert first.imported_count == 1
    assert second.imported_count == 0
    assert second.skipped_game_ids == first.imported_game_ids
    assert len(service.repository.list_games()) == 1


def test_import_service_reports_empty_pgn():
    service = _service()

    result = keep_all(service, "")

    assert result.total_games == 0
    assert result.imported_game_ids == []
    assert result.errors == []


def test_import_service_skips_duplicate_content_without_lichess_id():
    service = _service()
    pgn = """
[Event "Local game"]
[White "Eve"]
[Black "Mallory"]
[Result "1-0"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 1-0
"""

    first = keep_all(service, pgn)
    second = keep_all(service, pgn)

    assert first.imported_count == 1
    assert second.imported_count == 0
    assert second.skipped_count == 1
    assert len(service.repository.list_games()) == 1


def test_import_service_rejects_garbage_text():
    service = _service()

    result = keep_all(service, "this is not a pgn at all")

    assert result.imported_count == 0
    assert result.errors  # a clear error, not a silent success
    assert result.errors == ["Unreadable move 1. this"]


def test_import_service_rejects_headers_without_moves():
    service = _service()
    pgn = """
[Event "Headers only"]
[White "Alice"]
[Black "Bob"]
[Result "1-0"]
"""

    result = keep_all(service, pgn)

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

    result = keep_all(service, pgn)

    assert result.total_games == 2
    assert result.imported_count == 1
    assert result.errors == ["No moves found. It doesn't look like a valid PGN."]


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

    first = keep_all(service, standard)
    second = keep_all(service, custom)

    assert first.imported_count == 1
    assert second.imported_count == 1  # NOT skipped as a duplicate
    assert second.skipped_count == 0
    assert len(service.repository.list_games()) == 2

    # ...while the same game from the same custom position still dedupes.
    third = keep_all(service, custom)
    assert third.imported_count == 0
    assert third.skipped_game_ids == second.imported_game_ids
    assert len(service.repository.list_games()) == 2


def test_a_batch_reads_the_archive_once():
    service = _service()
    calls = []
    load = service.repository.existing_move_signature_ids
    service.repository.existing_move_signature_ids = lambda owner=None, **kw: calls.append(owner) or load(owner, **kw)
    pgn = '[Event "x"]\n\n1. e4 e5 2. Nf3 *\n\n' * 20
    statuses = service.look_up(service.parse_text(pgn), tid("batch-owner"))
    assert [s.status for s in statuses] == ["new"] * 20
    assert calls == [tid("batch-owner")]


def test_signature_read_covers_only_matching_move_sequences():
    service = _service()
    first = keep_all(service, '[Event "a"]\n\n1. e4 e5 *\n', owner_user_id=tid("sig-owner"))
    keep_all(service, '[Event "b"]\n\n1. d4 d5 *\n', owner_user_id=tid("sig-owner"))
    repo = service.repository
    e4 = codec.import_signature(service.chess_core.import_single_pgn('[Event "a"]\n\n1. e4 e5 *'))
    assert repo.existing_move_signature_ids(tid("sig-owner"), [e4, "unrelated"]) == {
        e4: first.imported_game_ids[0]
    }
    assert repo.existing_move_signature_ids(tid("someone-else"), [e4]) == {}
    assert repo.existing_move_signature_ids(tid("sig-owner"), []) == {}
    # Re-pasting a stored game still resolves to the stored id.
    again = keep_all(service, '[Event "a"]\n\n1. e4 e5 *\n', owner_user_id=tid("sig-owner"))
    assert again.imported_count == 0 and again.skipped_count == 1
    # The reader said which side they had: still the same game.
    turned = keep_all(service, '[Event "a"]\n[PrepForgeSide "black"]\n\n1. e4 e5 *\n', owner_user_id=tid("sig-owner"))
    assert turned.imported_count == 0 and turned.skipped_count == 1


def test_import_identity_is_provider_id_or_canonical_annotated_pgn():
    service = _service()
    games = [
        '[Site "https://lichess.org/abcde001"]\n\n1. e4 e5 *',
        '[Site "https://lichess.org/abcde002"]\n\n1. e4 e5 *',
        '[White "A"]\n[Black "B"]\n\n1. e4 e5 *',
        '[White "C"]\n[Black "B"]\n\n1. e4 e5 *',
        '[White "A"]\n[Black "B"]\n\n1. e4 {note} e5 *',
        '[White "A"]\n[Black "B"]\n\n1. e4 (1. d4) e5 *',
    ]
    first = keep_all(service, "\n\n".join(games))
    assert len(set(first.imported_game_ids)) == len(games)
    games[0] = '[Site "https://lichess.org/abcde001/black#2"]\n\n1. e4 e5 1-0'
    games[2] = '[Black "B"]\n[White "A"]\n\n1.e4   e5 *'
    assert keep_all(service, "\n\n".join(games)).skipped_game_ids == first.imported_game_ids


def test_broken_variation_isolated_and_quoted_header_round_trips():
    service = _service()
    batch = service.parse_text('[Event "Broken"]\n\n1. e4 (1. d4 *\n\n'
                               '[Event "A \\"quote\\""]\n\n1. d4 d5 *')
    assert [row.status for row in service.look_up(batch)] == ["failed", "new"]
    assert service.chess_core.import_single_pgn(batch[1].text).event == 'A "quote"'
