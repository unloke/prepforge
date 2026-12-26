# Product screenshots

[Documentation](../README.md) · [Local setup](../development.md#local-setup)

Captured 2026-12-26 in Chromium using a local FastAPI server and an isolated
SQLite account. The account had a three-branch **Open games · White** repertoire,
a completed training run and a saved analysis. All dimensions are CSS pixels.

| Image | Viewport | State |
| --- | --- | --- |
| [Game review](game-review.png) | 1280 × 740 | White played 3.Bc4 and prepared 3.Bb5 |
| [Repertoire](repertoire-desktop.png) | 1280 × 820 | Current branch after 2.Nf3, one gap selected |
| [Mobile](repertoire-mobile.png) | 375 × 550 | Branch picker with browser controls simulated |
| [Atlas](repertoire-atlas.png) | 1280 × 820 | Whole repertoire, 11 moves and 3 routes |
| [Discuss position](repertoire-discussion.png) | 1280 × 740 | Unsent draft at 3.Bb5 |
| [Undo](repertoire-undo.png) | 1280 × 740 | Local deletion before restoring 3.Bb5 |
| [Train](train-desktop.png) | 1280 × 740 | Drill and Rehearse |
| [Due queue](train-session.png) | 1280 × 740 | First move of a six-move session |

## Refresh

1. Run `npm run build` and start the [local server](../development.md#local-setup) with a test database.
2. Keep the same repertoire, analysis and training history for both sides of a comparison. Use fixture identities only.
3. Capture the visible viewport at 1×. Leave app controls and status messages intact. Use the available height after browser controls.
4. Check both [English](../../README.md) and [Traditional Chinese](../README.zh-TW.md) pages. Commit the selected screenshots and update this table. Keep session files, databases and test logs local.
