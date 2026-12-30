"""The moves of one position: one of each, in the order they were added, one of them main."""
from sqlalchemy import delete, insert, select

import test_repertoire_access as access
from build_edit import build_edit
from test_repertoire_access import _load, _post

from prepforge_chess.api import db
from prepforge_chess.storage import sa_tables as t

world = access.world


def _play(w, parent, uci):
    reply = build_edit(w["c"]["owner"], "add-move",
                  {"repertoire_id": w["rep"], "parent_node_id": parent, "move_uci": uci})
    assert reply.status_code == 200, reply.text
    return reply.json()["selected_node_id"]


def _delete(w, *ids):
    reply = build_edit(w["c"]["owner"], "delete-nodes", {"repertoire_id": w["rep"], "node_ids": list(ids)})
    assert reply.status_code == 200, reply.text
    return reply.json()["revision"]


def _note(w, node, value):
    reply = build_edit(w["c"]["owner"], "action",
                  {"repertoire_id": w["rep"], "node_id": node, "action": "add_comment", "value": value})
    assert reply.status_code == 200, reply.text


def _undo(w, revision):
    return _post(w["c"]["owner"], "/api/build/activity/revert", {"repertoire_id": w["rep"], "revision": revision})


def _under(w, parent):
    return [node for node in _load(w["c"]["owner"], w["rep"]).json()["nodes"] if node["parent_id"] == parent]


def test_a_restored_line_joins_the_move_played_again_since(world):
    w = world
    _note(w, w["e4"], "Old note")
    e5 = _play(w, w["e4"], "e7e5")
    _play(w, e5, "g1f3")
    _play(w, _play(w, e5, "f1c4"), "g8f6")
    cut = _delete(w, w["e4"])
    again = _play(w, w["root"], "e2e4")
    _note(w, again, "New note")
    e5_again = _play(w, again, "e7e5")
    c5 = _play(w, again, "c7c5")
    d4 = _play(w, e5_again, "d2d4")

    undone = _undo(w, cut)
    assert undone.status_code == 200, undone.text
    [e4] = _under(w, w["root"])
    assert (e4["id"], e4["comment"]) == (again, "New note\n\nOld note")
    assert [(n["id"], n["is_mainline"]) for n in _under(w, again)] == [(e5_again, True), (c5, False)]
    assert [n["is_mainline"] for n in _under(w, e5_again) if n["id"] == d4] == [True]
    with db.make_engine().connect() as conn:
        assert conn.scalars(select(t.opening_nodes.c.uci).where(
            t.opening_nodes.c.parent_id == e5_again, t.opening_nodes.c.is_mainline == 1)).all() == ["d2d4"]
    assert sorted(n["uci"] for n in _under(w, e5_again)) == ["d2d4", "f1c4", "g1f3"]
    # That joining is an edit like any other: it can be taken back in turn.
    assert _undo(w, undone.json()["revision"]).status_code == 200
    assert [n["uci"] for n in _under(w, e5_again)] == ["d2d4"]
    assert _under(w, w["root"])[0]["comment"] == "New note"


def test_the_next_move_takes_over_when_the_main_one_goes(world):
    w = world
    e5, c5, e6 = (_play(w, w["e4"], uci) for uci in ("e7e5", "c7c5", "e7e6"))
    cut = _delete(w, e5)
    assert [(n["id"], n["is_mainline"]) for n in _under(w, w["e4"])] == [(c5, True), (e6, False)]
    assert _undo(w, cut).status_code == 200
    assert [(n["id"], n["is_mainline"]) for n in _under(w, w["e4"])] == [(e5, True), (c5, False), (e6, False)]


def test_an_updated_row_keeps_its_place(world):
    """PostgreSQL moves an updated row to the end of the table; written again here."""
    w = world
    moves = [_play(w, w["e4"], uci) for uci in ("e7e5", "c7c5", "e7e6")]
    nodes = t.opening_nodes
    with db.make_engine().begin() as conn:
        for moved in moves[:2]:
            row = dict(conn.execute(select(nodes).where(nodes.c.id == moved)).mappings().one())
            conn.execute(delete(nodes).where(nodes.c.id == moved))
            conn.execute(insert(nodes).values(**row))
    assert [n["id"] for n in _under(w, w["e4"])] == moves


def test_only_one_main_move_is_shown_where_older_edits_left_two(world):
    w = world
    e5, c5 = (_play(w, w["e4"], uci) for uci in ("e7e5", "c7c5"))
    with db.make_engine().begin() as conn:
        conn.execute(t.opening_nodes.update().where(t.opening_nodes.c.id == c5).values(is_mainline=1))
    assert [(n["id"], n["is_mainline"]) for n in _under(w, w["e4"])] == [(e5, True), (c5, False)]
