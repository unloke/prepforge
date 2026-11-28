// Bundle-size regression gate. Run after `npm run build` (CI's `js` job).
//
// The deploy build is served from Render's free tier with no CDN,
// so the main entry chunk's size directly sets first-load cost. This fails the
// build if the main `assets/index-*.js` grows past a budget, catching an
// accidental heavy import before it ships. Raise LIMITS intentionally (with the
// reason) when a real feature legitimately grows a bundle.
//
// Measured baseline at origin/main 43383b2 (2026-09-18): main index 252.9 KiB
// raw / 80.3 KiB gzip and stylesheet 113.3 KiB raw / 21.1 KiB gzip. The
// Source Composer brought the latest main baseline to 290,886 B JS / 129,655 B
// CSS. Workspace routing, CSRF keepalive, skip-link, status semantics, and
// coarse/mobile accessibility guards intentionally add ~3.0 KiB JS and 0.5 KiB
// CSS. These ceilings cover that reviewed delta while retaining a narrow gate;
// gzip remains independently capped at 95,000 B. The desktop-workspace follow-up
// (Build-tab Maia idle pre-warm + one-rAF Generate feedback yield) adds ~0.2 KiB
// raw to the main chunk; gzip is unchanged. The study-workspace integration
// (viewport-height board sizing + max-content board column + sidebar Train
// coach + inline topbar status slot) adds ~0.4 KiB JS and ~1.3 KiB CSS raw;
// gzip stays within the existing caps. The roving-focus keyboard navigation
// (a11y, 2026-09) adds ~1.1 KiB raw: the roving tabindex walker in BoardController
// plus the orientation-aware arrow geometry module (web-src/board-navigation.js);
// gzip grows well under its cap. This is INTENTIONAL a11y growth, not a loosened
// gate — origin/main's baseline already sat at the previous 297,000 B ceiling,
// so a real feature cannot fit without headroom. The prototype design-system
// integration (2026-09-27: ink-blue token palette, 60px icon rail with 204px
// overlay, mobile bottom tab bar + More sheet, top-bar view titles) adds
// ~0.04 KiB JS raw (view-title map + sheet wiring) and ~3.8 KiB CSS raw (rail /
// tabbar / sheet primitives + the token layer). Ceilings move by exactly that
// reviewed delta; gzip stays within its existing cap. The ui-v2 page internals
// (2026-09-27: Library table + filter bar + preview, Repertoire workspace,
// Train up-next, Games focus board, Scout colour tabs, Analyze eval bar, Teams
// detail sheet, Settings section nav) add ~4.6 KiB CSS raw — measured
// 157,912 → 162,742 B of the built index-*.css against origin/main b521bff —
// and ~0.6 KiB JS raw of eager view glue (the page renderers themselves stay
// in lazy chunks); gzip stays within its caps.
// The 2026-09-30 UX walkthrough adds sign-in/resume state, isolated Explorer
// previews, Build loading guards and Analyze/Train integration. The production
// main chunk is now ~319.4 KB raw / 99.3 KB gzip; allow only 320 KB / 100 KB.
// Keep worker and CSS budgets unchanged; this accounts for the reviewed UX delta.
// The 2026-10-01 walkthrough fixes (repertoire color select, Explorer failure
// reasons, sign-in modal guards, hint retention, Games move labels, Scout
// source reset, Teams sign-in CTA) grow the main chunk 319,444 → 322,032 B
// raw and 99,236 → 100,208 B gzip; allow 323 KB / 101 KB.
// The round-2 walkthrough fixes (Smart-queue session memo across reloads,
// guest Train/Teams/Games states, Lichess link chip) add ~1.2 KB raw;
// allow 325 KB / 101 KB.
// The product walkthrough follow-up adds bounded Scout batches, explicit Maia
// practice selection, Games auto-check and lifecycle ownership guards. The
// reviewed entry is ~326 KB raw / 102 KB gzip; retain a narrow 327/102 KB cap.
// The 2026-10-02 Analyze round (engine-line board preview with step/exit,
// typed-square board keyboard input) grows the entry 326,398 → 330,835 B raw
// and 101,991 → 103,208 B gzip; allow 332/104 KB.
// The 2026-10-04 Analyze round (board arrows, move grades, brilliant assessment,
// inset eval-chart plot) grows the entry 330,835 → 333,0xx B raw; allow 335/106 KB.
import { readdirSync, statSync, readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath, URL } from "node:url";

const ASSETS_DIR = fileURLToPath(
  new URL("../src/prepforge_chess/web/static/assets", import.meta.url),
);

