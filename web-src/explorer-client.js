// The Lichess opening Explorer client Build's panel and Train's practice
// opponent share: one client (its cache, request dedup and 429 cooldown live in
// explorer.js), imported on first use so the module stays out of the boot bundle.
import { appState } from "./core/state.js";
export let explorerModule = null;
export let explorerClient = null;
let explorerLoading = null;

export function ensureExplorerClient() {
  explorerLoading ||= import("./explorer.js").then((mod) => {
    explorerModule = mod;
    // An account known to have no linked Lichess has no token to ask for: the
    // server would only answer 400, once per position.
    const tokenImpl = () => {
      const accounts = appState.lichessAccounts;
      if (Array.isArray(accounts) && !accounts.length) throw new Error(mod.EXPLORER_UNLINKED);
      return mod.readExplorerToken();
    };
    explorerClient = mod.createExplorerClient({ tokenImpl });
    return explorerClient;
  }).catch((error) => {
    explorerLoading = null;
    throw error;
  });
  return explorerLoading;
}
