# PrepForge Chess

[Open PrepForge](https://prepforge-w0c5.onrender.com) · [Project home](../README.md) · [繁體中文](README.zh-TW.md)

## Play

- [Quick start](getting-started.en.md) · [中文操作指南](getting-started.md)
- [Repertoire editor](assets/repertoire-desktop.png) · [Atlas](assets/repertoire-atlas.png) · [Training](assets/train-desktop.png) · [Game review](assets/game-review.png) · [Mobile](assets/repertoire-mobile.png)

## Develop

- [Local setup](development.md#local-setup) · [Hot reload](development.md#frontend-iteration) · [Validation](development.md#validation) · [Source map](development.md#source-map)
- [Deployment](DEPLOYMENT.md) · [Model hosting](DEPLOYMENT.md#hugging-face-asset-pin-required-in-production) · [Backups](DEPLOYMENT.md#database-backups)
- [Screenshot sources](assets/README.md) · [CI](../.github/workflows/ci.yml) · [Report an issue](https://github.com/unloke/prepforge/issues)

## Implementation

| Area | Reference |
| --- | --- |
| Repertoires | [Edits, discussions and Atlas](repertoire-collaboration.md) |
| Training | [Scheduling and practice](training-flow.md) · [Game identity and grading](compare-identity-boundary.md) |
| Analysis | [Browser engines](browser-engine-migration.md) · [Scout ranking](scout-production-ranking.md) |
| Storage | [Snapshots, transactions and sync](backend-consistency.md) |

Keep the two introductions, guides and [screenshots](assets/README.md) aligned with shipped workflows.
Older [audits](https://github.com/unloke/prepforge/tree/history/docs/archive) and [Atlas research](https://github.com/unloke/prepforge/tree/archive/pre-cleanup-pr-307/research/atlas-quality) describe earlier versions.
