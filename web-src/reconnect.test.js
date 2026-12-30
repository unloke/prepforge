import { expect, it, vi } from "vitest";
import { NO_ANSWER, OFFLINE } from "./api-errors.js";
import { reloadOnReconnect } from "./reconnect.js";

it("a failed panel reloads once the connection is back, and its message goes", () => {
  let online;
  const gone = { isConnected: false, click: vi.fn() };
  const list = { isConnected: true, click: vi.fn() };
  const doc = { querySelectorAll: vi.fn(() => [list, gone]) };
  const notices = { resolveStatus: vi.fn() };
  reloadOnReconnect(notices, { win: { addEventListener: (type, fn) => { if (type === "online") online = fn; } }, doc });
  expect(list.click).not.toHaveBeenCalled();
  online();
  expect(doc.querySelectorAll).toHaveBeenCalledWith("[data-reload]:not([hidden])");
  expect(list.click).toHaveBeenCalledTimes(1);
  expect(gone.click).not.toHaveBeenCalled();
  expect(notices.resolveStatus).toHaveBeenCalledWith([OFFLINE, NO_ANSWER]);
});
