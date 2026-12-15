import { describe, expect, it, vi } from "vitest";
import { appSource } from "./test-app-source.js";

// Entering Repertoire from another view: the link already names Train's
// repertoire (workspace-url falls back to it), so the view must open that tree
// as a reload of the same address does, not sit on "No repertoire open".
const line = appSource().split("\n").find((text) => text.includes("const urlRep = parseWorkspaceLocation"));

function enterBuild({ href, signedIn = true, shown = null }) {
  const editRepertoire = vi.fn(async () => {});
  const parseWorkspaceLocation = (url) => ({ repertoireId: new URL(url).hash.match(/rep=([^&]+)/)?.[1] || null });
  new Function(
    "preloadBuildView", "parseWorkspaceLocation", "window", "appState", "shownOrLoadingRepertoireId", "editRepertoire",
    line,
  )(() => Promise.resolve(), parseWorkspaceLocation, { location: { href } }, { signedIn }, () => shown, editRepertoire);
  return editRepertoire;
}

describe("entering Repertoire with a repertoire in the link", () => {
  it("opens the named repertoire when nothing is loaded", () => {
    const edit = enterBuild({ href: "http://x/static/#/build?rep=r1" });
    expect(edit).toHaveBeenCalledWith("r1", null, { fromUrl: true });
  });

  it("keeps the tree already shown or loading", () => {
    expect(enterBuild({ href: "http://x/static/#/build?rep=r1", shown: "r1" })).not.toHaveBeenCalled();
  });

  it("does nothing without a repertoire in the link or when signed out", () => {
    expect(enterBuild({ href: "http://x/static/#/build" })).not.toHaveBeenCalled();
    expect(enterBuild({ href: "http://x/static/#/build?rep=r1", signedIn: false })).not.toHaveBeenCalled();
  });
});
