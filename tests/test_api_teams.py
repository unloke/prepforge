"""Phase 5 (redesigned): teams + repertoire sharing.

Security-critical invariant under test: sharing a repertoire with a team grants its
members exactly the team's role (view here; the full role matrix is in
test_repertoire_access.py), and a non-member sees nothing.
Team creation is open to every signed-in user; membership/role/invite management is
owner/admin-only. Members are added by **Lichess username** (resolved to the user
who linked that handle) or by redeeming the team's **invite link**.
"""
from __future__ import annotations

from fastapi.testclient import TestClient

from api_helpers import csrf_headers


def _register(client: TestClient, email: str) -> str:
    r = client.post(
        "/api/auth/register",
        json={"email": email, "password": "longpassword1"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _new_client() -> TestClient:
    from prepforge_chess.api import main

    return TestClient(main.app)


def _link_lichess(user_id: str, username: str) -> None:
    """Attach a Lichess identity to a user. Members are added to teams by their
    Lichess handle, which resolves to the PrepForge user who linked it."""
    from sqlalchemy.orm import Session

    from prepforge_chess.api import db
    from prepforge_chess.api.models import LinkedAccount

    with Session(db.get_engine()) as s:
        s.add(LinkedAccount(user_id=user_id, provider="lichess", provider_user_id=username))
        s.commit()


def _create_team(client: TestClient, name: str = "Coaches") -> str:
    r = client.post("/api/teams", json={"name": name}, headers=csrf_headers(client))
    assert r.status_code == 200, r.text
    return r.json()["id"]


def _add_member(client: TestClient, team_id: str, handle: str, role: str = "member"):
    """POST a member by Lichess handle (the add-by-username contract)."""
    return client.post(
        f"/api/teams/{team_id}/members",
        json={"lichess_username": handle, "role": role},
        headers=csrf_headers(client),
    )


def _create_rep(client: TestClient, name: str = "Repo") -> str:
    r = client.post(
        "/api/repertoires/create",
        json={"name": name, "color": "white"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text
    return r.json()["repertoire_id"]


def _setup_owner_and_member(owner_client, member_client, role: str = "member"):
    """Owner creates a team and adds one member (by Lichess handle). Returns
    (team_id, member_user_id)."""
    _register(owner_client, "owner@example.com")
    team_id = _create_team(owner_client)
    member_id = _register(member_client, "member@example.com")
    _link_lichess(member_id, "MemberHandle")
    assert _add_member(owner_client, team_id, "MemberHandle", role=role).status_code == 200
    return team_id, member_id


# ---- team creation ---------------------------------------------------------


def test_create_team_requires_auth(client):
    assert client.post("/api/teams", json={"name": "x"}).status_code in (401, 403)


def test_free_user_can_create_team(client):
    # Teams are open to everyone -- a free (non-Pro) user creates one and is its owner.
    _register(client, "free@example.com")
    r = client.post("/api/teams", json={"name": "Free Squad"}, headers=csrf_headers(client))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["role"] == "owner" and body["member_count"] == 1


def test_create_team_and_is_owner(client):
    _register(client, "owner@example.com")
    r = client.post("/api/teams", json={"name": "Coaches"}, headers=csrf_headers(client))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["role"] == "owner" and body["member_count"] == 1
    teams = client.get("/api/teams").json()["teams"]
    assert [t["name"] for t in teams] == ["Coaches"]


def test_create_team_whitespace_name_rejected(client):
    _register(client, "owner@example.com")
    r = client.post("/api/teams", json={"name": "   "}, headers=csrf_headers(client))
    assert r.status_code == 422


# ---- membership: add by Lichess handle -------------------------------------


def test_add_member_by_lichess_and_list(client):
    owner_id = _register(client, "owner@example.com")
    team_id = _create_team(client)

    member_client = _new_client()
    member_id = _register(member_client, "member@example.com")
    _link_lichess(member_id, "MemberHandle")

    r = _add_member(client, team_id, "MemberHandle")
    assert r.status_code == 200, r.text
    assert r.json()["lichess_username"] == "MemberHandle"
    detail = client.get(f"/api/teams/{team_id}").json()
    assert {m["user_id"] for m in detail["members"]} == {member_id, owner_id}
    assert all("email" not in m for m in detail["members"])
    assert next(m for m in detail["members"] if m["user_id"] == member_id)["lichess_username"] == "MemberHandle"


def test_members_without_a_chosen_name_are_told_apart(client):
    """An e-mail sign-up never asks for a name. The team, the shared repertoire and
    the Library call each person what discussions already call them."""
    member_client = _new_client()
    team_id, _member_id = _setup_owner_and_member(client, member_client)
    rep_id = _create_rep(client, "Shared")
    client.post("/api/repertoires/access", headers=csrf_headers(client),
                json={"repertoire_id": rep_id, "team_id": team_id, "role": "view"})
    detail = member_client.get(f"/api/teams/{team_id}").json()
    assert [m["display_name"] for m in detail["members"]] == ["owner", "member"]
    assert detail["shared_repertoires"][0]["owner_display_name"] == "owner"
    assert member_client.get("/api/repertoires").json()["shared"][0]["owner_display_name"] == "owner"


def test_add_member_case_insensitive_handle(client):
    _register(client, "owner@example.com")
    team_id = _create_team(client)
    member_client = _new_client()
    member_id = _register(member_client, "member@example.com")
    _link_lichess(member_id, "DrNykterstein")
    # Lichess handles are case-insensitive; a differently-cased input still resolves.
    r = _add_member(client, team_id, "drnykterstein")
    assert r.status_code == 200, r.text
    assert r.json()["lichess_username"] == "DrNykterstein"


def test_add_member_unknown_handle_404(client):
    _register(client, "owner@example.com")
    team_id = _create_team(client)
    r = _add_member(client, team_id, "nobody-linked-this")
    assert r.status_code == 404
    assert "invite link" in r.json()["detail"].lower()


def test_add_member_duplicate_409(client):
    member_client = _new_client()
    team_id, _member_id = _setup_owner_and_member(client, member_client)
    # Adding the same handle again -> already a member.
    assert _add_member(client, team_id, "MemberHandle").status_code == 409


def test_plain_member_cannot_add_members(client):
    member_client = _new_client()
    team_id, _member_id = _setup_owner_and_member(client, member_client)

    third = _new_client()
    third_id = _register(third, "third@example.com")
    _link_lichess(third_id, "ThirdHandle")
    # The plain member tries to add a third user -> 403 (not owner/admin).
    assert _add_member(member_client, team_id, "ThirdHandle").status_code == 403


def test_non_member_cannot_see_team(client):
    _register(client, "owner@example.com")
    team_id = _create_team(client)
    outsider = _new_client()
    _register(outsider, "out@example.com")
    assert outsider.get(f"/api/teams/{team_id}").status_code == 404


def test_cannot_remove_owner(client):
    owner_id = _register(client, "owner@example.com")
    team_id = _create_team(client)
    r = client.delete(f"/api/teams/{team_id}/members/{owner_id}", headers=csrf_headers(client))
    assert r.status_code == 400


# ---- membership: role management -------------------------------------------


def test_owner_can_promote_member_to_admin(client):
    member_client = _new_client()
    team_id, member_id = _setup_owner_and_member(client, member_client)
    r = client.patch(
        f"/api/teams/{team_id}/members/{member_id}",
        json={"role": "admin"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 200, r.text
    assert r.json()["role"] == "admin"
    detail = client.get(f"/api/teams/{team_id}").json()
    assert {m["user_id"]: m["role"] for m in detail["members"]}[member_id] == "admin"


def test_admin_can_promote_and_demote_others(client):
    # An admin (manager) may flip another non-owner member<->admin.
    admin_client = _new_client()
    team_id, _admin_id = _setup_owner_and_member(client, admin_client, role="admin")
    third = _new_client()
    third_id = _register(third, "third@example.com")
    _link_lichess(third_id, "ThirdHandle")
    _add_member(client, team_id, "ThirdHandle")

    up = admin_client.patch(
        f"/api/teams/{team_id}/members/{third_id}",
        json={"role": "admin"},
        headers=csrf_headers(admin_client),
    )
    assert up.status_code == 200, up.text
    down = admin_client.patch(
        f"/api/teams/{team_id}/members/{third_id}",
        json={"role": "member"},
        headers=csrf_headers(admin_client),
    )
    assert down.status_code == 200 and down.json()["role"] == "member"


def test_admin_can_self_demote(client):
    admin_client = _new_client()
    team_id, admin_id = _setup_owner_and_member(client, admin_client, role="admin")
    r = admin_client.patch(
        f"/api/teams/{team_id}/members/{admin_id}",
        json={"role": "member"},
        headers=csrf_headers(admin_client),
    )
    assert r.status_code == 200, r.text
    assert r.json()["role"] == "member"


def test_cannot_change_owner_role(client):
    owner_id = _register(client, "owner@example.com")
    team_id = _create_team(client)
    r = client.patch(
        f"/api/teams/{team_id}/members/{owner_id}",
        json={"role": "admin"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 400


def _roles(client, team_id):
    return {m["display_name"]: m["role"] for m in client.get(f"/api/teams/{team_id}").json()["members"]}


def _set_role(client, team_id, user_id, role):
    return client.patch(f"/api/teams/{team_id}/members/{user_id}", json={"role": role}, headers=csrf_headers(client))


def test_the_owner_hands_the_team_over_and_can_then_leave(client):
    member_client = _new_client()
    team_id, member_id = _setup_owner_and_member(client, member_client, role="admin")
    owner_id = client.get("/api/auth/me").json()["id"]
    # Only the owner gives the team away.
    assert _set_role(member_client, team_id, member_id, "owner").status_code == 403
    assert _set_role(client, team_id, owner_id, "owner").status_code == 200  # nothing to do
    assert _set_role(client, team_id, member_id, "owner").status_code == 200
    assert _roles(client, team_id) == {"owner": "admin", "member": "owner"}
    assert client.delete(f"/api/teams/{team_id}", headers=csrf_headers(client)).status_code == 403
    assert client.delete(f"/api/teams/{team_id}/members/{owner_id}", headers=csrf_headers(client)).status_code == 200
    assert member_client.delete(f"/api/teams/{team_id}", headers=csrf_headers(member_client)).status_code == 200


def _delete_account(client):
    me = client.get("/api/auth/me").json()["id"]
    r = client.request("DELETE", "/api/account", json={"current_password": "longpassword1", "account_id": me}, headers=csrf_headers(client))
    assert r.status_code == 200, r.text
    return r.json()["deleted"]


def test_a_team_outlives_its_owners_account(client):
    first, admin = _new_client(), _new_client()
    team_id, _ = _setup_owner_and_member(client, first)
    admin_id = _register(admin, "admin@example.com")
    _link_lichess(admin_id, "AdminHandle")
    assert _add_member(client, team_id, "AdminHandle", role="admin").status_code == 200
    rep_id = _create_rep(first, "Shared")
    first.post("/api/repertoires/access", headers=csrf_headers(first),
               json={"repertoire_id": rep_id, "team_id": team_id, "role": "view"})

    assert _delete_account(client)["teams"] == 0
    # An admin comes before a longer-standing member; what others shared stays.
    assert _roles(first, team_id) == {"member": "member", "admin": "owner"}
    assert admin.get("/api/build/load", params={"repertoire_id": rep_id}).status_code == 200
    _delete_account(admin)
    assert _roles(first, team_id) == {"member": "owner"}
    # The last one out: the team goes with them.
    assert _delete_account(first)["teams"] == 1


def test_plain_member_cannot_change_roles(client):
    member_client = _new_client()
    team_id, member_id = _setup_owner_and_member(client, member_client)
    r = member_client.patch(
        f"/api/teams/{team_id}/members/{member_id}",
        json={"role": "admin"},
        headers=csrf_headers(member_client),
    )
    assert r.status_code == 403


def test_change_role_unknown_member_404(client):
    _register(client, "owner@example.com")
    team_id = _create_team(client)
    r = client.patch(
        f"/api/teams/{team_id}/members/ghostuser",
        json={"role": "admin"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 404


# ---- invite links ----------------------------------------------------------


def _mint_invite(client, team_id) -> str:
    r = client.post(f"/api/teams/{team_id}/invite", headers=csrf_headers(client))
    assert r.status_code == 200, r.text
    return r.json()["code"]


def test_owner_can_mint_invite_and_member_joins(client):
    _register(client, "owner@example.com")
    team_id = _create_team(client)
    r = client.post(f"/api/teams/{team_id}/invite", headers=csrf_headers(client))
    assert r.status_code == 200, r.text
    code = r.json()["code"]
    assert r.json()["url"] == f"/?join={code}"

    joiner = _new_client()
    _register(joiner, "joiner@example.com")
    preview = joiner.get(f"/api/teams/join/{code}")
    assert preview.status_code == 200
    assert preview.json()["name"] == "Coaches"
    assert preview.json()["already_member"] is False

    joined = joiner.post(f"/api/teams/join/{code}", headers=csrf_headers(joiner))
    assert joined.status_code == 200, joined.text
    assert joined.json()["joined"] is True
    detail = client.get(f"/api/teams/{team_id}").json()
    assert len(detail["members"]) == 2
    assert all("email" not in m for m in detail["members"])


def test_join_is_idempotent(client):
    _register(client, "owner@example.com")
    team_id = _create_team(client)
    code = _mint_invite(client, team_id)
    joiner = _new_client()
    _register(joiner, "joiner@example.com")
    joiner.post(f"/api/teams/join/{code}", headers=csrf_headers(joiner))
    again = joiner.post(f"/api/teams/join/{code}", headers=csrf_headers(joiner))
    assert again.status_code == 200
    assert again.json() == {**again.json(), "joined": False, "already_member": True}
    detail = client.get(f"/api/teams/{team_id}").json()
    assert len(detail["members"]) == 2
    assert all("email" not in m for m in detail["members"])


def test_invite_rotate_invalidates_old_code(client):
    _register(client, "owner@example.com")
    team_id = _create_team(client)
    first = _mint_invite(client, team_id)
    second = _mint_invite(client, team_id)
    assert first != second
    joiner = _new_client()
    _register(joiner, "joiner@example.com")
    assert joiner.get(f"/api/teams/join/{first}").status_code == 404
    assert joiner.get(f"/api/teams/join/{second}").status_code == 200


def test_a_removed_member_cannot_come_back_with_the_old_link(client):
    member_client = _new_client()
    team_id, member_id = _setup_owner_and_member(client, member_client)
    code = _mint_invite(client, team_id)
    assert client.delete(f"/api/teams/{team_id}/members/{member_id}", headers=csrf_headers(client)).status_code == 200
    assert member_client.post(f"/api/teams/join/{code}", headers=csrf_headers(member_client)).status_code == 404
    # The team still has a link, a new one; whoever leaves by themselves changes nothing.
    renewed = client.get(f"/api/teams/{team_id}/invite").json()["code"]
    assert renewed != code
    assert member_client.post(f"/api/teams/join/{renewed}", headers=csrf_headers(member_client)).status_code == 200
    member_client.delete(f"/api/teams/{team_id}/members/{member_id}", headers=csrf_headers(member_client))
    assert client.get(f"/api/teams/{team_id}/invite").json()["code"] == renewed


def test_invite_revoke_disables_link(client):
    _register(client, "owner@example.com")
    team_id = _create_team(client)
    code = _mint_invite(client, team_id)
    assert client.delete(f"/api/teams/{team_id}/invite", headers=csrf_headers(client)).status_code == 204
    joiner = _new_client()
    _register(joiner, "joiner@example.com")
    assert joiner.get(f"/api/teams/join/{code}").status_code == 404


def test_invite_unknown_code_404(client):
    joiner = _new_client()
    _register(joiner, "joiner@example.com")
    assert joiner.get("/api/teams/join/nope").status_code == 404
    assert joiner.post("/api/teams/join/nope", headers=csrf_headers(joiner)).status_code == 404


def test_invite_status_reads_without_rotating(client):
    _register(client, "owner@example.com")
    team_id = _create_team(client)
    assert client.get(f"/api/teams/{team_id}/invite").json() == {"exists": False}
    code = _mint_invite(client, team_id)
    status = client.get(f"/api/teams/{team_id}/invite")
    assert status.status_code == 200, status.text
    body = status.json()
    assert body["exists"] is True
    assert body["created_at"]
    # Managers can view and copy the active invite link repeatedly without rotating it.
    assert body["code"] == code
    assert body["url"] == f"/?join={code}"
    second_read = client.get(f"/api/teams/{team_id}/invite").json()
    assert second_read["code"] == code and second_read["url"] == f"/?join={code}"
    detail_invite = client.get(f"/api/teams/{team_id}").json()["invite"]
    assert detail_invite["code"] == code and detail_invite["url"] == f"/?join={code}"
    joiner = _new_client()
    _register(joiner, "joiner@example.com")
    assert joiner.get(f"/api/teams/join/{code}").status_code == 200
    client.delete(f"/api/teams/{team_id}/invite", headers=csrf_headers(client))
    assert client.get(f"/api/teams/{team_id}/invite").json() == {"exists": False}


def test_invite_status_requires_manager(client):
    member_client = _new_client()
    team_id, _member_id = _setup_owner_and_member(client, member_client)
    assert member_client.get(f"/api/teams/{team_id}/invite").status_code == 403
    outsider = _new_client()
    _register(outsider, "outsider@example.com")
    assert outsider.get(f"/api/teams/{team_id}/invite").status_code in (403, 404)


def test_invite_requires_manager(client):
    member_client = _new_client()
    team_id, _member_id = _setup_owner_and_member(client, member_client)
    assert member_client.post(
        f"/api/teams/{team_id}/invite", headers=csrf_headers(member_client)
    ).status_code == 403


def test_join_requires_auth(client):
    _register(client, "owner@example.com")
    team_id = _create_team(client)
    code = _mint_invite(client, team_id)
    anon = _new_client()
    assert anon.get(f"/api/teams/join/{code}").status_code in (401, 403)


def test_team_detail_invite_visible_to_managers_only(client):
    member_client = _new_client()
    team_id, _member_id = _setup_owner_and_member(client, member_client)
    assert client.get(f"/api/teams/{team_id}").json()["invite"] == {"exists": False}
    _mint_invite(client, team_id)
    assert client.get(f"/api/teams/{team_id}").json()["invite"]["exists"] is True
    # A plain member never sees the invite field at all.
    assert "invite" not in member_client.get(f"/api/teams/{team_id}").json()


# ---- sharing + read access (the core acceptance) ---------------------------


def _setup_shared(owner_client, member_client, role: str = "view"):
    """Owner creates a team, adds a member (by handle), creates + shares a
    repertoire with the team at ``role``. Returns (team_id, repertoire_id)."""
    team_id, _member_id = _setup_owner_and_member(owner_client, member_client)
    rep_id = _create_rep(owner_client, "Shared London")
    r = owner_client.post(
        "/api/repertoires/access",
        json={"repertoire_id": rep_id, "team_id": team_id, "role": role},
        headers=csrf_headers(owner_client),
    )
    assert r.status_code == 200, r.text
    return team_id, rep_id


def test_team_member_can_read_shared_repertoire(client):
    member_client = _new_client()
    _team_id, rep_id = _setup_shared(client, member_client)
    r = member_client.get(f"/api/build/load?repertoire_id={rep_id}")
    assert r.status_code == 200, r.text
    assert r.json()["repertoire_id"] == rep_id


def test_non_member_cannot_read_shared_repertoire(client):
    member_client = _new_client()
    _team_id, rep_id = _setup_shared(client, member_client)
    outsider = _new_client()
    _register(outsider, "out@example.com")
    assert outsider.get(f"/api/build/load?repertoire_id={rep_id}").status_code == 404


def test_member_cannot_mutate_shared_repertoire(client):
    member_client = _new_client()
    _team_id, rep_id = _setup_shared(client, member_client)
    r = member_client.post(
        "/api/build/rename",
        json={"repertoire_id": rep_id, "name": "Hacked"},
        headers=csrf_headers(member_client),
    )
    assert r.status_code == 403


def test_shared_repertoire_appears_in_member_list(client):
    member_client = _new_client()
    team_id, rep_id = _setup_shared(client, member_client)
    listing = member_client.get("/api/repertoires").json()
    assert listing["repertoires"] == []  # the member owns none
    assert [s["id"] for s in listing["shared"]] == [rep_id]
    assert listing["shared"][0]["team_id"] == team_id
    assert listing["shared"][0]["role"] == "view"


def test_only_owner_can_share(client):
    member_client = _new_client()
    _team_id, rep_id = _setup_shared(client, member_client)
    r = member_client.post(
        "/api/repertoires/access/revoke",
        json={"repertoire_id": rep_id, "team_id": _team_id},
        headers=csrf_headers(member_client),
    )
    assert r.status_code == 403


def test_cannot_share_to_team_you_are_not_in(client):
    _register(client, "owner@example.com")
    rep_id = _create_rep(client, "Mine")

    other = _new_client()
    _register(other, "other@example.com")
    other_team = _create_team(other, "Other")

    r = client.post(
        "/api/repertoires/access",
        json={"repertoire_id": rep_id, "team_id": other_team, "role": "view"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 404


def test_unshare_revokes_member_access(client):
    member_client = _new_client()
    team_id, rep_id = _setup_shared(client, member_client)
    assert member_client.get(f"/api/build/load?repertoire_id={rep_id}").status_code == 200
    client.post(
        "/api/repertoires/access/revoke",
        json={"repertoire_id": rep_id, "team_id": team_id},
        headers=csrf_headers(client),
    )
    assert member_client.get(f"/api/build/load?repertoire_id={rep_id}").status_code == 404


def test_build_load_writable_false_for_member(client):
    member_client = _new_client()
    _team_id, rep_id = _setup_shared(client, member_client)
    payload = member_client.get(f"/api/build/load?repertoire_id={rep_id}").json()
    assert payload["writable"] is False


def test_build_load_carries_no_training_state_for_member(client):
    member_client = _new_client()
    _team_id, rep_id = _setup_shared(client, member_client)
    payload = member_client.get(f"/api/build/load?repertoire_id={rep_id}").json()
    assert payload["writable"] is False
    assert payload.get("shared") is True
    assert "health" not in payload
    assert payload["nodes"]
    assert all("mastery" not in node for node in payload["nodes"])


def test_only_the_owner_reads_the_training_colour(client):
    member_client = _new_client()
    _team_id, rep_id = _setup_shared(client, member_client)
    payload = client.get(f"/api/build/load?repertoire_id={rep_id}").json()
    assert payload["writable"] is True
    assert "summary" in payload
    assert client.get(f"/api/train/mastery?repertoire_id={rep_id}").status_code == 200
    assert member_client.get(f"/api/train/mastery?repertoire_id={rep_id}").status_code == 403


def test_team_member_can_fork_shared_repertoire(client):
    member_client = _new_client()
    _team_id, rep_id = _setup_shared(client, member_client, role="copy")
    r = member_client.post(
        "/api/repertoires/fork",
        json={"repertoire_id": rep_id},
        headers=csrf_headers(member_client),
    )
    assert r.status_code == 200, r.text
    fork_id = r.json()["repertoire_id"]
    assert fork_id != rep_id
    load = member_client.get(f"/api/build/load?repertoire_id={fork_id}").json()
    assert load["writable"] is True
    owned = member_client.get("/api/repertoires").json()["repertoires"]
    assert [r["id"] for r in owned] == [fork_id]


def test_fork_shared_repertoire_non_member_404(client):
    member_client = _new_client()
    _team_id, rep_id = _setup_shared(client, member_client, role="copy")
    outsider = _new_client()
    _register(outsider, "out@example.com")
    r = outsider.post(
        "/api/repertoires/fork",
        json={"repertoire_id": rep_id},
        headers=csrf_headers(outsider),
    )
    assert r.status_code == 404


def test_fork_own_repertoire_400(client):
    _register(client, "owner@example.com")
    rep_id = _create_rep(client, "Mine")
    r = client.post(
        "/api/repertoires/fork",
        json={"repertoire_id": rep_id},
        headers=csrf_headers(client),
    )
    assert r.status_code == 400


def test_team_detail_lists_shared_repertoires(client):
    member_client = _new_client()
    team_id, rep_id = _setup_shared(client, member_client)
    detail = client.get(f"/api/teams/{team_id}").json()
    assert [r["id"] for r in detail["shared_repertoires"]] == [rep_id]
    assert detail["shared_repertoires"][0]["role"] == "view"
    member_detail = member_client.get(f"/api/teams/{team_id}").json()
    assert [r["id"] for r in member_detail["shared_repertoires"]] == [rep_id]


def test_shared_repertoire_preview_follows_a_long_forced_line(client):
    team_id, _ = _setup_shared(client, _new_client())
    pgn = "1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6 (7... O-O) *"
    rep_id = client.post(
        "/api/repertoires/import-pgn",
        json={"pgn": pgn, "name": "Spanish", "color": "white"},
        headers=csrf_headers(client),
    ).json()["repertoire_id"]
    client.post(
        "/api/repertoires/access",
        json={"repertoire_id": rep_id, "team_id": team_id, "role": "view"},
        headers=csrf_headers(client),
    )
    shared = client.get(f"/api/teams/{team_id}").json()["shared_repertoires"]
    assert next(r for r in shared if r["id"] == rep_id)["last_move"] == "a4b3"


def test_shared_repertoire_is_drawn_where_its_lines_part(client):
    team_id, bare_id = _setup_shared(client, _new_client())
    imported = client.post(
        "/api/repertoires/import-pgn",
        json={"pgn": "1. d4 d5 2. Bf4 Nf6 (2... c5 3. e3) 3. e3 *", "name": "London", "color": "white"},
        headers=csrf_headers(client),
    ).json()["repertoire_id"]
    client.post(
        "/api/repertoires/access",
        json={"repertoire_id": imported, "team_id": team_id, "role": "view"},
        headers=csrf_headers(client),
    )
    shared = {r["id"]: r for r in client.get(f"/api/teams/{team_id}").json()["shared_repertoires"]}
    assert shared[bare_id]["last_move"] is None
    assert shared[bare_id]["fen"].startswith("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w")
    assert shared[imported]["last_move"] == "c1f4"
    assert shared[imported]["fen"].startswith("rnbqkbnr/ppp1pppp/8/3p4/3P1B2/8/PPP1PPPP/RN1QKBNR b")


# ---- rename / delete -------------------------------------------------------


def test_rename_team_whitespace_name_rejected(client):
    _register(client, "owner@example.com")
    team_id = _create_team(client)
    r = client.patch(f"/api/teams/{team_id}", json={"name": "   "}, headers=csrf_headers(client))
    assert r.status_code == 422


def test_rename_team_owner(client):
    _register(client, "owner@example.com")
    team_id = _create_team(client, "Old Name")
    r = client.patch(f"/api/teams/{team_id}", json={"name": "New Name"}, headers=csrf_headers(client))
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "New Name"


def test_rename_team_member_forbidden(client):
    member_client = _new_client()
    team_id, _member_id = _setup_owner_and_member(client, member_client)
    assert member_client.patch(
        f"/api/teams/{team_id}",
        json={"name": "Hacked"},
        headers=csrf_headers(member_client),
    ).status_code == 403


def test_delete_team_unshares_repertoires(client):
    member_client = _new_client()
    team_id, rep_id = _setup_shared(client, member_client)
    assert member_client.get(f"/api/build/load?repertoire_id={rep_id}").status_code == 200
    r = client.delete(f"/api/teams/{team_id}", headers=csrf_headers(client))
    assert r.status_code == 200, r.text
    assert member_client.get(f"/api/build/load?repertoire_id={rep_id}").status_code == 404
    meta = client.get("/api/repertoires").json()
    shared_rep = next(r for r in meta["repertoires"] if r["id"] == rep_id)
    assert shared_rep["shared"] is False


def test_delete_team_drops_invite(client):
    # Deleting a team cascades its invite row (FK ON DELETE CASCADE).
    _register(client, "owner@example.com")
    team_id = _create_team(client)
    code = _mint_invite(client, team_id)
    assert client.delete(f"/api/teams/{team_id}", headers=csrf_headers(client)).status_code == 200
    joiner = _new_client()
    _register(joiner, "joiner@example.com")
    assert joiner.get(f"/api/teams/join/{code}").status_code == 404


def test_delete_team_admin_forbidden(client):
    admin_client = _new_client()
    team_id, _admin_id = _setup_owner_and_member(client, admin_client, role="admin")
    assert admin_client.delete(
        f"/api/teams/{team_id}", headers=csrf_headers(admin_client)
    ).status_code == 403


def test_owned_repertoire_list_includes_sharing(client):
    member_client = _new_client()
    team_id, rep_id = _setup_shared(client, member_client)
    listing = client.get("/api/repertoires").json()
    shared_rep = next(r for r in listing["repertoires"] if r["id"] == rep_id)
    assert shared_rep["shared"] is True


def test_share_bad_role_422(client):
    _register(client, "owner@example.com")
    rep_id = _create_rep(client, "Mine")
    team_id = _create_team(client)
    r = client.post(
        "/api/repertoires/access",
        json={"repertoire_id": rep_id, "team_id": team_id, "role": "owner"},
        headers=csrf_headers(client),
    )
    assert r.status_code == 422


def test_team_delete_failure_rolls_back_sharing(client, monkeypatch):
    import pytest
    from sqlalchemy.orm import Session
    member = _new_client()
    team, rep = _setup_shared(client, member)
    def fail_commit(_self):
        raise RuntimeError("commit failed")
    with monkeypatch.context() as patch:
        patch.setattr(Session, "commit", fail_commit)
        with pytest.raises(RuntimeError, match="commit failed"):
            client.delete(f"/api/teams/{team}", headers=csrf_headers(client))
    assert member.get(f"/api/build/load?repertoire_id={rep}").status_code == 200
    meta = next(r for r in client.get("/api/repertoires").json()["repertoires"] if r["id"] == rep)
    assert meta["shared"] is True


def test_team_detail_shows_primary_lichess_handle_and_counts(client):
    from sqlalchemy.orm import Session

    from prepforge_chess.api import db
    from prepforge_chess.api.models import LinkedAccount

    _register(client, "owner@example.com")
    team_id = _create_team(client)
    member_client = _new_client()
    member_id = _register(member_client, "member@example.com")
    with Session(db.get_engine()) as s:
        s.add(LinkedAccount(user_id=member_id, provider="lichess", provider_user_id="MainHandle", is_primary=True))
        s.add(LinkedAccount(user_id=member_id, provider="lichess", provider_user_id="AltHandle", is_primary=False))
        s.commit()
    assert _add_member(client, team_id, "AltHandle").status_code == 200
    _create_team(client, "Second")

    detail = client.get(f"/api/teams/{team_id}").json()
    assert detail["member_count"] == 2
    assert next(m for m in detail["members"] if m["user_id"] == member_id)["lichess_username"] == "MainHandle"
    listed = {team["name"]: team for team in client.get("/api/teams").json()["teams"]}
    assert listed["Coaches"]["member_count"] == 2
    assert listed["Second"]["member_count"] == 1
    assert [t["name"] for t in member_client.get("/api/teams").json()["teams"]] == ["Coaches"]
