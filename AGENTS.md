# Agent Notes

Start from the current task, the code, and `docs/README.md`. Old plans, audits and reports
live on the `history` branch; they are not instructions. Recheck any dated claim against the code.

## Design Principles

- Production has users, and their repertoires, training and streaks are theirs: never drop,
  reset or rewrite existing data without the owner's word. That is a rule about data and the
  database (below). In code, change the format and delete the old path: no fallbacks, deprecated
  modes or compatibility shims beyond the one release a database change needs.
- Keep code small. Prefer deleting to adding; one implementation per concept.
- Measure the real cost before adding caches, caps or indexes, then pick the fastest design
  that stays simple.
- Tests pin present behavior. An old expected value is not a product requirement.

## Database changes

A deploy migrates while the previous release is still serving, and a rollback starts the previous
release on the new schema. Both have to work, so:

- A migration only adds: nullable columns or ones with a server default, tables, indexes. The
  code of the release before it must read and write the result.
- Dropping, renaming, retyping or tightening takes two releases: first stop using the old shape,
  then, one deploy later, a migration that removes it. The second one names the first.
- Back up right before a migration that removes or rewrites rows (Actions → PostgreSQL backup →
  Run workflow), and say in the PR what is lost if it is rolled back.
- Migrations import nothing from `core/` or `services/` that may change later: copy what they need.

## UI

- No standing explanations: no blurbs under headings, "How this works" sections, legends that
  restate a label, or "Ranked by …" captions. Remove any you find rather than rewording it.
- Allowed: short labels and titles, live data and status, errors with the action that fixes
  them, and first-use empty states.
- Extra detail goes in a `title` tooltip or an ⓘ popover. If a control needs a sentence, fix
  the control.
- Take review screenshots on an account with a branched repertoire, an analyzed game and a
  training run. Shoot before and after on the same data.

## Checks On This Windows Checkout

- JavaScript: `npm test`, `npm run lint:js`, `npm run build`, `npm run smoke:ui-v2` (build first).
- Python: `$env:PYTHONPATH = "src"; py -m pytest -q tests -p no:cacheprovider`. Application
  Control sometimes blocks the `cozy_chess` DLL; if a retry still fails, use WSL:

```sh
wsl -e bash -lc 'cd "/mnt/d/auto_art/PrepForge Chess" && PYTHONPATH=src ~/.venvs/prepforge/bin/python -m pytest -q tests -p no:cacheprovider'
```

- Real-API browser smokes (`tests/e2e/*.mjs`) expect the server on port 9876 with a new database: set
  `DATABASE_URL`, run `alembic upgrade head`, start uvicorn, then run the smoke with Node.
- Text files are UTF-8 without a BOM, some in Chinese. In PowerShell 5.1 read them with
  `Get-Content -Raw -Encoding UTF8`; mojibake usually means a wrong read, not a corrupt file.
