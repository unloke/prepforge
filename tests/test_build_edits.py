"""Build's edit queue: edits land in the order they were made, each answered by its id."""
import uuid

import pytest

import test_repertoire_access as access
from test_build_route_sql import _measured, _seed_tree
from test_repertoire_access import _load, _post

from prepforge_chess.api import db
from prepforge_chess.core.limits import MAX_BUILD_EDITS, MAX_LINE_PLIES
from prepforge_chess.storage.repositories.workspace import WorkspaceRepository

world = access.world


def send(w, *ops, who="owner", since=0, status=200):
    """Send ``ops``; one without an id gets one."""
    ops = [{"id": f"op-{uuid.uuid4()}", **op} for op in ops]
    reply = _post(w["c"][who], "/api/build/edits", {"repertoire_id": w["rep"], "since": since, "ops": ops})
    assert reply.status_code == status, reply.text
    return reply.json()


def add(name, parent, uci):
    return {"id": name, "do": "add", "parent": parent, "uci": uci}


def tree(w):
    return {node["id"]: node for node in _load(w["c"]["owner"], w["rep"]).json()["nodes"]}


def moves(w, parent):
    return [node["uci"] for node in tree(w).values() if node["parent_id"] == parent]


def test_a_move_deleted_and_played_again_is_there_with_its_new_line(world):
    w = world
    old = send(w, add("tmp-1", w["e4"], "e7e5"), add("tmp-2", "tmp-1", "g1f3"))["id_map"]
    seen = _load(w["c"]["owner"], w["rep"]).json()["revision"]
    reply = send(w, {"do": "delete", "node": old["tmp-1"]}, add("tmp-3", w["e4"], "e7e5"),
                 add("tmp-4", "tmp-3", "f1c4"), {"do": "note", "node": "tmp-4", "value": "Italian", "was": ""}, since=seen)
    new = reply["id_map"]
    assert new["tmp-3"] != old["tmp-1"]
    nodes = tree(w)
    assert [n["id"] for n in nodes.values() if n["parent_id"] == w["e4"]] == [new["tmp-3"]]
    assert moves(w, new["tmp-3"]) == ["f1c4"]
    assert nodes[new["tmp-4"]]["comment"] == "Italian"
    # The answer is what changed after ``since``: one request brings the tab up to date.
    assert {n["id"] for n in reply["nodes"]} == {new["tmp-3"], new["tmp-4"]}
    assert set(reply["removed"]) == set(old.values()) and reply["nodes_total"] == len(nodes)


def test_a_repeated_request_changes_nothing_and_answers_the_same(world):
    w = world
    ops = [add("tmp-1", w["e4"], "e7e5"), {"id": "op-n", "do": "note", "node": "tmp-1", "value": "Mine", "was": ""},
           {"id": "op-d", "do": "delete", "node": w["e4"]}, add("tmp-2", w["root"], "d2d4")]
    first = send(w, *ops)
    again = send(w, *ops)
    assert (again["id_map"], again["revisions"], again["revision"]) == (
        first["id_map"], first["revisions"], first["revision"])
    assert moves(w, w["root"]) == ["d2d4"]
    # A later request knows the names an earlier one gave, also without its answer.
    more = send(w, add("tmp-3", "tmp-2", "d7d5"))
    assert moves(w, first["id_map"]["tmp-2"]) == ["d7d5"] and more["dropped"] == []


def test_an_edit_id_only_runs_once_even_in_one_request(world):
    w = world
    note = {"id": "op-n", "do": "note", "node": w["e4"], "value": "First", "was": ""}
    later = {**note, "id": "op-later", "value": "Second", "was": "First"}
    send(w, note, later, note)
    assert tree(w)[w["e4"]]["comment"] == "Second"


def test_a_repeat_does_not_act_on_what_somebody_did_in_between(world):
    w = world
    move = send(w, add("tmp-1", w["e4"], "e7e5"))["id_map"]["tmp-1"]
    ops = [{"id": "op-on", "do": "enable", "node": move, "on": True},
           {"id": "op-lost", "do": "note", "node": str(uuid.uuid4()), "value": "x", "was": ""}]
    first = send(w, *ops)
    assert first["dropped"] == ["op-lost"] and not first["revisions"]  # it was on already
    send(w, {"do": "enable", "node": move, "on": False}, who="edit")
    again = send(w, *ops)
    assert again["dropped"] == ["op-lost"] and not again["revisions"]
    assert not tree(w)[move]["is_enabled"]


