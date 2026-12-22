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
    return Math.abs(v) >= 999950 ? (Math.round(v / 1e5) / 10) + "M" : Math.abs(v) >= 10000 ? (Math.round(v / 100) / 10) + "k" : String(Math.round(v * 10) / 10).replace(/\.0$/, "");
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
    // Two readings, both said plainly: the whole chart (first third against last third) and the most recent stretch
    // (the last 7 days against the 7 before; for weeks/months the last quarter). A dip at the end is never hidden.
    const n = nums(v).length;
    let whole = "", recent = "";
    if (n >= 6) {
      const live = v.filter((x) => x != null), k = Math.max(2, Math.floor(live.length / 3));
      const a = avg(live.slice(0, k)), b = avg(live.slice(-k)), chg = a ? ((b - a) / Math.abs(a)) * 100 : b ? 100 : 0;
      whole = better(chg);
      lines.push(whole === "flat" ? "Across the whole chart it stayed about level." : "Across the whole chart it went " + (chg > 0 ? "up" : "down") + " (" + (chg > 0 ? "+" : "") + Math.round(chg) + "% from the start to the end).");
      // lately = which way the last 7 days run (a straight-line fit through them), so a fall at the very end shows
      const daily = !cx.per || cx.per === "day", r = daily ? 7 : Math.max(3, Math.floor(live.length / 4));
      if (live.length >= r + 3) {
        const ys = live.slice(-r), mx = (r - 1) / 2, my = avg(ys);
        let sxy = 0, sxx = 0; ys.forEach((y, i) => { sxy += (i - mx) * (y - my); sxx += (i - mx) * (i - mx); });
        const slope = sxx ? sxy / sxx : 0, from = my - slope * mx, to = my + slope * mx, c2 = from ? ((to - from) / Math.abs(from)) * 100 : to ? 100 : 0;
        recent = better(Math.abs(c2) < 8 ? 0 : c2);
        const unit = (cx.per || "day").split(" ")[0], span = daily ? "the last 7 days" : "the last " + r + " " + unit + "s";
        lines.push(recent === "flat" ? "Over " + span + " it held about level." : "Over " + span + " it has been going " + (c2 > 0 ? "up" : "down") + " (from about " + fmt(f ? from : Math.round(from), f) + " to about " + fmt(f ? to : Math.round(to), f) + ")" + (recent === "good" ? "." : ": worth watching."));
      }
      let hi = -1, lo = -1;
      v.forEach((x, i) => { if (x == null) return; if (hi < 0 || x > v[hi]) hi = i; if (lo < 0 || x < v[lo]) lo = i; });
      const best = lb ? lo : hi, worst = lb ? hi : lo;
      if (v[best] !== v[worst]) lines.push("Best: " + day(d[best]) + " (" + fmt(v[best], f) + "). Weakest: " + day(d[worst]) + " (" + fmt(v[worst], f) + ").");
    }
    // the headline: the period (against before, else the whole chart), and the recent stretch when it disagrees
    const overall = head ? verdict : whole;
    if (overall && recent && overall !== recent && recent !== "flat" && overall !== "flat") {
      verdict = "mixed";
      head = overall === "good" ? "Better over the period, but slipping lately" : "Worse over the period, but improving lately";
    } else if (!head && overall) {
      verdict = overall === "flat" && recent && recent !== "flat" ? recent : overall;
      head = verdict === "good" ? (recent === "good" ? "Going well, and still improving lately" : "Going well") : verdict === "bad" ? "Getting worse" : "Steady";
    } else if (head && recent && recent === overall && recent !== "flat") head += recent === "good" ? ", and still improving lately" : ", and still slipping lately";
    else if (head && overall === "flat" && recent && recent !== "flat") { verdict = "mixed"; head = "About the same as before, but " + (recent === "good" ? "improving" : "slipping") + " lately"; }
    if (cx.note) lines.unshift(cx.note);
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
  css.textContent = ".cx-tip{position:fixed;z-index:2147483002;pointer-events:none;background:var(--card,#fff);color:var(--text,#111);border:1px solid var(--border,#ddd);border-radius:8px;padding:6px 9px;font:12px/1.4 system-ui,sans-serif;box-shadow:0 6px 18px rgba(0,0,0,.14);max-width:240px}" +
    ".cx-tip b{display:block;font-size:11px;color:var(--muted,#666);font-weight:600}.cx-tip .pv{color:var(--muted,#777)}" +
    "svg[data-cx]{cursor:pointer}svg[data-cx]:not([data-cx-nh]):hover{outline:1px dashed rgba(99,102,241,.35);outline-offset:2px;border-radius:4px}" +
    ".cx-card{position:fixed;z-index:2147483001;width:min(380px,92vw);background:var(--card,#fff);color:var(--text,#111);border:1px solid var(--border,#ddd);border-radius:12px;padding:12px 14px;font:13px/1.5 system-ui,sans-serif;box-shadow:0 12px 32px rgba(0,0,0,.2)}" +
    ".cx-card h4{margin:0 26px 6px 0;font-size:14px}.cx-card h4.good{color:#15803d}.cx-card h4.bad{color:#dc2626}.cx-card h4.mixed{color:#b45309}.cx-sel{fill:rgba(99,102,241,.14);pointer-events:none}.cx-card .cx-mini{display:block;margin:4px 0 6px;color:var(--text,#111)}.cx-zoom{display:flex;gap:6px;margin-top:8px}.cx-card .cx-hint{color:var(--muted,#777);font-size:12px;margin-top:6px}.cx-card p{margin:4px 0}.cx-card .cx-x{position:absolute;top:6px;right:8px;border:0;background:none;font-size:16px;cursor:pointer;color:var(--muted,#777)}" +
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
  const closeCard = () => { if (card) { card.remove(); card = null; } document.querySelectorAll(".cx-sel").forEach((x) => x.remove()); };
  // The zoomed days drawn bigger in the card: a chart of its own (hover works on it too).
  function mini(cx) {
    const s0 = cx.s && cx.s[0], v = (s0 && s0.v) || [], n = v.length;
    if (n < 2) return "";
    const p = s0.p && s0.p.length ? s0.p : null, off = p ? n - p.length : 0;
    const vals = v.concat(p || []).filter((x) => x != null && isFinite(x));
    if (!vals.length) return "";
    let mn = Math.min(...vals), mx = Math.max(...vals);
    if (mn === mx) { mn -= 1; mx += 1; }
    const W = 340, H = 140, x0 = 8, x1 = W - 8, yT = 14, yB = H - 20;
    const X = (i) => x0 + (i / (n - 1)) * (x1 - x0), Y = (val) => yB - ((val - mn) / (mx - mn)) * (yB - yT);
    const path = (arr, o, a) => { let d = ""; arr.forEach((val, i) => { if (val == null) return; d += (d ? "L" : "M") + X(i + o).toFixed(1) + " " + Y(val).toFixed(1); }); return d ? '<path d="' + d + '" fill="none" ' + a + "/>" : ""; };
    const dots = n <= 45 ? v.map((val, i) => val == null ? "" : '<circle cx="' + X(i).toFixed(1) + '" cy="' + Y(val).toFixed(1) + '" r="2.2" fill="#6366f1"/>').join("") : "";
    const lab = (x, y, t, anc) => '<text x="' + x + '" y="' + y + '" font-size="10" fill="currentColor" opacity=".6" text-anchor="' + anc + '">' + esc(t) + "</text>";
    return '<svg class="cx-mini" viewBox="0 0 ' + W + " " + H + '" width="100%"' + attr({ ...cx, s: [s0], g: [x0, x1, yT, yB, mn, mx, W] }) + ">" +
      '<line x1="' + x0 + '" x2="' + x1 + '" y1="' + yB + '" y2="' + yB + '" stroke="currentColor" opacity=".15"/>' +
      (p ? path(p, off, 'stroke="#94a3b8" stroke-width="1.5" stroke-dasharray="4 3"') : "") + path(v, 0, 'stroke="#6366f1" stroke-width="2"') + dots +
      lab(x0, 10, fmt(mx, s0.f), "start") + lab(x0, yB - 3, fmt(mn, s0.f), "start") +
      lab(x0, H - 6, day((cx.d || [])[0]), "start") + lab(x1, H - 6, day((cx.d || [])[n - 1]), "end") + "</svg>";
  }
  // src: { svg, cx (the whole chart), lo, hi } - what the zoom buttons and the wheel work on.
  function show(cx, at, src) {
    const prev = card && src && card.__src === src ? { left: card.style.left, top: card.style.top } : null;
    if (card) card.remove();
    card = null;
    const r = explain(cx);
    card = document.createElement("div"); card.className = "cx-card"; card.setAttribute("role", "dialog");
    card.__src = src || null;
    const zoomable = src && src.cx.g && (src.cx.s[0].v || []).length > 4;
    card.innerHTML = '<button type="button" class="cx-x" aria-label="Close">×</button><small>' + esc(cx.t || "This chart") + '</small><h4 class="' + r.verdict + '">' + (r.verdict === "good" ? "📈 " : r.verdict === "bad" ? "📉 " : r.verdict === "mixed" ? "↕ " : "➖ ") + esc(r.head) + "</h4>" +
      (cx.sub ? mini(cx) : "") + r.lines.map((l) => "<p>" + esc(l) + "</p>").join("") +
      (zoomable ? '<div class="cx-zoom"><button type="button" class="cx-btn" data-z="in" title="Fewer days, bigger">＋ Zoom in</button><button type="button" class="cx-btn" data-z="out" title="More days">－ Zoom out</button>' + (cx.sub ? '<button type="button" class="cx-btn" data-z="all">Whole period</button>' : "") + "</div>" +
        '<p class="cx-hint">' + (cx.sub ? "Only these days. " : "") + "Zoom: pinch the trackpad or hold Ctrl and scroll on the chart, or drag across it.</p>" : "");
    document.body.appendChild(card);
    card.querySelector(".cx-x").onclick = closeCard;
    card.querySelectorAll("[data-z]").forEach((b) => { b.onclick = (e) => {
      e.stopPropagation();
      const n = src.cx.s[0].v.length, span = src.hi - src.lo, mid = (src.lo + src.hi) / 2, z = b.dataset.z;
      if (z === "all") { zoomTo(src, 0, n - 1); return; }
      const ns = z === "in" ? Math.max(2, Math.round(span * 0.6)) : Math.min(n - 1, Math.max(span + 2, Math.round(span * 1.6)));
      zoomTo(src, Math.round(mid - ns / 2), Math.round(mid - ns / 2) + ns);
    }; });
    if (prev) { card.style.left = prev.left; card.style.top = prev.top; return; }
    const w = card.offsetWidth, h = card.offsetHeight;
    card.style.left = Math.max(8, Math.min(innerWidth - w - 8, at.x - w / 2)) + "px";
    card.style.top = (at.y + 12 + h > innerHeight ? Math.max(8, at.y - h - 12) : at.y + 12) + "px";
  }
  const srcFor = (svg) => {
    if (card && card.__src && card.__src.svg === svg) return card.__src;
    const cx = parse(svg); if (!cx || !cx.s || !cx.s[0]) return null;
    return { svg, cx, lo: 0, hi: Math.max(0, (cx.s[0].v || []).length - 1) };
  };
  // Show days lo..hi of the chart (marked on it while the card is open); all of them = the whole chart.
  function zoomTo(src, lo, hi, at) {
    const n = src.cx.s[0].v.length;
    let span = Math.max(2, Math.min(n - 1, hi - lo));
    lo = Math.max(0, Math.min(n - 1 - span, lo)); hi = lo + span;
    src.lo = lo; src.hi = hi;
    document.querySelectorAll(".cx-sel").forEach((x) => x.remove());
    const whole = lo === 0 && hi === n - 1;
    if (!whole && src.cx.g) {
      const [x0, x1, yT, yB] = src.cx.g, X = (i) => x0 + (n < 2 ? 0 : (i / (n - 1)) * (x1 - x0));
      const rr = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      rr.setAttribute("class", "cx-sel"); rr.setAttribute("x", X(lo).toFixed(1)); rr.setAttribute("width", Math.max(1, X(hi) - X(lo)).toFixed(1)); rr.setAttribute("y", yT); rr.setAttribute("height", yB - yT);
      src.svg.insertBefore(rr, src.svg.firstChild);
    }
    const b = src.svg.getBoundingClientRect();
    show(whole ? src.cx : subset(src.cx, lo, hi), at || { x: b.left + b.width / 2, y: b.bottom }, src);
  }
  // Drag across a chart: the reading for just those days (the chart's "zoom").
  const idxAt = (svg, cx, clientX) => { const [x0, x1, , , , , W] = cx.g, n = (cx.s[0].v || []).length, b = svg.getBoundingClientRect(), vx = ((clientX - b.left) / b.width) * W; return Math.max(0, Math.min(n - 1, Math.round(((vx - x0) / ((x1 - x0) || 1)) * Math.max(1, n - 1)))); };
  function subset(cx, a, b) {
    const lo = Math.min(a, b), hi = Math.max(a, b), n = (cx.s[0].v || []).length, d = cx.d || [];
    const cut = (arr, off) => { const out = []; for (let i = lo; i <= hi; i++) { const j = i - off; out.push(j >= 0 && j < arr.length ? arr[j] : null); } return out; };
    return { ...cx, sub: 1, pl: 0, t: (cx.t || "This chart") + " · " + day(d[lo]) + " to " + day(d[hi]), d: d.slice(lo, hi + 1), s: cx.s.map((x) => ({ ...x, v: cut(x.v || [], 0), p: x.p && x.p.length ? cut(x.p, n - x.p.length) : [] })) };
  }
  let drag = null, dragged = false;
  document.addEventListener("mousedown", (e) => {
    const svg = e.button === 0 && e.target.closest && !e.target.closest(".hit, .bc-leg") && e.target.closest("svg[data-cx]");
    if (!svg) return; // a chart with its own hover (data-cx-nh) still drags to zoom when it gives its geometry (g)
    const cx = parse(svg); if (!cx || !cx.g || !cx.s || !cx.s[0]) return;
    e.preventDefault(); drag = { svg, cx, i0: idxAt(svg, cx, e.clientX), i1: null }; dragged = false;
  }, true);
  document.addEventListener("mousemove", (e) => {
    if (!drag) return;
    const i1 = idxAt(drag.svg, drag.cx, e.clientX); if (i1 === drag.i1) return; drag.i1 = i1;
    const [x0, x1, yT, yB] = drag.cx.g, n = drag.cx.s[0].v.length, X = (i) => x0 + (n < 2 ? 0 : (i / (n - 1)) * (x1 - x0));
    let r = drag.svg.querySelector(".cx-sel");
    if (!r) { r = document.createElementNS("http://www.w3.org/2000/svg", "rect"); r.setAttribute("class", "cx-sel"); drag.svg.insertBefore(r, drag.svg.firstChild); }
    const a = X(Math.min(drag.i0, i1)), b = X(Math.max(drag.i0, i1));
    r.setAttribute("x", a.toFixed(1)); r.setAttribute("width", Math.max(1, b - a).toFixed(1)); r.setAttribute("y", yT); r.setAttribute("height", yB - yT);
  }, true);
  document.addEventListener("mouseup", (e) => {
    if (!drag) return;
    const dd = drag; drag = null;
    if (dd.i1 == null || Math.abs(dd.i1 - dd.i0) < 2) { const sel = dd.svg.querySelector(".cx-sel"); if (sel) sel.remove(); return; }
    dragged = true;
    const inCard = card && card.contains(dd.svg), src = inCard && card.__src ? card.__src : srcFor(dd.svg);
    // Dragged on the zoomed chart in the card: those days of the whole chart.
    const lo = inCard && card.__src ? src.lo + Math.min(dd.i0, dd.i1) : Math.min(dd.i0, dd.i1), hi = inCard && card.__src ? src.lo + Math.max(dd.i0, dd.i1) : Math.max(dd.i0, dd.i1);
    if (src) zoomTo(src, lo, hi, { x: e.clientX, y: e.clientY });
  }, true);
  // Pinch on a trackpad (Chrome sends it as Ctrl + wheel) or Ctrl + scroll: zoom around the pointer.
  document.addEventListener("wheel", (e) => {
    if (!e.ctrlKey || !e.target.closest) return;
    const svg = e.target.closest("svg[data-cx]");
    if (!svg) return;
    const inCard = card && card.contains(svg);
    const src = inCard ? card.__src : srcFor(svg);
    if (!src || !src.cx.g || (src.cx.s[0].v || []).length < 5) return;
    e.preventDefault();
    const n = src.cx.s[0].v.length, span = src.hi - src.lo, b = svg.getBoundingClientRect();
    const f = inCard ? Math.max(0, Math.min(1, (e.clientX - b.left) / b.width)) : (idxAt(svg, src.cx, e.clientX) - src.lo) / (span || 1);
    const ns = e.deltaY < 0 ? Math.max(2, Math.min(span - 1, Math.round(span * 0.8))) : Math.min(n - 1, Math.max(span + 1, Math.round(span * 1.25)));
    if (ns === span) return;
    const c = src.lo + Math.max(0, Math.min(1, f)) * span, lo = Math.round(c - f * ns);
    zoomTo(src, lo, lo + ns, { x: e.clientX, y: e.clientY });
  }, { capture: true, passive: false });
  document.addEventListener("click", (e) => {
    if (dragged) { dragged = false; e.preventDefault(); e.stopPropagation(); return; }
    if (card && card.contains(e.target)) return;
    const btn = e.target.closest && e.target.closest("[data-cx-for]");
    const svg = btn ? (btn.closest(btn.getAttribute("data-cx-for")) || document).querySelector("[data-cx]") : e.target.closest && !e.target.closest(".hit, .bc-leg") && e.target.closest("svg[data-cx]");
    if (!svg) { closeCard(); return; }
    const cx = parse(svg); if (!cx) return;
    e.preventDefault(); e.stopPropagation();
    document.querySelectorAll(".cx-sel").forEach((x) => x.remove());
    show(cx, { x: e.clientX, y: e.clientY }, cx.s && cx.s[0] ? { svg, cx, lo: 0, hi: Math.max(0, (cx.s[0].v || []).length - 1) } : null);
  }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.defaultPrevented && card) { closeCard(); e.stopPropagation(); } }, true);
  document.addEventListener("scroll", () => { hideTip(); }, true);
  // An attribute value for data-cx (already escaped for a double-quoted HTML attribute).
  const attr = (o) => ' data-cx="' + esc(JSON.stringify(o)) + '"';
  window.PcmChartExplain = { explain, fmt, attr, show, subset };
})();
