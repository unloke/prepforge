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

Owner feedback 2026-12-05: current move nearly invisible (fixed); highlight must adapt to the user's picks and stay distinct from the board's last-move colour; phone Analyze too tool-like, eval bar was only text; serif should be used where it fits, not confined to Atlas; buttons should be designed like the key-move control, not box + text; engine switch sizing, engine off must remove the eval bar, smoother load.

## Direction contract

THESIS: A score sheet has two inks: the printed form and the player's own pen. The app separates them the same way everywhere: what you wrote or own (your moves, repertoires, notes, the action you take) is ballpoint ink; what the system prints (engine, opponents, labels, stats) is form print. Refuses the graphite dashboard of filled cards with one SaaS-blue accent.

OWN-WORLD: Paper (light) and carbon (dark) grounds; surfaces separated by printed form rules, never filled boxes; form-print graphite for labels and data; ballpoint blue (deep, violet-leaning) only for the player's own content, selection and the one primary action. The current move or row is `--here`: the accent's hue one clear step off the panel, its ink at 7:1, fitted by ui-tints.js to whatever accent, surface and theme the player picked. The board's last-move wash is a separate, fitted hue kept away from the accent and both squares. Board squares tinted from the same paper/form pair.

TYPE: Geist for interface and small figures (tabular). Source Serif is the voice: page titles, names (repertoire, player, team), headlines, the Coach's sentences, the words of an action, the one big figure of a report. Text is short enough never to be cut; nothing is underlined under a pointer, and a hover adds no sentence.

CONTROLS: Each action is drawn for its own job and place, never a filled box with a word in it: the Library's round is a line with an arrow at its end, a training round is a disc whose ring is what is left, a download is a word its progress underlines, a name is written on a line and sent with an arrow, a new member or shared repertoire is the empty place it will fill. Their widths differ. A repeated plain action is a tool (`.btn.tool`): a two-ink glyph that acts out its job under the pointer, its name in a tip, or standing under it where there is no hover. A choice met rarely, or a way out of an error, stays a word. No border, no shadow. A segmented control marks the chosen option with `--here`. One on/off is a switch, everywhere.

EMPTY AND LARGE: An empty screen holds something real to use (a board to play from, the next positions, the lines of a shared repertoire). A first screen is an interactive piece about the page's idea, not a demo of its controls: Teams has five cursors marking up your position (each mark is drawn first and coloured after, and ends as one of the board's own; your right button draws and takes back marks with the same wire), Games is a famous game on a reel you drag through time, Scout stands every likely reply on the board at once, Library and Repertoire share one start, the openings as boughs from the board's edge, Train lets the pieces fade until you touch them. Train's home stands on the page: its two panes are its title, and the disc, what the round holds and who you play share the same columns. An account's data is unknown until read: loading, never this screen. A repertoire can hold thousands of moves, so Atlas leads with its pentagon and names a few main lines; it never draws the tree.

EVAL: The eval bar is the live engine's: it appears and leaves with the engine, fades rather than pops, and never moves the board (its slot is kept). Desktop: the vertical rail beside the board. Phone: a horizontal bar in a fixed evaluation zone under the game graph, figure on the leading side.

STORY: The player sees the position and, in ink, what is theirs; one next action per surface, details revealed on focus.

FIRST VIEWPORT: Rail at left; board fixed at one scale and baseline on every board view; right sheet with a title row, the working list, position data. Report pages (Games, Scout, Teams, Settings): one title row with its toolbar, then a lead line naming the single next decision, then ruled lists.

FORM: Score sheet, grounded candidate 3 of 7, seed:81d69a5606460593. Signature interaction: ink is yours: every move or line the player owns renders in ballpoint ink, and the board overlays (arrows, marks) travel with the pieces when the position changes. Raises: destructive actions isolated by space (from developer console); each insight leads with the single next decision (from terminal wayfinding); metadata only on focus (from title-card wall); ECO code as each opening's quiet catalog key (from catalog sleeve); every board same scale and baseline (from botanical folio); eval deltas in one tabular notation (from exposure record).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
