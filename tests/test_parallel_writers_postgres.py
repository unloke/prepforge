"""Several people and tabs write one repertoire at once, then the stored rows are
checked for what no single test looks at: twice the same move, a line that hangs
in the air, an answer scored twice, a revision without its log entry.

It drives the real routes on PostgreSQL for ``STRESS_SECONDS`` (40 by default). A
failure prints the seed; the interleaving itself is up to the machine.
"""
from __future__ import annotations

import os
import random
import threading
import time
import uuid
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

import pytest
import sqlalchemy as sa
from fastapi.testclient import TestClient

from api_helpers import csrf_headers, register_user
from prepforge_chess.core.board import Board
from prepforge_chess.core.models import training_card_key

SECONDS = float(os.getenv("STRESS_SECONDS", "40"))

PGN = """[Event "White main"]

1. e4 e5 (1... c5 2. Nf3 d6 (2... Nc6 3. Bb5 g6 (3... e6 4. O-O Nge7 5. c3) 4. O-O Bg7 5. Re1 e5 6. b4)
(2... e6 3. d4 cxd4 4. Nxd4 Nc6 5. Nc3 Qc7 6. Be3 a6 7. Qd2) 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3 a6) (1... e6 2. d4
d5 3. Nc3 Nf6 (3... Bb4 4. e5 c5 5. a3 Bxc3+ 6. bxc3 Ne7 7. Qg4) 4. e5 Nfd7 5. f4 c5 6. Nf3) (1... c6 2. d4 d5
3. e5 Bf5 4. Nf3 e6 5. Be2 c5 6. Be3) 2. Nf3 Nc6 (2... Nf6 3. Nxe5 d6 4. Nf3 Nxe4 5. d4 d5 6. Bd3) 3. Bb5 a6
(3... Nf6 4. O-O Nxe4 5. d4 Nd6 6. Bxc6 dxc6 7. dxe5 Nf5 8. Qxd8+) 4. Ba4 Nf6 5. O-O Be7 6. Re1 b5 7. Bb3 d6
8. c3 O-O 9. h3 *
"""


