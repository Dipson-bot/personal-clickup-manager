// Charts you can point at and click. A chart's <svg> carries data-cx (JSON) describing what it draws:
//   { t: title, d: [dates], s: [{ n: name, v: [values], p: [values before], lb: lower is better, k: "sum"|"avg", f: "pct"|"ms"|"kb"|"n" }],
//     goal, gl: goal is a ceiling (1) or floor (0), g: [x0, x1, yTop, yBottom, min, max, W] geometry in viewBox units (hover), nh: no hover }
// Hover shows the nearest day; a click (or a [data-cx-for] "Explain" button) shows what the chart says in plain words.
(function () {
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const fmt = (v, f) => {
    if (v == null || !isFinite(v)) return "-";
    if (f === "pct") return (Math.round(v * 10) / 10) + "%";
    if (f === "ms") return v >= 1000 ? (Math.round(v / 100) / 10) + " s" : Math.round(v) + " ms";
    if (f === "kb") return v >= 1024 ? (Math.round(v / 102.4) / 10) + " MB" : Math.round(v) + " KB";
    if (f === "h") return (Math.round(v / 360000) / 10) + " h";
    if (f === "dec") return String(Math.round(v * 10) / 10);
    return Math.abs(v) >= 10000 ? (Math.round(v / 100) / 10) + "k" : String(Math.round(v * 10) / 10).replace(/\.0$/, "");
  };
  const day = (d) => { if (!d) return ""; const t = new Date(/^\d{4}-\d{2}$/.test(d) ? d + "-15T12:00:00" : /^\d{4}-\d{2}-\d{2}$/.test(d) ? d + "T12:00:00" : d); return isNaN(t) ? String(d) : /^\d{4}-\d{2}$/.test(d) ? t.toLocaleDateString(undefined, { month: "long", year: "numeric" }) : t.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" }); };
  const nums = (a) => (a || []).filter((v) => v != null && isFinite(v));
  const sum = (a) => nums(a).reduce((x, v) => x + v, 0);
  const avg = (a) => { const n = nums(a); return n.length ? sum(n) / n.length : null; };

  // Plain-words reading of one chart: { verdict: "good"|"bad"|"flat"|"none", head, lines[] }. Pure (tested).
  function explain(cx) {
    const s = (cx.s || [])[0], d = cx.d || [];
    if (!s || nums(s.v).length < 1) return { verdict: "none", head: "No numbers yet", lines: ["This chart fills in as the numbers come in."] };
    const f = s.f, lb = !!s.lb, total = s.k !== "avg", word = String(s.n || cx.t || "the number").replace(/ (per|by) (day|week|month)$/i, "");
    // cx.pl: the last point is a period still going (this week) - left out of the trend and best/weakest
    const v = cx.pl && s.v.length > 1 ? s.v.slice(0, -1).concat([null]) : s.v;
    const better = (chg) => (Math.abs(chg) < 3 ? "flat" : (chg > 0) !== lb ? "good" : "bad");
    const lines = [];
    if (cx.pl && s.v[s.v.length - 1] != null) lines.push("The last bar is still going (" + fmt(s.v[s.v.length - 1], f) + " so far), so it isn't counted below.");
    const first = d.find((x, i) => v[i] != null), last = [...d].reverse().find((x, i) => v[d.length - 1 - i] != null);
    lines.push("It shows " + word.charAt(0).toLowerCase() + word.slice(1) + (first ? " for each " + (cx.per || (/^\d{4}-\d{2}$/.test(first) ? "month" : "day")) + " from " + day(first) + " to " + day(last) : "") + "." + (lb ? " Lower is better here." : ""));
    const cur = total ? sum(v) : avg(v);
    let verdict = "flat", head = "";
    if (nums(s.p).length) {
      const before = total ? sum(s.p) : avg(s.p), chg = before ? ((cur - before) / Math.abs(before)) * 100 : cur ? 100 : 0;
      verdict = better(chg);
      lines.push((total ? "In total " : "On average ") + fmt(cur, f) + ", against " + fmt(before, f) + " in the period before: " + (Math.abs(chg) < 3 ? "about the same" : (chg > 0 ? "up " : "down ") + Math.round(Math.abs(chg)) + "%") + ".");
      head = verdict === "good" ? "Going well: better than the period before" : verdict === "bad" ? "Getting worse than the period before" : "About the same as the period before";
    } else lines.push((total ? "In total " : "On average ") + fmt(cur, f) + ".");
    // lately: the last third against the first third of the chart
    const n = nums(v).length;
    if (n >= 6) {
      const live = v.filter((x) => x != null), k = Math.max(2, Math.floor(live.length / 3));
      const a = avg(live.slice(0, k)), b = avg(live.slice(-k)), chg = a ? ((b - a) / Math.abs(a)) * 100 : b ? 100 : 0, w = better(chg);
      lines.push(w === "flat" ? "Over the chart it has stayed about level." : "Over the chart it has been " + (chg > 0 ? "rising" : "falling") + " (" + (chg > 0 ? "+" : "") + Math.round(chg) + "% from the start to the end), which is " + (w === "good" ? "a good sign." : "worth watching."));
      if (!head) { verdict = w; head = w === "good" ? "Going well lately" : w === "bad" ? "Getting worse lately" : "Steady"; }
      let hi = -1, lo = -1;
      v.forEach((x, i) => { if (x == null) return; if (hi < 0 || x > v[hi]) hi = i; if (lo < 0 || x < v[lo]) lo = i; });
      const best = lb ? lo : hi, worst = lb ? hi : lo;
      if (v[best] !== v[worst]) lines.push("Best: " + day(d[best]) + " (" + fmt(v[best], f) + "). Weakest: " + day(d[worst]) + " (" + fmt(v[worst], f) + ").");
    }
    if (cx.goal != null) {
      const ok = nums(v).filter((x) => (cx.gl ? x <= cx.goal : x >= cx.goal)).length;
      lines.push(ok + " of " + n + " met the goal (" + (cx.gl ? "under " : "at least ") + fmt(cx.goal, f) + ").");
    }
    for (const o of (cx.s || []).slice(1)) {
      if (!nums(o.v).length) continue;
      const c2 = o.k === "avg" ? avg(o.v) : sum(o.v), p2 = nums(o.p).length ? (o.k === "avg" ? avg(o.p) : sum(o.p)) : null;
      lines.push(o.n + ": " + fmt(c2, o.f) + (p2 != null && p2 ? " (" + (c2 >= p2 ? "up " : "down ") + Math.round(Math.abs(((c2 - p2) / p2) * 100)) + "% from " + fmt(p2, o.f) + ")" : "") + ".");
    }
    if (!head) head = n < 6 ? "Not enough days yet to call a trend" : "Steady";
    if (n < 6 && !nums(s.p).length) verdict = "none";
    return { verdict, head, lines };
  }

  // ---------- the page side ----------
  if (typeof document === "undefined") { if (typeof module !== "undefined") module.exports = { explain, fmt }; return; }
  const css = document.createElement("style");
  css.textContent = ".cx-tip{position:fixed;z-index:2147483000;pointer-events:none;background:var(--card,#fff);color:var(--text,#111);border:1px solid var(--border,#ddd);border-radius:8px;padding:6px 9px;font:12px/1.4 system-ui,sans-serif;box-shadow:0 6px 18px rgba(0,0,0,.14);max-width:240px}" +
    ".cx-tip b{display:block;font-size:11px;color:var(--muted,#666);font-weight:600}.cx-tip .pv{color:var(--muted,#777)}" +
    "svg[data-cx]{cursor:pointer}svg[data-cx]:not([data-cx-nh]):hover{outline:1px dashed rgba(99,102,241,.35);outline-offset:2px;border-radius:4px}" +
    ".cx-card{position:fixed;z-index:2147483001;width:min(380px,92vw);background:var(--card,#fff);color:var(--text,#111);border:1px solid var(--border,#ddd);border-radius:12px;padding:12px 14px;font:13px/1.5 system-ui,sans-serif;box-shadow:0 12px 32px rgba(0,0,0,.2)}" +
    ".cx-card h4{margin:0 26px 6px 0;font-size:14px}.cx-card h4.good{color:#15803d}.cx-card h4.bad{color:#dc2626}.cx-card p{margin:4px 0}.cx-card .cx-x{position:absolute;top:6px;right:8px;border:0;background:none;font-size:16px;cursor:pointer;color:var(--muted,#777)}" +
    ".cx-card small{display:block;color:var(--muted,#777);margin-bottom:4px}.cx-btn{font:inherit;font-size:11.5px;border:1px solid var(--border,#ddd);background:none;border-radius:999px;padding:1px 8px;cursor:pointer;color:var(--muted,#666)}.cx-btn:hover{color:var(--text,#111)}.cx-wrap{display:block;position:relative}.cx-wrap>.cx-btn{display:block;margin:0 0 4px auto}.wk-legend .cx-btn{margin-left:auto}";
  document.head.appendChild(css);
  const parse = (el) => { try { return JSON.parse(el.getAttribute("data-cx")); } catch (e) { return null; } };
  let tip = null, card = null;
  const hideTip = () => { if (tip) tip.hidden = true; document.querySelectorAll(".cx-dot").forEach((x) => x.remove()); };
  document.addEventListener("mousemove", (e) => {
    const svg = e.target && e.target.closest && e.target.closest("svg[data-cx]");
    if (!svg || svg.hasAttribute("data-cx-nh")) { hideTip(); return; }
    if (!svg.__cxT) { svg.__cxT = 1; svg.querySelectorAll("title").forEach((t) => t.remove()); } // the slow browser tooltips: this one replaces them
    const cx = parse(svg); if (!cx || !cx.g || !cx.s || !cx.s[0]) return;
    const [x0, x1, yT, yB, mn, mx, W] = cx.g, v = cx.s[0].v || [], n = v.length; if (n < 1) return;
    const b = svg.getBoundingClientRect(), vx = ((e.clientX - b.left) / b.width) * W;
    const i = Math.max(0, Math.min(n - 1, Math.round(((vx - x0) / ((x1 - x0) || 1)) * Math.max(1, n - 1))));
    if (v[i] == null) { hideTip(); return; }
    const s = cx.s[0], p = s.p && s.p.length ? s.p[i - (n - s.p.length)] : null;
    if (!tip) { tip = document.createElement("div"); tip.className = "cx-tip"; document.body.appendChild(tip); }
    tip.innerHTML = "<b>" + esc(day((cx.d || [])[i])) + "</b>" + esc(s.n || cx.t || "") + ": <strong>" + esc(fmt(v[i], s.f)) + "</strong>" + (p != null ? '<div class="pv">period before: ' + esc(fmt(p, s.f)) + "</div>" : "");
    tip.hidden = false;
    const w = tip.offsetWidth, h = tip.offsetHeight;
    tip.style.left = Math.max(4, Math.min(innerWidth - w - 4, e.clientX + 14 + w > innerWidth ? e.clientX - w - 14 : e.clientX + 14)) + "px";
    tip.style.top = Math.max(4, e.clientY - h - 10) + "px";
    const x = x0 + (n < 2 ? (x1 - x0) / 2 : (i / (n - 1)) * (x1 - x0)), y = yB - ((v[i] - mn) / ((mx - mn) || 1)) * (yB - yT);
    let dot = svg.querySelector(".cx-dot");
    if (!dot) { dot = document.createElementNS("http://www.w3.org/2000/svg", "circle"); dot.setAttribute("class", "cx-dot"); dot.setAttribute("r", "4"); dot.setAttribute("fill", "#6366f1"); dot.setAttribute("stroke", "#fff"); dot.setAttribute("stroke-width", "1.5"); dot.setAttribute("pointer-events", "none"); dot.setAttribute("vector-effect", "non-scaling-stroke"); svg.appendChild(dot); }
    dot.setAttribute("cx", x.toFixed(1)); dot.setAttribute("cy", y.toFixed(1));
  }, true);
  const closeCard = () => { if (card) { card.remove(); card = null; } };
  function show(cx, at) {
    closeCard();
    const r = explain(cx);
    card = document.createElement("div"); card.className = "cx-card"; card.setAttribute("role", "dialog");
    card.innerHTML = '<button type="button" class="cx-x" aria-label="Close">×</button><small>' + esc(cx.t || "This chart") + '</small><h4 class="' + r.verdict + '">' + (r.verdict === "good" ? "📈 " : r.verdict === "bad" ? "📉 " : "➖ ") + esc(r.head) + "</h4>" + r.lines.map((l) => "<p>" + esc(l) + "</p>").join("");
    document.body.appendChild(card);
    card.querySelector(".cx-x").onclick = closeCard;
    const w = card.offsetWidth, h = card.offsetHeight;
    card.style.left = Math.max(8, Math.min(innerWidth - w - 8, at.x - w / 2)) + "px";
    card.style.top = (at.y + 12 + h > innerHeight ? Math.max(8, at.y - h - 12) : at.y + 12) + "px";
  }
  document.addEventListener("click", (e) => {
    if (card && card.contains(e.target)) return;
    const btn = e.target.closest && e.target.closest("[data-cx-for]");
    const svg = btn ? (btn.closest(btn.getAttribute("data-cx-for")) || document).querySelector("[data-cx]") : e.target.closest && !e.target.closest(".hit, .bc-leg") && e.target.closest("svg[data-cx]");
    if (!svg) { closeCard(); return; }
    const cx = parse(svg); if (!cx) return;
    e.preventDefault(); e.stopPropagation();
    show(cx, { x: e.clientX, y: e.clientY });
  }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && card) { closeCard(); e.stopPropagation(); } }, true);
  document.addEventListener("scroll", () => { hideTip(); }, true);
  // An attribute value for data-cx (already escaped for a double-quoted HTML attribute).
  const attr = (o) => ' data-cx="' + esc(JSON.stringify(o)) + '"';
  window.PcmChartExplain = { explain, fmt, attr, show };
})();
