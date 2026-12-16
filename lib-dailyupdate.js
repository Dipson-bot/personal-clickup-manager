// The Daily Tasks Update text - one builder for the wrap-up page and for the
// scheduled send to Slack (background), so what's sent is what the page shows.
// Every task closed today (any project, subtasks too), grouped by project, each
// with the links from its File: field only as Click Here 1, Click Here 2 ... in
// Slack's <url|label> form (Pre File and other description links are left out). Loaded as a plain script (wrap-up page) and as a
// side-effect import (background); it only sets globalThis.PcmDailyUpdate.
(function (g) {
  "use strict";
  const EXTRA_RE = /extra\s*\(?\s*s?\s*\)?\s*-?\s*tasks?\b(?!\s+(?:for|of|on|in|to|the|a|an|and|section|page|list|feature|button|field|column|code|events?|setup|script|pixel|tags?)\b)|^\W*(?:(?:daily|weekly|recurring|monthly)\s+)?extras?\s+(?:time\s+)?tracking\b(?!\s+(?:for|of|on|in|to|the|a|an|and|section|page|list|feature|button|field|column|code|events?|setup|script|pixel|tags?)\b)/i;
  const isExtra = (t) => !!t && (t.type === "extra" || EXTRA_RE.test(t.name || ""));
  // "🔥 Acme Plumbing SEO" -> "Acme Plumbing", "NORTH STAR ROOFING SEO" -> "North Star Roofing".
  function projectName(client) {
    let n = String(client || "").replace(/^[^\p{L}\p{N}]+/u, "").replace(/\s+seo\s*$/i, "").trim();
    if (n && n === n.toUpperCase() && /[A-Z]{2}/.test(n)) n = n.toLowerCase().replace(/\b\p{L}/gu, (c) => c.toUpperCase());
    return n || "Other";
  }
  const byName = (a, b) => String(a.name || "").localeCompare(String(b.name || ""), undefined, { numeric: true, sensitivity: "base" });
  function linkPart(links) {
    const l = Array.isArray(links) ? links : [];
    if (!l.length) return "";
    return " : " + (l.length === 1 ? "<" + l[0] + "|Click Here>" : l.map((u, i) => "<" + u + "|Click Here " + (i + 1) + ">").join("  "));
  }
  // rows: the tasks closed today (null = still loading). opts: { error, now, inProgress (tasks left in progress) }.
  function build(rows, opts) {
    opts = opts || {};
    const when = new Date(opts.now || Date.now());
    const L = ["Daily Tasks Update", "Date: " + when.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }), ""];
    if (rows === null || rows === undefined) { L.push("Loading the tasks you completed today…"); return L.join("\n"); }
    const list = rows.filter((t) => !isExtra(t));
    const doneIds = new Set(list.map((t) => String(t.id)));
    const prog = (Array.isArray(opts.inProgress) ? opts.inProgress : []).filter((t) => t && !isExtra(t) && !doneIds.has(String(t.id)));
    if (!list.length && !prog.length) {
      L.push(opts.error ? "Couldn't load today's completed tasks: " + opts.error : "No tasks completed today yet.");
      return L.join("\n");
    }
    const groups = new Map();
    const put = (t, k) => { const p = projectName(t.client); if (!groups.has(p)) groups.set(p, { done: [], prog: [] }); groups.get(p)[k].push(t); };
    for (const t of list) put(t, "done");
    for (const t of prog) put(t, "prog");
    const size = (g) => g.done.length + g.prog.length;
    const order = [...groups.entries()].sort((a, b) => b[1].done.length - a[1].done.length || size(b[1]) - size(a[1]) || a[0].localeCompare(b[0]));
    order.forEach(([p, g], i) => {
      if (i) L.push("");
      L.push("Project Name: " + p);
      if (g.done.length) { L.push("  Complete (" + g.done.length + ")"); for (const t of g.done.slice().sort(byName)) L.push("    · " + t.name + linkPart(t.fileLinks)); }
      // left in progress: carried on tomorrow
      if (g.prog.length) { L.push("  In Progress (" + g.prog.length + ")"); for (const t of g.prog.slice().sort(byName)) L.push("    · " + t.name + linkPart(t.fileLinks)); }
    });
    return L.join("\n");
  }
  // For Slack's API: <url|label> links stay links, a plain address becomes <url>, any other & < > is
  // escaped (Slack's rule), and the leading spaces stay (non-breaking) so the
  // indents look the same as a pasted message.
  const LINK_RE = /<(https?:\/\/[^|>\s]+)\|([^>]+)>|(https?:\/\/[^\s"“”<>,]+)/g;
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  function forSlack(text) {
    return String(text || "").split("\n").map((line) => {
      let out = "", last = 0;
      for (const m of line.matchAll(LINK_RE)) {
        out += esc(line.slice(last, m.index)) + (m[3] ? "<" + m[3] + ">" : "<" + m[1] + "|" + esc(m[2]).replace(/\|/g, "¦") + ">");
        last = m.index + m[0].length;
      }
      out += esc(line.slice(last));
      return out.replace(/^ +/, (sp) => " ".repeat(sp.length));
    }).join("\n");
  }
  g.PcmDailyUpdate = { build, forSlack, isExtra, projectName };
})(globalThis);
