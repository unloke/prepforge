import { expect, it, vi } from "vitest";
import { savePlan } from "./save-plan.js";
import { classifySyncError } from "./sync-errors.js";

it("retries an unconfirmed write with the original operation id and timeout", async () => {
  const postBuildWrite = vi.fn().mockRejectedValueOnce(new TypeError("Failed to fetch")).mockResolvedValue({ revision: 2 });
  const showConfirmModal = vi.fn(async () => true);
  const request = { operation_id: "same", plan: { changes: [] } };
  const opts = { timeoutMs: 180000 };
  await expect(savePlan(request, () => true, { postBuildWrite, showConfirmModal, classifySyncError }, opts))
    .resolves.toEqual({ revision: 2 });
  expect(postBuildWrite).toHaveBeenCalledTimes(2);
  expect(postBuildWrite.mock.calls[1]).toEqual(["/api/build/generate/apply-plan", request, opts]);
  expect(postBuildWrite.mock.calls[0]).toEqual(postBuildWrite.mock.calls[1]);
});

it("does not repeat the save after switching workspaces while confirming", async () => {
  const error = new TypeError("Failed to fetch");
  const postBuildWrite = vi.fn().mockRejectedValue(error);
  let current = true;
  const showConfirmModal = async () => { current = false; return true; };
  await expect(savePlan({}, () => current, { postBuildWrite, showConfirmModal, classifySyncError })).rejects.toBe(error);
  expect(postBuildWrite).toHaveBeenCalledOnce();
});
