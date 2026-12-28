// Review tool only (delete before any PR): Stockfish for the recordings.
import { weigh } from "./sparring.js";

globalThis.repWeigh = async (fen, depth = 10, lines = 8) => (await weigh(fen, lines, depth)).map(({ uci, score }) => ({ uci, score: fen.split(" ")[1] === "w" ? score : -score }));
