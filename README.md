# PrepForge Chess

Build your opening repertoire. Rehearse it. Check what happened over the board.

[Open PrepForge](https://prepforge-w0c5.onrender.com) · [Getting started](docs/getting-started.md) · [Documentation](docs/README.md) · [繁體中文](docs/README.zh-TW.md)

[![CI](https://github.com/unloke/prepforge/actions/workflows/ci.yml/badge.svg)](https://github.com/unloke/prepforge/actions/workflows/ci.yml)
[![License: AGPL-3.0-or-later](https://img.shields.io/badge/license-AGPL--3.0--or--later-blue)](LICENSE)

![Repertoire workspace with activity, discussions and a route ornament](docs/assets/repertoire-desktop.png)

PrepForge is a chess preparation app that connects opening study, spaced repetition
and game review. Keep your lines in a repertoire, practice the moves you need to
remember, then compare your Lichess games with what you prepared.

Stockfish evaluates positions on your device. Maia3 estimates human move choices
at a selected playing strength. Both run in the browser.

## Prepare, play, review

### Build a repertoire

Create lines on the board or import a PGN. Study chapters that connect to the tree are merged. PrepForge lists any chapters left out. Edit branches, choose a mainline and
add comments and board annotations. Compare Masters and Players data in Explorer,
or consult the engine. Generate grows the main line to the move
you drag it to, then answers the other replies: the more often one is played, the
deeper its branch. Stop keeps the moves found so far. It uses the rating and search depth from Settings. In Coverage, choose **Whole repertoire** or
**Current branch** and preview replies. **Add & practice** saves the selected
replies and drills just those moves.
Branch choices float over the move tree. Deleted moves disappear immediately;
the compact Undo control restores the branch without shifting the workspace.
Click the route map beside the repertoire color to open Atlas. Choose the whole
repertoire or current position to explore its branching route map, Preparation
index and five-part radar: Replies, Reach, Depth, Consistency and Ease. Opening
completion bounds the preparation score; personal training appears separately as Imprint.
Start branch practice from Atlas or from a move's **Train this branch** action.

![Repertoire atlas with the current tree's branching routes](docs/assets/repertoire-atlas.png)

### Remember your moves

Train with an FSRS spaced repetition schedule. The Due queue brings together
moves to review; Rehearse runs every move of one repertoire through the same queue
and resumes where you stopped; Practice lets you play
against Maia, Lichess Explorer or your own repertoire. Use hints, retry mistakes
or turn on timed Blitz training.
The default queue grows from 12 to 30 targets as reviews accumulate.
Likely lines get priority for new moves. The same move from the same
position shares one personal review schedule across all repertoires and
appears once in a mixed queue.
Due moves run in repertoire order, keeping shared opening context between lines.
Answers advance locally while progress saves in the background.
Random positions require a Stockfish evaluation between −1.5 and +1.5, with no forced mate.
Practice supports promotion choices and premoves while the opponent thinks.
It resumes book play after transpositions and automatically takes a draw on threefold repetition or the fifty-move rule.
Once the Lichess book runs out, Maia takes over without a network lookup on
every move. Analyze game starts the full review automatically.
Click an empty square to cancel a premove and clear your board annotations.

### Check your games

Games compares Lichess play with your repertoire and separates forgotten
preparation, opponent novelties and positions you have not covered. Jump to the
deviation on the board timeline or open the game in Analyze. Hotspots groups
repeated missed repertoire moves and opponent deviations by source account.
Games, Analyze and mixed training use your active repertoires and those
shared directly or through a team. Transpositions count, and Retry accepts
every enabled reply for your colour at the same position. Public links do
not join this set. Your training history stays personal.
Reopening Games rematches cached games against current preparation. Selections with external names or partial results are fetched again. Hotspots counts unfinished games as occurrences but excludes them from scores. Analyze from Games or Scout opens a saved review or starts one.
For linked accounts, playing a prepared move earns a Good review at the game's
finish time if it is newer than your last review. A missed move goes back into practice.
Games with no valid finish time are shown without automatic grading.
If no repertoire matches, select a position and use **Create repertoire** to
open a new tree at that point.

### Analyze a position in context

Paste a PGN, open a .pgn file, or load a recent Lichess or practice game: the game
is reviewed as soon as it opens. Paste up to 20 games together. The first
playable game stays on screen while the others run in order. The picker
shows each result and flags invalid games. Keep the tab open until the batch finishes. With a guest or registered session, PrepForge saves the PGN and the browser's move grades on the server. Signing up keeps your guest archive.
Imports use the Lichess game ID when available. Other games are identified by the starting position, headers and annotated moves. The review shows move classifications,
the evaluation graph and turning points. Expand Game Report for player accuracy
and phase statistics. Errors appear in move order on White and Black tracks,
using chess annotations (?!, ?, ??). Hover to preview a position and its loss; click
to select it, or tap on a phone. Nearby key moments and Retry positions replay the
intervening moves at the same pace as Train. Retry starts at the next mistake or
missed preparation ahead, hides the answer, accepts your own repertoire moves and
advances automatically. Move between Coach references or Engine moves to preview
consecutive positions without returning to the game between them. In Game Report,
use **+ Repertoire** on the prep departure row to save the line up to that move.

### Prepare for an opponent

Scout reads a player's Lichess games, filters by colour and time control, and
surfaces opening lines to investigate. Select a first move to filter the lines.
Plan rows distinguish observed game shares from model estimates conditional on your moves.
Inspect a line on the board, analyze it or add it to a
repertoire. Deep scan checks games for engine-detected mistakes and refutations.

### Share your preparation

Share a repertoire with people or teams using View only, Can copy or Can edit
roles. Public links allow viewing or copying, depending on the owner's setting.
Personal training progress belongs to the player.
More → Collaborate contains Activity, Discuss position and Share.
Activity shows authors, recent edits and unread move markers. Owners can restore
a recorded tree edit when it does not conflict with later work. Position
discussions follow transpositions, remain after a line is deleted, and can be
resolved or attached to another position. Notes and names stay in their dialog
when saving fails.

![Discussion anchored to a repertoire position](docs/assets/repertoire-discussion.png)

<details>
<summary>Training and mobile screenshots</summary>

![Training home with the review queue, rehearsal and practice modes](docs/assets/train-desktop.png)

![Continuous training with the current line's move count](docs/assets/train-session.png)

<img src="docs/assets/repertoire-mobile.png" alt="Repertoire workspace on a narrow mobile viewport" width="300">

</details>

Screenshots use demonstration data in the current app. See [capture details](docs/assets/README.md).

## Run locally

Use Python 3.11, Node.js 22 and [uv](https://docs.astral.sh/uv/).
From a checkout of this repository:

```sh
uv sync --python 3.11 --extra server --extra dev
npm ci
npm run build
uv run alembic upgrade head
uv run uvicorn prepforge_chess.api.main:app --reload
```

Open [localhost:8000](http://127.0.0.1:8000). Development API documentation is at
[/docs](http://127.0.0.1:8000/docs). SQLite is the local default; migrations create
the schema. Rebuild after changing `web-src/`.

Maia3 needs separately hosted model weights. Configure `PREPFORGE_MAIA3_ASSET_BASE`
using [.env.example](.env.example) and the [engine setup guide](docs/DEPLOYMENT.md#hugging-face-asset-pin-required-in-production).
The first engine use downloads browser assets; available memory and browser
support affect which engine profile can run. Engine pages need cross-origin
isolation, which the app's server supplies.

## Inside the app

| Component | Runs on | Role |
| --- | --- | --- |
| JavaScript SPA, built with Vite | Browser | Board, repertoire editor and workspaces |
| Stockfish (WASM) | Browser | Position evaluation and candidate lines |
| Maia3 (ONNX) | Browser | Human move predictions and practice opponent |
| FastAPI | Server | Accounts, validation and storage of browser grades, sharing and sync |
| PostgreSQL / SQLite | Server | Repertoires, games, analyses and training progress |

Engine search and model inference run on the client. Accounts and saved work use
the API and database. Lichess provides game and Explorer data, and model weights
are fetched separately.

## Documentation and development

- [Getting started](docs/getting-started.md): your first repertoire, review session and game check.
- [Development](docs/development.md): setup, validation commands, source map and storage design.
- [Deployment](docs/DEPLOYMENT.md): Docker, production configuration, model hosting and operations.
- [Technical documentation](docs/README.md#implementation): engines, Scout ranking, persistence and ownership.

For bug reports and feature requests, [open an issue](https://github.com/unloke/prepforge/issues).
Include the workspace, steps to reproduce, expected result and browser; remove
private games or account details from attachments. For code changes, run the
[checks for the area you changed](docs/development.md#validation).

## License and credits

PrepForge Chess is licensed under [AGPL-3.0-or-later](LICENSE).
It uses [Stockfish](https://github.com/official-stockfish/Stockfish),
[Maia](https://www.maiachess.com/), [Lichess](https://lichess.org/),
[chess.js](https://github.com/jhlywa/chess.js),
[cozy-chess](https://github.com/analog-hors/cozy-chess) and
[FSRS](https://github.com/open-spaced-repetition/py-fsrs).
See [third-party notices](THIRD_PARTY_NOTICES.md) for the code it adapts and the licenses it bundles.
