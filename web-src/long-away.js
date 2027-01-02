// A tab left open overnight still shows yesterday's streak as today's: what says
// so reads itself again when the player comes back to it.
const AWAY_MS = 10 * 60 * 1000;

export function onLongAway(refresh) {
  let leftAt = 0;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") leftAt = Date.now();
    else if (leftAt && Date.now() - leftAt > AWAY_MS) refresh();
  });
}