def test_an_edit_sent_again_after_a_long_evening_elsewhere_is_still_known(world):
    w = world
    phone = {"id": "op-phone", "do": "note", "node": w["e4"], "value": "First", "was": ""}
    send(w, phone)
    for number in range(40):
        send(w, {"do": "note", "node": w["e4"], "value": f"Note {number}", "was": tree(w)[w["e4"]]["comment"]})
    send(w, phone)
    assert tree(w)[w["e4"]]["comment"] == "Note 39"


def test_a_refused_edit_names_itself_and_holds_nothing_else_back(world):
    w = world
    reply = send(w, add("tmp-bad", w["e4"], "e2e5"), add("tmp-under", "tmp-bad", "g1f3"), add("tmp-1", w["e4"], "e7e5"),
                 {"id": "op-root", "do": "delete", "node": w["root"]}, {"id": "op-odd", "do": "paint", "node": w["e4"]},
                 {"id": "op-gone", "do": "note", "node": str(uuid.uuid4()), "value": "x"},
                 {"do": "delete", "node": "tmp-never-saved"})
    assert [entry["op"] for entry in reply["rejected"]] == ["op-odd", "tmp-bad", "tmp-under", "op-root"]
    assert reply["dropped"] == ["op-gone"]
    assert moves(w, w["e4"]) == ["e7e5"]


def test_a_move_already_there_is_joined_with_its_whole_line(world):
    w = world
    first = send(w, add("a1", w["e4"], "e7e5"), add("a2", "a1", "g1f3"), add("a3", "a2", "b8c6"))["id_map"]
    second = send(w, add("b1", w["e4"], "e7e5"), add("b2", "b1", "g1f3"), add("b3", "b2", "b8c6"),
                  add("b4", "b3", "f1b5"))["id_map"]
    assert [second[k] for k in ("b1", "b2", "b3")] == [first[k] for k in ("a1", "a2", "a3")]
    assert moves(w, first["a3"]) == ["f1b5"]
    assert send(w, add("c1", w["e4"], "e7e5"), {"do": "delete", "node": "c1"})["rejected"] == []
    assert moves(w, w["e4"]) == []


def test_each_delete_can_be_restored_by_itself(world):
    w = world
    ids = send(w, add("t1", w["e4"], "e7e5"), add("t2", w["e4"], "c7c5"), add("t3", w["e4"], "e7e6"))["id_map"]
    reply = send(w, {"id": "d1", "do": "delete", "node": ids["t1"]}, {"id": "d2", "do": "delete", "node": ids["t2"]})
    assert _post(w["c"]["owner"], "/api/build/activity/revert",
                 {"repertoire_id": w["rep"], "revision": reply["revisions"]["d1"]}).status_code == 200
    assert moves(w, w["e4"]) == ["e7e5", "e7e6"]


def test_two_people_writing_one_note_keep_both_texts(world):
    w = world
    send(w, {"do": "note", "node": w["e4"], "value": "Start", "was": ""})
    send(w, {"do": "note", "node": w["e4"], "value": "Start, then c3", "was": "Start"}, who="edit")
    send(w, {"do": "note", "node": w["e4"], "value": "Start, then Nf3", "was": "Start"})
    assert tree(w)[w["e4"]]["comment"] == "Start, then c3\n\nStart, then Nf3"
    # Having read the other's text, a rewrite replaces it as always.
    send(w, {"do": "note", "node": w["e4"], "value": "Done", "was": "Start, then c3\n\nStart, then Nf3"})
    assert tree(w)[w["e4"]]["comment"] == "Done"
    # Clearing an outdated text does not clear what someone wrote since.
    send(w, {"do": "note", "node": w["e4"], "value": "", "was": "Start"})
    assert tree(w)[w["e4"]]["comment"] == "Done"


