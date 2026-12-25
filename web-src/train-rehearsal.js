import { wasDeleted } from "./core/account-deletion.js";
import { rehearsalPrefix } from "./account-keys.js";
// How far an unfinished Rehearse run has come, per account and repertoire, so
// Train's home can offer Resume. The run itself is a smart session: its queue
// and position live with the server and the session memo.
const key = (owner, rep) => `${rehearsalPrefix(owner)}${encodeURIComponent(rep)}`;

export function loadRehearsal(owner, rep) {
  try {
    const memo = JSON.parse(localStorage.getItem(key(owner, rep)) || "null");
    return Number.isInteger(memo?.done) && Number.isInteger(memo?.total) && memo.done < memo.total ? memo : null;
  } catch { return null; }
}

export function saveRehearsal(owner, rep, done, total) {
  if (!owner || wasDeleted(owner) || !rep) return;
  try {
    if (done < total) localStorage.setItem(key(owner, rep), JSON.stringify({ done, total }));
    else localStorage.removeItem(key(owner, rep));
  } catch { /* best effort */ }
}

export function clearRehearsal(owner, rep) {
  saveRehearsal(owner, rep, 1, 1);
}
