import { launch, NAME, log, step, shots, VP, register, seed, watch, open, go, sleep, api, move, load, sans, has, status, BASE } from "./lib.mjs";
const browser = await launch(); const shot = shots("flows2");
for (const [vp, opts] of [["desk", VP.desk], ["phone", VP.phone]]) {
const ctx = await browser.newContext(opts); await register(ctx); const { w, b } = await seed(ctx);
const page = await ctx.newPage(); const errs = watch(page);
const T = (s) => `${vp} ${s}`;
await open(page, "#/train"); await sleep(1500); await shot(page, vp + "-home");
log(T("home"), (await page.locator("#train-home").innerText()).replace(/\n+/g, " | ").slice(0, 400));
const sum = async () => (await api(ctx, "GET", "/api/train/smart/summary?mixed=true")).body;
const info = () => page.evaluate(() => ({ t: document.getElementById("train-banner-title").textContent, s: document.getElementById("train-banner-sub").textContent, line: document.getElementById("train-line-label").textContent, screen: document.getElementById("view-train").dataset.trainScreen }));
await step(T("start"), async () => { await page.locator("#start-train").click(); await sleep(2500); await shot(page, vp + "-first"); return info(); });
const answer = async (right = true) => {
  const i = await info(); let san = (i.t.match(/New move: (.+)/) || [])[1];
  const arrow = await page.evaluate(() => { const g = document.querySelectorAll("#train-annotations [data-uci], #train-annotations path"); return [...g].map((e) => e.getAttribute("data-uci") || e.getAttribute("class")).slice(0, 4); });
  return { i, san, arrow };
};
log(T("probe"), await answer());
// play through a session with the queue known from the API
await step(T("session"), async () => {
  const seen = []; let guard = 0;
  while (guard++ < 40) {
    const i = await info(); if (i.screen !== "session") break;
    const want = await page.evaluate(() => { const b = document.getElementById("train-board"); return b?.dataset.fen || null; });
    // hint three times shows the answer arrow; for new moves the title names it
    let san = (i.t.match(/New move: (.+)/) || [])[1];
    if (!san) { for (let k = 0; k < 3; k++) { const h = page.locator("#train-hint"); if (await h.isEnabled().catch(() => false)) await h.click(); await sleep(150); } san = ((await info()).s.match(/Play (.+)/) || [])[1]; }
    seen.push(`${i.t}/${i.line}`);
    if (!san) { await sleep(600); continue; }
    const fen = await page.evaluate(() => [...document.querySelectorAll("#train-board [data-square]")].map((e) => [e.dataset.square, e.getAttribute("aria-label")]));
    const mv = await page.evaluate((s) => { const m = s.replace(/[+#x!?]/g, ""); return m; }, san);
    let to = mv.slice(-2), from = null;
    if (mv.startsWith("O-O")) { const w1 = fen.some(([q, l]) => q === "e1" && /king/i.test(l || "")); const r = w1 ? "1" : "8"; from = "e" + r; to = (mv === "O-O-O" ? "c" : "g") + r; }
    else {
      const piece = { N: "knight", B: "bishop", R: "rook", Q: "queen", K: "king" }[mv[0]] || "pawn"; const black = /black/i.test(await page.locator("#train-turn-badge").textContent().catch(() => ""));
      for (const [sq, lab] of fen) { if (!lab || !new RegExp(piece, "i").test(lab) || !new RegExp(black ? "black" : "white", "i").test(lab)) continue; if (piece === "pawn" && mv.length === 3 && sq[0] !== mv[0]) continue; if (piece === "pawn" && mv.length === 2 && sq[0] !== to[0]) continue; await page.locator(`#train-board [data-square="${sq}"]`).click({ force: true }); await sleep(80); const legal = await page.locator(`#train-board [data-square="${to}"]`).evaluate((e) => /legal|target|dest|hint/i.test(e.className + e.innerHTML)); if (legal) { from = sq; break; } }
      if (from) { await page.locator(`#train-board [data-square="${to}"]`).click({ force: true }); await sleep(1500); continue; }
    }
    if (!from) { seen.push("no from " + san); break; }
    await page.locator(`#train-board [data-square="${from}"]`).click({ force: true }); await page.locator(`#train-board [data-square="${to}"]`).click({ force: true }); await sleep(1500);
  }
  return seen.slice(0, 60);
});
await sleep(1500); await shot(page, vp + "-result"); log(T("result"), (await page.locator("#train-summary").innerText().catch(() => "")).replace(/\n+/g, " | "));
log(T("summary"), JSON.stringify(await sum()).slice(0, 700));
await step(T("board labels"), async () => page.evaluate(() => [...document.querySelectorAll("#train-board [data-square]")].slice(0, 3).map((e) => e.outerHTML.slice(0, 200))));
log(T("errors"), errs);
await ctx.close(); }
await browser.close();