def test_switching_a_line_on_leaves_off_what_was_off_by_itself(world):
    w = world
    ids = send(w, add("c5", w["e4"], "c7c5"), add("nf3", "c5", "g1f3"), add("e6", "nf3", "e7e6"),
               add("d6", "nf3", "d7d6"), add("d4", "e6", "d2d4"))["id_map"]
    off = [k for k in ids]

    def switched_off():
        nodes = tree(w)
        return [k for k in off if not nodes[ids[k]]["is_enabled"]]

    before = WorkspaceRepository(db.get_engine()).repertoire_revision(w["rep"])
    send(w, {"do": "enable", "node": ids["e6"], "on": False}, {"do": "enable", "node": ids["c5"], "on": False})
    assert switched_off() == ["c5", "e6"]  # what is under them follows without being written
    send(w, {"do": "enable", "node": ids["c5"]})
    assert switched_off() == ["e6"]
    assert len(repr(WorkspaceRepository(db.get_engine()).repertoire_ops_since(w["rep"], before))) < 2500

    # A move written into a line that is off brings back the way to it and nothing beside it.
    send(w, {"do": "enable", "node": ids["c5"], "on": False}, {"do": "enable", "node": ids["nf3"], "on": False})
    send(w, {"do": "enable", "node": ids["nf3"]})
    assert switched_off() == ["e6"]

    # Even if every child was individually disabled, enabling its parent leaves it off.
    send(w, *({"do": "enable", "node": ids[k], "on": False} for k in reversed(off)))
    send(w, {"do": "enable", "node": ids["c5"]})
    assert switched_off() == off[1:]


def test_one_main_move_through_switching_off_and_on(world):
    w = world
    ids = send(w, add("t1", w["e4"], "e7e5"), {"do": "enable", "node": "t1", "on": False},
               add("t2", w["e4"], "c7c5"), {"do": "enable", "node": "t1"})["id_map"]
    assert [tree(w)[ids[k]]["is_mainline"] for k in ("t1", "t2")] == [False, True]
    send(w, {"do": "mainline", "node": ids["t1"]})
    assert [tree(w)[ids[k]]["is_mainline"] for k in ("t1", "t2")] == [True, False]


def test_the_queue_needs_edit_rights_and_a_size(world):
    w = world
    note = {"do": "note", "node": w["e4"], "value": "x"}
    send(w, note, who="view", status=403)
    send(w, note, who="outsider", status=404)
    send(w, *[note] * (MAX_BUILD_EDITS + 1), status=422)


def test_a_full_batch_and_a_long_line_land_and_a_longer_one_is_refused(world):
    w = world
    there_and_back = ["g8f6", "g1f3", "f6g8", "f3g1"]
    line = [add(f"tmp-{i}", f"tmp-{i - 1}" if i else w["e4"], there_and_back[i % 4]) for i in range(MAX_LINE_PLIES)]
    first = send(w, *line[:MAX_BUILD_EDITS])
    assert len(first["id_map"]) == MAX_BUILD_EDITS and not first["rejected"]
    rest = send(w, *line[MAX_BUILD_EDITS:])
    assert [entry["op"] for entry in rest["rejected"]] == [f"tmp-{MAX_LINE_PLIES - 1}"]
    assert len(tree(w)) == MAX_LINE_PLIES + 1


@pytest.mark.parametrize("op", ["add", "note", "enable", "delete"])
def test_an_edit_reads_only_its_own_line(client, op):
    from test_api_build_actions import _create_with_move, _register
    from api_helpers import csrf_headers

    _register(client, f"{op}@example.com")
    rep, _root, node = _create_with_move(client)
    engine = db.get_engine()

    def cost(what):
        rows = []
        read = WorkspaceRepository._repertoire_from_rows

        def counting(self, rep_row, node_rows, *args, **kwargs):
            rows.append(len(node_rows))
            return read(self, rep_row, node_rows, *args, **kwargs)

        WorkspaceRepository._repertoire_from_rows = counting
        try:
            statements, _, _ = _measured(engine, lambda: client.post("/api/build/edits", headers=csrf_headers(client), json={
                "repertoire_id": rep, "since": 10**6, "ops": [{"id": f"op-{uuid.uuid4()}", **what}]}))
        finally:
            WorkspaceRepository._repertoire_from_rows = read
        return statements, sum(rows)

    # A leaf far from the others: the same edit before and after the tree grows.
    leaf = client.post("/api/build/edits", headers=csrf_headers(client), json={"repertoire_id": rep, "since": 0, "ops": [
        add("a", node, "a7a6"), add("b", "a", "a2a3")]}).json()["id_map"]["b"]
    what = {"add": {"do": "add", "parent": leaf, "uci": "h7h6"}, "note": {"do": "note", "node": leaf, "value": "n"},
            "enable": {"do": "enable", "node": leaf, "on": False}, "delete": {"do": "delete", "node": leaf}}[op]
    _seed_tree(engine, rep, size=400)
    statements, rows = cost(what)
    assert rows < 30, rows
    assert statements <= 24, statements
