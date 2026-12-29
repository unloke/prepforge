import { Chess } from "chess.js";
import { repertoireChildLookup } from "./scout.js";

export const uciLine = (sans) => {
  const chess = new Chess();
  return sans.split(" ").map((san) => chess.move(san).lan);
};

// A repertoire from whole lines; the first line through a position is its mainline.
export function book(...lines) {
  const nodes = [{ id: "root", depth: 0 }];
  const byPath = new Map([["", "root"]]);
  for (const line of lines) {
    let path = "";
    uciLine(line).forEach((uci, i) => {
      const parent = byPath.get(path);
      path += `>${uci}`;
      if (byPath.has(path)) return;
      byPath.set(path, path);
      nodes.push({ id: path, parent_id: parent, uci, depth: i + 1, is_mainline: !nodes.some((n) => n.parent_id === parent) });
    });
  }
  return { rep: { id: lines[0] }, lookup: repertoireChildLookup(nodes) };
}
