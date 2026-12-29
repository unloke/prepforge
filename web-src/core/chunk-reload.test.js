import { describe, expect, it, vi } from "vitest";
import { importInBackground, reloadOnNewBuild } from "./chunk-reload.js";

const SHELL = (name) => `<script type="module" crossorigin src="/static/assets/${name}.js"></script>`;

function tab(page) {
  const saved = new Map(), listeners = [];
  const win = {
    addEventListener: (_type, fn) => listeners.push(fn),
    sessionStorage: { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) },
    location: { reload: vi.fn() },
  };
  reloadOnNewBuild({ win, entry: () => "/static/assets/index-old.js", page });
  return { reload: win.location.reload, chunkFails: () => Promise.all(listeners.map((fn) => fn())) };
}

describe("a lazy chunk that will not load", () => {
  it("keeps the page when the connection is gone", async () => {
    const t = tab(async () => { throw new TypeError("Failed to fetch"); });
    await t.chunkFails();
    expect(t.reload).not.toHaveBeenCalled();
  });

  it("keeps the page when the server still has this build, or is failing", async () => {
    const same = tab(async () => new Response(SHELL("index-old")));
    await same.chunkFails();
    expect(same.reload).not.toHaveBeenCalled();
    const down = tab(async () => new Response("bad gateway", { status: 502 }));
    await down.chunkFails();
    expect(down.reload).not.toHaveBeenCalled();
  });

  it("reloads once when a deploy replaced the build", async () => {
    const t = tab(async () => new Response(SHELL("index-new")));
    await t.chunkFails();
    await t.chunkFails();
    expect(t.reload).toHaveBeenCalledTimes(1);
  });

  it("never reloads for an import nobody asked for", async () => {
    const t = tab(async () => new Response(SHELL("index-new")));
    const failed = importInBackground(async () => { await t.chunkFails(); throw new Error("chunk"); });
    await expect(failed).rejects.toThrow("chunk");
    expect(t.reload).not.toHaveBeenCalled();
    await t.chunkFails(); // the real visit
    expect(t.reload).toHaveBeenCalledTimes(1);
  });
});
