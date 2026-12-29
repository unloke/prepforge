import pytest

from prepforge_chess.core import pgn as pgn_format
from prepforge_chess.core.models import Color, MoveSource
from prepforge_chess.services.opening_builder import CreateRepertoireRequest, OpeningBuilderService
from prepforge_chess.services.repertoire_export import (
    MAX_LINE_PLIES,
    PACKAGE_SCHEMA_VERSION,
    RepertoireExportService,
)
from prepforge_chess.storage.database import apply_schema, connect_database
from prepforge_chess.storage.repositories.workspace import WorkspaceRepository


def _sample_repertoire():
    connection = connect_database()
    apply_schema(connection)
    repository = WorkspaceRepository(connection)
    builder = OpeningBuilderService(repository)
    repertoire = builder.create_repertoire(
        CreateRepertoireRequest(
            name="Export Demo",
            color=Color.WHITE,
            notes="Used by export tests",
            tags=["demo"],
        )
    )

    e4 = builder.add_move(
        repertoire.id,
        repertoire.root_node.id,
        "e2e4",
        is_mainline=True,
        is_user_prepared_move=True,
        comment="Main move",
        tags=["prepared"],
    )
    e5 = builder.add_move(
        repertoire.id,
        e4.id,
        "e7e5",
        source=MoveSource.GENERATED_MAIA3,
        is_mainline=True,
    )
    builder.add_move(repertoire.id, e5.id, "g1f3", is_mainline=True)
    d4 = builder.add_move(
        repertoire.id,
        repertoire.root_node.id,
        "d2d4",
        tags=["branch"],
    )

    loaded = repository.load_repertoire(repertoire.id)
    assert loaded is not None
    return loaded, d4.id


def test_export_package_contains_repertoire_and_node_metadata():
    repertoire, _ = _sample_repertoire()
    package = RepertoireExportService().export_package(repertoire)

    assert package["schema_version"] == PACKAGE_SCHEMA_VERSION
    assert package["repertoire"]["name"] == "Export Demo"
    assert package["repertoire"]["tags"] == ["demo"]
    assert len(package["nodes"]) == 5

    e4_node = next(node for node in package["nodes"] if node["move"] and node["move"]["uci"] == "e2e4")
    assert e4_node["is_mainline"]
    assert e4_node["is_user_prepared_move"]
    assert e4_node["comment"] == "Main move"
    assert e4_node["tags"] == ["prepared"]
    assert e4_node["move"]["san"] == "e4"
    assert e4_node["move"]["fen_before"] == repertoire.root_fen


def test_export_package_json_imports_back_to_equivalent_tree():
    repertoire, _ = _sample_repertoire()
    exporter = RepertoireExportService()
    imported = exporter.import_package_json(exporter.export_package_json(repertoire))

    assert imported.id == repertoire.id
    assert imported.name == repertoire.name
    assert imported.color is Color.WHITE
    assert imported.root_node.children
    e4 = next(child for child in imported.root_node.children if child.move and child.move.uci == "e2e4")
    assert e4.is_user_prepared_move
    assert e4.comment == "Main move"
    assert e4.children[0].move is not None
    assert e4.children[0].move.uci == "e7e5"
    assert e4.children[0].source is MoveSource.GENERATED_MAIA3


def test_export_mainline_pgn_uses_prepared_mainline():
    repertoire, _ = _sample_repertoire()
    pgn = RepertoireExportService().export_mainline_pgn(repertoire)

    assert '[Event "Export Demo"]' in pgn
    assert '[White "Repertoire"]' in pgn
    assert "1. e4 e5 2. Nf3 *" in pgn


def test_export_node_path_pgn_can_export_a_single_branch_path():
    repertoire, d4_node_id = _sample_repertoire()
    pgn = RepertoireExportService().export_node_path_pgn(repertoire, d4_node_id)

    assert '[Event "Export Demo"]' in pgn
    assert "1. d4 *" in pgn


@pytest.mark.parametrize("moves", ["1. d4 *", "1. d4 d5 *"])
def test_import_tree_preserves_root_notes_and_drawings(moves):
    repertoire, _ = RepertoireExportService().import_tree_pgn(
        '{ Develop the London bishop. [%cal Gc1f4,Rd8d4,Bb1c3,Yf1b5] [%csl Yd4,Re5] } ' + moves,
        name="London",
        color=Color.WHITE,
    )

    root = repertoire.root_node
    assert root.comment == "Develop the London bishop."
    assert root.arrows == ["Gc1f4", "Rd8d4", "Bb1c3", "Yf1b5"]
    assert root.circles == ["Yd4", "Re5"]
    assert all(child.comment is None for child in root.children)


