"""Production SaaS API (FastAPI).

This package serves identity, teams, and the domain API.

Local dev and the test suite run on SQLite; production runs on PostgreSQL by
setting ``DATABASE_URL``. Engines run in the browser; this service stores data,
enforces ownership, parses PGN and classifies moves from the browser's evaluations.
"""
