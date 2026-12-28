// Review tool only (delete before any PR): Stockfish for the recordings.
import { weigh, weighDeep } from "./sparring.js";

globalThis.repWeigh = async (fen, depth, lines) => (depth ? weighDeep(fen, depth, lines) : (await weigh(fen)).map(({ uci, score }) => ({ uci, score: fen.split(" ")[1] === "w" ? score : -score })));
