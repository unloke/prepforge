import { expect, it, vi } from "vitest";
import { createScoutList } from "./scout-list.js";

const account = vi.hoisted(() => ({ id: "one" }));
vi.mock("../core/api.js", () => ({ currentOwnerId: () => account.id }));

function form(value, lookup, { ensureSession = async () => true, chosen = ["Alice"] } = {}) {
  account.id = "one";
  const input = { value, dataset: {}, focus: vi.fn() };
  const elements = { input, ".btn.go": {}, ".field-error": {} };
  const events = {};
  const host = {
    querySelector: (key) => elements[key],
    querySelectorAll: () => [],
    addEventListener: (key, handler) => { events[key] = handler; },
  };
  let names = chosen;
  const setNames = vi.fn((next) => { names = next; }), onStart = vi.fn(), ask = vi.fn(lookup);
  const list = createScoutList({ host, names: () => names, setNames, color: () => "both", onStart, ensureSession, lookup: ask });
  return { list, input, error: elements[".field-error"], setNames, onStart, ask, submit: () => events.submit({ preventDefault() {} }) };
}

it("scouts the name that was written at once, in place of the last player", async () => {
  const f = form("Bob", async (name) => name);
  await f.submit();
  expect(f.setNames).toHaveBeenCalledExactlyOnceWith(["Bob"]);
  expect(f.onStart).toHaveBeenCalledOnce();
});

it("comes back holding the last player, who can be scouted again without asking Lichess", async () => {
  const f = form("", async (name) => name, { chosen: ["Alice", "AliceAlt"] });
  f.list.paint();
  expect(f.input.value).toBe("Alice, AliceAlt");
  await f.submit();
  expect(f.ask).not.toHaveBeenCalled();
  expect(f.setNames).not.toHaveBeenCalled();
  expect(f.onStart).toHaveBeenCalledOnce();
});

it("leaves a name being written alone when the page repaints", () => {
  const f = form("", async (name) => name);
  f.list.paint();
  f.input.value = "Bo";
  f.list.paint();
  expect(f.input.value).toBe("Bo");
});

it("reads several accounts of one player, each once", async () => {
  const f = form("https://lichess.org/@/Bob, @Carol bob", async (name) => name);
  const pending = f.submit();
  expect(f.input.readOnly).toBe(true);
  await pending;
  expect(f.input.readOnly).toBe(false);
  expect(f.setNames).toHaveBeenCalledExactlyOnceWith(["Bob", "Carol"]);
});

it("starts nothing and keeps what was written when one name is no account", async () => {
  const f = form("Bob, unknown", async (name) => name === "unknown" ? null : name);
  await f.submit();
  expect(f.input.value).toBe("Bob, unknown");
  expect(f.error.textContent).toBe("No Lichess account named unknown");
  expect(f.setNames).not.toHaveBeenCalled();
  expect(f.onStart).not.toHaveBeenCalled();
});

it("waits for a name when the field is empty", async () => {
  const f = form(" ", async (name) => name, { chosen: [] });
  await f.submit();
  expect(f.input.focus).toHaveBeenCalled();
  expect(f.onStart).not.toHaveBeenCalled();
});

it("discards a pending lookup when the signed-in account changes", async () => {
  const f = form("Bob", async (name) => name);
  const pending = f.submit();
  account.id = "two";
  await pending;
  expect(f.setNames).not.toHaveBeenCalled();
  expect(f.onStart).not.toHaveBeenCalled();
  expect(f.input.value).toBe("");
  expect(f.input.readOnly).toBe(false);
});

it("keeps a visitor's first name: it is written once the guest session it belongs to exists", async () => {
  const order = [];
  const f = form("Bob", async (name) => name, { ensureSession: async () => {
    account.id = "guest";
    order.push("session");
    return true;
  } });
  f.setNames.mockImplementation(() => order.push(`write as ${account.id}`));
  await f.submit();
  expect(order).toEqual(["session", "write as guest"]);
  expect(f.onStart).toHaveBeenCalledOnce();
});

it("leaves the name in the field when no session could be started", async () => {
  const f = form("Bob", async (name) => name, { ensureSession: async () => false });
  await f.submit();
  expect(f.setNames).not.toHaveBeenCalled();
  expect(f.onStart).not.toHaveBeenCalled();
  expect(f.input.value).toBe("Bob");
});
