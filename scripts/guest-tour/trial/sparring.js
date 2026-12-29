// The page alone has no Stockfish: a small engine of its own stands in for it.
/* global ENGINE_TEXT */
const text = `${ENGINE_TEXT};onmessage = ({ data: { id, fen, n } }) => { Chess.load(fen); postMessage({ id, value: Chess.lines(n) }); };`;
let worker = null, here = null, ticket = 0; const calls = new Map();
try { worker = new Worker(URL.createObjectURL(new Blob([text], { type: "text/javascript" }))); worker.onmessage = ({ data }) => { calls.get(data.id)?.give(data.value); calls.delete(data.id); }; worker.onerror = () => { worker = null; for (const { fen, n, give } of calls.values()) give(alone(fen, n)); calls.clear(); }; } catch { worker = null; }
function alone(fen, n) { here ||= new Function(`${ENGINE_TEXT};return Chess;`)(); here.lighten(); here.load(fen); return here.lines(n); }
const ask = (fen, n) => (worker ? new Promise((give) => { calls.set(++ticket, { fen, n, give }); worker.postMessage({ id: ticket, fen, n }); }) : Promise.resolve(alone(fen, n)));
const known = new Map();
export async function weigh(fen, n = 5) {
  const key = `${n} ${fen}`; if (!known.has(key)) known.set(key, ask(fen, n)); const name = (s) => "abcdefgh"[s & 7] + ((s >> 3) + 1);
  return (await known.get(key)).map(({ from, to, pro, score }) => ({ uci: name(from) + name(to) + (pro ? " nbrq"[pro - 1] : ""), from: name(from), to: name(to), score: Math.abs(score) > 20000 ? Math.sign(score) * (100 - (30000 - Math.abs(score))) : score / 100 }));
}
export const soon = (answer) => answer, sharesOf = () => [], answersTo = async () => [];