def test_export_tree_writes_root_annotations_before_moves():
    repertoire, _ = _sample_repertoire()
    root = repertoire.root_node
    root.comment = "先出象，然後控制中心。"
    root.arrows = ["Gc1f4", "Rd8d4"]
    root.circles = ["Yd4", "Be5"]

    parsed = pgn_format.read_game(RepertoireExportService().export_tree_pgn(repertoire))

    assert parsed is not None
    assert not parsed.errors
    assert root.comment in parsed.comment
    assert "[%cal Gc1f4,Rd8d4]" in parsed.comment
    assert "[%csl Yd4,Be5]" in parsed.comment
    assert parsed.variations[0].comment == "Main move [%pf-tags prepared]"


def test_variation_intro_stays_on_its_branch_and_survives_roundtrip():
    service = RepertoireExportService()
    pgn = (
        '{ Root orientation. } 1. e4 { Main plan. } e5 '
        '( { Sicilian alternative. [%cal Bc7c5] } '
        '1... c5 { Pressure on d4. [%csl Rd4] } 2. Nf3 ) *'
    )
    imported, _ = service.import_tree_pgn(pgn, name="Branches", color=Color.WHITE)

    for repertoire in [imported, service.import_tree_pgn(
        service.export_tree_pgn(imported), name="Roundtrip", color=Color.WHITE
    )[0]]:
        root = repertoire.root_node
        e4 = root.children[0]
        e5, c5 = e4.children
        assert root.comment == "Root orientation."
        assert e4.comment == "Main plan."
        assert e5.comment is None
        assert c5.comment == "Sicilian alternative.\n\nPressure on d4."
        assert c5.arrows == ["Bc7c5"]
        assert c5.circles == ["Rd4"]
        assert c5.children[0].comment is None


def test_custom_fen_root_annotation_roundtrip():
    service = RepertoireExportService()
    fen = "8/8/8/8/8/8/4K3/7k b - - 0 12"
    pgn = (
        f'[SetUp "1"]\n[FEN "{fen}"]\n\n'
        '{ Opposition. [%cal Gh1g1] [%csl Ye2] } 12... Kg1 *'
    )
    imported, _ = service.import_tree_pgn(pgn, name="Ending", color=Color.BLACK)
    restored, _ = service.import_tree_pgn(
        service.export_tree_pgn(imported), name="Restored", color=Color.BLACK
    )

    assert restored.root_fen == fen
    assert restored.root_node.comment == "Opposition."
    assert restored.root_node.arrows == ["Gh1g1"]
    assert restored.root_node.circles == ["Ye2"]
    assert restored.root_node.children[0].comment is None


def _moves(node):
    return {child.move.san: _moves(child) for child in node.children}


def test_every_study_chapter_joins_one_tree():
    pgn = """[Event "Study: Intro"]

{ What this study covers. } *

[Event "Study: Main line"]

1. e4 { King's pawn. } c5 2. Nf3 d6 *

[Event "Study: Najdorf"]
[SetUp "1"]
[FEN "rnbqkbnr/pp2pppp/3p4/2p5/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 0 1"]

{ The tabiya. } 1. d4 cxd4 *

[Event "Study: Sidelines"]

1. e4 { King's pawn. } c5 2. c3 *
"""
    repertoire, left_out = RepertoireExportService().import_tree_pgn(pgn, name="Study", color=Color.WHITE)

    assert left_out == ["Study: Intro"]  # its text has no move to hang from
    assert _moves(repertoire.root_node) == {
        "e4": {"c5": {"Nf3": {"d6": {"d4": {"cxd4": {}}}}, "c3": {}}},
    }
    nodes = {node.move.san: node for node in repertoire.root_node.walk() if node.move}
    assert nodes["e4"].comment == "King's pawn."  # a comment both chapters carry is kept once
    assert nodes["d6"].comment == "The tabiya."
    # The chapter's own numbering starts at 1; the tree's goes on.
    assert (nodes["d4"].move.move_number, nodes["d4"].move.ply) == (3, 5)
    assert nodes["Nf3"].is_mainline and not nodes["c3"].is_mainline


def test_a_package_reads_back_the_long_note_a_study_brought():
    note = "Plan. " * 1000
    exporter = RepertoireExportService()
    repertoire, _ = exporter.import_tree_pgn("1. e4 { " + note + "} *", name="Study", color=Color.WHITE)
    back = exporter.import_package_json(exporter.export_package_json(repertoire))
    assert back.root_node.children[0].comment == note.strip()


def test_clock_and_eval_data_is_not_a_note():
    pgn = "1. e4 { [%clk 0:03:02] } c5 { [%eval 0.3] Sharp. [%clk 0:02:59] [%csl Gd4] } *"
    repertoire, _ = RepertoireExportService().import_tree_pgn(pgn, name="Study", color=Color.WHITE)
    e4 = repertoire.root_node.children[0]
    assert e4.comment is None
    assert (e4.children[0].comment, e4.children[0].circles) == ("Sharp.", ["Gd4"])


