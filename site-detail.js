// Site monitor › click a site: its own page - how it is doing now, its last 30 days
// (uptime, reply time, PageSpeed score, page size), the trend, and what to fix next.
// History comes from background siteHistRecord (storage siteHist), one row a day;
// PageSpeed (mobile + desktop + real-user Core Web Vitals) from storage sitePsi.
// Share copies a plain report; Add to task opens the New task form with the fix filled in.
(function () {
  "use strict";
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const kbTxt = (kb) => (kb >= 1024 ? (kb / 1024).toFixed(1) + " MB" : kb + " KB");
  const msTxt = (ms) => (ms >= 1000 ? (ms / 1000).toFixed(1) + "s" : Math.round(ms) + "ms");
  const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const ago = (ts) => { const m = Math.round((Date.now() - Number(ts)) / 60000); return m < 1 ? "just now" : m < 60 ? m + " min ago" : m < 1440 ? Math.round(m / 60) + "h ago" : Math.round(m / 1440) + "d ago"; };
  const siteName = (c) => String((c.site && (c.site.name || c.site.url)) || "").replace(/^\p{Extended_Pictographic}️?\s*/u, "").trim();

  // The days, oldest first, with the numbers each chart needs.
  function series(hist) {
    return (hist || []).slice(-30).map((d) => ({ d: d.d, up: d.n ? (d.up / d.n) * 100 : null, ms: d.msN ? d.ms / d.msN : null, score: d.score != null ? d.score : null, kb: d.kb || null, gz: d.gz || null, dom: d.dom || null }));
  }
  // Last 7 days against the 7 before: "better", "worse" or "steady" for one number.
  function trend(days, key, lowerIsBetter) {
    const v = days.map((d) => d[key]).filter((x) => x != null);
    if (v.length < 6) return null;
    const half = Math.min(7, Math.floor(v.length / 2));
    const a = avg(v.slice(-half)), b = avg(v.slice(-2 * half, -half));
    if (a == null || b == null || !b) return null;
    const ch = (a - b) / Math.abs(b);
    if (Math.abs(ch) < 0.05) return { k: "steady", ch };
    return { k: (ch < 0) === !!lowerIsBetter ? "better" : "worse", ch };
  }
  // Overview: one card per number, its value now, how it moved, and a graph with a scale, dates and a tooltip.
  function metric(days, key, o) {
    const v = days.map((d) => d[key]), live = v.filter((x) => x != null), t = trend(days, key, o.low);
    const chip = t ? '<span class="sd-tr ' + t.k + '" title="The last 7 days against the 7 before">' + (t.k === "steady" ? "→ steady" : (t.ch > 0 ? "▲ " : "▼ ") + Math.abs(Math.round(t.ch * 100)) + "% " + t.k) + "</span>" : "";
    const head = '<div class="sd-m-h"><span>' + esc(o.name) + "</span>" + chip + '</div><div class="sd-m-v' + (o.cls ? " k-" + o.cls : "") + '"><b>' + o.val + "</b><small>" + esc(o.sub || "") + "</small></div>";
    if (!live.length) return '<div class="sd-m">' + head + '<div class="sd-empty">No history yet. It fills in day by day as the site is checked.</div></div>';
    const lo = Math.min(...live), hi = Math.max(...live);
    return '<div class="sd-m">' + head + bigChart({ plain: true, title: o.name + " per day", labels: days.map((d) => d.d), W: 480, H: 180, max: o.max, fmt: o.fmt, goal: o.goal, goalTxt: o.goalTxt, series: [{ name: o.name, color: "var(--indigo)", vals: v, fmt: o.fmt, cx: { k: "avg", f: o.f, lb: !!o.low } }] }) +
      '<div class="sd-m-f"><span>Lowest <b>' + o.fmt(lo) + "</b></span><span>Highest <b>" + o.fmt(hi) + "</b></span>" + (o.goalTxt ? '<span class="sd-chleg"><i></i>' + esc(o.goalTxt) + "</span>" : "") + "</div></div>";
  }
  // Uptime: one block per day (30 days, today on the right); red = the site was down in one or more checks that day.
  function upStrip(days, val, sub, cls) {
    const N = 30, pad = N - days.length, k = (d) => (d.up == null ? "none" : d.up >= 99.95 ? "ok" : d.up >= 99 ? "part" : "bad"), bad = days.filter((d) => /part|bad/.test(k(d))).length;
    const cell = (d) => '<i class="' + k(d) + '" title="' + esc(new Date(d.d + "T12:00:00").toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) + ": " + (d.up == null ? "not checked" : d.up >= 99.95 ? "up all day" : "up " + d.up.toFixed(1) + "% of the checks")) + '"></i>';
    return '<div class="sd-m sd-up"><div class="sd-m-h"><span>Uptime</span></div><div class="sd-m-v' + (cls ? " k-" + cls : "") + '"><b>' + val + "</b><small>" + esc(sub) + '</small></div><div><div class="sd-ups" role="img" aria-label="' + esc("Uptime per day, " + (bad ? bad + " days with a problem" : "no day with a problem")) + '">' +
      '<i class="none" title="Before the checks began"></i>'.repeat(pad) + days.map(cell).join("") + '</div><div class="sd-m-f"><span>' + (pad ? "30 days ago" : esc(dlab(days[0].d))) + "</span><span>" + (bad ? bad + (bad === 1 ? " day" : " days") + " with a problem" : "No day with a problem") + "</span><span>Today</span></div></div></div>";
  }
  // What to do next, most important first: [level 0 urgent / 1 soon / 2 nice, text, task title].
  function todo(c, days) {
    const out = [], st = c.st || {}, tg = c.tags, upAvg = avg(days.map((d) => d.up).filter((v) => v != null));
    const ms = avg(days.slice(-7).map((d) => d.ms).filter((v) => v != null)), score = c.ps && c.ps.score != null ? c.ps.score : null;
    const dsk = c.ps && c.ps.d && c.ps.d.score != null ? c.ps.d.score : null, cr = c.ps && c.ps.crux;
    const dom = (c.ps && c.ps.dom) || (c.rec && c.rec.pageDom) || 0, kb = c.rec && c.rec.pageKb, gz = c.rec && c.rec.pageGzKb;
    if (st.up === false) out.push([0, "The site is down right now. Check the hosting panel and the server's error log first.", "Site is down - investigate"]);
    if (st.blocked) out.push([1, "Its security is challenging this check (" + st.blocked + "). Ask whoever manages it to allow this office's IP, or the monitor can't see real outages.", "Allow the uptime check through the firewall"]);
    if (upAvg != null && upAvg < 99) out.push([0, "Uptime was " + upAvg.toFixed(1) + "% over the last " + days.length + " days. Ask the host about the outages, or move it to steadier hosting.", "Fix repeated downtime (" + upAvg.toFixed(1) + "% uptime)"]);
    if (c.pz && /not patched|end of life|risk/i.test(c.pz.text || "")) out.push([0, c.pz.text + ". Update it in the hosting panel (test on staging first).", "Update PHP (" + c.pz.text + ")"]);
    if (c.wz && c.wz.k !== "ok" && /→|out of date/i.test(c.wz.text || "")) out.push([1, "WordPress " + c.wz.text.replace(/→/, "can go to") + ". Back up, then update WordPress and its plugins.", "Update WordPress " + c.wz.text]);
    const crd = c.ps && c.ps.d && c.ps.d.crux;
    if (crd && crd.overall && crd.overall !== "FAST" && !(cr && cr.overall && cr.overall !== "FAST")) out.push([crd.overall === "SLOW" ? 0 : 1, "Core Web Vitals fail for real desktop visitors (last 28 days)" + (crd.lcp && crd.lcp.c !== "FAST" ? ": LCP " + (crd.lcp.v / 1000).toFixed(1) + "s" : "") + (crd.inp && crd.inp.c !== "FAST" ? ", INP " + Math.round(crd.inp.v) + "ms" : "") + (crd.cls && crd.cls.c !== "FAST" ? ", CLS " + crd.cls.v : "") + ". Google uses this for rankings.", "Pass Core Web Vitals on desktop (real-user data)"]);
    if (cr && cr.overall && cr.overall !== "FAST") out.push([cr.overall === "SLOW" ? 0 : 1, "Core Web Vitals fail for real mobile visitors (last 28 days)" + (cr.lcp && cr.lcp.c !== "FAST" ? ": LCP " + (cr.lcp.v / 1000).toFixed(1) + "s" : "") + (cr.inp && cr.inp.c !== "FAST" ? ", INP " + Math.round(cr.inp.v) + "ms" : "") + (cr.cls && cr.cls.c !== "FAST" ? ", CLS " + cr.cls.v : "") + ". Google uses this for rankings.", "Pass Core Web Vitals (real-user data)"]);
    if (score != null && score < 50) out.push([1, "PageSpeed (mobile) is " + score + (dsk != null ? ", desktop " + dsk : "") + ". Start with the largest images (WebP, lazy load), then caching and unused scripts" + (c.ps.lcp ? "; the largest paint takes " + c.ps.lcp : "") + ".", "Improve mobile PageSpeed (" + score + ")"]);
    else if (score != null && score < 90) out.push([2, "PageSpeed (mobile) is " + score + (dsk != null ? ", desktop " + dsk : "") + ". Compress images and defer scripts that aren't needed above the fold to reach 90+.", "Raise mobile PageSpeed to 90+ (now " + score + ")"]);
    if (dsk != null && dsk < 50) out.push([1, "PageSpeed (desktop) is " + dsk + ". Heavy scripts or unoptimised images slow even fast computers.", "Improve desktop PageSpeed (" + dsk + ")"]);
    if (ms != null && ms > 2000) out.push([1, "The server takes " + msTxt(ms) + " to answer on average. Turn on page caching, or ask the host about server speed.", "Speed up server response (" + msTxt(ms) + ")"]);
    if (dom > 1500) out.push([2, "The page has " + dom.toLocaleString() + " elements (Google suggests under 1,500). Simplify heavy sections (sliders, mega menus, page-builder wrappers).", "Reduce DOM size (" + dom.toLocaleString() + " elements)"]);
    if (kb && gz && kb > 100 && gz / kb > 0.6) out.push([1, "The page goes over the network almost uncompressed (" + kbTxt(gz) + " of " + kbTxt(kb) + "). Turn on Gzip or Brotli compression on the server or CDN.", "Turn on Gzip / Brotli compression"]);
    else if (kb && kb > 800) out.push([2, "The HTML alone is " + kbTxt(kb) + (gz ? " (" + kbTxt(gz) + " sent)" : "") + ". Inline scripts, styles or page-builder markup are bloating it.", "Slim down the page HTML (" + kbTxt(kb) + ")"]);
    if (tg) {
      if (!tg.ga.length && !tg.gaUnknown) out.push([1, "No Google Analytics found. Add GA4 (or add it to the GTM container) so traffic can be tracked.", "Add Google Analytics (GA4)"]);
      if (!tg.gtm.length && !tg.gtmHand) out.push([2, "No Google Tag Manager. Optional, but it makes adding tracking later much easier.", "Add Google Tag Manager"]);
      if (tg.gtm.length > 1) out.push([1, "More than one GTM container loads (" + tg.gtm.join(", ") + "). Check visits aren't counted twice.", "Remove the extra GTM container"]);
      if (!tg.clarity) out.push([2, "No Microsoft Clarity. Free heatmaps and recordings show where visitors get stuck.", "Add Microsoft Clarity"]);
    }
    if (!out.length) out.push([2, "Nothing needs attention. Keep an eye on the trend.", ""]);
    return out.sort((a, b) => a[0] - b[0]);
  }
  function verdict(days) {
    const t = [trend(days, "ms", true), trend(days, "score", false), trend(days, "up", false)].filter(Boolean);
    if (!t.length) return { k: "steady", text: "Not enough history yet for a trend (needs about a week of checks)." };
    const w = t.filter((x) => x.k === "worse").length, b = t.filter((x) => x.k === "better").length;
    return w > b ? { k: "worse", text: "Getting worse over the last week." } : b > w ? { k: "better", text: "Improving over the last week." } : { k: "steady", text: "Holding steady." };
  }

  // ---------- Performance card (PageSpeed) ----------
  // Google's thresholds: good up to the first number, poor past the second; the bar runs to max.
  const METRICS = [
    ["lcp", "LCP", "Largest Contentful Paint: when the main content shows", 2500, 4000, 6000, (v) => (v / 1000).toFixed(1) + " sec"],
    ["cls", "CLS", "Cumulative Layout Shift: how much the page jumps while loading", 0.1, 0.25, 0.4, (v) => String(v)],
    ["tbt", "TBT", "Total Blocking Time: how long scripts freeze the page", 200, 600, 1000, (v) => Math.round(v) + " ms"],
    ["fcp", "FCP", "First Contentful Paint: when anything first shows", 1800, 3000, 4500, (v) => (v / 1000).toFixed(1) + " sec"],
    ["si", "Speed Index", "How quickly the page visibly fills in", 3400, 5800, 8000, (v) => (v / 1000).toFixed(1) + " sec"],
  ];
  // Real visitors (Chrome UX Report, 75th percentile): the three Core Web Vitals.
  const CWV = [
    ["lcp", "LCP", "Largest Contentful Paint for real visitors", 2500, 4000, 6000, (v) => (v / 1000).toFixed(1) + " sec"],
    ["inp", "INP", "Interaction to Next Paint: how fast the page reacts to a tap or click", 200, 500, 800, (v) => Math.round(v) + " ms"],
    ["cls", "CLS", "Cumulative Layout Shift for real visitors", 0.1, 0.25, 0.4, (v) => String(v)],
  ];
  const zone = (score) => (score >= 90 ? "good" : score >= 50 ? "mid" : "poor");
  // The score in a ring (also used small in Site monitor's Page column).
  function ring(score, size) {
    const r = 42, c = 2 * Math.PI * r, z = zone(score);
    return '<svg class="sd-ring ' + z + '" viewBox="0 0 100 100" width="' + size + '" height="' + size + '" role="img" aria-label="PageSpeed ' + score + '">' +
      '<circle cx="50" cy="50" r="' + r + '" class="sd-ring-bg"/><circle cx="50" cy="50" r="' + r + '" class="sd-ring-fg" stroke-dasharray="' + (c * score / 100).toFixed(1) + " " + c.toFixed(1) + '" transform="rotate(-90 50 50)"/>' +
      '<text x="50" y="50" dy=".36em" text-anchor="middle">' + score + "</text></svg>";
  }
  function bars(list, vals) {
    return list.filter(([k]) => vals[k] != null).map(([k, lab, tip, good, poor, max, fmt]) => {
      const v = vals[k], z = v <= good ? "good" : v <= poor ? "mid" : "poor", pos = Math.min(100, (v / max) * 100);
      return '<div class="sd-met" title="' + esc(tip) + '"><div class="sd-met-h"><i class="' + z + '"></i><b>' + lab + '</b><span class="' + z + '">' + fmt(v) + "</span></div>" +
        '<div class="sd-met-bar"><s class="good" style="width:' + (good / max * 100).toFixed(1) + '%"></s><s class="mid" style="width:' + ((poor - good) / max * 100).toFixed(1) + '%"></s><s class="poor"></s><em style="left:' + pos.toFixed(1) + '%"></em></div></div>';
    }).join("");
  }
  function side(label, icon, r, running) {
    const head = '<div class="sd-side-h">' + icon + " " + label + (r && r.at ? '<small title="' + esc(new Date(r.at).toLocaleString()) + '">tested ' + ago(r.at) + (r.ok === false && r.score != null ? " (last test failed, showing the one before)" : "") + "</small>" : "") + "</div>";
    if (!r || r.score == null) return '<div class="sd-side">' + head + '<div class="sd-empty">' + (running ? '<i class="sm-spin"></i> Testing now…' : r && r.err ? "The last test failed (" + esc(r.err) + ")." : "Not tested yet - it's tested automatically, a few sites every 5 minutes.") + "</div></div>";
    const rows = bars(METRICS, r.m || {});
    return '<div class="sd-side">' + head + '<div class="sd-side-b"><div class="sd-perf-ring">' + ring(r.score, 112) + "</div>" +
      '<div class="sd-mets">' + (rows || '<div class="sd-empty">LCP, CLS and TBT come with the next test.</div>') + "</div></div></div>";
  }
  // Real visitors (Chrome UX Report, 28 days) - Google reports phones and computers
  // separately, so one row each, with a plain sentence on what the verdict means.
  function cruxRow(label, icon, cr) {
    if (!cr) return '<div class="sd-crow"><div class="sd-crow-h">' + icon + " <b>" + label + '</b><span class="sd-cwv none">No data</span><small>Not enough ' + label.toLowerCase() + " visitors for Google to report real-visitor numbers. The lab test below still shows how it loads.</small></div></div>";
    const vals = {}; for (const k of ["lcp", "inp", "cls"]) if (cr[k]) vals[k] = cr[k].v;
    const bad = CWV.filter(([k]) => cr[k] && cr[k].c && cr[k].c !== "FAST");
    const pass = cr.overall === "FAST" || (Object.keys(vals).length && !bad.length);
    const say = pass ? "All three are good for at least 75% of real " + label.toLowerCase() + " visitors - this passes Google's Core Web Vitals check."
      : bad.map(([k, l, , , , , f]) => l + " " + f(cr[k].v) + (cr[k].c === "SLOW" ? " (poor)" : " (needs work)")).join(", ") + " for " + label.toLowerCase() + " visitors - fix " + (bad.length === 1 ? "it" : "these") + " to pass Google's Core Web Vitals check.";
    return '<div class="sd-crow"><div class="sd-crow-h">' + icon + " <b>" + label + '</b><span class="sd-cwv ' + (pass ? "pass" : "fail") + '">' + (pass ? "Passed" : "Needs work") + "</span><small>" + esc(say) + (cr.scope === "site" ? " (whole site - this page has too few visits on its own)" : "") + '</small></div><div class="sd-mets sd-mets3">' + bars(CWV, vals) + "</div></div>";
  }
  function cruxBlock(mob, desk) {
    return '<div class="sd-crux"><div class="sd-crux-h"><b>Core Web Vitals</b><small>real visitors, last 28 days (what Google uses for rankings)</small></div>' + cruxRow("Mobile", "📱", mob) + cruxRow("Desktop", "🖥", desk) + "</div>";
  }
  function perfCard(ps, hasKey, running, runs) {
    const r0 = runs || {};
    const runSel = '<label class="sd-runs" title="How many PageSpeed runs are averaged into one score for this site (Site monitor › Tools › PageSpeed settings sets it for every site)">Average <select class="sd-runsel"><option value="">' + (r0.all || 1) + " (all sites)</option>" + [1, 2, 3, 4, 5].map((n) => '<option value="' + n + '"' + (r0.site === n ? " selected" : "") + ">" + n + "</option>").join("") + "</select> run" + ((r0.site || r0.all || 1) === 1 ? "" : "s") + "</label>";
    const tuneBtn = ps && ps.score != null && ps.m ? '<button type="button" class="sd-tunebtn" title="Drag each metric to see what score it would give - like Google\'s Lighthouse score calculator">🎛 Try tuning</button>' : "";
    const head = '<div class="sd-perf-h"><span>PERFORMANCE</span><small>Google PageSpeed' + (ps && ps.n > 1 ? " · average of " + ps.n + " runs" : "") + '</small><span class="sd-sp"></span>' +
      (running ? '<span class="sd-testing"><i class="sm-spin"></i>Testing…</span>' : "") + (hasKey ? runSel : "") + tuneBtn +
      '<button type="button" class="sd-psi"' + (hasKey && !running ? "" : " disabled") + (hasKey ? ' title="Test this site again now (mobile and desktop, up to a minute)"' : ' title="Add a PageSpeed key first: Site monitor › Tools › PageSpeed key"') + ">Test now</button></div>";
    if (!hasKey && (!ps || ps.score == null)) return '<div class="sd-perf" data-sec="Performance">' + head + '<div class="sd-empty">PageSpeed needs a free Google key: Site monitor › Tools › PageSpeed key.</div></div>';
    return '<div class="sd-perf" data-sec="Performance">' + head + (ps && ps.score != null ? cruxBlock(ps.crux, ps.d && ps.d.crux) : "") +
      '<div class="sd-sides">' + side("Mobile", "📱", ps, running) + side("Desktop", "🖥", ps && ps.d, running) + '</div><div class="sd-tune" hidden></div></div>';
  }

  // ---------- Try tuning: Lighthouse's own score formula (v10+ weights and curves) ----------
  // Each metric's score is a log-normal curve set by Google's p10 (scores 0.9) and median
  // (scores 0.5); the overall score is the weighted sum. Checked against real tests.
  const LH = {
    mobile: { fcp: [1800, 3000, 0.1], si: [3387, 5800, 0.1], lcp: [2500, 4000, 0.25], tbt: [200, 600, 0.3], cls: [0.1, 0.25, 0.25] },
    desktop: { fcp: [934, 1600, 0.1], si: [1311, 2300, 0.1], lcp: [1200, 2400, 0.25], tbt: [150, 350, 0.3], cls: [0.1, 0.25, 0.25] },
  };
  function erf(x) { const sg = Math.sign(x); x = Math.abs(x); const t = 1 / (1 + 0.3275911 * x); const y = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))); return sg * (1 - y * Math.exp(-x * x)); }
  function metricScore(dev, k, v) {
    const [p10, med] = LH[dev][k];
    if (v <= 0) return 1;
    const z = (Math.log(v / med) * 0.9062373725657001) / -Math.log(p10 / med), c = (1 - erf(z)) / 2;
    return v <= p10 ? Math.max(0.9, Math.min(1, c)) : v <= med ? Math.max(0.5, Math.min(0.89999999999999, c)) : Math.max(0, Math.min(0.499999999999, c));
  }
  function lhScore(dev, m) {
    let sum = 0;
    for (const k of Object.keys(LH[dev])) sum += LH[dev][k][2] * metricScore(dev, k, Number(m[k]) || 0);
    return Math.round(sum * 100);
  }
  const TUNE = [["fcp", "FCP", 0, 10000, 10, (v) => (v / 1000).toFixed(1) + " s"], ["si", "Speed Index", 0, 15000, 10, (v) => (v / 1000).toFixed(1) + " s"], ["lcp", "LCP", 0, 15000, 10, (v) => (v / 1000).toFixed(1) + " s"], ["tbt", "TBT", 0, 3000, 10, (v) => Math.round(v) + " ms"], ["cls", "CLS", 0, 1, 0.001, (v) => Number(v).toFixed(3)]];
  function tune(boxEl, ps) {
    const dev0 = boxEl.dataset.dev || "mobile", src = dev0 === "desktop" ? ps.d : ps;
    const vals = {};
    for (const [k] of TUNE) vals[k] = src && src.m && src.m[k] != null ? src.m[k] : 0;
    const paint = () => {
      const dev = boxEl.dataset.dev || "mobile", now = lhScore(dev, vals);
      // Biggest win: the points each metric would add if it reached Google's "good" (p10).
      const gains = Object.keys(LH[dev]).map((k) => { const best = { ...vals, [k]: Math.min(vals[k], LH[dev][k][0]) }; return [k, lhScore(dev, best) - now]; }).sort((a, b) => b[1] - a[1]);
      const lab = (k) => TUNE.find((t) => t[0] === k)[1];
      boxEl.querySelector(".sd-tune-ring").innerHTML = ring(now, 96);
      boxEl.querySelector(".sd-tune-win").innerHTML = gains[0][1] > 0 ? "Biggest win: <b>" + lab(gains[0][0]) + "</b> to Google's good mark gives <b>+" + gains[0][1] + "</b> points" + (gains[1][1] > 0 ? ", then " + lab(gains[1][0]) + " (+" + gains[1][1] + ")" : "") + "." : "Every metric is already at Google's good mark.";
      for (const [k, , , , , fmt] of TUNE) {
        const row = boxEl.querySelector('[data-tk="' + k + '"]'), ms = metricScore(dev, k, vals[k]), w = LH[dev][k][2];
        row.querySelector(".sd-tv").textContent = fmt(vals[k]);
        row.querySelector(".sd-tp").textContent = Math.round(ms * w * 100) + " / " + Math.round(w * 100) + " pts";
        row.querySelector(".sd-tv").className = "sd-tv " + (ms >= 0.9 ? "good" : ms >= 0.5 ? "mid" : "poor");
      }
    };
    boxEl.innerHTML = '<div class="sd-tune-h"><b>Try tuning</b><span class="hint">Drag a metric to see the score it would give (Lighthouse\'s own formula). Starts from this site\'s last test.</span><span class="sd-sp"></span>' +
      '<span class="sd-seg"><button type="button" data-dev="mobile"' + (dev0 === "mobile" ? ' class="on"' : "") + ">📱 Mobile</button><button type=\"button\" data-dev=\"desktop\"" + (dev0 === "desktop" ? ' class="on"' : "") + '>🖥 Desktop</button></span><button type="button" class="sd-tune-reset">Reset</button></div>' +
      '<div class="sd-tune-b"><div class="sd-tune-ring"></div><div class="sd-tune-rows">' +
      TUNE.map(([k, lab, min, max, step]) => '<div class="sd-trow" data-tk="' + k + '"><b>' + lab + '</b><input type="range" min="' + min + '" max="' + max + '" step="' + step + '" value="' + vals[k] + '" /><span class="sd-tv"></span><span class="sd-tp"></span></div>').join("") +
      '</div></div><div class="sd-tune-win"></div>';
    boxEl.querySelectorAll(".sd-trow input").forEach((inp) => { inp.oninput = () => { vals[inp.closest(".sd-trow").dataset.tk] = Number(inp.value); paint(); }; });
    boxEl.querySelectorAll("[data-dev]").forEach((b) => { b.onclick = () => { boxEl.dataset.dev = b.dataset.dev; tune(boxEl, ps); }; });
    boxEl.querySelector(".sd-tune-reset").onclick = () => tune(boxEl, ps);
    paint();
  }

  // ---------- Share / Add to task ----------
  // Schema sources go into a share only when "Include schema sources" is ticked (team handover, not for the business).
  const schemaRows = (c, opt) => (opt && opt.schema && Array.isArray(c._schema) ? c._schema : []);
  function report(c, days, opt) {
    const ps = c.ps || {}, st = c.st || {}, lines = [];
    lines.push(siteName(c) + " - site check (" + new Date().toLocaleDateString() + ")", c.site.url, "");
    lines.push("Status: " + (st.up === true ? "Up" : st.up === false ? "Down" : "not checked") + (st.lastMs ? " · reply " + msTxt(st.lastMs) : ""));
    const upAvg = avg(days.map((d) => d.up).filter((v) => v != null));
    if (upAvg != null) lines.push("Uptime: " + upAvg.toFixed(2) + "% (last " + days.length + " day" + (days.length === 1 ? "" : "s") + ")");
    const one = (lab, r) => r && r.score != null ? lab + ": " + r.score + (r.m ? " · " + METRICS.filter(([k]) => r.m[k] != null).map(([k, l, , , , , f]) => l + " " + f(r.m[k])).join(", ") : "") : "";
    [one("PageSpeed mobile", ps), one("PageSpeed desktop", ps.d)].filter(Boolean).forEach((l) => lines.push(l));
    const cw = (lab, cr) => { if (cr) lines.push("Core Web Vitals " + lab + " (real visitors): " + (cr.overall === "FAST" ? "Passed" : "Needs work") + " · " + CWV.filter(([k]) => cr[k]).map(([k, l, , , , , f]) => l + " " + f(cr[k].v)).join(", ")); };
    cw("mobile", ps.crux); cw("desktop", ps.d && ps.d.crux);
    const dom = ps.dom || (c.rec && c.rec.pageDom);
    if (c.rec && c.rec.pageKb) lines.push("Page: " + kbTxt(c.rec.pageKb) + (c.rec.pageGzKb ? " (" + kbTxt(c.rec.pageGzKb) + " sent)" : "") + (dom ? " · DOM " + Number(dom).toLocaleString() + " elements" : ""));
    lines.push("", "To do:");
    todo(c, days).forEach((t) => lines.push("- [" + ["Fix now", "Soon", "Nice to have"][t[0]] + "] " + t[1]));
    const sr = schemaRows(c, opt);
    if (sr.length) { lines.push("", "Schema sources (where each page's schema is printed from):"); sr.forEach((x) => lines.push("- " + x.page + ": " + x.src + (x.note ? " (" + x.note + ")" : ""))); }
    return lines.join("\n");
  }

  // ---------- Share: the site report as a page / PDF / HTML file / formatted copy ----------
  function reportHtml(c, days, opt) {
    const ps = c.ps || {}, st = c.st || {}, g = c._gd && c._gd.gsc, a = c._gd && c._gd.ga, n = siteName(c);
    const col = { good: "#0a9e54", mid: "#d98a00", poor: "#e5392d" };
    const zc = (sc) => (sc >= 90 ? col.good : sc >= 50 ? col.mid : col.poor);
    const ringSvg = (sc) => { const r = 42, C = 2 * Math.PI * r; return '<svg width="96" height="96" viewBox="0 0 100 100"><circle cx="50" cy="50" r="' + r + '" fill="' + zc(sc) + '14" stroke="' + zc(sc) + '33" stroke-width="9"/><circle cx="50" cy="50" r="' + r + '" fill="none" stroke="' + zc(sc) + '" stroke-width="9" stroke-linecap="round" stroke-dasharray="' + (C * sc / 100).toFixed(1) + " " + C.toFixed(1) + '" transform="rotate(-90 50 50)"/><text x="50" y="50" dy=".36em" text-anchor="middle" font-size="32" font-weight="800" fill="' + zc(sc) + '" font-family="Segoe UI,Arial,sans-serif">' + sc + "</text></svg>"; };
    const met = (list, vals) => list.filter(([k]) => vals && vals[k] != null).map(([k, lab, , good, poor, , fmt]) => { const v = vals[k], z = v <= good ? "good" : v <= poor ? "mid" : "poor"; return "<tr><td>" + lab + '</td><td style="text-align:right;font-weight:700;color:' + col[z] + '">' + fmt(v) + '</td><td style="color:' + col[z] + '">' + (z === "good" ? "Good" : z === "mid" ? "Needs work" : "Poor") + "</td></tr>"; }).join("");
    const side = (lab, r) => !r || r.score == null ? "" : '<td style="vertical-align:top;padding:0 18px 0 0;width:50%"><div style="font-weight:700;margin-bottom:6px">' + lab + '</div><table style="border-collapse:collapse"><tr><td style="padding-right:14px;vertical-align:middle">' + ringSvg(r.score) + '</td><td><table class="t">' + met(METRICS, r.m) + "</table></td></tr></table></td>";
    const cwv = (lab, cr) => { if (!cr) return "<tr><td>" + lab + '</td><td colspan="3" style="color:#777">Not enough real visitors for Google to report</td></tr>'; const bad = CWV.filter(([k]) => cr[k] && cr[k].c && cr[k].c !== "FAST"); const pass = cr.overall === "FAST" || !bad.length; return "<tr><td>" + lab + '</td><td style="font-weight:700;color:' + (pass ? col.good : col.poor) + '">' + (pass ? "Passed" : "Needs work") + "</td><td>" + CWV.filter(([k]) => cr[k]).map(([k, l, , , , , f]) => l + " " + f(cr[k].v)).join(" · ") + "</td></tr>"; };
    const pc = (cur, prev, low) => { if (cur == null || prev == null) return ""; const p = prev ? ((cur - prev) / prev) * 100 : 0; if (Math.abs(p) < 2) return '<span style="color:#777">→ same</span>'; const good = low ? p < 0 : p > 0; return '<span style="color:' + (good ? col.good : col.poor) + '">' + (p > 0 ? "▲ " : "▼ ") + Math.abs(Math.round(p)) + "%</span>"; };
    const kpi = (lab, val, d) => '<td class="k"><div class="kl">' + lab + '</div><div class="kv">' + val + '</div><div class="kd">' + (d || "") + "</div></td>";
    const nfx = (x) => Math.round(Number(x) || 0).toLocaleString();
    const chartImg = (o) => { try { return bigChart(o).replace(/<rect class="bc-hit"[^>]*\/>/, "").replace(/<line class="bc-cross"[^>]*\/>/, ""); } catch (e) { return ""; } };
    const colv = (list, k) => (list || []).map((x) => x[k]);
    const v = c._gd ? gdVerdict(c._gd) : null;
    const items = todo(c, days), lv = ["Fix now", "Soon", "Nice to have"], lvc = [col.poor, col.mid, "#777"];
    const upAvg = avg(days.map((d) => d.up).filter((x) => x != null));
    const dom = ps.dom || (c.rec && c.rec.pageDom);
    let h = '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' + esc(n) + " - site report " + new Date().toLocaleDateString() + "</title><style>" +
      "body{font-family:'Segoe UI',Arial,sans-serif;color:#1f2430;max-width:900px;margin:24px auto;padding:0 20px;line-height:1.45;font-size:14px}h1{font-size:24px;margin:0 0 2px}h2{font-size:15px;letter-spacing:.12em;text-transform:uppercase;color:#6b6f7a;margin:28px 0 10px;border-bottom:2px solid #f0c419;padding-bottom:6px}" +
      ".sub{color:#6b6f7a}.chip{display:inline-block;padding:2px 10px;border-radius:999px;font-weight:700;font-size:12px}table.t{border-collapse:collapse;width:100%}table.t td,table.t th{padding:5px 8px;border-bottom:1px solid #eee;text-align:left;font-size:13px}table.t th{color:#6b6f7a;font-weight:600;font-size:12px}" +
      "table.kp{border-collapse:separate;border-spacing:8px;width:100%;margin:0 -8px}td.k{border:1px solid #e6e6e6;border-radius:10px;padding:10px 12px;vertical-align:top}.kl{font-size:11px;text-transform:uppercase;color:#6b6f7a;font-weight:600}.kv{font-size:22px;font-weight:700}.kd{font-size:12px}" +
      ".bc{border:1px solid #e6e6e6;border-radius:10px;padding:10px 12px;margin:10px 0}.bc-h{display:flex;justify-content:space-between;font-size:13px;margin-bottom:4px}.bc-legs button{border:1px solid #ddd;background:#fff;border-radius:999px;padding:2px 9px;font-size:11px;margin-left:4px}.bc-legs i{display:inline-block;width:9px;height:9px;border-radius:2px;background:var(--c);margin-right:5px}.bc-prevkey{font-size:11px;color:#777;margin-left:6px}.bc-svg{width:100%;height:auto}.bc-grid{stroke:#eee}.bc-ax{fill:#888;font-size:11px}.bc-tip{display:none}" +
      ".todo li{margin:6px 0}.foot{margin-top:32px;color:#999;font-size:12px;border-top:1px solid #eee;padding-top:10px}@media print{body{margin:0}h2{break-after:avoid}.bc,table{break-inside:avoid}}" +
      "</style></head><body>";
    h += "<h1>" + esc(n) + '</h1><div class="sub">' + esc(c.site.url) + " · report of " + esc(new Date().toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" })) + "</div>";
    h += '<p><span class="chip" style="background:' + (st.up === false ? "#fde8e6;color:" + col.poor : "#e3f6ec;color:" + col.good) + '">' + (st.up === false ? "Down" : st.up === true ? "Up" : "Not checked") + "</span>" + (st.lastMs ? ' <span class="sub">reply ' + msTxt(st.lastMs) + "</span>" : "") + (upAvg != null ? ' <span class="sub">· uptime ' + upAvg.toFixed(2) + "% (last " + days.length + " day" + (days.length === 1 ? "" : "s") + ")</span>" : "") + "</p>";
    if (ps.score != null) {
      h += "<h2>Page speed (Google PageSpeed)</h2><table style=\"width:100%;border-collapse:collapse\"><tr>" + side("📱 Mobile", ps) + side("🖥 Desktop", ps.d) + "</tr></table>";
      h += '<h2>Core Web Vitals (real visitors, 28 days)</h2><table class="t">' + cwv("📱 Mobile", ps.crux) + cwv("🖥 Desktop", ps.d && ps.d.crux) + "</table>";
    }
    if (g || a) {
      h += "<h2>Search &amp; traffic (last 28 days vs the 28 before)</h2>" + (v ? '<p style="font-weight:600;color:' + (v.k === "better" ? col.good : v.k === "worse" ? col.poor : "#555") + '">' + esc(v.text) + "</p>" : "");
      h += '<table class="kp"><tr>' + (g ? kpi("Clicks", nfx(g.cur.clicks), pc(g.cur.clicks, g.prev.clicks)) + kpi("Impressions", nfx(g.cur.imp), pc(g.cur.imp, g.prev.imp)) + kpi("Avg position", g.cur.pos != null ? g.cur.pos.toFixed(1) : "-", pc(g.cur.pos, g.prev.pos, true)) + kpi("CTR", (g.cur.ctr * 100).toFixed(1) + "%", pc(g.cur.ctr, g.prev.ctr)) : "") + "</tr>" +
        (a ? "<tr>" + kpi("Organic visits", nfx(a.cur.organic), pc(a.cur.organic, a.prev.organic)) + kpi("All visits", nfx(a.cur.sessions), pc(a.cur.sessions, a.prev.sessions)) + kpi("Users", nfx(a.cur.users), pc(a.cur.users, a.prev.users)) + kpi("Key events", nfx(a.cur.keyEvents), pc(a.cur.keyEvents, a.prev.keyEvents)) + "</tr>" : "") + "</table>";
      if (g && g.daily && g.daily.length) h += chartImg({ title: "Google Search: clicks and impressions", labels: g.daily.map((x) => x.d), series: [{ name: "Clicks", color: "#4285f4", vals: colv(g.daily, "v"), prev: colv(g.prevDaily, "v"), axis: "l" }, { name: "Impressions", color: "#7b5cd6", vals: colv(g.daily, "imp"), prev: colv(g.prevDaily, "imp"), axis: "r" }] });
      if (a && a.daily && a.daily.length) h += chartImg({ title: "Analytics: visits", labels: a.daily.map((x) => x.d), series: [{ name: "Organic visits", color: "#1a9e5a", vals: colv(a.daily, "o"), prev: colv(a.prevDaily, "o"), axis: "l" }, { name: "All visits", color: "#f29900", vals: colv(a.daily, "v"), prev: colv(a.prevDaily, "v"), axis: "l" }] });
      if (g && g.queries && g.queries.length) h += '<h2>Top searches</h2><table class="t"><tr><th>Search</th><th>Clicks</th><th>Impressions</th><th>Position</th></tr>' + g.queries.map((q) => "<tr><td>" + esc(q.q) + "</td><td>" + nfx(q.clicks) + "</td><td>" + nfx(q.imp) + "</td><td>" + q.pos.toFixed(1) + "</td></tr>").join("") + "</table>";
      if (g && g.pages && g.pages.length) h += '<h2>Top pages from Google</h2><table class="t"><tr><th>Page</th><th>Clicks</th><th>Impressions</th></tr>' + g.pages.map((p) => "<tr><td>" + esc(p.p) + "</td><td>" + nfx(p.clicks) + "</td><td>" + nfx(p.imp) + "</td></tr>").join("") + "</table>";
    }
    h += '<h2>Page</h2><table class="t"><tr><td>Page size</td><td>' + (c.rec && c.rec.pageKb ? kbTxt(c.rec.pageKb) + (c.rec.pageGzKb ? " (" + kbTxt(c.rec.pageGzKb) + " sent compressed)" : "") : "-") + "</td></tr><tr><td>DOM size</td><td>" + (dom ? Number(dom).toLocaleString() + " elements (Google suggests under 1,500)" : "-") + "</td></tr>" +
      (c.wz ? "<tr><td>WordPress</td><td>" + esc(c.wz.text) + "</td></tr>" : "") + (c.rec && c.pz ? "<tr><td>PHP</td><td>" + esc(c.pz.text) + "</td></tr>" : "") + "</table>";
    h += '<h2>What to do next</h2><ol class="todo">' + items.map((t) => '<li><b style="color:' + lvc[t[0]] + '">' + lv[t[0]] + ":</b> " + esc(t[1]) + "</li>").join("") + "</ol>";
    h += '<div class="foot">Search data from Google Search Console and Google Analytics 4; speed from Google PageSpeed Insights' + (ps.at ? " (tested " + esc(new Date(ps.at).toLocaleDateString()) + ")" : "") + ".</div>" + (schemaRows(c, opt).length ? '<h2>Schema sources</h2><table><tr><th>Page</th><th>Schema comes from</th></tr>' + schemaRows(c, opt).map((x) => "<tr><td>" + esc(x.page) + "</td><td>" + esc(x.src) + (x.note ? "<br><small>" + esc(x.note) + "</small>" : "") + "</td></tr>").join("") + "</table>" : "") + "</body></html>";
    return h;
  }
  // A menu under a button never runs off the bottom of the window: it gets its own scroll bar.
  function fitMenu(m) { m.style.maxHeight = Math.max(200, window.innerHeight - m.getBoundingClientRect().top - 12) + "px"; }
  function shareMenu(btn, c, days, say) {
    const old = document.querySelector(".sd-sharemenu");
    if (old) { old.remove(); return; }
    const m = document.createElement("div");
    m.className = "sd-sharemenu";
    const opts = [
      ["page", "🗎 Open as a page", "A clean report in a new tab"],
      ["pdf", "⬇ Save as PDF", "Opens the report with the print box - pick Save as PDF"],
      ["html", "⬇ Download HTML file", "One file you can email or upload"],
      ["rich", "📋 Copy formatted", "Paste into Gmail, Google Docs, ClickUp, Slack"],
      ["text", "📋 Copy as text", "Plain text"],
    ];
    m.innerHTML = opts.map(([k, l, d]) => '<button type="button" data-k="' + k + '"><b>' + l + "</b><small>" + d + "</small></button>").join("") + (c._gd ? "" : '<div class="sd-sharenote">Search &amp; traffic is added once it has loaded on this page.</div>') +
      (Array.isArray(c._schema) && c._schema.length ? '<label class="sd-sharechk"><input type="checkbox" class="sd-share-schema" /> Include schema sources <small>for the team (handover); leave it off for reports to the business</small></label>' : "");
    btn.parentElement.appendChild(m);
    fitMenu(m);
    const fileName = siteName(c).replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") + "-site-report-" + new Date().toISOString().slice(0, 10);
    const off = (e) => { if (!m.contains(e.target) && e.target !== btn) { m.remove(); document.removeEventListener("mousedown", off, true); } };
    document.addEventListener("mousedown", off, true);
    m.querySelectorAll("button").forEach((b) => { b.onclick = async () => {
      const sk = m.querySelector(".sd-share-schema"), opt = { schema: !!(sk && sk.checked) };
      const k = b.dataset.k, html = reportHtml(c, days, opt);
      m.remove(); document.removeEventListener("mousedown", off, true);
      try {
        if (k === "text") { await navigator.clipboard.writeText(report(c, days, opt)); say("Report copied as text."); return; }
        if (k === "rich") {
          const body = html.replace(/^[\s\S]*<body>/, "").replace(/<\/body>[\s\S]*$/, ""), css = (html.match(/<style>([\s\S]*?)<\/style>/) || ["", ""])[1];
          await navigator.clipboard.write([new ClipboardItem({ "text/html": new Blob(["<style>" + css + "</style>" + body], { type: "text/html" }), "text/plain": new Blob([report(c, days, opt)], { type: "text/plain" }) })]);
          say("Formatted report copied - paste it into an email, Doc or task."); return;
        }
        const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
        if (k === "html") { const a2 = document.createElement("a"); a2.href = url; a2.download = fileName + ".html"; document.body.appendChild(a2); a2.click(); a2.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000); say("Report downloaded."); return; }
        const w = window.open(url, "_blank");
        if (!w) { say("Allow pop-ups for the extension to open the report."); return; }
        if (k === "pdf") w.addEventListener("load", () => setTimeout(() => { try { w.document.title = fileName; w.focus(); w.print(); } catch (e) {} }, 300));
        setTimeout(() => URL.revokeObjectURL(url), 120000);
      } catch (e) { say("Couldn't share: " + ((e && e.message) || e)); }
    }; });
  }
  function taskFor(c, item, days) {
    const ps = c.ps || {}, n = siteName(c);
    if (item[3] && item[3].kpi) { // a KPI measure behind its target (What to do next › From the KPI targets)
      const k = item[3], h = String(c.site.url).replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "");
      const kmd = "Client Description: “Work on " + k.label.replace(/\s*\(.*$/, "") + " for " + h + " to reach the " + k.month + " target.”\n\n" +
        "Pre Description: “" + c.site.url + " - " + item[1] + "”\n\n" + "Pre File: “" + (k.doc || "") + "”\n\n" + "Description: “”\n\nFile: “”";
      return { name: n + ": " + item[2], md: kmd, focus: "people", clientQ: n.replace(/\s+SEO$/i, ""), priority: item[0] === 1 ? "normal" : "" };
    }
    // The team's description format (Format 1, lib-descfmt.js): Client Description = the fix in plain
    // words for the business; Pre Description = what to fix and the numbers now; Pre File = where to
    // check it; Description and File are left for whoever does the work.
    const speed = ps.score != null ? " PageSpeed now: mobile " + ps.score + (ps.d && ps.d.score != null ? ", desktop " + ps.d.score : "") + (ps.m ? " (LCP " + (ps.m.lcp != null ? (ps.m.lcp / 1000).toFixed(1) + "s" : "-") + ", CLS " + (ps.m.cls != null ? ps.m.cls : "-") + ", TBT " + (ps.m.tbt != null ? Math.round(ps.m.tbt) + "ms" : "-") + ")" : "") + "." : "";
    const host = String(c.site.url).replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+$/, "");
    const md = "Client Description: “" + item[2] + " on " + host + ", so its pages load faster for visitors.”\n\n" +
      "Pre Description: “" + c.site.url + " - " + item[1] + speed + "”\n\n" +
      "Pre File: “https://pagespeed.web.dev/analysis?url=" + encodeURIComponent(c.site.url) + "”\n\n" +
      "Description: “”\n\nFile: “”";
    return { name: n + ": " + item[2], md, focus: "people", clientQ: n.replace(/\s+SEO$/i, ""), priority: item[0] === 0 ? "high" : item[0] === 1 ? "normal" : "" };
  }
  function addTask(c, item, days, msg) {
    if (!window.PcmLocalTasks || !window.PcmLocalTasks.create) { msg("The New task form isn't available here."); return; }
    close();
    window.PcmLocalTasks.create(taskFor(c, item, days));
  }



  // ---------- Big chart, the way Search Console / Analytics draw it ----------
  // Smooth lines, a soft area under the first one, light gridlines with numbers, dates
  // along the bottom, the 28 days before as a dashed line, a second axis on the right for
  // a series on another scale (impressions), legend chips that hide / show a series, and a
  // crosshair with a tooltip for the day under the mouse.
  const bigReg = new Map();
  let bigSeq = 0;
  function niceMax(v) { if (!(v > 0)) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))), f = v / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p; }
  const short = (n) => (n >= 1e6 ? (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + "K" : String(Math.round(n * 10) / 10));
  const dlab = (d) => { const x = new Date(d + "T12:00:00"); return isNaN(x) ? d : x.toLocaleDateString([], { month: "short", day: "numeric" }); };
  function smooth(pts, lo, hi) {
    if (pts.length < 2) return pts.length ? "M" + pts[0][0] + "," + pts[0][1] : "";
    let d = "M" + pts[0][0].toFixed(1) + "," + pts[0][1].toFixed(1);
    const cl = (v) => Math.max(lo, Math.min(hi, v));
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2, t = 0.18;
      d += " C" + (p1[0] + (p2[0] - p0[0]) * t).toFixed(1) + "," + cl(p1[1] + (p2[1] - p0[1]) * t).toFixed(1) + " " + (p2[0] - (p3[0] - p1[0]) * t).toFixed(1) + "," + cl(p2[1] - (p3[1] - p1[1]) * t).toFixed(1) + " " + p2[0].toFixed(1) + "," + p2[1].toFixed(1);
    }
    return d;
  }
  // o: { title, labels: [YYYY-MM-DD], series: [{ name, color, vals, prev, axis: "l"|"r", fmt }] }
  function bigChart(o) {
    const id = "bc" + (++bigSeq), W = o.W || 640, H = o.H || 230, PT = 14, PB = 28, PL = o.fmt ? 58 : 46, axf = o.fmt || short, n = o.labels.length;
    const hasR = o.series.some((x) => x.axis === "r"), PR = hasR ? 46 : 14;
    if (!n) return "";
    const max = {};
    for (const ax of ["l", "r"]) max[ax] = niceMax(Math.max(0, ...o.series.filter((x) => (x.axis || "l") === ax).flatMap((x) => (x.vals || []).concat(x.prev || []).filter((v) => v != null)), ax === "l" ? (o.goal || 0) * 1.1 : 0));
    if (o.max) max.l = o.max;
    const X = (i) => PL + (n < 2 ? (W - PL - PR) / 2 : (i * (W - PL - PR)) / (n - 1)), Y = (v, ax) => PT + (1 - (Number(v) || 0) / max[ax]) * (H - PT - PB);
    let g = "";
    const st = !hasR && /^[51]/.test(String(max.l).replace(/^0\.0*/, "").replace(/^2\.?5/, "5")) ? 5 : 4; // round numbers on the scale: 0, 10, 20... 50
    for (let k = 0; k <= st; k++) {
      const yy = PT + (k * (H - PT - PB)) / st;
      g += '<line x1="' + PL + '" x2="' + (W - PR) + '" y1="' + yy + '" y2="' + yy + '" class="bc-grid"/>';
      g += '<text x="' + (PL - 8) + '" y="' + yy + '" dy=".35em" text-anchor="end" class="bc-ax">' + axf(max.l * (1 - k / st)) + "</text>";
      if (hasR) g += '<text x="' + (W - PR + 8) + '" y="' + yy + '" dy=".35em" class="bc-ax">' + short(max.r * (1 - k / 4)) + "</text>";
    }
    const ticks = Math.min(6, n);
    for (let k = 0; k < ticks; k++) { const i = Math.round((k * (n - 1)) / Math.max(1, ticks - 1)); g += '<text x="' + X(i) + '" y="' + (H - 8) + '" text-anchor="middle" class="bc-ax">' + esc(dlab(o.labels[i])) + "</text>"; }
    if (o.goal != null) g += '<line x1="' + PL + '" x2="' + (W - PR) + '" y1="' + Y(o.goal, "l") + '" y2="' + Y(o.goal, "l") + '" class="bc-goal"/>';
    let lines = "", defs = "";
    o.series.forEach((sr, si) => {
      const ax = sr.axis || "l", pts = (sr.vals || []).map((v, i) => (v == null ? null : [X(i), Y(v, ax)])).filter(Boolean);
      const path = smooth(pts, PT, H - PB);
      let grp = "";
      if (si === 0 && pts.length > 1) {
        defs += '<linearGradient id="' + id + "g" + si + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + sr.color + '" stop-opacity=".22"/><stop offset="1" stop-color="' + sr.color + '" stop-opacity="0"/></linearGradient>';
        grp += '<path d="' + path + " L" + pts[pts.length - 1][0].toFixed(1) + "," + (H - PB) + " L" + pts[0][0].toFixed(1) + "," + (H - PB) + ' Z" fill="url(#' + id + "g" + si + ')"/>';
      }
      if (sr.prev && sr.prev.length) {
        const pp = sr.prev.slice(-n).map((v, i) => [X(i + Math.max(0, n - sr.prev.length)), Y(v, ax)]);
        grp += '<path d="' + smooth(pp, PT, H - PB) + '" fill="none" stroke="' + sr.color + '" stroke-width="1.6" stroke-dasharray="4 4" opacity=".45" vector-effect="non-scaling-stroke"/>';
      }
      grp += '<path d="' + path + '" fill="none" stroke="' + sr.color + '" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>';
      if (o.plain && pts.length) { const e = pts[pts.length - 1]; grp += '<circle cx="' + e[0].toFixed(1) + '" cy="' + e[1].toFixed(1) + '" r="4.5" fill="' + sr.color + '" class="bc-end"/>'; }
      lines += '<g data-s="' + si + '">' + grp + "</g>";
    });
    bigReg.set(id, { o, W, H, PT, PB, PL, PR, X, Y });
    const legend = o.series.map((sr, si) => '<button type="button" class="bc-leg on" data-s="' + si + '" style="--c:' + sr.color + '"><i></i>' + esc(sr.name) + "</button>").join("") + (o.series.some((x) => x.prev && x.prev.length) ? '<span class="bc-prevkey"><i></i>28 days before</span>' : "");
    return '<div class="bc" data-bc="' + id + '">' + (o.plain ? "" : '<div class="bc-h"><b>' + esc(o.title) + '</b><span class="bc-legs">' + legend + "</span></div>") +
      '<div class="bc-wrap"><svg viewBox="0 0 ' + W + " " + H + '" class="bc-svg" role="img"' + (window.PcmChartExplain ? window.PcmChartExplain.attr({ t: o.title, d: o.labels, s: o.series.map((sr) => ({ n: sr.name, v: sr.vals || [], p: sr.prev || [], ...(sr.cx || {}) })), ...(o.goal != null ? { goal: o.goal } : {}), g: [PL, W - PR, PT, H - PB, 0, max.l, W] }) + " data-cx-nh" : "") + ' aria-label="' + esc(o.title) + '"><defs>' + defs + "</defs>" + g + lines +
      '<line class="bc-cross" y1="' + PT + '" y2="' + (H - PB) + '" x1="0" x2="0" visibility="hidden"/><g class="bc-dots"></g><rect class="bc-hit" x="' + PL + '" y="' + PT + '" width="' + (W - PL - PR) + '" height="' + (H - PT - PB) + '" fill="transparent"/></svg><div class="bc-tip" hidden></div></div></div>';
  }
  function wireBig(root) {
    root.querySelectorAll(".bc").forEach((el) => {
      const r = bigReg.get(el.dataset.bc);
      if (!r) return;
      const svg = el.querySelector("svg"), tip = el.querySelector(".bc-tip"), cross = el.querySelector(".bc-cross"), dots = el.querySelector(".bc-dots"), n = r.o.labels.length;
      const off = new Set();
      el.querySelectorAll(".bc-leg").forEach((b) => { b.onclick = () => { const si = b.dataset.s; if (off.has(si)) off.delete(si); else if (off.size < r.o.series.length - 1) off.add(si); b.classList.toggle("on", !off.has(si)); el.querySelectorAll('g[data-s="' + si + '"]').forEach((gg) => gg.style.display = off.has(si) ? "none" : ""); }; });
      const hide = () => { tip.hidden = true; cross.setAttribute("visibility", "hidden"); dots.innerHTML = ""; };
      el.querySelector(".bc-hit").addEventListener("mousemove", (e) => {
        const b = svg.getBoundingClientRect(), mx = ((e.clientX - b.left) / b.width) * r.W;
        const i = Math.max(0, Math.min(n - 1, Math.round(((mx - r.PL) / (r.W - r.PL - r.PR)) * (n - 1))));
        const x = r.X(i);
        cross.setAttribute("x1", x); cross.setAttribute("x2", x); cross.setAttribute("visibility", "visible");
        let dh = "", th = '<div class="bc-tip-d">' + esc(new Date(r.o.labels[i] + "T12:00:00").toLocaleDateString([], { weekday: "short", month: "short", day: "numeric", year: "numeric" })) + "</div>";
        r.o.series.forEach((sr, si) => {
          if (off.has(String(si))) return;
          const v = (sr.vals || [])[i];
          if (v == null) return;
          dh += '<circle cx="' + x + '" cy="' + r.Y(v, sr.axis || "l") + '" r="4.5" fill="' + sr.color + '" stroke="#fff" stroke-width="2"/>';
          const pv = sr.prev && sr.prev.length ? sr.prev[i - (n - sr.prev.length)] : null;
          th += '<div><i style="background:' + sr.color + '"></i>' + esc(sr.name) + " <b>" + (sr.fmt || nf)(v) + "</b>" + (pv != null ? ' <span class="bc-tip-p">vs ' + (sr.fmt || nf)(pv) + "</span>" : "") + "</div>";
        });
        dots.innerHTML = dh; tip.innerHTML = th; tip.hidden = false;
        const px = (x / r.W) * b.width, w = tip.offsetWidth;
        tip.style.left = Math.max(0, Math.min(b.width - w, px + 14 > b.width - w ? px - w - 14 : px + 14)) + "px";
      });
      el.querySelector(".bc-hit").addEventListener("mouseleave", hide);
    });
  }
  // ---------- Search & traffic (Search Console + GA4, lib-gdata.js) ----------
  const pct = (a, b) => (b ? ((a - b) / b) * 100 : a ? 100 : 0);
  function delta(cur, prev, lowerBetter, fmtAbs) {
    if (prev == null || cur == null) return "";
    if (fmtAbs) { const d = cur - prev; if (Math.abs(d) < 0.05) return '<span class="sd-tr steady">→ same</span>'; const good = lowerBetter ? d < 0 : d > 0; return '<span class="sd-tr ' + (good ? "better" : "worse") + '">' + (d > 0 ? "▲ " : "▼ ") + fmtAbs(Math.abs(d)) + "</span>"; }
    const p = pct(cur, prev);
    if (Math.abs(p) < 2) return '<span class="sd-tr steady">→ ' + Math.round(p) + "%</span>";
    const good = lowerBetter ? p < 0 : p > 0;
    return '<span class="sd-tr ' + (good ? "better" : "worse") + '">' + (p > 0 ? "▲ " : "▼ ") + Math.abs(Math.round(p)) + "%</span>";
  }
  const nf = (n) => Math.round(Number(n) || 0).toLocaleString();
  // Search & traffic range: 7, 14 or 28 days, each against the same number of days before, cut from the
  // 56 daily rows the report already holds (no new Google reads). Kept in this browser.
  const GD_DAYS = [7, 14, 28];
  let gdDays = 28;
  try { const v = Number(localStorage.getItem("sdGdDays")); if (GD_DAYS.includes(v)) gdDays = v; } catch (e) {}
  function gdWindow(r, n) {
    if (!r || !r.ok || n >= 28) return r;
    const by = (x, y) => (x.d < y.d ? -1 : 1), sum = (rs, k) => rs.reduce((t, x) => t + (Number(x[k]) || 0), 0);
    const all = (rs, k) => (rs.length && rs.every((x) => x[k] != null) ? sum(rs, k) : null); // a field an older report lacks -> "-"
    const cut = (o) => { const rows = (o.prevDaily || []).concat(o.daily || []).slice().sort(by); return [rows.slice(-2 * n, -n), rows.slice(-n)]; };
    const span = (rs) => [rs.length ? rs[0].d : "", rs.length ? rs[rs.length - 1].d : ""];
    const out = { ...r };
    if (r.gsc) {
      const [p, c] = cut(r.gsc);
      const agg = (rs) => { const imp = sum(rs, "imp"), clicks = sum(rs, "v"); let w = 0, t = 0; for (const x of rs) if (x.pos != null && x.imp) { w += x.imp; t += x.pos * x.imp; } return { clicks, imp, ctr: imp ? clicks / imp : 0, pos: w ? t / w : null }; };
      out.gsc = { ...r.gsc, cur: agg(c), prev: agg(p), daily: c, prevDaily: p, range: { cur: span(c), prev: span(p) } };
    }
    if (r.ga) {
      const [p, c] = cut(r.ga);
      const agg = (rs) => ({ sessions: sum(rs, "v"), organic: sum(rs, "o"), users: all(rs, "u"), keyEvents: all(rs, "k") });
      out.ga = { ...r.ga, cur: agg(c), prev: agg(p), daily: c, prevDaily: p };
    }
    return out;
  }
  function gdVerdict(r) {
    const out = [];
    if (r.gsc) { const p = pct(r.gsc.cur.clicks, r.gsc.prev.clicks); out.push([p, "Google search clicks " + (p >= 0 ? "up " : "down ") + Math.abs(Math.round(p)) + "%"]); }
    if (r.ga) { const p = pct(r.ga.cur.organic, r.ga.prev.organic); out.push([p, "organic visits " + (p >= 0 ? "up " : "down ") + Math.abs(Math.round(p)) + "%"]); }
    if (!out.length) return null;
    const avgp = out.reduce((a, x) => a + x[0], 0) / out.length;
    const k = avgp >= 5 ? "better" : avgp <= -10 ? "worse" : "steady";
    return { k, text: (k === "better" ? "Growing: " : k === "worse" ? "Dropping: " : "Holding steady: ") + out.map((x) => x[1]).join(", ") + " (last " + gdDays + " days vs the " + gdDays + " before)." + (k === "worse" ? " Check the top searches and pages below for what fell." : "") };
  }
  function gdBody(r, props, url) {
    const sel = (kind, list, cur, auto) => '<label class="sd-gdpick">' + (kind === "gsc" ? "Search Console" : "Analytics") + ' <select data-gd-pick="' + kind + '"><option value="__auto"' + (auto ? " selected" : "") + ">Automatic" + (auto && cur ? "" : auto ? " (none found)" : "") + "</option><option value=\"\"" + (!auto && !cur ? " selected" : "") + ">None</option>" +
      list.map((o) => '<option value="' + esc(o.v) + '"' + (o.t ? ' title="' + esc(o.t) + '"' : "") + (!auto && o.v === cur ? " selected" : "") + ">" + esc(o.l) + (auto && o.v === cur ? " (auto)" : "") + "</option>").join("") + "</select></label>";
    const pk = (r && r.pick) || (props && props.picks && props.picks[url]) || { gsc: "", ga: "", auto: { gsc: true, ga: true } };
    const pickers = props && props.ok ? '<div class="sd-gdpicks">' + sel("gsc", (props.gsc || []).map((x) => ({ v: x, l: x.replace(/^sc-domain:/, "Domain: "), t: "via " + ((props.gscAcct || {})[x] || "") })), pk.gsc, pk.auto && pk.auto.gsc) + sel("ga", (props.ga || []).map((x) => ({ v: x.id, l: x.name + " (" + x.account + ")", t: "via " + (x.acct || "") })), pk.ga, pk.auto && pk.auto.ga) + '<label class="sd-gdpick">Range <select data-gd-days title="Each range is compared with the same number of days just before it">' + GD_DAYS.map((d) => '<option value="' + d + '"' + (d === gdDays ? " selected" : "") + ">Last " + d + " days</option>").join("") + "</select></label></div>" : "";
    if (!r) return pickers + '<div class="sd-empty"><i class="sm-spin"></i> Loading Search Console and Analytics…</div>';
    if (!r.ok && /not connected/i.test(r.err || "")) return '<div class="sd-empty">Google data isn\'t set up yet. Easiest: whoever runs the team hub updates it (Admin › Team hub › Check the hub version) - then everyone sees it with no Google sign-in. Or connect your own Google account: Site monitor › Tools › 📈 Google data.</div>';
    if (!r.ok) return pickers + '<div class="sd-empty">Couldn\'t read it: ' + esc(r.err || "unknown") + ".</div>";
    const v = gdVerdict(r), g = r.gsc, a = r.ga, kpi = (lab, val, d, sub) => '<div class="sd-kpi"><span>' + lab + "</span><b>" + val + "</b><small>" + (d || "") + (sub ? " " + sub : "") + "</small></div>";
    let h = pickers + (v ? '<div class="sd-verdict ' + v.k + '">' + (v.k === "better" ? "📈 " : v.k === "worse" ? "📉 " : "➖ ") + esc(v.text) + "</div>" : "");
    // Why nothing is listed: a data hub's Google account that hit Google's daily limit says so (it isn't "no property").
    const errs = ((props && props.errs) || []).map(String), quota = errs.filter((e) => /too many times|quota|rate limit|daily limit/i.test(e));
    // Google's daily limit with an earlier answer kept: that answer is shown, with when it was read.
    if (r && r.stale && (g || a)) h += '<div class="sd-chnote" title="' + esc((r.errs || []).join(" · ")) + '">Showing Google data read ' + esc(new Date(r.stale).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })) + (r.staleWhy === "limit" ? " - Google's daily limit for reading data was reached for that account; fresh numbers once Google gives the allowance back (within about a day)." : " - Google didn't answer just now; fresh numbers on the next refresh.") + "</div>";
    if (!g && !a) h += '<div class="sd-empty">' + (quota.length
      ? "Google's daily limit for reading data was reached for " + esc([...new Set(quota.map((e) => e.split(":")[0]))].join(", ")) + " - that account's Apps Scripts (ours and its others) share one allowance, and Google gives it back gradually, about 24 hours after it was used, so it can take until tomorrow. The last numbers read are shown here once they exist; nothing to fix on this page."
      : "No Search Console or Analytics property is picked for this site. Pick them above (only properties your Google account can see are listed)." + (errs.length ? " " + esc(errs.slice(0, 2).join(" · ")) : "")) + "</div>";
    h += '<div class="sd-kpis">';
    if (g) h += kpi("Clicks", nf(g.cur.clicks), delta(g.cur.clicks, g.prev.clicks), "from Google") + kpi("Impressions", nf(g.cur.imp), delta(g.cur.imp, g.prev.imp)) + kpi("Avg position", g.cur.pos != null ? g.cur.pos.toFixed(1) : "-", delta(g.cur.pos, g.prev.pos, true, (x) => x.toFixed(1))) + kpi("CTR", (g.cur.ctr * 100).toFixed(1) + "%", delta(g.cur.ctr, g.prev.ctr));
    if (a) h += kpi("Organic visits", nf(a.cur.organic), delta(a.cur.organic, a.prev.organic)) + kpi("All visits", nf(a.cur.sessions), delta(a.cur.sessions, a.prev.sessions)) + kpi("Users", a.cur.users == null ? "-" : nf(a.cur.users), delta(a.cur.users, a.prev.users)) + kpi("Key events", a.cur.keyEvents == null ? "-" : nf(a.cur.keyEvents), delta(a.cur.keyEvents, a.prev.keyEvents), "(leads, calls…)");
    h += "</div>";
    const col = (list, k) => (list || []).map((x) => x[k]);
    h += '<div class="bc-grid2">' + (g && g.daily.length ? bigChart({ title: "Google Search: clicks and impressions", labels: g.daily.map((x) => x.d), series: [
        { name: "Clicks", color: "#4285f4", vals: col(g.daily, "v"), prev: col(g.prevDaily, "v"), axis: "l" },
        { name: "Impressions", color: "#7b5cd6", vals: col(g.daily, "imp"), prev: col(g.prevDaily, "imp"), axis: "r" }] }) : "") +
      (a && a.daily.length ? bigChart({ title: "Analytics: visits", labels: a.daily.map((x) => x.d), series: [
        { name: "Organic visits", color: "#1a9e5a", vals: col(a.daily, "o"), prev: col(a.prevDaily, "o"), axis: "l" },
        { name: "All visits", color: "#f29900", vals: col(a.daily, "v"), prev: col(a.prevDaily, "v"), axis: "l" }] }) : "") + "</div>";
    // Bot traffic flagged by the hub (gdGaAnomalies): one red line each, under the Analytics chart.
    if (a && a.anomalies && a.anomalies.length) h += a.anomalies.map((x) => '<div class="sd-anom">⚠ Data anomaly ' + (x.period === "prev" ? "in the 28 days before" : "in the last 28 days") + ": " + nf(x.sessions) + " visits from " + esc(x.country) + " (" + x.share + "% of all visits, " + x.engaged + "% engaged)" + (x.dc ? " - likely data-centre bots" : " - likely bot traffic") + ". All-visit numbers for that period are inflated; organic visits are less affected.</div>").join("");
    if (g && (g.queries.length || g.pages.length)) h += '<div class="sd-cols"><div class="sd-todo"><b>Top searches (28 days)</b><table class="sd-tbl"><tr><th>Search</th><th>Clicks</th><th>Impr.</th><th>Pos.</th></tr>' + g.queries.map((q) => "<tr><td>" + esc(q.q) + "</td><td>" + nf(q.clicks) + "</td><td>" + nf(q.imp) + "</td><td>" + q.pos.toFixed(1) + "</td></tr>").join("") + "</table></div>" +
      '<div class="sd-facts"><b>Top pages from Google</b>' + g.pages.map((p) => '<div><span>' + nf(p.clicks) + " clicks</span>" + esc(p.p.replace(/^https?:\/\/[^/]+/, "") || "/") + "</div>").join("") + "</div></div>";
    if (r.errs && r.errs.length) h += '<div class="sd-chnote">' + esc(r.errs.join(" · ")) + "</div>";
    h += '<div class="sd-chnote">' + (r.cached ? "Saved " + ago(r.at) + " (refreshed every 12 hours)" : "Just read") + (g ? " · Search Console " + esc(g.range.cur[0]) + " to " + esc(g.range.cur[1]) + " (Google's data runs ~3 days behind)" : "") + "</div>";
    return h;
  }
  async function loadGd(boxEl, c, force) {
    const host = boxEl.querySelector("[data-gd]");
    if (!host) return;
    let last = [null, null];
    const my = gen, paint = (r, props) => { if (my !== gen || !host.isConnected) return; last = [r, props]; if (r && r.ok) c._gd = r; host.querySelector(".sd-gd-b").innerHTML = gdBody(gdWindow(r, gdDays), props, c.site.url); wire(props); wireBig(host); };
    let props = null;
    const wire = (p) => { const ds = host.querySelector("[data-gd-days]"); if (ds) ds.onchange = () => { gdDays = Number(ds.value) || 28; localStorage.setItem("sdGdDays", String(gdDays)); paint(last[0], last[1]); };
      host.querySelectorAll("[data-gd-pick]").forEach((sl) => { sl.onchange = async () => {
      const kind = sl.dataset.gdPick, v = sl.value;
      await chrome.runtime.sendMessage({ type: "GDATA_SET_MAP", url: c.site.url, [kind]: v === "__auto" ? null : v }).catch(() => {});
      paint(null, p); const r2 = await chrome.runtime.sendMessage({ type: "GDATA_REPORT", url: c.site.url, force: true }).catch(() => null); paint(r2, p);
    }; }); };
    paint(null, null);
    props = await chrome.runtime.sendMessage({ type: "GDATA_PROPS", urls: [c.site.url] }).catch(() => null);
    paint(null, props);
    const r = await chrome.runtime.sendMessage({ type: "GDATA_REPORT", url: c.site.url, force: !!force }).catch(() => null);
    paint(r || { ok: false, err: "no answer" }, props);
  }

  // ---------- Client Wins: the best HONEST positive comparison for a monthly report ----------
  // Rules (owner, 2026-11-28): complete calendar months only; tiers 1-month -> 2-month ->
  // quarter, each vs the previous period AND the same period last year; the headline
  // metric (organic leads) is tried in every tier first, supporting metrics only when the
  // headline is positive nowhere; positive only, counts not percentages, exact dates on
  // every win; a period with any month of missing data is "skipped: no data", never 0.
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const ymAdd = (ym, n) => { const [y, m] = ym.split("-").map(Number), t = y * 12 + (m - 1) + n; return Math.floor(t / 12) + "-" + String((t % 12) + 1).padStart(2, "0"); };
  const ymName = (ym, withYear) => MON[Number(ym.slice(5)) - 1] + (withYear ? " " + ym.slice(0, 4) : "");
  function perLabel(months, withYear) {
    const a = months[0], b = months[months.length - 1];
    if (months.length === 3 && (Number(a.slice(5)) - 1) % 3 === 0) return "Q" + ((Number(a.slice(5)) + 2) / 3) + (withYear ? " " + a.slice(0, 4) : "");
    if (months.length === 1) return ymName(a, withYear);
    return a.slice(0, 4) === b.slice(0, 4) ? ymName(a) + "–" + ymName(b, withYear) : ymName(a, true) + "–" + ymName(b, true);
  }
  // The periods for a given day: the current month is month to date (not final), never compared.
  function winPeriods(todayIso) {
    const cur = String(todayIso).slice(0, 7), last = ymAdd(cur, -1), lm = Number(last.slice(5));
    const qEnd = lm % 3 === 0 ? last : ymAdd(last, -(lm % 3));
    const span = (end, n) => Array.from({ length: n }, (_, i) => ymAdd(end, i - n + 1));
    const mk = (key, label, months) => ({ key, label, cur: months, prev: months.map((m) => ymAdd(m, -months.length)), yoy: months.map((m) => ymAdd(m, -12)) });
    const tiers = [mk("1m", "1-month", span(last, 1)), mk("2m", "2-month", span(last, 2)), mk("q", "Quarter", span(qEnd, 3))];
    const from = tiers.flatMap((t) => t.prev.concat(t.yoy)).sort()[0];
    return { current: cur, last, tiers, from };
  }
  const WIN_METRICS = [
    { k: "leadsOrg", src: "ga", label: "Organic leads", noun: "organic leads", sum: (o) => o.leadsOrg },
    { k: "leadsAll", src: "ga", label: "Leads (all sources)", noun: "leads", sum: (o) => o.leadsAll },
    { k: "orgSessions", src: "ga", label: "Organic visits", noun: "organic visits", sum: (o) => o.orgSessions },
    { k: "orgViews", src: "ga", label: "Google organic page views", noun: "organic page views", sum: (o) => o.orgViews },
    { k: "clicks", src: "gsc", label: "Google clicks", noun: "Google clicks", sum: (o) => o.clicks },
    { k: "imp", src: "gsc", label: "Google impressions", noun: "impressions", sum: (o) => o.imp },
    { k: "pos", src: "gsc", label: "Average position", noun: "average position", ratio: ["posw", "imp"], lower: true, dp: 1 },
    { k: "ctr", src: "gsc", label: "Click-through rate", noun: "click-through rate", ratio: ["clicks", "imp"], pct: true, dp: 2 },
    { k: "keyEvents", src: "ga", label: "Key events", noun: "key events", sum: (o) => o.keyEvents },
  ];
  // A metric over some months, or null when any month has no data for its source.
  function winValue(data, met, months, todayIso) {
    const src = data && data[met.src];
    if (!src) return null;
    const t = new Date(String(todayIso) + "T00:00:00Z");
    const gscCut = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() - 16, t.getUTCDate())).toISOString().slice(0, 7); // GSC keeps 16 months
    const gaFirst = met.src === "ga" ? Object.keys(src).filter((m) => (src[m].sessions || 0) > 0).sort()[0] : null;
    let a = 0, b = 0;
    for (const m of months) {
      const o = src[m];
      if (!o) return null;
      if (met.src === "gsc" && (m <= gscCut || !(o.days > 0))) return null;
      if (met.src === "ga" && (!(o.sessions > 0) || (m === gaFirst && data.from && m > data.from))) return null; // the property's first (partial) month
      if (met.ratio) { a += o[met.ratio[0]] || 0; b += o[met.ratio[1]] || 0; } else a += met.sum(o) || 0;
    }
    if (met.ratio) return b ? (met.pct ? (a / b) * 100 : a / b) : null;
    return a;
  }
  const winFmt = (met, v) => (met.dp != null ? v.toFixed(met.dp) + (met.pct ? "%" : "") : Math.round(v).toLocaleString());
  // Up / down / same on the DISPLAYED values, so rounding can never invent a direction.
  function winCompare(met, base, cur) {
    if (base == null || cur == null) return { st: "nodata" };
    const fa = winFmt(met, base), fb = winFmt(met, cur);
    if (fa === fb) return { st: "same", a: base, b: cur };
    const better = met.lower ? cur < base : cur > base;
    return { st: better ? "up" : "down", a: base, b: cur };
  }
  function winSentence(met, r, basePer, curPer) {
    const a = winFmt(met, r.a), b = winFmt(met, r.b);
    if (met.k === "pos") return "Average position improved from " + a + " in " + basePer + " to " + b + " in " + curPer + " (" + Math.abs(r.a - r.b).toFixed(1) + " places higher)";
    if (met.pct) return met.label + " rose from " + a + " in " + basePer + " to " + b + " in " + curPer + " (+" + (r.b - r.a).toFixed(2) + " points)";
    return met.label + " rose from " + a + " in " + basePer + " to " + b + " in " + curPer + " (+" + Math.round(r.b - r.a).toLocaleString() + ")";
  }
  function clientWins(data, todayIso) {
    const P = winPeriods(todayIso || (data && data.today) || new Date().toISOString().slice(0, 10));
    const grid = {}; // grid[metric][tier][kind] = compare result
    for (const met of WIN_METRICS) {
      grid[met.k] = {};
      for (const t of P.tiers) {
        const cv = winValue(data, met, t.cur, todayIso || data.today);
        grid[met.k][t.key] = { prev: winCompare(met, winValue(data, met, t.prev, todayIso || data.today), cv), yoy: winCompare(met, winValue(data, met, t.yoy, todayIso || data.today), cv), cur: cv };
      }
    }
    const kinds = ["prev", "yoy"], head = WIN_METRICS[0], support = WIN_METRICS.slice(1);
    const baseOf = (t, kind) => (kind === "prev" ? t.prev : t.yoy);
    const vsLabel = (t, kind) => perLabel(t.cur, true) + " vs " + perLabel(baseOf(t, kind), true);
    const mkWin = (met, t, kind) => ({ metric: met.k, tier: t.key, kind, period: vsLabel(t, kind), text: winSentence(met, grid[met.k][t.key][kind], perLabel(baseOf(t, kind), false), perLabel(t.cur, false)) });
    const notes = [];
    const headNote = (t) => t.label + " not positive (" + kinds.map((k) => { const r = grid[head.k][t.key][k]; return r.st === "nodata" ? "no " + perLabel(baseOf(t, k), true) + " data" : perLabel(t.cur, false) + " " + winFmt(head, r.b) + " vs " + perLabel(baseOf(t, k), false) + " " + winFmt(head, r.a) + " organic leads"; }).join("; ") + ").";
    let pick = null;
    for (const t of P.tiers) {
      const hk = kinds.filter((k) => grid[head.k][t.key][k].st === "up");
      if (hk.length) {
        const wins = hk.map((k) => mkWin(head, t, k));
        for (const met of support) {
          if (wins.length >= hk.length + 3) break;
          const k = hk.find((x) => grid[met.k][t.key][x].st === "up") || kinds.find((x) => grid[met.k][t.key][x].st === "up");
          if (k) wins.push(mkWin(met, t, k));
        }
        pick = { tier: t, wins, headline: true };
        break;
      }
      notes.push(headNote(t));
    }
    if (!pick) {
      if (!(data && data.ga)) notes.splice(0, notes.length, "No Analytics property, so no organic-lead comparison.");
      for (const t of P.tiers) {
        const wins = [];
        for (const met of support) {
          const k = kinds.find((x) => grid[met.k][t.key][x].st === "up");
          if (k && wins.length < 4) wins.push(mkWin(met, t, k));
        }
        if (wins.length) { pick = { tier: t, wins, headline: false }; break; }
      }
      if (pick) notes.push("Organic leads not positive in any tier - showing supporting metrics from the " + pick.tier.label.toLowerCase() + " tier.");
    }
    const mtd = {};
    for (const met of WIN_METRICS) { const src = data && data[met.src], o = src && src[P.current]; if (o) mtd[met.k] = met.ratio ? (o[met.ratio[1]] ? (met.pct ? (o[met.ratio[0]] / o[met.ratio[1]]) * 100 : o[met.ratio[0]] / o[met.ratio[1]]) : null) : met.sum(o); }
    return { periods: P, grid, pick, notes, mtd };
  }
  // At most ONE "$" a sentence (Google Docs turns text between two "$" into an equation).
  const oneDollar = (line) => { let seen = false; return line.replace(/\$/g, () => (seen ? "USD " : ((seen = true), "$"))); };
  function winsCopyText(name, w) {
    if (!w.pick) return "";
    return ["Client Wins - " + name + " (" + w.pick.tier.label.toLowerCase() + ": " + w.pick.wins[0].period + ")"].concat(w.pick.wins.map((x) => "- " + x.text + (x.period !== w.pick.wins[0].period ? " (" + x.period + ")" : ""))).map(oneDollar).join("\n");
  }
  function winsCard(c, data, all) {
    if (!data) return '<div class="sd-empty"><i class="sm-spin"></i> Working out this client\'s wins…</div>';
    if (!data.ok) return '<div class="sd-empty">' + esc(/not connected/i.test(data.err || "") ? "Needs Google data (Search & traffic above) first." : "Couldn't read the monthly numbers: " + (data.err || "unknown")) + "</div>";
    if ((data.errs || []).some((e) => /unknown action/i.test(e))) return '<div class="sd-empty">The data hub for this client needs a small update before it can give monthly numbers (copy the data hub script again from Admin › Team hub › Google data hubs and deploy a new version).</div>';
    const w = clientWins(data, data.today), P = w.periods;
    let h = "";
    if (w.pick) {
      h += '<div class="sd-wins-h">Client Wins - ' + esc(siteName(c)) + ' <span>(tier: ' + esc(w.pick.tier.label.toLowerCase()) + ", " + esc(w.pick.wins[0].period) + ")</span></div><ul class=\"sd-wins\">" +
        w.pick.wins.map((x) => '<li><span class="sd-win-ic">▲</span>' + esc(x.text) + (x.period !== w.pick.wins[0].period ? ' <small>(' + esc(x.period) + ")</small>" : "") + "</li>").join("") + "</ul>";
    } else {
      h += '<div class="sd-wins-none"><b>No positive comparison found this month.</b> <span>Internal only - nothing to send to the client.</span></div>';
    }
    const mtdBits = ["leadsOrg", "clicks", "orgSessions"].filter((k) => w.mtd[k] != null).map((k) => { const met = WIN_METRICS.find((m) => m.k === k); return winFmt(met, w.mtd[k]) + " " + met.noun; });
    const note = w.notes.concat(mtdBits.length ? ["Month to date (not final): " + mtdBits.join(", ") + "."] : []).concat((data.errs || []).length ? ["Errors: " + data.errs.join(" · ")] : []);
    if (note.length) h += '<div class="sd-wins-note" title="Internal - not in Copy for report">Internal: ' + esc(note.join(" ")) + "</div>";
    if (all || !w.pick) {
      const cell = (met, r) => r.st === "nodata" ? '<td class="nd">no data</td>' : '<td class="' + r.st + '">' + winFmt(met, r.a) + " → " + winFmt(met, r.b) + " " + (r.st === "up" ? "▲" : r.st === "down" ? "▼" : "=") + "</td>";
      h += '<div class="sd-wins-all"><table><tr><th>Metric</th>' + P.tiers.map((t) => "<th>" + esc(perLabel(t.cur, true)) + " vs " + esc(perLabel(t.prev, true)) + "</th><th>vs " + esc(perLabel(t.yoy, true)) + "</th>").join("") + "</tr>" +
        WIN_METRICS.map((met) => "<tr><td>" + esc(met.label) + "</td>" + P.tiers.map((t) => cell(met, w.grid[met.k][t.key].prev) + cell(met, w.grid[met.k][t.key].yoy)).join("") + "</tr>").join("") + "</table></div>";
    }
    return h;
  }
  async function loadWins(boxEl, c, force, all) {
    const host = boxEl.querySelector("[data-wins]");
    if (!host) return;
    const my = gen, body = host.querySelector(".sd-wins-b");
    const paint = (d) => { if (my !== gen || !host.isConnected) return; c._wins = d; body.innerHTML = winsCard(c, d, all); const cp = host.querySelector(".sd-wins-copy"); if (cp) cp.hidden = !(d && d.ok && clientWins(d, d.today).pick); };
    if (!force && c._wins && c._wins.ok) { paint(c._wins); return; }
    paint(null);
    const P = winPeriods(new Date().toISOString().slice(0, 10));
    const d = await chrome.runtime.sendMessage({ type: "GDATA_MONTHLY", url: c.site.url, from: P.from, force: !!force }).catch(() => null);
    paint(d || { ok: false, err: "no answer" });
  }
  let box = null, cur = null, curDays = [], gen = 0;
  // ---- Schema sources: where each page's schema is printed from, fed by the team (paste or a file) ----
  // Rows from a pasted table (chat, sheet, doc: tabs, | pipes, or 2+ spaces between columns) or a .csv/.tsv/
  // .md/.txt/.json file: [{ page, src, note }]. A header row and markdown --- lines are skipped. Pure (tested).
  function parseSchemaSrc(text, name) {
    const t = String(text || "").replace(/^\uFEFF/, "").trim();
    if (!t) return [];
    if (/\.json$/i.test(name || "") || /^[[{]/.test(t)) {
      try { const j = JSON.parse(t), list = Array.isArray(j) ? j : Array.isArray(j.rows) ? j.rows : [];
        return list.map((r) => ({ page: String(r.page || r.Page || "").trim(), src: String(r.src || r.source || r.Source || "").trim(), note: String(r.note || r.notes || r.Note || "").trim() })).filter((r) => r.page || r.src);
      } catch (e) { /* not JSON after all: read it as a table */ }
    }
    const csv = /\.csv$/i.test(name || "");
    const splitCsv = (l) => { const out = []; let cur = "", q = false; for (let i = 0; i < l.length; i++) { const ch = l[i]; if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch; } out.push(cur); return out; };
    const rows = [];
    for (const raw of t.split(/\r?\n/)) {
      const l = raw.trim();
      if (!l || /^\|?\s*:?-{3,}/.test(l)) continue;
      let cells = csv ? splitCsv(l) : l.includes("|") ? l.replace(/^\|/, "").replace(/\|$/, "").split("|") : l.includes("\t") ? l.split("\t") : l.split(/\s{2,}/);
      cells = cells.map((x) => x.trim().replace(/\*\*/g, ""));
      if (cells.length < 2 && /:\s/.test(l)) cells = [l.slice(0, l.indexOf(":")).trim(), l.slice(l.indexOf(":") + 1).trim()];
      if (cells.length < 2) continue;
      if (!rows.length && /^page/i.test(cells[0]) && /(source|from|where|schema)/i.test(cells[1])) continue; // the header
      rows.push({ page: cells[0], src: cells[1], note: cells.slice(2).filter(Boolean).join(" · ") });
    }
    return rows;
  }
  // Many sites at once: a table with a row per site and a column per kind of page
  // (Site | SEO / cache plugins | Homepage | Service pages | ...). Each filled cell becomes
  // one line of that site's Schema sources: page = the column's heading, source = the cell.
  // -> [{ site, rows }] (the header row is the one whose first cell is Site / Client).
  function parseSchemaWide(text) {
    const lines = String(text || "").replace(/^\uFEFF/, "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/^\|?\s*:?-{3,}/.test(l));
    const cellsOf = (l) => (l.includes("\t") ? l.split("\t") : l.includes("|") ? l.replace(/^\|/, "").replace(/\|$/, "").split("|") : l.split(/\s{2,}/)).map((x) => x.trim().replace(/\*\*/g, "").replace(/`/g, ""));
    const hi = lines.findIndex((l) => /^(site|client|website)s?$/i.test(cellsOf(l)[0] || ""));
    if (hi < 0) return [];
    const head = cellsOf(lines[hi]);
    const out = [];
    for (const l of lines.slice(hi + 1)) {
      const c = cellsOf(l);
      if (!c[0] || c.length < 2) continue;
      const rows = head.slice(1).map((h, i) => ({ page: h, src: c[i + 1] || "", note: "" })).filter((r) => r.page && r.src);
      if (rows.length) out.push({ site: c[0], rows });
    }
    return out;
  }
  // What a source line points at: a WPCode snippet's edit page (by its id), a theme file path, any link in it.
  function schemaSrcLinks(src, siteUrl) {
    let origin = ""; try { origin = new URL(siteUrl).origin; } catch (e) {}
    const s = String(src || ""), out = [];
    // every snippet id on a WPCode line: "snippet 10396", "(2746) and ... (2749)"
    const ids = /wpcode|snippet/i.test(s) ? [...new Set([...s.matchAll(/(?:snippet\s*#?|\()(\d{2,7})\b|\b(\d{3,7})\b/gi)].map((m) => m[1] || m[2]))] : [];
    if (origin) for (const id of ids) out.push({ k: "link", label: "Edit snippet " + id + " ↗", href: origin + "/wp-admin/admin.php?page=wpcode-snippet-manager&snippet_id=" + id });
    for (const f of s.match(/[\w.-]+(?:\/[\w.-]+)*\.php\b/g) || []) out.push({ k: "file", label: f });
    for (const u of s.match(/https?:\/\/[^\s)"'<>]+/g) || []) out.push({ k: "link", label: "Open ↗", href: u });
    return out;
  }
  async function loadSchema(root, c, force) {
    const el = root.querySelector("[data-schema]"); if (!el) return;
    const site = c.site.url, body = el.querySelector(".sd-schema-body");
    const r = await chrome.runtime.sendMessage({ type: "SCHEMA_SRC", site, force: !!force }).catch(() => null);
    if (!root.isConnected) return;
    const e = r && r.ok ? r.entry : null, rows = (e && e.rows) || [];
    const where = !r || !r.ok ? "Couldn't read it: " + ((r && r.error) || "no answer") : e ? (e.local ? "Saved in this browser only - the team hub " + (r.why ? "said: " + r.why : "doesn't have it yet") + ". It's sent there when it can." : "Shared with the team" + (e.by ? " · by " + e.by : "") + (e.at ? " · " + new Date(e.at).toLocaleDateString() : "")) : "";
    body.innerHTML = rows.length
      ? '<table class="sd-schema-t"><thead><tr><th>Page</th><th>Schema comes from</th><th></th></tr></thead><tbody>' + rows.map((x) => '<tr><td>' + esc(x.page) + "</td><td>" + esc(x.src) + (x.note ? '<div class="hint">' + esc(x.note) + "</div>" : "") + "</td><td>" +
          schemaSrcLinks(x.src + " " + (x.note || ""), site).map((l) => l.k === "file" ? '<button type="button" class="lnk sd-schema-copy" data-copy="' + esc(l.label) + '" title="Copy the path (open it over SSH or the host\'s file manager)">📋 ' + esc(l.label) + "</button>" : '<a href="' + esc(l.href) + '" target="_blank" rel="noopener">' + esc(l.label) + "</a>").join(" ") + "</td></tr>").join("") + "</tbody></table>" + '<div class="hint">' + esc(where) + "</div>"
      : '<div class="hint">' + (r && r.ok ? "Nobody has added this site's schema sources yet. Paste the table (page and where its schema comes from) or import a file." + (where ? " " + esc(where) : "") : esc(where)) + "</div>";
    body.querySelectorAll(".sd-schema-copy").forEach((b) => { b.onclick = async () => { try { await navigator.clipboard.writeText(b.dataset.copy); b.textContent = "✓ copied"; setTimeout(() => { b.textContent = "📋 " + b.dataset.copy; }, 1500); } catch (x) {} }; });
    el._rows = rows; c._schema = rows; // the Share menu offers them (unticked)
  }
  function wireSchema(root, c, say) {
    const el = root.querySelector("[data-schema]"); if (!el) return;
    const ed = el.querySelector(".sd-schema-ed"), ta = ed.querySelector("textarea"), prev = ed.querySelector(".sd-schema-prev"), file = el.querySelector(".sd-schema-file");
    let parsed = [];
    const show = () => { parsed = parseSchemaSrc(ta.value, ta.dataset.name || ""); prev.textContent = parsed.length ? parsed.length + " line" + (parsed.length === 1 ? "" : "s") + " read: " + parsed.slice(0, 4).map((x) => x.page).join(", ") + (parsed.length > 4 ? "…" : "") : ta.value.trim() ? "No lines read - each line needs a page and where its schema comes from (tab, | or two spaces between them)." : ""; };
    const openEd = (text, name) => { ed.hidden = false; ta.value = text; ta.dataset.name = name || ""; show(); ta.focus(); };
    el.querySelector(".sd-schema-paste").onclick = () => openEd((el._rows || []).map((x) => [x.page, x.src, x.note].filter((v, i) => i < 2 || v).join("\t")).join("\n"), "");
    el.querySelector(".sd-schema-imp").onclick = () => file.click();
    file.onchange = async () => { const f = file.files && file.files[0]; if (!f) return; openEd(await f.text(), f.name); file.value = ""; };
    ta.oninput = () => { ta.dataset.name = ""; show(); };
    ed.querySelector(".sd-schema-cancel").onclick = () => { ed.hidden = true; };
    ed.querySelector(".sd-schema-save").onclick = async (ev) => {
      const b = ev.currentTarget;
      if (!parsed.length && ta.value.trim()) { say("Nothing to save - no lines were read."); return; }
      if (!parsed.length && !confirm("Clear this site's schema sources for everyone?")) return;
      b.disabled = true; b.textContent = "Saving…";
      const r = await chrome.runtime.sendMessage({ type: "SCHEMA_SRC", site: c.site.url, put: true, rows: parsed }).catch(() => null);
      b.disabled = false; b.textContent = "Save";
      if (!r || !r.ok) { say("Not saved: " + ((r && r.error) || "no answer")); return; }
      ed.hidden = true;
      say(r.shared ? "Saved for the whole team." : "Saved in this browser - the team hub didn't take it (" + (r.why || "no answer") + "), so it's sent later.");
      loadSchema(root, c, false);
    };
  }
  // The page's section tabs: a click scrolls to the section; the one in view is lit. Sections that fill in
  // later (KPI targets) get their tab once they show.
  // One tab at a time: Overview (how the site is, what to do next, its setup) and one tab per section.
  let tabNow = { url: "", sec: "" };
  // Tabs, or everything on one page (the tabs then jump to a section). Your pick is kept in this browser.
  let viewAll = false;
  try { viewAll = localStorage.getItem("sdView") === "all"; } catch (e) {}
  const spark = (rows) => { const v = (rows || []).map((x) => Number(x.v) || 0), m = Math.max(1, ...v); return v.length < 3 ? "" : '<svg class="sd-spark" viewBox="0 0 120 40" preserveAspectRatio="none" aria-hidden="true"><path d="' + smooth(v.map((y, i) => [i * 120 / (v.length - 1), 38 - y / m * 34]), 2, 38) + '"/></svg>'; };
  // The last 28 days from Google on the Overview, once Search & traffic has them.
  function ovSearch(r) {
    const g = r && r.gsc, a = r && r.ga, col = (l, k) => (l || []).map((x) => x[k]);
    const one = (title, name, color, now, prev, cur, was) => '<div class="sd-m"><div class="sd-m-h"><span>' + title + "</span>" + delta(cur, was) + '</div><div class="sd-m-v"><b>' + nf(cur) + "</b><small>last 28 days, " + nf(was) + " in the 28 before</small></div>" +
      bigChart({ plain: true, title, labels: col(now.rows, "d"), W: 480, H: 180, series: [{ name, color, vals: col(now.rows, now.k), prev: col(prev, now.k) }] }) + '<div class="sd-m-f"><span class="sd-chleg"><i></i>28 days before</span></div></div>';
    return (g && g.daily && g.daily.length ? one("Google clicks", "Clicks", "#4285f4", { rows: g.daily, k: "v" }, g.prevDaily, g.cur.clicks, g.prev.clicks) : "") + (a && a.daily && a.daily.length ? one("Organic visits", "Organic visits", "#1a9e5a", { rows: a.daily, k: "o" }, a.prevDaily, a.cur.organic, a.prev.organic) : "");
  }
  function navInto(b, c) {
    const panel = b.querySelector(".sd-panel"), nav = b.querySelector(".sd-nav"), body = b.querySelector(".sd-body"), main = b.querySelector(".sd-main"), over = b.querySelector(".sd-over");
    if (tabNow.url !== c.site.url) tabNow = { url: c.site.url, sec: "" };
    const secs = () => [...main.querySelectorAll(":scope > [data-sec]")];
    const go = (sec) => {
      tabNow.sec = sec; draw();
      const el = viewAll && sec && secs().find((x) => x.dataset.sec === sec);
      panel.scrollTo({ top: el ? panel.scrollTop + el.getBoundingClientRect().top - panel.getBoundingClientRect().top - b.querySelector(".sd-top").offsetHeight - 12 : 0, behavior: el ? "smooth" : "auto" });
    };
    const cards = () => {
      const out = [], n = (k) => { const x = main.querySelector('.sd-ksum-b[data-kf="' + k + '"] b'); return x ? Number(x.textContent) || 0 : null; };
      if (n("ok") != null) out.push(["KPI targets", n("ok") + " <small>on track</small>", [n("near") ? n("near") + " close" : "", n("behind") ? n("behind") + " behind" : "", n("na") ? n("na") + " not scored" : ""].filter(Boolean).join(" · ") || "all scored", n("behind") ? "bad" : n("near") ? "warn" : "ok",
        '<i class="sd-split" aria-hidden="true">' + ["ok", "near", "behind", "na"].filter((k) => n(k)).map((k) => '<i class="' + k + '" style="flex:' + n(k) + '"></i>').join("") + "</i>"]);
      const w = main.querySelector(".sd-winsdoc:not([hidden]) .sd-wsum b"); if (w) out.push(["SEO wins", esc(w.textContent) + " <small>wins</small>", "from the newest wins doc", "ok"]);
      const p = c.ps; if (p && p.score != null) out.push(["Performance", p.score + (p.d && p.d.score != null ? " <small>mobile</small> " + p.d.score + " <small>desktop</small>" : " <small>mobile</small>"), "Google PageSpeed score", p.score >= 90 ? "ok" : p.score >= 50 ? "warn" : "bad", '<i class="sd-rings">' + ring(p.score, 58) + (p.d && p.d.score != null ? ring(p.d.score, 58) : "") + "</i>"]);
      const q = c.gsc; if (q && q.cur) { const was = q.prev && q.prev.clicks, now = Number(q.cur.clicks) || 0, d = was ? Math.round((now - was) / was * 100) : null; out.push(["Search & traffic", now.toLocaleString() + " <small>Google clicks</small>", "last 28 days" + (d == null ? "" : d > 0 ? " · ▲ " + d + "%" : d < 0 ? " · ▼ " + -d + "%" : " · same as before"), d == null || d >= 0 ? "ok" : "bad", spark(c._gd && c._gd.gsc && c._gd.gsc.daily)]); }
      return out;
    };
    let drawn = "", drawnCards = "", drawnGd = null;
    const ovg = b.querySelector(".sd-ovgd");
    const draw = () => {
      if (!nav.isConnected) return;
      const all = secs(), list = all.filter((x) => !x.hidden).map((x) => x.dataset.sec), on = list.includes(tabNow.sec) ? tabNow.sec : "";
      if (list.join("|") !== drawn) { drawn = list.join("|"); nav.innerHTML = [""].concat(list).map((x) => '<button type="button" data-go="' + esc(x) + '">' + esc(x || "Overview") + "</button>").join("") +
        '<span class="sd-view" role="group" aria-label="How this page is shown"><button type="button" data-view="tabs" title="One part at a time">Tabs</button><button type="button" data-view="all" title="Every part on one page, one below the other">All at once</button></span>'; }
      nav.querySelectorAll("[data-view]").forEach((x) => { const is = (x.dataset.view === "all") === viewAll; x.classList.toggle("on", is); x.setAttribute("aria-pressed", is); });
      nav.querySelectorAll("[data-go]").forEach((x) => { const is = x.dataset.go === on; x.classList.toggle("on", is); x.setAttribute("aria-current", is ? "page" : "false"); });
      body.classList.toggle("sd-isall", viewAll);
      body.classList.toggle("sd-isover", !viewAll && !on);
      all.forEach((x) => x.classList.toggle("sd-tabon", x.dataset.sec === on));
      const h = cards().map((x) => '<button type="button" class="sd-ov ' + x[3] + '" data-go="' + esc(x[0]) + '"><span>' + esc(x[0]) + " ›</span><b>" + x[1] + "</b><small>" + esc(x[2]) + "</small>" + (x[4] || "") + "</button>").join("");
      if (h !== drawnCards) { drawnCards = h; over.innerHTML = h; over.hidden = !h; }
      if (ovg && c._gd && c._gd !== drawnGd) { drawnGd = c._gd; ovg.innerHTML = ovSearch(c._gd); ovg.hidden = !ovg.innerHTML; wireBig(ovg); }
    };
    b.addEventListener("click", (e) => { const t = e.target.closest(".sd-nav [data-go], .sd-over [data-go]"); if (t) go(t.dataset.go);
      const v = e.target.closest(".sd-nav [data-view]"); if (v) { viewAll = v.dataset.view === "all"; try { localStorage.setItem("sdView", viewAll ? "all" : "tabs"); } catch (x) {} go(viewAll ? "" : tabNow.sec); }
      const ck = e.target.closest(".sd-doccheck"); if (ck) checkDocs(b, c); });
    b.addEventListener("change", (e) => { if (!e.target.classList.contains("sd-docevery")) return; docEvery = Number(e.target.value); paintCheck(b); chrome.runtime.sendMessage({ type: "SET_SETTINGS", patch: { teamDocsMin: docEvery } }).catch(() => {}); const m = b.querySelector(".sd-msg"); if (m) { const t = m.textContent = docEvery ? "Saved. It looks in Slack " + EVERY.find((x) => x[0] === docEvery)[1] + "." : "Saved. It looks in Slack only when you press Check now."; setTimeout(() => { if (m.textContent === t) m.textContent = ""; }, 6000); } });
    // The KPI, wins and strategy sections arrive a moment later: their tabs and cards appear with them.
    let t = 0; new MutationObserver(() => { clearTimeout(t); t = setTimeout(draw, 60); }).observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] });
    draw();
  }
  function close() { gen++; cur = null; if (box) { box.remove(); box = null; } } // Esc: esc-back.js (what is open inside the page first, then the page with its ✕)
  // New PageSpeed results (or a test starting / ending) redraw an open panel in place.
  try {
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area !== "local" || !box || !cur || !(ch.sitePsi || ch.psiRunning || ch.teamDocs)) return; // teamDocs: a KPI / wins / strategy doc just found in Slack
      const keep = box.querySelector(".sd-panel").scrollTop;
      chrome.storage.local.get("sitePsi").then((g) => { if (cur) open({ ...cur, ps: ((g.sitePsi || {})[cur.site.url]) || cur.ps }, keep); }).catch(() => {});
    });
  } catch (e) {}

  // The client's original What's Next and its team docs (the newest KPI targets,
  // strategy... sent in Slack, lib-teamdocs.js), under the verdict. Google links carry
  // data-gprof: task-panel.js opens them in the Docs profile when one is picked.
  // KPI targets / SEO wins: the page is drawn again on every check, so both cards paint at once from their
  // last drawing and are drawn again only when the doc behind them changed.
  const docMemo = new Map(); // "kpi|name" / "wins|name" -> { sig, html }
  let kpiRole = "", kpiStatus = "";
  try { kpiRole = localStorage.getItem("sdKpiRole") || ""; } catch (e) {}
  const memoPaint = (box, kind, name) => {
    const m = box && docMemo.get(kind + "|" + name);
    if (!m) return;
    box.innerHTML = m.html; box.hidden = false; loadPics(box); paintCheck(box);
    if (kind === "kpi") wireKpi(box);
    if (kind === "strat") wireStrat(box, name);
  };
  // What to do next › From the KPI targets: the measures behind / close to this month's target, per client.
  const kpiTodo = new Map();
  function paintKpiTodo(pg, name) {
    const t = pg && pg.querySelector(".sd-todo");
    if (!t) return;
    const old = t.querySelector(".sd-kpitodo"); if (old) old.remove();
    const items = kpiTodo.get(name) || [];
    if (!items.length) return;
    const w = document.createElement("div"); w.className = "sd-kpitodo";
    w.innerHTML = '<div class="sd-kpitodo-h">From the KPI targets</div>' + items.map((it, i) => '<div class="sd-item l' + it[0] + '"><span>' + (it[0] === 1 ? "BEHIND" : "CLOSE") + "</span><p>" + esc(it[1]) + '</p><button type="button" class="lnk sd-add" data-k="' + i + '" title="Make a ClickUp task for this: the New task box opens filled in - pick who does it under Assignees">👤 Make a task</button></div>').join("");
    w.querySelectorAll("[data-k]").forEach((b) => { b.onclick = () => { if (cur) addTask(cur, items[Number(b.dataset.k)], curDays, () => {}); }; });
    t.appendChild(w);
  }
  const docSig = (d) => (d ? [d.url, d.at, String(d.text || "").length, d.err || "", d.readAt ? 1 : 0].join("|") : "");
  // KPI targets, SEO wins and Strategy: look in Slack for a newer one and read this site's docs again, now.
  // Next to it: when it last looked, and how often it looks by itself (settings.teamDocsMin, the same for every site).
  const EVERY = [[30, "every 30 min"], [60, "every hour"], [180, "every 3 hours"], [720, "every 12 hours"], [1440, "once a day"], [0, "only when I press it"]];
  let docAt = 0, docEvery = 30;
  const CHECK_BTN = '<span class="sd-sp"></span><label class="sd-docwhen" title="How often the extension looks in Slack by itself for newer KPI targets, SEO wins and Strategy, for every site. A new one posted in a chat you are in is found within minutes. A Google Doc someone edits is read again every 3 hours, or at the next check if that is later. With &quot;only when I press it&quot; nothing is looked for in between."><span class="sd-docat"></span><select class="sd-docevery" aria-label="How often to check by itself">' + EVERY.map((x) => '<option value="' + x[0] + '">' + x[1] + "</option>").join("") + '</select></label><button type="button" class="sd-gdref sd-doccheck" title="Look in Slack for a newer one and read it again now">↻ Check now</button>';
  let docChecking = "";
  const agoTxt = (t) => { const m = Math.round((Date.now() - t) / 60000); return !t ? "Not checked yet" : m < 1 ? "Checked just now" : m < 60 ? "Checked " + m + " min ago" : m < 1440 ? "Checked " + Math.round(m / 60) + "h ago" : "Checked " + new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" }); };
  const paintCheck = (root) => { root.querySelectorAll(".sd-docat").forEach((x) => { x.textContent = agoTxt(docAt) + " · checks"; }); root.querySelectorAll(".sd-docevery").forEach((x) => { x.value = String(docEvery); }); paintBtn(root); };
  const paintBtn = (root) => root.querySelectorAll(".sd-doccheck").forEach((x) => { const on = !!docChecking; x.disabled = on; x.innerHTML = on ? '<i class="sm-spin"></i> Checking Slack…' : "↻ Check now"; });
  async function checkDocs(root, c, quiet) {
    if (docChecking) return "";
    const name = c.site.name || "", T = window.PcmTeamDocs, say = (t) => { const m = box && cur && cur.site.url === c.site.url && box.querySelector(".sd-msg"); if (m) { m.textContent = t; setTimeout(() => { if (m.textContent === t) m.textContent = ""; }, 8000); } };
    const ids = (l) => T.forClient(l || [], [name]).map((d) => d.kind + d.url + d.at).sort().join();
    docChecking = name || "1"; paintCheck(root);
    const was = ids(((await chrome.storage.local.get("teamDocs").catch(() => ({}))).teamDocs || {}).list);
    const r = await chrome.runtime.sendMessage({ type: "TEAM_DOCS", force: true, client: name }).catch(() => null);
    docChecking = "";
    if (r && r.at) docAt = r.at;
    if (box) paintCheck(box);
    const res = (!r || !r.ok ? (r && /already checking/.test(r.error || "") ? "A check is already running. This page updates when it ends." : (r && r.error) || "No answer from the extension. Try again in a moment.") : ids(r.list) !== was ? "A newer one was found." : "Checked just now. Nothing newer in Slack.");
    if (!quiet) say(res);
    return res;
  }
  // The page's own Check now: is the site up, and is there a newer KPI, wins or strategy doc. The page stays open.
  let siteChecking = "";
  async function checkAll(c) {
    const url = c.site.url;
    if (siteChecking) return;
    siteChecking = url; paintTop();
    const ask = c.isOff ? null : chrome.runtime.sendMessage({ type: "SITE_MONITOR_CHECK_NOW", url }).catch(() => null);
    const [r, docs] = await Promise.all([ask, checkDocs(box, c, true)]);
    siteChecking = ""; paintTop();
    if (!box || !cur || cur.site.url !== url) return;
    const st = ((await chrome.storage.local.get("siteMonitorState").catch(() => ({}))).siteMonitorState || {})[url], s = r && r.summary;
    if (st && s && !s.offline) await open({ ...cur, st: { ...cur.st, ...st } }, box.querySelector(".sd-panel").scrollTop);
    const m = box && box.querySelector(".sd-msg"); if (!m) return;
    m.textContent = [c.isOff ? "" : s && s.offline ? "This computer looks offline." : s ? (s.down ? "The site is down." : "The site is up.") : "Couldn't check the site.", docs ? "Docs: " + docs.charAt(0).toLowerCase() + docs.slice(1) : ""].filter(Boolean).join(" ");
    const t = m.textContent; setTimeout(() => { if (m.textContent === t) m.textContent = ""; }, 10000);
  }
  function paintTop() { const b = box && box.querySelector(".sd-check"); if (b) { b.disabled = !!siteChecking; b.textContent = siteChecking ? "Checking…" : "Check now"; } }
  // A doc with no text to show: a picture is shown itself, anything else says what it is.
  const PIC = /\.(png|jpe?g|gif|webp|bmp)$/i, pics = new Map(); // Slack file id -> its picture, for as long as the page is open
  const noText = (d) => { const f = (d.slack && d.slack.name) || "";
    return d.slack && PIC.test(f) ? '<div class="sd-docpic" data-pic="' + esc(d.slack.id) + '" data-href="' + esc(d.url) + '"><div class="sd-empty"><i class="sm-spin"></i> Loading the picture…</div></div>'
      : '<div class="hint">' + (d.err ? "Couldn't read it (" + esc(d.err) + "). Open it with the link above, or press Check now to try again."
      : /\.pdf$/i.test(f) ? "It's a PDF. Open it with the link above." : /loom\.com|youtube\.com|youtu\.be|vimeo\.com/i.test(d.url || "") ? "It's a video. Open it with the link above."
      : d.readAt ? "It has no text that can be shown here. Open it with the link above." : "It hasn't been read yet. Press Check now to read it.") + "</div>"; };
  function loadPics(root) {
    root.querySelectorAll("[data-pic]").forEach(async (el) => {
      const id = el.dataset.pic;
      if (!pics.has(id)) { const r = await chrome.runtime.sendMessage({ type: "SLACK_FILE_GET", id }).catch(() => null); if (r && r.ok && r.b64) pics.set(id, "data:" + (/^image\//.test(r.type) ? r.type : "image/png") + ";base64," + r.b64); else { el.innerHTML = '<div class="hint">Couldn\'t load the picture' + (r && r.error ? " (" + esc(r.error) + ")" : "") + ". Open it with the link above.</div>"; return; } }
      el.innerHTML = '<a href="' + esc(el.dataset.href) + '" target="_blank" rel="noopener" title="Open it larger"><img alt="The picture sent in Slack" src="' + esc(pics.get(id)) + '"></a>';
    });
  }
  async function teamLinksInto(el, c) {
    if (!el) return;
    const name = c.site.name || "", parts = [];
    const TP = window.PcmTaskPanel, T = window.PcmTeamDocs;
    const pg = el.closest(".sd-panel") || el.parentNode;
    const kBox = pg.querySelector(".sd-kpit:not(.sd-winsdoc):not(.sd-strat)"), wBox = pg.querySelector(".sd-winsdoc"), sBox = pg.querySelector(".sd-strat");
    if (T) { memoPaint(kBox, "kpi", name); memoPaint(wBox, "wins", name); memoPaint(sBox, "strat", name); } // before any wait
    const { teamDocs } = T ? await chrome.storage.local.get("teamDocs").catch(() => ({})) : {};
    const docs = T ? T.forClient((teamDocs && teamDocs.list) || [], [name]) : [];
    if (T) { try { kpiInto(kBox, T, name, docs.find((x) => x.kind === "kpi")); } catch (e) {} paintKpiTodo(pg, name); try { winsDocInto(wBox, T, name, docs.find((x) => x.kind === "wins")); } catch (e) {} try { stratInto(sBox, name, docs.find((x) => x.kind === "strategy")); } catch (e) {} }
    const when = (ms) => new Date(ms).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    const w = TP && TP.wnLinkFor ? await TP.wnLinkFor(name, true).catch(() => null) : null;
    if (w && w.orig) parts.push('<a href="' + esc(w.orig) + '" target="_blank" rel="noopener" data-gprof="1" title="This client\'s original What\'s Next' + (w.tab ? " tab (" + esc(w.tab) + ")" : "") + '">📋 What\'s Next' + (w.tab ? " · " + esc(w.tab) : "") + " ↗</a>");
    for (const x of docs.slice(0, 6)) {
      parts.push('<span><a href="' + esc(x.url) + '" target="_blank" rel="noopener"' + (/^(doc|sheet|slides|file):/.test(x.id) ? ' data-gprof="1"' : "") + ' title="The newest ' + esc(x.label) + " sent in Slack" + (x.older ? " - replaces " + esc(x.older.title) : "") + '">📌 ' + esc(x.label) + ": " + esc(x.title) + "</a> <small>sent " + esc(when(x.at)) + (x.byName ? " by " + esc(x.byName) : "") + "</small></span>");
    }
    if (!parts.length || !el.isConnected) return;
    el.innerHTML = parts.join("");
    el.hidden = false;
  }

  // ---- Strategy: the newest strategy sent in Slack, drawn from the report itself (nothing added or guessed): its
  // "At a glance" figures, the roadmap briefs as cards with their areas (Local, On-page...) to filter by, and
  // every other section folded, with section buttons and a search. ----
  const ST_TAGS = new Set(["P", "UL", "OL", "LI", "TABLE", "THEAD", "TBODY", "TFOOT", "TR", "TH", "TD", "H3", "H4", "H5", "STRONG", "B", "EM", "I", "BR", "A", "BLOCKQUOTE", "CODE", "SMALL", "SUP", "SUB", "DIV"]);
  // a node -> plain HTML: known tags only, no attributes but a web link's address and a cell's span
  function stClean(n) {
    if (n.nodeType === 3) return esc(n.nodeValue);
    if (n.nodeType !== 1) return "";
    const t = n.tagName, inner = [...n.childNodes].map(stClean).join("");
    if (t === "SPAN" && /^(src|source|note|cite)$/i.test(n.className)) return "<small>" + inner + "</small>"; // where a figure comes from: on its own line, not glued to the sentence
    if (!ST_TAGS.has(t)) return inner;
    if (t === "BR") return "<br>";
    if (t === "A") { const h = n.getAttribute("href") || ""; return /^https?:\/\//i.test(h) ? '<a href="' + esc(h) + '" target="_blank" rel="noopener">' + inner + "</a>" : inner; }
    if (t === "TABLE") return '<div class="sd-st-tw"><table>' + inner + "</table></div>";
    const span = (t === "TD" || t === "TH") && Number(n.getAttribute("colspan")) > 1 ? ' colspan="' + Number(n.getAttribute("colspan")) + '"' : "";
    return "<" + t.toLowerCase() + span + ">" + inner + "</" + t.toLowerCase() + ">";
  }
  const stText = (n) => String((n && n.textContent) || "").replace(/\s+/g, " ").trim();
  // the report's HTML -> { title, meta, stats: [{ n, l }], secs: [{ title, html, briefs: [{ title, areas, when, html }] }] } or null
  function parseStrat(html) {
    if (!/<h2\b/i.test(html || "")) return null;
    const doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelectorAll("nav, .toc, .stat-row, p.read, header").forEach((x) => { if (!x.closest("h2")) x.dataset.skip = "1"; });
    const stats = [...doc.querySelectorAll(".stat-card")].map((c) => ({ n: stText(c.querySelector(".stat-number")), l: stText(c.querySelector(".stat-label")) })).filter((s) => s.n);
    const h2s = [...doc.querySelectorAll("h2")];
    const secs = h2s.map((h, i) => {
      // everything after this heading up to the next one, in document order
      const out = [], briefs = []; let when = "";
      const stop = h2s[i + 1];
      for (let n = h.nextSibling; n && n !== stop; n = n.nextSibling) {
        if (n.nodeType === 1 && stop && n.contains(stop)) break;
        if (n.nodeType !== 1) { if (n.nodeType === 3 && n.nodeValue.trim()) out.push(esc(n.nodeValue)); continue; }
        if (n.dataset.skip) continue;
        if (n.matches("h4.window, h3.window")) { when = stText(n); continue; } // heads its group of briefs below
        if (n.matches(".brief")) {
          const hd = n.querySelector("h3, h4"), areas = hd ? [...hd.querySelectorAll(".area")].map(stText).filter(Boolean) : [];
          if (hd) hd.querySelectorAll(".area").forEach((a) => a.remove());
          const title = stText(hd); if (hd) hd.remove();
          briefs.push({ title, areas, when, html: [...n.childNodes].map(stClean).join("") });
          continue;
        }
        out.push(stClean(n));
      }
      return { title: stText(h), html: out.join(""), briefs };
    }).filter((s) => s.title && (s.html.replace(/<[^>]+>/g, "").trim() || s.briefs.length));
    return { title: stText(doc.querySelector(".report-title")) || stText(doc.querySelector("title")), meta: stText(doc.querySelector(".report-meta")).replace(/\s*\|\s*/g, " · "), stats, secs };
  }
  function stratInto(box, name, d) {
    if (!box) return;
    if (!d) { if (!docMemo.has("strat|" + name)) box.hidden = true; return; }
    const sig = docSig(d) + "|" + (d.err || ""), key = "strat|" + name;
    if (docMemo.has(key) && docMemo.get(key).sig === sig) return;
    const when = d.at ? new Date(d.at).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
    const head = '<div class="sd-perf-h"><span>STRATEGY</span><small>' + esc(d.title || "the newest strategy") + " · sent " + esc(when) + (d.byName ? " by " + esc(d.byName) : "") + ' · <a href="' + esc(d.url) + '" target="_blank" rel="noopener"' + (/^(doc|sheet|slides|file):/.test(d.id) ? ' data-gprof="1"' : "") + ">open it ↗</a></small>" + CHECK_BTN + "</div>";
    const S = (() => { try { return parseStrat(d.text); } catch (e) { return null; } })();
    let html;
    if (S && S.secs.length) {
      const areas = [...new Set(S.secs.flatMap((s) => s.briefs.flatMap((b) => b.areas)))];
      const brief = (b) => '<article class="sd-st-brief" data-areas="' + esc(b.areas.join("|")) + '"><div class="sd-st-btop">' + b.areas.map((a) => '<span class="sd-st-area">' + esc(a) + "</span>").join("") + "</div><h4>" + esc(b.title) + '</h4><details><summary>Read the brief</summary><div class="sd-st-body">' + b.html + "</div></details></article>";
      html = head + (S.title || S.meta ? '<div class="sd-st-title">' + (S.title ? "<b>" + esc(S.title) + "</b>" : "") + (S.meta ? "<small>" + esc(S.meta) + "</small>" : "") + "</div>" : "") +
        (S.stats.length ? '<div class="sd-st-stats">' + S.stats.map((s) => '<div class="sd-st-stat"><b>' + esc(s.n) + "</b><span>" + esc(s.l) + "</span></div>").join("") + "</div>" : "") +
        '<div class="sd-st-layout"><aside class="sd-st-side"><input type="search" class="sd-st-q" placeholder="🔍 Find in the strategy" aria-label="Find in the strategy">' +
        '<div class="sd-st-found" hidden aria-live="polite"><span></span><button type="button" data-hit="-1" title="Previous match" aria-label="Previous match">‹</button><button type="button" data-hit="1" title="Next match (Enter)" aria-label="Next match">›</button></div>' +
        '<nav class="sd-st-chips" aria-label="Sections">' + S.secs.map((s, i) => '<button type="button" data-st="' + i + '" title="' + esc(s.title) + '"><i>' + (i + 1) + "</i><span>" + esc(s.title.replace(/^\d+\.\s*/, "")) + "</span>" + (s.briefs.length ? "<small>" + s.briefs.length + "</small>" : "") + "</button>").join("") + "</nav>" +
        '<button type="button" class="lnk sd-st-all">Show the whole strategy</button></aside><div class="sd-st-main">' +
        (areas.length > 1 ? '<div class="sd-kroles" role="group" aria-label="Area"><span>Briefs for:</span><button type="button" class="on" data-sta="">All</button>' + areas.map((a) => '<button type="button" data-sta="' + esc(a) + '">' + esc(a) + "</button>").join("") + '<small class="sd-st-cnt" aria-live="polite"></small></div>' : "") +
        S.secs.map((s, i) => '<section class="sd-st-sec" data-st="' + i + '"><header><small>' + (i + 1) + " of " + S.secs.length + (s.briefs.length ? " · " + s.briefs.length + " brief" + (s.briefs.length === 1 ? "" : "s") : "") + "</small><h3>" + esc(s.title.replace(/^\d+\.\s*/, "")) + '</h3></header><div class="sd-st-body">' + s.html + "</div>" +
          [...new Set(s.briefs.map((b) => b.when))].map((w) => '<div class="sd-st-win">' + (w ? "<h5>" + esc(w) + "</h5>" : "") + '<div class="sd-st-grid">' + s.briefs.filter((b) => b.when === w).map(brief).join("") + "</div></div>").join("") + "</section>").join("") +
        '<div class="sd-st-pn"><button type="button" data-pn="-1"></button><button type="button" data-pn="1"></button></div>' +
        '<p class="sd-st-none" hidden>Nothing in the strategy matches that.</p>' +
        (d.slack && /\.html?$/i.test((d.slack && d.slack.name) || "") && d.clean !== 1 ? '<div class="sd-st-part">Only the start of this report has been read so far; all of it is read at the next Slack check.</div>' : "") + "</div></div>";
    } else if (String(d.text || "").trim() && !/^\s*</.test(d.text)) {
      // a Google Doc's text: its lines, the first ones shown
      const lines = String(d.text).replace(/\r\n?/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean);
      const li = (l) => (/^[*•-]\s+/.test(l) ? "<li>" + esc(l.replace(/^[*•-]\s+/, "")) + "</li>" : '<li class="h">' + esc(l) + "</li>");
      html = head + '<ul class="sd-wl">' + lines.slice(0, 14).map(li).join("") + "</ul>" + (lines.length > 14 ? '<details class="sd-kpit-more"><summary>Show all (' + lines.length + ' lines)</summary><ul class="sd-wl">' + lines.slice(14).map(li).join("") + "</ul></details>" : "");
    } else {
      html = head + noText(d);
    }
    docMemo.set(key, { sig, html });
    if (!box.isConnected) return;
    box.innerHTML = html; box.hidden = false; loadPics(box); paintCheck(box);
    wireStrat(box, name);
  }
  // The contents on the left, the section you picked on the right (or the whole strategy, one below the other).
  // What the reader picked is kept per client: the page is drawn again when a PageSpeed test starts or ends.
  const stView = new Map();
  function wireStrat(box, name) {
    const secs = [...box.querySelectorAll(".sd-st-sec")], q = box.querySelector(".sd-st-q"), none = box.querySelector(".sd-st-none"), main = box.querySelector(".sd-st-main");
    if (!secs.length) return;
    const view = stView.get(name) || { area: "", at: 0, all: false, q: "" };
    stView.set(name, view);
    const tabs = secs.map((s) => box.querySelector('.sd-st-chips [data-st="' + s.dataset.st + '"]')), title = (i) => tabs[i].title.replace(/^\d+\.\s*/, "");
    const all = box.querySelector(".sd-st-all"), pn = [...box.querySelectorAll("[data-pn]")];
    let hits = [], at = -1;
    const panel = box.closest(".sd-panel"), topOf = (el, gap) => { if (!panel) return; const t = panel.querySelector(".sd-top"); return panel.scrollTop + el.getBoundingClientRect().top - panel.getBoundingClientRect().top - (t ? t.offsetHeight : 0) - gap; };
    const show = () => {
      const on = secs.map((s, i) => i).filter((i) => !secs[i].hidden);
      if (!on.includes(view.at) && on.length) view.at = on[0];
      secs.forEach((s, i) => { s.classList.toggle("sd-st-off", !view.all && i !== view.at); tabs[i].hidden = s.hidden; tabs[i].classList.toggle("on", i === view.at); tabs[i].setAttribute("aria-current", i === view.at ? "true" : "false"); });
      if (all) all.textContent = view.all ? "Show one section at a time" : "Show the whole strategy";
      pn.forEach((b) => { const i = on[on.indexOf(view.at) + Number(b.dataset.pn)]; b.hidden = view.all || i == null; if (i != null) { b.dataset.to = i; b.innerHTML = b.dataset.pn < 0 ? "<small>‹ Before</small>" + esc(title(i)) : "<small>Next ›</small>" + esc(title(i)); } });
    };
    // One section: its top comes into view only when the reader is further down.
    const goTo = (i) => { view.at = i; show(); const y = topOf(view.all ? secs[i] : main, 12); if (panel && (view.all || panel.scrollTop > y)) panel.scrollTo({ top: y, behavior: view.all ? "smooth" : "auto" }); };
    // the matches are highlighted; ‹ › (or Enter) go from one to the next
    const unmark = () => box.querySelectorAll("mark.sd-st-hit").forEach((m) => { const p = m.parentNode; p.replaceChild(document.createTextNode(m.textContent), m); p.normalize(); });
    const mark = (root, t) => {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), nodes = [];
      while (w.nextNode()) nodes.push(w.currentNode);
      for (const n of nodes) {
        const s = n.nodeValue, low = s.toLowerCase(); let i = low.indexOf(t);
        if (i < 0) continue;
        const frag = document.createDocumentFragment(); let last = 0;
        while (i >= 0) { frag.append(s.slice(last, i)); const m = document.createElement("mark"); m.className = "sd-st-hit"; m.textContent = s.slice(i, i + t.length); frag.append(m); last = i + t.length; i = low.indexOf(t, last); }
        frag.append(s.slice(last)); n.parentNode.replaceChild(frag, n);
      }
    };
    const found = box.querySelector(".sd-st-found");
    const go = (step) => {
      if (!hits.length) return;
      if (hits[at]) hits[at].classList.remove("cur");
      at = (at + step + hits.length) % hits.length;
      const m = hits[at]; m.classList.add("cur");
      view.at = secs.indexOf(m.closest(".sd-st-sec")); show();
      const dd = m.closest(".sd-st-brief details"); if (dd) dd.open = true;
      if (panel) panel.scrollTo({ top: topOf(m, 120), behavior: "smooth" });
      found.querySelector("span").textContent = (at + 1) + " of " + hits.length;
    };
    const apply = (typed) => {
      const t = q ? q.value.trim().toLowerCase() : "", area = view.area;
      for (const s of secs) {
        let hit = !t || s.textContent.toLowerCase().includes(t), briefs = 0;
        s.querySelectorAll(".sd-st-brief").forEach((b) => {
          const ok = (!area || b.dataset.areas.split("|").includes(area)) && (!t || b.textContent.toLowerCase().includes(t));
          b.hidden = !ok; if (ok) briefs++;
        });
        s.querySelectorAll(".sd-st-win").forEach((g) => { g.hidden = ![...g.querySelectorAll(".sd-st-brief")].some((b) => !b.hidden); });
        if (area && s.querySelector(".sd-st-brief")) hit = hit && briefs > 0;
        s.hidden = !hit;
      }
      if (none) none.hidden = secs.some((s) => !s.hidden);
      unmark(); hits = []; at = -1;
      if (t.length >= 2) {
        secs.filter((s) => !s.hidden).forEach((s) => mark(s, t));
        hits = [...box.querySelectorAll("mark.sd-st-hit")].filter((m) => !m.closest("[hidden]"));
      }
      if (found) { found.hidden = t.length < 2; found.querySelector("span").textContent = hits.length ? hits.length + (hits.length === 1 ? " match" : " matches") : "No matches"; }
      const cnt = box.querySelector(".sd-st-cnt");
      if (cnt) { const all = box.querySelectorAll(".sd-st-brief"), on = [...all].filter((b) => !b.hidden).length; cnt.textContent = area || t ? on + " of " + all.length + " briefs" : ""; }
      box.querySelectorAll("[data-sta]").forEach((x) => x.classList.toggle("on", x.dataset.sta === area));
      view.q = q ? q.value : "";
      show();
      if (typed && hits.length) go(1);
    };
    let qT = 0;
    if (q) { q.oninput = () => { clearTimeout(qT); qT = setTimeout(() => apply(true), 250); }; q.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); go(e.shiftKey ? -1 : 1); } }; }
    if (found) found.querySelectorAll("[data-hit]").forEach((b) => { b.onclick = () => go(Number(b.dataset.hit)); });
    if (all) all.onclick = () => { view.all = !view.all; goTo(view.at); };
    tabs.forEach((b, i) => { b.onclick = () => goTo(i); });
    pn.forEach((b) => { b.onclick = () => goTo(Number(b.dataset.to)); });
    box.querySelectorAll("[data-sta]").forEach((b) => { b.onclick = () => {
      view.area = b.dataset.sta; apply();
      // the briefs are in the roadmap: take the reader there
      const i = view.area ? secs.findIndex((x) => !x.hidden && x.querySelector(".sd-st-brief:not([hidden])")) : -1;
      if (i >= 0) goTo(i);
    }; });
    if (view.area && !box.querySelector('[data-sta="' + CSS.escape(view.area) + '"]')) view.area = "";
    if (q && view.q) q.value = view.q;
    apply();
  }

  // ---- SEO wins: one card per win, its headline figure big, "what it means" in one line, the proof folded ----
  const hiText = (t) => esc(t)
    .replace(/(?:&quot;|“)([^“”<>]{2,70}?)(?:&quot;|”)/g, '<span class="sd-kw">$1</span>')
    .replace(/\b(from\s+\$?\d[\d.,]*%?\s+(?:[a-z]+\s+){0,4}?to\s+\$?\d[\d.,]*%?|\d[\d.,]*\s?%|\d{1,2}(?:st|nd|rd|th)|top\s+\d{1,2}|page (?:one|1))\b/gi, "<mark>$1</mark>");
  function winsDocInto(box, T, name, d) {
    if (!box) return;
    if (!d) { if (!docMemo.has("wins|" + name)) box.hidden = true; return; }
    const sig = docSig(d), key = "wins|" + name;
    if (docMemo.has(key) && docMemo.get(key).sig === sig) return;
    const when = d.at ? new Date(d.at).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
    const head = '<div class="sd-perf-h"><span>SEO WINS</span><small>' + esc(d.title || "the newest wins doc") + " · sent " + esc(when) + (d.byName ? " by " + esc(d.byName) : "") + ' · <a href="' + esc(d.url) + '" target="_blank" rel="noopener" data-gprof="1">open the doc ↗</a></small>' + CHECK_BTN + "</div>";
    const W = T.parseWins ? T.parseWins(d.text) : null;
    let html;
    if (W) {
      const metric = (m) => !m ? '<div class="sd-win-m none">✓</div>'
        : m.kind === "change" ? '<div class="sd-win-m"><s>' + esc(m.from) + "</s><i>→</i><b>" + esc(m.to) + "</b>" + (m.label ? "<small>" + esc(m.label) + "</small>" : "") + "</div>"
        : '<div class="sd-win-m"><b>' + esc(m.value) + "</b>" + (m.label ? "<small>" + esc(m.label) + "</small>" : "") + "</div>";
      const card = (w) => '<article class="sd-win"><div class="sd-win-top"><span class="sd-win-n">' + w.n + "</span>" + (w.section ? '<span class="sd-win-sec" title="' + esc(w.section) + '">' + esc(w.section) + "</span>" : "") + "</div>" +
        metric(w.metric) + "<h4>" + hiText(w.title) + "</h4>" +
        (w.meaning ? '<p class="sd-win-mean">💡 ' + esc(w.meaning) + "</p>" : "") +
        (w.details.length || w.proof.length ? '<details class="sd-win-more"><summary>How we know</summary>' + w.details.map((x) => "<p>" + hiText(x) + "</p>").join("") + w.proof.map((x) => '<p class="sd-win-proof">📷 ' + esc(x) + "</p>").join("") + "</details>" : "") + "</article>";
      const secs = [...new Set(W.wins.map((w) => w.section).filter(Boolean))];
      html = head + '<div class="sd-wsum"><b>' + W.wins.length + "</b><span>" + (W.wins.length === 1 ? "win" : "wins") + "</span>" + (W.sub ? '<small>' + esc(W.sub) + "</small>" : "") + "</div>" +
        (W.intro ? '<p class="sd-wintro" title="' + esc(W.intro) + '">' + esc(W.intro) + "</p>" : "") +
        (secs.length > 1 ? '<div class="sd-wsecs">' + secs.map((s) => "<span>" + esc(s) + "</span>").join("") + "</div>" : "") +
        '<div class="sd-wgrid">' + W.wins.slice(0, 6).map(card).join("") + "</div>" +
        (W.wins.length > 6 ? '<details class="sd-kpit-more"><summary>' + (W.wins.length - 6) + " more " + (W.wins.length - 6 === 1 ? "win" : "wins") + '</summary><div class="sd-wgrid">' + W.wins.slice(6).map(card).join("") + "</div></details>" : "");
    } else {
      // Not in the usual shape: its lines as a list, the first ones shown.
      const lines = String(d.text || "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/\t+/g, " · ").replace(/^[\s·]+|[\s·]+$/g, "")).filter(Boolean);
      const body = lines.slice(lines[0] && d.title && lines[0].toLowerCase() === String(d.title).toLowerCase() ? 1 : 0);
      const li = (l) => (/^[*•-]\s+/.test(l) ? "<li>" + hiText(l.replace(/^[*•-]\s+/, "")) + "</li>" : '<li class="h">' + hiText(l) + "</li>");
      html = head + (body.length ? '<ul class="sd-wl">' + body.slice(0, 12).map(li).join("") + "</ul>" + (body.length > 12 ? '<details class="sd-kpit-more"><summary>Show all (' + body.length + ' lines)</summary><ul class="sd-wl">' + body.slice(12).map(li).join("") + "</ul></details>" : "")
        : noText(d));
    }
    docMemo.set(key, { sig, html });
    if (!box.isConnected) return;
    box.innerHTML = html;
    box.hidden = false; loadPics(box); paintCheck(box);
  }

  // ---- KPI targets: the main number first, each measure's Now, this month's target, the next one and the final
  // one, how far off it is ("4 more to reach Dec"), and a role filter (Technical, On-page, ...) so each person
  // sees what is theirs to move. ----
  const { KPI_ROLES = [], kpiRoleOf } = window.PcmTeamDocs || {};
  function wireKpi(box) {
    const apply = () => {
      box.querySelectorAll("[data-kf]").forEach((x) => x.classList.toggle("on", x.dataset.kf === kpiStatus));
      box.querySelectorAll("[data-krole]").forEach((x) => x.classList.toggle("on", x.dataset.krole === kpiRole));
      const trs = [...box.querySelectorAll(".sd-kpit-t:not(.all) tbody tr")];
      trs.forEach((tr) => { if (!tr.classList.contains("g")) tr.hidden = (!!kpiStatus && tr.dataset.ks !== kpiStatus) || (!!kpiRole && tr.dataset.kr !== kpiRole); });
      trs.forEach((tr, i) => { if (tr.classList.contains("g")) { let j = i + 1, any = false; while (j < trs.length && !trs[j].classList.contains("g")) { if (!trs[j].hidden) any = true; j++; } tr.hidden = !any; } });
      const none = box.querySelector(".sd-knone"); if (none) none.hidden = trs.some((tr) => !tr.classList.contains("g") && !tr.hidden);
    };
    box.querySelectorAll("[data-kf]").forEach((b) => { b.onclick = () => { kpiStatus = kpiStatus === b.dataset.kf ? "" : b.dataset.kf; apply(); }; });
    box.querySelectorAll("[data-krole]").forEach((b) => { b.onclick = () => { kpiRole = b.dataset.krole; try { localStorage.setItem("sdKpiRole", kpiRole); } catch (e) {} apply(); }; });
    apply();
  }
  function kpiInto(box, T, name, d) {
    if (!box) return;
    const k = d && d.text ? T.parseKpi(d.text) : null;
    if (!k && !d) { if (!docMemo.has("kpi|" + name)) box.hidden = true; return; }
    if (!k) { // sent but not read yet, unreadable or not a target table: still its own tab, saying why, with the doc a click away
      const sig0 = docSig(d) + "|raw|" + (d.err || ""), key0 = "kpi|" + name;
      if (docMemo.has(key0) && docMemo.get(key0).sig === sig0) return;
      const when = d.at ? new Date(d.at).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : "";
      const lines = String(d.text || "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/\t+/g, " · ").replace(/^[\s·]+|[\s·]+$/g, "")).filter(Boolean);
      const why = d.err ? "The extension couldn't read it: " + d.err + ". It reads Google Docs with the Google account signed in to this Chrome profile; sign in to the account that owns the doc here, and press Check now."
        : "It isn't laid out as a table of measures and monthly targets, so it can't be scored. Its text:";
      const html0 = '<div class="sd-perf-h"><span>KPI TARGETS</span><small>' + esc(d.title || "the newest KPI doc") + " · sent " + esc(when) + (d.byName ? " by " + esc(d.byName) : "") + ' · <a href="' + esc(d.url) + '" target="_blank" rel="noopener" data-gprof="1">open the doc ↗</a></small>' + CHECK_BTN + "</div>" +
        (!d.text && !d.err ? noText(d) : '<div class="hint">' + esc(why) + "</div>") + (d.text && lines.length ? '<ul class="sd-wl">' + lines.slice(0, 20).map((l) => "<li>" + esc(l) + "</li>").join("") + "</ul>" : "");
      docMemo.set(key0, { sig: sig0, html: html0 });
      if (!box.isConnected) return;
      box.innerHTML = html0; box.hidden = false; loadPics(box); paintCheck(box); return;
    }
    const sig = docSig(d) + "|" + new Date().getMonth(), key = "kpi|" + name;
    if (docMemo.has(key) && docMemo.get(key).sig === sig) return;
    const ci = T.kpiCol(k);
    const cur = k.cols[ci] || "", next = k.cols[ci + 1] || "", li = k.cols.length - 1, last = li > ci + 1 ? k.cols[li] : "";
    const state = (r) => T.kpiState(r, ci);
    const LAB = { ok: "On track", near: "Close", behind: "Behind", na: "Not scored" };
    const NA_TIP = "Not scored: this month's target is a task, a change (like +10%) or words, not a number the extension can compare with Now. Check it in the doc.";
    const rows = [], counts = { ok: 0, near: 0, behind: 0, na: 0 }, roleN = {};
    k.groups.forEach((g) => g.rows.forEach((r) => { r._s = state(r); r._r = kpiRoleOf(g, r); counts[r._s.k]++; if (r._r) roleN[r._r] = (roleN[r._r] || 0) + 1; rows.push(r); }));
    const num = (x) => (Math.abs(x) >= 999950 ? (Math.round(x / 1e5) / 10) + "M" : Math.abs(x) >= 1000 ? (Math.round(x / 100) / 10) + "k" : String(Math.round(x * 10) / 10));
    const gap = (s) => (s.k === "near" || s.k === "behind" ? (s.low ? num(s.now - s.want) + " lower" : num(s.want - s.now) + " more") + " to reach " + cur : "");
    const bar = (s) => s.p == null ? "" : '<span class="sd-kbar ' + s.k + '" title="' + (s.p >= 1 ? "Now already meets " + esc(cur) + "'s target" : Math.round(s.p * 100) + "% of the way to " + esc(cur) + "'s target") + '"><i style="width:' + Math.round(s.p * 100) + '%"></i></span>';
    const roleName = (x) => (KPI_ROLES.find((y) => y[0] === x) || [, ""])[1];
    const row = (r, g) => '<tr data-ks="' + r._s.k + '" data-kr="' + r._r + '"><td>' + esc(r.label) + (r.source ? "<small>" + esc(r.source) + "</small>" : "") + (r._r && r._r !== kpiRoleOf(g, { label: "" }) ? '<span class="sd-krt">' + roleName(r._r) + "</span>" : "") + "</td><td>" + esc(r.vals[0] || "-") + '</td><td class="cur">' + esc(r.vals[ci] || "-") + "</td><td>" + esc(r.vals[ci + 1] || "") + "</td>" +
      (last ? '<td class="fin">' + esc(r.vals[li] || "") + "</td>" : "") +
      '<td><span class="sd-kchip ' + r._s.k + '"' + (r._s.k === "na" ? ' title="' + esc(NA_TIP) + '"' : "") + ">" + LAB[r._s.k] + "</span>" + bar(r._s) + (gap(r._s) ? '<small class="sd-kgap">' + esc(gap(r._s)) + "</small>" : "") + "</td></tr>";
    const cols = 5 + (last ? 1 : 0);
    const all = '<table class="sd-kpit-t all"><thead><tr><th>What we measure</th>' + k.cols.map((c) => "<th>" + esc(c) + "</th>").join("") + "</tr></thead><tbody>" +
      k.groups.map((g) => (g.name ? '<tr class="g"><td colspan="' + (k.cols.length + 1) + '">' + esc(g.name) + "</td></tr>" : "") + g.rows.map((r) => "<tr><td>" + esc(r.label) + "</td>" + r.vals.map((v) => "<td>" + esc(v) + "</td>").join("") + "</tr>").join("")).join("") + "</tbody></table>";
    const roles = KPI_ROLES.filter((x) => roleN[x[0]]);
    if (kpiRole && !roleN[kpiRole]) kpiRole = "";
    kpiTodo.set(name, rows.filter((r) => r._s.k === "behind" || r._s.k === "near").sort((a, b) => (a._s.k === "behind" ? 0 : 1) - (b._s.k === "behind" ? 0 : 1)).map((r) => {
      const lab = r.label.replace(/\s+/g, " ").trim(), part = r._r ? roleName(r._r) : "";
      return [r._s.k === "behind" ? 1 : 2, lab + ": now " + (r.vals[0] || "-") + ", " + cur + " target " + (r.vals[ci] || "-") + (gap(r._s) ? " (" + gap(r._s) + ")" : "") + (part ? " · " + part : ""), "Move \u201C" + lab.slice(0, 60) + "\u201D toward " + cur + "'s target", { kpi: true, label: lab, month: cur, doc: d.url || "" }];
    }));
    const html = '<div class="sd-perf-h"><span>KPI TARGETS</span><small>from the newest KPI doc' + (d.byName ? ", sent by " + esc(d.byName) : "") + ' · <a href="' + esc(d.url) + '" target="_blank" rel="noopener" data-gprof="1">open the doc ↗</a></small>' + CHECK_BTN + "</div>" +
      '<div class="sd-ktop">' + (k.main.length ? '<div class="sd-kpit-main"><b>🎯 Main target</b>' + k.main.map((x) => "<div>" + esc(x) + "</div>").join("") + "</div>" : "") +
      (rows.length ? '<div class="sd-ksum">' + ["ok", "near", "behind", "na"].map((x) => '<button type="button" class="sd-ksum-b ' + x + '" data-kf="' + x + '" title="' + (x === "na" ? esc(NA_TIP) + " " : "") + 'Show only these rows (click again for all)"><b>' + counts[x] + "</b><span>" + LAB[x] + "</span></button>").join("") +
        '<div class="sd-ksum-n">Now vs ' + esc(cur) + "'s target</div></div>" : "") + "</div>" +
      (roles.length > 1 ? '<div class="sd-kroles" role="group" aria-label="My part"><span>My part:</span><button type="button" data-krole="" title="Every measure">All</button>' + roles.map((x) => '<button type="button" data-krole="' + x[0] + '" title="Only the measures ' + x[1] + ' work moves">' + x[1] + " <small>" + roleN[x[0]] + "</small></button>").join("") + "</div>" : "") +
      (k.groups.length ? '<table class="sd-kpit-t"><thead><tr><th>What we measure</th><th>' + esc(k.cols[0] || "Now") + '</th><th class="cur">' + esc(cur) + " target</th><th>" + esc(next) + (next ? " target" : "") + "</th>" + (last ? '<th class="fin">' + esc(last) + " target</th>" : "") + "<th>Now vs " + esc(cur) + "</th></tr></thead><tbody>" +
        k.groups.map((g) => (g.name ? '<tr class="g"><td colspan="' + cols + '">' + esc(g.name) + "</td></tr>" : "") + g.rows.map((r) => row(r, g)).join("")).join("") + "</tbody></table>" +
        '<div class="hint sd-knone" hidden>No measure for this part matches - pick All.</div>' +
        '<details class="sd-kpit-more"><summary>Every month</summary>' + all + "</details>" : "");
    docMemo.set(key, { sig, html });
    if (!box.isConnected) return;
    box.innerHTML = html;
    box.hidden = false; paintCheck(box);
    wireKpi(box);
  }
  async function open(c, keepScroll) {
    const my = ++gen, wasOpen = !!box;
    cur = c;
    const sg = await chrome.storage.local.get(["siteHist", "psiKey", "psiRunning", "psiCfg", "gdataAuth", "gdataAccounts", "teamDocs", "settings"]).catch(() => ({}));
    docAt = Number((sg.teamDocs || {}).at) || 0; { const m = (sg.settings || {}).teamDocsMin; docEvery = EVERY.some((x) => x[0] === m) ? m : 30; }
    if (my !== gen) return; // closed (or redrawn again) while this one was reading
    const tuneWas = box && box.querySelector(".sd-tune:not([hidden])") ? box.querySelector(".sd-tune").dataset.dev || "mobile" : "";
    if (box) { box.remove(); box = null; }
    const pc = sg.psiCfg || {}, runs = { all: Number(pc.runs) || 1, site: Number(pc.site && pc.site[c.site.url] && pc.site[c.site.url].runs) || 0 };
    const hist = (sg.siteHist || {})[c.site.url] || [];
    const running = !!(sg.psiRunning && Array.isArray(sg.psiRunning.urls) && sg.psiRunning.urls[0] === c.site.url && Date.now() - (Number(sg.psiRunning.at) || 0) < 5 * 60000) || !!c._testing;
    const days = series(hist), st = c.st || {};
    cur = c; curDays = days;
    const upAvg = avg(days.map((d) => d.up).filter((v) => v != null)), msAvg = avg(days.slice(-7).map((d) => d.ms).filter((v) => v != null));
    const dom = (c.ps && c.ps.dom) || (c.rec && c.rec.pageDom) || 0;
    const kb = c.rec && c.rec.pageKb, gz = c.rec && c.rec.pageGzKb, v = verdict(days);
    const status = st.paused ? ["paused", "⏸ Client paused"] : c.isOff ? ["off", "⏹ Monitoring off"] : st.up === true ? ["ok", "✅ Up"] : st.up === false ? ["bad", "🚨 Down"] : ["", "⚪ Not checked yet"];
    const tg = c.tags;
    const tagTxt = !tg ? "not read yet" : [tg.ga.length ? "GA ✓" : tg.gaUnknown ? "GA ?" : "GA ✗", tg.gtm.length || tg.gtmHand ? "GTM ✓" + (tg.gtm.length > 1 ? "×" + tg.gtm.length : "") : "GTM ✗", tg.clarity ? "Clarity ✓" : "Clarity ✗"].join(" · ");
    const lv = ["Fix now", "Soon", "Nice to have"], items = todo(c, days);
    box = document.createElement("div");
    box.className = "sd-back" + (wasOpen ? " sd-noanim" : "");
    box.innerHTML = '<div class="sd-panel" role="dialog" aria-label="' + esc(c.site.name || c.site.url) + '">' +
      '<div class="sd-top"><div class="sd-head"><button type="button" class="sd-backbtn" title="Back to Site monitor (Esc)">← Site monitor</button><div><h3>' + esc(c.site.name || c.site.url) + '</h3><a href="' + esc(c.site.url) + '" target="_blank" rel="noopener" class="hint">' + esc(c.site.url) + ' ↗</a></div><span class="sd-st ' + status[0] + '">' + status[1] + '</span><span class="sd-sp"></span><span class="sd-msg" aria-live="polite"></span>' +
      '<span class="sd-sharewrap"><button type="button" class="sd-export" title="Technical checklist, technical stats and win reports, or the monthly leads report">📄 Export report ▾</button></span><span class="sd-sharewrap"><button type="button" class="sd-share" title="Share this site\'s report: open it as a page, save it as PDF or HTML, or copy it">🔗 Share ▾</button></span><button type="button" class="sd-check">Check now</button><button type="button" class="sd-x" data-close aria-label="Close" title="Close (Esc)">✕</button></div>' +
      '<nav class="sd-nav" aria-label="Sections"></nav></div><div class="sd-body">' +
      '<div class="sd-verdict ' + v.k + '">' + (v.k === "better" ? "📈 " : v.k === "worse" ? "📉 " : "➖ ") + esc(v.text) + "</div>" +
      '<div class="sd-teamlinks" hidden></div>' +
      '<div class="sd-over" hidden></div>' +
      '<div class="sd-layout"><div class="sd-main">' +
      '<div class="sd-kpit" data-sec="KPI targets" hidden></div>' +
      '<div class="sd-kpit sd-winsdoc" data-sec="SEO wins" hidden></div>' +
      '<div class="sd-kpit sd-strat" data-sec="Strategy" hidden></div>' +
      perfCard(c.ps, !!sg.psiKey, running, runs) +
      '<div class="sd-gd" data-gd data-sec="Search & traffic"><div class="sd-perf-h"><span>SEARCH &amp; TRAFFIC</span><small>Google Search Console + Analytics 4</small><span class="sd-sp"></span><button type="button" class="sd-gdref" title="Read it again now">↻ Refresh</button></div><div class="sd-gd-b"></div></div>' +
      '<div class="sd-gd sd-winsbox" data-wins data-sec="Client wins"><div class="sd-perf-h"><span>CLIENT WINS</span><small>for the monthly report · complete months only</small><span class="sd-sp"></span><label class="sd-wins-allt" title="Every metric, every tier, up and down - for our own checks, never copied"><input type="checkbox" class="sd-wins-allc" /> All numbers (internal)</label><button type="button" class="sd-wins-copy" hidden title="Copies only the win sentences (plain text) for the client report">📋 Copy for report</button><button type="button" class="sd-winsref" title="Read the monthly numbers again">↻</button></div><div class="sd-wins-b"></div></div>' +
      '</div><div class="sd-aside"><div class="sd-ovl">' +
      '<div class="sd-ms sd-ovgd" hidden></div>' +
      '<div class="sd-gd sd-health" data-sec="Health"><div class="sd-perf-h"><span>SITE HEALTH</span><small>from the 5-minute checks, last 30 days</small></div>' +
      '<div class="sd-ms">' +
        upStrip(days, upAvg != null ? upAvg.toFixed(upAvg >= 99.95 ? 0 : 2) + "%" : "-", days.length ? "last " + days.length + " day" + (days.length === 1 ? "" : "s") : "no history yet", upAvg != null && upAvg < 99 ? "bad" : "") +
        metric(days, "ms", { name: "Reply time", val: msAvg != null ? msTxt(msAvg) : st.lastMs ? msTxt(st.lastMs) : "-", sub: msAvg != null ? "7-day average" : "last check", cls: (msAvg || st.lastMs || 0) > 2000 ? "bad" : "", goal: 2000, goalTxt: "target: under 2 s", fmt: msTxt, f: "ms", low: true }) +
        metric(days, "score", { name: "PageSpeed (mobile)", val: c.ps && c.ps.score != null ? c.ps.score : "-", sub: "latest test", max: 100, goal: 90, goalTxt: "target: 90 or more", fmt: (x) => String(Math.round(x)), f: "n" }) +
        metric(days, "kb", { name: "Page size", val: kb ? kbTxt(Math.round(kb)) : "-", sub: gz ? kbTxt(gz) + " sent (compressed)" : "HTML only", fmt: (x) => kbTxt(Math.round(x)), f: "kb", low: true }) +
        metric(days, "dom", { name: "DOM elements", val: dom ? dom.toLocaleString() : "-", sub: "on the page", cls: dom > 1500 ? "warn" : "", goal: 1500, goalTxt: "target: under 1,500", fmt: nf, f: "n", low: true }) +
      "</div></div>" +
      '</div><div class="sd-cols"><div class="sd-todo" data-sec="To do"><div class="sd-todo-h"><b>What to do next</b>' + (items.some((t) => t[2]) ? '<button type="button" class="lnk sd-addall" title="One ClickUp task with every site fix below: the New task box opens filled in - pick who does it under Assignees and press Save &amp; apply to ClickUp">👤 One task for all</button>' : "") + "</div>" +
        items.map((t, i) => '<div class="sd-item l' + t[0] + '"><span>' + lv[t[0]] + "</span><p>" + esc(t[1]) + "</p>" + (t[2] ? '<button type="button" class="lnk sd-add" data-i="' + i + '" title="Make a ClickUp task for this fix: the New task box opens filled in - pick who does it under Assignees and press Save &amp; apply to ClickUp">👤 Make a task</button>' : "") + "</div>").join("") + "</div>" +
      '<div class="sd-facts"><b>Setup</b>' +
        "<div><span>WordPress</span>" + esc((c.wz && c.wz.text) || "-") + "</div>" +
        "<div><span>PHP</span>" + esc((c.rec && c.pz && c.pz.text) || "not read yet") + "</div>" +
        "<div><span>Hosting</span>" + esc(c.hzName || "unknown") + "</div>" +
        "<div><span>Tags</span>" + esc(tagTxt) + "</div>" +
        (tg && tg.gtm.length ? "<div><span>GTM</span>" + esc(tg.gtm.join(", ")) + "</div>" : "") +
        "<div><span>Last check</span>" + (st.lastCheck ? esc(new Date(st.lastCheck).toLocaleString()) : "never") + "</div>" +
      "</div></div>" +
      '<div class="sd-gd sd-schema" data-schema data-sec="Schema"><div class="sd-perf-h"><span>SCHEMA SOURCES</span><small>where each page\'s schema is printed from · shared with the team</small><span class="sd-sp"></span>' +
        '<button type="button" class="sd-gdref sd-schema-paste" title="Paste a table: page, where its schema comes from, an optional note">📋 Paste / edit</button> <button type="button" class="sd-gdref sd-schema-imp" title=".csv, .tsv, .md, .txt or .json">📂 Import file</button>' +
        '<input type="file" class="sd-schema-file" accept=".csv,.tsv,.md,.txt,.json,text/plain,text/csv,application/json" hidden /></div>' +
        '<div class="sd-schema-ed" hidden><textarea rows="7" spellcheck="false" placeholder="Homepage\tTheme file inc/home-schema.php\nDrain cleaning\tWPCode snippet 10396\nFAQ\tElementor accordion widget on the page"></textarea>' +
        '<div class="sd-schema-prev hint"></div><div><button type="button" class="sd-gdref sd-schema-save">Save</button> <button type="button" class="lnk sd-schema-cancel">Cancel</button></div></div>' +
        '<div class="sd-schema-body"><div class="hint">Loading…</div></div></div>' +
      "</div></div></div></div>"; // aside, layout, body, panel
    document.body.appendChild(box);
    if (keepScroll) box.querySelector(".sd-panel").scrollTop = keepScroll;
    teamLinksInto(box.querySelector(".sd-teamlinks"), c).catch(() => {});
    const msgEl = box.querySelector(".sd-msg"), say = (t) => { msgEl.textContent = t; setTimeout(() => { if (msgEl.textContent === t) msgEl.textContent = ""; }, 4000); };
    box.addEventListener("mousedown", (e) => { if (e.target === box) close(); });
    box.querySelector(".sd-x").onclick = close;
    box.querySelector(".sd-backbtn").onclick = close;
    { const sch = box.querySelector("[data-schema]"), mainCol = box.querySelector(".sd-main"); if (sch && mainCol) mainCol.appendChild(sch); } // the wide schema table belongs in the main column
    wireBig(box.querySelector(".sd-health"));
    navInto(box, c);
    const chk = box.querySelector(".sd-check");
    chk.title = "Checks if the site is up, and looks in Slack for newer KPI targets, SEO wins and Strategy";
    paintTop(); chk.onclick = () => checkAll(c);
    const exBtn = box.querySelector(".sd-export");
    if (exBtn) exBtn.onclick = () => { if (window.PcmReportExport) window.PcmReportExport.menu(exBtn, c); else say("The report builder didn't load - reload the extension."); };
    const shareBtn = box.querySelector(".sd-share");
    shareBtn.onclick = () => shareMenu(shareBtn, c, days, say);
    box.querySelectorAll(".sd-add[data-i]").forEach((b) => { b.onclick = () => addTask(c, items[Number(b.dataset.i)], days, say); });
    const all = box.querySelector(".sd-addall");
    if (all) all.onclick = () => {
      const real = items.filter((t) => t[2]);
      addTask(c, [Math.min(...real.map((t) => t[0])), real.map((t) => "- [" + lv[t[0]] + "] " + t[1]).join("\n"), "Site fixes (" + real.length + ")"], days, say);
    };
    { const wAll = box.querySelector(".sd-wins-allc"), wCopy = box.querySelector(".sd-wins-copy"), wRef = box.querySelector(".sd-winsref");
      loadWins(box, c, false, false);
      if (wAll) wAll.onchange = () => loadWins(box, c, false, wAll.checked);
      if (wRef) wRef.onclick = () => loadWins(box, c, true, wAll && wAll.checked);
      if (wCopy) wCopy.onclick = async () => { try { await navigator.clipboard.writeText(winsCopyText(siteName(c), clientWins(c._wins, c._wins.today))); say("Wins copied - paste them into the report."); } catch (e) { say("Couldn't copy."); } };
    }
    loadSchema(box, c, false); wireSchema(box, c, say);
    loadGd(box, c, false); { const gr = box.querySelector(".sd-gdref"); if (gr) gr.onclick = () => loadGd(box, c, true); }
    const tb = box.querySelector(".sd-tunebtn"), tbox = box.querySelector(".sd-tune");
    if (tb && tbox) {
      tb.onclick = () => { tbox.hidden = !tbox.hidden; tb.classList.toggle("on", !tbox.hidden); if (!tbox.hidden) { tune(tbox, c.ps); tbox.scrollIntoView({ block: "nearest", behavior: "smooth" }); } };
      if (tuneWas) { tbox.dataset.dev = tuneWas; tbox.hidden = false; tb.classList.add("on"); tune(tbox, c.ps); }
    }
    const rs = box.querySelector(".sd-runsel");
    if (rs) rs.onchange = async () => {
      const g2 = (await chrome.storage.local.get("psiCfg")).psiCfg || {}, siteCfg = { ...(g2.site || {}) };
      if (rs.value) siteCfg[c.site.url] = { runs: Number(rs.value) }; else delete siteCfg[c.site.url];
      await chrome.storage.local.set({ psiCfg: { ...g2, site: siteCfg } });
      say("Saved - used from this site's next test (or Test now).");
    };
    const psiBtn = box.querySelector(".sd-psi");
    if (psiBtn) psiBtn.onclick = async () => {
      open({ ...c, _testing: true }, box.querySelector(".sd-panel").scrollTop);
      const r = await chrome.runtime.sendMessage({ type: "PSI_TEST_NOW", url: c.site.url }).catch(() => null);
      if (!cur || cur.site.url !== c.site.url) return;
      open({ ...c, _testing: false, ps: (r && r.psi) || c.ps }, box && box.querySelector(".sd-panel").scrollTop);
      const msgEl = box && box.querySelector(".sd-msg");
      // No answer at all (the background restarted mid-test, or an old copy): say so instead of nothing.
      if (msgEl && (!r || !r.ok)) msgEl.textContent = (r && r.error) || "No answer from the extension - reload it (chrome://extensions › ↻) and try Test now again.";
    };
  }
  window.PcmSiteDetail = { fitMenu, parseSchemaSrc, parseSchemaWide, schemaSrcLinks, clientWins, winPeriods, winsCopyText, reportHtml, bigChart, open, close, series, trend, todo, verdict, ring, perfCard, report, taskFor, lhScore };
})();
