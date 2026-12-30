// "game" / "games": the noun alone, for markup that styles the number apart.
export function nounOf(n, one, many = `${one}s`) {
  return Number(n) === 1 ? one : many;
}

// "1 game" / "3 games". `many` defaults to singular + "s".
export function countOf(n, one, many = `${one}s`) {
  return `${n} ${nounOf(n, one, many)}`;
}

// What a PGN import says about the chapters it could not place and the lines it
// had to cut short; "" when it took everything.
export function leftOutNote(names = []) {
  if (!names.length) return "";
  return ` · Left out ${names.length}: ${names.slice(0, 2).join(", ")}${names.length > 2 ? "…" : ""}`;
}
