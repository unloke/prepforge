import { launch, NAME, log, step, shots, VP, register, seed, watch, open, go, save, sleep, api } from "./lib.mjs";
const browser = await launch();
const shot = shots("screens");
const VIEWS = ["#/", "#/build", "#/analyze", "#/train", "#/games", "#/scout", "#/teams", "#/settings/account", "#/settings/appearance", "#/settings/board", "#/settings/engine"];
const report = [];
const probe = () => {
  const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.opacity !== "0" && !e.closest("[inert],[aria-hidden=true]"); };
  const name = (e) => (e.id ? "#" + e.id : e.tagName.toLowerCase() + "." + [...e.classList].slice(0, 3).join(".")) + " «" + (e.getAttribute("aria-label") || e.textContent || "").trim().slice(0, 24) + "»";
  const inter = [...document.querySelectorAll("button,a[href],input,select,textarea,summary,[role=button],[role=tab],[role=switch]")].filter(vis);
  const small = inter.filter((e) => { const r = e.getBoundingClientRect(); return (r.width < 24 || r.height < 24) && !["checkbox", "radio", "range"].includes(e.type); }).map((e) => { const r = e.getBoundingClientRect(); return `${name(e)} ${Math.round(r.width)}x${Math.round(r.height)}`; });
  const out = inter.filter((e) => { const r = e.getBoundingClientRect(); return r.right > innerWidth + 1 || r.left < -1; }).filter((e) => { let p = e.parentElement; while (p) { const o = getComputedStyle(p).overflowX; if (o === "auto" || o === "scroll" || o === "hidden") return false; p = p.parentElement; } return true; }).map(name);
  const clipped = [...document.querySelectorAll("button,h1,h2,h3,b,span,p,label")].filter((e) => vis(e) && e.children.length === 0 && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflow === "hidden" && e.clientWidth > 0).map((e) => name(e)).slice(0, 12);
  const covered = inter.filter((e) => { const r = e.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false; const t = document.elementFromPoint(x, y); return t && !e.contains(t) && !t.contains(e); }).map((e) => { const r = e.getBoundingClientRect(); return name(e) + " under " + name(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }).slice(0, 10);
  const fonts = [...document.querySelectorAll("body *")].filter((e) => vis(e) && [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())).map((e) => [parseFloat(getComputedStyle(e).fontSize), name(e)]).filter(([s]) => s < 11).slice(0, 8);
  return { overflow: document.documentElement.scrollWidth - innerWidth, small: small.slice(0, 14), out: out.slice(0, 8), clipped, covered, fonts, h1: [...document.querySelectorAll("h1")].filter(vis).map((e) => e.textContent.trim()) };
};
let AxeBuilder = null;
try { ({ AxeBuilder } = await import("@axe-core/playwright")); } catch {}
for (const who of ["visitor", "member"]) for (const [vp, opts] of Object.entries(VP)) {
  if (NAME === "webkit" && ["small", "tab"].includes(vp)) continue;
  const { isMobile, ...rest } = opts;
  const ctx = await browser.newContext({ ...rest, ...(isMobile ? { isMobile } : {}) });
  let ids = null;
  if (who === "member") { await register(ctx); ids = await seed(ctx); }
  const page = await ctx.newPage(); const errs = watch(page);
  await step(`${who} ${vp} open`, () => open(page));
  for (const v of VIEWS) {
    if (who === "visitor" && v.startsWith("#/settings/") && !v.endsWith("account")) continue;
    let hash = v;
    if (ids && v === "#/build") hash = `#/build?rep=${ids.w.repertoire_id}`;
    const tag = v.replace(/[#/]/g, "_") || "home";
    await go(page, hash); await sleep(who === "visitor" ? 1600 : 900);
    const r = await page.evaluate(probe).catch((e) => ({ err: e.message }));
    let axe = [];
    if (AxeBuilder && (vp === "desk" || vp === "phone")) axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa", "best-practice"]).analyze().then((a) => a.violations.map((x) => `${x.id}(${x.impact})x${x.nodes.length} ${x.nodes[0].target.join(" ").slice(0, 80)}`)).catch((e) => [e.message.slice(0, 80)]);
    report.push({ who, vp, v, ...r, axe, errs: errs.splice(0) });
    await shot(page, `${who}-${vp}-${tag}`);
    if (vp === "desk" || vp === "phone") {
      await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
      await sleep(150); await shot(page, `${who}-${vp}-${tag}-dark`);
      if (AxeBuilder && who === "member") { const c = await new AxeBuilder({ page }).withRules(["color-contrast"]).analyze().then((a) => a.violations.flatMap((x) => x.nodes.map((nn) => nn.target.join(" ").slice(0, 60)))).catch(() => []); if (c.length) report.at(-1).darkContrast = c.slice(0, 8); }
      await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });
    }
  }
  await ctx.close();
}
save("screens", report);
for (const r of report) log(`${r.who} ${r.vp} ${r.v}`, { ov: r.overflow, small: r.small, out: r.out, covered: r.covered, axe: r.axe, dark: r.darkContrast, fonts: r.fonts, h1: r.h1, errs: r.errs });
await browser.close();
