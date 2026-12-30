"""Repertoire access roles: who may read, copy and edit someone else's repertoire.

The matrix under test: owner > edit > copy > view > nobody. Reads need any role,
copies (fork / export) need copy, tree writes need edit and are rebased like the
owner's, and sharing / rename / delete / enable stay owner-only (Train on a
shared repertoire: test_shared_training.py). A user's role is the highest of their own grant and their teams'.
The public link grants view or copy, never edit.
"""
from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from api_helpers import csrf_headers
from test_api_teams import _add_member, _create_team, _link_lichess


def _client() -> TestClient:
    from prepforge_chess.api import main

    return TestClient(main.app)


def _register(client: TestClient, email: str, name: str | None = None) -> str:
    r = client.post(
        "/api/auth/register",
        json={"email": email, "password": "longpassword1", "display_name": name},
        headers=csrf_headers(client),
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _post(client: TestClient, path: str, body: dict):
    return client.post(path, json=body, headers=csrf_headers(client))


def _grant(owner: TestClient, rep: str, role: str, **target):
    r = _post(owner, "/api/repertoires/access", {"repertoire_id": rep, "role": role, **target})
    assert r.status_code == 200, r.text
    return r.json()


@pytest.fixture()
def world(client):
    """Owner with a 1.e4 repertoire, shared with an editor (by email), a copier
    (by Lichess username) and a viewer; plus an outsider with no access."""
    owner = client
    _register(owner, "owner@example.com", "Coach")
    create = _post(owner, "/api/repertoires/create", {"name": "KP", "color": "white"}).json()
    rep, root = create["repertoire_id"], create["selected_node_id"]
    moved = _post(owner, "/api/build/add-move", {"repertoire_id": rep, "parent_node_id": root, "move_uci": "e2e4"})
    assert moved.status_code == 200, moved.text
    users = {}
    for role in ("edit", "copy", "view", "outsider"):
        c = _client()
        users[role] = (c, _register(c, f"{role}@example.com", role.title()))
    _link_lichess(users["copy"][1], "CopierHandle")
    _grant(owner, rep, "edit", person="EDIT@example.com")
    _grant(owner, rep, "copy", person="copierhandle")
    _grant(owner, rep, "view", person="view@example.com")
    clients = {"owner": owner, **{k: v[0] for k, v in users.items()}}
    ids = {k: v[1] for k, v in users.items()}
    e4 = next(n["id"] for n in moved.json()["nodes"] if n.get("san") == "e4")
    return {"rep": rep, "root": root, "e4": e4, "c": clients, "ids": ids}


def _load(client: TestClient, rep: str):
    return client.get(f"/api/build/load?repertoire_id={rep}")


def test_read_role_and_writable_per_role(world):
    rep, c = world["rep"], world["c"]
    expected = {"owner": True, "edit": True, "copy": False, "view": False}
    for who, writable in expected.items():
        body = _load(c[who], rep).json()
        assert body["role"] == who, who
        assert body["writable"] is writable, who
        # The tree payload carries nobody's training state; only the owner
        # may read the owner's mastery.
        assert "health" not in body and all("mastery" not in n for n in body["nodes"]), who
        mastery = c[who].get(f"/api/train/mastery?repertoire_id={rep}").status_code
        assert mastery == (200 if who == "owner" else 403), who
    assert _load(c["outsider"], rep).status_code == 404


def test_copy_needs_copy_role(world):
    rep, c = world["rep"], world["c"]
    fork = lambda who: _post(c[who], "/api/repertoires/fork", {"repertoire_id": rep})  # noqa: E731
    assert fork("owner").status_code == 400
    assert fork("edit").status_code == 200
    assert fork("copy").status_code == 200
    assert fork("view").status_code == 403
    assert fork("outsider").status_code == 404
    export = lambda who: c[who].get(f"/api/repertoires/export-pgn?repertoire_id={rep}")  # noqa: E731
    assert export("copy").status_code == 200
    assert export("view").status_code == 403
    assert _post(c["view"], "/api/build/export", {"repertoire_id": rep, "format": "pgn"}).status_code == 403


def _writes(world):
    rep, root, e4 = world["rep"], world["root"], world["e4"]
    return {
        "add-move": ("/api/build/add-move", {"repertoire_id": rep, "parent_node_id": root, "move_uci": "d2d4"}),
        "add-moves": ("/api/build/add-moves", {"repertoire_id": rep, "moves": [
            {"tempId": "tmp-1", "parentRef": root, "uci": "c2c4"}]}),
        "delete-nodes": ("/api/build/delete-nodes", {"repertoire_id": rep, "node_ids": [e4]}),
        "action": ("/api/build/action", {"repertoire_id": rep, "node_id": e4, "action": "add_comment", "value": "x"}),
        "annotations": ("/api/build/annotations", {"repertoire_id": rep, "node_id": e4, "arrows": ["e2e4"]}),
        "apply-plan": ("/api/build/generate/apply-plan", {"repertoire_id": rep, "root_node_id": root, "plan": {"changes": []}}),
    }


@pytest.mark.parametrize("who,status", [("view", 403), ("copy", 403), ("outsider", 404)])
def test_tree_writes_need_edit(world, who, status):
    for name, (path, body) in _writes(world).items():
        assert _post(world["c"][who], path, body).status_code == status, name


def test_editor_writes_through_the_owner_rebase_path(world):
    rep, root, c = world["rep"], world["root"], world["c"]
    rev = _load(c["owner"], rep).json()["revision"]
    added = _post(c["edit"], "/api/build/add-moves", {
        "repertoire_id": rep,
        "moves": [{"tempId": "tmp-1", "parentRef": root, "uci": "d2d4"}],
    })
    assert added.status_code == 200, added.text
    body = added.json()
    assert body["role"] == "edit" and body["writable"] is True
    assert "health" not in body and body["id_map"]["tmp-1"]
    assert body["revision"] == rev + 1
    owner_view = _load(c["owner"], rep).json()
    assert "d4" in [n.get("san") for n in owner_view["nodes"]]
    # The owner's next edit, made without seeing the editor's, is rebased onto it.
    later = _post(c["owner"], "/api/build/action", {
        "repertoire_id": rep, "node_id": world["e4"], "action": "add_comment", "value": "main",
    })
    assert later.status_code == 200, later.text
    assert later.json()["revision"] == rev + 2
    for name, (path, req) in _writes(world).items():
        if name in ("add-moves", "delete-nodes"):
            continue
        r = _post(c["edit"], path, req)
        assert r.status_code == 200, (name, r.text)
    # The editor's writes kept the owner's Library badge, counted on the owner's tree.
    badge = next(r for r in c["owner"].get("/api/repertoires").json()["repertoires"] if r["id"] == rep)["health"]
    assert badge["trainable"] == 2


def test_owner_only_actions(world):
    rep, c = world["rep"], world["c"]
    ids = world["ids"]
    owner_only = [
        ("/api/build/rename", {"repertoire_id": rep, "name": "Mine now"}),
        ("/api/repertoires/delete", {"repertoire_id": rep}),
        ("/api/repertoires/share-link", {"repertoire_id": rep}),
        ("/api/repertoires/share-link/revoke", {"repertoire_id": rep}),
        ("/api/repertoires/access", {"repertoire_id": rep, "role": "edit", "user_id": ids["view"]}),
        ("/api/repertoires/access/revoke", {"repertoire_id": rep, "user_id": ids["copy"]}),
    ]
    for path, body in owner_only:
        assert _post(c["edit"], path, body).status_code == 403, path
        assert _post(c["outsider"], path, body).status_code == 404, path
    assert c["edit"].get(f"/api/repertoires/access?repertoire_id={rep}").status_code == 403


def test_access_state_lists_grants_and_changes_roles(world):
    rep, c, ids = world["rep"], world["c"], world["ids"]
    state = c["owner"].get(f"/api/repertoires/access?repertoire_id={rep}").json()
    assert state["link"]["share_enabled"] is False
    assert {(g["name"], g["role"]) for g in state["grants"]} == {("Edit", "edit"), ("Copy", "copy"), ("View", "view")}
    copier = next(g for g in state["grants"] if g["role"] == "copy")
    assert copier["lichess_username"] == "CopierHandle"
    # Promote the viewer; their next load is editable.
    _grant(c["owner"], rep, "edit", user_id=ids["view"])
    assert _load(c["view"], rep).json()["writable"] is True
    # Unknown people, yourself, and role changes for someone not on the list.
    assert _post(c["owner"], "/api/repertoires/access", {"repertoire_id": rep, "person": "nobody@x.test"}).status_code == 404
    assert _post(c["owner"], "/api/repertoires/access", {"repertoire_id": rep, "person": "owner@example.com"}).status_code == 400
    assert _post(c["owner"], "/api/repertoires/access", {"repertoire_id": rep, "user_id": ids["outsider"]}).status_code == 404
    assert _post(c["owner"], "/api/repertoires/access", {"repertoire_id": rep}).status_code == 400


def test_revoke_ends_access_on_the_next_request(world):
    rep, root, c, ids = world["rep"], world["root"], world["c"], world["ids"]
    assert _load(c["edit"], rep).status_code == 200
    r = _post(c["owner"], "/api/repertoires/access/revoke", {"repertoire_id": rep, "user_id": ids["edit"]})
    assert r.status_code == 200
    assert all(g.get("user_id") != ids["edit"] for g in r.json()["grants"])
    assert _load(c["edit"], rep).status_code == 404
    write = _post(c["edit"], "/api/build/add-move", {"repertoire_id": rep, "parent_node_id": root, "move_uci": "d2d4"})
    assert write.status_code == 404
    assert c["edit"].get("/api/repertoires").json()["shared"] == []


def test_shared_with_me_listing(world):
    rep, c = world["rep"], world["c"]
    shared = c["edit"].get("/api/repertoires").json()["shared"]
    assert shared == [{
        "id": rep, "name": "KP", "color": "white", "role": "edit",
        "team_id": None, "is_active": False, "removable": True, "owner_display_name": "Coach", "unread": True,
    }]
    assert c["outsider"].get("/api/repertoires").json()["shared"] == []
    assert c["owner"].get("/api/repertoires").json()["repertoires"][0]["shared"] is True


def _shared(client):
    return client.get("/api/repertoires").json()["shared"]


def test_a_share_is_trained_and_kept_only_as_its_receiver_likes(world):
    rep, c = world["rep"], world["c"]
    new_moves = lambda: c["view"].get("/api/dashboard").json()["new_moves"]  # noqa: E731
    book = lambda: c["view"].get("/api/analyze/book").json()["repertoires"]  # noqa: E731
    assert (new_moves(), book(), _shared(c["view"])[0]["is_active"]) == (0, [], False)
    for active in (True, True, False):  # twice on is still on
        assert _post(c["view"], "/api/repertoires/set-active", {"repertoire_id": rep, "active": active}).status_code == 200
        assert (new_moves(), len(book()), _shared(c["view"])[0]["is_active"]) == (int(active), int(active), active)
    # One receiver's choice is nobody else's, the owner's least of all.
    _post(c["view"], "/api/repertoires/set-active", {"repertoire_id": rep, "active": True})
    assert _shared(c["edit"])[0]["is_active"] is False
    assert c["owner"].get("/api/repertoires").json()["repertoires"][0]["is_active"] is True
    # Given up: gone from the Library and the queue; shared again, it starts over.
    leave = lambda who: _post(c[who], "/api/repertoires/access/leave", {"repertoire_id": rep}).status_code  # noqa: E731
    assert leave("view") == 200
    assert (_shared(c["view"]), new_moves(), _load(c["view"], rep).status_code) == ([], 0, 404)
    assert (leave("view"), leave("outsider")) == (404, 404)
    _grant(c["owner"], rep, "view", person="view@example.com")
    assert _shared(c["view"])[0]["is_active"] is False


def test_a_teams_repertoire_goes_with_the_team(world):
    rep, c = world["rep"], world["c"]
    _shared_through_a_team(world)
    assert _shared(c["outsider"])[0]["removable"] is False
    assert _post(c["outsider"], "/api/repertoires/access/leave", {"repertoire_id": rep}).status_code == 400
    assert _load(c["outsider"], rep).status_code == 200


def test_team_role_and_direct_role_take_the_highest(world):
    rep, c, ids = world["rep"], world["c"], world["ids"]
    team = _create_team(c["owner"])
    _link_lichess(ids["view"], "ViewerHandle")
    assert _add_member(c["owner"], team, "ViewerHandle").status_code == 200
    _grant(c["owner"], rep, "edit", team_id=team)
    assert _load(c["view"], rep).json()["role"] == "edit"
    listing = c["view"].get("/api/repertoires").json()["shared"]
    assert [(s["role"], s["team_id"]) for s in listing] == [("edit", team)]
    detail = c["owner"].get(f"/api/teams/{team}").json()
    assert [(r["id"], r["role"]) for r in detail["shared_repertoires"]] == [(rep, "edit")]
    # Leaving the team drops back to the direct grant.
    left = c["view"].request("DELETE", f"/api/teams/{team}/members/{ids['view']}", headers=csrf_headers(c["view"]))
    assert left.status_code == 200, left.text
    assert _load(c["view"], rep).json()["role"] == "view"
    # Deleting the team removes its grant (cascade).
    _add_member(c["owner"], team, "ViewerHandle")
    assert c["owner"].delete(f"/api/teams/{team}", headers=csrf_headers(c["owner"])).status_code == 200
    assert _load(c["view"], rep).json()["role"] == "view"


def test_link_allows_view_or_copy_never_edit(world):
    rep, root, c = world["rep"], world["root"], world["c"]
    minted = _post(c["owner"], "/api/repertoires/share-link", {"repertoire_id": rep}).json()
    assert minted["share_role"] == "view"
    token = minted["token"]
    anon = _client()
    body = anon.get(f"/api/shared/{token}").json()
    assert (body["role"], body["writable"]) == ("view", False)
    assert "health" not in body
    assert _post(c["outsider"], f"/api/shared/{token}/fork", {}).status_code == 403
    # Switching the link to copy keeps the same URL and allows copies.
    same = _post(c["owner"], "/api/repertoires/share-link", {"repertoire_id": rep, "role": "copy"}).json()
    assert same["token"] == token
    assert anon.get(f"/api/shared/{token}").json()["role"] == "copy"
    assert _post(anon, f"/api/shared/{token}/fork", {}).status_code in (401, 403)
    assert _post(c["outsider"], f"/api/shared/{token}/fork", {}).status_code == 200
    # The link alone never opens the tree for writing.
    write = _post(c["outsider"], "/api/build/add-move", {"repertoire_id": rep, "parent_node_id": root, "move_uci": "d2d4"})
    assert write.status_code == 404
    assert _post(c["owner"], "/api/repertoires/share-link", {"repertoire_id": rep, "role": "edit"}).status_code == 422
    state = c["owner"].get(f"/api/repertoires/access?repertoire_id={rep}").json()
    assert state["link"]["url"] == f"/?shared={token}"
    assert state["link"]["share_role"] == "copy"


def test_deleting_the_repertoire_or_the_grantee_removes_grants(world):
    from sqlalchemy import func, select

    from prepforge_chess.api import db
    from prepforge_chess.storage import sa_tables as t

    rep, c = world["rep"], world["c"]
    deleted = c["edit"].request(
        "DELETE", "/api/account", json={"confirm": "DELETE", "account_id": world["ids"]["edit"]},
        headers=csrf_headers(c["edit"]),
    )
    assert deleted.status_code == 200, deleted.text
    count = lambda: db.get_engine().connect().scalar(select(func.count()).select_from(t.repertoire_access))  # noqa: E731
    assert count() == 2
    assert _post(c["owner"], "/api/repertoires/delete", {"repertoire_id": rep}).status_code == 200
    assert count() == 0


def test_only_the_repertoire_owner_manages_a_team_share(world):
    """Team managers never set what a share allows: a team admin or member cannot
    change a team grant's role or open its Share state. The owner can,
    and the change reaches every member on their next request (and in the open
    Build view, which reads ``role`` from ``/build/changes``)."""
    rep, c, ids = world["rep"], world["c"], world["ids"]
    team = _create_team(c["owner"])
    _link_lichess(ids["outsider"], "AdminHandle")
    _link_lichess(ids["view"], "MemberHandle")
    assert _add_member(c["owner"], team, "AdminHandle", role="admin").status_code == 200
    assert _add_member(c["owner"], team, "MemberHandle").status_code == 200
    _post(c["owner"], "/api/repertoires/access/revoke", {"repertoire_id": rep, "user_id": ids["view"]})
    _grant(c["owner"], rep, "view", team_id=team)
    admin, member = c["outsider"], c["view"]
    for who in (admin, member):
        assert _post(who, "/api/repertoires/access", {"repertoire_id": rep, "team_id": team, "role": "edit"}).status_code == 403
        assert _post(who, "/api/repertoires/access/revoke", {"repertoire_id": rep, "team_id": team}).status_code == 403
    since = _load(member, rep).json()["revision"]
    changes = lambda: member.get("/api/build/changes", params={"repertoire_id": rep, "since": since}).json()  # noqa: E731
    assert changes()["role"] == "view"
    _grant(c["owner"], rep, "edit", team_id=team)
    assert changes()["role"] == "edit"
    assert _load(member, rep).json()["writable"] is True
    detail = admin.get(f"/api/teams/{team}").json()
    assert [(r["id"], r["role"]) for r in detail["shared_repertoires"]] == [(rep, "edit")]
    _grant(c["owner"], rep, "view", team_id=team)
    write = _post(member, "/api/build/add-move", {"repertoire_id": rep, "parent_node_id": world["root"], "move_uci": "d2d4"})
    assert write.status_code == 403
    assert _post(c["owner"], "/api/repertoires/access/revoke", {"repertoire_id": rep, "team_id": team}).status_code == 200
    assert _load(member, rep).status_code == 404


def _leave(client: TestClient, team: str, user_id: str) -> None:
    r = client.request("DELETE", f"/api/teams/{team}/members/{user_id}", headers=csrf_headers(client))
    assert r.status_code == 200, r.text


def _shared_through_a_team(world):
    """The repertoire's owner joins the editor's team and shares there; the outsider
    is a member who reads it only through the team."""
    c, ids = world["c"], world["ids"]
    team = _create_team(c["edit"], "Club")
    _link_lichess(_owner_id(c["owner"]), "OwnerHandle")
    _link_lichess(ids["outsider"], "MemberHandle")
    for handle in ("OwnerHandle", "MemberHandle"):
        assert _add_member(c["edit"], team, handle).status_code == 200
    _grant(c["owner"], world["rep"], "edit", team_id=team)
    assert _load(c["outsider"], world["rep"]).status_code == 200
    _post(c["outsider"], "/api/repertoires/set-active", {"repertoire_id": world["rep"], "active": True})
    return team


def _reads_through_the_team(world):
    """Every place the outsider could still find the repertoire."""
    c, rep = world["c"], world["rep"]
    train = _post(c["outsider"], "/api/train/smart/start", {"mixed": True, "fresh": True})
    return {
        "open": _load(c["outsider"], rep).status_code == 200,
        "library": any(r["id"] == rep for r in c["outsider"].get("/api/repertoires").json()["shared"]),
        "train": train.status_code == 200,
    }


@pytest.mark.parametrize("remover", ["owner", "edit"])
def test_a_team_loses_the_repertoires_of_whoever_leaves_it(world, remover):
    rep, c = world["rep"], world["c"]
    team = _shared_through_a_team(world)
    assert _reads_through_the_team(world) == {"open": True, "library": True, "train": True}
    _leave(c[remover], team, _owner_id(c["owner"]))
    assert _reads_through_the_team(world) == {"open": False, "library": False, "train": False}
    assert c["edit"].get(f"/api/teams/{team}").json()["shared_repertoires"] == []
    grants = c["owner"].get("/api/repertoires/access", params={"repertoire_id": rep}).json()["grants"]
    assert not [g for g in grants if g.get("team_id")]
    # Direct shares are not the team's: the editor keeps theirs.
    assert _load(c["edit"], rep).status_code == 200
    assert _post(c["owner"], "/api/repertoires/access", {"repertoire_id": rep, "team_id": team, "role": "view"}).status_code == 404


def test_a_share_left_behind_by_a_former_member_opens_nothing(world):
    """Members who left before leaving took their shares along still have the row."""
    from sqlalchemy import delete

    from prepforge_chess.api.db import get_engine
    from prepforge_chess.storage import sa_tables as t

    c = world["c"]
    team = _shared_through_a_team(world)
    with get_engine().begin() as conn:
        conn.execute(delete(t.team_members).where(
            t.team_members.c.team_id == team, t.team_members.c.user_id == _owner_id(c["owner"])))
        conn.execute(delete(t.repertoire_access).where(t.repertoire_access.c.user_id.is_not(None)))
    assert _reads_through_the_team(world) == {"open": False, "library": False, "train": False}
    assert c["edit"].get(f"/api/teams/{team}").json()["shared_repertoires"] == []
    row = c["owner"].get("/api/repertoires").json()["repertoires"][0]
    assert row["shared"] is False


def test_a_manager_takes_a_repertoire_out_of_the_team(world):
    rep, c = world["rep"], world["c"]
    team = _shared_through_a_team(world)
    unshare = lambda who: c[who].request(  # noqa: E731
        "DELETE", f"/api/teams/{team}/repertoires/{rep}", headers=csrf_headers(c[who]))
    assert unshare("outsider").status_code == 403  # a plain member
    assert unshare("view").status_code == 404  # not in the team
    assert unshare("edit").status_code == 200  # the team's owner
    assert _reads_through_the_team(world) == {"open": False, "library": False, "train": False}
    assert _load(c["owner"], rep).status_code == 200
    # The member who shared it can take it out too.
    _grant(c["owner"], rep, "view", team_id=team)
    assert unshare("owner").status_code == 200


def _owner_id(client: TestClient) -> str:
    return client.get("/api/auth/me").json()["id"]
