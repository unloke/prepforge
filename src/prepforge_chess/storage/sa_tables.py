"""Domain schema as SQLAlchemy Core tables.

Compact persistent representation:
* games store ``initial_fen`` + ``uci_blob``; PGN/SAN/FEN sequences are derived;
* moves hold only per-ply annotations that cannot be rebuilt from the UCI blob;
* positions is a full-position catalog keyed by ``codec.pack_position`` — the
  lossless binary form of the 6-field FEN (unique); never a short hash;
* engine_evaluations key on ``fingerprint`` alone — the 32-byte digest of
  position, engine, search limits and result (unset limits stored as
  ``codec.UNSET_SEARCH_LIMIT``). Rows are immutable snapshots: a different
  result is always a different row and no snapshot is ever overwritten;
* opening nodes store arriving UCI and reconstruct FEN by walking the tree.
"""
from __future__ import annotations

from sqlalchemy import (
    CheckConstraint,
    Column,
    Float,
    ForeignKey,
    Index,
    Integer,
    LargeBinary,
    PrimaryKeyConstraint,
    Table,
    Text,
    UniqueConstraint,
)

from datetime import datetime, timezone
import uuid
from sqlalchemy import Boolean, String, Enum as SAEnum, MetaData
from prepforge_chess.storage.types import Plan, TeamRole
from prepforge_chess.storage.datetime_type import UTCDateTime

metadata = MetaData()


def _uuid():
    return uuid.uuid4().hex


def _now():
    return datetime.now(timezone.utc)


users = Table(
    'users', metadata,
    Column('id', String(length=32), primary_key=True, default=_uuid),
    Column('email', String(length=320), nullable=False),
    Column('password_hash', String(length=255)),
    Column('plan', SAEnum(Plan, native_enum=False, length=16), nullable=False, default=Plan.free),
    Column('display_name', String(length=120)),
    Column('stripe_customer_id', String(length=64)),
    Column('created_at', UTCDateTime(), nullable=False, default=_now),
    Column('updated_at', UTCDateTime(), nullable=False, default=_now, onupdate=_now),
    Index('ix_users_email', 'email', unique=True),
    Index('ix_users_stripe_customer_id', 'stripe_customer_id'),
)

