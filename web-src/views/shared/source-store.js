import { normalizeSelection } from "./source-composer.js";
import { currentOwnerId } from "../../core/api.js";
import { hooks } from "../../core/hooks.js";

// The Source Composer's selection model is pure; this is where a page keeps it.
// One selection per page (Games, Scout), so a pick on one page never edits the
// other's. They are the account's (/api/settings games_source / scout_source):
// a pick follows the user to another device and never passes to the next
// account signed in on this browser. Reads are synchronous from the last
// settings payload; until it lands a page sees its default.
let stored = { owner: null, games: null, scout: null };

export function applyStoredSources(payload) {
  stored = { owner: currentOwnerId(), games: payload?.games_source ?? null, scout: payload?.scout_source ?? null };
}

export function readSourceStore(page, fallback = null) {
  const value = stored.owner === currentOwnerId() ? stored[page] : null;
  return normalizeSelection(value ?? fallback);
}

export function writeSourceStore(page, selection) {
  const value = normalizeSelection(selection);
  if (stored.owner !== currentOwnerId()) stored = { owner: currentOwnerId(), games: null, scout: null };
  stored[page] = value;
  void hooks.saveSettings?.({ [`${page}_source`]: value });
}
