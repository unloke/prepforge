"""Games persistence."""
from __future__ import annotations

from datetime import datetime, timezone
from hashlib import sha256
from typing import Any, Dict, Iterable, List, Optional
from sqlalchemy import or_, and_, delete, func, select, update
from sqlalchemy.engine import Connection
from sqlalchemy.exc import IntegrityError
from prepforge_chess.core.models import AnalysisResult, Game, GameResult, MoveClassification, MoveSource
from prepforge_chess.storage import codec
from prepforge_chess.storage import sa_tables as t
from prepforge_chess.storage.repositories.common import _insert, _json_dump, _json_load, _parse_critical_ply, _upsert
from prepforge_chess.storage.repositories.evaluations import EvaluationRepository


class GameRepository(EvaluationRepository):
    def _save_move_notes(self, conn: Connection, game: Game) -> None:
        """The notes an imported PGN carries on its mainline, one row per noted ply."""
        rows = [
            {
                "game_id": game.id,
                "ply": move.ply,
                "classification": MoveClassification.UNKNOWN.value,
                "comment": move.comment,
                "tags_json": _json_dump(move.tags) if move.tags else None,
                "source": move.source.value,
            }
            for move in game.moves
            if move.comment or move.tags
        ]
        # executemany-with-upsert is rejected on SQLite, so the multi-row VALUES go in
        # chunks well under its variable cap.
        for start in range(0, len(rows), 100):
            stmt = _insert(conn, t.moves).values(rows[start : start + 100])
            conn.execute(stmt.on_conflict_do_update(
                index_elements=["game_id", "ply"],
                set_={col: stmt.excluded[col] for col in ("comment", "tags_json", "source")},
            ))

    def save_game(
        self,
        game: Game,
        result: Optional[AnalysisResult] = None,
        owner_user_id: Optional[str] = None,
    ) -> None:
        """Persist a game, or the analysis of a stored one, in one transaction.

        An analysis is one row: the snapshot holds every grade, comment and
        evaluation the app reads back, so nothing is written per move or per
        position. A re-save never reassigns an existing owner.
        """
        now = datetime.now(timezone.utc)
        uci_blob = codec.game_uci_blob(game)
        with self.engine.begin() as conn:
            _upsert(
                conn,
                t.games,
                {
                    "id": game.id,
                    "source": game.source.value,
                    "initial_fen": game.initial_fen,
                    "uci_blob": uci_blob,
                    "move_signature": codec.move_signature_digest(codec.import_signature(game)),
                    "pgn": game.pgn,
                    "white": game.white,
                    "black": game.black,
                    "result": game.result.value,
                    "event": game.event,
                    "site": game.site,
                    "played_at": game.played_at,
                    "lichess_id": game.lichess_id,
                    "tags_json": _json_dump(game.tags),
                    "owner_user_id": owner_user_id,
                    "created_at": now,
                    "updated_at": now,
                },
                conflict=[t.games.c.id],
                update_cols=(
                    "source", "initial_fen", "uci_blob", "pgn", "white", "black", "result",
                    "event", "site", "played_at", "lichess_id", "tags_json", "updated_at",
                ),
                coalesce_cols=("owner_user_id",),
            )
            if result is None:
                self._save_move_notes(conn, game)
            else:
                self._save_analysis(conn, result)

    def save_imported_game(
        self, game: Game, owner_user_id: Optional[str], signature: str,
        result: Optional[AnalysisResult] = None,
    ) -> str:
        """Return the winning game ID if another import committed after the batch lookup."""
        try:
            self.save_game(game, result, owner_user_id=owner_user_id)
        except IntegrityError:
            existing = self.existing_move_signature_ids(owner_user_id, [signature]).get(signature)
            if existing is None or existing == game.id:
                raise
            if result is not None:
                result.game_id = existing
                self.save_analysis_result(result)
            return existing
        return game.id

    def load_analysis_pgn(self, game_id: str, owner_user_id: str) -> Optional[str]:
        with self.engine.connect() as conn:
            return conn.scalar(select(t.games.c.pgn).where(
                t.games.c.id == game_id, t.games.c.owner_user_id == owner_user_id,
            ))

    def save_analysis_pgn(self, game_id: str, pgn: str, owner_user_id: str) -> bool:
        with self.engine.begin() as conn:
            return bool(conn.execute(update(t.games).where(
                t.games.c.id == game_id, t.games.c.owner_user_id == owner_user_id,
            ).values(pgn=pgn)).rowcount)

    def load_game(self, game_id: str, owner_user_id: Optional[str] = None, *, render_pgn: bool = False) -> Optional[Game]:
        with self.engine.connect() as conn:
            row = conn.execute(
                select(t.games).where(t.games.c.id == game_id)
            ).mappings().first()
            if row is None:
                return None
            # Ownership gate: when an owner is supplied, a game owned by someone else is
            # treated as not-found (no IDOR via a guessed/known id).
            if owner_user_id is not None and row["owner_user_id"] != owner_user_id:
                return None

            notes = self._move_notes(conn, [game_id], explained=render_pgn)
        return self._game_from_rows(row, notes[game_id], render_pgn=render_pgn)

    def _move_notes(self, conn: Connection, game_ids: List[str], *, explained: bool) -> Dict[str, Dict[int, Dict[str, Any]]]:
        """Each game's stored notes by ply, with the latest analysis' explanations when
        ``explained``. Analyses saved before the snapshot was the only copy also have their
        explanations here; those stand in where no snapshot can be read."""
        m, ar = t.moves, t.analysis_results
        notes: Dict[str, Dict[int, Dict[str, Any]]] = {game_id: {} for game_id in game_ids}
        for row in conn.execute(
            select(m.c.game_id, m.c.ply, m.c.source, m.c.comment, m.c.generated_comment, m.c.tags_json)
            .where(m.c.game_id.in_(game_ids))
        ).mappings():
            notes[row["game_id"]][int(row["ply"])] = {
                "source": row["source"], "comment": row["comment"], "tags": _json_load(row["tags_json"], []),
                "generated_comment": row["generated_comment"] if explained else None,
            }
        if not explained:
            return notes
        ranked = select(
            ar.c.game_id, ar.c.move_results,
            func.row_number().over(
                partition_by=ar.c.game_id, order_by=(ar.c.analyzed_at.desc(), ar.c.id.desc())
            ).label("rn"),
        ).where(ar.c.game_id.in_(game_ids)).subquery()
        for game_id, snapshot in conn.execute(
            select(ranked.c.game_id, ranked.c.move_results).where(ranked.c.rn == 1)
        ).all():
            try:
                moves = codec.decode_analysis_moves(snapshot)
            except ValueError:
                continue
            for move in moves:
                note = notes[game_id].setdefault(move.ply, {"source": move.source.value})
                note["generated_comment"] = move.generated_comment
        return notes

    def _game_from_rows(self, row, notes: Dict[int, Dict[str, Any]], *, render_pgn: bool = False) -> Game:
        uci_list = codec.decode_uci_sequence(row["uci_blob"])
        annotations = {ply: notes.get(ply) or {"source": row["source"]} for ply in range(1, len(uci_list) + 1)}
        moves = codec.rebuild_moves(row["initial_fen"], uci_list, annotations)

        game = Game(
            id=row["id"],
            source=MoveSource(row["source"]),
            initial_fen=row["initial_fen"],
            moves=moves,
            white=row["white"],
            black=row["black"],
            result=GameResult(row["result"]),
            event=row["event"],
            site=row["site"],
            played_at=row["played_at"],
            pgn=row["pgn"],
            lichess_id=row["lichess_id"],
            tags=_json_load(row["tags_json"], {}),
        )
        if render_pgn:
            game.pgn = codec.export_pgn(game)
        return game

    def has_game(self, game_id: str) -> bool:
        with self.engine.connect() as conn:
            row = conn.execute(
                select(t.games.c.id).where(t.games.c.id == game_id)
            ).first()
        return row is not None

    def iter_games(self, owner_user_id: Optional[str] = None, *, batch_size: int = 100, render_pgn: bool = False):
        """Hydrate a bounded page at a time; stable keysets avoid growing OFFSET scans."""
        if batch_size < 1 or batch_size > 100:
            raise ValueError("batch_size must be between 1 and 100")
        cursor = None
        while True:
            stmt = select(t.games).order_by(t.games.c.created_at.desc(), t.games.c.id.desc()).limit(batch_size)
            if owner_user_id is not None:
                stmt = stmt.where(t.games.c.owner_user_id == owner_user_id)
            if cursor is not None:
                created_at, game_id = cursor
                stmt = stmt.where(or_(t.games.c.created_at < created_at,
                                      and_(t.games.c.created_at == created_at, t.games.c.id < game_id)))
            with self.engine.connect() as conn:
                rows = conn.execute(stmt).mappings().all()
                if not rows:
                    return
                ids = [row["id"] for row in rows]
                notes = self._move_notes(conn, ids, explained=render_pgn)
            for row in rows:
                yield self._game_from_rows(row, notes[row["id"]], render_pgn=render_pgn)
            cursor = (rows[-1]["created_at"], rows[-1]["id"])

    def list_games(self, owner_user_id: Optional[str] = None) -> List[Game]:
        return list(self.iter_games(owner_user_id))

    def claim_or_verify_game(self, game_id: str, owner_user_id: str) -> bool:
        """Stamp ownership on an unowned game (first writer wins) and report whether
        the caller may access it. Returns ``False`` when the game is missing or owned
        by a *different* user — the caller treats that as not-found."""
        with self.engine.begin() as conn:
            conn.execute(
                update(t.games)
                .where(t.games.c.id == game_id, t.games.c.owner_user_id.is_(None))
                .values(owner_user_id=owner_user_id)
            )
            row = conn.execute(
                select(t.games.c.owner_user_id).where(t.games.c.id == game_id)
            ).mappings().first()
        return row is not None and row["owner_user_id"] == owner_user_id

    def count_analysis_snapshots(self) -> int:
        with self.engine.connect() as conn:
            return int(
                conn.execute(
                    select(func.count()).select_from(t.analysis_results)
                ).scalar_one()
            )

    def _trimable_analysis_select(self, keep_per_game: int):
        """Ids of analysis rows beyond the newest ``keep_per_game`` per game."""
        if keep_per_game < 1:
            raise ValueError("keep_per_game must be positive")
        ranked = select(
            t.analysis_results.c.id,
            func.row_number().over(partition_by=t.analysis_results.c.game_id,
                order_by=(t.analysis_results.c.analyzed_at.desc(), t.analysis_results.c.id.desc())).label("rank"),
        ).subquery()
        return select(ranked.c.id).where(ranked.c.rank > keep_per_game)

    def count_trimable_analyses(self, keep_per_game: int) -> int:
        with self.engine.connect() as conn:
            return int(conn.scalar(select(func.count()).select_from(self._trimable_analysis_select(keep_per_game).subquery())))

    def delete_trimable_analyses(self, keep_per_game: int) -> int:
        with self.engine.begin() as conn:
            result = conn.execute(delete(t.analysis_results).where(t.analysis_results.c.id.in_(self._trimable_analysis_select(keep_per_game))))
            return int(result.rowcount or 0)

    def save_analysis_result(self, result: AnalysisResult) -> None:
        with self.engine.begin() as conn:
            # Serialize with save_game's upsert before choosing the latest review.
            conn.scalar(select(t.games.c.id).where(t.games.c.id == result.game_id).with_for_update())
            self._save_analysis(conn, result)

    def _save_analysis(self, conn: Connection, result: AnalysisResult) -> None:
        _upsert(
            conn,
            t.analysis_results,
            {
                "id": self._analysis_result_id(result),
                "game_id": result.game_id,
                "analyzed_at": result.analyzed_at,
                "engine": result.engine,
                "depth": result.depth,
                "summary_json": _json_dump(result.summary),
                "critical_ply": ",".join(str(p) for p in result.critical_ply),
                "quality_json": _json_dump(result.quality) if result.quality else None,
                "move_results": codec.encode_analysis_moves(result.move_results),
            },
            conflict=[t.analysis_results.c.id],
            update_cols=(
                "analyzed_at", "engine", "depth", "summary_json", "critical_ply",
                "quality_json", "move_results",
            ),
        )
        # A slower request can finish after a newer review.
        ar = t.analysis_results
        same_game = ar.c.game_id == result.game_id
        latest = (select(ar.c.id).where(same_game).order_by(ar.c.analyzed_at.desc(), ar.c.id.desc())
                  .limit(1).correlate(None).scalar_subquery())
        conn.execute(delete(ar).where(same_game, ar.c.id != latest))

    def list_analyzed_games(
        self,
        owner_user_id: Optional[str] = None,
        *,
        limit: int = 50,
        cursor: Optional[tuple[datetime, str]] = None,
        lichess_id: Optional[str] = None,
    ) -> tuple[List[Dict[str, Any]], Optional[tuple]]:
        """One page of metadata for games with a saved analysis (latest per
        game), newest first — powers the Analyze "History" list. Analyses are
        owned transitively through their game, so scoping joins on
        ``games.owner_user_id``.

        D-05: fixed page size + stable keyset cursor on ``(analyzed_at,
        game_id)`` — equal timestamps page without gaps or repeats — and the
        latest-analysis aggregation is owner-scoped from the inside, so a big
        account never aggregates other owners' games first.

        D-03: the latest snapshot per game is picked by ROW_NUMBER over
        ``(analyzed_at DESC, id DESC)``. The old ``max(analyzed_at)`` join
        could not break a tie, so two snapshots written in the same instant
        both matched and the SAME game appeared twice in one page."""
        ar = t.analysis_results
        g = t.games
        ranked = select(
            ar.c.game_id.label("game_id"),
            ar.c.analyzed_at.label("analyzed_at"),
            ar.c.engine.label("engine"),
            ar.c.depth.label("depth"),
            ar.c.summary_json.label("summary_json"),
            g.c.white.label("white"),
            g.c.black.label("black"),
            g.c.result.label("result"),
            g.c.played_at.label("played_at"),
            g.c.lichess_id.label("lichess_id"),
            func.row_number()
            .over(
                partition_by=ar.c.game_id,
                order_by=(ar.c.analyzed_at.desc(), ar.c.id.desc()),
            )
            .label("rn"),
        ).select_from(ar.join(g, g.c.id == ar.c.game_id))
        # Owner-scoped aggregation: only this owner's games enter the "latest
        # per game" ranking (D-05).
        if owner_user_id is not None:
            ranked = ranked.where(g.c.owner_user_id == owner_user_id)
        if lichess_id is not None:
            ranked = ranked.where(g.c.lichess_id == lichess_id)
        ranked = ranked.subquery()
        stmt = select(ranked).where(ranked.c.rn == 1)
        stmt = stmt.order_by(ranked.c.analyzed_at.desc(), ranked.c.game_id.desc()).limit(
            max(1, min(int(limit), 200)) + 1
        )  # +1: detect a next page
        if cursor is not None:
            cursor_at, cursor_id = cursor
            stmt = stmt.where(
                (ranked.c.analyzed_at < cursor_at)
                | ((ranked.c.analyzed_at == cursor_at) & (ranked.c.game_id < cursor_id))
            )
        with self.engine.connect() as conn:
            rows = conn.execute(stmt).mappings().all()
        page_size = max(1, min(int(limit), 200))
        has_more = len(rows) > page_size
        rows = rows[:page_size]
        items = [
            {
                "game_id": row["game_id"],
                "analyzed_at": row["analyzed_at"],
                "engine": row["engine"],
                "depth": row["depth"],
                "summary": _json_load(row["summary_json"], {}),
                "white": row["white"],
                "black": row["black"],
                "result": row["result"],
                "played_at": row["played_at"],
                "lichess_id": row["lichess_id"],
            }
            for row in rows
        ]
        next_cursor = None
        if has_more and items:
            next_cursor = (items[-1]["analyzed_at"], items[-1]["game_id"])
        return items, next_cursor

    def load_latest_analysis_result(
        self, game_id: str, owner_user_id: Optional[str] = None
    ) -> Optional[AnalysisResult]:
        # Owner, summary, and self-contained move snapshot come from ONE SELECT,
        # including on PostgreSQL's default READ COMMITTED isolation level.
        stmt = select(t.analysis_results).where(t.analysis_results.c.game_id == game_id)
        if owner_user_id is not None:
            stmt = stmt.join(t.games, t.games.c.id == t.analysis_results.c.game_id).where(
                t.games.c.owner_user_id == owner_user_id
            )
        stmt = stmt.order_by(t.analysis_results.c.analyzed_at.desc(), t.analysis_results.c.id.desc()).limit(1)
        with self.engine.connect() as conn:
            row = conn.execute(stmt).mappings().first()
        if row is None:
            return None

        return self._analysis_from_row(row)

    def latest_analysis_meta(self, game_id: str, owner_user_id: str) -> Optional[Dict[str, Any]]:
        """The engine, depth and Maia coverage of this owner's latest readable
        analysis of a game, or None. One row from the latest-analysis index; the
        move snapshot itself is not read, only whether it is there."""
        ar = t.analysis_results
        stmt = (
            select(ar.c.engine, ar.c.depth, ar.c.quality_json, ar.c.analyzed_at,
                   ar.c.move_results.is_not(None).label("has_moves"))
            .join(t.games, t.games.c.id == ar.c.game_id)
            .where(ar.c.game_id == game_id, t.games.c.owner_user_id == owner_user_id)
            .order_by(ar.c.analyzed_at.desc(), ar.c.id.desc())
            .limit(1)
        )
        with self.engine.connect() as conn:
            row = conn.execute(stmt).mappings().first()
        if row is None or not row["has_moves"]:
            return None
        quality = _json_load(row["quality_json"], None) or {}
        return {
            "engine": row["engine"],
            "depth": row["depth"],
            "maia": bool((quality.get("maia") or {}).get("available")),
            "analyzed_at": row["analyzed_at"],
        }

    def analyzed_mainline(self, game_id: str, owner_user_id: str) -> Optional[tuple[str, List[str]]]:
        """``(initial_fen, mainline UCIs)`` of this owner's game when it has a saved
        analysis, else None. One row; the moves and evaluations are not loaded."""
        g = t.games
        has_analysis = select(t.analysis_results.c.id).where(
            t.analysis_results.c.game_id == g.c.id
        ).exists()
        with self.engine.connect() as conn:
            row = conn.execute(
                select(g.c.initial_fen, g.c.uci_blob).where(
                    g.c.id == game_id, g.c.owner_user_id == owner_user_id, has_analysis,
                )
            ).mappings().first()
        if row is None:
            return None
        return row["initial_fen"], list(codec.decode_uci_sequence(row["uci_blob"]))

    def load_analysis_save(self, game_id: str, save_id: str) -> Optional[AnalysisResult]:
        with self.engine.connect() as conn:
            row = conn.execute(select(t.analysis_results).where(
                t.analysis_results.c.id == self.analysis_save_id(game_id, save_id)
            )).mappings().first()
        return self._analysis_from_row(row) if row is not None else None

    def has_analysis_save(self, game_id: str, save_id: str, owner_user_id: str) -> bool:
        with self.engine.connect() as conn:
            return conn.scalar(select(t.analysis_results.c.id).join(
                t.games, t.games.c.id == t.analysis_results.c.game_id
            ).where(
                t.analysis_results.c.id == self.analysis_save_id(game_id, save_id),
                t.games.c.owner_user_id == owner_user_id,
            )) is not None

    def delete_analyzed_game(self, game_id: str, owner_user_id: str) -> int:
        """Drop one of this owner's analyzed games: its PGN and every saved review,
        so nothing of it stays in the database. Returns how many reviews went; 0 when
        the game is not theirs or was never analyzed, and then nothing is deleted."""
        g, a = t.games, t.analysis_results
        with self.engine.begin() as conn:
            removed = conn.execute(delete(a).where(a.c.game_id.in_(
                select(g.c.id).where(g.c.id == game_id, g.c.owner_user_id == owner_user_id)
            ))).rowcount
            if removed:
                conn.execute(delete(g).where(g.c.id == game_id))
        return removed

    @staticmethod
    def _analysis_from_row(row) -> AnalysisResult:
        quality = _json_load(row["quality_json"], None)
        # A snapshot written before the current codec cannot be read: it is as
        # good as missing, and the run is analyzed again rather than failing.
        try:
            moves = codec.decode_analysis_moves(row["move_results"])
        except ValueError:
            moves = None
        if row["move_results"] is None or moves is None:
            quality = dict(quality or {}, move_snapshot_missing=True)
        return AnalysisResult(
            game_id=row["game_id"],
            analyzed_at=row["analyzed_at"],
            engine=row["engine"],
            depth=row["depth"],
            move_results=moves or [],
            summary=_json_load(row["summary_json"], {}),
            critical_ply=_parse_critical_ply(row["critical_ply"]),
            quality=quality,
        )

    def _analysis_result_id(self, result: AnalysisResult) -> str:
        if result.save_id:
            return self.analysis_save_id(result.game_id, result.save_id)
        payload = {
            "game_id": result.game_id,
            "analyzed_at": result.analyzed_at.isoformat(),
            "engine": result.engine,
            "depth": result.depth,
        }
        digest = sha256(_json_dump(payload).encode("utf-8")).hexdigest()[:32]
        return "analysis:{0}".format(digest)

    @staticmethod
    def analysis_save_id(game_id: str, save_id: str) -> str:
        digest = sha256(_json_dump([game_id, save_id]).encode("utf-8")).hexdigest()
        return "analysis-save:{0}".format(digest)

    def existing_move_signature_ids(
        self, owner_user_id: Optional[str], signatures: Iterable[str]
    ) -> Dict[str, str]:
        """Fetch only the requested import identities in one indexed lookup."""
        by_digest = {codec.move_signature_digest(sig): sig for sig in signatures if sig}
        if not by_digest:
            return {}
        stmt = select(t.games.c.id, t.games.c.move_signature).where(
            t.games.c.move_signature.in_(sorted(by_digest))
        )
        if owner_user_id is not None:
            stmt = stmt.where(t.games.c.owner_user_id == owner_user_id)
        with self.engine.connect() as conn:
            rows = conn.execute(stmt).all()
        found: Dict[str, str] = {}
        for game_id, digest in rows:
            # Keep the first game id seen for a signature.
            found.setdefault(by_digest[bytes(digest)], game_id)
        return found
