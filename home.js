// The optional home page (home.html): the date, a search box and the cards of home-cards.js.
// Someone who wants it sets its address as their Home button or startup page (General › App › Home page).
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  window.applyTheme = (t) => { document.documentElement.dataset.theme = t === "dark" ? "dark" : "light"; };
  chrome.storage.local.get("theme").then((g) => window.applyTheme(g.theme)).catch(() => {});
  let busy = false;
  async function head() {
    $("homeDate").textContent = new Date().toLocaleDateString([], { weekday: "long", day: "numeric", month: "long" });
    const { clickupState: st } = await chrome.storage.local.get("clickupState").catch(() => ({}));
    if (!busy) $("homeAt").textContent = st && st.at ? "Updated " + new Date(st.at).toLocaleString([], new Date(st.at).toDateString() === new Date().toDateString() ? { hour: "numeric", minute: "2-digit" } : { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
    return st;
  }
  async function refresh() {
    if (busy) return;
    busy = true; $("homeRefresh").disabled = true; $("homeAt").textContent = "Refreshing…";
    const r = await window.PcmHome.refresh().catch(() => null);
    busy = false; $("homeRefresh").disabled = false; await head();
    if (!r || r.ok === false) $("homeAt").textContent = (r && r.reason === "not-configured") ? "ClickUp isn't connected yet" : "Couldn't refresh just now. " + $("homeAt").textContent;
  }
  // An address opens; anything else is searched on Google.
  $("homeFind").onsubmit = (e) => {
    e.preventDefault();
    const q = $("homeQ").value.trim(); if (!q) return;
    const site = /^https?:\/\/\S+$/i.test(q) ? q : /^(localhost(:\d+)?|[\w-]+(\.[\w-]+)*\.[a-z]{2,})(:\d+)?([/?#]\S*)?$/i.test(q) ? (/^localhost/i.test(q) ? "http://" : "https://") + q : "";
    location.href = site || "https://www.google.com/search?q=" + encodeURIComponent(q);
  };
  $("homeSearch").onclick = () => window.PcmSearch && window.PcmSearch.open();
  $("homeRefresh").onclick = refresh;
  window.PcmHome.mount($("homeCards")).then((h) => { $("homeEdit").onclick = () => { const on = $("homeEdit").getAttribute("aria-pressed") !== "true"; $("homeEdit").setAttribute("aria-pressed", String(on)); $("homeEdit").textContent = on ? "Done" : "Customise"; h.edit(on); }; });
  const look = async () => { const st = await head(); if (!document.hidden && st && Date.now() - (st.at || 0) > 10 * 60000) refresh(); };
  look(); setInterval(() => { if (!document.hidden) head(); }, 60000);
  document.addEventListener("visibilitychange", look);
  chrome.storage.onChanged.addListener((ch, area) => { if (area !== "local") return; if (ch.theme) window.applyTheme(ch.theme.newValue); if (ch.clickupState) head(); });
})();