@pytest.fixture()
def postgres_app(monkeypatch):
    raw = os.getenv("TEST_POSTGRES_URL")
    if not raw:
        pytest.skip("TEST_POSTGRES_URL requires real PostgreSQL")
    from prepforge_chess.api import config, db, main
    from prepforge_chess.api.ratelimit import limiter
    from prepforge_chess.storage import sa_tables

    schema = "stress_" + uuid.uuid4().hex[:16]
    admin = sa.create_engine(raw.replace("postgresql://", "postgresql+psycopg://", 1), isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        conn.exec_driver_sql(f'CREATE SCHEMA "{schema}"')
    monkeypatch.setenv("DATABASE_URL", raw)
    monkeypatch.setenv("PGOPTIONS", "-c search_path=" + schema)
    monkeypatch.setenv("PREPFORGE_ENV", "development")
    config.get_settings.cache_clear()
    monkeypatch.setattr(db, "_engine", None)
    monkeypatch.setattr(db, "_SessionLocal", None)
    monkeypatch.setattr(limiter, "enabled", False)
    sa_tables.metadata.create_all(db.get_engine())
    try:
        yield main.app
    finally:
        db.get_engine().dispose()
        with admin.connect() as conn:
            conn.exec_driver_sql(f'DROP SCHEMA "{schema}" CASCADE')
        admin.dispose()
        config.get_settings.cache_clear()


class _Writers:
    """The people at work. Each runs in its own thread with its own browser tab."""

    def __init__(self, app, seed: int) -> None:
        self.app, self.seed = app, seed
        self.replies, self.problems = Counter(), []
        self.lock = threading.Lock()
        self.owner, self.editor = self._person("owner"), self._person("editor")
        reply = self._post(self.owner, "/api/repertoires/import-pgn", {"pgn": PGN, "name": "Main", "color": "white"})
        assert reply.status_code == 200, reply.text
        self.rep = reply.json()["repertoire_id"]
        grant = self._post(self.owner, "/api/repertoires/access", {
            "repertoire_id": self.rep, "person": "editor@example.com", "role": "edit"})
        assert grant.status_code == 200, grant.text

    def _person(self, name: str) -> dict:
        client = TestClient(self.app)
        register_user(client, f"{name}@example.com")
        return {"cookies": dict(client.cookies), "headers": csrf_headers(client)}

    def _tab(self, person: dict) -> TestClient:
        client = TestClient(self.app, raise_server_exceptions=False, headers=person["headers"])
        client.cookies.update(person["cookies"])
        return client

    def _post(self, person: dict, path: str, body: dict):
        return self._tab(person).post(path, json=body)

    def note(self, what: str, reply):
        with self.lock:
            self.replies[f"{what} {reply.status_code}"] += 1
            if reply.status_code >= 500 and reply.status_code != 503:  # 503 is "busy, retry"
                self.problems.append(f"{what}: {reply.status_code}")
        return reply.json() if reply.status_code == 200 else None

    def run(self, seconds: float) -> None:
        until = time.monotonic() + seconds
        jobs = [(self.add, self.owner), (self.add, self.owner), (self.add, self.editor),
                (self.delete_and_restore, self.owner), (self.delete_and_restore, self.owner),
                (self.edit, self.owner), (self.edit, self.editor),
                (self.queue, self.owner), (self.queue, self.editor), (self.train, self.owner), (self.train, self.owner)]

        def work(index, job, person):
            rng, tab = random.Random(f"{self.seed}-{index}"), self._tab(person)
            while time.monotonic() < until:
                job(tab, person, rng)

        with ThreadPoolExecutor(len(jobs)) as pool:
            for done in [pool.submit(work, i, *job) for i, job in enumerate(jobs)]:
                done.result()

    def _load(self, tab):
        return tab.get("/api/build/load", params={"repertoire_id": self.rep}).json()

    def _edit(self, tab, tree, **op):
        return tab.post("/api/build/edits", json={
            "repertoire_id": self.rep, "since": tree["revision"], "ops": [{"id": str(uuid.uuid4()), **op}]})

    def _twice(self, person, path, body):
        """One request sent twice at once, as a retry after a lost answer would be."""
        with ThreadPoolExecutor(2) as pool:
            return list(pool.map(lambda _: self._post(person, path, body), range(2)))

    def add(self, tab, person, rng):
        tree = self._load(tab)
        parent = rng.choice(tree["nodes"][:25])
        board = Board(parent["fen_after"])
        if not board.legal_moves():
            return
        first = rng.choice(sorted(board.legal_moves())[:4])
        board.push(first)
        name = f"tmp-{rng.getrandbits(48)}"
        ops = [{"id": name, "do": "add", "parent": parent["id"], "uci": first}]
        if board.legal_moves():
            ops.append({"id": name + "b", "do": "add", "parent": name, "uci": sorted(board.legal_moves())[0]})
        body = {"repertoire_id": self.rep, "ops": ops, "since": tree["revision"]}
        maps = [reply and reply["id_map"] for reply in
                (self.note("add", r) for r in self._twice(person, "/api/build/edits", body))]
        if all(maps) and maps[0] != maps[1]:
            self.problems.append("one add answered with two sets of ids")

    def delete_and_restore(self, tab, person, rng):
        tree = self._load(tab)
        shallow = [n for n in tree["nodes"] if n["parent_id"] and n["depth"] <= 6]
        if shallow:
            self.note("delete", self._edit(tab, tree, do="delete", node=rng.choice(shallow)["id"]))
        activity = self.note("activity", tab.get("/api/build/activity", params={"repertoire_id": self.rep}))
        undo = [e for e in (activity or {}).get("entries", []) if e["kind"] == "delete_nodes" and e["can_revert"]]
        if undo and rng.random() < 0.7:
            self.note("restore", tab.post("/api/build/activity/revert", json={
                "repertoire_id": self.rep, "revision": undo[0]["revision"]}))

    def edit(self, tab, person, rng):
        tree = self._load(tab)
        moves = [n for n in tree["nodes"] if n["parent_id"]]
        if moves:
            change = rng.choice([{"do": "mainline"}, {"do": "enable", "on": False}, {"do": "enable"},
                                 {"do": "enable"}, {"do": "note", "value": "x"}])
            self.note("disable" if change.get("on") is False else change["do"], self._edit(tab, tree, node=rng.choice(moves)["id"], **change))

    def queue(self, tab, person, rng):
        """What a tab sends after a pause: a few edits of different kinds, sometimes twice."""
        tree = self._load(tab)
        moves = [n for n in tree["nodes"] if n["parent_id"]]
        if not moves:
            return
        name, parent, gone = "tmp-" + uuid.uuid4().hex[:8], rng.choice(moves), rng.choice(moves)
        board = Board(parent["fen_after"])
        ops = [{"id": name + "o", "do": "enable", "node": parent["id"], "on": rng.random() < 0.6},
               {"id": name + "n", "do": "note", "node": parent["id"], "value": name, "was": parent.get("comment") or ""},
               {"id": name + "m", "do": "mainline", "node": parent["id"]},
               {"id": name + "d", "do": "delete", "node": gone["id"]}]
        if board.legal_moves():
            ops.insert(rng.randrange(4), {"id": name, "do": "add", "parent": parent["id"],
                                          "uci": rng.choice(sorted(board.legal_moves()))})
        body = {"repertoire_id": self.rep, "ops": ops, "since": tree["revision"]}
        answers = [reply for reply in (self.note("queue", r) for r in self._twice(person, "/api/build/edits", body)) if reply]
        if len(answers) == 2 and any(answers[0][key] != answers[1][key] for key in ("id_map", "revisions")):
            self.problems.append("one request answered in two ways")

    def train(self, tab, person, rng):
        session = self.note("start", tab.post("/api/train/smart/start", json={
            "repertoire_id": self.rep, "fresh": rng.random() < 0.3}))
        if session is None:
            return
        nodes = list(dict.fromkeys(t["node_id"] for card in session["cards"] for t in card["targets"]))[:6]
        body = {
            "session_id": session["session_id"], "session_generation": session["session_generation"],
            "state_version": session["state_version"], "card_index": 1,
            "attempts": [{"node_id": node, "correct": rng.random() < 0.8, "attempt_uuid": str(uuid.uuid4()),
                          "answered_at": datetime.now(timezone.utc).isoformat()} for node in nodes],
        }
        synced = [self.note("sync", r) for r in self._twice(person, "/api/train/smart/sync", body)]
        if sum(reply["synced"] for reply in synced if reply) > len(nodes):
            self.problems.append("an answer was scored twice")


# Each names rows that must not exist.
FORBIDDEN = {
    "the same move twice under one position":
        "SELECT parent_id, uci FROM opening_nodes WHERE parent_id IS NOT NULL GROUP BY 1, 2 HAVING count(*) > 1",
    "two main lines under one position":
        "SELECT parent_id FROM opening_nodes WHERE is_mainline = 1 AND parent_id IS NOT NULL GROUP BY 1 HAVING count(*) > 1",
    "a move whose parent is in another repertoire":
        "SELECT n.id FROM opening_nodes n JOIN opening_nodes p ON p.id = n.parent_id WHERE p.repertoire_id <> n.repertoire_id",
    "a repertoire without exactly its own root":
        "SELECT r.id FROM repertoires r LEFT JOIN opening_nodes n ON n.repertoire_id = r.id AND n.parent_id IS NULL"
        " GROUP BY r.id, r.root_node_id HAVING count(*) <> 1 OR min(n.id::text) IS DISTINCT FROM r.root_node_id::text",
    "a move no root leads to":
        "WITH RECURSIVE w AS (SELECT id FROM opening_nodes WHERE parent_id IS NULL UNION ALL"
        " SELECT n.id FROM opening_nodes n JOIN w ON n.parent_id = w.id) SELECT id FROM opening_nodes EXCEPT SELECT id FROM w",
    "a training session standing on a deleted move":
        "SELECT s.id FROM training_sessions s LEFT JOIN opening_nodes n ON n.id = s.current_node_id"
        " WHERE s.current_node_id IS NOT NULL AND n.id IS NULL",
    "a card whose attempts differ from its reviews":
        "SELECT p.card_key FROM training_progress p LEFT JOIN (SELECT owner_user_id, card_key, count(*) n"
        " FROM train_reviews GROUP BY 1, 2) r USING (owner_user_id, card_key) WHERE p.attempts <> coalesce(r.n, 0)",
    "a gap in the change log":
        "SELECT revision FROM (SELECT repertoire_id, revision, lag(revision) OVER (PARTITION BY repertoire_id"
        " ORDER BY revision) l FROM repertoire_ops) x WHERE l IS NOT NULL AND revision <> l + 1",
    "a revision the change log does not end at":
        "SELECT r.id FROM repertoires r LEFT JOIN (SELECT repertoire_id, max(revision) m FROM repertoire_ops GROUP BY 1) o"
        " ON o.repertoire_id = r.id WHERE o.m IS DISTINCT FROM r.revision",
}


def _illegal_or_miskeyed(conn) -> list:
    children = defaultdict(list)
    for node_id, parent, uci, card in conn.exec_driver_sql("SELECT id::text, parent_id::text, uci, card_key FROM opening_nodes"):
        children[parent].append((node_id, uci, card))
    wrong, stack = [], [(root, Board()) for root, _, _ in children[None]]
    while stack:
        parent, board = stack.pop()
        for node_id, uci, card in children[parent]:
            if not board.is_legal(uci):
                wrong.append((uci, "illegal"))
                continue
            after = board.copy()
            after.push(uci)
            if card != (training_card_key(board.fen(), uci) if board.turn else None):  # White's repertoire
                wrong.append((uci, card))
            stack.append((node_id, after))
    return wrong


def test_parallel_writers_leave_a_sound_tree(postgres_app):
    from prepforge_chess.api import db

    seed = int(os.getenv("STRESS_SEED") or random.randrange(10**6))
    writers = _Writers(postgres_app, seed)
    writers.run(SECONDS)
    found = {}
    with db.get_engine().connect() as conn:
        for name, query in FORBIDDEN.items():
            if rows := conn.exec_driver_sql(query).all():
                found[name] = len(rows)
        if wrong := _illegal_or_miskeyed(conn):
            found["an illegal move or a wrong training card"] = wrong[:3]
    print(f"seed {seed}: {dict(sorted(writers.replies.items()))}")
    assert not found and not writers.problems, (seed, found, Counter(writers.problems))
    # It did the work it claims to: every kind of write went through.
    for what in ("add 200", "delete 200", "restore 200", "sync 200", "disable 200"):
        assert writers.replies[what], what
