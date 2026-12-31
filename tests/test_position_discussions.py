import test_repertoire_access as access
from build_edit import build_edit
from test_repertoire_access import _post, _load

world = access.world


def _start(w, who="view", **fields):
    fen = next(n["fen_after"] for n in _load(w["c"]["owner"], w["rep"]).json()["nodes"] if n["id"] == w["e4"])
    return _post(w["c"][who], "/api/build/discussions", {"repertoire_id": w["rep"], "fen": fen, "body": "Why not c5?", **fields})


def _list(w, who="owner"):
    return w["c"][who].get(f'/api/build/discussions?repertoire_id={w["rep"]}')


def test_discussions_are_scoped_to_access_and_survive_deleted_nodes(world):
    w = world
    started = _start(w)
    assert started.status_code == 200, started.text
    tid = started.json()["thread_id"]
    thread = _list(w).json()["threads"][0]
    # The browser places a thread on its tree by position; the read sends no node.
    assert "node_id" not in thread
    assert thread["position_key"] == " ".join(thread["fen"].split()[:4])
    assert _list(w, "outsider").status_code == 404
    assert _start(w, "outsider").status_code == 404
    deleted = build_edit(w["c"]["edit"], "delete-nodes", {"repertoire_id": w["rep"], "node_ids": [w["e4"]]})
    assert deleted.status_code == 200
    thread = _list(w).json()["threads"][0]
    assert thread["messages"][0]["body"] == "Why not c5?"
    assert _post(w["c"]["edit"], "/api/build/discussions", {"repertoire_id": w["rep"], "thread_id": tid, "body": "We can restore this line."}).status_code == 200
    activity = w["c"]["owner"].get(f'/api/build/activity?repertoire_id={w["rep"]}').json()
    assert activity["entries"][0]["discussion_id"] == tid


def test_counters_and_irrelevant_en_passant_do_not_split_a_position(world):
    w = world
    first = _start(w).json()["thread_id"]
    fen = _list(w).json()["threads"][0]["fen"].split()
    # e3 is not capturable after 1.e4, so both FEN forms name the same position.
    fen[3], fen[4], fen[5] = "e3", "12", "8"
    same = _start(w, fen=" ".join(fen))
    assert same.status_code == 200, same.text
    assert same.json()["thread_id"] == first
    assert len(_list(w).json()["threads"]) == 1
    assert len(_list(w).json()["threads"][0]["messages"]) == 2


def test_resolve_and_reanchor_permissions(world):
    w = world
    tid = _start(w).json()["thread_id"]
    body = {"repertoire_id": w["rep"], "thread_id": tid, "resolved": True}
    assert _post(w["c"]["copy"], "/api/build/discussions/update", body).status_code == 403
    assert _post(w["c"]["view"], "/api/build/discussions/update", body).status_code == 200
    root = next(n["fen_after"] for n in _load(w["c"]["owner"], w["rep"]).json()["nodes"] if n["id"] == w["root"])
    body = {"repertoire_id": w["rep"], "thread_id": tid, "fen": root}
    assert _post(w["c"]["view"], "/api/build/discussions/update", body).status_code == 403
    assert _post(w["c"]["edit"], "/api/build/discussions/update", body).status_code == 200
    assert _list(w).json()["threads"][0]["fen"] == root
    assert _start(w, body="   ").status_code == 422
    assert _start(w, fen="invalid").status_code == 422


def test_thread_id_does_not_grant_access_to_another_repertoire(world):
    w = world
    tid = _start(w).json()["thread_id"]
    other = _post(w["c"]["owner"], "/api/repertoires/create", {"name": "Separate", "color": "black"}).json()["repertoire_id"]
    r = _post(w["c"]["owner"], "/api/build/discussions", {"repertoire_id": other, "thread_id": tid, "body": "leak?"})
    assert r.status_code == 404


def test_reading_discussions_never_loads_the_tree(world, monkeypatch):
    from prepforge_chess.storage.repositories.repertoires import RepertoireRepository
    w = world
    _start(w)
    loads = []
    real = RepertoireRepository.load_repertoire
    monkeypatch.setattr(RepertoireRepository, "load_repertoire",
                        lambda self, *a, **k: loads.append(a) or real(self, *a, **k))
    assert _list(w).status_code == 200
    assert loads == []


def test_a_busy_conversation_leaves_every_edit_restorable(world):
    w = world
    since = _load(w["c"]["owner"], w["rep"]).json()["revision"]
    deleted = build_edit(w["c"]["edit"], "delete-nodes", {"repertoire_id": w["rep"], "node_ids": [w["e4"]]}).json()
    root = next(n for n in _load(w["c"]["owner"], w["rep"]).json()["nodes"] if n["id"] == w["root"])["fen_after"]
    say = lambda **where: _post(w["c"]["view"], "/api/build/discussions", {"repertoire_id": w["rep"], "body": "Hm.", **where})  # noqa: E731
    thread = say(fen=root).json()["thread_id"]
    for _ in range(150):
        assert say(thread_id=thread).status_code == 200
    # A device behind by all of that is told to reload, not shown a feed with holes.
    changes = lambda n: w["c"]["owner"].get(f'/api/build/changes?repertoire_id={w["rep"]}&since={n}').json()  # noqa: E731
    assert changes(since)["reset"] is True
    latest = changes(0)["revision"]
    assert [op["kind"] for op in changes(latest - 2)["ops"]] == ["discussion", "discussion"]
    restored = _post(w["c"]["owner"], "/api/build/activity/revert", {"repertoire_id": w["rep"], "revision": deleted["revision"]})
    assert restored.status_code == 200, restored.text
    assert w["e4"] in [n["id"] for n in restored.json()["nodes"]]
    rows = w["c"]["owner"].get(f'/api/build/activity?repertoire_id={w["rep"]}').json()["entries"]
    assert len(rows) <= 100 + 20 + 5


def test_the_author_and_the_owner_can_delete_a_message(world):
    w = world
    thread = _start(w).json()["thread_id"]
    _start(w, "edit", thread_id=thread, body="Because of d4.")
    delete = lambda who, message: _post(w["c"][who], "/api/build/discussions/delete", {  # noqa: E731
        "repertoire_id": w["rep"], "message_id": message["id"]}).status_code
    first, second = _list(w).json()["threads"][0]["messages"]
    assert [m["can_delete"] for m in _list(w, "view").json()["threads"][0]["messages"]] == [True, False]
    assert delete("view", second) == 403
    assert delete("outsider", first) == 404
    assert delete("view", first) == 200
    assert delete("view", first) == 404
    assert [m["body"] for m in _list(w).json()["threads"][0]["messages"]] == ["Because of d4."]
    # The repertoire's owner can remove anyone's; with the last message the discussion goes.
    assert delete("owner", second) == 200
    assert _list(w).json()["threads"] == []
