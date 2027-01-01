import { html } from "./html.js";
import { moveTokenHtml, plyOfFen } from "./move-text.js";
import { bookRepFromTree } from "./analyze-book-tree.js";
import { matchPreparation } from "./prep-match.js";
// Analyze's repertoire cache and departure actions load with the view.
export function createBookActions({
  bookState, appState, analysisState, currentOwnerId, api, loadCoach, rememberHandoff, postJson, setStatus, setStatusError, editRepertoire, analysisSelfSide, onBookReady,
}) {
async function ensureBookLoaded(refresh = false) {
  if (!appState.signedIn) return;
  const owner = currentOwnerId?.();
  if (bookState.owner !== owner) {
    bookState.generation = (bookState.generation || 0) + 1;
    Object.assign(bookState, { owner, loaded: false, loading: null, reps: [] });
  }
  if (bookState.loaded && !refresh) return;
  if (bookState.loading) return bookState.loading;
  const generation = bookState.generation;
  bookState.loaded = false;
  bookState.loading = Promise.resolve().then(async () => {
    let reps;
    try {
      // One slim read of every active repertoire: the book needs each move's
      // place in the tree, not the Build payload.
      const payload = await api("/api/analyze/book");
      reps = (payload.repertoires || [])
        .filter((tree) => !appState.pendingRepDeletes.has(String(tree.id)))
        .map(bookRepFromTree)
        .filter(Boolean);
    } catch (error) {
      if (generation === bookState.generation && owner === currentOwnerId()) {
        bookState.reps = [];
        setStatusError?.(`Could not load preparation. ${error.message}`);
      }
      return;
    } finally {
      if (generation === bookState.generation) bookState.loading = null;
    }
    if (generation !== bookState.generation || owner !== currentOwnerId()) return;
    bookState.reps = reps;
    bookState.loaded = true;
    onBookReady?.();
  });
  return bookState.loading;
}

// A mainline move may be followed by a transposition. A variation gets its
// own path and must not borrow a future position from the played game.
function lineThrough(node) {
  const line = [];
  for (let cur = node; cur?.parent; cur = cur.parent) line.push(cur);
  line.reverse();
  const index = line.length - 1;
  if (node.isMainline) {
    let current = node;
    while ((current = current.children?.find((child) => child.isMainline))) line.push(current);
  }
  return { index, moves: line.map((n) => ({ uci: n.uci, fen_before: n.fenBefore, fen_after: n.fenAfter })) };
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
  const node = tree?.byId.get(nodeId);
  if (!node?.parent || !bookState.loaded) return hideBookline();
  const { moves, index } = lineThrough(node);
  const match = matchPreparation(moves, bookState.reps, side);
  if (!match || !match.best.child || (!index && !side) || match.index !== index) return hideBookline();
  const prev = match.best;
  const rep = prev.rep;
  const prefix = moves.slice(0, index).map((m) => m.uci);
  const moverIsUser = node.side === rep.color;

  if (moverIsUser) {
    // The player left their own prep: say what the script wanted, offer to drill it.
    const prescribed = prev.child;
    const prescribedSan = prev.san;
    const text = buildBookline({
      kind: "user",
      san: node.san,
      uci: node.uci,
      ply: index + 1,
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
        ply: index + 1,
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
      ply: index + 1,
      repName: rep.name,
    });
    el.innerHTML =
      html`${sanLinked(text, node.san, node.fenBefore, node.uci)} <button class="coach-bookaction" type="button" data-act="build">Open repertoire<span class="cba-arrow" aria-hidden="true">›</span></button>`;
    el.hidden = false;
    // The user's reply in the game, when they played one, goes into the same line.
    const reply = (node.children || []).find((child) => child.isMainline && child.side === rep.color);
    el.querySelector('[data-act="build"]').addEventListener("click", () => {
      // F-06: Analyze→Repertoire handoff — the novelty line + anchor position
      // travel with the jump into Build.
      rememberHandoff({
        source: "analyze",
        reason: "extend-book",
        gameId: analysisState.analysis?.game_id || null,
        lineUcis: [...prefix, node.uci, ...(reply ? [reply.uci] : [])],
        ply: index + 1,
        anchorFen: node.fenBefore,
        rootFen: analysisState.analysis?.moves?.[0]?.fen_before || null,
        side: rep.color,
        repertoireId: rep.id,
      });
      editRepertoire(rep.id, prev.nodeId);
    });
  }
}

  return { ensureBookLoaded, updateBookline };
}
