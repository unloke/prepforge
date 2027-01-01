// Review tool only (delete before the PR): a demo player with three openings,
// five days of practice behind them, reviews due today, a team and a share.
const BASE = process.env.E2E_BASE_URL;
const jar = {};
const call = async (path, body, method = body ? "POST" : "GET") => {
  const res = await fetch(BASE + path, { method, headers: { "Content-Type": "application/json", cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join("; "), "X-CSRF-Token": jar.pf_csrf || "" }, body: body && JSON.stringify(body) });
  for (const c of res.headers.getSetCookie()) { const [kv] = c.split(";"); const i = kv.indexOf("="); jar[kv.slice(0, i)] = kv.slice(i + 1); }
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
};
const REPS = [
  ["Italian Game", "white", `1. e4 e5 (1... c5 2. Nf3 d6 (2... Nc6 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3) 3. d4 cxd4 4. Nxd4 Nf6 5. Nc3) (1... e6 2. d4 d5 3. Nc3 Nf6 4. Bg5) (1... c6 2. d4 d5 3. e5 Bf5 4. Nf3) 2. Nf3 Nc6 (2... Nf6 3. Nxe5 d6 4. Nf3 Nxe4 5. d4) 3. Bc4 Bc5 (3... Nf6 4. d3 Be7 5. O-O O-O 6. Re1) 4. c3 Nf6 5. d3 d6 6. O-O a6 (6... O-O 7. Re1 a6 8. a4) 7. Re1 Ba7 8. a4 *`],
  ["Caro-Kann", "black", `1. e4 c6 2. d4 (2. Nc3 d5 3. Nf3 Bg4 4. h3 Bxf3 5. Qxf3 e6) 2... d5 3. e5 (3. Nc3 dxe4 4. Nxe4 Bf5 5. Ng3 Bg6 6. h4 h6) (3. exd5 cxd5 4. Bd3 Nc6 5. c3 Nf6) 3... Bf5 4. Nf3 e6 5. Be2 Nd7 6. O-O Ne7 *`],
  ["Queen's Gambit Declined", "black", `1. d4 d5 2. c4 (2. Nf3 Nf6 3. Bf4 c5) 2... e6 3. Nc3 (3. Nf3 Nf6 4. g3 Be7) 3... Nf6 4. Bg5 Be7 5. e3 O-O 6. Nf3 h6 7. Bh4 b6 *`],
];
await call("/api/csrf");
await call("/api/auth/register", { email: `demo-${Date.now()}@example.com`, password: "design-tour-pass-12", display_name: "Mika" });
const reps = [];
for (const [name, color, pgn] of process.env.SEED_EMPTY ? [] : REPS) reps.push((await call("/api/repertoires/import-pgn", { name, color, pgn })).repertoire_id);
let n = 0;
for (let day = Number(process.env.SEED_DAYS || 6); day >= 1; day--) for (const rep of reps.slice(0, 2)) {
  const s = await call("/api/train/smart/start", { repertoire_id: rep, fresh: true });
  const at = (i) => new Date(Date.now() - day * 864e5 + i * 9000).toISOString();
  const attempts = (s.cards || []).flatMap((c) => c.targets).map((t, i) => ({ node_id: t.node_id, correct: (i + day) % 6 !== 0, answered_at: at(i), utc_offset: 0, attempt_uuid: `seed-${n++}` }));
  if (attempts.length) await call("/api/train/smart/sync", { session_id: s.session_id, session_generation: s.session_generation, attempts, card_index: s.cards.length });
}
const team = process.env.SEED_EMPTY ? {} : await call("/api/teams", { name: "Riverside Juniors" });
const dash = await call("/api/dashboard");
console.error(JSON.stringify({ today: dash.today, streak: dash.streak ?? dash.streak_days, team: team.id }), JSON.stringify(dash).slice(0, 900));
const u = new URL(BASE);
console.log(JSON.stringify({ cookies: Object.entries(jar).map(([name, value]) => ({ name, value, domain: u.hostname, path: "/", expires: -1, httpOnly: name !== "pf_csrf", secure: false, sameSite: "Lax" })), origins: [], reps }));
