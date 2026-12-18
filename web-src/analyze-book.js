import { html } from "./html.js";
import { moveTokenHtml, plyOfFen, walkLine } from "./move-text.js";
import { bookRepFromTree } from "./analyze-book-tree.js";
import { positionKey } from "./board/move-motion.js";
// Analyze's repertoire cache and departure actions load with the view.
export function createBookActions({
  bookState, appState, analysisState, currentOwnerId, api, loadCoach, rememberHandoff, takeHandoff, postJson,
  setStatus, setStatusError, editRepertoire, analysisSelfSide, getBuildNode, isBuildReadOnly, localBoardInfo,
  onBuildBoardMove, setBuildEngineArrow,
}) {
async function ensureBookLoaded() {
  if (bookState.loaded) return;
  if (bookState.loading) return bookState.loading;
  const generation = bookState.generation;
  const owner = currentOwnerId();
  bookState.loading = (async () => {
    let reps = [];
    try {
      // One slim read of every active repertoire: the book needs each move's
      // place in the tree, not the Build payload.
      const payload = await api("/api/analyze/book");
      reps = (payload.repertoires || [])
        .filter((tree) => !appState.pendingRepDeletes.has(String(tree.id)))
        .map(bookRepFromTree)
        .filter(Boolean);
    } catch (_) {
      /* guest / fetch failure → no book; the banner simply stays hidden */
    }
    if (generation !== bookState.generation || owner !== currentOwnerId()) return;
    bookState.reps = reps;
    bookState.loaded = true;
    bookState.loading = null;
  })();
  return bookState.loading;
}

// Deepest full-prefix match of `ucis` across the loaded repertoires.
// Returns { rep, node, matched } for the best rep, or null when none loaded.
function bookMatch(ucis, reps) {
  let best = null;
  for (const rep of reps) {
    let cur = rep.rootId;
    let node = null;
    let matched = 0;
    for (const uci of ucis) {
      const child = rep.children.get(`${cur}|${uci}`);
      if (!child || child.is_enabled === false) break;
      node = child;
      cur = child.id;
      matched += 1;
    }
    if (!best || matched > best.matched) best = { rep, node, nodeId: cur, matched };
  }
  return best;
}

// The uci path from the analysis-tree root down to `node` (mainline or variation).
function analysisNodePath(node) {
  const path = [];
  for (let cur = node; cur && cur.parent; cur = cur.parent) path.push(cur.uci);
  return path.reverse();
}

// The book line names one move (the prep's or the opponent's novelty), played from
// the position before the departure: that word becomes a move link, and the
// repertoire's own name around it stays text even when it reads like a move.
function sanLinked(text, san, fen, uci) {
  const at = san && fen && uci ? text.lastIndexOf(san) : -1;
  if (at < 0) return text;
  const ply = plyOfFen(fen);
  const label = `${Math.floor(ply / 2) + 1}${ply % 2 ? "..." : "."}${san}`;
  return html`${text.slice(0, at)}${moveTokenHtml(fen, [uci], 0, san, { label })}${text.slice(at + san.length)}`;
}

function hideBookline() {
  const el = document.getElementById("coach-bookline");
  if (el) {
    el.hidden = true;
    el.innerHTML = "";
  }
}

// Called on every Analyze position change (via refreshAnalysisExplain). Async and
// best-effort: the first call kicks off the lazy load and re-renders when it lands.
//
// The departure note is part of the coach's CONVERSATION, not a status widget:
// while the line is in book, nothing is shown (the screen only carries what's
// useful right now); at the exact ply a move steps out of the book, the coach
// adds one sentence from the bookline phrase bank, with the single useful
// action (train the forgotten move / add the novelty in Build) as an inline
// chip at the end of the sentence, like a spoken link.
async function updateBookline() {
  const el = document.getElementById("coach-bookline");
  if (!el) return;
  if (!appState.signedIn) return hideBookline();
  const { buildBookline } = await loadCoach();
  const nodeId = analysisState.analysisCurrentNodeId || "root";
  await ensureBookLoaded();
  // Re-read after the await — the user may have navigated while the trees loaded.
  if ((analysisState.analysisCurrentNodeId || "root") !== nodeId) return;
  const side = analysisSelfSide();
  const tree = analysisState.analysisTree;
  const gameRoot = analysisState.analysis?.moves?.[0]?.fen_before || tree?.root?.fenAfter;
  const reps = (side ? bookState.reps.filter((rep) => rep.color === side) : bookState.reps)
    .filter((rep) => positionKey(rep.rootFen) === positionKey(gameRoot));
  if (!reps.length) return hideBookline();
  const node = tree && tree.byId.get(nodeId);
  if (!node || !node.parent) return hideBookline(); // root: nothing played yet
  const path = analysisNodePath(node);
  const cur = bookMatch(path, reps);
  // Still in book: the coach has nothing to flag, so it says nothing.
  if (cur && cur.matched === path.length) return hideBookline();
  // Out of book. Only speak at the departure ply: the PARENT was fully in book.
  // When the parent position sits in SEVERAL books, prefer the repertoire where
  // the mover is the player — forgetting your own prep outranks a novelty note.
  const prefix = path.slice(0, -1);
  const fullPrev = reps
    .map((rep) => {
      let walk = rep.rootId;
      for (const uci of prefix) {
        const child = rep.children.get(`${walk}|${uci}`);
        if (!child || child.is_enabled === false) return null;
        walk = child.id;
      }
      return { rep, nodeId: walk };
    })
    .filter(Boolean);
  if (!fullPrev.length) return hideBookline();
  const ownSide = fullPrev.filter((m) => node.side === m.rep.color);
  const tied = ownSide.length ? ownSide : fullPrev;
  const enabledKids = (m) => (m.rep.kids.get(m.nodeId) || []).filter((child) => child.is_enabled !== false);
  const prev = tied.find((m) => enabledKids(m).length) || tied[0];
  const rep = prev.rep;
  const moverIsUser = node.side === rep.color;

  if (moverIsUser) {
    // The player left their own prep: say what the script wanted, offer to drill it.
    const prescribed = enabledKids(prev)
      .sort((a, b) => Number(b.is_mainline) - Number(a.is_mainline))[0];
    if (!prescribed) return hideBookline(); // book actually ends here — no miss
    // The book holds moves, not their names: name it from the position here.
    const prescribedSan = walkLine(node.fenBefore, [prescribed.uci])?.plies[0].san;
    if (!prescribedSan) return hideBookline();
    const text = buildBookline({
      kind: "user",
      san: node.san,
      uci: node.uci,
      ply: path.length,
      repName: rep.name,
      expectedSan: prescribedSan,
    });
    el.innerHTML =
      html`${sanLinked(text, prescribedSan, node.fenBefore, prescribed.uci)} <button class="coach-bookaction" type="button" data-act="train">Add to training</button>`;
    el.hidden = false;
    el.querySelector('[data-act="train"]').addEventListener("click", async (event) => {
      const btn = event.currentTarget;
      btn.disabled = true;
      // F-06: keep the task context across the jump — source line, the ply and
      // anchor FEN of the mistake, the side and target repertoire — so the
      // later practice lands on this exact position and the mistake→practice
      // time is measurable. Same target = same key = one record, however often
      // the button is clicked.
      rememberHandoff({
        source: "analyze",
        reason: "practice-missed-move",
        gameId: analysisState.analysis?.game_id || null,
        lineUcis: [...prefix, prescribed.uci],
        ply: path.length,
        anchorFen: node.fenBefore,
        rootFen: analysisState.analysis?.moves?.[0]?.fen_before || null,
        side: rep.color,
        repertoireId: rep.id,
      });
      try {
        await postJson("/api/train/record-miss", {
          repertoire_id: rep.id,
          node_id: prescribed.id,
        });
        btn.textContent = "Added ✓";
        setStatus(`${prescribedSan} will lead your next smart session`);
      } catch (error) {
        btn.disabled = false;
        setStatusError(error.message);
      }
    });
  } else {
    // Opponent novelty: nothing to recall — offer to extend the book instead.
    const text = buildBookline({
      kind: "opponent",
      san: node.san,
      uci: node.uci,
      ply: path.length,
      repName: rep.name,
    });
    el.innerHTML =
      html`${sanLinked(text, node.san, node.fenBefore, node.uci)} <button class="coach-bookaction" type="button" data-act="build">Add it to repertoire<span class="cba-arrow" aria-hidden="true">›</span></button>`;
    el.hidden = false;
    // The user's reply in the game, when they played one, goes into the same line.
    const reply = (node.children || []).find((child) => child.isMainline && child.side === rep.color);
    const nextAnalysisMove = (analysisState.analysis?.moves || []).find((m) => m.ply === path.length + 1);
    const engineReplyUci = nextAnalysisMove?.best_move_uci || null;
    el.querySelector('[data-act="build"]').addEventListener("click", async () => {
      // F-06: Analyze→Repertoire handoff — the novelty line + anchor position
      // travel with the jump into Build, where the opponent's novelty is played
      // onto the matched node and Analyze's engine reply is highlighted.
      const owner = currentOwnerId ? currentOwnerId() : null;
      const generation = appState.ownerGeneration;
      rememberHandoff({
        source: "analyze",
        reason: "extend-book",
        gameId: analysisState.analysis?.game_id || null,
        lineUcis: [...prefix, node.uci, ...(reply ? [reply.uci] : [])],
        ply: path.length,
        anchorFen: node.fenBefore,
        rootFen: analysisState.analysis?.moves?.[0]?.fen_before || null,
        side: rep.color,
        repertoireId: rep.id,
      });
      await editRepertoire(rep.id, prev.nodeId);
      if ((currentOwnerId && currentOwnerId() !== owner) || appState.ownerGeneration !== generation) return;
      takeHandoff?.({ reason: "extend-book", repertoireId: rep.id });
      const cur = getBuildNode?.();
      if (!cur || cur.id !== prev.nodeId || isBuildReadOnly?.() || !onBuildBoardMove || !localBoardInfo) return;
      if (!localBoardInfo(cur.fen).legal_moves.includes(node.uci)) return;
      await onBuildBoardMove(node.uci);
      if ((currentOwnerId && currentOwnerId() !== owner) || appState.ownerGeneration !== generation) return;
      const after = getBuildNode?.();
      if (engineReplyUci && after && localBoardInfo(after.fen).legal_moves.includes(engineReplyUci)) {
        setBuildEngineArrow?.(engineReplyUci);
        const replySan = walkLine(after.fen, [engineReplyUci])?.plies?.[0]?.san || engineReplyUci;
        setStatus?.(`Added ${node.san} — engine suggests ${replySan}`);
      } else {
        setStatus?.(`Added ${node.san} to ${rep.name}`);
      }
    });
  }
}

  return { ensureBookLoaded, updateBookline };
}
