// Each entry is an exact key or a complete prefix (including its delimiter).
export const historyKey = id => "pf.trainHistory:" + encodeURIComponent(id);
export const memoPrefix = id => "pf.trainSessionMemo." + encodeURIComponent(id) + ".";
export const rehearsalPrefix = id => "pf.rehearsal." + encodeURIComponent(id) + ".";
export const previewPrefix = id => "prepforge.train-preview-shape." + encodeURIComponent(id) + ".";
export const shapePrefix = id => "prepforge.shape." + encodeURIComponent(id) + ".";
export const playKey = id => "prepforge.play_repertoires." + encodeURIComponent(id);
export const gamesKey = id => "prepforge.games_check:" + id;
export const caughtUpPrefix = id => "prepforge.lichessCaughtUp:" + id + ":";
export const tasksKey = id => "prepforge.preparation-tasks.v1." + encodeURIComponent(id);
export const returnPrefix = id => "prepforge.return_state.v1." + (id === null ? "" : encodeURIComponent(id) + ".");
export const teamKey = id => "prepforge.new_team_draft:" + id;