// Per-chunk budgets. Keyed by the chunk's stable prefix (Vite appends a content
// hash). maxGzipBytes is checked only when set (main app chunk today).
const LIMITS = [
  {
    prefix: "index-",
    suffix: ".js",
    // 2026-10-06 Analyze round: coach sanity gates + only-move Great route, line-arrow echo,
    // screen_depth on saves. The two-tier pass itself is a lazy chunk; the eager glue lands
    // the entry at ~342,380 B raw. Phone layout round: the second arrow head where one
    // arrow ends under a longer one lands it at 343,170 B raw.
    // 2026-10-06 Train split: sessions, practice games and Feeling Lucky move to the lazy
    // train-session chunk; the entry drops to ~293,000 B raw / ~92,300 B gzip.
    // Build and Analyze split: the repertoire editor and the Analyze runs/coach move to
    // lazy build-session / analyze-session chunks; the entry drops to ~243,800 B raw /
    // ~77,000 B gzip.
    // 2026-10-19 engine startup: the eager Stockfish provider now owns the shared wasm
    // download/compile and the device profile; the entry lands at ~258,800 B raw / ~83,300 B gzip.
    maxBytes: 262_000,
    maxGzipBytes: 85_000,
    label: "main app chunk",
  },
  { prefix: "maia3-worker-", suffix: ".js", maxBytes: 220_000, label: "maia3 worker chunk" },
  // The reviewed Games triage and Teams workspace styles bring the built sheet
  // to about 151 KiB; the prototype design-system integration (rail/tabbar/
  // sheet + token palette) adds ~3.8 KiB and the ui-v2 page internals add
  // ~4.8 KiB measured (157,912 → 162,742 B vs origin/main b521bff), so the
  // narrow ceiling moves to 163 KB.
  // 2026-10-26 phone redesign rounds 2/3 (browser-height phones: docking page
  // titles, board-screen peek sheets with a slim header and no tab bar, grouped
  // Settings lists, the Analyze peek, Library's head search and + sheet, the
  // Games dock's next step) grow the sheet 160,670 → 175,865 B against
  // origin/main f1a78ed4, after pruning ~2.1 KB of rules later phone blocks
  // overrode and the unused phone-kit chip/action-bar/row primitives. The
  // ceiling moves by exactly that 15,195 B delta; gzip ~33 KB.
  // 2026-11-02 neutral skeleton bars: rounded placeholders, shared pulse and
  // move-tree sizing bring the reviewed stylesheet to 178,578 B (+383 B
  // over the previous ceiling); retain a narrow 178,600 B cap.
  // 2026-11-05 Blitz seconds readout and the guest Build hint add ~275 B over
  // the 178,578 B reviewed sheet; the cap moves to 179,000 B for that delta.
  // 2026-11-05 QA round 3: invalid sign-in fields, the mainline's muted
  // opponent moves, the Explorer bar's last segment and Practice hiding the
  // Drill widgets bring it to 179,199 B; the cap moves to 179,300 B.
  // 2026-11-05 QA round 4: the rail foot, closing rail and disabled Teams
  // icon buttons bring it to 179,454 B; the cap moves to 179,500 B.
  // Shared interaction motion and visible-viewport sizing, minus the old
  // snapshot rules, plus aligned phone gutters and footer hit testing,
  // bring the sheet to 180,032 B. The Analyze-only in-flow footer fix brings
  // the current sheet to 180,227 B, without changing Build/Train positioning.
  // Motion, intrinsic popovers, source-picker containment, and Library keyboard focus.
  // The combined Teams, Games, Scout, and landscape sign-in fixes measure 181,542 B.
  // Build phone Coverage actions and wrapping engine PVs need a 178 KiB cap.
  // Mobile Repertoire layout, scrollable engine PVs, and board annotations
  // move the production stylesheet to 182,681 B. Multi-candidate selected
  // arrow rim/shadow and 4-colour SVG circle brushes bring it to 182,820 B.
  // 2026-11-28 laptop alignment pass: skeleton-to-content fade entrances
  // (Train outlook/due-next, Build tree), train-chip label transitions and the
  // Library single-row card head add intentional eager rules; trimming dead
  // duplicates (.btn.block, the redundant .lib-grid/search-field restatements,
  // the mobile toolbar gap the base now covers) offset most of it and the
  // sheet measures 183,046 B. The cap moves to 183,100 B.
  { prefix: "index-", suffix: ".css", maxBytes: 183_100, label: "main stylesheet" },
];

let files;
try {
  files = readdirSync(ASSETS_DIR);
} catch {
  console.error(`[bundle-size] assets dir not found: ${ASSETS_DIR}\nRun \`npm run build\` first.`);
  process.exit(1);
}

const failures = [];
for (const { prefix, suffix, maxBytes, maxGzipBytes, label } of LIMITS) {
  const matches = files.filter((f) => f.startsWith(prefix) && f.endsWith(suffix) && !f.endsWith(".map"));
  if (matches.length === 0) {
    failures.push(`missing chunk: ${prefix}*${suffix} (${label}) — build output incomplete?`);
    continue;
  }
  for (const name of matches) {
    const bytes = statSync(`${ASSETS_DIR}/${name}`).size;
    const gz = gzipSync(readFileSync(`${ASSETS_DIR}/${name}`)).length;
    const kib = (bytes / 1024).toFixed(1);
    const gzKib = (gz / 1024).toFixed(1);
    const rawOk = bytes <= maxBytes;
    const gzipOk = maxGzipBytes == null || gz <= maxGzipBytes;
    const status = rawOk && gzipOk ? "ok" : "FAIL";
    const rawBudgetKib = (maxBytes / 1024).toFixed(0);
    const budgetText =
      maxGzipBytes != null
        ? `budget raw ${rawBudgetKib} KiB / gz ${(maxGzipBytes / 1024).toFixed(0)} KiB`
        : `budget ${rawBudgetKib} KiB`;
    console.log(
      `[bundle-size] ${status}  ${name}  ${kib} KiB (gz ${gzKib})  ${budgetText}  — ${label}`,
    );
    if (!rawOk) {
      failures.push(
        `${name} is ${kib} KiB raw, over the ${rawBudgetKib} KiB raw budget for the ${label}.`,
      );
    }
    if (!gzipOk) {
      failures.push(
        `${name} is ${gzKib} KiB gzip, over the ${(maxGzipBytes / 1024).toFixed(0)} KiB gzip budget for the ${label}.`,
      );
    }
  }
}

if (failures.length > 0) {
  console.error("\n[bundle-size] budget exceeded:");
  for (const f of failures) console.error(`  - ${f}`);
  console.error(
    "\nIf this growth is intentional, raise the matching budget in scripts/check-bundle-size.mjs.",
  );
  process.exit(1);
}
console.log("[bundle-size] all chunks within budget.");
