import { html } from "../html.js";
import { postBuildWrite } from "../build-write.js";
import { sanOf } from "../chess-local.js";
import { shortMoment } from "../dates.js";
import { modalDialog, openModal } from "../core/dialog.js";

const ACTIONS = {
  add_moves: "Added moves", delete_nodes: "Deleted moves", generate: "Generated lines",
  add_comment: "Edited a note", annotate: "Annotated a position", rename: "Renamed repertoire",
  set_active: "Changed availability", revert: "Restored an edit", discussion: "Commented",
  discussion_update: "Updated a discussion", set_mainline: "Changed main line",
};
// What taking an edit back does, in the words of its button: a delete comes back, an
// addition goes, anything else is undone.
const takeBack = (kind) => kind === "delete_nodes" ? { label: "Bring back", done: "Brought back", says: "The deleted moves return." }
  : ["add_moves", "generate"].includes(kind) ? { label: "Remove these moves", done: "Removed", says: "The moves this edit added are deleted, with everything added after them." }
    : { label: "Undo", done: "Undone", says: "This edit is taken back." };
const keyOf = (fen) => String(fen).split(" ").slice(0, 4).join(" ");

export function createBuildCollaboration({ appState, buildState, api, postJson, hydrateBuild, selectBuildNode, showInputModal, miniBoard }) {
  let data = null, discussions = [], loadedKey = null, sequence = 0, discussionsAt = null;
  let scope = null, generation = appState.ownerGeneration, hadMarkedMoves = false;
  const dialogs = new Set();
  const drafts = new Map();
  // Shows what others wrote in the open discussion, once a sync has read it.
  let showNews = null;
  const rid = () => buildState.build?.repertoire_id;
  const node = () => buildState.buildNodeById.get(buildState.buildCurrentNodeId);
  // The move a thread sits on: the first node of the open tree at its position,
  // or none once that line has been deleted.
  const placedAt = (thread) => {
    for (const n of buildState.buildNodeById.values()) if (keyOf(n.fen) === thread.position_key) return n.id;
    return null;
  };
  const label = (id) => {
    const n = buildState.buildNodeById.get(id);
    return n?.uci ? `${n.move_number}${n.move_side === "black" ? "…" : "."} ${n.san}` : "Start";
  };
  // A deleted move, named from the position it was played in; that one may be gone too.
  const cutLabel = ({ parent_id, uci }) => {
    const fen = buildState.buildNodeById.get(parent_id)?.fen;
    const [, side, , , , number] = String(fen).split(" ");
    return fen ? `${number}${side === "b" ? "…" : "."} ${sanOf(fen, uci)}` : "";
  };

  function markMoves() {
    const unread = new Set(data?.unread_nodes || []);
    if (unread.size === 0 && !hadMarkedMoves) return;
    hadMarkedMoves = unread.size > 0;
    document.querySelectorAll("#builder-tree .mtree-move[data-node-id]").forEach((el) => {
      el.classList.toggle("has-unseen", unread.has(el.dataset.nodeId));
    });
  }

  const unreadCount = () => data?.entries.filter((entry) => entry.unread).length || 0;
  const activityLabel = () => unreadCount() ? `Activity · ${unreadCount()}` : "Activity";
  const discussionLabel = () => {
    const thread = discussions.find((item) => item.position_key === keyOf(node()?.fen));
    return thread ? `Discuss position · ${thread.messages.length}` : "Discuss position";
  };
  function paintButtons() {
    document.getElementById("build-menu")?.classList.toggle("has-unseen", unreadCount() > 0);
    markMoves();
  }

  // Discussions are read when one may have changed since the last read: the
  // activity feed lists every discussion write. A tree edit alone (most
  // revisions) needs only the activity feed, which is far cheaper.
  const discussionsChanged = (activity) => {
    if (discussionsAt === null) return true;
    const newer = activity.entries.filter((entry) => entry.revision > discussionsAt);
    if (newer.some((entry) => String(entry.kind).startsWith("discussion"))) return true;
    // A feed cut short may have dropped a discussion write between the two reads.
    return !!activity.truncated && activity.entries.every((entry) => entry.revision > discussionsAt + 1);
  };

  async function load(force = false, { withDiscussions = force } = {}) {
    if (!rid() || appState.sharedToken || !appState.signedIn) return;
    const key = `${appState.ownerGeneration}:${rid()}:${buildState.build.revision}`;
    if (!force && key === loadedKey) return;
    loadedKey = key;
    const request = ++sequence;
    const repertoireId = rid();
    const readThreads = () => api(`/api/build/discussions?repertoire_id=${encodeURIComponent(repertoireId)}`);
    try {
      const [activity, early] = await Promise.all([
        api(`/api/build/activity?repertoire_id=${encodeURIComponent(repertoireId)}`),
        withDiscussions ? readThreads() : null,
      ]);
      if (request !== sequence || rid() !== repertoireId) return;
      const threads = early || (discussionsChanged(activity) ? await readThreads() : null);
      if (request !== sequence || rid() !== repertoireId) return;
      data = activity;
      if (threads) {
        discussions = threads.threads;
        discussionsAt = activity.revision;
      }
      paintButtons();
    } catch (error) {
      if (request !== sequence) return;
      loadedKey = null;
      throw error;
    }
  }

  function shell(title, className = "") {
    const dialog = modalDialog(`lineage-modal ${className}`, { tabindex: "-1" });
    dialog.innerHTML = html`<header class="modal-header"><h2 class="modal-title">${title}</h2><button type="button" class="btn icon" data-close aria-label="Close">×</button></header><div class="lineage-body"></div>`;
    // Not the × the browser would pick: a space typed early would press it.
    const dismiss = openModal(dialog, { initialFocus: dialog, onDismiss: () => dialogs.delete(close) });
    const close = () => { dialogs.delete(close); dismiss(); };
    dialogs.add(close);
    dialog.querySelector("[data-close]").addEventListener("click", () => close());
    return { dialog, body: dialog.querySelector(".lineage-body"), close };
  }

  async function openActivity() {
    const repertoireId = rid();
    const { dialog, body, close } = shell("Activity", "activity-modal");
    const errorState = (error) => {
      body.innerHTML = html`<div class="lineage-error" role="alert">${error.message}<button type="button" class="btn" data-retry>Retry</button></div>`;
      body.querySelector("[data-retry]").onclick = refresh;
    };
    const paint = () => {
      if (!dialog.open || rid() !== repertoireId) return;
      body.innerHTML = html`<div class="activity-tools"><span>${data.truncated ? "Recent edits" : "All recent edits"}</span><button type="button" class="btn sm" data-refresh>Refresh</button><button type="button" class="btn sm" data-seen>Mark read</button></div><ol class="activity-list">${data.entries.length ? data.entries.map((entry) => {
        const target = entry.nodes.find((id) => buildState.buildNodeById.has(id));
        const counts = [entry.cut ? cutLabel(entry.cut) : "", entry.added ? `+${entry.added}` : "", entry.deleted ? `−${entry.deleted}` : "", entry.edited ? `${entry.edited} edited` : ""].filter(Boolean).join(" · ");
        return html`<li class="activity-entry${entry.unread ? " is-unread" : ""}"><span class="person-initial" aria-hidden="true">${entry.actor.slice(0, 1)}</span><div><header><b>${entry.actor}</b><time datetime="${entry.created_at}" title="${shortMoment(entry.created_at)}">${shortMoment(entry.created_at)}</time></header><span class="activity-action">${ACTIONS[entry.kind] || "Updated repertoire"}</span>${counts ? html`<span class="activity-count">${counts}</span>` : ""}<div class="activity-actions">${target ? html`<button class="btn sm" type="button" data-jump="${target}">${label(target)} →</button>` : ""}${entry.discussion_id ? html`<button class="btn sm" type="button" data-thread="${entry.discussion_id}">Discussion →</button>` : ""}${entry.can_revert ? html`<button class="btn sm" type="button" data-revert="${entry.revision}">${takeBack(entry.kind).label}</button>` : entry.reverted ? html`<span class="muted">${takeBack(entry.kind).done}</span>` : ""}</div></div><span class="activity-revision">r${entry.revision}</span></li>`;
      }) : html`<li class="muted">No edits yet.</li>`}</ol>`;
      body.querySelector("[data-refresh]").onclick = refresh;
      body.querySelector("[data-seen]").onclick = async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await postJson("/api/build/activity/seen", { repertoire_id: repertoireId, revision: data.revision });
          await refresh();
        } catch (error) { errorState(error); }
      };
      body.querySelectorAll("[data-jump]").forEach((button) => { button.onclick = () => { close(); void selectBuildNode(button.dataset.jump); }; });
      body.querySelectorAll("[data-thread]").forEach((button) => { button.onclick = () => { close(); void openDiscussion(button.dataset.thread); }; });
      body.querySelectorAll("[data-revert]").forEach((button) => {
        button.onclick = async () => {
          const { label: okLabel, says } = takeBack(data.entries.find((entry) => String(entry.revision) === button.dataset.revert)?.kind);
          await showInputModal({
            title: `${okLabel}?`, okLabel,
            fields: [{ name: "scope", type: "note", label: `${says} Training history stays as it is.` }],
            onSubmit: async (values, finish) => {
              const payload = await postBuildWrite("/api/build/activity/revert", { repertoire_id: repertoireId, revision: Number(button.dataset.revert) });
              if (rid() === repertoireId) await hydrateBuild(payload, buildState.buildCurrentNodeId);
              finish(values);
              await refresh();
            },
          });
        };
      });
    };
    async function refresh() {
      try { await load(true); paint(); } catch (error) { errorState(error); }
    }
    body.innerHTML = html`<div class="lineage-loading" role="status">Loading activity…</div>`;
    await refresh();
  }

  async function openDiscussion(threadId = null) {
    const repertoireId = rid(), position = node();
    if (!position) return;
    const { dialog, body, close } = shell("Position discussion", "discussion-modal");
    let activeId = threadId;
    const paint = () => {
      if (!dialog.open || rid() !== repertoireId) return;
      activeId ||= discussions.find((thread) => thread.position_key === keyOf(position.fen))?.id;
      const active = discussions.find((thread) => thread.id === activeId);
      const activeNode = active ? placedAt(active) : null;
      const draftKey = `${repertoireId}:${active?.id || keyOf(position.fen)}`;
      const fen = active?.fen || position.fen;
      body.innerHTML = html`<div class="discussion-layout"><nav class="discussion-index" aria-label="Discussions"><button type="button" class="discussion-link${!active ? " is-active" : ""}" data-current>Current position</button>${discussions.map((thread) => html`<button type="button" class="discussion-link${thread.id === activeId ? " is-active" : ""}" data-discussion="${thread.id}"><span>${placedAt(thread) ? label(placedAt(thread)) : "Detached position"}</span><small>${thread.messages.length} · ${thread.resolved ? "Resolved" : "Open"}</small></button>`)}</nav><section class="discussion-content"><header class="discussion-position">${miniBoard(fen)}<div><h3>${active ? (activeNode ? label(activeNode) : "Position outside tree") : label(position.id)}</h3>${activeNode || !active ? html`<button class="btn sm" type="button" data-show>Show position</button>` : html`<span class="discussion-detached">Original line deleted</span>${active.can_reanchor ? html`<button class="btn sm" type="button" data-anchor title="${`Attach to ${label(position.id)}`}">Attach here</button>` : ""}`}${active?.can_resolve ? html`<button class="btn sm" type="button" data-resolve>${active.resolved ? "Reopen" : "Resolve"}</button>` : active?.resolved ? html`<span>Resolved</span>` : ""}</div></header><ol class="discussion-messages">${active?.messages.length ? active.messages.map((message) => html`<li><header><b>${message.author}</b><time datetime="${message.created_at}">${shortMoment(message.created_at)}</time>${message.can_delete ? html`<button class="btn sm" type="button" data-delete="${message.id}">Delete</button>` : ""}</header><p>${message.body}</p></li>`) : html`<li class="muted">No messages yet.</li>`}</ol><form class="discussion-compose"><label for="discussion-reply">${active ? "Reply" : "Start a discussion"}</label><textarea id="discussion-reply" required maxlength="5000">${drafts.get(draftKey) || ""}</textarea><div class="lineage-error" role="alert" hidden></div><button class="btn primary" type="submit">Send</button></form></section></div>`;
      const errorEl = body.querySelector(".lineage-error");
      const fail = (error) => { errorEl.textContent = error.message; errorEl.hidden = false; };
      body.querySelector("[data-current]").onclick = () => { activeId = null; paint(); };
      body.querySelectorAll("[data-discussion]").forEach((button) => { button.onclick = () => { activeId = button.dataset.discussion; paint(); }; });
      body.querySelector("[data-show]")?.addEventListener("click", () => { close(); void selectBuildNode(activeNode || position.id); });
      const changeThread = async (button, fields) => {
        button.disabled = true;
        try {
          await postBuildWrite("/api/build/discussions/update", { repertoire_id: repertoireId, thread_id: active.id, ...fields });
          await load(true);
          paint();
        } catch (error) { fail(error); button.disabled = false; }
      };
      body.querySelector("[data-anchor]")?.addEventListener("click", (event) => { void changeThread(event.currentTarget, { fen: position.fen }); });
      body.querySelector("[data-resolve]")?.addEventListener("click", (event) => { void changeThread(event.currentTarget, { resolved: !active.resolved }); });
      body.querySelectorAll("[data-delete]").forEach((button) => { button.onclick = () => showInputModal({
        title: "Delete this message?", okLabel: "Delete", fields: [],
        onSubmit: async (result, done) => {
          await postBuildWrite("/api/build/discussions/delete", { repertoire_id: repertoireId, message_id: button.dataset.delete });
          await load(true);
          done(result);
          paint();
        },
      }); });
      const input = body.querySelector("textarea");
      input.addEventListener("input", () => drafts.set(draftKey, input.value));
      input.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" || !(event.ctrlKey || event.metaKey)) return;
        event.preventDefault();
        input.form.requestSubmit();
      });
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
      body.querySelector("form").onsubmit = async (event) => {
        event.preventDefault();
        const button = body.querySelector('[type="submit"]');
        if (button.disabled) return;
        button.disabled = true;
        input.disabled = true;
        errorEl.hidden = true;
        try {
          const sent = await postBuildWrite("/api/build/discussions", { repertoire_id: repertoireId,
            ...(active ? { thread_id: active.id } : { fen }), body: input.value });
          drafts.delete(draftKey);
          input.value = "";
          activeId = sent.thread_id;
          try { await load(true); paint(); } catch (error) {
            fail(new Error(`Message sent. ${error.message}`));
            button.type = "button";
            button.textContent = "Refresh";
            button.disabled = false;
            button.onclick = async () => {
              button.disabled = true;
              try { await load(true); paint(); } catch (refreshError) {
                fail(new Error(`Message sent. ${refreshError.message}`));
                button.disabled = false;
              }
            };
          }
        } catch (error) { fail(error); button.disabled = false; input.disabled = false; input.focus(); }
      };
    };
    // A reply being written keeps its text and the caret; one being sent paints by itself.
    showNews = () => {
      const input = dialog.open && body.querySelector("textarea");
      if (!input || input.disabled) return;
      const { value, selectionStart, selectionEnd } = input, writing = document.activeElement === input;
      paint();
      const next = body.querySelector("textarea");
      if (value && next !== input) {
        next.value = value;
        next.dispatchEvent(new Event("input"));
      }
      if (writing) {
        next.focus({ preventScroll: true });
        next.setSelectionRange(selectionStart, selectionEnd);
      }
    };
    // What the page already read is up at once, ready to be written in.
    const ready = discussionsAt !== null;
    if (ready) paint();
    else body.innerHTML = html`<div class="lineage-loading" role="status">Loading discussions…</div>`;
    try { await load(true); ready ? showNews() : paint(); } catch (error) {
      if (ready) return;
      body.innerHTML = html`<div class="lineage-error" role="alert">${error.message}<button class="btn" type="button" data-retry>Retry</button></div>`;
      body.querySelector("[data-retry]").onclick = () => { close(); void openDiscussion(threadId); };
    }
  }

  function sync() {
    const nextScope = `${appState.ownerGeneration}:${appState.signedIn}:${rid()}`;
    if (nextScope !== scope) {
      for (const close of dialogs) close();
      data = null;
      discussions = [];
      discussionsAt = null;
      loadedKey = null;
      sequence++;
      scope = nextScope;
      if (generation !== appState.ownerGeneration) drafts.clear();
      generation = appState.ownerGeneration;
    }
    const available = !!(rid() && !appState.sharedToken && appState.signedIn);
    if (!available) { paintButtons(); return; }
    paintButtons();
    const known = discussions;
    void load().then(() => { if (discussions !== known) showNews?.(); }).catch(() => {});
  }
  return { sync, markMoves, openActivity, openDiscussion, activityLabel, discussionLabel };
}
