---
version: 1
slug: "web-src-index-html"
primary_target: "web-src/index.html"
related_targets: []
---

# Surface brief: PrepForge app UI (all views, desktop and phone)

Scope: the whole app (Library, Repertoire, Analyze, Train, Games, Scout, Teams, Settings), desktop and phone. Mode: Operate.

Audience and job: club players preparing openings; long evening desk sessions, phone for Train and Analyze.

Constraints: PRODUCT.md; no standing explanations (AGENTS.md); Atlas keeps its own dossier look and is not extended; every shipped feature keeps a home.

Unresolved: Games/Scout insight presentation is the designer's call (owner delegated).

## Direction contract

THESIS: A score sheet has two inks: the printed form and the player's own pen. The app separates them the same way everywhere: what you wrote or own (your moves, repertoires, notes, the action you take) is ballpoint ink; what the system prints (engine, opponents, labels, stats) is form print. Refuses the graphite dashboard of filled cards with one SaaS-blue accent.

OWN-WORLD: Paper (light) and carbon (dark) grounds; surfaces separated by printed form rules, never filled boxes; form-print graphite for labels and data; ballpoint blue (deep, violet-leaning) only for the player's own content, selection and the one primary action; canary duplicate tint marks the current/selected row. Geist for everything, tabular figures; serif and dotted radar stay inside Atlas only. Board squares tinted from the same paper/form pair.

STORY: The player sees the position and, in ink, what is theirs; one next action per surface, details revealed on focus.

FIRST VIEWPORT: Rail at left; board fixed at one scale and baseline on every board view; right sheet with a title row, the working list, position data. Report pages (Games, Scout, Teams, Settings): one title row with its toolbar, then a lead line naming the single next decision, then ruled lists.

FORM: Score sheet, grounded candidate 3 of 7, seed:81d69a5606460593. Signature interaction: ink is yours: every move or line the player owns renders in ballpoint ink, and the board overlays (arrows, marks) travel with the pieces when the position changes. Raises: destructive actions isolated by space (from developer console); each insight leads with the single next decision (from terminal wayfinding); metadata only on focus (from title-card wall); ECO code as each opening's quiet catalog key (from catalog sleeve); every board same scale and baseline (from botanical folio); eval deltas in one tabular notation (from exposure record).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
