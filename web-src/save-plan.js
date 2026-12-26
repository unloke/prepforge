// The first response may have been lost after commit. Reuse the exact
// request and operation id, including when another save ran in between.
export async function savePlan(request, current, { postBuildWrite, showConfirmModal, classifySyncError }, options) {
  const send = () => postBuildWrite("/api/build/generate/apply-plan", request, options);
  try {
    return await send();
  } catch (error) {
    if (!classifySyncError(error).retriable || !current()) throw error;
    const retry = await showConfirmModal({ title: "Save not confirmed",
      body: error.message, okLabel: "Retry same save" });
    if (!retry || !current()) throw error;
    return send();
  }
}
