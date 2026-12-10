// Tasks › Client menu › "Your client filters": All, one per team (its clients from Insights › Teams),
// and the user's own saved sets of ticked clients. Saved sets are kept in storage cuClientPresets
// { list: [{ id, name, clients }], on: id } (synced with the other settings through Drive). When the
// ticks are changed after picking a saved set, "Update <name>" saves the new ticks into it.
// Used by popup.js and options.js: paint(group, { clients, mine, apply }) after the client list is drawn.
(function () {
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const key = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  const same = (a, b) => { a = a || []; b = b || []; if (a.length !== b.length) return false; const s = new Set(a); return b.every((x) => s.has(x)); };
  // A team's project name and a client (ClickUp list) name: teams.js's rule when it's loaded, else one inside the other.
  const match = (p, n) => {
    const C = globalThis.PcmTeamsCalc;
    if (C && C.nameMatch) return C.nameMatch(p, n);
    const a = key(p), b = key(n).replace(/seo$/, "");
    return a.length >= 3 && b.length >= 3 && (b.includes(a) || a.includes(b));
  };
  let store = null, teams = [], loading = null, adding = false;
  function load() {
    if (!loading) loading = chrome.storage.local.get(["cuClientPresets", "teamsShared", "pcmTeams"]).then((g) => {
      const p = g.cuClientPresets || {};
      store = { list: Array.isArray(p.list) ? p.list.filter((x) => x && x.id && Array.isArray(x.clients)) : [], on: String(p.on || "") };
      const h = g.teamsShared && g.teamsShared.teams;
      teams = ((h && h.length ? h : (g.pcmTeams && g.pcmTeams.teams)) || []).filter((t) => t && t.name && (t.projects || []).length);
    }).catch(() => { store = { list: [], on: "" }; });
    return loading;
  }
  try { chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && (ch.cuClientPresets || ch.teamsShared || ch.pcmTeams)) loading = null; }); } catch (e) {}
  const save = () => chrome.storage.local.set({ cuClientPresets: { list: store.list, on: store.on } }).catch(() => {});

  async function paint(group, ctx) {
    if (!group) return;
    await load();
    const cur = Array.isArray(ctx.clients) ? ctx.clients : [], mine = ctx.mine || [];
    let box = group.querySelector(".ccf-box");
    if (!box) {
      const h = group.querySelector(".cu-filter-h");
      if (h) h.textContent = "Your client filters";
      box = document.createElement("div"); box.className = "ccf-box";
      const h2 = document.createElement("div"); h2.className = "cu-filter-h ccf-h2"; h2.textContent = "Clients";
      if (h) h.after(box, h2); else group.prepend(box, h2);
      box.addEventListener("click", (e) => e.stopPropagation());
    }
    // Team filters: the team's clients among yours.
    const teamSets = teams.map((t) => ({ id: "team:" + (t.id || t.name), name: t.name, team: true, color: t.color || "", clients: mine.filter((c) => (t.projects || []).some((p) => match(p, c))) })).filter((t) => t.clients.length);
    const sets = teamSets.concat(store.list);
    const onSet = sets.find((x) => x.id === store.on);
    const edited = !!onSet && !onSet.team && cur.length > 0 && !same(onSet.clients, cur);
    const pill = (x) => {
      const on = cur.length ? same(x.clients, cur) : false;
      return '<span class="ccf-p' + (on ? " on" : "") + (x.team ? " team" : "") + (x.id === store.on && edited ? " edited" : "") + '">' +
        '<button type="button" data-ccf-use="' + esc(x.id) + '" title="' + esc(x.name + ": " + x.clients.join(", ")) + '">' + (x.team ? '<i style="background:' + esc(x.color || "var(--accent)") + '"></i>' : "") + esc(x.name) + " <small>" + x.clients.length + "</small></button>" +
        (x.team ? "" : '<button type="button" class="ccf-x" data-ccf-del="' + esc(x.id) + '" title="Delete this saved filter (your clients stay)">✕</button>') + "</span>";
    };
    box.innerHTML = '<div class="ccf-pills"><span class="ccf-p' + (cur.length ? "" : " on") + '"><button type="button" data-ccf-use="" title="Every client - new ones show too">All</button></span>' + sets.map(pill).join("") + "</div>" +
      '<div class="ccf-acts">' +
      (edited ? '<button type="button" class="ccf-a" data-ccf-upd="1" title="Save the ticks below into ' + esc(onSet.name) + '">↻ Update “' + esc(onSet.name) + "”</button>" : "") +
      (adding ? '<input type="text" class="ccf-in" maxlength="40" placeholder="Name, e.g. My SEO clients" aria-label="Filter name" /><button type="button" class="ccf-a" data-ccf-ok="1">Save</button><button type="button" class="ccf-a" data-ccf-no="1">Cancel</button>'
        : cur.length ? '<button type="button" class="ccf-a" data-ccf-add="1" title="Keep the clients ticked below as a filter you can pick again">+ Save these ticks as a filter</button>' : '<span class="ccf-hint">Tick some clients below, then save them as a filter.</span>') +
      "</div>";
    const rerun = () => paint(group, ctx);
    box.querySelectorAll("[data-ccf-use]").forEach((b) => { b.onclick = () => {
      const x = sets.find((s) => s.id === b.dataset.ccfUse);
      store.on = x ? x.id : ""; save();
      ctx.apply(x ? x.clients.slice() : []);
    }; });
    box.querySelectorAll("[data-ccf-del]").forEach((b) => { b.onclick = () => { store.list = store.list.filter((x) => x.id !== b.dataset.ccfDel); if (store.on === b.dataset.ccfDel) store.on = ""; save(); rerun(); }; });
    const upd = box.querySelector("[data-ccf-upd]");
    if (upd) upd.onclick = () => { const x = store.list.find((s) => s.id === store.on); if (x) { x.clients = cur.slice(); save(); } rerun(); };
    const add = box.querySelector("[data-ccf-add]");
    if (add) add.onclick = () => { adding = true; rerun().then(() => { const i = box.querySelector(".ccf-in"); if (i) i.focus(); }); };
    const inp = box.querySelector(".ccf-in");
    const ok = () => {
      const name = String((inp && inp.value) || "").trim();
      if (!name) { if (inp) inp.focus(); return; }
      const old = store.list.find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (old) old.clients = cur.slice(); else store.list.push({ id: "f" + Date.now().toString(36), name, clients: cur.slice() });
      store.on = (old || store.list[store.list.length - 1]).id; adding = false; save(); rerun();
    };
    if (inp) inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); ok(); } if (e.key === "Escape") { e.stopPropagation(); adding = false; rerun(); } });
    const okB = box.querySelector("[data-ccf-ok]"); if (okB) okB.onclick = ok;
    const no = box.querySelector("[data-ccf-no]"); if (no) no.onclick = () => { adding = false; rerun(); };
  }
  globalThis.PcmClientFilters = { paint, same };
})();