linked_accounts = Table(
    'linked_accounts', metadata,
    Column('id', String(length=32), primary_key=True, default=_uuid),
    Column('user_id', String(length=32), ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
    Column('provider', String(length=32), nullable=False),
    Column('provider_user_id', String(length=120), nullable=False),
    Column('encrypted_token', String(length=2048)),
    Column('is_primary', Boolean(), nullable=False, default=True),
    Column('created_at', UTCDateTime(), nullable=False, default=_now),
    UniqueConstraint('provider', 'provider_user_id', name='uq_provider_identity'),
    UniqueConstraint('user_id', 'provider', 'provider_user_id', name='uq_user_provider_identity'),
)

teams = Table(
    'teams', metadata,
    Column('id', String(length=32), primary_key=True, default=_uuid),
    Column('name', String(length=120), nullable=False),
    Column('owner_user_id', String(length=32), ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
    Column('kind', String(length=16), nullable=False, default='team'),
    Column('created_at', UTCDateTime(), nullable=False, default=_now),
    Index('ix_teams_owner_user_id', 'owner_user_id'),
)

team_members = Table(
    'team_members', metadata,
    Column('id', String(length=32), primary_key=True, default=_uuid),
    Column('team_id', String(length=32), ForeignKey('teams.id', ondelete='CASCADE'), nullable=False),
    Column('user_id', String(length=32), ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
    Column('role', SAEnum(TeamRole, native_enum=False, length=16), nullable=False, default=TeamRole.member),
    Column('created_at', UTCDateTime(), nullable=False, default=_now),
    UniqueConstraint('team_id', 'user_id', name='uq_team_member'),
    Index('ix_team_members_user_id', 'user_id'),
)

team_invites = Table(
    'team_invites', metadata,
    Column('id', String(length=32), primary_key=True, default=_uuid),
    Column('team_id', String(length=32), ForeignKey('teams.id', ondelete='CASCADE'), nullable=False),
    Column('code_hash', String(length=64), nullable=False),
    Column('encrypted_code', String(length=512), nullable=False),
    Column('created_by_user_id', String(length=32), ForeignKey('users.id', ondelete='SET NULL')),
    Column('expires_at', UTCDateTime()),
    Column('created_at', UTCDateTime(), nullable=False, default=_now),
    Index('ix_team_invites_code_hash', 'code_hash', unique=True),
    Index('ix_team_invites_team_id', 'team_id', unique=True),
)

user_settings = Table(
    'user_settings', metadata,
    Column('user_id', String(length=32), ForeignKey('users.id', ondelete='CASCADE', name='fk_user_settings_user_id'), primary_key=True),
    Column('key', String(length=120), primary_key=True),
    Column('value_json', Text(), nullable=False, default='null'),
    Column('updated_at', UTCDateTime(), nullable=False, default=_now),
)

train_attempt_receipts = Table(
    'train_attempt_receipts', metadata,
    Column('session_id', String(length=64), primary_key=True),
    Column('attempt_uuid', String(length=64), primary_key=True),
    Column('node_id', String(length=64), nullable=False),
    Column('correct', Boolean(), nullable=False),
    Column('created_at', UTCDateTime(), nullable=False, default=_now),
    Index('ix_train_attempt_receipts_created_at', 'created_at'),
)

password_reset_tokens = Table(
    'password_reset_tokens', metadata,
    Column('id', String(length=32), primary_key=True, default=_uuid),
    Column('user_id', String(length=32), ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
    Column('token_hash', String(length=64), nullable=False),
    Column('created_at', UTCDateTime(), nullable=False, default=_now),
    Column('expires_at', UTCDateTime(), nullable=False),
    Column('used_at', UTCDateTime()),
    Index('ix_password_reset_tokens_token_hash', 'token_hash', unique=True),
    Index('ix_password_reset_tokens_user_id', 'user_id'),
)

stripe_events = Table(
    'stripe_events', metadata,
    Column('id', String(length=64), primary_key=True),
    Column('type', String(length=120), nullable=False),
    Column('processed_at', UTCDateTime(), nullable=False, default=_now),
)

auth_sessions = Table(
    'auth_sessions', metadata,
    Column('token_hash', String(length=64), primary_key=True),
    Column('user_id', String(length=32), ForeignKey('users.id', ondelete='CASCADE'), nullable=False),
    Column('created_at', UTCDateTime(), nullable=False, default=_now),
    Column('last_seen_at', UTCDateTime(), nullable=False, default=_now),
    Index('ix_auth_sessions_user_id', 'user_id'),
)

games = Table(
    "games",
    metadata,
    Column("id", Text, primary_key=True),
    Column("source", Text, nullable=False),
    Column("initial_fen", Text, nullable=False),
    Column("uci_blob", Text, nullable=False),
    # codec.stored_move_signature: SHA-256 of initial position + UCI sequence,
    # the import dedupe key.
    Column("move_signature", LargeBinary, nullable=False),
    Column("pgn", Text),
    Column("white", Text),
    Column("black", Text),
    Column("result", Text, nullable=False),
    Column("event", Text),
    Column("site", Text),
    Column("played_at", UTCDateTime()),
    Column("lichess_id", Text),
    Column("tags_json", Text, nullable=False),
    Column("owner_user_id", Text, ForeignKey("users.id", ondelete="CASCADE", name="fk_games_owner_user_id")),
    Column("created_at", UTCDateTime(), nullable=False),
    Column("updated_at", UTCDateTime(), nullable=False),
    Index("idx_games_owner_created", "owner_user_id", "created_at", "id"),
    Index("idx_games_owner_lichess", "owner_user_id", "lichess_id", unique=True),
    Index("idx_games_owner_signature", "owner_user_id", "move_signature", unique=True),
)

positions = Table(
    "positions",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("key", LargeBinary, nullable=False, unique=True),
)

engine_evaluations = Table(
    "engine_evaluations",
    metadata,
    Column("id", Integer, primary_key=True),
    Column("position_id", Integer, ForeignKey("positions.id"), nullable=False),
    Column("engine", Text, nullable=False),
    Column("depth", Integer, nullable=False),
    Column("nodes", Integer, nullable=False),
    Column("time_ms", Integer, nullable=False),
    Column("score_cp", Integer),
    Column("mate_in", Integer),
    Column("best_move_uci", Text),
    Column("pv", LargeBinary, nullable=False),
    Column("wdl_win", Integer),
    Column("wdl_draw", Integer),
    Column("wdl_loss", Integer),
    # Snapshot digest of identity + result (codec.evaluation_fingerprint), as a
    # 32-byte BLOB. It already commits to position, engine and every search
    # limit, so it is also the whole dedupe identity: a unique key repeating
    # those columns would store them a second time for nothing.
    Column("fingerprint", LargeBinary, nullable=False, unique=True),
)

moves = Table(
    "moves",
    metadata,
    Column("game_id", Text, ForeignKey("games.id", ondelete="CASCADE"), primary_key=True),
    Column("ply", Integer, primary_key=True),
    # The arriving move is games.uci_blob[ply-1]; only what cannot be rebuilt
    # from it is here.
    Column("engine_eval_before_id", Integer, ForeignKey("engine_evaluations.id")),
    Column("engine_eval_after_id", Integer, ForeignKey("engine_evaluations.id")),
    Column("best_move_uci", Text),
    Column("best_move_eval_id", Integer, ForeignKey("engine_evaluations.id")),
    Column("classification", Text, nullable=False),
    # Original / user-authored note only; the classifier writes its explanation
    # to generated_comment and rewrites it on every run (A-04).
    Column("comment", Text),
    Column("generated_comment", Text),
    Column("tags_json", Text),
    Column("source", Text, nullable=False),
)

analysis_results = Table(
    "analysis_results",
    metadata,
    Column("id", Text, primary_key=True),
    Column(
        "game_id",
        Text,
        ForeignKey("games.id", ondelete="CASCADE"),
        nullable=False,
    ),
    Column("analyzed_at", UTCDateTime(), nullable=False),
    Column("engine", Text, nullable=False),
    Column("depth", Integer),
    Column("summary_json", Text, nullable=False),
    Column("critical_ply", Text, nullable=False),
    # Search/model quality metadata for this run (A-05): target vs actual
    # depth, shallow spots, Maia status, algorithm versions.
    Column("quality_json", Text),
    # zlib-compressed JSON (codec.encode_analysis_moves), stored as raw bytes.
    Column("move_results", LargeBinary),
)
Index("idx_analysis_results_game_latest", analysis_results.c.game_id,
      analysis_results.c.analyzed_at.desc(), analysis_results.c.id.desc())

repertoires = Table(
    "repertoires",
    metadata,
    Column("id", Text, primary_key=True),
    Column("owner_user_id", Text, ForeignKey("users.id", ondelete="CASCADE", name="fk_repertoires_owner_user_id")),
    Column("name", Text, nullable=False),
    Column("color", Text, nullable=False),
    Column("root_fen", Text, nullable=False),
    Column("root_node_id", Text),
    Column("notes", Text),
    Column("tags_json", Text, nullable=False),
    Column("is_active", Integer, nullable=False),
    Column("created_at", UTCDateTime(), nullable=False),
    Column("updated_at", UTCDateTime(), nullable=False),
    Column("health_json", Text),
    # Mutation revision: bumped on every tree/metadata write, and the sequence
    # number of that write's ``repertoire_ops`` row.
    Column("revision", Integer, nullable=False, server_default="0"),
    # Public share-link governance (F-01). ``share_rev`` is mixed into the
    # token signature: rotating bumps it and kills every previously minted
    # link; ``share_enabled`` is the independent on/off switch.
    Column("share_rev", Integer, nullable=False, server_default="0"),
    Column("share_enabled", Integer, nullable=False, server_default="0"),
    Column("share_expires_at", UTCDateTime()),
    # What "anyone with the link" may do: 'view' or 'copy'. Editing needs a grant.
    Column("share_role", String(length=8), nullable=False, server_default="view"),
    Index("idx_repertoires_owner", "owner_user_id"),
)

# Who besides the owner may use a repertoire, and how: one row per team or person
# (exactly one of team_id / user_id). role is 'view' < 'copy' < 'edit'; a user's
# effective role is the highest of their own grant and their teams' grants.
repertoire_access = Table(
    "repertoire_access",
    metadata,
    Column("id", String(length=32), primary_key=True, default=_uuid),
    Column("repertoire_id", Text, ForeignKey("repertoires.id", ondelete="CASCADE"), nullable=False),
    Column("team_id", String(length=32), ForeignKey("teams.id", ondelete="CASCADE")),
    Column("user_id", String(length=32), ForeignKey("users.id", ondelete="CASCADE")),
    Column("role", String(length=8), nullable=False),
    Column("created_by", String(length=32), ForeignKey("users.id", ondelete="SET NULL")),
    Column("created_at", UTCDateTime(), nullable=False, default=_now),
    CheckConstraint("(team_id IS NULL) <> (user_id IS NULL)", name="ck_repertoire_access_one_target"),
    CheckConstraint("role IN ('view', 'copy', 'edit')", name="ck_repertoire_access_role"),
    UniqueConstraint("repertoire_id", "team_id", name="uq_repertoire_access_team"),
    UniqueConstraint("repertoire_id", "user_id", name="uq_repertoire_access_user"),
    Index("ix_repertoire_access_team_id", "team_id"),
    Index("ix_repertoire_access_user_id", "user_id"),
)

# One row per repertoire write, keyed by the revision it produced: who wrote it,
# from which client, what kind of edit, and which nodes it touched. Devices
# viewing the repertoire read it (``/api/build/changes``) to catch up without a
# reload. Only the recent tail is kept; an older ``since`` reloads the tree.
repertoire_ops = Table(
    "repertoire_ops",
    metadata,
    Column("repertoire_id", Text, ForeignKey("repertoires.id", ondelete="CASCADE"), primary_key=True),
    Column("revision", Integer, primary_key=True),
    Column("actor_user_id", Text, ForeignKey("users.id", ondelete="SET NULL", name="fk_repertoire_ops_actor_user_id")),
    Column("client_id", Text),
    Column("kind", Text, nullable=False),
    # {"nodes": [ids upserted], "removed": [ids deleted], "meta": bool, "reset": bool}
    Column("op_json", Text, nullable=False),
    Column("created_at", UTCDateTime(), nullable=False),
)

opening_nodes = Table(
    "opening_nodes",
    metadata,
    Column("id", Text, primary_key=True),
    Column(
        "repertoire_id",
        Text,
        ForeignKey("repertoires.id", ondelete="CASCADE"),
        nullable=False,
    ),
    Column("parent_id", Text, ForeignKey("opening_nodes.id", ondelete="CASCADE")),
    Column("uci", Text),
    Column("engine_evaluation_id", Integer, ForeignKey("engine_evaluations.id")),
    Column("maia_probability", Float),
    Column("is_mainline", Integer, nullable=False),
    Column("is_user_prepared_move", Integer, nullable=False),
    Column("is_enabled", Integer, nullable=False),
    Column("priority", Float, nullable=False),
    Column("comment", Text),
    Column("tags_json", Text),
    Column("arrows_json", Text),
    Column("circles_json", Text),
    Column("tactical_warning", Text),
    Column("strategic_idea", Text),
    Column("typical_plan", Text),
    Column("source", Text, nullable=False),
    # The ON DELETE CASCADE lookup (and the recursive walk) asks for parent_id
    # alone, which a (repertoire_id, parent_id) key can't seek on Postgres; the
    # tree reads ask for repertoire_id, whose index deduplicates to almost
    # nothing. Two single-column indexes are smaller than that composite.
    Index("idx_opening_nodes_parent", "parent_id"),
    Index("idx_opening_nodes_repertoire", "repertoire_id"),
)

# Position identity omits move counters and normalizes legal en-passant. No
# node FK: a conversation survives deletion or rearrangement of its move path.
position_threads = Table(
    "position_threads", metadata,
    Column("id", Text, primary_key=True),
    Column("repertoire_id", Text, ForeignKey("repertoires.id", ondelete="CASCADE"), nullable=False),
    Column("position_key", Text, nullable=False),
    Column("fen", Text, nullable=False),
    Column("created_by", Text, ForeignKey("users.id", ondelete="SET NULL")),
    Column("resolved", Integer, nullable=False, server_default="0"),
    Column("created_at", UTCDateTime(), nullable=False),
    UniqueConstraint("repertoire_id", "position_key", name="uq_position_threads_position"),
)

position_messages = Table(
    "position_messages", metadata,
    Column("id", Text, primary_key=True),
    Column("thread_id", Text, ForeignKey("position_threads.id", ondelete="CASCADE"), nullable=False),
    Column("author_id", Text, ForeignKey("users.id", ondelete="SET NULL")),
    Column("body", Text, nullable=False),
    Column("created_at", UTCDateTime(), nullable=False),
    Index("ix_position_messages_thread_id", "thread_id"),
)

training_sessions = Table(
    "training_sessions",
    metadata,
    Column("id", Text, primary_key=True),
    Column(
        "repertoire_id",
        Text,
        ForeignKey("repertoires.id", ondelete="CASCADE"),
        nullable=False,
    ),
    # Whose session: anyone with access to a repertoire trains it on their own.
    Column("owner_user_id", Text, ForeignKey("users.id", ondelete="CASCADE", name="fk_training_sessions_owner_user_id"), nullable=False),
    Column("mode", Text, nullable=False),
    # Smart queue scope: "all" repertoires, one "repertoire", or picked "targets".
    Column("scope", Text, nullable=False, server_default="repertoire"),
    Column("line_order_json", Text, nullable=False),
    Column("current_index", Integer, nullable=False),
    Column("current_node_id", Text, ForeignKey("opening_nodes.id")),
    Column("mistakes_json", Text, nullable=False),
    Column("mastered_nodes_json", Text, nullable=False),
    Column("seed", Integer),
    Column("state_version", Integer, nullable=False, server_default="0"),
    Column("created_at", UTCDateTime(), nullable=False),
    Column("updated_at", UTCDateTime(), nullable=False),
    Index(
        "idx_training_sessions_rep_owner_mode_updated",
        "repertoire_id",
        "owner_user_id",
        "mode",
        "updated_at",
    ),
    Index("idx_training_sessions_current_node", "current_node_id"),
)

training_progress = Table(
    "training_progress",
    metadata,
    Column("owner_user_id", Text, ForeignKey("users.id", ondelete="CASCADE", name="fk_training_progress_owner_user_id"), nullable=False),
    # Progress is identified by what it is progress on: one row per owner per
    # node. ``repertoire_id`` follows from the node but is kept because the
    # scoping reads filter on it.
    Column("repertoire_id", Text, ForeignKey("repertoires.id", ondelete="CASCADE"), nullable=False),
    Column("node_id", Text, ForeignKey("opening_nodes.id", ondelete="CASCADE"), nullable=False),
    Column("attempts", Integer, nullable=False),
    Column("correct_attempts", Integer, nullable=False),
    Column("last_reviewed_at", UTCDateTime()),
    Column("due_at", UTCDateTime()),
    # FSRS memory state (services/srs.py): 0 new, 1 learning, 2 review, 3 relearning.
    Column("state", Integer, nullable=False, server_default="0"),
    Column("step", Integer),
    Column("stability", Float),
    Column("difficulty", Float),
    Column("lapses", Integer, nullable=False, server_default="0"),
    # The node leads so deleting a node (a cascade lookup by ``node_id``, see
    # d4e6f8a0b2c3) seeks the primary key instead of scanning the table.
    PrimaryKeyConstraint("node_id", "owner_user_id"),
    # No due_at index: no query seeks on it (due counts reach these rows through
    # the node key), and as every review moves due_at, one would keep each
    # progress update from being heap-only and rewrite every index here.
    # Account export streams every row of one owner.
    Index("idx_training_progress_owner", "owner_user_id"),
)

# One row per graded Train answer: the history FSRS parameters are fitted from.
train_reviews = Table(
    "train_reviews",
    metadata,
    Column("id", Integer, primary_key=True, autoincrement=True),
    Column("owner_user_id", Text, ForeignKey("users.id", ondelete="CASCADE"), nullable=False),
    Column("node_id", Text, ForeignKey("opening_nodes.id", ondelete="CASCADE"), nullable=False),
    Column("rating", Integer, nullable=False),  # FSRS: 1 again, 2 hard, 3 good, 4 easy
    Column("reviewed_at", UTCDateTime(), nullable=False),
    Index("idx_train_reviews_node", "node_id"),
    Index("idx_train_reviews_owner", "owner_user_id"),
)
