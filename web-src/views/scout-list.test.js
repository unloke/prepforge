import { expect, it, vi } from "vitest";
import { createScoutList } from "./scout-list.js";

const account = vi.hoisted(() => ({ id: "one" }));
vi.mock("../core/api.js", () => ({ currentOwnerId: () => account.id }));

function form(value, lookup, ensureSession = async () => true) {
  account.id = "one";
  const input = { value, focus() {} };
  const elements = { input, ".btn.go": {}, ".field-error": {}, ".scout-names": { dataset: {} } };
  const events = {};
  const host = {
    querySelector: (key) => elements[key],
    querySelectorAll: () => [],
    addEventListener: (key, handler) => { events[key] = handler; },
  };
  const setNames = vi.fn(), onStart = vi.fn();
  createScoutList({ host, names: () => ["Alice"], setNames, onStart, ensureSession, lookup });
  return { input, setNames, onStart, submit: () => events.submit({ preventDefault() {} }) };
}

it("saves a pasted list once and keeps rejected names for correction", async () => {
  const f = form("alice, Bob Bob Carol unknown", async (name) => name === "unknown" ? null : name);
  const pending = f.submit();
  expect(f.input.readOnly).toBe(true);
  await pending;
  expect(f.input.readOnly).toBe(false);
  expect(f.input.value).toBe("unknown");
  expect(f.setNames).toHaveBeenCalledExactlyOnceWith(["Alice", "Bob", "Carol"]);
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
  const f = form("Bob", async (name) => name, async () => {
    account.id = "guest";
    order.push("session");
    return true;
  });
  f.setNames.mockImplementation(() => order.push(`write as ${account.id}`));
  await f.submit();
  expect(order).toEqual(["session", "write as guest"]);
  expect(f.onStart).toHaveBeenCalledOnce();
});

it("leaves the name in the field when no session could be started", async () => {
  const f = form("Bob", async (name) => name, async () => false);
  await f.submit();
  expect(f.setNames).not.toHaveBeenCalled();
  expect(f.onStart).not.toHaveBeenCalled();
  expect(f.input.value).toBe("Bob");
});

// Names on the list make one report: two rivals written here would be read as one.
it("asks for the same player's other account once a name is written", async () => {
  const f = form("Bob", async (name) => name);
  await f.submit();
  expect(f.input.placeholder).toBe("Their other account");
});

it("takes a pasted profile address or @name as the name in it", async () => {
  const f = form("https://lichess.org/@/Bob, @Carol", async (name) => name);
  await f.submit();
  expect(f.setNames).toHaveBeenCalledExactlyOnceWith(["Alice", "Bob", "Carol"]);
});
