import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

const script = readFileSync(new URL("./shell-worker.js", import.meta.url), "utf8");
const origin = "https://prepforge.test";
const asset = "/static/assets/app-123.js";
function harness() {
  const listeners = {};
  const shell = new Response('<script src="' + asset + '"></script>', { headers: {
    "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp",
  } });
  const cache = { put: vi.fn(), addAll: vi.fn(), match: vi.fn(async () => shell) };
  const caches = { open: async () => cache, keys: async () => ["prepforge-shell-old", "prepforge-shell-new", "models"], delete: vi.fn() };
  const fetch = vi.fn(async () => shell);
  const clients = { claim: vi.fn() };
  const self = { location: { origin }, clients, addEventListener: (name, fn) => { listeners[name] = fn; } };
  runInNewContext(script, { self, caches, fetch, URL, assets: [asset], release: "new" });
  function fire(type, path = "/", options = {}) {
    let result;
    const take = promise => { result = promise; };
    listeners[type]({ waitUntil: take, respondWith: take, request: {
      method: "GET", url: origin + path, headers: new Headers(), mode: "navigate", ...options,
    } });
    return result;
  }
  return { fire, cache, caches, clients, shell, fetch };
}

it("waits to activate, removes only old app shells and preserves isolation on offline navigation", async () => {
  const h = harness();
  await h.fire("install");
  expect(h.clients.claim).not.toHaveBeenCalled();
  expect(h.cache.put).toHaveBeenCalledWith("/", h.shell);
  await h.fire("activate");
  expect(h.caches.delete.mock.calls).toEqual([["prepforge-shell-old"]]);
  h.fetch.mockRejectedValue(new TypeError("offline"));
  expect(await h.fire("fetch")).toBe(h.shell);
});

it("rejects a new entry point even if a shared chunk still matches", async () => {
  const h = harness();
  h.fetch.mockResolvedValue(new Response('<script src="/static/assets/new.js"></script><link href="' + asset + '">',
    { headers: h.shell.headers }));
  await expect(h.fire("install")).rejects.toThrow("Release changed");
  expect(h.cache.addAll).not.toHaveBeenCalled();
});

it("refuses a deployment without isolation headers", async () => {
  const h = harness();
  h.fetch.mockResolvedValue(new Response("oops"));
  await expect(h.fire("install")).rejects.toThrow("Invalid app shell");
  expect(h.cache.put).not.toHaveBeenCalled();
});

it("leaves API, OAuth, query, model, range and non-GET traffic to the network", async () => {
  const h = harness();
  for (const path of ["/api/me", "/oauth/login", "/?code=secret", "/static/maia3/model.onnx", asset + "?a=1"]) {
    expect(h.fire("fetch", path)).toBeUndefined();
  }
  expect(h.fire("fetch", asset, { method: "POST" })).toBeUndefined();
  expect(h.fire("fetch", asset, { headers: new Headers({ Range: "bytes=0-9" }) })).toBeUndefined();
  expect(await h.fire("fetch", asset, { mode: "cors" })).toBe(h.shell);
  expect(h.fetch).not.toHaveBeenCalled();
});
