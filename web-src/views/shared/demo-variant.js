// Prototype switch for the first screens (review branch only): ?demo=<name>, or
// sessionStorage "pf.demo", picks another version of a page's first board.
// Without either nothing changes.
export const demoVariant = () => {
  try {
    const asked = new URLSearchParams(globalThis.location?.search || "").get("demo");
    if (asked) sessionStorage.setItem("pf.demo", asked);
    return asked || sessionStorage.getItem("pf.demo") || "";
  } catch { return ""; }
};
