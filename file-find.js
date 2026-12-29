// Finds a piece of text in a shown file, scrolls to it and lights it up: What's Next › Left in files › View in the file.
// Used by viewer.js (files without scripts) and report-frame.js (a report with its own tabs and buttons).
(function (g) {
  "use strict";
  // Letters and digits only: a file breaks its lines, bolds a word or writes "&amp;" where the item doesn't.
  const flat = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  // All the text of the nodes as one flat string, with where each letter came from.
  function index(nodes) {
    let s = ""; const at = [];
    for (const n of nodes) { const t = n.data; for (let i = 0; i < t.length; i++) { const c = flat(t[i]); if (c) { s += c; for (let j = 0; j < c.length; j++) at.push([n, i]); } } }
    return { s, at };
  }
  // find: { texts: [best first], parent } -> { from, to, part } in the flat string. The heading it sits under is looked for
  // first, so words the file also uses elsewhere aren't taken; skip(position) = inside a table of contents.
  function locate(s, find, skip) {
    const first = (k, from) => { for (let i = s.indexOf(k, from); i >= 0; i = s.indexOf(k, i + 1)) if (!skip(i)) return i; return -1; };
    const p = flat(find.parent), top = p.length >= 5 ? first(p, 0) : -1;
    for (const t of find.texts || []) {
      const k = flat(String(t || "").replace(/…$/, "")).slice(0, 200); if (k.length < 5) continue;
      let i = top >= 0 ? first(k, top) : -1; if (i < 0) i = first(k, 0);
      if (i >= 0) return { from: i, to: i + k.length - 1, part: true };
    }
    return top >= 0 ? { from: top, to: top + p.length - 1, part: false } : null;
  }
  // Opens what hides it: a folded part, or a tab of the report (its own button, else shown by force).
  function reveal(el) {
    const d = el.ownerDocument, w = d.defaultView;
    for (let n = el; n && n !== d.body; n = n.parentElement) {
      if (n.tagName === "DETAILS") n.open = true;
      if (w.getComputedStyle(n).display !== "none") continue;
      const id = n.id && w.CSS.escape(n.id), b = id && d.querySelector('[aria-controls="' + id + '"], [data-tab="' + id + '"], [data-target="#' + id + '"], a[href="#' + id + '"]');
      if (b) b.click();
      if (w.getComputedStyle(n).display === "none") { n.hidden = false; n.style.setProperty("display", "block", "important"); }
    }
  }
  // -> "part" (the text itself), "section" (only the heading it belongs to) or "" (not in this file)
  function light(d, find) {
    if (!d || !d.body) return "";
    const w = d.defaultView, walk = d.createTreeWalker(d.body, 4), nodes = [];
    while (walk.nextNode()) if (!walk.currentNode.parentElement.closest("script, style, noscript, template")) nodes.push(walk.currentNode);
    const x = index(nodes), hit = locate(x.s, find, (i) => !!x.at[i][0].parentElement.closest('nav, a[href^="#"]')); if (!hit) return "";
    const [a, ai] = x.at[hit.from], [b, bi] = x.at[hit.to], r = d.createRange(); r.setStart(a, ai); r.setEnd(b, bi + 1);
    const el = a.parentElement, box = el.closest("li, tr, p, h1, h2, h3, h4, h5, h6, td, pre") || el;
    reveal(el);
    const st = d.createElement("style"); st.textContent = "::highlight(pcm-find){background:#fde047;color:#111}"; d.head.appendChild(st);
    if (w.Highlight && w.CSS && w.CSS.highlights) w.CSS.highlights.set("pcm-find", new w.Highlight(r)); else box.style.background = "#fef3c7";
    box.style.outline = "2px solid #f59e0b"; box.style.outlineOffset = "4px";
    // to the words, not the middle of a long paragraph
    const y = r.getBoundingClientRect(); box.scrollIntoView({ block: "center", inline: "nearest" });
    if (y.height) { const z = r.getBoundingClientRect(); w.scrollBy(0, z.top - w.innerHeight / 3); }
    return hit.part ? "part" : "section";
  }
  const api = { flat, index, locate, light };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  g.PcmFileFind = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