def test_a_chapter_waits_for_the_one_that_reaches_its_position():
    pgn = """[Event "Later"]
[FEN "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1"]

1... c5 *

[Event "First"]

1. e4 *
"""
    repertoire, left_out = RepertoireExportService().import_tree_pgn(pgn, name="Study", color=Color.BLACK)
    assert left_out == []
    assert _moves(repertoire.root_node) == {"e4": {"c5": {}}}
    assert repertoire.root_node.children[0].children[0].is_user_prepared_move


def test_chapters_that_cannot_join_are_named():
    pgn = """[Event "Main"]

1. e4 e5 *

[Event "Endgame"]
[FEN "8/8/8/8/8/8/4K3/7k w - - 0 1"]

1. Kf2 *

[Event "Typo"]

1. e4 e4 *
"""
    repertoire, left_out = RepertoireExportService().import_tree_pgn(pgn, name="Study", color=Color.WHITE)
    assert left_out == ["Endgame", "Typo"]
    assert _moves(repertoire.root_node) == {"e4": {"e5": {}}}


@pytest.mark.parametrize("pgn, message", [
    ("1. e4 e4 *", "Illegal move 1... e4"),
    ('[Event "a"]\n\n{ Text only. } *\n\n[Event "b"]\n\n*', "at least one legal move"),
])
def test_a_pgn_with_nothing_to_import_is_refused(pgn, message):
    with pytest.raises(ValueError, match=message):
        RepertoireExportService().import_tree_pgn(pgn, name="None", color=Color.WHITE)


def test_annotation_marks_open_the_note_and_survive_an_export():
    pgn = "1. e4! e5 $14 2. Nf3 f6?? { The trap. } 3. Nxe5!! $220 (3. Bc4 { Slow. [%csl Gf7] } $6) 3... fxe5 N *"
    exporter = RepertoireExportService()
    first, left_out = exporter.import_tree_pgn(pgn, name="Traps", color=Color.WHITE)
    exported = exporter.export_tree_pgn(first)
    assert left_out == []
    assert "1. e4 $1 e5 $14 2. Nf3 f6 $4 { The trap. } 3. Nxe5 $3 ( 3. Bc4 $6 { Slow." in exported
    for repertoire in (first, exporter.import_tree_pgn(exported, name="Back", color=Color.WHITE)[0]):
        notes = {node.move.san: node.comment for node in repertoire.root_node.walk() if node.move}
        assert notes == {"e4": "!", "e5": "\u2a72", "Nf3": None, "f6": "?? The trap.", "Nxe5": "!!",
                         "Bc4": "?! Slow.", "fxe5": "N"}


def test_chapters_that_mark_the_same_move_keep_one_set_of_marks():
    pgn = '[Event "a"]\n\n1. e4! { Best by test. } *\n\n[Event "b"]\n\n1. e4! $13 { So said Fischer. } *'
    repertoire, _ = RepertoireExportService().import_tree_pgn(pgn, name="Study", color=Color.WHITE)
    assert repertoire.root_node.children[0].comment == "! \u221e Best by test.\n\nSo said Fischer."


def test_a_brace_in_a_note_survives_an_export():
    exporter = RepertoireExportService()
    repertoire, _ = exporter.import_tree_pgn("1. e4 e5 *", name="Braces", color=Color.WHITE)
    repertoire.root_node.children[0].comment = "Plans {a} and {b}"
    back, _ = exporter.import_tree_pgn(exporter.export_tree_pgn(repertoire), name="Back", color=Color.WHITE)
    assert _moves(back.root_node) == {"e4": {"e5": {}}}
    assert back.root_node.children[0].comment == "Plans {a} and {b}"


def test_a_line_that_breaks_off_keeps_the_rest_and_is_named():
    exporter = RepertoireExportService()
    repertoire, left_out = exporter.import_tree_pgn(
        "1. e4 e5 (1... c5 2. Nf3 d6 3. --) 2. Nf3 (2. Sc3 Sf6) 2... Nc6 *", name="Study", color=Color.WHITE)
    assert _moves(repertoire.root_node) == {
        "e4": {"e5": {"Nf3": {"Nc6": {}}}, "c5": {"Nf3": {"d6": {}}}},
    }
    assert left_out == ["3. --", "2. Sc3"]
    _, named = exporter.import_tree_pgn(
        '[Event "Main"]\n\n1. e4 *\n\n[Event "Side"]\n\n1. d4 d5 (1... --) *', name="Study", color=Color.WHITE)
    assert named == ["Side 1... --"]


def test_an_endless_line_is_cut_where_the_tree_can_still_be_read():
    shuffle = " ".join(["Nf3 Nf6 Ng1 Ng8"] * 400)
    exporter = RepertoireExportService()
    repertoire, left_out = exporter.import_tree_pgn(shuffle, name="Long", color=Color.WHITE)
    assert sum(1 for _ in repertoire.root_node.walk()) == MAX_LINE_PLIES + 1
    assert left_out == ["301. Nf3"]
