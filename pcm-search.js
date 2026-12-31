// Universal search (Ctrl+K / ⌘K, or the search button) for the options page and
// the popup / side panel. Finds:
//  - settings: every card title, label and setting line of the options page,
//    read from the page itself so the list never goes out of date. Picking one
//    opens that section and highlights the setting.
//  - tasks already loaded (today, this/next week, filters): opens them in ClickUp.
//  - a few actions (wrap-up, floating tracker, bulk edit, updates, diagnostics).
(() => {
  "use strict";
  const isOptions = !!document.querySelector('.panel[data-panel="dashboard"]');
  const TAB_NAMES = { dashboard: "Dashboard", insights: "Insights", clickup: "ClickUp setup", builtin: "Built-in tracking", agent: "Agent Router", sites: "Site monitor", files: "Clients", reminders: "Reminders", hub: "Guide & Help › Help & issues", bulk: "General › Bulk edit", guide: "Guide & Help", admin: "Admin", general: "General" };
  const optUrl = (q, tab) => chrome.runtime.getURL("options.html") + (q ? "?find=" + encodeURIComponent(q) : "") + "#" + tab;
  const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const norm = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ").trim();

  // ---------- settings index ----------
  function textOf(el) {
    const c = el.cloneNode(true);
    c.querySelectorAll(".hint, select, option, button, input, textarea, svg").forEach((x) => x.remove());
    return c.textContent.replace(/\s+/g, " ").replace(/[:\-–]\s*$/, "").trim();
  }
  const FINDABLE = "h2, h3, label, .set-line > span.grow, .bar-label > span, summary, .card .cu-subhead, button[id]";
  // A button's own words (textOf leaves buttons inside a label out).
  const nameOf = (el) => textOf(el).replace(/^[^\p{L}\p{N}]+/u, "") || textOf(el);
  function buildSettings(doc, live) {
    const out = [];
    for (const panel of doc.querySelectorAll(".panel[data-panel]")) {
      const tab = panel.dataset.panel;
      if (tab === "dashboard") continue;
      if (live) {
        const nav = document.querySelector('#sideNav [data-tab="' + tab + '"]');
        if (nav && getComputedStyle(nav).display === "none") continue; // Admin / Agent Router hidden for this user
      } else if (tab === "admin") continue;
      const seen = new Set();
      // The section itself ("Agent Router", "Bulk edit") - ranked above its settings.
      out.push({ type: "setting", section: true, text: TAB_NAMES[tab] || tab, tab, where: "Section", el: null });
      for (const el of panel.querySelectorAll(FINDABLE)) {
        const t = el.tagName === "BUTTON" ? nameOf(el) : textOf(el);
        if (!t || t.length < 3 || t.length > 160 || (el.tagName === "BUTTON" && (t.length < 5 || el.hidden)) || seen.has(t.toLowerCase())) continue;
        if (live && notNow(el, panel)) continue;
        seen.add(t.toLowerCase());
        const card = el.closest(".card");
        const cardTitle = card && card.querySelector("h2") ? textOf(card.querySelector("h2")) : "";
        out.push({ type: "setting", text: t, tab, where: TAB_NAMES[tab] + (cardTitle && cardTitle !== t ? " › " + cardTitle : ""), hint: hintOf(el), el: live ? el : null });
      }
    }
    return out;
  }
  // Switched off for now (Connect first, a preview that isn't there): inline display:none. Folded and tabbed parts use hidden / classes and are opened.
  function notNow(el, panel) { for (let p = el; p && p !== panel; p = p.parentElement) if (p.style.display === "none" || (p.hidden && !p.dataset.set && !p.dataset.clsubOf && !/Menu$/.test(p.id))) return true; return false; }
  // The explanation that belongs to a setting: people search for what it does, not only its name.
  function hintOf(el) {
    const own = [...el.querySelectorAll(".hint")], line = el.closest(".set-line, .checkbox"), next = el.nextElementSibling;
    if (!own.length && line) own.push(...line.querySelectorAll(".hint"));
    if (!own.length && next && next.matches(".hint")) own.push(next);
    return own.map((x) => x.textContent).join(" ").replace(/\s+/g, " ").trim().slice(0, 400);
  }
  // Every page and sub-page by its name; one you can't see (Admin, Agent Router...) isn't offered.
  const pagesNow = () => {
    const l = [["dashboard", "Dashboard", "home today tasks"], ["whatsnext", "What's Next", "whats next sheet"], ["builtin", "Built-in tracking", "offline time"], ["slack", "Slack", "messages channels"], ["files/files", "Clients", "files notes folders"], ["files/reports", "Clients › Reports", "monthly reports report links"], ["reminders", "Reminders", "calendar meetings"],
      ["insights/health", "Insights", "overdue health problems"], ["insights/plan", "Insights › Plan", "plan my week workload"], ["insights/performance", "Insights › Performance", "rating my numbers"], ["insights/descriptions", "Insights › Description check", "missing descriptions"], ["teams", "Teams", "team progress people late overdue"], ["sites", "Site monitor", "sites websites uptime down speed"],
      ["clickup", "ClickUp setup", "api token connect account log out logout"], ["general", "General", "settings options preferences"], ["bulk", "Bulk edit", "many tasks"], ["guide", "Guide & Help", "videos learn start"], ["hub", "Help & issues", "support bug"], ["admin", "Admin", ""], ["agent", "Agent Router", ""]];
    // the tabs inside General, ClickUp setup and Admin ("Admin › Users")
    if (isOptions) document.querySelectorAll("[data-setgo]").forEach((b) => { const [tab, set] = b.dataset.setgo.split(":"); l.push([tab, (TAB_NAMES[tab] || tab) + " › " + b.textContent.trim(), "", set]); });
    const off = (tab) => { const b = isOptions && document.querySelector('#sideNav [data-tab="' + tab.split("/")[0] + '"]'); return b && b.style.display !== undefined && !b.hidden && getComputedStyle(b).display === "none"; };
    return l.filter(([tab]) => (isOptions ? !off(tab) : !/^(admin|agent)$/.test(tab))).map(([tab, text, keys, set]) => ({ type: "setting", page: true, tab, text, keys, set, where: "Page" }));
  };
  let PAGES = pagesNow();
  let settingsIdx = null;
  async function settings() {
    if (settingsIdx) return settingsIdx;
    if (isOptions) settingsIdx = buildSettings(document, true);
    else {
      try {
        const html = await (await fetch(chrome.runtime.getURL("options.html"))).text();
        settingsIdx = buildSettings(new DOMParser().parseFromString(html, "text/html"), false);
      } catch (e) { settingsIdx = []; }
    }
    return settingsIdx;
  }

  // ---------- tasks index (what's already on this computer; no ClickUp request) ----------
  // Every task of yours, whatever its status or dates: the dashboard's lists, the
  // open tasks Insights keeps, and the ClickUp task index (IndexedDB
  // "pcm-taskindex", built once by Explore › Find or from here) - your own
  // assigned tasks from it, open or closed, dated or not, any list or department.
  let ixMemo = null; // { key, rows }
  function readTaskIndex(meta) {
    const key = meta ? [meta.count, meta.lastSync, meta.read].join("|") : "";
    if (ixMemo && ixMemo.key === key && key) return Promise.resolve(ixMemo.rows);
    return new Promise((resolve) => {
      let r;
      try { r = indexedDB.open("pcm-taskindex", 1); } catch (e) { resolve([]); return; }
      r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains("tasks")) r.result.createObjectStore("tasks", { keyPath: "id" }); };
      r.onerror = () => resolve([]);
      r.onsuccess = () => {
        try {
          const q = r.result.transaction("tasks").objectStore("tasks").getAll();
          q.onsuccess = () => { ixMemo = { key, rows: q.result || [] }; resolve(ixMemo.rows); };
          q.onerror = () => resolve([]);
        } catch (e) { resolve([]); }
      };
    });
  }
  let ixMeta = null; // cuTaskIndex: { state, count, read, me, ... }
  async function taskIdx() {
    let g = {};
    try { g = await chrome.storage.local.get(["clickupState", "insOpenCache", "cuTaskIndex"]); } catch (e) {}
    const st = g.clickupState || null;
    ixMeta = g.cuTaskIndex || null;
    const out = [];
    const seen = new Set();
    const add = (arr, mine) => {
      for (const t of Array.isArray(arr) ? arr : []) {
        if (!t || !t.id || seen.has(String(t.id))) continue;
        if (mine && !mine(t)) continue;
        seen.add(String(t.id));
        out.push({ type: "task", id: String(t.id), text: t.name || "(task)", client: t.client || "", due: t.dueDateMs || null, status: t.status || "", done: !!t.done,
          url: t.url || "https://app.clickup.com/t/" + encodeURIComponent(t.id) });
      }
    };
    if (st) for (const b of [st, st.todayFilter, st.thisWeek, st.nextWeek]) if (b) { add(b.tasks); add(b.deadlineTasks); add(b.trackedTasks); }
    add(g.insOpenCache && g.insOpenCache.tasks);
    if (ixMeta && (ixMeta.state === "ready" || ixMeta.read > 0)) {
      const me = String(ixMeta.me || "");
      const rows = await readTaskIndex(ixMeta);
      // Yours: assigned to you. (The index holds every task you can see, anyone's.)
      add(rows, me ? (t) => Array.isArray(t.assignees) && t.assignees.some((a) => String(a && a.id) === me) : null);
    }
    return out;
  }
  // The index, kept fresh while searching (one "changed since" request at most
  // every 5 minutes - the background decides), or built on request.
  let ixAsked = 0;
  function freshenIndex(build) {
    if (!build && !(ixMeta && ixMeta.state === "ready")) return;
    if (!build && Date.now() - ixAsked < 5 * 60000) return;
    ixAsked = Date.now();
    try { chrome.runtime.sendMessage({ type: "CLICKUP_TASK_INDEX" }, () => void chrome.runtime.lastError); } catch (e) {}
  }
  try {
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === "local" && ch.cuTaskIndex && back && input && input.value.trim()) { clearTimeout(ixRepaint); ixRepaint = setTimeout(search, 600); }
    });
  } catch (e) {}
  let ixRepaint = 0;
  // Best matches first (rank's order); among the top ones, open tasks before done
  // ones, so last month's finished copy doesn't hide the one you're on.
  function taskHits(list) {
    return list.slice(0, 10).map((x, i) => ({ x, i })).sort((a, b) => (a.x.done ? 1 : 0) - (b.x.done ? 1 : 0) || a.i - b.i).map((r) => r.x);
  }

  // ---------- actions ----------
  const ACTIONS = [
    { text: "Open the end-of-day wrap-up", keys: "wrap up standup tomorrow move", run: () => chrome.tabs.create({ url: chrome.runtime.getURL("wrapup.html") }) },
    { text: "Float the tracker over all apps", keys: "floating tracker picture pip", run: () => chrome.runtime.sendMessage({ type: "FLOAT_TRACKER_OPEN" }, () => void chrome.runtime.lastError) },
    { text: "Bulk edit tasks (due dates, status, priority, estimate)", keys: "bulk edit change due dates many tasks", run: () => go("bulk") },
    { text: "Check for updates", keys: "update version install", run: () => chrome.tabs.create({ url: chrome.runtime.getURL("update.html") }) },
    { text: "Copy diagnostics for support", keys: "help diagnostics bug problem support", run: () => go("general", "helpCard") },
    { text: "Change keyboard shortcuts", keys: "shortcut keys hotkey", run: () => go("general", "shortcutsCard") },
  ].map((a) => ({ ...a, type: "action" }));

  // ---------- "How to" answers ----------
  // Plain questions ("I want to change the due dates of many tasks, where?") are
  // matched to these by meaning-ish word matching (below), no AI needed. The
  // optional "Ask AI" only ever PICKS one of these, so it can't invent features.
  // here: true = it's on the popup too (the popup just closes the search).
  const GUIDES = [
    { id: "loadtasks", title: "Why Bulk edit or Explore tasks shows nothing until I press a button", tab: "bulk", card: "Bulk edit tasks",
      keys: "bulk edit explore tasks empty nothing loads load tasks show tasks button filters api limit requests",
      a: "To save ClickUp's request allowance (shared by the whole office), Bulk edit and the Dashboard's Explore tasks read nothing until you ask. Choose the range, people, client and the rest, then press Load tasks (in Bulk edit and in Explore). Changing a filter waits for the button again; pressing it twice with the same choices reads the tasks again." },
    { id: "bulk", title: "Change due dates (or status, priority, estimate) of many tasks at once", tab: "bulk", card: "Bulk edit tasks",
      keys: "multiple several all today tasks reschedule postpone move deadline status priority estimate missing dates batch tag tagged label comment note reason why teammate someone else's others assignee owner admin workspace search find people person name",
      a: "Open General › Bulk edit (the tab at the top of General), pick the tasks (search, or tick them), choose what to change - due date, status, priority or estimate - and apply it to all of them in one go. It can also fill in missing dates. The filters are off until you use them: \"Filter missing\" is unticked to start with, so a range lists every task in it, and you only narrow it to the tasks with no due date, no start date or no estimate when you tick it and say which. Pick \"By tag\" to load every open task carrying a tag, chosen from a list of all the tags in your ClickUp workspace (so the spelling always matches), tick only the ones you want, and give a reason (e.g. \"the client asked to push it a week\"): the same comment is then added to every task you change, and \"Select none\" clears the ticks. \"Whose tasks\" switches the whole card to a colleague: type part of a name (or an email) in the search box, click the person, and every range and the tag filter then list only their tasks, the confirmation says whose they are, and the comment starts with who made the change. It appears for workspace Owners and Admins (a plain member sees a note instead); if your own role is member-level, save a workspace Owner or Admin token in ClickUp setup to unlock it. If a colleague is not in the list at all, keep typing their name - the extension asks ClickUp who that is and offers them if any of their tasks name them; anyone they add stays in the list, so you can keep searching for other people afterwards. While it is asking, the box says \"Asking ClickUp for ...\" rather than claiming nobody matches, and a name that matches nobody still shows you the people who are there. The list is never emptied by a search or by a re-read: if ClickUp is slow, refuses the request or is still building the list, the names you already had are kept and a note beside the search box says so. The ↻ next to the search box re-reads the whole member list." },
    { id: "clientfiles", title: "Keep files and attachments organised by client", tab: "files", card: "Clients - files & notes",
      keys: "organize sort folder documents audit pdf screenshot upload store client name list drive copy preview thumbnail image picture view enlarge",
      a: "Open Clients: every client (its ClickUp List name) has its own card. Add files there (audits, PDFs, screenshots). Pictures show a thumbnail you can click to see them big over the page (with \"Open in a new tab\", and Esc or a click outside to close); other files keep their icon. Each file has Open and Show in folder (into the client's own folder when the ClickUp Tracker app is running - see Client folders at the top - otherwise a copy in Downloads › Personal ClickUp Manager › Clients › client), and ☁ Copy to Drive puts a client's files in My Drive › Personal ClickUp Manager › Clients." },
    { id: "createdby", title: "See who created (assigned) a task", tab: "dashboard", card: "Tasks",
      keys: "who assigned this task assigned by created by creator manager dev gave me task from arrow initials who column",
      a: "In the Who column, a circle followed by › is the person who created the task, then the people it's on - \"AP › DT\" means Aashraya Pokhrel created it and it's assigned to Dipson Thapa. Point at it for the full names. ClickUp only records who created a task, not who assigned it; usually that's the same person. Tasks you created yourself show just the assignees." },
    { id: "unassign", title: "Remove someone from a task (take a person off it)", tab: "dashboard", card: "Tasks",
      keys: "remove unassign assignee assigned person people teammate take off delete user who cross x avatar initials",
      a: "In a task list, click the coloured initials in the task's WHO column: a small list of everyone on the task opens. Press ✕ next to a person to take them off the task in ClickUp, the same as the ✕ in ClickUp itself. Taking yourself off asks first, because the task then leaves your list. Esc or a click elsewhere closes the list." },
    { id: "addtime", title: "Add time I forgot to track (any task, any past day)", tab: "dashboard", card: "Tasks",
      keys: "add time manually missed forgot track tracking meeting extra past earlier log time entry backfill retroactive afterwards hours minutes timesheet",
      a: "Any task: open its details and press + Add time (also on its Time tab, and in the box that opens when you click the task's tracked time). Type how long you worked in How long, for example 46m or 1h 30m, and press Enter: From and To fill in by themselves, ending now. Change From and To follows; change To and From follows, so the length stays. A time later today works too (it counts as tracked right away). It counts on the day you pick, not on the day you add it: work done on the 5th and added on the 8th is tracked time of the 5th, in ClickUp and in Teams. A meeting or other extra work: + Add missed time under the Extra task's Start tracking button does the same on your Extra task. Tracked too much instead? Press Fix or remove time." },
    { id: "slackchannels", title: "Let the AI briefs use the client's Slack channel (connect Slack)", tab: "slack", card: "Client channels",
      keys: "slack connect channel audit files messages brief copy for ai explain plan with ai missing details match channels clients reconnect signed out storage on demand",
      a: "1) Open Slack in Chrome (app.slack.com) and sign in. 2) Clients \u203A Connect Slack - it uses that sign-in, no password. 3) Match channels to clients: each client gets its Slack channel (the obvious ones are picked for you), then Save matches. After that, Copy for AI, Ask, Explain and Plan with AI also look in the task's client channel: the Slack messages that mention the task (by its code, e.g. SEO-12, or its key words), the files shared with those messages, the files Slack's own search finds for it (by title and text), the files named after it, or the newest audit when the client has none - so a client with no files kept here still gets what its channel has. Screenshots shared about the task are listed with their links. Plan with AI also picks each task's own files (up to 10 per plan). Daily Tracking is never looked up. Nothing is downloaded in the background - only a small list of the channels' files is kept (Refresh list updates it); a file is fetched when a brief needs it and only its text is kept, inside the extension (reused next time, dropped after 30 days unused, 30 MB at most). If Slack signs you out you get a notification - open Slack in Chrome and press Reconnect. If Slack isn't open in Chrome, the card says so with an Open Slack button: sign in there, let it load, then press Connect Slack again. Messages are read straight after connecting, and new ones show within about 30 seconds (Slack settings › how often, in half-minute steps)." },
    { id: "sitefilter", title: "Filter or sort Site monitor (no GTM, no Clarity, slow, page score, DOM size...)", tab: "sites", card: "Current status",
      keys: "filter sort site monitor sites without gtm no gtm multiple gtm two gtm no clarity clarity via gtm wordpress out of date php not patched slow sites page size largest page speed slowest down problem page score pagespeed low score dom size largest dom",
      a: "Site monitor › Current status, above the table: Show (All sites, No GTM, More than one GTM, No GA, No Clarity, Clarity via GTM, WordPress out of date, WordPress version hidden, PHP not patched, Slow over 2s, Down or a problem, Page score under 80, DOM over 1,500 elements, Tags not read yet) and Sort (Name, Slowest first, Largest page first, Lowest page score, Largest DOM; or click a column header to sort by it, again to reverse). It says how many sites match; Show all clears it. Remembered. Clicking a red, amber or yellow count on the summary line above (e.g. GA 3 missing) shows just those sites; click it again for all. Speed = how long the site took to send its page to the check (server response, not a full page-load test); page size = the HTML page itself, not its images or scripts." },
    { id: "sitespeed", title: "See each site's page speed score and DOM size", tab: "sites", card: "Current status",
      keys: "page speed pagespeed insights score lighthouse performance dom size dom elements page size core web vitals slow page mobile score api key pagespeed key not tested team key everyone two keys quota used up",
      a: "Site monitor › Current status › Page column: the DOM size (elements on the page, amber over the 1,500 Google suggests - counted from the page each check reads) and the page size. The Google PageSpeed score (mobile; green 90+, amber 50-89, red under 50) needs a free key, as Google turns keyless tests away: in Google Cloud enable the PageSpeed Insights API, then Credentials › Create API key, and paste it in Site monitor › Tools ⋯ › PageSpeed key - or an admin pastes it once in Admin › Team hub › PageSpeed key for everyone, and every copy without its own key uses it. Several keys can be pasted, separated by commas: when Google says one is used up for the day, the next is used. One site is then tested about every 5 minutes, each once a day. Point at the score for when it was tested. WordPress and PHP share the WP / PHP column." },
    { id: "sitetags", title: "Check if Google Analytics, Clarity and Google Tag Manager are set up on a site", tab: "sites", card: "Current status",
      keys: "clarity microsoft clarity clarity.js gtm google tag manager tag manager tags tracking installed set up heatmap gtm container clarity missing ga ga4 google analytics gtag analytics missing",
      a: "Site monitor › Current status › Tags column: GA ✓ (Google Analytics GA4), GTM ✓ (GTM ×2 in amber when more than one container loads) and Clarity ✓, each red ✗ when missing and yellow ? while its GTM container is still being read; the container IDs are underneath. Click a mark for the details (its ID, and whether it is in the page or set up inside the GTM container). A Wix, Squarespace or Shopify site adds GA from its own settings, out of sight of the check, so it shows GA ? (and GTM ✗): once you know they are set up, tick GA is set up / GTM is set up (outside the page) in that site's ⋯ menu. Read from the page each normal check already loads - no extra requests to the sites; a site's GTM container is read from Google once a day to find GA and Clarity inside it. The summary line above the table counts them; click a count to see those sites." },
    { id: "wpversion", title: "See each site's WordPress version and whether it's up to date", tab: "sites", card: "Current status",
      keys: "wordpress version up to date out of date update core wp version outdated latest wordpress site monitor table menu snooze edit delete monitor",
      a: "Site monitor › Current status is a table: Site, Status, WP / PHP, Page, Tags, Hosting, Last check, with Check and a ⋯ menu (Monitor, 🔑 Read versions from WordPress, Snooze, Edit, Delete) on each row. The WordPress column shows each site's version against the newest release: green ✓ up to date, amber = a small (usually security) update waiting, red = out of date. The version is read from the page each normal check already loads (no extra requests); when a site hides it, 🔑 reads it from WordPress Site Health with a WordPress sign-in in Chrome (Tools ⋯ › Read from WordPress does all your clients' sites). Wix / Shopify sites say not WordPress. The summary line above the table counts them all." },
    { id: "php2shell", title: "Check our sites for the PHP2Shell vulnerability (PHP version)", tab: "sites", card: "Current status",
      keys: "php2shell php vulnerability cve 2026 109618 109619 php version patched unpatched security hack server x-powered-by site health hosting upgrade php copy for the thread",
      a: "Site monitor › Current status: the PHP counts are on the summary line above the table and each site's PHP version is in the WP / PHP column; Copy and Paste from the sheet are in Tools ⋯. It works during its normal checks it notes the PHP version each site's server states (no extra requests). Each site says patched (8.5.12, 8.4.27, 8.3.36, 8.2.35 or newer), NOT patched, at risk (PHP 8.1 or older - only the host's backport covers it), or hidden. Hidden doesn't mean safe: look in WordPress › Tools › Site Health › Info › Server, or the hosting panel. Each site that has no version says why (not signed in to its WordPress, its security turned the read away, no WordPress admin...), and a Wix / Shopify / Squarespace / Webflow site says it has no PHP to patch. Copy copies the sites shown as two columns (site URL, PHP version) for the team sheet. A site's ⋯ › 🔑 Read versions from WordPress reads just that one. Most hosts hide the version, so use Paste from the sheet: put in the team sheet's link once and press Update from the sheet (read with your Google sign-in in Chrome), or copy the site URL and PHP version columns from the sheet (as Site Health shows it, e.g. 8.2.35 (Supports 64bit values)) and press Use these versions - each site is matched by its domain." },
    { id: "history", title: "See what I changed and put it back (History)", tab: "dashboard", card: "Tasks",
      keys: "history button top bar clock icon slack message marked done by mistake reopen completed task by mistake uncomplete history empty blank nothing started stopped completed find task i just created disappeared not showing no dates new task history changes log revert restore previous version old description pre description before earlier what did i change undo older days ago accident mistake saved wrong put back",
      a: "Press 🕘 at the top right of any page (also in the popup) for everything, or 🕘 History in a task's details for that task. Each change you made from the extension is listed with its day and time: descriptions (Pre Description, File and the rest), dates, estimate, status, priority, name, people, tracked time, and your notes, reminders and drafts. Tasks you create are listed too, with Open in ClickUp: use it to find one you saved without dates (pick Tasks you created). So is every start, stop and completion made from the extension (pick Started, stopped, completed); a completion can be put back, which returns the task's old status and due date. Slack messages you mark done are listed too, and Put this back reopens one. It is empty until you do one of these here. Click one to see how it was next to how it is now, with the differing words marked; Show what I changed then shows your edit itself. Put this back restores only that. If it was changed in ClickUp after the preview, nothing is overwritten and it says so. What you replace is kept too, so you can go back again. Kept for 90 days on this computer, from when this version was installed; changes made in ClickUp itself or by others aren't listed." },
    { id: "undo", title: "Undo a change (Ctrl+Z)", tab: "dashboard", card: "Tasks",
      keys: "undo ctrl z ctrl+z revert go back mistake put back changed by accident restore previous undo button",
      a: "Press Ctrl+Z on any page of the extension, or click Undo on the small note that shows after a change. It undoes your last change: a colour, pin, My notes, reminder, client note, paused client, draft task or setting, and in ClickUp a task's description, due date, start date, estimate, status, priority, tracked time or the people on it. Press it again for the one before (the last 20 are kept, also after a reload; older ones are in 🕘 History). Only that change is put back, not what you changed after it. Inside a text box Ctrl+Z undoes your typing as usual. Comments and messages already sent can't be undone." },
    { id: "reportcolor", title: "Colour monthly report tasks automatically", tab: "dashboard", card: "Tasks",
      keys: "monthly report colour color automatic auto report colour purple violet mark report tasks",
      a: "Give one of your colours the name Report (🎨 on any task › New colour’s meaning: Report). From then on every task named Monthly Report, Technical Monthly Report, Monthly Report Creation… gets that colour the first time it shows up. A task that already has a colour keeps it, and if you take the colour off a task it stays off." },
    { id: "sharetasks", title: "Share one task or a group of tasks as a link or a page", tab: "dashboard", card: "Tasks",
      keys: "share one task single task share this task share tasks link send tasks bulk links group of tasks share link copy links send to someone html page download page tab group several tasks selected tasks",
      a: "Press 🔗 Share next to any ⧉ Tab group (a day in This week by day, a client, a week) or in the Tasks card's ⋯ More menu for the whole list. For one task, open it (click it) and press 🔗 Share next to Open in ClickUp. To share only some tasks, Ctrl+click them first (Esc clears). Copy link puts a link on the clipboard: when someone opens it, the tasks open straight away - in one Chrome tab group if they have this extension (the link's own tab then closes), as separate tabs if they don't, once they allow pop-ups for the page; until then it shows the list. Download page saves a page with the tasks' full descriptions, to attach to an email. The tasks travel inside the link itself, not on any server; opening a task in ClickUp still needs access to your workspace." },
    { id: "myleave", title: "Add my leave (sick, annual or other days off)", tab: "clickup", card: "My leave", to: "#myLeaveRow",
      keys: "leave sick leave annual leave vacation holiday day off days off absent away out of office not working sick day time off half day half-day leave second half first half afternoon off morning off rating",
      a: "ClickUp setup › My day › My leave: pick Sick, Annual or Other leave, the first day and the last day (empty = one day), then Add leave. For a half day pick one date and First half off (morning) or Second half off (afternoon): that day stays a working day with half the target (3h 30m of 7h), so it never counts against your rating. It's saved at once. On those days the extension leaves you alone: no work reminders, nudges, wrap-up or tidy summary, the daily target and the week's target leave the days out, and they don't count against your rating. A task due during your leave counts as due on your first working day back. The working day before your leave (from 2 PM) a notice lists your tasks due while you're away so you can move them, and Insights lists them under Due on a holiday or your leave. Leave shows purple in the calendar, and Admin › Users shows you as On leave. Remove takes it off again." },
    { id: "reportsplit", title: "Make my own task from a shared monthly report task", tab: "general", card: "Report rules",
      keys: "monthly report separate split own task related task unassign me technical monthly report assigned to everyone make my own task",
      a: "Turn it on in General › AI and work › Report rules (Monthly report tasks: Make my own task) - off by default. Then a monthly report task you share with others has ✂ Make my own task in its details: one click makes your own task in the same List (the name you set, on you, due the Friday of that week, the main task's File: line), relates it to the main task, takes you off the main task and leaves your comment there." },
    { id: "reportrules", title: "Add our report rules to the AI briefs of report tasks", tab: "general", card: "Report rules",
      keys: "report rules monthly report reporting technical report ai brief copy for ai plan with ai explain positive only leads counts percentages comparison client report rules",
      a: "General \u203A AI and work \u203A Report rules: the text there is added under Reporting rules to Copy for AI, Explain this task and Plan with AI for every task whose name has report in it (Monthly Report, Monthly Reporting, Technical Monthly Report...). <Client> becomes the task's client. Edit it when the rules in your reports folder change (it doesn't update by itself); empty it to add nothing; Use the default rules puts the starting text back." },
    { id: "wpphp", title: "Read PHP versions from WordPress (also when the WordPress sign-ins are in another Chrome profile)", tab: "sites", card: "Helper profile",
      keys: "read from wordpress site health php version another chrome profile helper wordpress sign in login other profile taskbar app relay php2shell",
      a: "Site monitor \u203A Tools \u22EF \u203A Read from WordPress reads the PHP version of your clients' sites (the clients on your Clients tab) from their Site Health page, with a WordPress sign-in already in Chrome (no password is ever typed). If your WordPress sign-ins are in a different Chrome profile: install this extension in that profile too, open Site monitor \u203A Helper profile there, tick Use this Chrome profile as a helper and This profile is signed in to the clients' WordPress, enter the Google account of that profile, and keep the ClickUp Tracker taskbar app (0.5.1 or newer) running. If a site turns the quick read away, the helper opens its Site Health page once in a background tab (as you would) and closes it. Then press Read from WordPress in your usual profile: the other profile picks it up within a minute, reads the sites one at a time and only the versions come back. A site it isn't signed in to says so. That profile is then helper only: Agent Router logins, Slack, Drive sync, Site monitor checks, ClickUp and reminders are off there. To keep the extension to the clients' sites in that profile: chrome://extensions \u203A Personal ClickUp Manager \u203A Details \u203A Site access \u203A On specific sites, and add each client's website. Only this extension can talk to the ClickUp Tracker app; another one asks you first. Press the 🔑 on one site to read just that site; Copy then copies the sites as two columns (site URL, PHP version) to paste into the team sheet." },
    { id: "helperprofile", title: "Helper profile: let another Chrome profile take report screenshots or read WordPress for you", tab: "sites", card: "Helper profile",
      keys: "helper profile another chrome profile shared seo account google analytics screenshot export report wordpress taskbar app helper account",
      a: "When some sign-ins live in another Chrome profile on this computer (for example the shared SEO Google account, or the clients' WordPress), install this extension in that profile too. There, open Site monitor \u203A Helper profile, tick Use this Chrome profile as a helper, enter the Google account that profile is signed in with, and tick This profile is signed in to the clients' WordPress only if it is. Keep that profile open and the ClickUp Tracker taskbar app running. Then Export report in your own profile asks the helper of the report's Google account for the Google Analytics screenshot (within about a minute), and Read from WordPress goes to the WordPress helper. Nothing but the screenshot or the version numbers comes back; no sign-in leaves the helper profile. The card lists every helper the taskbar app can see. If you limit the extension's Site access in the helper profile, add https://analytics.google.com for screenshots and each client's website for WordPress. A helper that reads Google data for the team must be approved once: an admin opens Admin › Team hub, scrolls to the users list at the bottom and presses ✓ Approve on the row called Helper profile · (its Google account); then Read now in the helper." },
    { id: "smmine", title: "Site monitor: only see and check my own clients' sites", tab: "sites", card: "Current status",
      keys: "site monitor only my clients filter my sites my clients only check fewer sites 35 sites checking all sites others sites",
      a: "Site monitor › Current status › tick Only my clients: just the sites of the clients on your Clients tab, plus your teams' clients (Insights › Teams, so a client handed over to your team counts), are shown, counted and checked (no down alerts for the others). The other sites stay saved - untick it to see and check them again. To change which clients count as yours, press What's Next › Is it planned? › ✎ Choose my clients (or Edit next to the tick, which opens the Clients tab). Without the tick your clients' sites come first, under their own heading. If your task lists are empty for a while (a ClickUp hiccup, early morning), the last list of your clients is kept." },
    { id: "hideclient", title: "Remove a client from my Clients list (one I don't work on)", tab: "files", card: "Clients - files & notes",
      keys: "remove client hide client delete client folder clients list not my client wrong client why is this client here unhide show hidden",
      a: "Clients: press \u2715 on the client's row to hide it from your list - its files and notes are kept. Hover a client's name to see which of your tasks put it on the list (a task due this week or next, or one you tracked time on). Show hidden (next to the count above the list) brings hidden clients back; ticking All workspace clients shows them too." },
    { id: "clientnotices", title: "Client notices: a client's instruction in Slack (hold off changes, new focus, deadline)", tab: "dashboard", card: "Client notices",
      keys: "client notice instruction slack hold off changes freeze pause stop focus on backlinks deadline launch go live client message wednesday due date move tasks warning pill",
      a: "When a client's matched Slack channel gets a message that reads like an instruction (a pasted client message, @channel, a date, words like hold off, pause, focus on, deadline), and you have open tasks for that client, you get one notification and a Client notices card at the top of the Dashboard: what the client said, from when, Open in Slack, and your open tasks for that client due on or after that date, each with Due \u2192 the day before. Those tasks also get a \u26A0 pill in every list. Nothing changes in ClickUp unless you click. Notices are shared through the team hub, so teammates without Slack connected see them too. With Chrome's built-in AI it also writes a one-line summary and picks the tasks that change the site. Got it - hide or Not important hides one; Check Slack now looks straight away." },
    { id: "macverify", title: "Mac says \u201CApple could not verify ClickUp Tracker is free of malware\u201D", tab: "general", card: "Floating tracker",
      keys: "mac macos apple could not verify malware not opened move to trash gatekeeper blocked open anyway damaged cant be opened taskbar app clickup tracker install dmg privacy security",
      a: "It's expected once: the taskbar app isn't notarized by Apple. Click Done (not Move to Trash). Then open System Settings \u203A Privacy & Security, scroll down to Security and click Open Anyway next to \u201CClickUp Tracker was blocked\u201D, enter your Mac password and click Open. After that it opens normally. Or move it into Applications and use Terminal. Rust version: xattr -cr \"/Applications/ClickUp Tracker Light.app\" && open \"/Applications/ClickUp Tracker Light.app\". Electron version: xattr -dr com.apple.quarantine \"/Applications/ClickUp Tracker.app\" - which also fixes \u201Cis damaged and can't be opened\u201D from an older download." },
    { id: "relatetask", title: "Create a task that's related to another task (now or at a set time)", tab: "dashboard", card: "Tasks",
      keys: "relate related task link new task follow up schedule later send to clickup time relate to a task",
      a: "Press \uFF0B New task. Under Make it a subtask of there's Relate to a task: search your open tasks and pick the one it belongs with (the same as ClickUp's Relate a Task). Write the task, then send it now, or set Send to ClickUp to a day and time and press \u23F0 Schedule. When it's created in ClickUp it's related to the task you picked. Drafts that will be related show \uD83D\uDD17." },
    { id: "attachremove", title: "Remove an attachment from a task", tab: "dashboard", card: "Tasks",
      keys: "attachment file remove delete attached image screenshot upload add file description link wrong file",
      a: "Open the task's details: under Attachments each file has a ✕. Press it and confirm: the file's link is taken out of the task's description in ClickUp, and the task opens in ClickUp - delete the file itself there (its ⋯ menu › Delete). ClickUp doesn't let other apps delete attachments, so that last step happens in ClickUp." },
    { id: "drafttime", title: "Where a draft task's time shows (+ 1h in 1 draft)", tab: "dashboard", card: "Tasks",
      keys: "draft new task local not in clickup yet time estimate plus drafts this week by day monday total to go to fill forget pile up scheduled send",
      a: "A task you made with + New task stays a draft until it's applied (or its ⏰ time comes). Its estimate shows as \"+ 1h in 1 draft\" beside the totals for its dates - Due today, This week, the Tasks summary, This week by day (each day and the week) and the popup / side panel - and \"to go\" / \"to fill\" count it as planned. In This week by day it's listed under its day (by its due date, or its start date if it has none) with Apply and ✕. Delete the draft and its time goes away." },
    { id: "slacktrash", title: "Remove the Slack copies from client folders (Recycle Bin)", tab: "files", card: "Clients",
      keys: "slack copies delete remove clean up recycle bin trash storage space screenshots client folder too many files",
      a: "Clients › Slack: when an earlier version copied files from Slack into your client folders, a line says how many (and how much space). Press Move to Recycle Bin, check the list it shows and confirm: only those Slack copies (named Slack screenshot … or … (date)) go to the Recycle Bin - your own files are never touched - and you can restore them from there. Needs the ClickUp Tracker app 0.4.1 or later." },
    { id: "docsprofile", title: "Open What's Next and team docs in another Chrome profile (the Google account that has them)", tab: "sites", card: "Site monitor",
      keys: "whats next profile chrome profile google account open docs sheets kpi other profile seo account link opens wrong account",
      a: "Site monitor › Tools › 📄 Docs open in…: pick the Chrome profile signed in to the Google account that has the What's Next sheets and team docs. From then on every What's Next ↗ link (task panel, Site monitor, a site's popup) and every team doc link opens in that profile. Needs the ClickUp Tracker app running; without it they open here. Leave it blank to open them in this profile." },
    { id: "sitewn", title: "See a client's What's Next and KPI targets from Site monitor", tab: "sites", to: ".sm-wn a, .sm-tr[data-sm-row]",
      keys: "site monitor whats next link kpi targets team docs site popup client sheet under the site",
      a: "Site monitor: under a site's name, What's Next ↗ opens that client's original What's Next tab (when it's set up under What's Next). Click the site for its page: under the verdict it shows 📋 What's Next (the tab called Whats next) and 📌 the newest KPI targets / strategy / guidelines the team sent in Slack for it." },
    { id: "sitekpi", title: "See a client's main KPI target and monthly targets", tab: "sites", to: ".sm-tr[data-sm-row]",
      keys: "kpi targets main target goal monthly targets client popup site focus what we measure now dec jan progress bar my part role technical on-page off-page content local not scored check by hand gap",
      a: "Site monitor: click a site to open its page (full window; ← Site monitor or Esc goes back; each tab along the top shows one part; Overview sums it up). KPI targets shows the main target from the newest KPI doc sent in Slack, counts of measures On track / Close / Behind / Not scored (click a count to show only those rows; Not scored = the target is a task, a change like +10% or words, so it can't be compared with Now), My part buttons (Technical, On-page, Content, Off-page, Local - your pick is remembered) to show only the measures your work moves, then each measure with its Now figure, this month's target, next month's, the last month's target, a bar from Now to this month's target and how far off it is (“4 more to reach Dec”). Every month opens the whole table; open the doc ↗ goes to the doc. The menu next to ↻ Check now sets how often it looks for a newer one. It fills in once the extension has read the doc (Slack connected, the doc readable with this Chrome's Google sign-in); ↻ Check now looks for a newer doc and reads it again at once." },
    { id: "siteview", title: "See a site's whole page at once, or one tab at a time", tab: "sites", to: ".sm-tr[data-sm-row]",
      keys: "site page tabs all at once everything one page switch view overview graphs charts uptime reply time pagespeed page size dom elements history 30 days",
      a: "Site monitor › click a site. At the right end of the tabs: Tabs shows one part at a time, All at once puts every part on one page (a tab then jumps to its part). Your pick is remembered. Overview has a graph for each number: Google clicks and organic visits against the 28 days before, then uptime as one block per day (red = down that day), reply time, PageSpeed, page size and DOM elements over the last 30 days, each with its target line, lowest and highest. Move over a graph for a day's number." },
    { id: "clientfilters", title: "Save a set of clients as a filter (or show one team's clients)", tab: "dashboard", card: "Tasks", to: "#optCuFilterBtn",
      keys: "client filter saved filters custom preset my clients team clients team a set of clients tick save update all your client filters",
      a: "Tasks › ▾ Filter: your clients are on the left (in the popup: ▾ Client). At the top, Your client filters: All (every client), one button per team (its clients, from Insights › Teams) and your saved sets. Tick the clients you want below, then press + Save these ticks as a filter and give it a name. Click a filter to show its clients again. If you change the ticks while a saved filter is on, press Update to save them into it; ✕ deletes a saved filter (your clients stay). Saved filters sync with your other settings through Drive." },
    { id: "sitewins", title: "See a client's SEO wins doc (sent in Slack)", tab: "sites", to: ".sm-tr[data-sm-row]",
      keys: "seo wins doc report slack client wins so far achievements site page",
      a: "Site monitor: click a site to open its page. SEO wins (the tab after KPI targets) shows the newest wins doc teammates sent in Slack for that client - a Google Doc whose name says wins, like \"Acme SEO wins (Dec)\" - as a list, with open the doc ↗. It is found with the Slack check (every 30 minutes unless you pick another time next to Check now, and within a few minutes when a new message names it) and read with this Chrome's Google sign-in; ↻ Check now does both at once. Wins sent as a picture show the picture. Each win is a card: its headline figure (a change like 18.9 → 3.4, a rank like Top 4, or a percentage), the win in one line, what it means, and the proof under How we know." },
    { id: "siterange", title: "Change the date range or zoom the Search & traffic charts on a site", tab: "sites", to: ".sm-tr[data-sm-row]",
      keys: "search traffic range 7 days 14 days 28 days filter zoom drag chart search console analytics site popup",
      a: "Site monitor › click a site (its page) › Search & traffic: Range (next to the Search Console and Analytics menus) shows the last 7, 14 or 28 days, each against the same number of days before; the tiles, the verdict and the charts follow. Drag across a chart to zoom into those days, or hold Ctrl and scroll (pinch on a trackpad); the card that opens has Zoom in, Zoom out and Whole period." },
    { id: "teamclientgsc", title: "See Search & traffic charts for one client (Teams)", tab: "insights/teams", to: "[data-tfclient]",
      keys: "one client single client individual client filter search traffic graph chart report teams clients dropdown average all clients",
      a: "Insights › Teams › open a team › Search & traffic: the Client menu (right of the comparison buttons) shows the tiles and charts for one client; All clients together is the default. Zoom and click the charts as usual. The By client table keeps every client, and the report button becomes ⬇ Word report: what went up for that client." },
    { id: "schemawide", title: "Bring in Schema sources for many sites at once (a table per site)", tab: "sites", card: "Site monitor",
      keys: "schema sources bulk import many sites table paste ssh wpcode snippet homepage service location blog all clients at once",
      a: "Site monitor › Tools › 📋 Schema sources for many sites: paste a table whose first row is Site (or Client) and then one column per kind of page (SEO plugins, Homepage, Service pages, Location pages, Blog...), one row per site. Import shows which row goes to which site (and which matched none), then saves each site's Schema sources (replacing what it had) and shares them with the team. Every WPCode number gets an Edit snippet link." },
    { id: "teamdocs", title: "Work from the newest KPI targets / strategy the team sent in Slack (team docs)", tab: "dashboard", here: true,
      keys: "kpi targets kpi file strategy roadmap guidelines sop brief team docs slack group chat latest newest stale old version client folder align conflict google doc sheet",
      a: "Nothing to switch on: with Slack connected, every 30 minutes (and within a few minutes of a new message that names one) the extension looks through the chats you're in (group chats too) for a client's KPI targets, strategy, roadmap, guidelines or brief in any format: a Google Doc / Sheet link, a PDF, HTML, image, txt or .url file, or any other link, with the client named next to it (\"Acme KPI: <link>\") or in its title. Per client and kind, the one sent LAST in Slack is the current one; a link sent again counts as new. Open a task: 📌 Team docs shows it (who sent it, when, and which older one it replaces), and Copy for AI includes its text, telling the AI to say so when the task asks for something different. With the ClickUp Tracker app running, it's also saved in the client's folder as \"KPI targets (latest from Slack).txt\", replaced when a newer one is sent. Its text is read with this Chrome's Google sign-in, again every 12 hours, so edits show. You get one notification when a newer version arrives. A single meeting posted in Slack (its name and a time, for example \u201cStrategy Meeting, Time : 3.15 PM, Team A\u201d) is added too, for your team or everyone; if it\u2019s about an event already on the company calendar that day, the event moves to the Slack time. A later message moves or cancels it." },
    { id: "slackfiles", title: "Put audit files from Slack into the client's files automatically", tab: "files", card: "Clients",
      keys: "slack audit file download automatic client folder save copy pdf docx xlsx csv channel from slack inbox file it which client",
      a: "Clients › tick \"Slack downloads go to the client's files\". From then on, when you download a document in Slack (Download on the file), a copy goes into the client it's for, worked out from the Slack channel you're in and the file name: the client's folder with the taskbar app running, otherwise the client's files here. You get a notification. When the client isn't clear, the file waits under From Slack in Clients: type or pick the client and press File it (or Discard). Only documents (PDF, Word, Excel, CSV, HTML, text, slides), not screenshots. Your own download stays where it is." },
    { id: "hubupdate", title: "Update the Team hub script (Admin)", tab: "admin", to: "#hubAdmScript",
      keys: "update hub script team hub out of date manage deployments apps script redeploy deploy new version copy paste code.gs editor open hub script link team hub newer older",
      a: "Admin › Team hub › Check the hub version says if it needs updating. Hub script link: paste your script's editor link once (from script.google.com, it ends in /edit). Then Copy the latest script & open the editor copies the new script and opens it. In the editor click Code.gs, press Ctrl+A, Ctrl+V and Ctrl+S, then Deploy › Manage deployments › ✏️ › Version: New version › Deploy. Don't use New deployment: that changes the address everyone's extension uses. To undo, pick the previous version in the same place." },
    { id: "teamday", title: "See what a teammate is working on and their day's / week's estimate (Admin)", tab: "admin", to: "#hubUsersCard",
      keys: "teammate working on current task in progress running timer what is he doing their day estimate today week weekly target 7h 35h progress profile click picture card member",
      a: "Admin › Users: click the person's picture or name. A small card shows the task they have a timer running on (click it to open it in ClickUp) and for how long, then Due today and This week with their estimated and tracked time against the target - the same numbers as their own dashboard - and how long ago their extension reported them. It needs them on the latest version and the latest Team hub script." },
    { id: "teamactive", title: "See who is active now or when someone was last active (Admin)", tab: "admin", to: "#hubUsersCard",
      keys: "active now online offline away green dot status presence last active last seen who is working available idle at computer",
      a: "Admin › Users: the dot on each picture is green when the person is at their computer (keyboard or mouse in the last 15 minutes), yellow when Chrome is open but they've been away, grey when they're offline. Last active says Active now, Away, or how long ago they were last at the computer; hover the picture for details. Active people are listed first and the count of who is active now is at the top. It comes from the check-ins the extension already makes (every few minutes while Chrome is open), and only the time is shared. It needs the latest Team hub script: copy team-hub.gs and deploy a new version." },
    { id: "teamusers", title: "See who uses the extension, remove duplicates or notify someone (Admin)", tab: "admin", to: "#hubUsersCard",
      keys: "admin team hub users people version older duplicate twice same person reinstall remove delete notify message ping refresh who updated outdated notify all everyone bulk broadcast not updated role make admin user promote demote",
      a: "Admin › Users lists everyone who uses the extension, once per person (a reinstall or a second Chrome profile no longer shows them twice - the leftover rows sit behind an \"older copies\" note you can open and remove). Above the list, Notify everyone / Notify those not on the latest version / Choose people… send one message to many at once. Each row has ↻ to re-read that person's version, 🔔 Notify to send them a short message that pops up on their computer, and ✕ Remove. A copy reports its version when it is opened, at least once a day and right after it updates, so a just-updated person can show the old version for a little while. Removing and notifying need the latest Team hub script deployed in Apps Script." },
    { id: "nudge", title: "Remind a teammate about a task we share", tab: "dashboard", card: "Tasks",
      keys: "remind teammate colleague coworker nudge ping poke tell ask someone else assignee notify message bell follow up chase do this task",
      a: "Click the coloured initials in the task's WHO column, then 🔔 next to the person. Write a short message if you like and press Send reminder (Ctrl+Enter): if they use this extension too, a notice pops up on their computer within a few minutes and opens the task when clicked. If they don't, press Send as ClickUp comment - it is posted on the task assigned to them, so ClickUp notifies them. Reminders between teammates need the Team hub (Admin › Team hub) with its latest script." },
    { id: "notesend", title: "Send my note about a task to the other person on it", tab: "dashboard", here: true,
      keys: "send share note notes task teammate assignee colleague coworker co-assignee other person hand over pass on reminder bell screenshot file attachment image doesn't transfer hub 300 characters",
      a: "Write your note on the task first (the 📝 at the start of its row, or the Notes block in its details), then press 🔔 Send on that note and pick the person - only the people assigned to the task are offered. The note appears in their extension as a reminder from you, with a desktop notification and the task's name to open, and the chip on the note (🔔 their name) records who you sent it to. Two things to know: only the first 300 characters of the note travel (a longer note is cut, and the picker says so before you send), and screenshots or files attached to the note are never sent - they stay on your computer, because the Team hub carries text only. Nothing is posted in ClickUp and nobody else on the task sees it; the picker explains this too. If 🔔 Send isn't on the note, nobody else is assigned to that task yet." },
    { id: "fromteammates", title: "See the reminders teammates sent me", tab: "reminders", card: "From teammates", here: true,
      keys: "received incoming from teammate colleague coworker sent me reminder nudge inbox notification unread new dismiss clear list who asked me",
      a: "Reminders someone sent you from a task show up in two places: on the task itself, in a From teammates section under its notes, and all together in the Reminders tab under From teammates. Each one says who sent it, what they wrote, when, and the task it's about - click the task to open it in ClickUp. New ones are flagged and counted; reading the list clears the flags a moment later. ✕ takes one off the list, Clear all empties it, and neither affects the sender's copy. They are only delivered while your extension is running, so leave Chrome open to be sure of seeing them, and a reminder more than a week old is no longer collected." },
    { id: "tasksearch", title: "Search the tasks in my dashboard list", tab: "dashboard", card: "Tasks",
      keys: "search find task filter narrow look for name client status assignee box type magnifier lookup locate which task where is dashboard list table rate limit free offline",
      a: "The Tasks card has a Search these tasks box in its heading. Type any part of a task's name, its client, its status or the name of someone on it and the lists below narrow to the tasks that match - including the deadline and tracked sections. It only filters the tasks already on the page, so it never asks ClickUp for anything and costs none of your rate limit, and it answers as you type. If something is hidden, a line under the list says how many. Press Esc (or clear the box) for the full list again. Export gives you exactly what you can see, so a search narrows the export too. It is deliberately forgotten when you reload the page, so a box you left filled in can never hide tasks from you later." },
    { id: "donehistory", title: "See the tasks I completed recently (completed history)", tab: "dashboard", card: "Recently completed",
      keys: "completed done finished filter sort by client over estimate history recent past closed yesterday last week what did i do record log archive list how long took tracked estimate search clear forget rate limit",
      a: "On the Dashboard, open the Recently completed card (press ▸ Show). It lists the tasks that were finished - newest first - with the client, when it was done, the estimate and the time tracked, and a click on a task opens its details. It fills itself from the refreshes the extension already makes, so a task counts as soon as it comes back completed, whether you pressed ✓ Complete here or closed it in ClickUp itself; it never makes a request of its own, so neither looking at it nor searching it spends any of your ClickUp rate limit. Its own search box narrows the saved list the same way, and the filters under it pick a Client, When (today, this week, last week, last 30 days), Show (over estimate, no estimate, no time tracked) and Sort (newest, oldest, client, most time tracked); Reset clears them. Up to 200 tasks are kept for 60 days, and Clear forgets them (nothing changes in ClickUp - the list just fills up again)." },
    { id: "addclient", title: "Add a client I'm not assigned to (Clients tab)", tab: "files", card: "Clients - files & notes",
      keys: "add client new client folder not assigned other client missing client search workspace clients add folder",
      a: "Clients tab lists every client you have an open ClickUp task for (any due date, or none), so a newly assigned client shows up by itself within about 15 minutes; to add one you have no task for, type in + Add a client… - it suggests every client in the workspace (or type any name) - and press Add. The client stays in your list with its own files and notes. ✕ next to it takes it off your list (files and notes are kept). All workspace clients shows every client for a quick look." },
    { id: "reports", title: "Keep a client's weekly or monthly reports (Reports folder)", tab: "files", card: "Clients - files & notes",
      keys: "report reports weekly monthly folder client report file pdf screenshot keep store save organise share send teammate remind report month week",
      a: "Clients › open the client › 📊 Reports › + New report. Pick Weekly (the week, in the calendar), Monthly (the month) or Other (a date), add a title, write the report or notes about it and attach the file or screenshots (📎 Attach, paste with Ctrl+V or drop them in). Tick ⏰ Remind me at for a reminder. Each report has ⏰ Remind me, Edit, ✕ and 🔔 Send to a teammate - it shows a notification about the report in their extension (the files stay on your computer). Reports are kept apart from the client's notes and backed up with them." },
    { id: "clientnotes", title: "Write notes about a client", tab: "files", card: "Clients - files & notes",
      keys: "note memo remember client instructions told watch out edit change correct fix typo rewrite update note inline screenshot preview image thumbnail attach add remove delete file link url clickable google doc sheet paste format formatting claude chatgpt markdown table checklist",
      a: "Open Clients, open the client's card and write a note. You can paste screenshots, attach files and tick ⏰ Remind me at to get reminded. Screenshots on a note show as thumbnails - click one to see it big (Esc or a click outside closes it, or open it in a new tab). A web address you paste into a note becomes a link you can click (a Google Doc, a Sheet, anything http or https) - here and in a task's details. To change a note, press Edit on it: the note becomes a text box right where it is, with Save and Cancel under it (Ctrl+Enter saves, Esc cancels), and what you type is kept if the list redraws while you are typing. While it is open you can also change its files - 📎 Attach, or paste with Ctrl+V, or drop files on the note to add more, and ✕ on a file to take it off. Nothing is written until you press Save, so Cancel puts the files back as they were. A task's details show its client's notes." },
    { id: "clientpin", title: "Pin the clients you work with most", tab: "files", card: "Clients - files & notes",
      keys: "pin pinned favourite favorite important top star priority order sort stick client",
      a: "Open Clients and press the 📌 on a client's row: it moves to the top of the list with a marked edge. Press it again to unpin. Pin several and the newest pin sits on top, the rest of the clients stay in their usual order underneath. Pins are saved with your settings, so they follow you to your other computers." },
    { id: "reminder", title: "Set a reminder", tab: "reminders", card: "Reminders", here: true,
      keys: "remind alarm later tomorrow repeat daily weekly weekday duplicate copy clone check in check out rigo office attendance cup kitchen edit pause sound",
      a: "Click ⏰ next to the bell (or use the Reminders tab), write what it's about, pick a time and optionally repeat it. A task's details also have ⏰ Remind me. In the Reminders tab each reminder has Edit, Pause, Duplicate and Delete, and the card lets you pick its sound. \"Check in? Rigo\" (8:10 AM), \"Return your cup to the kitchen\" (12:00 PM) and \"Check out? Rigo\" (5:00 PM) on weekdays are there by default." },
    { id: "futsalday", title: "Get the check-out reminder earlier on the futsal day and half days", tab: "reminders", card: "Reminders", here: true,
      keys: "futsal football day wednesday check out checkout early earlier 4:45 16:45 5 pm rigo reminder time different day half day noon 12",
      a: "Reminders: the \"Check out? Rigo\" reminder has a ⚽ Futsal choice. It comes at 4:45 PM on Wednesday and at its own time (5:00 PM) every other day. Pick another day or time there, or \"no day\" to leave futsal out. On a half day (the office's, or your own leave for the afternoon) it comes at 12:00 PM by itself." },
    { id: "specialdays", title: "Turn special-day greetings (Christmas, Dashain, New Year) on or off", tab: "clickup", card: "Celebrations", to: "#specialDays",
      keys: "special day days greeting festival christmas new year dashain tihar holi lhosar wish fireworks celebration notification stop off",
      a: "ClickUp setup › My day › Celebrations › Greet me with fireworks on special days. Once on the day, when you are at the computer, you get a notification and the same fireworks as a reached target. The days are the ones named in the calendar." },
    { id: "meetings", title: "See all my meetings, connect Google Calendar or change its account", tab: "reminders", card: "Reminders", here: true,
      keys: "meeting meetings google calendar gcal connect sign in account change another email gmail one on one 1:1 hr invite event events upcoming join remind before minutes early moved cancelled not verified accept invite invitation answer yes rsvp",
      a: "Reminders › 📅 Meetings lists every meeting from now to 60 days ahead, by day: your own Google Calendar and your team's, with Join or Open. Press Connect Google Calendar once: it uses the Google account of your ClickUp email (Use another account, or later Change account, picks a different one). If Google says it hasn't verified this app, click Advanced, then the \"Go to…\" link, then Continue. Invites you haven't answered wait at the top of the list, one row per meeting: press Yes, Maybe or No there. Can't come on one date only? Click \"Not answered\" next to that date. One answer covers every date of a repeating meeting (No asks: only this date, or every date), and Yes to all answers every open invite at once. The first time, Google asks you to allow it. Remind me sets how long before each meeting the notice comes (5 minutes to 1 hour). New, moved and cancelled meetings are told too, by Ranky or as a pop-up. Nothing else in your calendar is changed, and only meetings with a team's name in the title are shared with that team." },
    { id: "remindercalendar", title: "See reminders on a calendar: busy days, meetings and clashing times", tab: "reminders", card: "Reminders", here: true,
      keys: "reminder calendar month day busy many reminders same time clash conflict overlap meeting holiday leave agenda add on this day date nepali",
      a: "Reminders: under New reminder is the same calendar as the date at the top (English and Nepali dates, AD / BS, holidays, weekends, your leave, festivals, tasks due, ⏰ reminders and 📅 meetings per day). A red ring marks a day whose times clash (two reminders within 10 minutes, or a reminder during a meeting). Click a day to list everything on it below the calendar with any clash named; click a reminder there to find it in the list, or + Add on this day to set the New reminder date to that day. The date badge on each upcoming reminder opens its day." },
    { id: "remindernotes", title: "Add notes or screenshots to a reminder", tab: "reminders", card: "Reminders", here: true,
      keys: "reminder note notes paste screenshot picture image photo reply steps links formatted rich text box ctrl v attach",
      a: "In the reminder card (⏰ next to the bell, or Edit on a reminder), write the notes in the Notes box under its text: lines, lists, checkboxes and links, and a paste from ChatGPT, Claude or a web page keeps its formatting. Paste a screenshot with Ctrl+V anywhere in the card (or drop it, or 📎 Attach or paste a screenshot): it shows as a small picture. The Reminders tab shows each reminder's notes and pictures (click a picture to open it), and the reminder pop-up shows the start of the notes." },
    { id: "remindertime", title: "Set the TIME on a reminder (the hour and minutes, not just the day)", tab: "reminders", card: "Reminders", here: true,
      keys: "reminder time hour minute hh mm am pm set time cant change time impossible to set time time picker clock popup side panel no cursor cant click time stuck on 9 am 09:00 only lets me pick the day",
      a: "Click the \"Remind me at\" box and the calendar opens with a time row along the bottom: an hour box, a minutes box, AM/PM, and one-tap 9:00 AM, 12:00 PM, 2:00 PM and 5:00 PM. Click the day you want first - it only moves the selection, nothing is saved yet - then set the time and press Set, which spells out what it will use (\"Set 16 Oct, 1:25 PM\"). Minutes go in fives; a time already set to something else (6:37 PM) is kept as it is. It works the same in the popup, the side panel and the options page, and on every other date-and-time box - how long a notice shows, a task's dates. Typing still works too if you prefer the keyboard." },
    { id: "pickeddays", title: "Set one reminder for several days (tick them in the calendar)", tab: "reminders", card: "Reminders", here: true,
      keys: "reminder several days multiple days pick days tick days checkbox ctrl click calendar dates 17 19 21 25 gatey nepali bs specific days custom days different days same time any month",
      a: "Open a new reminder and click its date box. In the calendar every day has a small tick box in its corner: tick the days you want (or Ctrl+click them) - any month, in AD or BS (Nepali) view - and the line under the month lists them. Set the time once and press \"Set 4 days, 3:05 PM\". The repeat menu switches to \"On picked days\" by itself, and the reminder goes off on each of those days at that time, then moves to Past after the last one. Click the date box again to tick or untick days. For the same days EVERY month (the 17th and 25th of each month), pick \"Every month on set dates\" instead." },
    { id: "repeatdates", title: "Repeat a reminder on set days of the month (the 17th, 19th, 21st, 25th)", tab: "reminders", card: "Reminders", here: true,
      keys: "repeat custom dates days of the month monthly twice a month several days 17th 19th 21st 25th specific dates pick days invoice payday 1st 15th every month on the not weekly not daily 31st february skipped",
      a: "In the repeat menu pick \"Every month on set dates\", and a month of days 1 to 31 appears under it - tap the ones you want (17, 19, 21, 25) and tap again to take one off. Under the days it reads back what you chose, \"Every month on the 17th, 19th, 21st and 25th.\", and your reminders list says \"17th, 19th, 21st and 25th of the month\" so you can see it at a glance. The time comes from the Remind me at box and is used on every one of those days. A month that has no such day is skipped, not moved: the 31st does nothing in February and goes off again on 31 March, and the card warns you when you pick a day past the 28th. Save won't let you leave the days empty, since that reminder could never go off. An admin sending a reminder to everyone can use it too - the days travel with it." },
    { id: "issue", title: "Report a problem or ask a question", tab: "hub", card: "Help & issues",
      keys: "problem bug error broken not working question support ask admin feedback idea",
      a: "Open Guide & Help in the sidebar, then the Help & issues tab at its top: search whether it's already reported (press Me too if so), otherwise post it with a screenshot. The admin replies there and you get notified." },
    { id: "start", title: "Start, stop or complete a task's timer", tab: "dashboard", here: true,
      keys: "timer track tracking start stop pause complete done finish clock",
      a: "In the task list, press ▶ to start (sets it in progress and starts the ClickUp timer), ⏸ to stop, ✓ to complete. Only one task runs at a time. An amber ▶ means more than one person is assigned." },
    { id: "sitebuiltwith", title: "Say what a site is built with (Astro, Wix, Next.js...) in Site monitor", tab: "sites", card: "Site monitor",
      keys: "built with platform astro wix shopify next.js not wordpress php hidden wp hidden site monitor",
      a: "Site monitor › the site's ⋯ menu › Built with. Auto reads it from the page; pick Astro, Wix, Next.js and so on when the check can't read it (for example a site whose security blocks it). A site not on WordPress then shows its platform in the WP column and no PHP to patch." },
    { id: "settingstabs", title: "Find a setting in General, ClickUp setup or Admin", tab: "general", to: ".panel[data-panel=general] .pg-subnav",
      keys: "settings tabs general clickup setup where moved app look ranky timer sound ai work backup sync connection my day reminders tasks clients phone",
      a: "General and ClickUp setup have tabs at the top. General: App (updates, shortcuts, help), Look (theme, wallpaper, animations), Ranky (what Ranky does and its voice), Timer and sound, AI and work (AI, report rules, paused clients), Backup and sync, Bulk edit. ClickUp setup: Connection (token, departments), My day (daily goal, weeks, leave, celebrations), Reminders, Tasks and clients, Phone timer. Admin (admins only): Release (new version, update notifications, GitHub access), Clients (sites for everyone, paused clients), Calendar (company calendar, team meetings), Users, Team hub (connection, script update, Google data hubs), Reports (recipes, technical reports). The page remembers the tab you used last, and Ctrl+K opens the right one for any setting. In ClickUp setup, Save settings saves My day, Reminders and Tasks and clients together." },
    { id: "teams", title: "See how each team is doing (Team A, B, C progress)", tab: "insights/teams",
      keys: "who is late behind overdue team ranking rank leaderboard top performer score team teams group groups project projects clients paste import progress distribution compare performance people members a b c how well doing leaderboard workload spread contribution share percentage per person individual who contributed most",
      a: "The leaderboard is the same for everyone: an admin's copy counts it, and the time it was counted is next to Everyone. Insights › Teams. Press ✎ Edit teams (or + Create teams), name each team, pick a colour and type names to add people from ClickUp, then Save teams. Pick a view at the top: Side by side (all teams next to each other, the one it opens with: who still has work comes first, every number has its own line - on time, late still open, File link missing, tracked, work done - and a click on it shows what is behind it; finished projects and people not on the team are folded, click to open them), Compare (one row per team), People (everyone in one list) or Projects (every project in one list); in the lists click a heading to sort (numbers highest first, click again to turn it around), ⧉ Copy for a sheet. People and Compare are numbered, with gold, silver and bronze medals for the first three; in People they also stand on a podium, and a click on anyone opens their card there. Rank by picks Overall, Tasks done, % done, On time or Tracked, and in People, the switch on the right shows Everyone in one list, Team cards (a card for each team, side by side, with its people ranked) or Team table. Overall is a score out of 100 from each person's own tasks: tasks done 35 (a task still open counts against it only once it is late, after the Friday of its due week), on time 30, File link added on finished tasks 20, tracked time against the daily target 15 (a part with nothing to count is left out). Tracked is the time the ClickUp timer really ran; Planned is the estimated time of all their tasks plus the time they spent on their weekly Extra Task (hover it for the two parts), against about 7h a working day: not scored, but it settles equal scores: whoever planned and tracked the full target comes first, then the smallest gap between planned and tracked (during the week the plan counts up to today: 40h planned is 32h by Thursday), so estimating far too much doesn't lead. A finished task shared by several people counts there only with your own part: a 5h task where you tracked 1h of the 5h for a review is 1h planned for you, and one you tracked nothing on is 0. Holidays, half days and leave (Settings › My leave) lower both; hover a score for its parts, or press 💡 Why this order? and pick anyone: bars compare them with the person above them, part by part, and show what decided it. Each team shows done of due, on time, late and still open, tracked vs target, and the bar on top shows how the work is spread. To set up many at once, press 📋 Paste a list and paste lines like Team A: Ann Lee, Bo Park and Projects A: Acme, Zed. Each team's Projects show done/due per client on its card (all tasks in that client's ClickUp list). Weeks run Monday to Friday; ▲▼ compares with the period before. Click Late, still open, a project or a late chip to see the tasks. A hub admin's Save teams shares them with everyone. People rows and tracked hours show for hub admins and Admin API token holders. In People, each person shows their own tasks: done/due, the % of their own tasks done (the bar shows the same) and tracked hours, with a red tag only when something is late. The % never depends on how many tasks the others have; hover it for the estimated hours done and their share of the team's finished tasks." },
    { id: "teamclient", title: "See one client's people and tasks on Teams (done, late, still open, on time)", tab: "insights/teams", to: "#insTeamView",
      keys: "client project per client cpi people members involved who works tasks done remaining late open on time view table click client chip by project",
      a: "Insights › Teams. Click a client: its chip on a team card (e.g. Acme 7/14) or its name in the By project table. The client's panel opens with the people who have its tasks this period (done of total, late, on time; click one to see only their tasks for this client, right there; click again for everyone) and every task of its ClickUp list in the dashboard's table, grouped Late still open, Still to do, Done late and Done on time. Change the period at the top (This week, Last week, This month, Overall). The ↗ next to the name opens the client's site page with Search Console and Analytics." },
    { id: "teamperson", title: "See one person's tasks on a team (with descriptions)", tab: "insights/teams", to: "#insTeamView",
      keys: "team person member tasks by person click name assignee tasks list description status who is working on what teammate workload not on this team unlisted members outside unassigned",
      a: "Insights › Teams: each team card lists its people. Click a name (or a name in By person on the team page) to see that person’s tasks this period in groups - Late, still open, Still to do, Done late, Done on time - in the same table as your dashboard (Task, Who, Client, Due, Time; click a column name to sort). It’s view only: no Start, Complete or edits. Click a card (Done, On time, Tracked, Planned, File link added) for how its number is worked out and the tasks behind it, each with its reason. Click a task for its on time, File link and time details and its description; a middle-click on its name opens it in ClickUp. ✕ Close or another name switches. On time, Tracked and Work done on a card open the team page at that part. A team counts every task in its clients' lists, whoever does it: people not on the team are listed under Not on this team (their own team shown), and tasks with nobody on them under Unassigned." },
    { id: "teamdetail", title: "See why a team's on time is below 100% (team details)", tab: "insights/teams",
      keys: "team details full open card why on time late done late improve what to work on overall three months breakdown",
      a: "Insights › Teams: click a team's card (or Full details ›). It opens in full with What to work on, the tasks finished after their due day, the ones late and still open, what's still to do, and tables by project and by person. ← All teams or Esc goes back. Pick Overall at the top for the last three months. A shared task a teammate finished late is late for the team, but not for someone who was done with their part in time or never tracked time on it." },
    { id: "teamtraffic", title: "Compare teams by Search Console and Analytics since the team split", tab: "insights",
      keys: "team gsc ga search console analytics clicks impressions position organic sessions leads key events traffic baseline starting point progress compare since",
      a: "Insights › Teams › click a team › Search & traffic. Pick 7, 14 or 28 days or 3, 6 or 12 months, and compare with the period before, the same time last year, or the starting point (the first reading saved for each site; a point is added each day). A comparison shows two charts side by side. The tiles pick what the charts show; each client has its numbers, green ▲ / red ▼ changes and a trend line. Click a client to open its full site page right there. ⬇ Excel, ⬇ HTML report, or ⬇ Report on a client's row for a page to send that business." },
    { id: "keyinsights", title: "See which searches or pages made clicks drop or rise (Key insights)", tab: "insights/teams", to: "[data-tfclient]",
      keys: "key insights why did clicks drop fell decrease increase queries keywords pages search console gsc impressions lost gained performed",
      a: "Insights › Teams › click a team › Search & traffic › Key insights, under the charts. With all clients shown it lists the clients that moved most; click one, or pick it in the Client menu, for its searches and pages. ← All clients takes you back to the same list. The clients in the list are read in the background, so most open at once. It opens on what went down when the number fell and on what went up when it rose; ▼ Went down / ▲ Went up switches. The Impressions tile shows the same for impressions. Works with Period before and Same time last year. If it says the hub needs the new script, an admin updates it in Admin › Team hub › How to update the hub." },
    { id: "teamwins", title: "Show only what went up for a client (wins)", tab: "insights/teams", to: "[data-tfclient]",
      keys: "wins positive good results growth increase went up improved best success all periods clicks impressions sessions leads position searching found",
      a: "Insights › Teams › click a team › Search & traffic. The line above the tiles looks for wins by itself: it checks 7 days to 12 months and last year in the background, and says whether it is still searching and how many it found so far. Under it you see in which periods they were found, how much search clicks rose in each and how many of its numbers rose; ★ Best marks the biggest rise (★ Most clients when all clients are shown). Click a period to open it. See wins ▾ opens the list: everything that went up by 3% or more for the client in the Client menu, or each client's best rises when all are shown. You can use it while it is still searching. Click a win to put it on the charts and open Key insights on what went up. Periods with missing days or months are left out." },
    { id: "teamexport", title: "Export a client's Word report (only what went up) or a team's numbers", tab: "insights/teams",
      keys: "export excel xlsx csv html word docx doc report download share client progress positive only wins starting point charts send",
      a: "Insights › Teams › click a team. The bar on top has ⬇ Excel (summary, Search & traffic, daily numbers, tasks, by project), ⬇ CSV and ⬇ HTML report, with every number of the team. To share with a business: in Search & traffic pick it in the Client menu and click ⬇ Word report (or ⬇ Report in its row). The Word file has only what went up, from 7 days to 12 months, with the dates, the numbers before and now, and charts. When nothing went up by 3% or more, it tells you and makes no file. The Excel, CSV and HTML files follow the range and comparison you picked." },
    { id: "teamprojtasks", title: "See the tasks behind a project's on time %", tab: "insights/teams",
      keys: "on time percent project why where from tasks behind number done late fake real",
      a: "Insights › Teams › click a team › By project: click any number in a project's row (Done, Late, Done late, On time). Its tasks for the period open below, grouped as done late, late and open, still to do and done on time. On time = tasks done by the end of their due day ÷ tasks done." },
    { id: "chartexplain", title: "Understand a chart (hover a day, click for plain words)", tab: "insights/performance", to: "#insPlusView .cx-btn",
      keys: "chart graph trend line hover click explain what does this mean understand going well worse rising falling sparkline",
      a: "Point at any line chart (Search & traffic, the client trend lines in Insights › Teams and Site monitor, a site's Uptime, Reply time, PageSpeed and Page size) to see that day's number and the same day of the period before. Click the chart for what it says in plain words: going well or getting worse, the total against the period before, rising or falling, the best and weakest day. Zoom: pinch the trackpad or hold Ctrl and scroll on a chart, use ＋ Zoom in / － Zoom out in the card, or drag across the chart; the card then draws just those days bigger (hover them too). On charts where a click already opens something (Insights › Performance weekly bars, Dashboard › This week by day) press 💬 Explain instead." },
    { id: "schemasrc", title: "Keep where each client page's schema comes from (theme file, WPCode snippet, widget)", tab: "sites", to: ".sm-tr[data-sm-row]",
      keys: "schema source json-ld structured data wpcode snippet theme file php elementor handover where edit update import paste csv",
      a: "Site monitor › click a site › Schema sources (at the bottom of its page). 📋 Paste / edit: paste a table of the page and where its schema comes from (copied from a chat, a sheet or a doc; tab, | or two spaces between the columns; a third column is a note), check the lines read, Save. 📂 Import file takes .csv, .tsv, .md, .txt or .json. It's shared with the whole team through the team hub (until the hub is updated it stays in your browser and is sent later). A WPCode snippet id gets an Edit snippet link to its wp-admin page; a theme file path gets a copy button (open it over SSH or the host's file manager); nothing is ever guessed or changed on the site. They're left out of the site's ↗ Share report unless you tick Include schema sources there." },
    { id: "smcache", title: "See a site's caching plugin and version / where hosting links open", tab: "sites",
      keys: "cache caching plugin wp rocket litespeed seraphinite nitropack breeze w3 total cache wp engine version hosting profile chrome open search clicks trend",
      a: "Site monitor: under Hosting, Cache shows the caching plugin (and its version when the page shows it) seen at the last check. Under Status, 🔍 shows Search Console clicks for 28 days with the change and a trend line. Tools › Hosting links open in… picks the Chrome profile hosting links open in (needs the ClickUp Tracker app)." },
    { id: "teamfilter", title: "Show one team's sites or clients", tab: "sites",
      keys: "team filter site monitor clients colour dot tag which team owns",
      a: "Site monitor: each site has a dot in its team's colour, and the Team group at the top filters the table to one team. Clients: each client has a team tag, and the All teams menu beside Search clients shows one team's clients. Teams and their projects come from Insights › Teams." },
    { id: "teamproject", title: "A team project shows as not found (struck out)", tab: "insights/teams",
      keys: "project not found struck out crossed list name different equals alias rename website domain",
      a: "Insights › Teams › ✎ Edit teams: write the project as Name = ClickUp list name (for example Mock It AI = Mock It SEO). It shows as the name before = and counts the tasks in that list. A website with no list of its own (like site.net) counts the tasks whose name mentions it. Press ↻ Refresh after saving." },
    { id: "handover", title: "Tell apart your team's clients and previous clients", tab: "dashboard", here: true, to: ".cu-task.cu-own, .cu-task.cu-ho, .cu-task",
      keys: "handover hand over handed transfer transferred moved client other team colour color highlight tinted green orange amber not mine previous past present new distinguish transition site monitor",
      a: "Once your teams and their projects are set in Insights › Teams, clients are coloured in every task list and in Site monitor. Green client pill: a client of a team you're on (Site monitor adds a Your team tag); a green edge on the row itself only means the task is done. Orange with ↪: a previous client, one that now belongs to another team's projects; hover it to see which team and who from that team is on it. Clients in nobody's projects stay plain, and nothing is marked for people on a team without projects (like Global)." },
    { id: "extra", title: "Track time for a meeting or work that isn't a task", tab: "dashboard", here: true,
      keys: "meeting call extra custom other untracked misc",
      a: "In the Due today card, under Extra task, choose Custom or Meeting, type what it's for (optional) and press Start tracking. In the ClickUp Tracker taskbar app, 👥 Meeting does it in one click, with or without a timer running." },
    { id: "explain", title: "Get an AI explanation of a task", tab: "dashboard", here: true,
      keys: "explain ai understand summarize summary chatgpt gemini claude",
      a: "Open the task's details (click the task) and press ✨ Explain this task, or Ask with to send it to ChatGPT, Gemini and others." },
    { id: "replaceaudit", title: "Replace a client's old audit with a new one", tab: "files", card: "Clients - files & notes",
      keys: "replace audit new month august september update file client files swap old audit keep both",
      a: "Clients › open the client › press Replace next to the old file and pick the new one. Or attach the new audit in any of the client's tasks (📎 Attach) and press Replace <old file> (or Keep both - the newest counts as current)." },
    { id: "copy-for-ai", title: "Get AI help on a task: check it's done, or how to do it (Claude Code, ChatGPT…)", tab: "dashboard", here: true,
      keys: "copy for ai verify check done fixed send claude code desktop cowork chatgpt opencode codex brief task folder files wait go audit slack wordpress where safe live site cache nocache prompt",
      a: "Open the task's details and press 📋 Copy for AI: everything about the task is copied (its description, subtasks, comments, related tasks, files, all your own notes with their colours, its warnings, teammates' reminders and the time tracked) with what to ask - is it already done (checked live, normally and with the cache bypassed), wait or go, hints from the comments, the audit (or to check Slack for a newer one), exactly where it's done, and the live-site safety rules. Paste it into Claude Code, ChatGPT or any AI. With the ClickUp Tracker app it's also saved, with the task's files, in the client's folder (tasks › <task>). Ask with ↗ opens the chosen AI with it." },
    { id: "remind-others", title: "Remind a teammate (or me and them) about a task", tab: "dashboard", here: true,
      keys: "remind teammate other person assignee colleague reminder for them us both send reminder someone else nudge",
      a: "In a task's details press ⏰ Remind me. Under For, keep Me ticked or not, and click the task's other assignees or add anyone with + person. When it goes off it reaches their extension (or, if they don't use it, a ClickUp comment assigned to them on that task). Now sends it straight away. Your Chrome has to be open at that time for it to go out." },
    { id: "week-drag", title: "Move tasks to another day (drag in This week by day)", tab: "dashboard", here: true,
      keys: "drag drop move reschedule task another day balance week due date monday friday several many group pick select ctrl tasks list bulk",
      a: "Drag a task onto a day in This week by day - from that card or from the Tasks list above: its due date moves there in ClickUp (same time of day; a start date that would come after it moves too). Pick several (from any day) with Ctrl+click, or hold Ctrl and drag a box over them; Esc or ✕ Clear unpicks. Then drag one of them to move them all. The Extra Task, configured tasks and multi-day tasks spread over days stay put. Wrong day? ↶ Undo next to \"Moved ✓\" (for a minute) puts them back." },
    { id: "task-family", title: "Is this task a subtask, a parent or on its own?", tab: "dashboard", here: true,
      keys: "subtask parent task independent child family which parent belongs to open parent siblings hierarchy",
      a: "A subtask shows its parent's name in small grey before its own name; a parent shows ▾ and how many of its subtasks are in your lists; a task on its own shows nothing extra. Open the task for the Family line: Subtask of … / Parent task with every subtask / Independent - Open here shows that task in the same place (← Back returns), ClickUp ↗ opens it there." },
    { id: "over-estimate", title: "Notice when a running task goes over its estimate", tab: "clickup",
      keys: "over estimate exceeded crossed went past time ran over notice alert remind every 15 minutes red pulse badge ! sound timer strip taskbar today share 2m 1h wrong small",
      a: "When the task you're tracking passes its estimate, the floating timer and the taskbar strip turn red and pulse with \"+12m over\", the toolbar icon shows a red \"!\", and a \"Still running - X over the estimate\" reminder (with the alarm sound) repeats every 15 minutes until you stop it, complete it or raise its estimate. ClickUp setup › \"Keep reminding me while it's over the estimate\" sets the minutes (0 = once). The strip's \"today\" share is what's left of the estimate over the working days from today to the due date - due today means all of it." },
    { id: "tab-group", title: "Open a week's (or day's, client's) tasks together in a tab group", tab: "dashboard", here: true,
      keys: "open tab group grouped tabs all tasks at once week day client open in clickup tabs together chrome group",
      a: "Press ⧉ Tab group on a week heading of the Tasks list, a day of This week by day, a client card, the Tasks list's \"Shown:\" line (whatever filter is on) or Explore tasks: every task in it opens in ClickUp as tabs in one Chrome tab group named after it (\"Week of Oct 5 - 9\", \"Tue Oct 13\", the client…). More than 15 tabs asks you to click once more; at most 60 open." },
    { id: "split-weeks", title: "See which week each task falls in (this month / a range)", tab: "dashboard", here: true,
      keys: "split by week weekly group weeks month range which week this month next month heading per week separate weekly breakdown",
      a: "Pick a Due choice that covers several weeks (This month, Next month, a range) in the Tasks card's ▾ Filter (Dashboard, popup or side panel): the list is split by week, each under \"Week of Oct 5 - 9\" with its number of tasks, estimate and tracked time; this week is highlighted and tasks with no date come last. Weeks follow ClickUp setup › My day › A week runs, and the filter's \"Dates by\" (start date puts a task in the week it starts). Turn it off with \"Split by week\" in the filter menu." },
    { id: "est-guess", title: "Guess the estimates of tasks that have none (to reach 7h a day)", tab: "dashboard", here: true,
      keys: "guess estimate suggest estimate no est missing estimate 7h day target fill usual time similar tasks finished apply",
      a: "A task with no estimate shows a dashed ~45m? in front of no est (Tasks list and This week by day): the time your similar finished tasks took, kept to the size of the job: a quick change (turn off, unset, remove, request indexing, rename, add a tag or link...) is about 30m (45m at most, only when very close tasks you finished took that long), a regular task stays under 1h 30m, and bigger work (reports, audits, rewrites, migrations, many pages at once) keeps its real size. Without similar tasks it uses your usual time for that kind of task - never a client's average, which mixes reports and audits into small fixes. A subtask of an estimated parent gets its share of the parent's estimate; a parent whose subtasks are listed gets none. Click a guess (or type an estimate) to keep it (45m ✎; click that again to drop it). The task then shows ✎ not applied · Apply next to its name: one click sets just that task in ClickUp (it shows Saving… and then the new estimate). The bar at the top of the Tasks card, or a day's Apply to ClickUp, sets them all. Day headers and the Tasks list show the total with guesses." },
    { id: "week-apply", title: "Rearrange the week, then apply the due dates to ClickUp", tab: "dashboard", here: true,
      keys: "move tasks days week plan apply to clickup staged not applied discard balance 7h due date drag later apply all",
      a: "In This week by day, drag tasks between days as often as you like: they show ✎ not applied · Apply next to the name and each day's estimate updates, but ClickUp isn't changed. Click that ✎ not applied · Apply on one task to apply just that task (its new due date and any estimate you kept for it), press a day's Apply to ClickUp for the whole day, or Apply all at the top; Discard puts everything back. Dragging a task back to its day undoes the move, and the plan is kept after a reload." },
    { id: "reorder", title: "Arrange tasks in my own order (drag within a list)", tab: "dashboard", here: true,
      keys: "drag reorder arrange order move up down together keep next to custom order sort within day list rearrange position",
      a: "Grab a task anywhere except its buttons and its name link, and drop it on another task of the same list: it goes above or below it (a line shows where). Works in each day of This week by day (every day keeps its own order), the Tasks list (kept per view - Custom order turns on, and the popup follows) and Explore tasks. Subtasks stay under their parent. Dropping on a different day moves the due date instead. If a column sort (Who ▲, Due ▲ …) was on, it switches off so your order shows - click the column to sort again." },
    { id: "client-dropdown", title: "Show one client's tasks (or find any client)", tab: "dashboard", here: true,
      keys: "client dropdown pick client filter only one client several clients search client all clients workspace other clients",
      a: "On the Tasks card press ▾ Client: tick All, or one or more of your clients (every client you have open tasks for, any date). Type in its search box to find any other client in the workspace. The Tasks list shows your own tasks, so for a client you aren't on it says so - Explore tasks shows everyone's." },
    { id: "others-time", title: "A task someone else already tracked time on (handed over to you)", tab: "dashboard", here: true,
      keys: "handed over reassigned colleague teammate already tracked before me estimate left remaining others time tracking same task at the same time parallel two people",
      a: "The estimate is for the whole task, so time a teammate already tracked on it counts: start the timer and it goes on from there (15m of a 30m task shows 15m / 30m). Tracking now, the floating tracker and the taskbar app say \"15m tracked by others before you · 15m left\" (striped part of the bar). If someone is tracking the same task right now you get a notification and a red line (seen when your ClickUp role can list their time). Your own daily totals still count only your time." },
    { id: "three-months", title: "Plan three months (or any long stretch) at once", tab: "dashboard", here: true,
      keys: "3 months three months quarter plan quarterly next two months long range month headings",
      a: "In the Tasks card's ▾ Filter (or Explore's), tick Due › Custom date / range and pick the first and last day on the calendar (e.g. Oct 1 to Dec 31). With Split by week on, the list shows a heading per month with the weeks under it." },
    { id: "explore-filter", title: "Explore tasks: pick dates, status, priority (its own filter)", tab: "dashboard", here: true,
      keys: "explore tasks filter dates this month next month previous week custom range dates by start date status priority missing estimate incomplete deadline crossed teammate department load",
      a: "In Explore tasks press ▾ Filter: Due (today, this / next / previous week or month, or a custom date or range on the calendar), Dates by (due or start date), Due in the range only, Status and Priority (from the tasks loaded), and Refine (missing estimate, start or due date, incomplete, deadline crossed, start ≠ due). It is Explore's own - the Tasks card's filter, the popup and the badge don't change. Pick the Client and Department / People in the card and press Load tasks; once a list is shown, changing the filter updates it." },
    { id: "find-many", title: "Find many tasks at once by pasting their names (bulk search)", tab: "dashboard", here: true,
      keys: "find bulk search many tasks paste list names lines action items report client which done status clickup match explore filter export headings",
      a: "In Explore tasks, paste task names into Find these tasks - one per line, with or without bullets; headings like \"Technical\" are optional (a heading that is really a task's name is searched as a task). Press Load tasks: every task you can see in ClickUp is searched - any client, anyone's, open or closed - and the tasks found show as the list, like a filter, so ⤓ Export, the details and the rest work on them. Client, people, the tick boxes and (with \"Only within the dates above\") the dates narrow it only when set. Above the rows, Your list shows each line ✅ done / 🔄 in progress / ⏳ to do / ❓ not found; \"close match\" means check it, Not this one? picks another task, and Copy table / Copy for report copy it. The first search reads all your ClickUp tasks once (a few minutes, shown as it goes); after that only changes are read. The list and results stay after Hide/Show or a reload; Clear filters clears them." },
    { id: "plan-shown", title: "Plan all the tasks I'm looking at with AI (any filter)", tab: "dashboard", here: true,
      keys: "plan with ai all tasks shown filter calendar day picked range month week client search copy everything at once ai order wait",
      a: "Press ⋯ More › 🧭 Plan with AI at the top of the Tasks card (🧭 Plan in the popup): every task the list shows under the current filter - a day picked in the calendar, a range, a month, a client, Only me, your search - is copied with questions for any AI: the order, what can be done now or must wait, whether it fits the time, what to do together, the audit check and what to ask for. Related tasks come along." },
    { id: "day-plan", title: "Plan one day's tasks with AI", tab: "dashboard", here: true,
      keys: "plan day with ai order today monday which first fits the day schedule arrange",
      a: "In This week by day, press 🧭 Plan with AI on a day: its tasks (with subtasks, dependencies, comments, notes and each client's audit) are copied with questions - the order for the day, what must wait, whether it fits the day and what to move, what to do together. Paste it into any AI." },
    { id: "only-me", title: "Show only tasks assigned to just me (or only shared ones)", tab: "dashboard", here: true,
      keys: "only me alone solo single assignee shared others multi assignee co-assignee filter assigned to mine my own",
      a: "Tasks card › Filter › Assigned to: Only me shows the tasks you alone are assigned to; Shared with others shows the ones a teammate is on too. Untick both to see everything. This week by day has its own All · Only me · Shared switch, with totals for the tasks shown." },
    { id: "sort-columns", title: "Sort a task list by a column (and get my own order back)", tab: "dashboard", here: true,
      keys: "sort column heading client due time who task sort by client order lost my order arranged order back your order",
      a: "Click a heading above a task list (Task, Who, Client, Due, Time): that list only is sorted (click again for the other way, a third time for your order). ↺ Your order next to the headings puts it back at once. Your own arranged order (drag to reorder) is never changed by sorting, and a reload shows it again." },
    { id: "ai-proof", title: "Get the proof screenshot and closing comment for a task", tab: "dashboard", here: true,
      keys: "proof screenshot what to screenshot evidence closing comment close task comment copy for ai plan with ai how to prove done",
      a: "Use Copy for AI in the task's details (or Plan with AI for a day, a client or the Tasks list): the answer ends with Proof screenshot - the URL to open, where to look (the page, view-source and the text to find, DevTools, a tool such as Rich Results Test, or the dashboard screen) and what must be visible - and ClickUp comment, the short comment to post when you close the task." },
    { id: "related-ai", title: "Why does the AI brief list related or finished tasks?", tab: "clickup",
      keys: "related tasks finished closed complete dependency parent sibling mentioned id q-8 answer client already answered waiting pending wrong brief ai copy plan",
      a: "Copy for AI, Ask with and Plan with AI add each task's related tasks, finished ones included - dependencies, task links, parent, siblings, and tasks it mentions or that share its ID (Q-8, AP-20…) - with their status and last comments, and an Answer line for questions, so the AI sees an answer already given in a closed task. ClickUp setup › Tasks and clients › AI briefs look up related tasks: on/off, how many per task, and your own ID patterns. Per client: Clients › 🔗 Related tasks: on/off." },
    { id: "client-plan", title: "Plan all of a client's tasks with AI (what first, what must wait)", tab: "dashboard", here: true,
      keys: "plan all tasks client order first priority wait dependency blocked access audit duplicate overlap which task first claude chatgpt copy",
      a: "Group the dashboard (or popup) by client - tick clients in the Client filter - and press 🧭 Plan with AI on a client's heading: all its tasks there (with subtasks, dependencies, comments, notes and the audit for each) are copied with questions: what to do first, GO or WAIT for each task and what for, where a task differs from the audit, duplicates, and what to ask for before starting. The whole plan is always copied - paste it into any AI. With the ClickUp Tracker app it's also saved in the client's folder (📋 Copy short prompt gives Claude Code a one-line prompt that reads it from there). Pick tasks… plans only the tasks you tick." },
    { id: "client-folders", title: "Keep each client's files in their own folder", tab: "files",
      keys: "client folders folder location explorer finder open folder files saved where downloads change root documents",
      a: "Clients › Client folders (at the top): Change… picks the folder that holds your client folders (default Documents › Personal ClickUp Manager › Clients). A client's folder is found by its name, ignoring capitals and spaces, or made. Each client has 📂 Open folder and Use a different folder…, and 📂 In folder lists the files already there (Open, Show in folder) - the AI buttons read the documents in it, and + Add files saves into it, so nothing is kept twice. Show in folder and Copy for AI save into it too. Needs the ClickUp Tracker app (v0.3.4 or later) running." },
    { id: "desc", title: "Edit a task's description or attach files to it", tab: "dashboard", here: true,
      keys: "description edit write attach file link details",
      a: "Open the task's details and press ✎ Edit description. 📎 uploads a file and puts its link where your cursor is." },
    { id: "clientdesc", title: "Write a task's Client Description with AI", tab: "dashboard", here: true,
      keys: "client description ai write fill summary plain short simple report business owner",
      a: "Open the task's details, press ✎ Edit description, then ✨ Client Description: the AI writes one or two plain sentences from the Description. Check it, then Save. The same button is in the desktop tracker's task details (Ranky's ⏱ Task tab › Description): it opens the editor and fills it in." },
    { id: "estimate", title: "Change one task's time estimate", tab: "dashboard", here: true,
      keys: "estimate hours minutes time change edit",
      a: "Click the estimate in the task's row (the number after the /) and type the new one. For many tasks at once, use Bulk edit." },
    { id: "duedate", title: "Change or clear a task's due date", tab: "dashboard", here: true,
      keys: "due date deadline change move clear remove no due date reschedule push calendar holiday festival busy day",
      a: "Click the due date in the task's row (or + due if it has none). The extension's own calendar opens, so you can see the Nepali date, company holidays, work-from-home days, your reminders and how many tasks are already due on each day before you choose. Click a day to set it, or use Today, Tomorrow or No due date; Esc leaves the date as it was. The time of day on the task is kept, and it saves to ClickUp straight away." },
    { id: "wn-chips", title: "Audit tasks filled into What\u2019s Next get the tab\u2019s chips", tab: "whatsnext",
      keys: "whats next chips dropdown category status priority assignee send action audit fill plain text",
      a: "Fill writes Category, Priority, Status and Assignee in the tab\u2019s own chip spelling and puts the Send chip in Action, so the rows look like the ones made by hand. When a value isn\u2019t one of the tab\u2019s chips (for example a category the tab doesn\u2019t have), it is left as typed and listed in orange after the fill, so you can pick the right chip." },
    { id: "wn-unsent", title: "What’s Next tasks that aren’t in ClickUp yet", tab: "whatsnext",
      keys: "whats next not sent missing task not in clickup sheet row unsent warning missed",
      a: "When a task is in your What’s Next tab but was never sent to ClickUp, it can’t show in any list here. What’s Next › 📅 Is it planned? lists those rows in an amber box at the top: assigned to you, this week or the last four, not done. Each line names the client, the task, the week and the row, with Open row ↗. Send it from the tab (Send?) or ask whoever plans the week. ↻ checks again (it checks by itself every 30 minutes). The red number on What’s Next in the sidebar counts them, together with tasks that differ from the sheet and clients whose sheet has nothing for you next week; point at it to see which. Don’t count them this week, under the two boxes, leaves those clients out of the number until the next week." },
    { id: "wn-compare", title: "See exactly what differs between a task and its What’s Next row", tab: "dashboard",
      keys: "differs from whats next what is different compare sheet row mismatch highlight side by side update",
      a: "Open the task (click it). The What’s Next line says “⚠ Differs from What’s Next” when the row in the sheet doesn’t match. Click it: ClickUp and the sheet’s row show side by side for each part that differs, and the words that differ are highlighted, green = only in ClickUp, red = only in the sheet. Fix the wrong side: edit the task in ClickUp, or 📤 Update What’s Next to copy ClickUp’s version into the row. Spacing and how links are written (a link vs its bare address) never count as a difference." },
    { id: "slackpcm", title: "Ask from Slack: message yourself pcm tasks or pcm set reminder", tab: "slack",
      keys: "slack pcm command message yourself self dm remote phone tasks today reminder set reminder remind me leave early from slack",
      a: "In Slack, open the chat with yourself (your own name in Direct messages) and send a message starting with pcm, without a slash (Slack keeps /pcm for itself): pcm tasks (or pcm today, or your name) lists today\u2019s ClickUp tasks, then sends a second message with your wrap-up, the same text as the Wrap up the day page, ready to paste in #daily-task-update; pcm set reminder leave-early 4:20PM today adds a reminder (date: today, tomorrow, fri, 24 Dec); pcm reminders lists the next ones; pcm help shows the list. The extension answers in the same chat within a couple of minutes while Chrome is open, Slack is connected and Slack notifications are on. It works from your phone too." },
    { id: "slack-alldone", title: "Mark all Slack messages as done at once", tab: "slack",
      keys: "mark all done slack clear all messages waiting reply dismiss everything bulk done",
      a: "Open Slack (left menu). Pick the view (All open, Tagged you, DMs, @channel) and, if you like, a client or channel on the left or a search. Press ✓ Mark all done (N) next to the search box, then press it again (it turns green and says Sure?) to confirm. Every open message shown there moves to Done / answered; Back to open on one brings it back, or 🕘 at the top right. They're marked as read in Slack too." },
    { id: "complete-due", title: "Why did the due date change when I completed a task?", tab: "clickup",
      keys: "complete done tick due date changed moved completion day finished date auto complete tracker",
      a: "Completing a task sets its due date to the day you completed it, however it was completed: the ✓ tick, auto-complete, the taskbar tracker, Ranky or a bulk edit. So the due date always shows when the work was finished. Bulk edit’s Undo puts the old due date back." },
    { id: "complete-empty", title: "Why am I asked before completing a task?", tab: "clickup",
      keys: "complete done warning ask nothing to show description file comment completion note evidence turn off confirm",
      a: "When a task has no filled Description: \"…\" or File: \"…\" in its description and no comment, Complete (or the timer's Done) asks first, so work isn't closed without a note or a file. Press OK to complete it anyway, or Cancel and add one. Turn it off in ClickUp setup: untick \"Ask before completing a task with nothing to show for it\" (the taskbar timer follows it)." },
    { id: "copy-text", title: "Copy a task's description, a comment or a note", tab: "dashboard",
      keys: "copy clipboard description comment note my notes paste text formatting duplicate",
      a: "Open the task's details. The description has ⧉ Copy next to Edit description, every comment has ⧉ Copy on its name line, and each of My notes has ⧉ Copy next to Remind me. It keeps the formatting when you paste into Docs, Slack or an email." },
    { id: "day-off-due", title: "Tasks due on a weekend or a holiday", tab: "clickup",
      keys: "due date weekend saturday sunday holiday day off dashain tihar move due date reminder needs tidying non working day",
      a: "The daily needs-tidying reminder lists your open tasks due on a weekend (the days outside your working week, set in A week runs) or on a company holiday from the team calendar, today or in the next 30 days, so you can ask your senior to move the date (or move it yourself) before the work is missed. Turn it on or off in ClickUp setup with the daily summary's \"due on a day off\" tick box." },
    { id: "time-entries", title: "Fix or remove tracked time (timer left running, tracked by mistake)", tab: "dashboard",
      keys: "time entry entries tracked wrong mistake wrong task move to another task last week extra task forgot to stop left running all day overnight too much hours edit delete remove change shorten length duration start end fix time",
      a: "Open the task's details and press Fix or remove time (or click its tracked time in any list): your entries on the task are listed, and one longer than 8 hours is marked \u26A0 left running?. Edit: type what you really worked in the length box (e.g. 1h 30m) and the end time follows, or change the day, times or note. Remove takes the entry out of ClickUp, after asking. Tracked on the wrong task, for example last week's Extra Task: press Move and pick the right one (this week's Extra Task is offered first); the day and times stay the same. Fill in \"Why?\" to post the change and your reason as a comment on the task. Your totals update right after." },
    { id: "extra-name", title: "My Extra Task card doesn’t show on the Dashboard", tab: "dashboard",
      keys: "extra task card missing not showing dashboard name daily extra tracking weekly recurring",
      a: "The extension finds your Extra Task by its name in ClickUp. Any name with “Extra Task” in it works (Daily Extra Tasks, Weekly Extra Task - Sam), and so does one that starts with Extra Tracking or Extra Time Tracking (Daily Extra Tracking, Weekly Extra Tracking - Sam). It must be assigned to you and have a due date. Press Refresh on the Dashboard after renaming it." },
    { id: "extra-dates", title: "My Extra Task has the wrong dates", tab: "dashboard",
      keys: "extra task dates wrong monday friday fix dates recurring repeat week start due",
      a: "When your Extra Task isn't Monday to Friday of one week, a notice offers Fix dates and the dashboard's Extra task line shows ⚠ Fix dates - one click sets Monday to Friday of the week it's for. A weekly one is set right by itself, with a notice (ClickUp setup › Extra Task › Look after my weekly Extra Task). Its repeat rule in ClickUp should be: every 1 week on Friday, on status change Complete, Sync recurrence to due date." },
    { id: "inbuilt-tracking", title: "Track time when ClickUp won't (Free plan limit) - Built-in tracking", tab: "builtin",
      keys: "built-in builtin inbuilt in-built own local timer tracking free plan limit exceeded used up clickup refuses timer manual entry time tracked send to clickup export csv overlap backup folder drive restore reinstall",
      a: "Options › Built-in tracking › Track time in the extension: When ClickUp refuses the timer (or Always). Start timers as usual: the extension times the task itself and it shows as Tracking now everywhere. Stopped timers and + Add missed time are kept in the extension and count in your totals and each task's Time tracked. The tab lists your tasks like the dashboard (By task): a click opens a task's details to change its description, estimate and tracked time (Time tab); under each task + Add time, Entries and Send to ClickUp. Every entry shows them all by day: add, edit or delete entries, filter, see overlaps, export a CSV, then pick entries and press Send to ClickUp when ClickUp takes time again - nothing is sent by itself. They're saved in this Chrome, in the extension's own folder (choose it once on the update page; a reinstall from the same folder restores them) and in Google Drive when signed in." },
    { id: "slack-holidays", title: "Holidays announced in Slack, in my calendar", tab: "clickup", el: "#cuHolidayHeadsUp",
      keys: "slack holiday possible holiday confirmed new year day off office closed half day announcement channel calendar automatic finish tasks by thursday not a holiday remove",
      a: "With Slack connected, a day off or half day announced with @channel, @here or @everyone in one of the office's own channels goes into your calendar by itself (click the date at the top). If it isn't certain yet, for example only if the work is finished by Thursday, it shows as Possible holiday and stays a normal working day. You get one notice with your tasks that are still open, then one each working day until that day. A later message that confirms it makes it a holiday, and one that cancels it takes it off. Wrong? Press Not a holiday under it in the calendar. Channels of the businesses you work for are never used." },
    { id: "holiday-heads-up", title: "Heads-up before an office holiday", tab: "clickup",
      keys: "holiday heads up reminder before dashain tihar office closed tasks due move dates notice",
      a: "From 2 PM on the last working day before an office holiday, a notice lists your tasks due while the office is closed so you can move them in time (or says nothing is due). Turn it off in ClickUp setup: Heads-up the working day before an office holiday." },
    { id: "export", title: "Export tasks or make a client report", tab: "dashboard",
      keys: "client workbook rows tasks sheet department on-page technical development category preview columns week by week weekly blocks formatted wrap work file choose pick select untick exclude leave out skip some tasks checkbox export csv excel report download client report weekly work report plain language client ready sheet doc link links link 1 link columns empty columns useless columns five columns plain export task info",
      a: "For rows to paste into the client workbook (Date, Task, Task Info, Category, Assignee, Status, Work File, Task Description, Due Date, Priority - week by week), filter the list (client, this month…), open ⋯ More › Export, tick Client workbook rows, untick the departments you don't want (e.g. keep only Technical; remembered per client), check the preview and choose Google Sheets or Excel - every sheet export comes out in Lexend, wrapped, with a blue header (white bold text) and clickable links. Each week's label is on its first row with a blank row between weeks; a subtask's row shows its task in Task and itself in Task Info. Untick Client work report so the built-in AI isn't used. With nothing ticked at all you get the team's sheet: Date (Range), Task, Task Info, Category, Status and Work File, week by week. Work File holds Description: \"...\" and File: \"...\" - the task's own File: text, or your latest comment on the task when that is empty, so the proof screenshots you left in a comment end up there. Links stay clickable in Excel, Google Sheets and Drive. To leave some tasks out, open Export: each task in the list gets a tick box before its ▶ - untick the ones to leave out (All / None in the menu); their subtasks go with them, and they stay unticked next time. On the Dashboard, the Tasks card has Export. For a report you can send a client, filter the list (client, due this week, and so on), tick Client work report, pick the client and the AI, then choose a format (Markdown, CSV, Excel, Google Sheets or Docs). Done tasks are written as done, the rest as planned work; read it before sending." },
    { id: "filter", title: "Filter tasks by client, due next week and more", tab: "dashboard", here: true,
      keys: "filter client due next week this week previous week this month next month previous month last month start date both custom range show only hide",
      a: "Press Filter above the task list and tick what you want. Due: nothing ticked shows today; or This week, Next week, Previous week, This month, Next month, Previous month or a Custom range. Dates by picks which date counts - the due date, the start date, or both. Ranges are only loaded from ClickUp when you tick them." },
    { id: "sort", title: "Sort the task list by name, assignee, client, due date or time", tab: "dashboard", here: true,
      keys: "sort order arrange ascending descending column header client due date assignee count how many tasks",
      a: "Click a label above the task list (Task, Assignee, Client, Due, Time): once for A to Z / earliest / smallest first, again for the other way, a third time for the normal order. The number next to Task is how many tasks are in the list." },
    { id: "breakdown", title: "See which tasks make up the estimated or tracked time", tab: "dashboard", here: true,
      keys: "why tracked different estimate difference breakdown which tasks missing time explain numbers where did time go unknown task tracked not due today gap 1h missing task",
      a: "Click the Estimated or Tracked number on the Today card: it lists the tasks behind it and explains the difference (time on tasks not due in these dates, over the estimate, no estimate, nothing tracked yet). Time you tracked today on a task that isn't due today is listed by name (tracked, not due today); if anything is still unaccounted for, the panel looks it up in your ClickUp time entries for today and names those tasks under the table." },
    { id: "sitenetwork", title: "A site shows down for me but opens fine for others", tab: "sites", card: "Current status",
      keys: "site down only for me opens on other wifi 403 forbidden blocked network office ip firewall blocked my ip works on mobile data site monitor false alarm",
      a: "When a site doesn't open from your computer, Site monitor asks the team hub to load it from Google's servers before calling it down. If it opens from there, the row says Up with a note that it doesn't open on this network, and no down alert is sent: the site's firewall or security plugin is most likely blocking your office's IP. Ask whoever manages the site to allow that IP. (This needs the team hub to be updated to the latest version.)" },
    { id: "trktoday", title: "See how much of the tracked time is from today", tab: "dashboard", here: true,
      keys: "today tracked today only cumulative all time how much tracked today bar chip share of bar daily total earlier days per task task row pill tracking now floating tracker float pip window bar colour color lighter band multiple days several days extra task recurring task confusing total",
      a: "When your filter reaches further than today (This week, a month, a custom range, or Deadline crossed, which counts all the time ever tracked on those tasks), the Tracked Time bar says how much of that total is from today: a small \"31m today\" chip sits next to the label, and the light part at the start of the bar is today's share. The darker part is the rest of the filter. On Due today there is no chip, because that bar is already today only. Each task says the same thing on its own: a task you have worked on across more than one day shows a \"31m today\" pill beside its tracked total - in \"Tracking now\", on the task row and in the floating tracker, on the Options page, in the popup and in the side panel - so the bigger figure is plainly everything ever tracked on that task rather than today's. The floating tracker's own bar shows it too: the lighter band at the start of the fill is today's share of that task's tracked time, and pointing at it says it in words (\"Today 1h 2m of 6h 50m on this task\"). A task you started and finished today has nothing to tell apart, so it gets no pill and no band." },
    { id: "chartday", title: "See one day's tasks from the weekly chart", tab: "dashboard",
      keys: "chart bar graph day monday click tasks completed that day",
      a: "On the dashboard, click a day in the This week chart: the Tasks card below lists that day's tasks. Use Back to my filter to return." },
    { id: "departments", title: "Pick a department (team) of people", tab: "clickup", card: "Department Creator",
      keys: "department departments team teams group groups dev offpage onpage technical clickup teams pick people explore filter",
      a: "Departments are your workspace's Teams from ClickUp (ClickUp › Settings › Teams) - pick one in Explore tasks, Bulk edit or the Admin pickers to get everyone in it. They're read from ClickUp every few hours; change a team in ClickUp itself. You can still make your own in ClickUp setup › Connection › Department Creator (choosing a ClickUp team there and saving makes your own copy)." },
    { id: "handovertask", title: "Hand a task over to someone else (one owner per task)", tab: "insights", card: "Health",
      keys: "hand over handover handed over one owner per task remove myself take me off shared with others old client previous assignee transfer reassign watcher",
      a: "Two ways. On any task: click its people (the avatars) and press ⇄ next to the person who keeps it, then ⇄ again - they stay on, a comment tags them (\u201CHanded over to @Name\u201D, so the history is in ClickUp) and you come off. For many at once: Insights › Health › Shared with others lists every open task someone else is on with you; press Hand over on a row, or narrow the list with the client filter or search and press Hand over all shown (tasks with several other people are skipped - pick who keeps each one on its row)." },
    { id: "pet", title: "Ranky, the RankMeTop pet (nudges, chat, ask how to, hide it)", tab: "general", card: "Ranky",
      keys: "pet ranky mascot bot chatbot chat assistant ai built-in ai how is my day what next next meeting animated character reminder nudge chat ask hide pet turn off pet show pet bottom corner sidebar avatar change pet look cat dog dragon bunny drag drag around pick up play resize bigger chat size corner",
      a: "Ranky sits at the bottom of the sidebar. Its bubble shows the most urgent nudge: a meeting in the next 15 minutes (Google Calendar connected), Slack messages waiting for your reply, overdue tasks, no timer running in work hours, or a timer still running after 5 PM; the red number counts them. Click the bubble to go there, or × to quiet that nudge for 2 hours. Click Ranky to chat: the buttons How's my day?, What should I do next? and Next meeting? answer at once from your tasks, timer and meetings (overdue work comes first). Type any other question (\"how do I change due dates?\") and Chrome's built-in AI answers in a sentence or two from your day and the How-to list, with an Open button that takes you there; it runs on this computer only, so your tasks never leave it. Without the built-in AI it shows the closest how-tos instead, and Search opens the full search. Its face follows your day (worried with overdue work, sleepy after 5 PM) and it celebrates when you finish a task. Whenever you search (Ctrl K, the search bar or asking Ranky), a big Ranky looks it up beside the search box.  Its colours follow your palette and dark mode, and with Task weather on it dresses for the weather. Drag Ranky anywhere to play with it (it flies back home), and drag the chat's top-right corner to make it bigger. Hide it with Hide the pet on its card, or General › Ranky › Show Ranky." },
    { id: "clientreports", title: "See the monthly client reports and weekly reporting, tick them off and read a report", tab: "files/reports", to: "#clReportCard",
      keys: "report reports monthly report client report weekly reporting sheet forwarded reviewed tick untick edit status on-page off-page technical report docs view read open google doc history undo who changed note internal paused no report needed share sheet link august september october november",
      a: "Clients › Reports shows the team's report sheet; an admin pastes its link once (Share it with the team) and everyone sees it. Each tab of the sheet (every month and Weekly Reporting) is a tab here. Click a tick to tick or untick it, or click a status or text cell to change it: it is written to the sheet with your name, and History lists every change made from the extension (who, when, before and after) with Undo. '+ note' next to a client marks it Internal or Paused (no report needed, left out of the counts) or adds a note the whole team sees. The chips count the reports, the ones with no report link, not reviewed and not forwarded; click one to show only those. View reads a report right here (‹ › or the arrow keys move between reports, Esc closes); ↗ opens it in Google Docs." },
    { id: "rankyslack", title: "Let Ranky watch Slack: what did I miss, heads-ups while I work, docs shared", tab: "general",
      keys: "ranky pet bot slack watch missed catch up important messages heads up warn warning hold halt pause stop client channel team channel dm docs reports shared summary brain helper",
      a: "Ranky reads your DMs, your team's channels and your client channels (General › Ranky › Ranky watches Slack, on by default, on this computer only). Click Ranky and press 'What did I miss on Slack?' for the important messages since you last asked, or 'Docs shared on Slack' for the reports and files shared there. While your timer runs, a new important message about that task's client pops up as a heads-up, and starting a task whose client was told to hold or wait in the last 3 days warns you first. A clear 'stop all work' message pauses the client (General › AI and work › Paused clients)." },
    { id: "slackfollow", title: "Follow a Slack message so Ranky keeps notes on its updates", tab: "slack", to: ".sk-a[data-do=follow]",
      keys: "follow following keep notes track updates slack message meeting announcement thread replies remind forget ranky notes unfollow",
      a: "Slack tab: press 🐾 Follow on a message (a meeting plan, a client request, an announcement). Every 10 minutes Ranky reads its thread replies and new messages in the same channel about the same thing, keeps them as notes under the message (🐾 Ranky's notes) and sends a notification for each update. Ranky's bubble says how many updates you haven't seen; click it, or ask Ranky 'What's new on what I follow?'. Press 🐾 Following to stop. Up to 15 messages at a time: the Following view on the left shows them all, also ones that have left the other lists. At 15, stop one there first." },
    { id: "navmoved", title: "Where Bulk edit, Help & issues, Insights and Teams went", tab: "general",
      keys: "bulk edit missing gone moved where help issues guide insights teams monitor sidebar find page",
      a: "Bulk edit is inside General: open General in the sidebar and pick the Bulk edit tab at its top. Guide and Help & issues are one sidebar item, Guide & Help, with a tab for each at its top. Insights and Teams are in the sidebar's Monitor group." },
    { id: "rankyvoice", title: "Talk to Ranky with your voice, and hear its answers", tab: "general",
      keys: "ranky voice speak talk microphone mic dictate read aloud out loud hear sound speech",
      a: "Open Ranky's chat (click Ranky). Press the microphone next to Send and speak: your question is typed and sent for you (the first time, allow the microphone). Press Voice off at the bottom of the chat (desktop Ranky: the speaker at the top of its chat) to make Ranky read its answers out loud. Pick the voice, its pitch and speed, and press Test, in General › Ranky › Ranky talks. Under Browse all voices, play each voice and press Use on the one you like; the Style buttons (Bright, Tiny robot, Friendly, Calm) set pitch and speed in one go. On the desktop Ranky, the microphone opens a small 'Ranky is listening' window in Chrome: speak, and your question goes to Ranky's chat (the first time, allow the microphone there)." },
    { id: "rankygenie", title: "Let Ranky out of the taskbar tracker (and call it back)", tab: "general",
      keys: "ranky desktop tracker strip face genie out back in show hide taskbar bot chat",
      a: "On the ClickUp Tracker's strip, the round face on the left is Ranky. Click it: Ranky pops out onto the desktop (the same as General › Ranky › Show Ranky on the desktop). Click the face again and Ranky goes back into the strip. Its eyes show how the running task is going, and it takes your palette colour." },
    { id: "ownai", title: "Use my own AI key (NVIDIA, OpenRouter, Groq, OpenAI, OpenCode) instead of Chrome's built-in AI", tab: "general",
      keys: "ai api key own model multiple several accounts switch account nvidia openrouter groq openai chatgpt gpt opencode zen llm kimi llama mistral gemini built-in provider better smarter",
      a: "General › AI and work › AI: pick 'My own AI key', choose the provider (or Other with its OpenAI-style address), paste your API key, press Load models, then ✨ Pick for me (or click a model box to pick from the list; typing narrows it; models that cost money are listed only when that account has credit): Everyday (fast: Ranky's chat, notices), Writing (smarter: Descriptions, What's Next, Ask AI) and Pictures (Ask AI with screenshots). An empty Writing box uses the Everyday model, an empty Pictures box the Writing one; the box says which. Save, then ▶ Test shows each model's answer time. If the writing or picture model fails, the Everyday model answers. OpenCode Zen needs an API key with credit from opencode.ai (its free models and the Go plan are for coding apps, so they aren't offered here). OpenAI needs an API key with credit from platform.openai.com; a ChatGPT subscription doesn't include it. The key stays on this computer (not synced, not in backups). Forgot a key? Pick its provider and press Copy (or Show) next to it. Several accounts of one provider: Account › + Add another key, paste it, give it a name and Save; pick a name there to switch to it, Forget removes it. When the account in use runs out of credit or its key is refused, a notification tells you (at most once a day); click it to come here. Save a key for a second provider too and it becomes the backup: the provider you save last is in use, and when it fails or runs out of credit the other one answers, then Chrome's built-in AI." },
    { id: "rankynotify", title: "Let the desktop Ranky bring my notifications (no pop-ups)", tab: "general",
      keys: "ranky desktop notifications popups pop-ups instead bubble speak say out loud estimate wrap up angry",
      a: "General › Ranky › Desktop Ranky brings my notifications (also in the desktop Ranky's right-click menu). While Ranky is on the desktop and the ClickUp Tracker is running, notifications show in Ranky's bubble instead of Chrome pop-ups; click the bubble to open the task. Reminders come in Ranky's bubble too and stay there with Snooze 10 min and Done. Each one comes once: from Ranky or as a pop-up, never both (when the Tracker is closed or Ranky is hidden, pop-ups take over). Untick this to get only pop-ups; turning notifications off (the bell) turns Ranky's off too. With Ranky talks and '… and says the notifications' on, it says them out loud. Pop-ups with other buttons stay pop-ups. With more than one screen, Ranky comes to the screen your mouse is on for a notice and goes back to its place once you've seen it; that is off unless you tick 'Come to my screen for notices' in Ranky's right-click menu. While a task runs past its estimate the desktop Ranky gets crosser (glow, then steam) and its reminders to wrap up get firmer." },
    { id: "rankycalm", title: "Light Ranky: plain and easy on slow computers (no animations)", tab: "general",
      keys: "slow lag laggy hang heavy ram memory cpu low end computer ranky light lite calm quiet still idle stop waving greeting hello tricks moving animation distracting slow computer cpu ram memory low end performance plain simple",
      a: "General › Ranky › Light Ranky. One click: the Ranky in the extension stays still, with no animations, hello, waving or tricks on its own, so it uses less CPU. The desktop Ranky keeps moving; it has its own Light Ranky tick in its right-click menu. Chat, tasks, commands, reminders and notices work the same, and you can still play with it." },
    { id: "rankybounce", title: "Stop the desktop Ranky bouncing (or let it bounce)", tab: "general",
      keys: "ranky bounce bouncing hop jump up down moving still desktop bot stop untick right click",
      a: "Right-click the desktop Ranky › Bounce (ClickUp Tracker 0.6.7 and newer). It starts unticked: Ranky stands still, but still reacts to notices, plays its Moves and can be dragged. Light Ranky stops every animation." },
    { id: "navfold", title: "Fold the sidebar groups (Work, Monitor, Settings, Help)", tab: "dashboard",
      keys: "sidebar menu groups fold collapse dropdown hide pages work monitor settings help shorter nav navigation",
      a: "Click a heading in the sidebar (Work, Monitor, Settings or Help) to fold its pages away, and again to open them. It's remembered, and the page you're on always stays in sight. Insights and Teams sit under Monitor." },
    { id: "slackviews", title: "Filter Slack messages by view, client or channel", tab: "slack",
      keys: "slack filter views tagged dms channel pinned following done client channels left column sidebar counts",
      a: "Slack tab: the left column has the views (All open, Tagged you, DMs, @channel / @here, Pinned, Following, Done / answered) and, under Clients or Channels, each one with how many messages it has. Click one to show just those; search messages above the list." },
    { id: "rankychats", title: "Keep or reopen a chat with Ranky, or open it full screen", tab: "general",
      keys: "ranky chat save saved chats history keep reopen old conversation new chat full screen fullscreen bigger expand esc back",
      a: "Click Ranky. The chat stays when you reload. At the top of its card: ＋ starts a new chat, ☆ saves this one (★ = saved; press again to save what's new in it), 🗂 lists your saved chats (click one to open it and carry on, × deletes it), ⤢ opens the chat full screen. Esc steps back: from the saved list to the chat, from full screen to the small card, then closes it." },
    { id: "rankytask", title: "Ask Ranky about a task, or to stop the timer or follow a Slack message", tab: "dashboard",
      keys: "ranky ask task about explain summary steps finish complete comment write what to comment dependencies depends blocked waiting subtasks parent stop timer follow message keep notes from",
      a: "Click Ranky and ask in plain words. About a task (the one open in its panel, the one your timer is on, or one you name): 'what is this task about?', 'how do I finish it?', 'what comment can I leave?', 'what does it depend on?' - it reads the task's description, subtasks and comments (the first three need Chrome's built-in AI; dependencies don't). It can also do things: 'stop the timer', 'keep notes of the message from Sam' (follows it like 🐾 Follow in the Slack tab)." },
    { id: "rankycmds", title: "Tell Ranky to do things (by voice or typing): start, complete, remind, open, search", tab: "general",
      keys: "ranky command voice do start task next task complete finish mark done stop timer remind me reminder open search google youtube website tab yes no switch hands-free",
      a: "Say it after \"Hi Ranky\", or type it in Ranky's chat (sidebar or desktop): \"start my next task\", \"start\" and a few words of a task's name, \"stop the timer\", \"complete the schema task\" or \"mark it as done\", \"remind me at 3 PM to call the office\" (or \"in 20 minutes\"), \"open YouTube\" / \"open the Slack tab\" / \"open\" and a task's name, \"search Google for ...\". Completing a task, or switching away from a running one, asks first: answer yes or no. Anything else is answered like a question." },
    { id: "rankymoves", title: "Ranky's moods and each look's special move", tab: "general",
      keys: "ranky mood face emotion happy sad angry anxious tired relax reaction notification special move kunai fireball sword slash spell power up arrow cutlass double-click triple-click katana bow weapon play",
      a: "Ranky's face follows your day and reacts to news for a few minutes: surprised at a reminder, anxious when a site is down or tasks are overdue, angry over the estimate, sad when something failed, a party when a task is done, relaxed at your target, tired after 5 PM. The sidebar and the desktop Ranky show the same face. Each look has its own special move (kunai, fireball, arrow, sword slash, cutlass, spell, power-up): it plays every time you triple-click Ranky (or right-click the desktop Ranky > Play > Special move), when you finish a task, and now and then by itself." },
    { id: "hiranky", title: "Talk to Ranky hands-free: say \"Hi Ranky\" (and speak Nepali to it)", tab: "general",
      keys: "hi ranky hey ranky hands free voice wake word siri talk speak conversation microphone mic in use chrome turn off privacy listen nepali hindi language ranky's language",
      a: "General > Ranky > Ranky talks: tick Hi Ranky (hands-free) and allow the microphone once. The microphone stays on as long as it is ticked (your computer shows Chrome using it); untick it to turn the microphone off. It applies to this computer only. Then, while Chrome is open, say \"Hi Ranky\" and your question (or pause after Hi Ranky, then ask). Ranky answers out loud and in the desktop Ranky's bubble, then listens a few seconds for a follow-up without Hi Ranky; say \"Bye Ranky\" or stay quiet to end. To speak Nepali (or Hindi), pick it in Ranky's language; Ranky answers in that language, read by a Nepali or Hindi voice if your computer has one. Listening for Hi Ranky happens on your computer only; if Chrome can't do that, Hi Ranky stays off." },
    { id: "rankyfiles", title: "Ask Ranky anything and attach pictures, screenshots or files", tab: "general",
      keys: "ranky nepali language hindi reply in my language ask anything chat attach file picture image screenshot paste ctrl v drop csv txt json html general question seo code ai bot",
      a: "Open Ranky's chat (the sidebar Ranky or the desktop Ranky) and ask anything: your day and tasks, how to do something in the extension, or anything else (SEO, websites, writing, code, general questions). Press the paperclip to attach pictures or text files (txt, csv, md, json, html, code), paste a screenshot with Ctrl+V, or drop files on the chat; up to 4 at a time. Pictures need an AI that can see them: Chrome's built-in AI, or your own AI key with a Pictures model (General > AI and work > AI). For a PDF or Word file, paste its text. Ranky replies in the language you write in (Nepali too), best with your own AI key." },
    { id: "rankylogo", title: "Remove the RankMeTop logo from Ranky", tab: "general",
      keys: "ranky logo rankmetop chest remove hide plain brand badge desktop tracker",
      a: "General > Ranky: untick RankMeTop logo on Ranky. The logo on Ranky's chest goes away in the sidebar and on the desktop Ranky; tick it again to bring it back." },
    { id: "rankyonly", title: "Show or hide the taskbar tracker strip (Ranky only is the default) and change Ranky's size", tab: "general",
      keys: "ranky only hide taskbar strip tracker hidden taskbar thin mac linux menu bar timer under ranky task tab new task tab chat tabs size bigger smaller small large resize",
      a: "Ranky only is on by default on Windows, Mac and Linux: the ClickUp Tracker strip stays hidden (until Ranky can show, for example right after installing before the extension is linked). To see the taskbar strip too, right-click Ranky or the tracker's tray icon and tick Show taskbar tracker, or untick Ranky only in General > Ranky. With Ranky only, the timer shows under Ranky: amber near the estimate, red past it; hover it for Stop and Done, click it to open the task. Ranky's window has three tabs at the top: Chat, Task (the task's description, comments, dates, estimate, Stop / Complete; the next tasks when no timer runs) and New task (with the Client Description / Pre Description / Pre File / Description / File format ready to fill). To change Ranky's size, right-click Ranky > Size: Small, Normal, Large or Extra large. Hiding Ranky brings the strip back." },
    { id: "rankydesk", title: "Put Ranky on the desktop (outside the browser)", tab: "general",
      keys: "ranky pet desktop screen float floating outside browser drag anywhere always on top taskbar tracker app show hide unhide look costume chat ask hover trick jump wave dance",
      a: "Install and open the ClickUp Tracker app (0.5.5 or newer), then General > Ranky: tick Show Ranky on the desktop - or tick Show Ranky on the desktop in the tracker's tray menu. Ranky appears on your screen, always on top. Drag it anywhere (it remembers the place), click it for today's tracked time, right-click for Open dashboard, Look (its costume), Play (jump, wave, dance) and Hide Ranky. Double-click it for a trick. Click it to chat (the task you're tracking shows at the top, with its time; click anywhere else to close it): ask about your day or how to do something - Chrome keeps answering with its built-in AI, so Chrome must be open. Show / hide and the look stay the same in the extension and the tracker." },
    { id: "rankychatdel", title: "Delete Ranky's chat history", tab: "general",
      keys: "ranky pet bot chat history delete clear remove erase wipe conversation saved chats",
      a: "Click Ranky. 🗑 at the top of the chat deletes the chat you're in (and its saved copy, if it was saved). To delete saved chats: 🗂 Saved chats › × next to a chat, or Delete all." },
    { id: "teamfiles", title: "See which team, person and task has no File link", tab: "insights/teams", to: "[data-drill=files]",
      keys: "teams file link missing finished tasks without file closed who missed which client task late still open last week",
      a: "Insights › Teams: File link missing on each team's card counts the finished tasks whose File: line has no link, with who has the most. Click it for the list by person: each task with its client, when it was due and when it was done; click the name to open it in ClickUp. Search, client and person filters are above it. Late, still open next to it opens the same way: a task is late when the Friday of its due week is over, so on This week it counts last week's tasks that are still open." },
    { id: "teamsevery", title: "Choose how often the Teams numbers update", tab: "insights/teams",
      keys: "teams refresh update every minutes automatic auto interval 2 min 10 min 1 hour often rate limit clickup requests stale old numbers",
      a: "Teams › Update every, next to \"Updated … ago\": Auto, 2 min, 10 min or 1 hour. It works while the Teams tab is open on your screen. Auto is the default: every 10 minutes, and less often (up to an hour) when reading takes long, so ClickUp's request limit is left for your own work. ↻ Refresh reads at once whatever you picked: it says Refreshing… while it works and ✓ Updated when it is done. A refresh reads only the tasks that changed since the last one, so it takes seconds; everything is read again in the background every 6 hours. If ClickUp doesn't answer it says so and tries again in 2 minutes." },
    { id: "teamsgroups", title: "Why a team counts more people than its list (ClickUp groups)", tab: "insights",
      keys: "team count missing tasks clickup group user group notice period helper not counted branding marketing fewer tasks",
      a: "Insights › Teams adds the people in the ClickUp user group with the team's name (Team C; Global = Global pool) to that team, so you don't have to add them by hand. Tasks done only by people in a ClickUp group that is no team (for example a branding group) are left out as Not counted; every other task in a team's client lists counts for that team, whoever has it (guests and people on notice too), even when ClickUp doesn't share its groups. To change who is in a team, change the group in ClickUp (Settings › Teams) or the team list here." },
    { id: "teamsactive", title: "See who is active now on a team (green dot)", tab: "insights/teams",
      keys: "active now online offline green dot grey circle status presence who is working available last seen last active clickup slack teammate people",
      a: "Teams shows a dot on each person's picture. Green = active now, grey = not now, no dot = nothing is known about them. Hover over the picture to see where: ClickUp first, then Slack (when you connected it), then this extension, or when they were last there. It is read again about every 2 minutes while Teams is open." },
    { id: "teamsroles", title: "Say who does On-Page, Off-Page, Technical, Content and Design in each team", tab: "insights/teams",
      keys: "role roles department who does assignee assign automatically team member on-page off-page local technical developer content design division nobody",
      a: "Insights › Teams › ✎ Edit teams: under a team's people, pick one person at each role in Who does, then Save teams. What's Next › Left in files then fills the Assignee: it finds the team that has the client and takes the person with the item's role. If that team has nobody, a team without projects (such as Global) helps out; nobody for Developer means the Technical person. The role then shows on the person's card, the team cards and the People ranking. Quicker: 📋 Paste a list with lines like Roles A: On-Page = Ann Lee, Content = Bo Park. Only Roles lines keep your teams as they are. Under Everyone else, give the others a role to show (Strategist too); tasks still go to the person picked above. In a pasted list, name the role twice: the first person gets the tasks. For everyone to get them, a team hub admin saves it, with the newest team hub script." },
    { id: "teamsclient", title: "Move a client to another team, or hide a client that stopped", tab: "insights/teams",
      keys: "team transfer client project hand over move change team drag another team hide remove discontinued stopped paused client from team card",
      a: "Insights › Teams › Side by side: drag the client under Projects onto another team's card. It saves at once, for everyone if you're a team hub admin. A client with nothing due is behind 'with no tasks': click that first. Without dragging: ✎ Edit teams, press × on the client in one team, type it in + project on the other, then Save teams. A client that stopped: pause it in Admin › Clients › Paused clients; it leaves the Teams cards for everyone and comes back to the same team when you press Resume." },
    { id: "teamsdrag", title: "Move a person to another team (drag and drop)", tab: "insights",
      keys: "team move person drag drop change team shift member left company notice period leave remove from team not on this team",
      a: "Insights › Teams, open a team's People and drag a person's row: onto another team's people to move them there, or onto Not on this team to take them off that team (left the company or on notice). It saves at once, for everyone if you're a team hub admin. Dragging them back onto a team puts them on again." },
    { id: "rankyhair", title: "Change Ranky's look", tab: "general",
      keys: "ranky pet bot theme themes rotate rotation switch turns take turns every minutes set series change look style skin appearance anime character characters pose poses sheet zip pin pinned favourite favorite star bulk group men women own my own picture image svg import upload custom search drag speed profile saved list lists new empty list export import share file team looks get team mark marks move moves interval fade eyes mood moods emotion face happy sad angry tired annoyed anxious relax",
      a: "Click Ranky, then 🎨 at the top of its chat: pick a look - plain Ranky, or ＋ My own: add as many of your pictures as you like or SVG code, or Split a sheet of looks (one picture with many looks, best on a flat green background: each is cut out, tick the ones to add; under each look, Move picks its special move: Power up, Jump, Energy ball, Orbit or Sparks); a sheet that lists its own looks (names, groups and moves saved inside the PNG, 4 poses a row) adds each row as one named look under its group heading, and its move plays the row's poses with the move's words, on the desktop Ranky too; at the top of your looks choose Stay on one look (click a look, Ranky keeps it) or Change through my day (tick In my day on the looks to use, in order; Ranky steps from the first to the last as your tracked time reaches the day's target). Your own looks blink, look around and do Ranky's moves. To remove them: ✕ Remove next to Mine (click twice), or ✕ under one look in ＋ My own. It keeps that look all day, on the desktop Ranky too. You can pick several sheets at once, or a .zip of them, in Split a sheet of looks. With Drive Sync signed in, your looks are saved to Drive and come back on a new computer or after a reinstall. Click a look to preview its moves. To have Ranky switch looks: mark them with Ctrl+click, by dragging across several, or with Mark a group (a set, men, women or pinned). Marked looks get a gold number showing the order Ranky switches in (◀ moves one earlier). Tick Use this set on a set's heading to mark all of its looks at once. Start a new list with + New empty list (clears all marks; mark the looks you want, then Save), or Save marks as a new list; a chosen list can be changed with Save changes, and switch between them in Saved lists. On the desktop Ranky, right-click > Look lists pinned looks first, then every look in a menu per set. Move speed sets how fast a look goes through its pictures; Play Moves can run them non-stop or every 30 sec to 60 min, in any mode. Then choose Take turns (after each Move, or every 30 sec to 60 min) or Through my day (as your tracked time grows); a plain click wears one look. Search your looks with the box above them. To share your looks: Export my looks (in ＋ My own) saves every look and saved list in one file; others press Import looks and pick it - only looks they don't have yet are added. If your admin shares looks with the team, press Get team looks in ＋ My own to add them. A sheet without names is grouped under its file name. Moves (same panel): play them every 5-60 minutes on their own, and on or off when a task is done or passes its estimate. Click ☆ on a look to pin it: pinned looks sit at the top of the card and in the desktop Ranky's Look menu; Ctrl+click pinned ones to have Ranky take turns through them." },
    { id: "lookprompt", title: "Make a prompt for new Ranky looks", tab: "general",
      keys: "ranky looks avatars prompt make create generate character characters sheet image ai arena series anime new looks",
      a: "Click Ranky, the palette icon (Change my look), ＋ My own, open Make a look prompt. Type the series name and the characters, one per line, then Make prompt: your AI (General › AI and work › AI, or Chrome's built-in AI) looks up each character's hair, eyes, outfit and 4 poses and writes one sheet prompt per 3 characters. Check the details, press Copy, paste it into your image AI, then add the picture with Split a sheet of looks: pick that sheet in Cut as first, and each row becomes one named look with its 4 poses as its Move (the picture needs the plain green background the prompt asks for)." },
    { id: "renamelist", title: "Rename a saved look list", tab: "general",
      keys: "ranky saved list rename name profile looks list change name",
      a: "Click Ranky, the palette icon (Change my look). Pick the list in Saved lists, press Rename, type the new name and press Save." },
    { id: "rankycome", title: "Desktop Ranky comes to my screen for notices", tab: "general",
      keys: "desktop ranky notice reminder come screen corner bottom right focus move taskbar tracker",
      a: "With ClickUp Tracker 0.6.3 or newer, the desktop Ranky comes to the bottom-right corner of the screen you are using for a notice or reminder, then goes back once you have dealt with it. When it is already on that screen it stays where it is (Tracker 0.6.5 or newer). Drag it while the notice shows and it stays where you put it (Tracker 0.6.5 or newer). Turn it off: right-click the desktop Ranky, untick Come to my screen for notices." },
    { id: "onepose", title: "Keep a look on one pose (no Move)", tab: "general",
      keys: "ranky look pose poses one pose only stay single picture idle no move theme",
      a: "Click Ranky, the palette icon (Change my look). Under a look with 4 poses (the small menu under its picture), change Poses: all 4 to Pose: 1, 2, 3 or 4 only: Ranky then wears just that picture, in the extension and on the desktop." },
    { id: "deskinstall", title: "Install the ClickUp Tracker (Windows protected your PC)", tab: "general",
      keys: "install taskbar timer clickup tracker setup exe windows protected your pc smartscreen more info run anyway unknown publisher unsigned mac open anyway download",
      a: "General \u203A Timer and sound \u203A Floating tracker. Pick one of two versions: Rust (recommended; the least memory and processor, no \"Hi Ranky\" listening) or Electron (\"Hi Ranky\", dances and glow, but much heavier). Open the downloaded file. To switch later, install the other one (on Mac and Linux quit the first one before). If Windows says Windows protected your PC, click More info, then Run anyway: the app is safe, it just isn\u2019t signed with a paid certificate. How to install it, under that button, shows both steps with pictures. On a Mac, move the app into Applications and allow it once in System Settings \u203A Privacy & Security \u203A Open Anyway." },
    { id: "deskturns", title: "Desktop Ranky not switching looks with the extension", tab: "general",
      keys: "ranky desktop tracker taskbar sync looks switch turns out of sync different look same time",
      a: "Click Ranky, the palette icon (Change my look), and with Take turns on press Sync desktop Ranky now next to Switch looks every. It sends every marked look to the desktop Ranky again (up to a minute for many looks) and then says how many it has; when it has them all, both switch together." },
    { id: "teamlooks", title: "Share new looks with your team (update the team file)", tab: "general",
      keys: "ranky looks avatars avatar team share update replace new file drive json export get team looks manage versions upload new version teammates",
      a: "1) Save your looks to a file: click Ranky, the palette icon (Change my look) at the top, ＋ My own, Export my looks - ranky-looks.json lands in your Downloads folder. 2) Replace the old file in Google Drive: open drive.google.com, find the looks file you shared with the team, right-click it, File information, Manage versions, Upload new version, pick the new ranky-looks.json from Downloads, wait for the upload, Close. The link stays the same, nothing else to change. 3) Teammates who have pressed Get team looks before get the new looks by themselves, within about 3 hours of having the full page open, and Ranky says which ones; looks they removed stay removed. Anyone else presses it once: Ranky, palette icon, ＋ My own, Get team looks. Someone with no looks of their own also gets your setup (Take turns, Switch looks every, Move speed, Play Moves, the list in use), and can change it after." },
    { id: "kpiask", title: "Ask Ranky a site's KPI targets", tab: "sites",
      keys: "kpi kpis target targets goal goals ask ranky site client numbers on track behind",
      a: "Click Ranky and ask 'what's the KPI of <site name>' (any spelling: 'koiralahc', 'Koirala HC' or the domain). Ranky reads the newest KPI targets doc the team sent in Slack, the same one Site monitor › that site › KPI targets shows: the main target, each measure's Now vs this month's target, and how many are on track or behind." },
    { id: "meetedit", title: "Change the team meeting times for everyone (admins)", tab: "admin", to: "#admMeetCard",
      keys: "meeting meetings team meeting schedule time times edit change strategy weekly delivery kpi check team feedback calendar reminder admin slack",
      a: "Admin › Calendar › Team meetings shows the schedule everyone's calendar uses (or press Edit on the Team meetings line in the calendar). Change the times in the same format as the Slack message - a heading like 'Weekly delivery (every Thursday from 17 Dec, 30 min)' and a line '• Team A 11:00, Team B 11:30' - and press Save for everyone. A newer schedule posted in Slack replaces it by itself (checked every 5 minutes). '↻ Update from Slack' reads the meeting channels at once and lists the meetings it found: a message like 'Meeting room will be occupied from 1:30 to 2:00 for Team C' is enough, no fixed format is needed. Each person's copy does the same by itself every 5 minutes when Slack is connected, and shows the ones for their team." },
    { id: "viewfiles", title: "Read a Google Doc, Sheet or Slides link, or look at a screenshot or image, inside the extension", tab: "dashboard",
      keys: "copy download save zoom in out bigger smaller text slack file md view open read google doc docs sheet sheets slides drive file pdf image picture screenshot lightshot prnt.sc greenshot imgur gyazo attachment png jpg inside extension new tab preview viewer link slow big",
      a: "Opened from a task (its row, or the task pane under it), the reader jumps to that task and lights it up: in What’s Next the row with its ClickUp Task ID (or its name; What's Next's own links open at the row too, new or already there), in a Doc or report the first paragraph or row naming it; the top bar says “task highlighted”, or that the task isn’t in there. Click any Google Docs, Sheets, Slides or Drive link in the extension (a task, the dashboard, Site monitor, Clients, the side panel) and it opens in a reader inside the extension. A big Doc that takes long to load switches to Google's own preview after a few seconds (the Clean view button shows the plain copy once it's ready). A sheet with several tabs has a tab picker at the top. Images and screenshot links (Lightshot / prnt.sc, Imgur where Greenshot uploads, Gyazo, ImgBB, attached .png / .jpg files) open as a picture: click it for real size, and ‹ › moves between the images next to it. At the top, − / + zoom in and out (click the % to go back), Copy takes the text, a sheet's cells or the picture, and Download saves the file (Google Docs, Sheets and Slides come as Word, Excel and PowerPoint). What only Google's own view can show has no Copy, and a PDF has its own zoom. 'Open … ↗' (or Ctrl / middle click on the link) opens it in a new tab as before. Esc closes the reader." },
    { id: "esckey", title: "Close pop-ups and go back with the Esc key", tab: "general", card: "Keyboard shortcuts",
      keys: "esc escape key keyboard close popup pop-up menu dialog back go back cancel dismiss shortcut",
      a: "Each press of Esc goes back one step, newest first. It closes the pop-up, menu or dialog on top; then the parts you opened in the page (a task's details, then the person's card it is in); and only then goes back from a page (a team, a site) the same as its ← Back button. In a box you are typing in, the first Esc just leaves the box." },
    { id: "ratelimitline", title: "See how often the ClickUp rate limit was hit", tab: "clickup", to: "#cuRateLine",
      keys: "clickup rate limit 429 too many requests slow slowed down limit hit api requests per minute busy throttled",
      a: "ClickUp setup, under Workspace: the ClickUp rate limit line shows today's count of times ClickUp said too many requests (hit), the busiest minute, the last 7 days, and how often background updates waited their turn to stay under about 100 requests a minute (that is normal). The ClickUp Tracker, another Chrome profile and another computer share the same limit; the extension follows ClickUp's own count of what is left, so background updates step back when the others are busy." },
    { id: "teammeetings", title: "See my team's meetings in the calendar and get a reminder 5 minutes before", tab: "dashboard",
      keys: "team meetings strategy weekly delivery kpi check team feedback meeting times schedule slack reminder 5 minutes lead calendar meeting icon google calendar meetings meeting reminder",
      a: "Your team's regular meetings (Strategy, Weekly delivery, KPI check, Team feedback) show by themselves in the calendar: click the date at the top of any page. Meeting days have a 📅 and a blue line along the bottom; hover a day for the times. You get a reminder 5 minutes before each one. Only your team's meetings show (your team comes from Insights › Teams), plus Global if you're on it. Team feedback is for team leads: tick \"I lead my team\" under the month to get it. The times come from Google Calendar: when one person on a team has connected theirs, events titled like \"Team A – KPI check\" are shared with the whole team through the team hub (nothing else from their calendar), and a time changed in Google reaches everyone within about half an hour, or at once when you press Refresh beside Coming up. You don't have to connect anything. A team nobody has shared yet uses the times set by an admin or posted in Slack. With Slack connected, the Slack channels you're in with \"meeting\" in their name are read every 5 minutes, replies in threads too: \"Team B – KPI check, Wednesday, December 23, 1:15 – 1:45pm\", \"Team B weekly delivery moved to 3 PM today\" or \"this week's team feedback meetings are cancelled\" moves or removes that meeting in the calendar, and you get one notice. A single meeting written there in your own words ('Technical session from 2-3', 'Meeting at 12pm') is added on its day: with a reminder when it is for your team, for everyone or tags you, and as 'Room taken' without a reminder when others booked the room (point at it for what it is about). The line under Coming up says when the meetings were last read; its ↻ Refresh reads Google Calendar, your team's shared meetings and Slack now. Questions, requests and meeting minutes are ignored. To see your own other Google Calendar meetings too, press Connect Google Calendar under the month (read-only, next 60 days, re-read every 5 minutes, with a reminder before each one); a team meeting that is also in Google Calendar follows Google's time and shows once." },
    { id: "latefinished", title: "See the tasks I finished after their deadline", tab: "insights", card: "Health",
      keys: "deadline missed late finished after due date not met overdue finished late tasks still open done late",
      a: "Insights › Health › Deadlines missed lists both kinds, marked: \"open · 5d over\" = still not done and past its due date; \"done · 2d late\" = finished after its due date (last 4 weeks). The Extra Task never counts. The dashboard's Deadline crossed filter shows only the open ones - finished tasks aren't in the task list." },
    { id: "unreadcomments", title: "See comments I haven't read (and @mentions)", tab: "insights", card: "Health",
      keys: "comments unread missed comment mention mentioned me @ reply teammate wrote why task moved transferred notification 💬",
      a: "Tasks with comments from others you haven't opened show 💬 N next to the name (red @ = someone mentioned you) - click it to read them in the task's details, which marks them read. Insights › Health › Comments you haven't read lists them all with Mark read, and a new comment that @mentions you pops up a notification. Comments you've read but not answered stay under Read, no reply yet for 14 days, until you comment on the task or press No reply needed. The extension checks your open tasks' comments a few at a time in the background." },
    { id: "commentlinkfiles", title: "Add a link, screenshot or file to a task comment", tab: "dashboard", card: "Tasks",
      keys: "comment link hyperlink embed url words screenshot paste image file attach attachment ctrl v ctrl k drag drop upload",
      a: "In a task's details › Comments: select words and press 🔗 Link (or Ctrl+K), or paste a web address over them, to make them a link. Paste a screenshot (Ctrl+V), drag a file in, or press 📎 Attach: each file is attached to the task and a link with its name goes in the comment (ClickUp doesn't let other apps put a file inside the comment itself). Then press Comment." },
    { id: "cnotekind", title: "Show only one kind of client notice (Work paused, Deadline...)", tab: "dashboard", card: "Client notices",
      keys: "client notices category filter kind only work paused deadline client instruction no site changes group sort arrange order view",
      a: "Dashboard \u203a Client notices: use the menu at the top of the card - All \u00b7 newest first, All \u00b7 grouped by kind (Work paused first, then No site changes, Deadline...), or one kind only (each shows how many there are). It is remembered on this computer. A notice only labels a client - it never pauses their tasks; pausing is only done in Paused clients." },
    { id: "pauseclient", title: "Pause or resume (unpause) a client", tab: "general", card: "Paused clients", to: "#myPauseCard",
      keys: "pause client setting settings unpause resume client paused clients pause a client stop client discontinued client on hold client left us client stopped working client back unpause client paused list strike through tasks",
      a: "General › AI and work › Paused clients: type the client and press Pause client - their tasks are struck through with a ⏸ Paused pill, left out of your totals, and Start asks first (nothing changes in ClickUp). Resume puts a client back, just for you. The team's list comes from Admin › Clients › Paused clients. A Work paused notice (⏸ Pause this client's tasks) or a Slack message that plainly says to stop all work adds the client here too." },
    { id: "cnotepause", title: "Pause a client's tasks from a Work paused notice", tab: "dashboard", card: "Client notices",
      keys: "pause client tasks notice work paused termination stop work client stopped hold pause from notice start warning no site changes start anyway",
      a: "Dashboard \u203a Client notices: on a Work paused notice press \u23f8 Pause this client's tasks, then OK - their tasks are struck through, left out of your totals, and Start asks first (resume any time in General \u203a AI and work \u203a Paused clients). Only a message that plainly says to stop all work for the client (\"Stop the work.\", \"pause all work\", \"they have discontinued\") pauses that client by itself, with a notification - resume it in General › AI and work › Paused clients if it shouldn't be; any other notice never pauses anything. While a No site changes or Work paused notice is live, starting one of that client's tasks (here, in the popup or the taskbar app) asks first - Start anyway goes on." },
    { id: "cnotesoff", title: "Hide client notices (turn them off)", tab: "slack", card: "Slack settings", to: "#showCnotes",
      keys: "client notices hide turn off too many notice card dashboard banner warning slack instructions disable",
      a: "Slack › Slack settings › Show client notices: untick it to hide every client notice - the Dashboard card, the popup banner and the ⚠ on tasks. The card's Hide all ▾ hides them for a while instead - for 1 hour, until tomorrow, for a week, or until a new notice arrives - and a line on the Dashboard says until when, with Show now. Got it - hide on a notice (or Hide on it in the popup and side panel) hides just that one. To just fold the card away, press ▾ Hide on it: it shrinks to one line with the count, and ▸ Show opens it again (the ⚠ on tasks stays). Tick the setting again to see them." },
    { id: "slacktagged", title: "Did I miss a client Slack message where I was tagged?", tab: "slack", card: "Waiting on your reply", to: ['details[data-drill="slackwait"]', 'details[data-drill="slackchan"]'],
      keys: "slack tagged mention mentioned @ me client message missed reply answer acknowledge channel here unanswered",
      a: "Slack › Waiting on your reply: Tagged you, no reply yet (messages that tag you by name) and @channel / @here, no reply yet (switch that one off in Slack › Slack settings). With Slack connected (Clients › Slack), the 20-minute Slack check lists messages in your client channels that you haven't answered - no reply of yours in the thread and nothing you posted in that channel after it. Click a row to open the message in Slack; Done takes it off. A new @you tag also pops up a notification. A tag inside someone else's thread reply can't be seen." },
    { id: "readnoreply", title: "Find a comment I read but haven't replied to yet", tab: "insights", card: "Health", to: ['details[data-drill="readwait"]', 'details[data-drill="unread"]'],
      keys: "comment read reply later forgot disappeared gone lost unread count went down answer respond replied no reply needed",
      a: "Insights › Health › Read, no reply yet (under Unread comments). Opening a task's details counts as reading its comments; they stay in this list with the task's name until you comment on the task (here or in ClickUp) or press No reply needed, for up to 14 days. ClickBot's messages aren't listed." },
    { id: "blockedwhy", title: "Why is a task blocked / waiting?", tab: "insights", card: "Health",
      keys: "blocked waiting why reason held dependency teammate subtask schedule waiting on",
      a: "Insights › Health › Blocked / waiting labels each task: teammate (waiting on someone's subtask - whose, which, due when, late or not), subtasks (its own subtasks still open while it's overdue), schedule (subtasks due after it) or dependency (it waits on another task in ClickUp that is still open)." },
    { id: "insdue", title: "Narrow the Insights lists by due date (December / January work)", tab: "insights", card: "Health",
      keys: "due date filter insights health narrow lists overdue due today this week next week no due date by month december january dec jan order sort soonest first out of order wrong order jumbled not in order too many rows show all missing an estimate",
      a: "Insights › Health: the due date menu next to the client one narrows every list at once - Overdue, Due today, Due this week, Due next week, No due date, or By month, which offers only the months your tasks are actually in (December 2026, January 2027…) and how many fall in each. It works together with the client menu and the search box, and the sections you have open stay open. Every list is in due date order, soonest first, with undated tasks last. Clear puts all three back." },
    { id: "setstatus", title: "Change a task's status (roadblock, in progress, review...)", tab: "dashboard", here: true,
      keys: "status change roadblock blocked on hold review in progress to do set mark stuck halt stopped red",
      a: "Open the task's details (click the task) and click its status at the top - pick the new one from the list and it is saved in ClickUp. A task that is stopped (roadblock, blocked, on hold, waiting) shows a red ⛔ chip on its row. For many tasks at once use Bulk edit." },
    { id: "holidaydue", title: "Move tasks that are due on a holiday (Dashain, Tihar)", tab: "insights", to: 'details[data-drill="holiday"]',
      keys: "holiday dashain tihar festival leave due date move push shift next week office closed",
      a: "Insights > Health lists every open task of yours that is due on an office holiday (from the company calendar), each with the same weekday of the next working week - Oct 19 becomes Oct 26. Press Move to ... on a task to move just that one; nothing moves by itself. The calendar (the date at the top) shows how many tasks are due on each day, in any month." },
    { id: "trackerscreen", title: "Taskbar tracker on another monitor, or bring it back", tab: "general", card: "Floating tracker",
      keys: "black box square above tracker see-through taskbar tracker external monitor second screen drag move off the taskbar disappeared missing gone bring back show tracker floating window lost",
      a: "ClickUp Tracker: drag the strip onto another monitor's taskbar and it stays there. Gone after Move off the taskbar? Click the ClickUp Tracker icon in the Windows tray (the ^ by the clock) - it shows or hides it; A black box above the strip: right-click the tray icon and untick See-through hover card. right-click it for On the taskbar (puts it back on the taskbar) or Bring it back to the main screen's corner." },
    { id: "filegate", title: "Why a task won't complete: File needs a link", tab: "dashboard",
      keys: "cannot complete task won't complete file empty file link attach file proof complete blocked file field",
      a: "A task whose description has a File: line can't be completed until File holds a link - attach the file in ClickUp (its link counts) or paste a link into File: \"\". Text alone isn't enough. This applies everywhere: Complete, auto-complete at the estimate, Bulk edit and the taskbar app. The Extra Task and tasks without a File: line aren't checked." },
    { id: "descfill", title: "Fill an empty task's description fields with AI", tab: "insights/descriptions", card: "Description check",
      keys: "not formatted no fields empty description fill with ai pre description pre file description file add fields",
      a: "Insights › Description check: open a task with no fields yet (click it). After fix adds the empty fields; under Fill with AI tick the ones you want filled (Pre Description / Description written by the AI, Pre File from links in the description and its attached files, File from its comments' links) and press Fill ticked. Check After fix, then Apply." },
    { id: "nofile", title: "Completed tasks with an empty File", tab: "insights",
      keys: "completed without file empty file no link deliverable missing file completed task file placeholder empty closed task file",
      a: "Insights › Health › Completed without a File link: your tasks completed in the last 14 days (in ClickUp too) whose File: \"\" has no link - add the deliverable link or screenshot in File. You get a notification once per task, and the daily Needs tidying notification names them (switch: completed without a File link). Comments on those finished tasks are still checked, so a mention there isn't missed." },
    { id: "readmention", title: "Mentions I read but didn't answer", tab: "insights",
      keys: "mentioned read no reply neglected missed comment mention unanswered tagged comment read but not replied",
      a: "Insights › Health › @ Mentioned you - read, no reply yet: comments that @mention you on open tasks, read but not answered. They stay until you reply, press No reply needed, or the task is done. Unread ones are in Unread comments. The daily Needs tidying notification names both (switch: unread comments in its categories)." },
    { id: "helpfold", title: "Show less help text (one line and … more)", tab: "general", to: "#helpFoldOn",
      keys: "too much text less text short help text more less explanation fold collapse hint wordy cluttered overwhelming full text show all help",
      a: "General › Look › Appearance › Short help text (on by default): every long explanation shows its first line and a small … more button - press it for the whole text, less to fold it back. A setting's long description hides behind … more after its name. Messages (saved, errors, statuses) always show in full. Turn it off to see all the text again." },
    { id: "navcounts", title: "What the red numbers in the sidebar mean (and how to clear them)", tab: "dashboard", to: "#sideNav",
      keys: "badge count number red sidebar new unseen unread notification missed down archived mention reply reminder agent router",
      a: "A red number on a section means something new happened there that you haven't looked at yet: a client site went down (Site monitor), a task was archived in ClickUp or someone @mentioned you (Insights), tasks of yours differ from the What's Next sheet (What's Next), Agent Router accounts need you, the admin replied in Help & issues, or a reminder went off while you were away. Hover it to see what, click the section to go straight to it (highlighted). It clears once that section has been open for a couple of seconds; the What's Next number stays until those tasks match." },
    { id: "archived", title: "A task disappeared from my list - was it archived? Who archived it?", tab: "insights", card: "Health",
      keys: "archived archive task disappeared gone missing vanished not showing who archived unarchive restore subtasks weekly production schedule hidden",
      a: "A task archived in ClickUp no longer shows in any list here, so the extension tells you: a notification (“📦 Archived in ClickUp: ...”, one per parent when its subtasks went with it) and the Insights › Health list Archived recently, with when it was archived and its parent. Who archived it isn't something ClickUp shares with other apps: click the task name, and in ClickUp open the Activity icon (the small zigzag line beside the comments) - the last lines say “[name] archived this task”. Unarchive (in the list, or at the top of the task in ClickUp) brings it back, subtasks and all, and it reappears in your lists on the next refresh." },
    { id: "dupetasks", title: "Is this the same task twice? (duplicate tasks)", tab: "insights", card: "Health",
      keys: "duplicate duplicates duplicated same task twice two copies copy repeated already did this did i do this have i seen this before same name twice two of the same not a duplicate dismiss ignore wasting time",
      a: "A task sitting in your lists twice for the same client shows a ⧉ Duplicate chip next to its name - amber when the copies are on different days (the one nobody spots), red when both are due the same day. Hover it for how many copies there are, when each is due and where each sits (on its own, or under which parent task); click it to open the other copy so you can close whichever you don't need. Insights › Health › Possible duplicates lists every group, and Not a duplicate dismisses one for good - for the work that genuinely carries the same name every week. Never flagged: the same name for two different clients, a task and its own subtask of that name, the same step under two different parent tasks (a \"Live & Schema Placement\" for each blog page is two pages' work), a finished task, a paused client, or the weekly Extra Task(s). The chip sits right after the task name, so the Who, Client and Due columns stay in line." },
    { id: "plansearch", title: "Find a task in my week's plan (search, client, show more)", tab: "insights/plan",
      keys: "plan search filter client too many tasks long list show more find task overdue no estimate many",
      a: "Insights › Plan: the search box and client menu at the top narrow every list on the page (the totals stay the whole week's). Long lists show 10 tasks at a time - press Show 10 more for the next ones. Apply all sets estimates only for the tasks shown. Clear brings everything back." },
    { id: "todaychips", title: "See today's tasks behind the \"today\" figure", tab: "dashboard", card: "Due today",
      keys: "today chip 11h today estimated today tracked today breakdown where did my time go today tasks click",
      a: "When the view covers more than today (this week, a custom range…), Estimated Time and Tracked Time show a small \"… today\" chip. Click it: the estimate one lists the tasks due today behind that number, the tracked one shows where today's time went, task by task." },
    { id: "plan", title: "Plan my week: reach my weekly target and order my tasks", tab: "insights/plan",
      keys: "review reviews dev developer incoming review task plan week planner weekly target 35 hours capacity estimate suggestion fill week day by day order dependencies what to do first schedule next week change edit time planned override my time adjust estimate expected review day refresh reload apply suggested estimate set estimate bulk apply all",
      a: "Insights › Plan: how full this or next week is against your target (working days × daily target, holidays left out), realistic estimates for tasks without one (from how long similar finished tasks took), tasks you could start early to fill the week, and a day-by-day order that puts dependencies and earlier audit steps first. Developers' dev tasks count as the short review that comes back to you (expected on their due day). Click any time (in the groups or in Day by day) to type your own, e.g. 45m or 1h 30m - the totals and days update, ↺ goes back to the automatic time. Under Tasks without an estimate, Apply (or Apply all) makes the suggested time the task's real estimate in ClickUp. ↻ Refresh (next to Health / Plan / Performance) re-reads your tasks. It changes nothing in ClickUp." },
    { id: "tasknotes", title: "Keep personal notes on a task, or pin it to the top", tab: "dashboard", here: true,
      keys: "note notes task personal private remember pin pinned top keep track screenshot attach memo reminder not clickup paste format formatting claude chatgpt grok markdown table checklist tick checkbox tickbox bold italic toolbar edit formatted remind me alarm later",
      a: "Point at a task row: 📌 pins it to the top of the list, 📝 opens its details at My notes - write, paste screenshots (Ctrl+V), attach or drop files, edit or delete. Click a ☐ in a note to tick it (no Edit needed); Edit shows the note formatted with a toolbar (B, I, lists, ☐ box) and a Markdown switch. ⏰ Remind me on a note sets a reminder about it, linked to the task. Notes and pins stay in this extension and are never sent to ClickUp; the note text is backed up with Drive sync, attached files stay on this computer." },
    { id: "findanytask", title: "Find any of my tasks by part of its name (done, undated, another department's)", tab: "dashboard", here: true,
      keys: "find search task name part of the name can't find cannot find lost task old task completed done closed no due date undated another department assigned to me ctrl k search box any status any date",
      a: "Press Ctrl+K and type any words from the task's name, in any order (\"gbp categories\", \"schema blog 7\"). The Tasks results cover every task assigned to you - to do, in progress or complete, with a due date or without one, in any list or department - and show its client, due date and status; Enter opens it in ClickUp. The first time, choose \"Search ALL your tasks\" at the bottom of the Tasks results: the extension reads your ClickUp tasks once (it says how far it has got and the results fill in as it goes), and after that it only picks up what changed." },
    { id: "asktasks", title: "Find tasks by asking in plain words (who, client, when, done or due)", tab: "dashboard", here: true,
      keys: "find search tasks completed last month previous week client person user teammate colleague someone else upcoming week due done finished show me what did yesterday last friday next tuesday since overdue quarter weekend recently",
      a: "Press Ctrl+K and type a sentence such as \"tasks I completed last month for Acme Dental\" or \"Sam's tasks due next week for Bright Roofing\". The first result says what it understood; press Enter to list the tasks (with estimate and tracked time). Remove a chip (✕) to widen it. Someone else's tasks need a workspace Admin token in ClickUp setup." },
    { id: "formatcomment", title: "Paste an AI answer into a comment or note and keep its formatting", tab: "dashboard", here: true,
      keys: "comment comments format formatting paste claude chatgpt grok ai answer bold list checklist heading markdown clickup comment rich text keep formatting note client note",
      a: "Every note box (task notes, client notes, draft tasks) and the comment box in a task's details write formatted, with a small toolbar (B, I, lists, ☐ box) and a Markdown switch. Paste from Claude, ChatGPT or Grok and the headings, bold, lists, checkboxes, code and links stay. Comments are posted to ClickUp formatted too, so they look the same there; comments already on a task are shown formatted. The floating tracker's comment box keeps pasted formatting as well." },
    { id: "newtask", title: "Create a new task (a draft first, then Apply to ClickUp)", tab: "dashboard", here: true,
      keys: "create new task add task make task draft local offline plan later apply to clickup list where it goes write task new item",
      a: "Press ＋ New task just above the task list (dashboard, popup or side panel). Give it a name, pick the client (type to find it - your clients come first, and any other client in the workspace comes up as you type), the assignees (type a name to add people - you're there to begin with, ✕ removes anyone), a start and a due date (the extension's calendar), estimate, priority and a description. To make it a subtask, search one of your open tasks under \"Make it a subtask of…\" - it then goes to that task's client. It's kept as a Draft in this extension - with its details, notes and pins like any task - and goes to ClickUp when you press Apply to ClickUp, or by itself at the day and time you set under \"Send to ClickUp\" (the row shows ⏰ and the time; you get a notification). Its notes, pin and reminders move to the real task. Drafts don't count in your totals. The description starts with the team's format (Client Description, Pre Description, Pre File, Description, File) to fill in, and Category picks the What's Next Category column." },
    { id: "multiday", title: "Count multi-day tasks by due date, or spread over the days", tab: "dashboard", here: true,
      keys: "multi day multiday spread split divide estimate across days start due date span extended this week due today whole week weekend saturday sunday by due date different numbers cards disagree",
      a: "On the Week progress card, Multi-day tasks: By due date (default) counts a task's whole estimate on its due date; Spread over days divides a task with a start and a due date over the working days it covers, also before it's due. The same choice applies to Due today, This week and the date filters, so they agree. ClickUp setup › Tasks and clients has the same setting, plus spreading over only the days you tracked time. The week runs Sunday to Saturday, so weekend due dates count too." },
    { id: "applyplan", title: "Show one day of my plan in my task list", tab: "insights/plan",
      keys: "apply plan day tuesday task list filter order today plan show planned tasks back to my filter",
      a: "Insights › Plan › Day by day: press Apply to my task list on a day. The dashboard, popup and side panel show exactly that day's tasks in the plan's order; Back to my filter (in the bar above the list) returns. Nothing changes in ClickUp." },
    { id: "themes", title: "Change the theme or colours (light, dark, palettes)", tab: "dashboard", here: true,
      keys: "theme dark light mode colour color palette ocean forest rose lavender slate midnight pine plum mocha appearance",
      a: "Click the moon / sun button at the top: switch light or dark and pick a palette for each (Ocean, Forest, Rose, Lavender, Slate; Midnight, Pine, Plum, Mocha). The popup, side panel and dashboard follow." },
    { id: "reviewperiod", title: "My rating for a 6-month or 1-year performance review", tab: "insights/performance", card: "Your rating",
      keys: "performance review 6 months six months 1 year one year 12 months annual half yearly rating period appraisal evaluation not available yet dropdown",
      a: "Insights \u203a Performance \u203a Your rating has a Period menu: This week, This month, Last 12 weeks, Last 6 months and Last 12 months. Picking 6 or 12 months reads that much of your history from ClickUp once (kept for a day) and rates the whole period the same way - time tracked, deadlines met, estimates held - with By client for that period too. If you have not been working here that long yet (your tracked time starts less than 6 or 12 months ago), it says \"Not available yet\" with the date your history starts, and opens once you have. The charts below always show the last 12 weeks." },
    { id: "ratingfair", title: "How shared tasks and early finishes count in my rating", tab: "insights/performance", card: "Your rating",
      keys: "rating unfair penalty early finish under estimate less than estimate shared task multiple assignees monthly report other assignee late someone else over estimate my part",
      a: "Insights \u203a Performance \u203a Your rating. Estimates held: finishing under the estimate never costs anything - only going over it does. A task shared by several people (a monthly report, say) rates only your part: your own tracked time against its estimate, and the last day you worked on it against the due date. So another assignee running over or closing it late doesn't lower your rating, and a shared task you never tracked on isn't rated for you." },
    { id: "trackertoday", title: "Complete a task with today as its due date from the taskbar timer", tab: "general", card: "Floating tracker",
      keys: "taskbar tracker done today complete today due date today finish today change due date when completing clickup tracker hover card",
      a: "In the ClickUp Tracker taskbar app, press \u2713 Today on the strip (also in the bigger view and the \u25be menu as Done today): it stops the timer, sets the task's due date to today and marks it complete. Plain \u2713 Done completes it without changing the due date. A click on the strip opens its card; the card's top line shows the task and its client (point at either to read all of it)." },
    { id: "ratingwhy", title: "Why my rating went up or down, and what to improve", tab: "insights/performance", card: "Your rating",
      keys: "rating down dropped decreasing increasing went up lower than last week last month why score changed improve raise compare previous performance reason",
      a: "Insights \u203a Performance \u203a Your rating shows under the ring how it compares with last week (or last month) - like \u25bc 9 vs last week (93). The What changed box below lists each part (time tracked, deadlines met, estimates held) with before \u2192 now and how many points it moved your rating, names the tasks behind it (which ones finished late, which took much longer or shorter than their estimate, how many hours short) and says what to do to raise it." },
    { id: "performance", title: "See my performance: 7-hour days, deadlines met, workload", tab: "insights/performance",
      keys: "performance analytics stats graph chart deadlines met late on time 7 hours per day target days tracked per week workload overloaded estimate accuracy time by client history refresh reload update",
      a: "Insights › Performance (only you see it): a rating out of 100 in rings at the top - This week, This month or All (the 12 weeks kept) - from time tracked against your working days, deadlines met and estimates held, with a ring per client (click one for its tasks). Below: days you reached your daily target, average per day, deadlines met, how long tasks take against their estimates, tasks finished per week, workload ahead (overloaded over 110%), and where your time went per client - over the last 12 weeks. Click any number, bar or day to see the tasks and hours behind it." },
    { id: "plaintimer", title: "Use a stopwatch or a countdown timer (not for tasks)", tab: "dashboard",
      keys: "timer stopwatch stop watch countdown count down alarm pomodoro 25 minutes break lap laps start pause reset ring time up minutes plain simple timer not task",
      a: "Click the ⏱ icon in the top bar of the popup, the side panel or the Options page - they share one timer, so one started in the popup shows on the Options page too. Stopwatch counts up: Start, Pause / Resume, Lap, Reset. Countdown: pick 5m, 10m, 15m, 25m, 45m or 1h, or type a time (20, 1h 30m, 90m, 45s) and press Enter, then Start. The running time shows next to the icon, it keeps going when the popup is closed, and when a countdown ends you hear the chime and get a notification - even with notifications muted. It has nothing to do with your tasks or ClickUp time tracking." },
    { id: "desccheck", title: "Find tasks missing their Description, File or Client Description", tab: "insights/descriptions",
      keys: "learn learning adapt my style my edits preferences forget made up wrong invented quick review quick apply catch up catchup next fix one by one keyboard arrow keys enter skip ai instructions prompt tone wording confident style preferences tell the ai rewrite shorter description file client description pre description pre file format formatted not formatted missing empty closing fields close task before closing summary client ready link links comma separated check descriptions fill suggest ai comment comments old format new format toggle switch skip turn off checks settings pre description pre file filter clients client due date overdue this week next week status complete finished preload background ready waiting slow loading",
      a: "Insights › Description check checks the fields in your open tasks' descriptions: Description, File and, in the old format, Client Description (the new format has no Client Description). The chips sort them into Not formatted (none of the fields), Incomplete format (some lines missing, e.g. only File: - the fix adds every missing line, in the old format unless you pick the new one), Missing client description, Missing description, Missing file and File not formatted (File must hold only links, separated by commas: File: \"abc.com,ab.com\" or \"abc.com\",\"ab.com\"). Checks ▾ (top right) switches each check on or off for you: Client Description, Description, File, File must be links only, Pre Description and Pre File (the last two are off at first) - a task is flagged only for the checks that are on, and the fix only asks for those fields. Not formatted is always checked. Open a task by clicking anywhere on its bar (its status, due date and client show at the top once open) (▾ Open all opens every task shown; Open in ClickUp ↗ is inside each one) to see its whole description Now and After fix side by side (removed lines red, added lines green): the fix reads only that task's own comments, ticks the links in them for File, and the AI writes only the empty fields: Description as a confident closing statement that just says 'the site' (tasks, sheets and docs are already filed by client; switch on Checks ▾ › Mention the business or site name to have it named) and never writes client or customer, since these texts can reach the business in reports, and Client Description only from the client's own request found in the task or its comments (it stays empty when there is none - it is what the client asked for, not a summary; switch on Checks ▾ › No client request in the task? Write Client Description as a rephrase of the Description to have it filled anyway). Tell the AI how you want it written: Checks ▾ › Your instructions for the AI (used for every suggestion), or type a note next to ✨ Suggest again for one task (Enter asks again). It also learns from you: when you change its text in After fix and Apply, it keeps that example on this computer and writes the next ones more like yours (style only, never facts from other tasks) - Checks ▾ › Learn from my edits, and Forget what it learned. Text the AI makes up (not based on the task's own title, description or comments) is caught and left empty. A note written inside File (words around the links) moves to an empty Description instead of being dropped. Above the After fix, untick any part you do not want (e.g. keep the new Description but not the Client Description) - that part stays as it is. ✎ Edit here (or a click on the After text) edits the After fix right in its box, with the same editor as notes: paste from an AI keeps its formatting and tables, links work, and pasted or dropped screenshots and files are attached to the task with their links put in (📎 Attach too). Apply writes exactly what After shows. 💬 Comments (inside an opened task) shows that task's comments right there - read them, reply, attach files - the same comment box as everywhere else; press it again to hide them. ✨ Suggest again asks again (it asks before throwing away what you typed). ⚡ Quick review (above the list) goes through the ready fixes one at a time in a big view: Apply & next (or Enter), Skip (or → / ↓), Back (or ← / ↑), Esc closes - edit right there before applying if needed. Its ✓ All applied button (also above the list) shows every fix you applied, kept on this computer, newest first, each with what the description was before and what was written; N to go goes back to the fixes left. Apply this fix writes one task; or tick tasks (Select all for the whole view), press ✨ Prepare fixes, check them, then Apply selected. A task with no fields is put fully into the old or the new format, your choice: its existing text becomes the Pre Description and the links at its end go into File (Pre File is optional and left empty). The Description is only written from work the task shows as done (never from a to-do list or an audit). A description changed in ClickUp after its preview is never overwritten. The weekly Extra Task is not checked. ▾ Clients and ▾ Filter work like the Dashboard's: tick clients, due ranges (Overdue, previous / this / next week or month, no due date, or custom dates in the calendar) and statuses - tasks finished in the last 30 days are included too (untick their status, or press Open only, to hide them). The chips count only what the filters show. While Options is open, on any tab, the list is kept up to date and the fixes are prepared in the background with Chrome's built-in AI (Checks ▾ › Prepare fixes in the background), and prepared fixes are kept on this computer, so the tab opens ready; a fix is dropped when the task's description changes in ClickUp." },
    { id: "insights", title: "See overdue, unestimated, blocked and upcoming work (Insights)", tab: "insights",
      keys: "insights overview health number on insights red badge critical missing due date notification start date overdue missing estimate no due date blocked waiting subtasks dependency workload outlook by client problem clients analytics performance filter by client narrow search a list clickable number drill down worth a look health strip jump from dashboard only one client add estimate set due date change due date fix here open task in clickup",
      a: "The red number on Insights counts tasks without a due date (they show in no day or week, so they can be missed; you also get a Critical: missing due date notice once a day), new archived tasks and new mentions. In the Insights lists, a task's name opens its details right there (start date, due date, estimate, people, timer, complete, description, comments, status - Ctrl+click opens it in ClickUp), each row shows its status in colour (red = roadblock / blocked), a task held up by something else offers Set roadblock, and the fix happens right there: \"Add estimate\" opens a small box (type 1h 30m, Enter), \"Set due date\" and \"Change due date\" open the calendar - the row then says it was saved and leaves the list. Insights › Health starts with What to do next (late tasks, mentions, what is due today, finished tasks without a File link, held-up tasks) and the Workload outlook: hours due on each of the next five working days against your daily target, and whether this week fits - click a day to list its tasks. Needs tidying lists only what needs a fix; what is fine is one line. Then a by-client table and the lists; lists with nothing in them are folded into one line. Click any number to list the exact tasks behind it. In the By client table every count is a button: click a client's \"No est.\", Overdue or Blocked number and the list below opens showing only that client's tasks, and clicking the client name (or its Open count) narrows all four lists to them. Above the lists, a client picker and a search box let you pick a client and search within what's listed - task name, client and the reason a task is blocked are all searchable - and each heading says how much you're looking at, like \"Missing an estimate (30 of 55)\"; press Clear to see everything again. Tasks blocked by their own open subtasks are flagged too." },
    { id: "extraclose", title: "Close the weekly Extra Task on Friday, and get this week's one if ClickUp didn't make it", tab: "clickup", card: "Extra Task", to: "#cuExtraAutoClose",
      keys: "extra task close friday weekly recurring next week new extra task complete automatically end of week start date monday wrong start last week's shown complete missing not created not detected repeat didn't work",
      a: "On by default: if your Extra Task is still open at 5 PM on its due day (Friday), it's marked complete so ClickUp creates next week's one (it waits while its timer runs). If its start date was set to a day other than that week's Monday, it's set back to Monday first. If this week's one isn't in ClickUp on Monday, it's made for you a few minutes after Chrome opens, or at once when you press Start tracking: same name, List, client and estimate as last week's, Monday to Friday. Switch it all off in ClickUp setup › Extra Task › Look after my weekly Extra Task." },
    { id: "extratwin", title: "Two Extra Tasks in the same week: keep one", tab: "dashboard",
      keys: "extra task twice two duplicate double same week keep one delete merge move time second copy",
      a: "If ClickUp's repeat makes its Extra Task after the extension already made this week's, you get one notice, and the Dashboard's Extra task line shows ⚠ Two this week. Keep one keeps ClickUp's (it has the repeat), moves the time tracked on the extension's one over, and then deletes the extension's one (it stays in ClickUp's Trash). It's only deleted when no time, description, comments or files are left on it, and never while its timer runs. If both were made by hand or by ClickUp, the button opens both and you delete one yourself." },
    { id: "extraeven", title: "Split the Extra Task evenly (1h 24m a day)", tab: "clickup", card: "Extra Task", to: "#cuExtraEven",
      keys: "extra task 1h 24m per day even split 7h divided by 5 weekly budget friday whole estimate today 8h too much due today estimate",
      a: "By default the Extra Task is a weekly budget: the days left share what's left of it, so after a quiet week Friday can get most of the 7h. To give every working day the same part instead (7h = 1h 24m a day), tick \"Split my Extra Task evenly over the week\" in ClickUp setup and press Save." },
    { id: "drivespare", title: "Use a second Google Drive when the first is full (spare Drive)", tab: "general", card: "Drive Sync",
      keys: "spare drive second drive two google accounts two drives overflow drive full storage full extra space another account backup drive",
      a: "General \u203a Backup and sync \u203a Drive Sync \u203a Two Google accounts \u203a Add a spare Google account, and pick the other account in Google's window. From then on, when your main Drive has less than 200 MB free, NEW client-folder files go to the spare Drive (same Personal ClickUp Manager \u203a Clients folder there); files already in the main Drive stay there. Needs Sync everything on. On your other computer press Connect <spare email> in the same place. Remove the spare to stop - nothing is deleted from it." },
    { id: "drivemove", title: "Move Drive Sync to another Google account (Drive almost full)", tab: "general", card: "Drive Sync",
      keys: "drive full storage full another google account switch account change account new drive move transfer sync account sign out sign in different gmail",
      a: "Easiest: General \u203a Backup and sync \u203a Drive Sync \u203a Two Google accounts \u203a Move to another Google account - it copies everything this extension keeps in your Drive (accounts, settings, history, saved files, client folders) to the new account and switches Drive Sync to it; your other computer follows by itself or shows a Switch button. Tick the box to send the old copies to the old Drive's trash afterwards. Or by hand: press Sign out, then Sign in and pick the other Google account in Google's chooser. Everything on this computer (accounts, settings, history, saved files and - with Sync everything on - your client folders) is copied to the new account's Drive at once; nothing on the computer is lost. Do the same on your other computer, choosing the same new account. Then free the old Drive: open Google Drive settings \u203a Manage apps \u203a this extension \u203a Delete hidden app data, and delete the My Drive \u203a Personal ClickUp Manager folder there." },
    { id: "syncall", title: "Use the extension on two computers (office and home) with everything the same", tab: "general", card: "Drive Sync", to: "#syncEverything",
      keys: "two laptops second computer home laptop office laptop sync everything same on both computers client files folders history transfer move new computer google drive sync all seamless",
      a: "General \u203a Backup and sync \u203a Drive Sync: sign in with the same Google account on both computers and tick Sync everything with my other computers on both. Everything then stays the same on both: accounts, ClickUp connection, settings and rules, reminders and notes, your history (Descriptions you applied and what the AI learned, hidden notices, site monitor choices and hosting links), the files saved in the extension, and every file in your client folders. The client folders are copied through My Drive \u203a Personal ClickUp Manager \u203a Clients (you can open it in Google Drive) and need the ClickUp Tracker taskbar app on both computers. It syncs every 15 minutes and on Sync now; the line under the switch says what was sent and received. Deleting a file on one computer leaves it on the other; a file changed on both is kept twice, one named conflicted copy with the date; files over 30 MB are skipped." },
    { id: "sitehosting", title: "See who hosts a client's site and open its control panel (cPanel, WP Engine)", tab: "sites", card: "Site monitor",
      keys: "hosting provider host server cpanel whm wp engine wpengine install inmotion kinsta siteground bluehost hostgator godaddy hostinger control panel server access 2083 login hosting link",
      a: "Site monitor: next to each site's status is \uD83D\uDDA5 and its host, e.g. WP Engine \u00b7 its install, or InMotion Hosting - click it to open the control panel (the WP Engine install page, or the cPanel on the server's own name, port 2083). It is found from the domain's DNS and the regular check, without asking the site anything extra; new sites are looked up by themselves, and Tools \u22EF \u203A \uD83D\uDDA5 Find hosting looks them all up again. A site behind Cloudflare hides its real server: press the pencil (\u270E) to type the link yourself - a link you set is never replaced; Automatic goes back to the looked-up one. A client that doesn't give hosting access: press the pencil › Not provided and write why - the site then shows Not provided by client, with your reason when you point at it." },
    { id: "slackotp", title: "Copy a code someone sends me in Slack (OTP / 2FA)", tab: "slack", card: "Slack settings", to: "#slackOtpCopy",
      keys: "otp 2fa code verification code one time code copy clipboard slack dm direct message authenticator google verify paste automatically",
      a: "General \u203a Ranky \u203a Copy one-time codes sent to me in Slack DMs (off by default). With it on and Slack connected, when someone sends you a code (like 932442) in a direct message or group DM, the extension puts it on your clipboard within a few seconds and shows a notification - just press Ctrl+V. Only messages from others, under 3 minutes old, that are just a code (6 to 8 digits, or 4 to 5 next to the word code / OTP / PIN / 2FA) count. Codes are never saved. The line next to the switch says if it is watching or why it can't." },
    { id: "tidyreminder", title: "Get a daily reminder of overdue, unestimated or blocked tasks", tab: "clickup", card: "Daily tidy-up summary", to: "#cuTidyNotify",
      keys: "tidy needs tidying daily reminder summary overdue unestimated no estimate no due date blocked dependency resolved remind 2pm nudge notify",
      a: "In Options > ClickUp setup > Reminders, tick \"Daily 'needs tidying' summary at\" and pick the time (2:00 PM by default), the days (weekdays by default) and which of the four lists to mention - overdue, no estimate, no due date, blocked. \"Name up to\" caps how many tasks each line lists, and you can also be told when a dependency was resolved so a blocked task can be finished. It sends one short summary a day that stays on screen until you click or close it; clicking opens Insights with the lists it mentions opened, stays quiet when there's nothing to tidy, and can be switched off from the bell menu too. Use Preview now to see it before it arrives." },
    { id: "calrange", title: "See a whole week's or month's tasks from the calendar", tab: "dashboard", here: true,
      keys: "calendar week month range several days drag select list tasks period whole month this month next week",
      a: "Open the calendar (the date at the top). Drag across days - say Monday to Friday of a week - or press Pick days and tick any days you like, in any months; then press List (nothing changes before that). All of October (the month showing) lists the whole month, and clicking the month name jumps to any month and year. A bar over the list says which days are showing, and Back to my filter puts your own filter back. A plain click on one day still lists just that day." },
    { id: "exploredates", title: "Explore anyone's tasks for picked dates (a week, a month, any days)", tab: "dashboard", to: "#exDatesBtn",
      keys: "explore dates calendar pick days week month teammate department person other users tasks range",
      a: "In Explore tasks press 📅 Dates: the calendar opens for Explore. Drag across days (a week), or press Pick days and tick any days in any months, or All of <month>, then List - Explore loads those dates for the person or department picked above. Clear filters empties it again." },
    { id: "exploreclients", title: "See someone's tasks client by client (Explore tasks)", tab: "dashboard", to: "#exClientBtn",
      keys: "explore client clients filter several multiple tick section teammate other users person department client wise",
      a: "In Explore tasks, pick the person, people or department and the dates, press Load tasks, then open Client: it lists the clients in those tasks with how many each has. Tick one to see only that client, or tick several (or All) and each client gets its own section with its count, estimate and tracked time, split again by person when several people are picked. Ticking only narrows what is already loaded, so nothing is read from ClickUp again. Search the box to find any client in the workspace. Export sends what is shown." },
    { id: "arclaude", title: "Why doesn't Claude work through Agent Router?", tab: "agent", to: "#accountsCard .ars-box",
      keys: "agent router claude not working no usable models gateway billing gpt sol astra which models available notice svip group claude code",
      a: "Open Agent Router: the box at the top of Your accounts (also on the popup's Accounts card) says which models your account can use right now and whether any of them is Claude. When Claude is listed only for other groups (for example svip / test), Claude Code through Agent Router fails with errors like no usable models, and the box says so. Agent Router's latest notice is under it, in English. It is checked every 30 minutes (↻ Check now asks at once), and you get a notification when Claude goes away, comes back, or a new notice is posted." },
    { id: "weeknav", title: "Plan next week (or any week ahead) day by day", tab: "dashboard", to: "#optWeekNav",
      keys: "next week future week upcoming week plan ahead this week by day arrows previous week other week browse week",
      a: "On the dashboard, This week by day has ‹ This week › arrows next to its title. Press › for next week, again for the week after (up to 12 weeks ahead), ‹ to go back (up to 8 weeks), and the middle button returns to this week. Each day lists its tasks with estimates and guesses, and you can drag a task onto another day of that week to move its due date. A week is read from ClickUp once and kept for 30 minutes." },
    { id: "planmyweek", title: "Plan my week to my hours target (35h, or less with a holiday)", tab: "dashboard", to: "#optWeekPlanBtn",
      keys: "plan my week ai planner estimates reach 35 hours 28 hours target holiday possible holiday fill week balance days bring forward later tasks move off friday automatic schedule",
      a: "On the dashboard, open This week by day and press 🧭 Plan my week (press › first for next week). Each working day is filled to your daily target. Tasks without an estimate get a time from how long your similar finished tasks took, checked by your AI. This week's open tasks are dealt out over the working days, about your daily target each, whatever their due dates and shared tasks too (Apply then changes the date for your teammates as well). The task you're working on goes to today, and only that week's tasks are used. To land on the target the times are adjusted a little: times the plan gives, down to three quarters or up to one and a half of the usual; an estimate already in ClickUp up by a quarter at most, and only on a task that is yours alone. Holidays, your leave, half days and a Possible holiday found in Slack are left out, so the week's target drops with them (if it isn't one, press Not a holiday in the calendar and plan again). Tasks waiting on another one and reports only leave a day off; colours left out of planning stay where they are. Pressing it again replaces the plan you haven't applied. The note on top says what was done and what is still open. Check it, change anything, then Apply all to ClickUp, or Discard." },
    { id: "doneearly", title: "Work ahead: mark tasks done early and fill each day to 7h", tab: "dashboard", to: "#optWeekNav",
      keys: "done early finished early work ahead next week future mark complete pin fill 7h daily target estimate missing gap over plan week ahead green",
      a: "Open This week by day and press › to go to next week (or any week ahead). Each working day shows how it compares with your daily target: \"2h 30m to fill\", \"1h over\" or \"✓ 7h\". On a task you've already finished ahead of its week, click 🎨 on the row and pick Done early (green): it stays open in ClickUp - the colour is only in this extension. Fill to 7h on a day gives its tasks with no estimate the missing time: a task done early gets the time tracked on it, the rest share what is left by their usual times, each kept within about twice its usual time. Tasks with a colour left out of planning (e.g. Can't do yet) are skipped. They're kept here first - change any of them - then press Apply to ClickUp." },
    { id: "taskcolors", title: "Colour a task with your own meaning (e.g. can't do yet) and a note", tab: "dashboard", here: true, to: "#dashTasks .cu-task .tn-color",
      keys: "coloured notes colour note reason colour color mark label tag highlight red bar task can't do yet blocked waiting later meaning note why personal legend filter show only hide colour filter",
      a: "Point at a task row and click 🎨 (next to ✓, 📌 and 📝). Pick one of your colours, or make one: choose a colour, type what it means (Can't do yet, Waiting on the client, Ask the team...) and Add. Type why in the box (what it waits for) - it's saved as a note in My notes in that colour, and it's the same note: edit it in My notes and the colour's reason changes too. A note you already wrote can be the reason: in My notes press 🎨 on it. Done early (green) is built in. Each colour can have one meaning: one already in use (green included) isn't offered again, and hovering a swatch shows its name (Red, Orange, Teal…). The row gets a thin bar in that colour next to the drag grip and a faint tint - hover the bar to read what it means and the note. Click 🎨 again to change the colour or note, or Remove the colour. Each colour has a counted / not counted switch in the list: not counted (e.g. Can't do yet) leaves its tasks' guessed time out of with-guesses totals, the 7h gauge and Fill to 7h. ✎ next to a colour renames it or changes its swatch (every task in it follows); ✕ deletes it (it comes off every task). To see only one colour, open ▾ Filter on the Tasks card and tick it under Your colours; to hide one (e.g. Can't do yet), tick the others and No colour. Only in this extension - ClickUp isn't changed." },
    { id: "planpick", title: "Plan with AI for only some of a client's tasks", tab: "dashboard", here: true,
      keys: "plan with ai client some tasks pick select tick choose subset only selected checkbox deselect",
      a: "With clients ticked on the Tasks card, each client heading has 🧭 Plan with AI. Click it and choose Plan all N tasks, or Pick tasks…: a tick box appears at the start of each of that client's task rows, all ticked. Untick the ones to leave out (All / None help), then press Plan these - the plan is built from the ticked tasks only. Cancel puts the boxes away. Works the same in the popup and side panel." },
    { id: "addassignee", title: "Add someone to a task (assign a teammate)", tab: "dashboard", here: true, to: "#dashTasks .cu-task .cu-who",
      keys: "add assignee assign someone teammate add person task who people assign to me add myself schedule later at a time timed assignment",
      a: "Click the people (the initials under WHO) on a task row: the Assigned to box lists who is on it, with 🔔 to remind them and ✕ to take them off. Type a name under + Add someone and click the person - they are added in ClickUp. It works on tasks nobody is assigned to yet too, and adding yourself puts the task in your lists on the next refresh. To add someone later (e.g. when their part starts), press ⏰ next to their name, pick the day and time in the calendar and Schedule - at that time they are added in ClickUp and you are told; the Assigned to box lists what is scheduled, with ✕ to cancel." },
    { id: "foldweeks", title: "Fold a week or a month in the task list", tab: "dashboard", here: true,
      keys: "fold collapse expand hide week month heading group scroll long list section people shared only",
      a: "When the Tasks list covers several weeks (a month or a range picked in the calendar) it is cut into Week of headings, with a month heading above them when it spans months. Click a heading to fold it and its tasks, and click it again to open it; a folded month hides all its weeks. Folds are remembered. Each heading shows its tasks, estimate, the total with guesses and tracked time. With clients ticked under Client, each client gets a heading in the same list (its tasks, estimate, with guesses, tracked, Tab group and Plan with AI) and folds the same way, with its weeks inside it. With Custom order (drag to arrange) on in the Filter menu, drag a client's heading above or below another client to put the clients in your own order (kept, and the same in the popup and side panel). In Explore tasks the client and the Only <person> and Shared sections fold the same way." },
    { id: "taskwarn", title: "What does the ⚠ next to a task mean?", tab: "dashboard", here: true,
      keys: "warning warn triangle held up blocked roadblock waiting pending dependency can't start why depends parent first earlier step check with ai",
      a: "It says what has to come first. New: a task about a page (its schema, links to it) warns while that page's writing or implementation task is still open, even when it is with someone else; it goes within about half an hour of that task being finished. The ⚠ means something may have to happen before this task can be done. It shows when its parent task is still open with someone else and due first, when ClickUp has it waiting on another open task, when an earlier numbered step (S1, Step 1...) isn't done, when its description names or links to another open task, when its parent is roadblocked or PENDING, when its own subtasks are still open, or when the AI read it and found it needs another task first. Hover the ⚠ for the reason, click it for the Warnings tab: the reason, the parent's steps, Set roadblock, Not a problem (hides it until the reason changes) and Check with AI. Check with AI is on every open task: it reads the task with its parent and the other steps (a task on its own: with the site's other open tasks) and says whether it can go ahead or what has to come first. With Chrome's built-in AI, tasks due in the next two weeks are checked on their own (on this computer - nothing is sent out)." },
    { id: "calday", title: "I clicked a day in the calendar and my task list changed", tab: "dashboard", here: true,
      keys: "calendar click day date filter changed task list tasks of that day back to my filter undo remove filter where did my tasks go oct 13",
      a: "Clicking a day in the calendar lists that day's tasks: the extension takes you to the dashboard's task list (in the popup and side panel it scrolls to it), and a bar over the list says \"Showing Tue, Oct 13 (picked in the calendar)\". Press \u2715 Back to my filter on that bar to return to the filter you had before." },
    { id: "colwidth", title: "Make a task list column wider (Task, Time, Client, Who, Due)", tab: "dashboard", here: true,
      keys: "column width wider narrower resize drag cut off truncated hidden text task column name time column client column who due see whole text can not read cut",
      a: "Point at the column headings above a task list: a thin line shows at the edge of Who, Client and Due (their right edge) and of Time (its LEFT edge, because Time is the last column). The line between Task and Who sets the Task column: drag it right for a wider Task column, left for a narrower one. Drag it to make that column wider or narrower - drag Time's line to the left to widen it so nothing is cut off. Double-click a line to put that column back to its normal width. Widths are remembered, separately for the dashboard and for the popup and side panel." },
    { id: "rollup", title: "Why does a parent task show less time here than in ClickUp? (the ? next to its time)", tab: "dashboard", here: true,
      keys: "parent task subtasks estimate tracked different from clickup 2h 30m rollup adds up includes subtasks question mark ? why less double counted totals",
      a: "ClickUp adds a task's subtasks into its own estimate and tracked time: a 30m task with 1h and 30m subtasks reads 2h there. The extension lists those subtasks as rows of their own, so the parent counts only its own part (30m) - otherwise your day's estimate would count the subtasks twice. Click the ? next to the parent's time to see ClickUp's numbers, each subtask's share and this reasoning." },
    { id: "calendar", title: "Calendar with Nepali dates, holidays and work-from-home days", tab: "dashboard", here: true,
      keys: "coming up next meeting agenda upcoming schedule calendar nepali date bikram sambat bs ad english month switch holiday dashain tihar festival ghatasthapana fulpati tika laxmi puja bhai tika kukur tihar janai purnima raksha bandhan wfh work from home office leave month due date deadline pick a date",
      a: "Click the date chip (dashboard: next to the status chips; popup and side panel: under the header). AD | BS under the month's name switches between English and Nepali months (remembered). Festival days (Ghatasthapana, Tika, Laxmi Puja, Bhai Tika…) are named on their day. It shows the month in English and Nepali dates, company holidays (red), work-from-home days (blue) and how many tasks are due each day. Coming up, beside the month (below it in the popup and side panel), lists the next two weeks day by day: meetings, reminders, events, holidays, your leave and tasks due, with the time and how long until the next one; click a meeting to open it. A repeating reminder is listed on its next day only. Click a day to list its tasks. Use Today or pick a date at the top to jump to any day; days with your reminders show a ⏰, meetings a 📅 (with Google Calendar connected, the last 5 weeks too) and events a 📌. A past day shows ✓ and how many tasks you finished (the last 60 days). In a month's last week the calendar opens on the next month, with this week on top. ⚙ Google Calendar and team meetings, under the month, has Refresh, Change account, Disconnect and I lead my team. The same calendar opens when you click a task's due date, so you can move a deadline onto a free day instead of guessing." },
    { id: "notices", title: "Notices from the admin (maintenance, sudden holiday)", tab: "hub",
      keys: "notice announcement maintenance break sudden holiday office closed admin message banner post notice",
      a: "Admin notices pop up once and then show as a banner at the top of the dashboard, popup and side panel until their end time (click ✕ to hide one). All active notices are listed in Help & issues. Admins post and end them there." },
    { id: "target", title: "Change my daily target hours", tab: "clickup", card: "Daily goal",
      keys: "target goal daily hours day",
      a: "ClickUp setup › My day › Daily target." },
    { id: "overest", title: "Get warned before a task goes over its estimate", tab: "clickup", card: "While you work",
      keys: "warn alert estimate over exceeded almost up minutes before",
      a: "ClickUp setup › Reminders: turn on the running-task alert and set how many minutes before the estimate it warns you." },
    { id: "idle", title: "Remind me when no timer is running", tab: "clickup", card: "While you work",
      keys: "idle forgot timer not tracking remind office hours",
      a: "ClickUp setup › Reminders › Remind me when no timer is running, with your office hours." },
    { id: "rankyears", title: "Talk to the desktop Ranky hands-free (\"Hi Ranky\")", tab: "general", card: "Ranky's voice",
      keys: "hi ranky hey ranky hands free voice talk speak microphone listen wake word desktop tracker ask out loud bye whisper accent understand misheard",
      a: "Right-click the desktop Ranky (ClickUp Tracker) › Listen for \"Hi Ranky\". The first time it downloads its English speech models (about 120 MB in all: a small one that listens for \"Hi Ranky\" and Whisper, which writes down your question and copes well with accents); after that it works offline and nothing you say leaves the computer. Say \"Hi Ranky\", then your question (\"what's due today?\", \"stop my timer\"); Ranky answers out loud and listens a few seconds for a follow-up. Cut in any time: \"Ranky stop\" or \"wait Ranky\" stops it; then \"hey Ranky\" to ask something new. \"Are you listening Ranky\" and \"OK Ranky\" wake it too. Ask anything, not just about your work: it uses Chrome's built-in AI or your own AI key (General › AI and work › AI). Say \"Bye Ranky\" to stop. If it can't hear you, allow the microphone for desktop apps (Windows: Settings › Privacy › Microphone; Mac: System Settings › Privacy › Microphone)." },
    { id: "reportnotes", title: "Add notes for many clients at once (Reports › Client notes)", tab: "files/reports", to: "#clReportCard",
      keys: "client notes paste many bulk internal paused own site no report reason reports",
      a: "Clients › Reports › Client notes. It lists every note shared with the team (also notes for clients that have no row in the report sheet) with ✕ to remove one. To add many, paste one client per line as Client | Internal, Paused or Note | the note, then press Save all. Internal and Paused clients are not counted as missing a report; a Note is shown as a tag beside the client in the report table." },
    { id: "sitestrategy", title: "See a client's strategy on the site page (Strategy tab)", tab: "sites", card: "Site monitor",
      keys: "how often check now automatic interval last checked strategy roadmap briefs plan seo geo growth report site page tab at a glance phase",
      a: "Site monitor › open a site › Strategy (next to KPI targets and SEO wins). It shows the newest strategy sent for that client in Slack: its At a glance figures, its sections listed on the left (click one to read it on the right, Before and Next at the bottom go through them, Show the whole strategy puts them all on one page), and the roadmap briefs as cards you can filter by Local, On-page, Off-page or Technical (it takes you to the briefs and says how many match). Type in Find in the strategy to show only the parts that mention a word; the ‹ › arrows (or Enter) step through the matches. ↻ Check now looks in Slack for a newer one. Next to ↻ Check now it says when it last looked and how often it looks by itself: every 30 minutes unless you pick another time (every hour, 3 or 12 hours, once a day, or only when I press it) - one choice for all sites and for KPI targets, SEO wins and Strategy. A Google Doc someone edits is read again every 3 hours. Check now at the top of the page checks that the site is up and looks for newer docs too. Everything comes from the report itself; open it ↗ shows the whole file. The tab only appears when a strategy was sent for that client." },
    { id: "rankytime", title: "Ask Ranky the time or date in another country or city", tab: "general", card: "Ranky",
      keys: "time zone what time is it in nepal india usa london date today clock world time",
      a: "Ask Ranky \"what time is it in Nepal?\", \"time in London\" or \"what's the date today?\". The answer comes from your computer's clock and the place's real time zone, never an AI guess. For a place it doesn't know it says so; try the country or a big city. Big countries with several zones (the US) list each one." },
    { id: "pccmds", title: "Ask Ranky to lock, shut down or restart my computer, change the volume or open an app", tab: "general", card: "Ranky",
      keys: "when once after condition wait until download finished timer stops later plan pc computer commands shut down shutdown restart reboot lock sleep sign out log off close all apps volume mute louder quieter open app website youtube chrome desktop ranky",
      a: "Right-click the desktop Ranky (ClickUp Tracker) › Allow PC commands. Then say (\"Hi Ranky, …\") or type in Ranky's chat: lock my computer, put the computer to sleep, mute, volume up / down, open Chrome, open YouTube, close all my apps, restart, shut down my PC. Closing apps, restarting, signing out and shutting down always ask you to say or type yes first; restart, sign out and shut down then wait 15 seconds, so say stop or no, or right-click Ranky › Cancel. Apps are asked to close normally, so they can still ask to save your work. It works on Windows, Mac and Linux. Mac: the first time you ask to shut down, restart or sign out, allow ClickUp Tracker Light to control System Events. Linux: save your work before a shut down, restart or sign out, because Linux doesn't ask, and closing all apps needs the wmctrl tool. It can also wait for something first: \"once my downloads are done, close everything and shut down my PC\", \"lock my PC when my timer stops\", \"mute at 5 pm\". It waits for a time, your timer stopping, your current task being completed, downloads finishing, a program being closed, or a new version of the extension. Ranky repeats the plan and sets it only after your yes; say cancel the plan, or right-click Ranky › Cancel the plan, to call it off." },
    { id: "rankyvoicepick", title: "Change the desktop Ranky's voice", tab: "general", card: "Ranky's voice",
      keys: "ranky voice change sound google us english bright tiny robot friendly calm style pitch speed desktop right click",
      a: "Right-click the desktop Ranky › Choose voice (Voice in the Electron version) and pick a voice (for example Google US English) and a style: Bright, Tiny robot, Friendly or Calm. Ranky says a sample in the new voice. It's the same setting as General › Ranky › Ranky talks." },
    { id: "teamsglance", title: "A team's Overview: ahead or behind plan, what to work on, who has work left", tab: "insights/teams",
      keys: "team dashboard overview ring ahead behind plan pace without estimate unassigned period at a glance daily flow chart status pipeline missing file link finished without file compliance per person workload day bars",
      a: "Teams › click a team › Overview. The ring shows what is done on time, done late, still to do and late, and if the team is ahead of or behind plan today. What to work on lists late tasks, tasks due today, and ones with no estimate, File link or person: click a card to see its tasks. Below: Work per day, Who has work left, Clients with the most left, By status, and missing File links per person. Click any of them for the tasks; click again to close." },
    { id: "teamspeople", title: "Find who needs help on a team, or what one person or client has left", tab: "insights/teams",
      keys: "people person tab clients tasks search filter needs a look late behind picture photo helping out team member workload who is late still to do",
      a: "When all of a week's tasks are done early, the days left in that week expect no tracked hours, so nobody loses points for having nothing left to track. Teams › click a team. People shows everyone with their picture, done, still to do, late, on time, missing File links and time tracked; the buttons above the table (Needs a look, Has open tasks...) narrow it, and a click on a person opens their card under the row: their numbers, clients, and tabs for All, Late, Still to do, Done late, No File link and Done on time. Clients works the same way per client, with the people on it. Tasks has a search box and lists for one client or one person. Click a column heading to sort." },
    { id: "rankyquiet", title: "Turn Ranky's voice off (meeting, quiet office)", tab: "general",
      keys: "mute ranky silent quiet stop talking voice off speaking loud meeting turn off sound shut up bot speaks notifications aloud desktop tracker rust",
      a: "Right-click the desktop Ranky › untick Voice (in the Electron version: Talk). A tick means on, no tick means off. The voice starts off. Turned off, he is silent at once and only writes, in every Chrome profile that has the extension (another profile can take up to a minute to follow). Only the notices bother you? Untick Say notifications out loud. Stop talking now ends what he is saying and changes nothing else. In the extension: General › Ranky › Ranky talks. The Rust tracker has these ticks since 0.7.3." },
    { id: "recentnotices", title: "See notifications I missed (Recent)", tab: "general", card: "Notifications and sound", here: true,
      keys: "notification notifications search find history recent past old missed log list where stored view again read again popup disappeared gone bell dot ranky bubble",
      a: "Click the \uD83D\uDD14 bell at the top \u203A Recent. It lists the notifications you got in the last 7 days, newest first, whether they came as a pop-up or in the desktop Ranky's bubble. Type in the search box at the top of the list to find one by a person, task, word, day or time. Click one to open its task, message or page. A dot on the bell means there are new ones since you last looked. Kinds you switched off, and anything that came while notifications were paused, aren't listed. The list stays on this computer; Clear empties it." },
    { id: "notifykinds", title: "Turn off one kind of notification (Agent Router, Slack, meetings, sites…)", tab: "general", card: "Notifications and sound", here: true,
      keys: "turn off stop disable specific one kind type notification agent router login failed slack meeting site monitor down comments mentions team ranky voice annoying repeat",
      a: "Click the 🔔 bell at the top › Settings and switch off the kind you don't want: Not tracking, Away time, Daily target, Estimate almost up, Wrap-up, Needs tidying, Agent Router (daily login results, batch times, notices), Slack, Meetings and company events, Site monitor, Team and comments, or Ranky's notes. It stops both the pop-up and the desktop Ranky saying it; the others keep coming." },
    { id: "mute", title: "Mute notifications or change the volume", tab: "general", card: "Notifications and sound", here: true,
      keys: "mute silence quiet pause notifications sound volume loud do not disturb dnd focus meeting lunch",
      a: "Click the 🔔 bell at the top › Settings: pause for 30 min, 1 or 2 hours, until tomorrow morning or until a time you pick, turn everything off, or set the volume. Your own reminders still show while paused. More options: General › Timer and sound › Notifications and sound." },
    { id: "extraweek", title: "How much of my weekly Extra task time is used or left", tab: "dashboard", card: "Due today",
      keys: "extra task weekly 7 hours used left remaining over budget allowance how much tracked extra meeting time this week",
      a: "Under the Extra task in the Due today card (and in the popup) a line shows \"This week: 3h 12m of 7h used · 3h 48m left\" with a thin bar; it turns red with \"… over\" once you've tracked more than the Extra task's estimate this week. The daily share (7h ÷ 5 = 1h 24m) is what each day's numbers use." },
    { id: "inall", title: "Why a task shows 0m tracked although ClickUp shows time on it", tab: "dashboard", card: "Tasks",
      keys: "0m zero tracked wrong time missing tracked time clickup shows tomorrow filter in all total previous day sync",
      a: "A list counts only the time tracked on its own dates - in \"Next week\" a task you worked on today reads 0m, because nothing is tracked next week yet. When there's more on the task than that, the row adds \"… in all\" (the total tracked on any day, as ClickUp shows it); point at it for the explanation." },
    { id: "auto-update-app", title: "Updates install by themselves (no click) - how", tab: "general",
      keys: "automatic update auto update stuck update tab click to finish permission update didn't install taskbar app updates extension no click",
      a: "Keep the taskbar app (ClickUp Tracker 0.3.9 or later) running: it installs each new version of the extension itself - no browser permission, no click, no tab. Without it, the extension updates its own folder (General › App › Version and updates › set up once, pick Allow on every visit); if the browser ever needs a click, the update tab says Click to finish the update." },
    { id: "mac-damaged", title: "Mac says ClickUp Tracker is damaged and can't be opened", tab: "general",
      keys: "mac macbook damaged can't be opened move to trash taskbar app clickup tracker apple silicon m1 m2 m3 unidentified developer open anyway gatekeeper xattr",
      a: "The app isn't really damaged - macOS blocks apps that aren't from the App Store or a paid Apple developer. Press Cancel, open Terminal and run:  xattr -cr \"/Applications/ClickUp Tracker.app\"  (Rust version: xattr -cr \"/Applications/ClickUp Tracker Light.app\")  - then open it again. Newer downloads (0.3.9 and later) ask instead whether to open an app from an unidentified developer: right-click it › Open, or System Settings › Privacy & Security › Open Anyway." },
    { id: "site-monitor-off", title: "Stop monitoring one client's website (or turn it back on)", tab: "sites", here: true,
      keys: "site monitor turn off one site stop checking site disable monitoring for a client untick site monitor tick enable disable site alerts one site",
      a: "Site monitor › Current status: each site has a Monitor tick. Untick it and that site isn't checked any more (no down / blank alerts); tick it again to start. It works whether or not the client is with us - a paused client's sites stop being checked on their own." },
    { id: "related-tasks", title: "See a task's related tasks (and what it waits on)", tab: "dashboard", here: true,
      keys: "related task linked task relationship dependency waiting on blocking blocked by open related task independent task",
      a: "Open the task's details: under its name you see its parent and subtasks, its Related (linked) tasks from ClickUp, and the tasks it is Waiting on or Blocking - each with its status, who it's on and when it's due. Open here shows that task in the same panel (← Back returns); ClickUp ↗ opens it in ClickUp. Copy for AI and Plan with AI include them too - their descriptions and comments (subtasks' comments as well), so a review task linked to the dev task gets the dev task's details." },
    { id: "full-task-name", title: "See a task's full name (and copy it)", tab: "dashboard", here: true,
      keys: "full task name long name cut off truncated hidden title copy task name copy title see whole name",
      a: "Open the task's details (click the task): its full name is at the top, with ⧉ Copy next to it. Works in every list, the popup and the side panel. Pointing at the name in the row also shows it." },
    { id: "paused-clients", title: "A client stopped working with us: strike their tasks (and bring them back)", tab: "admin", card: "Paused clients",
      keys: "paused client discontinued client my paused clients resume for me pause for me settings stopped client on hold client left strikethrough cross out tasks resume client came back continue client",
      a: "Admin › Clients › Paused clients: type to find clients, tick one or more, add a note if you like, and press Pause. To bring several back, tick them in the list above and press Resume ticked. For everyone, that client's tasks are struck through with a ⏸ Paused pill in every list (dashboard, popup, side panel), and ▶ Start asks before tracking. Nothing changes in ClickUp. When they come back, press Resume and their tasks are normal again. Their sites stop being checked in Site monitor (no down / blank alerts), and they get no tidy-up reminders and leave Insights and the Teams cards (they stay on their team in ✎ Edit teams, marked ⏸, so Resume puts everything back). Everyone can also do it just for themselves in General › AI and work › Paused clients: Resume for me on a team client, Pause for me on any client, or click a ⏸ Paused pill on a task to show that client as usual again." },
    { id: "live-weather", title: "Task weather background (the timer as the weather), and solid or glassy cards", tab: "general", card: "Appearance",
      keys: "task weather cards solid glassy see-through opacity weather strength hard to read readability text contrast faint calmer weather background night moon stars ufo snow sun rain storm thunder volcano live weather scene theme animated background timer estimate sky switch off plain background video wallpaper live wallpaper moving gif mp4 webm",
      a: "The background follows the task you are tracking: snow when it starts, the sky clears and the sun comes out as you near its estimate, perfect weather on it, then clouds, rain, heavy rain and wind, a thunderstorm and at last a volcano erupting the further past the estimate it runs. No timer: a full moon night with stars (and a UFO now and then); starting a timer rolls clouds in and the snow begins, completing or stopping it clears back to the night. The forecast shows under the sidebar menu (and at the bottom of the popup / side panel). It is off by default (it is animated). Switch it on in the ☀ button at the top › Background: Task weather, Plain or Wallpaper - or in Options › General › Look › Appearance, where Preview ▶ Play runs the whole cycle (❚❚ Pause to stop on a stage) or its slider shows any stage. Your wallpaper can be a picture, a moving GIF or a video (MP4 / WebM, plays muted on a loop). To keep the weather but stop it moving, untick Moving weather under Animations and effects. Text hard to read? Slide Cards toward solid (in the ☀ menu under Background, or Cards in Appearance - also for wallpapers), and lower Weather strength for a calmer scene." },
    { id: "appearance", title: "Change the colours, make my own palette or set a wallpaper", tab: "general", card: "Appearance",
      keys: "theme colour color palette custom own colors saved save look looks switch wallpaper theme my palettes background accent dark light wallpaper picture image photo background image dim blur see through transparent cards look appearance personalise rankmetop rank me top gold yellow brand palette",
      a: "Save the look you have on (light / dark, palettes and wallpaper together) with ＋ Save current look… in the ☀ menu at the top, then switch between your looks there in one click (up to 8). The Default tile goes back to plain (no wallpaper, Classic colours). The ☀ button at the top switches light / dark and picks a ready-made palette (Classic, Ocean, Forest, Rose, Lavender, Slate, Sand, Mint, Coral, Mono; dark: Classic, Midnight, Pine, Plum, Mocha, Graphite, Deep sea, Wine, Nord). For your own colours open Options › General › Look › Appearance (or \"Custom colours & wallpaper…\" in the ☀ menu): pick a background, card and accent colour for light and for dark mode - the page changes as you pick, and text and borders are worked out to stay readable. Wallpaper: Choose a picture… (any size; it's shrunk to fit and kept only on this computer), then Fit (fill the screen or show the whole picture), Dim, Blur, See-through cards, and whether it also shows in the popup and side panel. Reset / Remove put things back." },
    { id: "float", title: "Keep a small timer on top of other apps", tab: "general", card: "Floating tracker", here: true, action: "float",
      keys: "float floating tracker picture pip always on top window today total hover point small view auto open automatic start task by itself taskbar hidden behind off screen dock slim strip one line small thin size",
      a: "It opens by itself as soon as a timer starts - in the dashboard or side panel right in your click, and from the toolbar popup, ClickUp or the keyboard shortcut through its small pinned Tracker tab, which the extension clicks for you in the background (Chrome shows a \"started debugging this browser\" bar for a moment then). If you close it, it stays closed until the next timer. Dragged partly behind the taskbar (or off the screen), it puts itself back in the visible corner of the screen. By default it is a Slim strip - one line (bar + time) that opens just above the taskbar; General › Timer and sound › Floating tracker › Size switches it to Normal or Compact. General › Timer and sound › Floating tracker › Strip style picks how the slim strip (and the taskbar timer) shows the task's time and today's total: batteries (default), Task | Today halves, two thin bars, two rings or edge lines; the colours go from light blue to green as you reach the estimate and to red past it, and the face moves with its mood; untick Animate the bars to keep them still. Switch either off in General › Timer and sound › Floating tracker. You can also press Float in Tracking now. Small, it shows the task's bar, how it is going, and today's total (\"Today 26m/7h\") without pointing at it; point at it for the task name, a comment box and Stop. Its settings are in General › Timer and sound › Floating tracker - including Show today's total and the compact size." },
    { id: "taskbar", title: "Put the timer in my Windows taskbar (or Mac menu bar, or Linux)", tab: "general", card: "Floating tracker",
      keys: "taskbar task bar strip style battery rings bars animation animate moving bubbles extra task hover windows mac linux fedora mint ubuntu appimage deb rpm menu bar desktop app install download tracker app clickup tracker pin always visible strip start with computer both floating window turn off disable hide where the timer shows",
      a: "Press \"Get the taskbar timer\" (Dashboard card, or General › Timer and sound › Floating tracker) and run the download once. There are two versions: Rust (recommended, light on memory and processor, no \"Hi Ranky\" listening; on Linux a small chat, and no Task or New task window yet) and Electron (\"Hi Ranky\", dances and glow, heavier); the card gives you Rust, General › Timer and sound › Floating tracker has both. Windows: open the downloaded file - if Windows says it protected your PC, click More info › Run anyway. Mac: open the .zip (Rust) or .dmg (Electron), move the app into Applications and open it (the first time: System Settings › Privacy & Security › Open Anyway). Linux (Fedora, Mint, Ubuntu...): Rust is a .tar.gz - extract it, move clickup-tracker-light to a folder where it can stay and double-click it. Electron is ClickUp-Tracker-linux.AppImage - allow it to run as a program (Properties › Permissions, or chmod +x) and double-click it; it shows as a small floating strip. The release page also has a .deb (Mint, Ubuntu) and an .rpm (Fedora). It sits in the taskbar (Mac: the menu bar) as a slim strip with the task's time and today's total (look picked in General › Timer and sound › Floating tracker › Strip style), Stop and Done; click it for the task name and ⇄ Extra Task, starts with your computer and signs in by itself through the extension. General › Timer and sound › Floating tracker › \"Where the timer shows\" picks Floating window, Taskbar, Both or Neither and is remembered; the app's own tray menu can hide it or stop it starting with the computer." },
    { id: "togglefloat", title: "Show or hide the floating timer with a shortcut", tab: "general", card: "Keyboard shortcuts",
      keys: "shortcut hide show toggle floating timer window alt shift 4 keyboard open close float",
      a: "Press Alt+Shift+4 (Mac: Control+Shift+4) - it opens the floating timer whether or not a task is running, and closes it if it's open. It reopens where you last had it. Change the keys in General › App › Keyboard shortcuts › Change shortcuts." },
    { id: "shortcuts", title: "Change keyboard shortcuts", tab: "general", card: "Keyboard shortcuts",
      keys: "shortcut keyboard hotkey keys",
      a: "General › App › Keyboard shortcuts." },
    { id: "backup", title: "Back up settings or move them to another computer", tab: "general", card: "Drive Sync",
      keys: "backup sync google drive restore another computer new laptop transfer",
      a: "General › Backup and sync › Drive Sync keeps your settings in your Google Drive (sign in on the other computer too). Backup & restore saves or loads a file instead." },
    { id: "sitedownme", title: "A site shows as down only for me (it works for others)", tab: "sites", card: "Site monitor",
      keys: "site down only me just me false alarm works for others wordfence firewall blocked ip security plugin imunify sucuri cloudflare captcha bot check rate limit notification repeatedly frequent",
      a: "Site monitor fetches each site every few minutes, which a site's security (Wordfence, Imunify360, Sucuri, a firewall, Cloudflare or SiteGround's bot check) can mistake for a bot and block - for your computer only. With the blank-page check turned on for that site, the extension recognises the block page and shows a note like \"Wordfence blocked this computer (site is up - not an outage)\" instead of an alarm. If the firewall drops the connection without a page, it looks the same as an outage from your computer: ask whoever manages the site to allow your office's IP." },
    { id: "mention", title: "Mention someone in a comment (@name)", tab: "dashboard", card: "Tasks",
      keys: "mention at @ tag notify someone teammate comment name ping floating window task details exact name spelling suggestions list pick choose right person",
      a: "Type @ and the start of their name in a comment - in a task's details, a waiting comment, Bulk edit or the floating window - for example @sam. A list of the matching people (with their email) opens: ↑/↓ and Enter, Tab or a click puts in their full name, so you can be sure it's the right person. You don't need the exact name or spacing: it becomes a real ClickUp mention of the one person it can mean, so they get ClickUp's notification. In the floating window, typing @swa shows who it matches and Tab fills in the full name; after posting it says who was mentioned, or that a name matched no one or more than one person (then type more of it)." },
    { id: "defender", title: "Windows Defender says the download is a virus", tab: "general", card: "Version and updates",
      keys: "virus trojan defender antivirus windows security threat blocked quarantine fauppod malware unsafe flagged zip download warning false positive sha256 hash",
      a: "A newly published zip that nobody has downloaded before, and that isn't code-signed, is sometimes flagged by Windows Defender by guesswork - a name ending in !cl (like Trojan:Win32/Fauppod.A!cl) is a cloud guess, not a known virus. Check your file is the real one: in PowerShell run Get-FileHash on the zip with -Algorithm SHA256 and compare it with the SHA-256 printed at the bottom of that version on the GitHub Releases page. If they match, it is exactly what was published. Only download it from the Releases page, or let the extension update itself." },
    { id: "update", title: "Update the extension or turn on automatic updates", tab: "general", card: "Version and updates",
      keys: "update version upgrade automatic install new auto update not working background tab tab opens closes by itself notification notifications annoying update available pop up stop",
      a: "With automatic updates on (the default) you get no \"Update available\" pop-ups - it installs by itself; only a click Chrome needs to finish an install, or an Important update still not installed a day later, notifies you. General › App › Version and updates: Check for updates, and set up automatic updates once (choose the extension's folder, pick Allow on every visit). After that a new version installs by itself - if Chrome only allows it from a tab, a tab opens in the background (your own tab stays in front), installs, and closes by itself." },
    { id: "rollback", title: "Go back to an older version", tab: "general", card: "Version and updates",
      keys: "older version rollback downgrade previous",
      a: "General › App › Version and updates › Other versions…, pick one and press Install this version. Your settings are kept." },
    { id: "ar", title: "Log in to Agent Router accounts automatically every day", tab: "agent", card: "Your accounts",
      keys: "agent router login account daily credit retry retries stopped failed wrong password not logging in needs you next try tries again backoff flagged rejected",
      a: "Open Agent Router, add your accounts, and it logs them in once a day by itself. A login that fails is tried again later, waiting longer each time - an hour, then six, then a day, then three days at most - so repeated failed sign-ins cannot get the GitHub account flagged. The account says when the next try is due. When the saved sign-in itself is the problem (wrong password, a 2FA code GitHub will not accept, a missing or invalid TOTP secret) it stops trying on its own and says so, because no amount of retrying would help: fix the account in Manage and press Run, or log in yourself in the tab it left open and press \"I logged in\"." },
    { id: "arbatch", title: "When does the Agent Router \"batch is open\" notification come?", tab: "agent", card: "Notifications",
      keys: "agent router batch quota notification claude ready usable release window 7:45 4:45 beijing wrong time false fresh quota credit",
      a: "Only inside a release window: Agent Router hands out Claude and GPT in two batches a day (10:00 and 19:00 Beijing time, 7:45 AM and 4:45 PM in Nepal; the notice shows your own time). Quota credited at another hour - whenever the daily login ran - waits and is announced at the next batch, so the notification never says Claude is ready when it is not. Turn it off with \"Notify me when a new Agent Router Claude/GPT quota batch opens\"." },
    { id: "schedcomment", title: "Post a comment at a set day and time", tab: "dashboard", card: "Tasks",
      keys: "schedule comment later time date send at post later tomorrow monday morning delayed timed comment roadblocked not completing status change set status roadblock schedule status",
      a: "Open the task's details › Comments, write the comment (an @name works) and press ⏰ Send at…. Pick the day and time (it starts at the next working day, 9:00 AM) and press Schedule. It waits in the amber box (⏰ Scheduled - posted on …) with Send now, Edit (change the text or the time) and Delete, and is posted at that time without completing the task. Next to the time you can also pick Set status (e.g. roadblock): the status is changed first, then the comment is posted. It's sent while Chrome is open, or as soon as it opens; if ClickUp refuses, it tries again every 5 minutes, up to 6 times, then tells you." },
    { id: "heldcomment", title: "Send a comment automatically when I complete a task", tab: "dashboard", card: "Tasks",
      keys: "comment later send when complete completed done remind forget unsent draft comment pending waiting queue schedule comment auto send mention finish task",
      a: "Open the task's details, write the comment (an @name works) and press \"Send when I complete it\" instead of Comment. It waits there (amber box) with Send now, Edit and Delete. When you start the task you get a reminder that it's waiting; when you press Complete you're asked Send & complete / Complete without it / Cancel - or pick \"Send it automatically\" in its box and it's posted just before the task is completed. Completed in ClickUp itself or by changing its status? An automatic one is posted within about 5 minutes (Chrome has to be open on this computer), and for the others you get a notification with Send it now. A comment you left unsent in ClickUp itself can't be seen by the extension: copy it into the task's comment box here once." },
    { id: "sitestale", title: "Site monitor says \"Not checked for 4h 25m\" (or didn't warn me a site was down)", tab: "sites", card: "Site monitor",
      keys: "site monitor stopped checking not checked for hours last check old stale no alert didn't notify missed outage monitor dead useless frozen last checked 12:59 behind out of date catch up stalled",
      a: "A row in amber (\"⌛ Not checked for 4h 25m · was Up at 12:59 PM\") means exactly that: the status next to it is from the last real check, not from now, so the site could have gone down since. Opening Site monitor while it says that starts a fresh check on its own. It happens when Chrome was closed or the computer was asleep - nothing is checked then - and the extension catches up quietly on waking. If it had stopped while you were actually using the computer, you also get one \"Site monitor had stopped checking\" notification saying how long for, and it checks again straight away; you don't have to reload anything. Press \"Check all now\" any time you want an answer this second." },
    { id: "sitesnooze", title: "Stop alerts for one unstable site for a while", tab: "sites", card: "Site monitor",
      keys: "snooze mute pause silence site alerts notifications unstable flapping down up again one site temporarily stop annoying open site link url",
      a: "In Site monitor, each site has a Snooze… menu: 1 hour, 4 hours, until tomorrow 9 AM, 3 days or a week. The site is still checked and shown (\"🔕 alerts snoozed until …\"), it just doesn't notify you; Unsnooze brings the alerts back. Click a site's address to open it." },
    { id: "companyevents", title: "Add a company event or holiday that reminds everyone (Admin)", tab: "admin", card: "Company calendar & events",
      keys: "event program meeting notice announcement holiday work from home company calendar remind everyone broadcast all users dashain party admin schedule",
      a: "Admin › Calendar › Company calendar & events: pick Event / notice, Holiday, Half day (the morning is worked: everyone's target, rating and Teams numbers expect half that day) or Work from home, a title and the day (the extension's calendar); for an event also a time, a note and when to remind everyone (a day before, 1 hour before, 15 minutes before, at the time). Add & publish saves it to the shared settings file - everyone's calendar shows it within a few minutes and their reminders go off at those times. Edit or Remove it from the list the same way (needs the Admin GitHub token)." },
    { id: "sites", title: "Check whether client websites are up", tab: "sites", card: "Client Site Uptime Monitor",
      keys: "website site uptime down monitor",
      a: "Open Site monitor › ⚙ Set up the list of sites and add them, one per line (Auto-detect from ClickUp finds your clients' sites), then Save sites. The numbers on top show how many are up, need a look, are slow, have heavy pages or an old WordPress; click one to list just those sites, again for all." },
    { id: "blankpage", title: "Detect a site that's up but shows a blank or error page", tab: "sites", card: "Client Site Uptime Monitor",
      keys: "blank page white screen empty site 200 but blank broken critical error database error fatal error site looks up but empty",
      a: "Nothing to switch on: every automatic Site monitor check (every 5 minutes) also looks at the page. A site that answers but sends an empty page, a WordPress critical error or a database error then shows ⚠️ Blank page and you get a notification." },
    { id: "wrapup", title: "End-of-day wrap-up (plan tomorrow)", tab: "dashboard", action: "wrapup",
      keys: "wrap up end day tomorrow plan standup time 4:49 4:45 11:59 futsal half day",
      a: "Opens the wrap-up: what you did today and what moves to tomorrow. It opens by itself at 4:49 PM on weekdays, at 4:45 PM on the futsal day (Wednesday, or the day you picked on the Check out reminder) and at 11:59 AM on a half day. Change the normal time at the bottom of that page." },
    { id: "trackerupdate", title: "Let ClickUp Tracker update itself", tab: "general",
      k: "taskbar tracker auto update automatic new version install itself ranky app",
      a: "To restart or close ClickUp Tracker, right-click Ranky and pick Restart ClickUp Tracker or Quit ClickUp Tracker at the bottom (0.8.0, Electron version 0.7.3 and newer). ClickUp Tracker updates itself on Windows, Mac and Linux: it downloads a new version, checks it, and installs it right away while you work, then opens again a moment later (up to version 0.7.4 it waited for a 2-minute break). An open Ranky chat or a reminder waiting for your answer holds it back. To do it at once, right-click Ranky or its tray icon › Update to the new version now. Untick Update by itself there to turn it off. An older version has to be updated once by hand (General › Timer and sound › Floating tracker)." },
    { id: "dailyupdate", title: "Send the Daily Tasks Update to #daily-task-update in Slack (now or by itself)", tab: "dashboard", action: "wrapup",
      keys: "daily tasks update slack send post daily-task-update channel standup automatically schedule time every day wrap up",
      a: "Wrap up the day › Daily Tasks Update: Send to #daily-task-update posts the text in the box in that Slack channel as you (through the Slack sign-in the extension uses - connect it in Clients first), and says when it was sent with a link to it. Tick Send it to #daily-task-update by itself on weekdays at, and pick a time: it's scheduled in Slack itself during the day, so Slack posts it at that time even if your computer is off or asleep by then (the line under it says when Slack has it; Chrome has to have been open that day, and the text is renewed about every 5 minutes while it is). On a half day (the office's, or your own leave for the afternoon) it goes at 12:30 PM. Not on weekends or company holidays - your edited text if you changed it that day, otherwise the tasks you completed today, each with Click Here links (Click Here 1, 2 … when there are several) taken only from its File: field (Pre File and other links in the description are left out), plus an In Progress list under each project for the tasks you are leaving in progress (carried on tomorrow); nothing is posted when nothing was completed or left in progress. You get a notification either way." },
    { id: "dept", title: "See a team's or department's tasks", tab: "clickup", card: "Department Creator",
      keys: "team department people others colleagues members",
      a: "ClickUp setup › Connection › Department Creator: make a department, then pick it in the task filter." },
    { id: "connect", title: "Connect ClickUp or change the workspace", tab: "clickup", card: "ClickUp connection",
      keys: "logout log out sign out switch account connect clickup token workspace sign login",
      a: "ClickUp setup › Connection." },
    { id: "phonetimer", title: "Start or stop the timer from my phone", tab: "clickup", card: "Start or stop the timer from your phone",
      keys: "phone mobile shortcut home screen iphone ios android shortcuts macrodroid http shortcuts timer start stop extra task token api key clickup direct home screen icon widget",
      a: "ClickUp setup › Phone timer. The card shows your workspace id and the Extra Task id and gives you two ready-to-paste sets of steps: \"Copy iPhone steps\" builds a start and a stop shortcut in Apple's Shortcuts app, \"Copy Android steps\" builds the same two in the free HTTP Shortcuts app. The phone sends the request to ClickUp itself, so nothing has to be open on your computer, and the extension picks the change up on its next sync (or as soon as you open the popup). \"Copy my token\" puts your ClickUp token on the clipboard for the Authorization header, and \"Test the connection\" checks the token and workspace against ClickUp before you build anything. The phone shortcuts only start and stop the timer, so the task's ClickUp status is not changed: the keyboard shortcut Alt+Shift+1 does that too." },
    { id: "guidevideos", title: "Watch the guide videos (one for each part of the extension)", tab: "guide", card: "Guide videos",
      keys: "video videos watch tutorial learn walkthrough animation show me how play training new user confusing",
      a: "Guide & Help › Guide videos: 15 short animated walkthroughs - your day, new tasks, search, moving tasks, the daily update, Built-in tracking, Slack, What's Next, Clients, Reminders, Insights, Teams, Site monitor, settings and Ranky. Press ▶ at the top of any page for the one about that page. ← and → go step by step, Space pauses, Esc closes. A how-to found with Ctrl+K has ▶ Watch when there is a video for it." },
    { id: "guidetab", title: "New here? How to start using the extension", tab: "guide", here: false,
      keys: "guide getting started start new user first time how to use tutorial onboarding connect clickup api token pk_ setup walkthrough demo help",
      a: "Open Guide & Help in the sidebar: how to connect ClickUp (avatar › Settings › Apps › API Token › Generate › Copy, then ClickUp setup › paste › Save & connect - shown in a short animation), the one-time steps (Drive sync, notifications, pinning, the taskbar timer) and a tour of each tab." },
    { id: "slacktab", title: "Where is everything Slack?", tab: "slack",
      keys: "slack tab slack messages slack settings connect slack client channels tagged mentions @channel one-time codes client notices",
      a: "Slack in the sidebar holds it all: Waiting on your reply (messages that tag you or @channel, not answered yet, with Done), Client channels (connect Slack and match each client to its channel) and Slack settings (@channel listing, copying one-time codes, client notices)." },
    { id: "uitheme", title: "The sidebar, collapse it, open it on hover; the look", tab: "dashboard", here: true,
      keys: "theme studio new look redesign sidebar collapse expand fold icons rail open on hover hover sidebar groups top bar health pill calendar look and feel",
      a: "The dashboard's sidebar is grouped into Work / Monitor / Settings / Help. The round arrow on the sidebar's edge (top) folds it to icons, and opens it again. To have the collapsed sidebar open while the mouse rests on it, tick ◐ (top right) › Open the collapsed sidebar on hover. The top bar holds the page title, search (Ctrl K), the calendar and one health pill with the status chips (point at it). Colours: ◐ › Light / Dark and the palettes, including RankMeTop." },
    { id: "slackreply", title: "Reply to a client's Slack message, pin it or mark it done", tab: "slack", card: "Waiting on your reply",
      keys: "slack reply answer respond thread pin mark done open in slack search filter tagged channel client",
      a: "Slack › Waiting on your reply: search, or filter by All open / Tagged you / DMs / @channel / Pinned / Done and by client. Messages show with their links, @names and emoji; a long one has View more. Each message has Open in Slack, Reply (posted in its thread with your own Slack sign-in), Pin (kept at the top here) and Mark done (Back to open undoes it). Mark done and Reply also mark the conversation as read in Slack up to that message, the same as opening it there; newer messages stay unread. The reply box has @ to tag someone, an emoji picker, bold / italic / link, and keeps the formatting of text pasted from an AI chat." },
    { id: "slackdms", title: "See Slack direct messages waiting on me", tab: "slack", card: "Waiting on your reply",
      keys: "slack dm dms direct message private message group dm unanswered",
      a: "Slack › Waiting on your reply › DMs: your recent direct and group messages that you haven't answered yet are listed with the channel messages (checked every 10 minutes), with the same Reply, Pin and Done." },
    { id: "slackquick", title: "React 👀 / ✅ or say On it to a Slack message straight from the notification", tab: "slack", card: "Slack settings", to: "#slackNotifyOn",
      keys: "slack notification react reaction eyes 👀 check ✅ white check mark on it looking into it reply quick buttons tagged mention dm direct message check every minutes interval how often",
      a: "Slack › Slack settings › Notify me when a message tags me or I get a DM (on by default). A new one shows as a notification with two buttons: 👀 adds the 👀 reaction, On it replies “Looking into it” in its thread - both as you. Click the notification itself (not a button, not ✕) for a small card with 👀, ✅ (adds ✅) and On it, plus Open in Slack. Slack is checked every 2 minutes; type a bigger number (e.g. 5 or 10) for a slower check. Only messages that arrive after it's switched on are notified. Chrome allows only two buttons on a notification, so ✅ is on the card." },
    { id: "slacksla", title: "Get reminded about a Slack message I haven't answered", tab: "slack", card: "Slack settings",
      keys: "slack reminder reply by sla 15 minutes unanswered remind me later already addressed notification",
      a: "Slack › Slack settings: tick Remind me when a message that tags me, or a DM, is still unanswered after N minutes (15 by default; off until you tick it, since Slack already notifies you). From then on you get one notification per new message with Already addressed (marks it done) and Remind me later (asks again after the same time). It never repeats by itself." },
    { id: "monthlyreports", title: "Keep each client's monthly reports from Slack", tab: "files", card: "Monthly reports",
      keys: "monthly report reports slack download save client history growth analysis report files collect",
      a: "Clients › Monthly reports: every report posted in a client's Slack channel (its name says report, or a month and year) is saved once to that client's files - in their folder with the ClickUp Tracker app, otherwise in Clients › From Slack. New ones are picked up after each Slack check; Collect from Slack now does it straight away. Each client's list shows the month, the file and Open in Slack." },
    { id: "myreports", title: "Keep my own report links or files for each client", tab: "files", card: "Monthly reports",
      keys: "my report document google doc sheet link attach report file own reports one doc tab per client",
      a: "Clients › Monthly reports: paste one link in My report document (e.g. your Google Doc with a tab per client) and Save - Open my report document then opens it. To keep a report for one client, type the client in Add a report, paste a doc / sheet / any link or press 📎 File to attach one, and press Add. It shows in that client's list as your link or your file, with Open and ✕." },
    { id: "sitedetail", title: "See how one client's site is doing (graphs, what to fix)", tab: "sites", card: "Client Site Uptime Monitor",
      keys: "site detail graph trend uptime history reply time pagespeed page size compressed what to fix next seo progress site health",
      a: "Site monitor: click a site's name (Details ›). It opens its page on Overview, with a card per part (KPI targets, SEO wins, Performance, Search & traffic; click one to open its tab) and below them: status, uptime, reply time, PageSpeed, page size (and how much is sent compressed), DOM, 30-day graphs filled in day by day, whether it is improving or getting worse, and a What to do next list (fix now / soon / nice to have)." },
    { id: "pagespeedcard", title: "See a site's PageSpeed score with LCP, CLS and TBT", tab: "sites", card: "Client Site Uptime Monitor",
      keys: "pagespeed page speed performance score lcp cls tbt fcp speed index core web vitals lighthouse test now ring",
      a: "With the free key in Site monitor › Tools › PageSpeed settings, every site is tested by itself (a few sites every 5 minutes, mobile and desktop, again every 3 days unless you change it there) and the last result stays shown until the next test. Results are shared through the team hub, so a site anyone on the team tested shows for everyone (and isn't tested again until it's due). The Page column shows two rings, mobile then desktop (hover one to see which; green 90+, orange 50-89, red under 50), and Testing speed… while one runs. Click the site's name: the Performance card shows Core Web Vitals from real visitors, one row for mobile and one for desktop (Passed, Needs work naming the metric, or No data when Google has too few visitors), and, side by side, mobile and desktop scores with LCP, CLS, TBT, FCP and Speed Index on green / orange / red bars. Test now re-tests that one site." },
    { id: "psisettings", title: "Change how often PageSpeed re-tests, or average several runs", tab: "sites", card: "Client Site Uptime Monitor",
      keys: "pagespeed settings how often retest days interval average runs steadier score limit quota per client",
      a: "Site monitor › Tools › PageSpeed settings: Test every site again every N days (3 by default) and average N runs into one score, for every site. A client can have its own number of runs: click its name and change Average … runs in its Performance card. Tests stay within Google's free limit (at most 8 requests every 5 minutes); Test now on a site's page re-tests it straight away." },
    { id: "psitune", title: "Try tuning a site's PageSpeed (score calculator)", tab: "sites", card: "Client Site Uptime Monitor",
      keys: "try tuning score calculator lighthouse what if drag sliders fcp lcp tbt cls speed index biggest win improve score",
      a: "Site monitor: click a site's name, then 🎛 Try tuning in its Performance card. Pick Mobile or Desktop and drag FCP, Speed Index, LCP, TBT or CLS: the ring shows the score that would give (Lighthouse's own formula), each metric shows its points, and Biggest win says which fix adds the most. Reset goes back to the last test." },
    { id: "totop", title: "Get to the top or bottom of a long page", tab: "dashboard", here: true,
      keys: "back to top go to top go to bottom scroll up down long page arrow button",
      a: "On any long page or tab of the extension, round buttons appear at the bottom right: ↓ goes to the bottom while a lot is still below, ↑ goes back to the top once you are well down." },
    { id: "gdata", title: "See a client's Google clicks, rankings and visits (Search Console + GA4)", tab: "sites", card: "Client Site Uptime Monitor",
      keys: "google search console gsc google analytics ga4 connect clicks impressions position rankings visits organic traffic growing dropping client report progress",
      a: "It comes from the team hub, so nobody signs in to Google: whoever runs the hub adds the Google data permissions once (Admin › Team hub › How to update the hub) with an account that can see every client's properties. If the hub can't, Site monitor › Tools › 📈 Google data lets you connect your own Google account(s) instead. Each client's site is matched to its Search Console and Analytics property by its domain. Click a client's name: Search & traffic shows Google clicks, impressions, average position, CTR, organic and all visits, users and key events for the last 28 days against the 28 before (growing or dropping), daily lines, top searches and top pages. Change the property there if the match is wrong; ↻ Refresh reads it again. Clients are read in the background a few at a time, so their pages usually open with the charts already there; each is kept about 12 hours." },
    { id: "gdatahub", title: "Add a Google data hub (clients' Search Console / Analytics on another Google account)", tab: "admin", to: "#hubGd",
      keys: "data hub google account search console analytics team hub other account seo account no properties",
      a: "Admin › Team hub › Google data hubs: in Chrome signed in as the Google account that sees your clients, press Copy the data hub script (a new Apps Script project opens), paste it into Code.gs, paste Copy the manifest into appsscript.json, then Deploy › New deployment › Web app (Execute as Me, access Anyone) › Authorize. Paste the Web app URL here and press Add. One per Google account that holds clients." },
    { id: "clientwins", title: "Find a client's wins for the monthly report", tab: "sites", card: "Client Site Uptime Monitor",
      keys: "client wins monthly report positive comparison organic leads month quarter last year copy for report",
      a: "Site monitor: click the client's name › Client Wins. It checks organic leads first (last complete month, then the last 2 months, then the last quarter - each against the period before and the same period last year) and only falls back to visits, clicks and the like if leads didn't rise anywhere. Wins show as counts with exact dates; Copy for report copies them. All numbers (internal) shows every comparison, up and down, for your own checks." },
    { id: "trackeredit", title: "Edit a task's dates, estimate, time or details from the ClickUp Tracker (taskbar app)", tab: "guide", card: "Install the ClickUp Tracker (taskbar app)",
      a: "Point at the tracker strip: the card has 📅 Start and 📅 Due (a small calendar), ⇄ Extra and 👥 Meeting (tracks a meeting on the daily Extra Task). In its Overall line, double-click the tracked time to add time you forgot to track (e.g. 30m), or the estimate to change it (e.g. 1h 30m). The strip's ✓ stops the timer, sets the due date to today and completes the task. The bigger view (⤡) has Details - name, status, priority, dates, estimate, add time, description (double-click it to edit) - with Save, and ＋ New task (also in the ▾ menu) to create a task like the dashboard's; the note and comments are under Note & comments (Show)." },
    { id: "gdatareader", title: "Google data says the daily limit was reached / keep Search Console numbers coming for everyone", tab: "sites", card: "Client Site Uptime Monitor",
      a: "In the Chrome profile signed in to the Google account that sees the clients' Search Console and Analytics: Site monitor › Tools ⋯ › Google data › Connect Google, then tick Read Google data for the whole team. Every 4 hours (or Read now) that profile reads the properties and each monitored site's numbers with its own sign-in and sends them to the team hub, which shares them with everyone. Browser reads aren't counted against Apps Script's daily limit (which other scripts on the same Google account can use up). Keep that profile open on one computer." },
    { id: "whatsnext", title: "Turn technical audits into What's Next tasks for one client or many (review, edit, then fill the workbook tab)", tab: "whatsnext", card: "What's Next",
      a: "Sidebar › What's Next (or a client's Site monitor › Export report ▾ › What's Next tasks). Open 📥 Create tasks from your files (❓ How it works at the top walks through every step). The review has the same columns, in the same order, as the What's Next sheet. Pick The client's own files (they are found for you) or A file I have. For your own file, step 1: drop the audit HTML and/or XLSX files, for one client or many at once (or paste Drive links). A strategy / roadmap HTML, or a link to a Google Sheet strategy tab, works too: pick your department (Technical, On-Page, Off-Page & Local, Content, Design or All) and only its items become tasks. each file is matched to its client by name or domain, and the table shows the client and sheet link to check or change (remembered). All clients in one workbook with a tab per client? Paste that workbook once: each client's tab is found by its name (case, spaces and initials like Zed HC for Zed Heating Co don't matter). Under 🗂 Clients' What's Next tabs › Import many from a clients sheet you can load one Google Sheet listing every client with its Original What's Next link and, optionally, a Staging What's Next column for the client's own staging tab. Set Tasks a week, the First week (calendar) and the Assignee; Fill the What's Next tab is ticked, CSV file only if you want it. Create tasks, then the Review shows every column that goes in, with the Tab it will fill (change it in the Tab menu). Edit any cell (Task, Category (Technical by default), Priority, Status, Client Description, Task Description, estimate, assignee), click a task's week to move it (calendar), or use ⧉ to duplicate and 🗑 to delete a task (click twice), and + Add a task for one of your own. Each task's Client Description and Task Description sit on a line under it; the tasks already in the sheet are folded in each week's heading (show them / hide). Tick rows (or open ✎ Change many at once) and change them together: Set Assignee, Category, Priority, Status or Estimate, Move to week, Duplicate, Leave out / back, Delete, Rewrite Client Description (AI), Find & replace. Nothing ticked = all rows. Undo (or Ctrl+Z) takes back changes step by step. The table is grouped by week: shaded rows are the tasks already in the original tab, and each week heading counts them plus the new ones, so you can balance the weeks. Drag a task by ⠿ onto another task or week heading to move it; Close week gaps moves later weeks up when a week is empty. Category, Priority and Status are dropdowns with the sheet's own choices and colours. The Task Type column stays empty. Tick Don't ask about empty fields to fill without the reminder. Open Sheet preview under the table to see the rows as they will look in the tab (blue separator, week labels). The example boxes under Where new tasks go and Clients sheet show what each choice does.  Empty fields are yellow. Each client's original What's Next sheet is only read (columns, order, formats, weeks). ⚙ Where new tasks go (set once, folded under Create tasks): One staging workbook, a tab per client (default; leave its link empty and one is made and remembered; each client's tab is a copy of its original tab, so copy and paste back lines up column for column), or A copy of each client's workbook (made once, reused). To write straight into a client's real tab, tick Write straight into the original for that client (off by default). Each client's review also has Staging What's Next (this client): paste a link to that client's own staging tab (that exact tab is filled, whatever its name), or leave it empty for the shared staging workbook; Open its staging tab appears after a fill. The original's tab is followed by its name Whats next (any case): if it is renamed, duplicated or deleted, the review says so in an orange box and the saved link moves to the right tab. To use another tab on purpose (for example Copy of Whats next), pick it under Original tab: your pick is kept for that client. Fill says which rows were added; select those rows, copy, and paste them into the original at the same week. The tasks stay saved, so Fill again works any time with no new AI." },
    { id: "wndept", title: "Make What's Next tasks for my department (On-Page, Off-Page, Local, Content, Design, Technical, Developer)", tab: "whatsnext", card: "What's Next",
      keys: "department on page off page offpage onpage local content design developer dev technical strategy roadmap file category my team other departments",
      a: "What's Next › 📥 Create tasks from your files: pick your Department at the top (Technical, On-Page, Off-Page & Local, Content, Design or All departments), drop your strategy, roadmap or audit file (or paste its Drive link), set tasks a week, first week and assignee, then Create tasks. A strategy file gives only your department's items (Local items go to Off-Page; All departments keeps every item under its own Category). Technical findings a developer has to change code for become Category Developer. Client Description is made but starts unticked: tick it (top box for every task, or per task) to send it to the sheet. Task Type is left empty. Check every row in the review, then Fill. Fill/CSV and where new tasks go are under ⚙ More options." },
    { id: "wnstrattab", title: "Make What's Next tasks from a strategy tab in Google Sheets", tab: "whatsnext", card: "What's Next",
      keys: "strategy tab google sheet strategist what next strategist sub-tasks department pre-description link gid",
      a: "Open the strategy tab in the client's workbook (columns Tasks, Pre-Description, Sub-Tasks, Department) and copy its link, so it ends in #gid=…. In What's Next › 📥 Create tasks from your files, paste it in the Drive links box, pick your Department, set tasks a week, first week and assignee, then Create tasks. Only rows for your department become tasks (Dev rows count as Developer under Technical; All departments keeps every row). Each real sub-task becomes its own task; notes like 1 Task Should be Fine don't. The strategist's text becomes the Pre Description. A strategy has no estimates, so fill them in the review, and read the review notes for rows with a reply (like the client saying no)." },
    { id: "wncdtick", title: "Leave Client Description empty for some or all What's Next tasks", tab: "whatsnext", card: "What's Next",
      keys: "client description tick untick check uncheck all skip leave empty not now column",
      a: "What's Next › Review before filling: untick the box next to the Client Description heading to leave it empty on every task, or untick Add above one task's Client Description. The sheet gets an empty cell; the text stays in the review (struck through), so ticking it again puts it back." },
    { id: "wnstaging", title: "Set my What's Next staging workbook once (follows me everywhere) and take back a Fill", tab: "whatsnext", card: "What's Next",
      keys: "staging workbook link tab per client shared team default use it remove undo revert delete rows fill added take back wrong formatting",
      a: "What's Next › 📥 Create tasks › ⚙ More options › Where new tasks go › One staging workbook, a tab per client. Paste your staging workbook link once: it's kept in the team hub for you, so every Chrome profile and laptop uses it. Each client always goes into its own tab (the same one every time, even if you rename it; a new tab named after the client if it has none). Tick Share it as the team's default to offer it to others; anyone without their own sees it with a Use it button. After a Fill, if the rows look wrong, press 🗑 Remove what this Fill added on that client's card (click twice): only the rows that Fill wrote are deleted, rows already sent to ClickUp stay, and the tasks stay in the review to fill again." },
    { id: "wntabs", title: "Save a client's What's Next tab (original and staging) and see a task's row in it", tab: "whatsnext", card: "What's Next",
      keys: "whats next tab link original staging add client sheet row sync share team shared empty task description why description empty clients sheet 3 clients",
      a: "The list has a search and a tick, Only my clients. Sidebar › What's Next › 📁 Clients › + Add clients: type the client (as its ClickUp list is named), paste its original What's Next tab link (open the tab first so the link ends in #gid=…), optionally its staging tab, and click Add. It's shared with the whole team through the team hub: once anyone adds a client, everyone's extension has it (the list shows who added it). A sheet you used in a fill is shared the same way by itself when its tab is called What's Next, and Remove asks first, then takes it off for everyone. Then open any of that client's tasks (click it): next to Open in ClickUp you get What's Next ↗, Staging ↗ and 👁 Sheet row, which reads the original tab (read only) and shows this task's row cell by cell, saying whether its Task Description cell is empty in the sheet or was filled and lost later. The Clients sheet box below is only for one sheet that lists many clients; pasting a single What's Next tab there is refused and changes nothing (Forget this list clears a wrong list). When the team renames last week's tab (Whats next dec 7) and duplicates a fresh Whats next, What's Next ↗, Sheet row and Send follow the tab called Whats next on their own; a tab you picked by hand stays." },
    { id: "wnsync", title: "Send a ClickUp task to What's Next, or sync a client's What's Next tab with ClickUp both ways", tab: "whatsnext", card: "What's Next",
      keys: "two way sync send to whats next compare with clickup sheet to clickup clickup to sheet test copy duplicate tab differences apply missing task",
      a: "One task: open it in the task panel. Next to What's Next ↗ it says whether the task is in that client's What's Next tab: ✓ In sync, ⚠ Differs (point at it to see what), or ClickUp only. Only a ClickUp-only task shows 📤 Send to What's Next: click it. You see the row as it will look in that client's tab (its own columns and format, under the task's week) and click Send; the row carries the ClickUp Task ID so it is never sent twice. Whole tab: Sidebar › What's Next › 🗂 Clients' What's Next tabs › ⇄ Compare with ClickUp. Choose the original tab or a test copy (duplicate the tab in the sheet and paste its link), then Compare: every difference is listed with Skip, Sheet ← ClickUp or ClickUp ← sheet (Set all changes every line), and ClickUp tasks missing from the tab can be ticked to add. Apply shows Saving… per line. The tab's Send?/Edit?/Delete?/Sync? boxes are never ticked, and rows without a ClickUp Task ID are only counted, not changed." },
    { id: "bulkreports", title: "Make Initial Technical Stats or Technical Win reports for many sites at once", tab: "sites", card: "Client Site Uptime Monitor",
      a: "Site monitor › Bulk reports (next to Check all now): pick Initial Technical Stats or Technical Win, tick sites from the monitored list (filter, All shown) and/or type URLs one a line, then Start. Each site becomes its own report in the Reports card, run one after another. A Technical Win uses the site's Initial Technical Stats doc found in Drive; sites without one are listed so you can do them one by one with the doc's link." },
    { id: "sitelive", title: "Update a client's site address to where it lives now (redirects, www)", tab: "sites", card: "Client Site Uptime Monitor",
      a: "Site monitor › Update from live (next to Save sites): each listed site is opened once (two at a time), its redirects followed, and where it now answers with 200 at another address (https://www. instead of https://, a new domain) that address replaces the old one in the list, which is saved. Sites that didn't answer or end on an error are listed and left as they are." },
    { id: "newtaskwn", title: "Create a task in ClickUp and What's Next at once, or in What's Next only", tab: "dashboard", card: "Tasks",
      keys: "new task what's next both apply to what's next only created by add row sheet send later create task clickup and what's next",
      a: "＋ New task, fill it in, then: Save & apply to ClickUp + What's Next (created in ClickUp, then added to the client's What's Next tab with its ClickUp Task ID), or Apply to What's Next only (added to the tab with no ClickUp Task ID, so the tab's Send? sends it to ClickUp later). Sent from the tab, ClickUp shows the sheet's account as Created by." },
    { id: "wnnext", title: "See and edit next week's tasks before they are sent from What's Next to ClickUp", tab: "dashboard", card: "Tasks",
      keys: "next week upcoming tasks not in clickup yet unsent what's next sheet waiting send row edit description pre file estimate before sent",
      a: "Dashboard › Filter › Next week (or any dates). Under 📄 Not in ClickUp yet are the What's Next tasks with your name that were never sent. They work like your ClickUp rows: click the estimate, the due date, the priority or the people right on the row to change them, or click the row for the details: assigned to, category, start date and the texts. Double-click a text to edit it, Ctrl+S saves. Every change is written into the sheet. Send ↗ opens the sheet at that row: pick Send there, and the list checks again when you come back. A row that is in ClickUp already (someone sent it, or made the task by hand: same name, client and week) isn't listed; a line says how many, hover it for which. Start, complete and time tracking work once the task is in ClickUp. ↻ reads the sheets again." },
    { id: "wnupdate", title: "Fix a task that Differs from What's Next, or edit its row in the sheet", tab: "dashboard", card: "Tasks",
      keys: "differs from what's next fix update row sheet send changed description status dates write clickup version to what's next sync one task double quotes doubled missing dropdown action chip edit sheet row cell",
      a: "Open the task (click it). When it says ⚠ Differs from What's Next, press 🔧 Fix it: ClickUp and the sheet's row show side by side. Pick the right side of each (ClickUp's is picked to begin with) and press ✓ Fix. It writes the sheet, ClickUp or both, cleans doubled quotes and puts missing dropdowns back. An empty Priority or Category gets a list to pick from (Normal, and the category most of your rows have, are picked to begin with). 👁 Sheet row shows the whole row: click a cell to change it, then Save to the sheet; Put missing dropdowns back restores Action, Category, Priority and the others. Open sheet ↗ opens the real sheet at that row. For a whole tab: What's Next › ⇄ Compare with ClickUp." },
    { id: "wnmismatch", title: "See all my tasks that differ from What's Next in one list", tab: "whatsnext", to: ".wn-mm",
      keys: "whats next mismatch differs from what's next list which tasks not matching sheet warning check now empty category priority",
      a: "What's Next › ⇄ Mismatches (also Insights › Health › Differ from What's Next) lists every task of yours whose row in the client's What's Next tab says something else: open ones and those finished in the last 14 days, with the row number and what differs. Click a task (or 🔧 Fix) to see both sides at once and put it right. What's Next in the sidebar shows how many there are (click it to open the list at the first one), and such a task has ⚠ after its name; its Warnings tab has Fix it and Not a problem. It is checked by itself a few times a day in work time; Check now reads the sheets again." },
    { id: "livesheet", title: "Open a Google Sheet inside the extension and edit it there", tab: "dashboard", card: "Tasks",
      keys: "google sheet live real format colours dropdown edit peek plain table row open sheet viewer request access",
      a: "Click any Google Sheets link: the real sheet opens in a window here, with its own colours and dropdowns, at the task's row when it was opened from a task. You can edit it if your Google account can edit that sheet; Google saves as you go. Plain table (top right) is a lighter, read-only view, for when Google asks you to sign in or request access; Live sheet goes back, and your last choice is remembered. Open in Google Sheets ↗ opens a full tab at the same row. Esc closes the window; while you edit a cell or have a Google menu open, the first Esc is for that." },
    { id: "wnleft", title: "See what is left in a client's strategy, roadmap, audit and KPI files, and add it without duplicates", tab: "whatsnext", to: ".wn-plan",
      keys: "left in files leftover tasks strategy roadmap audit kpi file checked already added already done view in file highlight source duplicate duplicated missing remaining fill month week january empty compare check files check all not needed",
      a: "What's Next › 📅 Is it planned? › Left in files › 🔎 Check files (or Check all), or for any client: 📥 Create tasks › The client's own files › pick the client. It reads the client's newest strategy, roadmap (cards or task tables) and KPI targets sent in Slack and the strategy, roadmap and audit tabs in its workbook. Files checked (one line, click it to open) shows each file with ✓ read or ✕ with the reason, so you know which ones to check yourself (a PDF, a picture or plain text has no task list it can read). Tasks you add to staging stay in the list until the original has them; Add to the original too opens the same rows, with your changes. Every item is compared with the What's Next tab and the client's ClickUp list, finished tasks too: Left to add = no such task; Look at these first = it, or one of its steps, reads like a task you have (by its name, or by what its description says was done), shown under it with ✓ finished when it is complete: press ✓ Already done if that task covers it. 👁 View in the strategy file (or roadmap, KPI file, workbook tab) opens the file here at that item, highlighted, so you can check it. ✓ Already done takes finished work off the list: it is kept at the bottom, with ↶ Put back; On hold or waiting = the file says so, so it isn't ticked; Already a task is folded at the bottom. The buttons on top switch department (yours is first; the number is what is left). An item that lists several jobs is split into tasks; Split does it for one with bullets. KPI targets not reached yet are ideas, not tasks from a file. For another file open Files checked and paste its Drive link or choose it from your computer. Tick what you want, pick Start in and Tasks a week in the row above the list, then Preview: a What's Next table with the same columns as the sheet and the rows already in it (Assignee takes several people: + Add person), ✓ ready or ⚠ with what is missing. Change anything there, choose the client's tab or the staging tab, and click Add. You then see only what was added: a button opens exactly those rows in the sheet, ↶ Take them out again removes them, and See what is left goes back to the list. The Assignee is filled from Teams: the client's team, and the person who has that role there (✎ Edit teams › Who does). An item the file gives to two departments (On-page and Local) is one row with both people; ⚠ says when nobody has the role. Change them if needed. Not needed hides an item for good (Show them again brings it back). The check matches words, so read the names before you add." },
    { id: "wnplan", title: "See if next week and next month are planned for you in every client's workbook (and get reminded early)", tab: "whatsnext", to: ".wn-plan",
      keys: "sheet format rows columns edit cell next week next month plan planned workbook tasks added assigned technical nobody empty reminder early gaps schedule what's next is it planned",
      a: "What's Next › 📅 Is it planned? looks in the What's Next tab of each of your clients (your team's clients, minus the ones you hid; paused ones are left out) and counts the tasks with your name for next week and each week of next month. Clients with nothing for you come first. Click a week to see its rows drawn like the Google Sheet, with the sheet's own columns and row numbers: My rows or The whole week, click a cell to change it, then Save to the sheet (ClickUp isn't changed). Open these rows in the sheet goes straight to them. ? means there are tasks of your kind (for example Technical) with no one assigned. My clients / All I worked on switches to every client you had tasks for in the last 5 weeks, and ✎ Choose my clients picks which ones are yours (tick, then Save). A ticked client without a What's Next sheet has a row too, with + Add its sheet. ↻ Check now reads the sheets again, ✕ stops checking a client (for example a paused one). A sheet that gives no answer keeps what was read before, says when that was, and is tried again by itself. With Remind me early ticked you get a notification from Wednesday (and again on Friday) when next week has nothing for you, and in the last 10 days of the month (again in the last 3) for next month. The Dashboard shows a line too. Clients without a What's Next sheet are listed below the table with + Add their sheets." },
    { id: "teamtime", title: "See what someone's tracked hours were spent on (a timer left running)", tab: "insights/teams",
      keys: "tracked hours details 102h too many wrong timer left running forgot stop time entries day by day person card click number clickable",
      a: "Insights › Teams › People (or a team's People tab): click the Tracked number, or open a person and click their Tracked card. You see every time entry day by day with its start, end, length and task, and entries longer than 10 hours on top, because those are most likely a timer that was left running, with what the total would be without them. The other cards open what is behind them too: Done, On time, Work done and File link added show the matching tasks. Everyone sees the total of tracked hours: an admin's computer shares it through the Team hub. The single entries of someone else can be opened only by an admin (Admin token)." },
    { id: "wnbulk", title: "Add many clients' What's Next tabs at once (shared with the team)", tab: "whatsnext", to: ".wn-obulk",
      keys: "what's next links many clients bulk paste import share team workbook tab link add clients",
      a: "What's Next › 📁 Clients › + Add clients › Paste many at once: one client per line, its name then its original What's Next tab link (and a staging link if any). Share these with the team saves each for everyone through the team hub. If a workbook has a renamed or duplicated copy, the extension follows the tab named exactly Whats next and the ⇄ What's Next check warns when several tabs look alike." },
    { id: "grpwncompare", title: "Check a client's tasks against its What's Next tab (and add a task or refresh from a client's heading)", tab: "dashboard", card: "Tasks",
      keys: "what's next compare sync conflict check client heading group new task refresh match differ only in clickup sheet",
      a: "Dashboard › Tasks, with clients picked (Clients menu) so the list has a heading per client: each heading has ＋ New task (the form opens with that client's list filled in), ↻ Refresh, and ⇄ What's Next. ⇄ What's Next reads the client's What's Next tab and lists which tasks are in sync, which differ (and what: name, status, dates, description...), which are only in ClickUp, and which What's Next rows have no ClickUp task yet. Fix differences on the What's Next page (Compare with ClickUp) or in ClickUp." },
    { id: "smartappcontrol", title: "Windows says “Smart App Control blocked an app that may be unsafe” (ClickUp Tracker won't install)", tab: "guide", card: "Install the ClickUp Tracker (taskbar app)", to: ".gd-sac",
      keys: "smart app control blocked app may be unsafe could not verify publisher okay only tracker install exe windows 11 turn off antivirus bitdefender kaspersky",
      a: "Smart App Control blocks every unsigned app and has no per-app exception, so the only way is to turn it off: Start › type Smart App Control › Smart App Control settings › Off (or Settings › Privacy & security › Windows Security › App & browser control). Then run the setup again (More info › Run anyway). Your antivirus (Defender, Bitdefender, Kaspersky...) keeps protecting the computer. Up-to-date Windows 11 (24H2/25H2) can switch it back on later; older versions needed a reset. Guide › Install the ClickUp Tracker has the steps." },
    { id: "trackerinstall", title: "Install the ClickUp Tracker taskbar app (Windows, Mac, Linux) - it says it's unsafe / damaged", tab: "guide", card: "Install the ClickUp Tracker (taskbar app)",
      a: "Guide › Install the ClickUp Tracker: pick Windows, Mac or Linux for the download and the steps. The app isn't signed, so Windows shows Windows protected your PC: click More info › Run anyway (and in Chrome's downloads, Keep anyway). On a Mac, move it into Applications and open it, then allow it in System Settings › Privacy & Security › Open Anyway, or paste the Terminal line shown there for your version: Rust xattr -cr \"/Applications/ClickUp Tracker Light.app\" && open \"/Applications/ClickUp Tracker Light.app\"; Electron xattr -cr \"/Applications/ClickUp Tracker.app\" (the Copy button copies it) and open it. On Linux, extract the Rust .tar.gz and open clickup-tracker-light; for the Electron one, chmod +x the AppImage, or install the .deb / .rpm." },
    { id: "trackeralone", title: "Use the ClickUp Tracker without the extension (connect ClickUp in the Tracker)", tab: "guide", card: "Install the ClickUp Tracker (taskbar app)",
      keys: "tracker not connected waiting for the extension only ranky shows no timer api token paste chrome closed standalone",
      a: "Click Ranky, then Connect ClickUp (or right-click the Tracker's icon by the clock › Connect ClickUp here), and paste your ClickUp personal API token: in ClickUp, your avatar › Settings › Apps › API Token. It is stored encrypted on your computer and only sent to ClickUp. On Linux, paste it into Ranky's chat. While the extension is away, Ranky's chat understands my tasks, track 2, track and part of a task's name, what am I tracking, stop, done, resume and meeting. The AI's answers, Slack, reminders and looks still need the extension. When the extension is there, it connects by itself." },
    { id: "gaanomaly", title: "Why does Analytics show a red data anomaly line?", tab: "sites", card: "Client Site Uptime Monitor",
      a: "Site monitor: click the client's name. Under the Analytics chart, a red line appears when one country brought a big share of the visits with almost nobody engaging (often data-centre bots, e.g. from Singapore) in the last 28 days or the 28 days before. It says how many visits, from where, their share and the engagement rate. Those periods' all-visit numbers are inflated; organic visits are less affected." },
    { id: "techreports", title: "Technical reports: Initial Technical Checklist, Initial Technical Stats, Technical Win", tab: "sites", card: "Client Site Uptime Monitor",
      keys: "technical checklist initial technical stats technical win monthly report crawl stats pagespeed screenshots google doc google sheet checklist tab https redirect canonical robots sitemap schema low value pages html sitemap",
      a: "Site monitor: click the client's name › 📄 Export report ▾. Initial Technical Checklist runs 14 checks (HTTPS, redirects, trailing slash, canonical, robots.txt, sitemap and whether it's submitted in Search Console, PageSpeed, Core Web Vitals, sitemap URLs, schema, viewport, low-value pages, HTML sitemap) and writes them into a Google Sheet made for that site in the reports folder, Status as a Pass / Fail dropdown (“Initial Technical Checklist - site”; a re-run updates it), or into a tab of one shared sheet if an admin set its link. Initial Technical Stats takes the PageSpeed (mobile and desktop) and Search Console Crawl Stats screenshots and makes a Google Doc; it's remembered for the site. Technical Win [Monthly Report] needs the site's Initial Technical Stats doc: when you tick it, it's looked up in Drive (named for the client, or in its folder) or the last one used is filled in; otherwise paste its link or attach the Word file. The Win doc is a copy of that Initial doc (the Initial itself is never changed), named Win Report - domain (as the tool names it): under each section's initial screenshot it adds Current Status (GSC score: Current Score) and today's screenshot, the crawl stats with today's numbers, and Current Status lines under Semrush and Site Structure to fill in by hand - the same steps as the team's Python tool. The Initial's sections are recognised in any case and spelling (PageSpeed Mobile / PSI: Mobile, CWV / Core Web Vitals, GSC Crawl Stats Score, Semrush, Site Structure), as headings or plain / bold text; any section it doesn't have is listed on the report card. An Initial that's a tab of a bigger doc can't be copied, so that one still gets a new Win doc built from the tab. Screenshot crops, scrolls, waits and image sizes are set by admins in Admin › Team hub › Technical reports › Advanced. A running or waiting report in the Reports card has Cancel. If a part fails, ↻ Retry runs only the failed parts again (what worked is kept). The Crawl Stats screenshot comes from the helper profile of the Google account that covers the site (Admin › Reports › Technical reports lists each account's domains); the sheet and Drive folder must be shared with the team hub's Google account. Leads report [Monthly Report] is the organic leads report." },
    { id: "seoaudit", title: "Run an SEO audit of a site (Word report and Excel list)", tab: "sites", card: "Client Site Uptime Monitor",
      k: "seo audit site audit crawl technical audit broken links redirects missing titles meta descriptions alt text headings score fix first excel issues word report orphan pages sitemap robots llms",
      a: "Site monitor: click the site’s name › 📄 Export report ▾ › SEO audit. Pick how many pages (up to 25 for a quick look, up to 600) and the AI for suggestions, then press Start audit. It reads 2 pages at a time with pauses, follows robots.txt and stops by itself if the site slows down or refuses, so a large site takes a while; it runs in the background and the Reports card shows each step, with Cancel. When it’s ready: ⬇ Word is the short report (score, what to fix first, errors and warnings, notices, everything checked), ⬇ Excel has every issue, link and page, and ➜ What’s Next opens the errors and warnings as findings to review and add. Suggested titles, descriptions and alt text are written by the AI when you press Word or Excel the first time, only from each page’s own text and pictures: check them before use. The checks and the score use no AI. Text that only appears after JavaScript runs isn’t seen; use Rendering check for that. Audits are kept for 7 days." },
    { id: "rendercheck", title: "Check how Google draws a client's pages (rendering check)", tab: "sites", card: "Client Site Uptime Monitor",
      keys: "rendering check javascript on off googlebot rich results test render lazy load hidden section faded animation word report screenshots pages to check which pages",
      a: "Site monitor: click the client’s name › 📄 Export report ▾ › Rendering check. The homepage is filled in; Find pages reads the site’s menu and sitemap and suggests one page of each kind (homepage, service, location, product, collection, blog, about, contact…), sorted by AI when it’s set up in General › AI and work › AI. Change a pick from its list, untick a kind, or add any page of the site by hand (also when no pages are found). The AI list picks the AI used to sort the pages and write each page’s short summary in the Word file: ★ Recommended (the best model for this from your own key in General › AI and work › AI, such as NVIDIA; all its text models are listed below it), Chrome’s built-in AI (the choice when there is no key), the usual General › AI and work › AI choice, or No AI. Tick “Also run Google’s Rich Results Test” for Google’s own screenshot (if Google asks “I’m not a robot”, its window comes forward for you). The check runs in a minimized window of its own (the pictures are taken at a fixed width, so its size doesn’t matter); Chrome’s “started debugging this browser” bar shows while it runs, and Cancel on that bar stops it. Run: each page is opened three times, one at a time, in a background tab. When it’s done, the Reports card shows ⬇ Download Word file (and 📂 Show in folder to open its folder): per page a table of sections that are missing, faded or empty for Google, then one page per issue with JavaScript ON | OFF | Google side by side, the cause and the fix. The Google column is Google's own screenshot, found at the same place on the page; a section past the end of that screenshot says Below where Google's screenshot stops instead of a stand-in picture. Each cause names what that section really has (a lazy background on its container or on a block inside it, lazy images, a widget's script) and quotes the page's own rules; a missing H1 is High. ↻ Retry runs a failed page again." },
    { id: "hubapprove", title: "Approve a new teammate in the team hub", tab: "admin", to: "#hubUsersCard",
      keys: "approve user new teammate waiting for approval google data not allowed unapprove team hub users",
      a: "Admin › Users: a copy of the extension that checks in for the first time gets the clients' Search Console and Analytics numbers, the technical reports and the team PageSpeed key only after an admin presses ✓ Approve on its row (Unapprove takes it away again). Until then its Site monitor says it is waiting for approval. The owner and admins never need it, and everyone already on the list when this arrived was approved automatically." },
    { id: "myreportfiles", title: "Send report exports into my own Google Doc or Sheet", tab: "sites", card: "Client Site Uptime Monitor",
      keys: "my own doc my reports doc my file own sheet my checklist sheet export into my doc tabs client tab monthly report doc",
      a: "Site monitor › a client's name › 📄 Export report ▾ › ⚙ My files: paste your own reports doc (a Google Doc) and/or your own checklist sheet (a Google Sheet), then Save. Exports then go only there: the Leads report becomes a new tab under that client's tab in your doc (found by name, e.g. Acme Plumbing; made if missing), and the checklist becomes a tab named after the site in your sheet. Initial Technical Stats and Technical Win always stay their own docs in the reports folder, made the way the team's Python tool makes them. Your own tabs are never changed. Share the doc and sheet with the team hub's Google account (shown there) as Editor. Leave both empty to use the team folder again." },
    { id: "exportreport", title: "Export a client's monthly report as a Word file", tab: "sites", card: "Client Site Uptime Monitor",
      keys: "export report word docx monthly report client report download organic leads note recipe internal change month",
      a: "Site monitor: click the client's name › 📄 Export report. There's nothing to choose: it follows that client's report recipe and makes last month's report (Change month is at the bottom if you need another). It downloads two files: Monthly Report (Month) - Client.docx to send, and the (internal) copy with every number, the reasoning and the unedited screenshot, for your lead. The screenshot is taken from the tool itself (e.g. Google Analytics), and works from your own Chrome profile: if Google Analytics there can't see the client, it tells you which Google account to add (google.com › your picture › Add another account), once. If nothing is positive, only the internal file is made. The note and title come from the recipe: an admin edits them in Admin › Team hub › Report recipes." },
    { id: "taghand", title: "Mark GA, GTM or Clarity as set up when Site monitor can't see it", tab: "sites", card: "Client Site Uptime Monitor",
      keys: "ga gtm clarity set up outside the page wix squarespace shopify tick manual",
      a: "Site monitor: the site's ⋯ menu › tick GA is set up, GTM is set up or Clarity is set up (outside the page) for a site whose tag is added in a site builder's settings. The row then shows ✓." },
    { id: "sitetask", title: "Make a task from a site's What to do next (site fixes and KPI targets behind)", tab: "sites", card: "Client Site Uptime Monitor",
      keys: "add to task assign developer anyone make a task fix dom size page speed core web vitals kpi behind close target share site report copy what to do next",
      a: "Site monitor: click the site's name. In What to do next, 👤 Make a task opens the New task box (the same one as + New task on the dashboard) with that fix, the site, its PageSpeed numbers and a PageSpeed link filled in and the cursor in Assignees - type whoever should do it and press Save & apply to ClickUp. 👤 One task for all puts every site fix in one task. Under From the KPI targets are the client's KPI measures that are Behind or Close to this month's target (with their part: Technical, On-page, Content, Off-page, Local); Make a task on one fills in the measure, the numbers and the KPI doc. 🔗 Share opens a menu: Open as a page, Save as PDF (the print box opens - pick Save as PDF), Download HTML file, Copy formatted (paste into Gmail, Docs, ClickUp, Slack) or Copy as text. The report has the speed scores, Core Web Vitals, Search & traffic with charts, top searches and pages, and what to fix next." },
    { id: "pagesize", title: "What do the two page sizes in Site monitor mean?", tab: "sites", card: "Client Site Uptime Monitor",
      keys: "page size compressed transferred uncompressed kb mb sent gzip brotli",
      a: "Site monitor › Page shows the HTML page's size (e.g. 1.6 MB), then what actually goes over the network compressed (e.g. 203 KB sent), like DevTools' transferred size. If the two are close on a big page, the server isn't compressing it." },
    { id: "adminweek", title: "See a teammate's tasks for this week (Admin)", tab: "admin", to: "#hubUsersCard",
      keys: "admin teammate user tasks this week someone else's tasks workload who is doing what user card",
      a: "Admin › Users: click a person's picture. Their card opens in the middle of the page with today and this week; press Show their tasks, then pick This week (Mon to Sun, plus overdue), Today, Overdue, Next week or All open. Tasks are grouped by day with their status and tracked / estimated time. Reading someone else's tasks uses the workspace Admin token in ClickUp setup." },
    { id: "inshealth", title: "What is the Insights health score?", tab: "insights", card: "Health",
      keys: "health score insights ring score 100 healthy at risk needs attention",
      a: "Insights › Health opens with a score out of 100: 100 means nothing overdue, blocked, missing an estimate or a due date, and no missed deadline still open. Each counts by its share of your open tasks (overdue weighs most). Point at the ring for the details; every number, bar and row below opens the tasks behind it." },
    { id: "dashstyle", title: "Change how the dashboard looks (Split, Cards, Table)", tab: "dashboard", card: "Tasks", to: "#optCuMoreBtn",
      keys: "dashboard style layout template view split inbox side by side two columns minimal simple clean cards card table sheet compact default look crowded cluttered",
      a: "Dashboard \u203a Tasks \u203a \u22ef More \u203a Dashboard style (or the theme button at the top right): Default shows everything in boxes, Split keeps your tasks on the left and opens the one you click beside them (this week's numbers are there until you do), Cards gives each task its own card with a line for the time tracked, Table is compact like a sheet. It changes at once and is only for you. Every button works the same. A click on a task opens its details in every style. In Split its ClickUp \u2197 button opens it in ClickUp, and its bar shows the time tracked out of its estimate; \u2715 or Esc closes the details." },
    { id: "homepage", title: "Set my own home page in Chrome or Brave (tasks, timer, week, team)", tab: "general", card: "Home page", to: "#homeCard",
      keys: "home page homepage new tab start page startup widget widgets dashboard on browser home screen brave chrome cards customise statuses team card",
      a: "General \u203a App \u203a Home page \u203a Open it shows a page with your tasks today, the timer, your week, your team, late tasks and meetings, and a box to search the web. Customise on that page turns cards on or off, moves them (drag, or the arrows) and chooses which task statuses are listed. To get it with the Home button or when the browser starts, press Copy its address and paste it in the browser\u2019s settings; the two buttons there open the right setting. Only you get it, and only if you set it." },
    { id: "rankycards", title: "See my cards in Ranky's chat", tab: "general", card: "Ranky",
      keys: "ranky cards widget chat my tasks timer week team late meetings",
      a: "Click Ranky, then My cards: your tasks today, the timer, your week, your team, late tasks and meetings, the same cards as on the home page. Customise chooses which cards and task statuses show, here and on the home page. Back returns to the chat. The desktop Ranky has them too: click it, then the My cards tab (ClickUp Tracker 0.8.1 or newer); ▶ there starts a task." },
    { id: "theme", title: "Switch between light and dark mode", tab: "dashboard", here: true,
      keys: "theme dark light mode colour color",
      a: "Press the Light / Dark button at the top right. The light look uses the RankMeTop palette unless you pick another in ◐ (top right) › palettes; your pick is kept." },
    { id: "diag", title: "Copy diagnostics for support", tab: "general", card: "Help & diagnostics",
      keys: "diagnostics debug log support",
      a: "General › App › Help & diagnostics › Copy diagnostics (no passwords or tokens are included)." },
  ].map((g) => ({ ...g, type: "guide", text: g.title }));

  // ---------- understanding plain sentences ----------
  const STOP = new Set(("i me my mine we our you your it its this that these those a an the to of for from in on at by with and or but so if " +
    "is are was were be been being am do does did done can could would should will shall may might must have has had want wanted wanna need " +
    "needs like how what where which when why who there here any some just only also about into out up over again then than too very really " +
    "please possible possibly extension app tool thing things way ways know dont don't doesnt doesn't not no yes able get got let use using " +
    "used inside within something anything someone option options feature features according").split(" "));
  const SYN = { organise: "organize", organize: "organize", sort: "organize", arrange: "organize", group: "organize", categorize: "organize", folder: "organize",
    attachment: "file", document: "file", doc: "file", pdf: "file", upload: "file", screenshot: "file", image: "file",
    edit: "change", update: "change", modify: "change", set: "change", move: "change", reschedule: "change", shift: "change", postpone: "change", adjust: "change",
    deadline: "due", date: "due", multiple: "many", several: "many", all: "many", bulk: "many", batch: "many", lot: "many", every: "many", each: "many",
    customer: "client", timer: "track", clock: "track", log: "track", call: "meeting", bug: "problem", issue: "problem", error: "problem", broken: "problem", crash: "problem",
    silence: "mute", quiet: "mute", volume: "sound", sync: "backup", restore: "backup", transfer: "backup", summarize: "explain", summary: "explain", understand: "explain",
    noise: "sound", sounds: "sound", alarm: "remind", reminder: "remind", memo: "note", warn: "alert", warning: "alert", notification: "notify", estimation: "estimate", colour: "color", website: "site" };
  function stem(w) {
    if (SYN[w]) return SYN[w];
    let s = w.replace(/'s$/, "");
    if (s.length >= 7) s = s.replace(/is(e|ed|es|ing)$/, "iz$1"); // organise -> organize (not "noise")
    if (s.length > 4 && s.endsWith("ies")) s = s.slice(0, -3) + "y";
    else if (s.length > 5 && s.endsWith("ing")) s = s.slice(0, -3);
    else if (s.length > 4 && s.endsWith("ed")) s = s.slice(0, -2);
    else if (s.length > 4 && /(s|x|ch|sh)es$/.test(s)) s = s.slice(0, -2);
    else if (s.length > 3 && s.endsWith("s") && !s.endsWith("ss")) s = s.slice(0, -1);
    return SYN[s] || s;
  }
  const toks = (s) => String(s || "").toLowerCase().split(/[^a-z0-9']+/).filter((w) => w && !STOP.has(w)).map(stem).filter((w) => w.length > 1 && !STOP.has(w));
  function tokMap(parts) { // [[text, weight], ...] -> Map(token -> best weight)
    const m = new Map();
    for (const [txt, w] of parts) for (const t of toks(txt)) if ((m.get(t) || 0) < w) m.set(t, w);
    return m;
  }
  function tokHit(qt, map) {
    let best = map.get(qt) || 0;
    if (best < 3 && qt.length >= 5) for (const [t, w] of map) if (w > best && t.length >= 5 && (t.startsWith(qt) || qt.startsWith(t))) best = w;
    return best;
  }
  // 0..100: how many of the meaningful words match, and how strongly (title 3, keys 2, text 1).
  function nlScore(qts, map) {
    if (!qts.length) return 0;
    let sum = 0, hits = 0, strong = 0;
    for (const qt of qts) { const w = tokHit(qt, map); sum += w; if (w) hits++; if (w >= 2) strong++; }
    if (!strong || hits < Math.min(2, qts.length)) return 0;
    // Tie-break: the more specific answer (more of its title matched) wins.
    let title = 0, titleHit = 0;
    for (const [t, w] of map) if (w === 3) { title++; if (qts.includes(t)) titleHit++; }
    return Math.round((sum / (qts.length * 3)) * 60 + (hits / qts.length) * 40 + (title ? (titleHit / title) * 5 : 0));
  }
  const guideMap = (g) => g._m || (g._m = tokMap([[g.title, 3], [g.keys, 2], [g.a, 1]]));
  const itemMap = (x) => x._m || (x._m = tokMap([[x.text, 3], [x.where || "", 1], [x.keys || "", 2], [x.hint || "", 2]]));

  function go(tab, cardId) {
    if (!isOptions) { chrome.tabs.create({ url: optUrl("", tab) }); window.close(); return; }
    location.hash = "#" + tab;
    if (cardId) setTimeout(() => flash(document.getElementById(cardId)), 80);
  }
  // Open a tab and point at a card by its title (from the popup: via ?find=).
  // Exact spot for a How-to entry (options page). Entries not listed here find
  // the best-matching control in their tab by their own words (locate()).
  const D = '.panel[data-panel="dashboard"] ', DR = D + "#dashTasks .cu-task ";
  const TEAM = [".td-panes", "#insTeamView .tm-more", "#insTeamView"], WN = [".wn-rev", ".wn-go", ".wn-page"];
  const GUIDE_TO = {
    overest: "#cuRunningNotify", idle: "#cuIdleNotify", target: "#cuTarget",
    extraclose: "#cuExtraAutoClose", extraeven: "#cuExtraEven", tidyreminder: "#cuTidyNotify", update: "#autoUpdate", multiday: "#optWeekMode",
    newtask: ["#dashTasksCard .lt-new-h", "#ltBox .lt-new"], filter: "#optCuFilterBtn", export: "#optCuMoreBtn",
    shortcuts: "#shortcutsCard", dept: "#deptCard", diag: "#diagCopy", sites: "#siteMonitorUrls",
    tasksearch: "#dashSearch", donehistory: "#dashDoneCard", fromteammates: "#nudgeList",
    // Things done on a task row: the first task in the dashboard list (several
    // choices = first one on the page wins).
    createdby: DR + ".cu-who", unassign: DR + ".cu-who", nudge: DR + ".cu-who", "remind-others": DR + ".cu-who",
    notesend: DR + ".tn-note", tasknotes: DR + ".tn-note", "full-task-name": DR + ".nm",
    explain: DR + ".pcm-chev", "copy-for-ai": DR + ".pcm-chev", "ai-proof": DR + ".pcm-chev", desc: DR + ".pcm-chev",
    "copy-text": DR + ".pcm-chev", formatcomment: DR + ".pcm-chev", mention: DR + ".pcm-chev", "related-tasks": DR + ".pcm-chev",
    "task-family": DR + ".pcm-chev", estimate: DR + ".est", duedate: DR + ".cu-due", start: DR + ".cu-actions",
    heldcomment: DR + ".cu-iconbtn.done", rollup: [DR + ".cu-rollq", DR + ".estpairs"],
    sort: D + ".pcs-sorthead", "sort-columns": D + ".pcs-sorthead", colwidth: D + ".pcs-sorthead",
    "find-many": "#optFindText", findanytask: "#optFindText", "explore-filter": "#exFilterBtn",
    foldweeks: [D + "#dashTasks .cu-mgroup[data-gk]", D + "#dashTasks .cu-wkgroup[data-gk]", "#dashTasksCard"], exploreclients: "#exClientBtn", exploredates: "#exDatesBtn",
    chartday: "#optWeekChart", calday: "#pcmCalChip", calendar: "#pcmCalChip", extraweek: "#cuExtraWeek",
    themes: "#themeToggle", theme: "#themeToggle",
    latefinished: 'details[data-drill="late"]', unreadcomments: 'details[data-drill="unread"]',
    archived: 'details[data-drill="archived"]', holidaydue: ['details[data-drill="holiday"]', "#insSubNav"], dupetasks: 'details[data-drill="dupe"]', blockedwhy: 'details[data-drill="blocked"]',
    insdue: "#insFDue", notices: "#hubNotices", teamusers: "#hubUsersCard", "mac-damaged": "#floatCard", taskbar: "#floatCard",
    "site-monitor-off": ["[data-sm-row]", "#siteMonitorStatus"], sitesnooze: ["[data-sm-row]", "#siteMonitorStatus"],
    blankpage: ["#smBlankLine", "#siteMonitorStatus"], sitestale: "#siteMonitorStatus", sitedownme: "#siteMonitorStatus",
    "day-off-due": "#cuTidyNotify", asktasks: "#dashTasksCard", insights: "#insSubNav",
    plaintimer: "#optPlainTimerBtn", dailyupdate: "#optWrapBtn", wrapup: "#optWrapBtn", uitheme: "#sideNav", navfold: "#sideNav", navcounts: "#sideNav", undo: "#dashTasksCard", totop: "#dashTasksCard",
    teammeetings: "#pcmCalChip", calrange: "#pcmCalChip", teamdocs: "[data-tab=whatsnext]", "wn-unsent": '.wn-sec[data-sec="plan"]', "wn-compare": DR + ".pcm-chev", filegate: DR + ".cu-iconbtn.done",
    "est-guess": DR + ".est", "over-estimate": DR + ".est", inall: DR + ".estpairs", "others-time": DR + ".estpairs", drafttime: "#dashTasksCard .lt-new-h", reorder: "#dashTasks .cu-task", taskwarn: DR + ".nm",
    clientplan: "#optCuMoreBtn", planpick: "#optCuMoreBtn", "only-me": "#optCuFilterBtn", "extra-name": "#cuTimerBtn", reportcolor: DR + ".tn-color", handover: DR + ".cu-who",
    cnotekind: "#cnoteCard", cnotepause: "#cnoteCard", trktoday: "#cuTodayWrap", todaychips: "#cuTodayWrap", breakdown: "#cuTodayWrap",
    onepose: ".pet-me", viewfiles: DR + ".pcm-chev", teamlooks: ".pet-me", remindercalendar: ".pcal-day.today",
    "complete-due": ".panel[data-panel=clickup] #cuSave", "complete-empty": "#cuWarnEmpty", ownai: "#aiProv", syncall: "#syncEverything", navmoved: ".panel[data-panel=general] [data-goto=bulk]",
    addclient: "#tfAddClient", clientpin: ".tf-pin", hideclient: ".tf-hide", clientfiles: ".tf-tog", replaceaudit: ".tf-tog", "client-folders": ["#tfFolders", "#tfDrive", ".tf-tog"], slackfiles: ["#tfSlackOn", "#tfSlack", ".tf-tog"], slacktrash: ["#tfSlack", ".tf-tog"],
    slackfollow: [".sk-a[data-do=follow]", ".sk-view"], slackpcm: ".sk-view", slacktab: ".sk-view",
    sitefilter: "select[data-sm-show]", smmine: "[data-sm-mine]", smcache: "[data-sm-hostprof]", sitebuiltwith: ["[data-sm-row]", "#siteMonitorStatus"], sitelive: "#siteMonitorLive", bulkreports: "#siteMonitorBulk", schemawide: "[data-sm-schemawide]",
    psisettings: "[data-sm-psikey]", php2shell: "[data-sm-phppaste]", teamfilter: ['[data-sm-f^="team:"]', "#siteMonitorStatus"], wpversion: "[data-sm-wpread]", sitetags: "#siteMonitorStatus", sitespeed: "#siteMonitorStatus", sitenetwork: "#siteMonitorStatus",
    keyinsights: TEAM, teamwins: TEAM, teamtraffic: TEAM, myreports: "#repMainUrl", teamspeople: ["[data-pane=people]"].concat(TEAM), teamsglance: [".ov", ".td-glance"].concat(TEAM), teamsgroups: TEAM, teamdetail: TEAM, teamperson: TEAM, teamprojtasks: TEAM, teamsdrag: ["#insTeamView .tm-pn", ".td-panes"],
    teamproject: "#insTeamView [data-edit]", teams: "#insTeamView", teamclient: "#insTeamView", teamsevery: "select[data-every]", teamexport: TEAM, "wn-chips": WN, wncdtick: WN, wndept: WN, wnstrattab: WN,
    desccheck: '[data-sub="descriptions"]', descfill: '[data-sub="descriptions"]', reviewperiod: "[data-ring-sel]", ratingwhy: "[data-ring-sel]", readmention: '[data-drill="unread"]',
    guidetab: ".panel[data-panel=guide] .gd-connect", hubapprove: "#hubUsersCard", teamactive: "#hubUsersCard", teamday: "#hubUsersCard", hubupdate: "#hubAdmScript", drivespare: "#spareAdd",
  };
  // No exact spot listed: the answer's own words say where it starts.
  const GUIDE_START = [
    [/^(Click|Open|Ask|Drag|Move|Tell) Ranky|^Ranky's face|^Open Ranky's chat/, ".pet-me"],
    [/^(Open|In|On|Click|Next to) (the |a |any )?task's (▸ |▶ )?(details|status|tracked time)|^Open (the|a|any) task \(|^In the task's/, DR + ".pcm-chev"],
    [/^(Press|Click) (the )?[+\uFF0B] New task/, "#dashTasksCard .lt-new-h"],
    [/^Site monitor(:| ›) *(click|open) (a|the) (site|client)/, ["[data-sm-row]", "#siteMonitorStatus"]],
    [/^Site monitor › Current status/, "#siteMonitorStatus"],
    [/^What.s Next ›/, ".wn-page"],
  ];
  // Insights lists live on its Health sub-tab: switch there before looking.
  const GUIDE_SUB = { slacktagged: "health", readnoreply: "health", holidaydue: "health", latefinished: "health", unreadcomments: "health", archived: "health", dupetasks: "health", blockedwhy: "health", insdue: "health" };
  const GSTOP = new Set("task tasks with when your that this from what into them their each have about change make show turn more then also only just like does need want".split(" "));
  const wordsOf = (t) => (String(t || "").toLowerCase().match(/[a-z0-9]{4,}/g) || []).filter((w) => !GSTOP.has(w));
  // The control in the tab that best matches a How-to entry's title (and keys).
  const spotsOf = (g) => { const l = [].concat(g.to || [], GUIDE_TO[g.id] || []); return l.length ? l : [].concat((GUIDE_START.find((x) => x[0].test(g.a)) || [])[1] || []); };
  // early: the page may still be loading, so only the first choice counts; later any of them.
  function locate(g, early) {
    if (!isOptions) return null;
    const sel = spotsOf(g);
    if (GUIDE_SUB[g.id] && typeof window.insSetSub === "function" && !(sel[0] && document.querySelector(sel[0]) || {}).offsetParent) { try { window.insSetSub(GUIDE_SUB[g.id]); } catch (e) {} }
    const tabPanel = document.querySelector('.panel[data-panel="' + String(g.tab).split("/")[0] + '"]');
    // only in the guide's own section (two entries can share an id)
    const found = sel.map((one) => [...document.querySelectorAll(one)].filter((x) => !tabPanel || tabPanel.contains(x) || !x.closest(".panel[data-panel]")));
    const onScreen = found.slice(0, early ? 1 : undefined).map((l) => l.find((x) => x.offsetParent)).find(Boolean);
    // A task's own button is out of sight: point at its name, which opens it too.
    if (onScreen && onScreen.matches(".cu-task > .pcm-chev")) return onScreen.closest(".cu-task").querySelector(".nm") || onScreen;
    if (onScreen) return onScreen;
    if (found.some((l) => l.length)) return found.find((l) => l.length)[0];
    if (sel.length && early) return null;
    // "insights/plan" -> the Insights section (its sub-tab is drawn inside it).
    const panel = document.querySelector('.panel[data-panel="' + String(g.tab).split("/")[0] + '"]');
    if (!panel) return null;
    const want = new Set(wordsOf(g.title));
    const extra = new Set(wordsOf(g.keys));
    let best = null, bestScore = 0;
    for (const el of panel.querySelectorAll("label, .set-line > span.grow, .set-line > span, summary, h2, h3, .dash-h h3, .bar-label > span, button")) {
      const t = textOf(el);
      if (!t || t.length < 3 || t.length > 170) continue;
      const tw = wordsOf(t);
      if (!tw.length) continue;
      let sc = 0;
      for (const w of tw) sc += want.has(w) ? 1 : extra.has(w) ? 0.35 : 0;
      const score = sc / Math.sqrt(tw.length);
      if (score > bestScore) { bestScore = score; best = el; }
    }
    if (best && bestScore >= 1) return best;
    if (g.card) { const h = [...panel.querySelectorAll("h2")].find((x) => textOf(x) === g.card); if (h) return h.closest(".card") || h; }
    return null;
  }
  // Open the tab, wait until it has drawn the spot, then show it.
  function goGuide(g) {
    if (!isOptions) { chrome.tabs.create({ url: chrome.runtime.getURL("options.html") + "?guide=" + encodeURIComponent(g.id) + "#" + (g.tab === "insights" ? "insights/health" : g.tab) }); window.close(); return; }
    // plain "insights" = its Health sub-tab: otherwise it opens whichever sub-tab was used last
    const tab = g.tab === "insights" ? (/^Insights › Teams/.test(g.a) ? "insights/teams" : /descriptions/.test(spotsOf(g)[0]) ? "insights/descriptions" : "insights/health") : g.tab === "files" ? (/^Clients › Reports/.test(g.a) ? "files/reports" : "files/files") : g.tab;
    howCard(g);
    if (location.hash !== "#" + tab) location.hash = "#" + tab;
    let n = 0;
    const tryIt = () => {
      const el = locate(g, n < 10);
      if (el && (el.offsetParent || el.closest("details:not([open]), [data-set][hidden]") || ++n > 12)) { flash(el, g.title, () => locate(g)); return; }
      if (++n <= 20) setTimeout(tryIt, 150);
      else { // never the page top: the section itself, highlighted
        const p = document.querySelector('.panel[data-panel="' + String(g.tab).split("/")[0] + '"] .card');
        if (p) flash(p, g.title, null, true); else window.scrollTo({ top: 0 });
      }
    };
    setTimeout(tryIt, 60);
  }
  // The steps stay on screen while you do them (they used to disappear with the search box).
  let how = null;
  function howCard(g) {
    if (how) how.remove();
    how = document.createElement("div");
    how.className = "pcs-how"; how.setAttribute("role", "region"); how.setAttribute("aria-label", "How to");
    const vid = window.PcmVideos && window.PcmVideos.forGuide(g);
    how.innerHTML = '<div class="h"><b>' + esc(g.title) + '</b><button type="button" data-x aria-label="Close" title="Close">✕</button></div><div class="a">' + esc(g.a) + '</div><div class="f"><button type="button" class="pcs-b pri" data-show>Show me where</button>' + (vid ? '<button type="button" class="pcs-b" data-vid>▶ Watch</button>' : "") + "</div>";
    document.body.appendChild(how);
    how.querySelector("[data-x]").onclick = () => { how.remove(); how = null; };
    how.querySelector("[data-show]").onclick = () => goGuide(g);
    const v = how.querySelector("[data-vid]"); if (v) v.onclick = () => window.PcmVideos.play(vid);
  }
  function goCard(tab, title) {
    if (!isOptions) { chrome.tabs.create({ url: optUrl(title || "", tab) }); window.close(); return; }
    location.hash = "#" + tab;
    if (!title) { window.scrollTo({ top: 0 }); return; }
    setTimeout(() => {
      const h = [...document.querySelectorAll('.panel[data-panel="' + tab + '"] h2')].find((x) => textOf(x) === title);
      flash(h ? h.closest(".card") || h : null);
    }, 80);
  }
  // A setting found again by its section and its words at the moment it's
  // picked: a section that redraws itself (Insights' lists, Site monitor) has
  // new elements by then, and the one remembered when the search was built is
  // gone - that's why some results went nowhere. Counts like "(7)" are ignored.
  const normT = (s) => String(s || "").replace(/\(\d+\)/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  function findSetting(tab, text) {
    const panel = document.querySelector('.panel[data-panel="' + tab + '"]');
    if (!panel) return null;
    const want = normT(text), seen = (x) => (x.offsetParent ? 1 : 0);
    const hits = [], loose = [];
    for (const el of panel.querySelectorAll(FINDABLE)) {
      const t = normT(el.tagName === "BUTTON" ? nameOf(el) : textOf(el));
      if (t === want) hits.push(el);
      else if (want.length > 6 && (t.startsWith(want) || want.startsWith(t) && t.length > 6)) loose.push(el);
    }
    return [hits, loose].map((l) => l.sort((a, b) => seen(b) - seen(a))[0]).find(Boolean) || null;
  }
  // Open the tab, then wait (up to ~3 s) for the spot to be drawn, then show it.
  function goSetting(tab, text, el0) {
    if (location.hash !== "#" + tab) location.hash = "#" + tab;
    let n = 0;
    const tryIt = () => {
      const el = (el0 && el0.isConnected && el0.offsetParent) ? el0 : findSetting(tab, text);
      if (el && (el.offsetParent || el.closest("details, [data-set][hidden]") || n > 8)) { flash(el, text, () => findSetting(tab, text)); return; }
      if (++n <= 16) setTimeout(tryIt, 180);
      else { const p = document.querySelector('.panel[data-panel="' + tab + '"] .card'); if (p) flash(p, text, null, true); else window.scrollTo({ top: 0 }); }
    };
    setTimeout(tryIt, 60);
  }
  // A whole section ("Site monitor"): opened, with its first card marked.
  function goSection(tab, text, set) {
    const id = tab === "teams" ? "insights" : tab.split("/")[0];
    if (location.hash !== "#" + tab) location.hash = "#" + tab;
    const sub = set && document.querySelector('[data-setgo="' + tab + ":" + set + '"]'); if (sub) sub.click();
    window.scrollTo({ top: 0 });
    setTimeout(() => { const box = document.querySelector('.panel[data-panel="' + id + '"]'); flash((box && [...box.querySelectorAll("h2, .card")].find((x) => x.offsetParent)) || box, text); }, 300);
  }
  // A task: its row on this page (the dashboard's lists, the popup's list),
  // scrolled to and highlighted - ClickUp only when it isn't listed here.
  function taskRow(id) {
    const rows = [...document.querySelectorAll(".cu-task")].filter((r) => r._cuTask && String(r._cuTask.id != null ? r._cuTask.id : r._cuTask.taskId) === String(id));
    return rows.find((r) => r.offsetParent && r.closest('.panel[data-panel="dashboard"], #cuTaskList, body:not(:has(.panel))')) ||
      rows.find((r) => r.closest('.panel[data-panel="dashboard"]')) || rows[0] || null;
  }
  function goTask(it) {
    const row = it.id ? taskRow(it.id) : null;
    if (!row) { chrome.tabs.create({ url: it.url }).catch(() => {}); return; }
    const inPanel = row.closest(".panel[data-panel]");
    if (inPanel && location.hash !== "#" + inPanel.dataset.panel) location.hash = "#" + inPanel.dataset.panel;
    setTimeout(() => {
      const r = row.isConnected ? row : taskRow(it.id);
      if (r && r.offsetParent) flash(r, it.text + " - click it for its details", () => taskRow(it.id));
      else chrome.tabs.create({ url: it.url }).catch(() => {});
    }, 120);
  }
  // Something inside a folded card ("▸ Show") or a closed dropdown (the Filter
  // menu): unfold / open it, so the highlight lands on something you can see.
  function reveal(el) {
    if (window.PcmDashStyle) window.PcmDashStyle.showFor(el); // left out by the dashboard style in use
    if (window.pcmShowSetting) window.pcmShowSetting(el); // General / ClickUp setup: the tab it is in
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      if (p.classList.contains("collapsed") && p.id) {
        const b = document.querySelector('[data-optcolltarget="' + p.id + '"]');
        if (b) b.click();
        if (p.classList.contains("collapsed")) p.classList.remove("collapsed");
      } else if (p.hidden && p.dataset.clsubOf) { // Clients › Files & notes / Reports
        const b = document.querySelector('#clSubNav [data-clsub="' + p.dataset.clsubOf + '"]');
        if (b) b.click();
      } else if (p.hidden && p.id && /Menu$/.test(p.id)) {
        const b = document.getElementById(p.id.replace(/Menu$/, "Btn"));
        if (b) b.click();
        if (p.hidden) p.hidden = false;
      }
    }
  }
  // The spot is marked by a frame drawn above the page: it follows the spot while the page scrolls or loads,
  // finds it again (refind) when its list is redrawn, and no scrolling box cuts it off.
  let unmark = null;
  function flash(el, label, refind, approx) {
    if (!el) return;
    if (unmark) unmark();
    const spot = (x) => {
      // A closed "More" / Advanced section: open it first.
      for (let d = x.closest("details"); d; d = d.parentElement && d.parentElement.closest("details")) d.open = true;
      reveal(x);
      let t = x.closest(".set-line, .checkbox, .tf-addc, .wk-mode") || (x.matches("input, select, textarea") ? x.parentElement || x : x);
      while (t.parentElement && t.parentElement !== document.body && !t.getClientRects().length) t = t.parentElement; // still hidden: what holds it
      return t;
    };
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const bring = (t, now) => { const tall = t.getBoundingClientRect().height > innerHeight * 0.6; if (tall) t.style.scrollMarginTop = "110px"; t.scrollIntoView({ block: tall ? "start" : "center", behavior: calm || now ? "auto" : "smooth" }); };
    let target = spot(el);
    bring(target);
    const ring = document.createElement("div"), tip = document.createElement("div");
    ring.className = "pcs-ring"; tip.className = "pcs-tip"; tip.setAttribute("role", "status");
    tip.textContent = (approx ? "In this section: " : "Here: ") + (label || "");
    ring.spot = () => target; document.body.append(ring, tip);
    const t0 = Date.now(), panel = target.closest(".panel"); let fixes = 0;
    const place = () => {
      if (panel && Date.now() - t0 > 700 && !panel.getClientRects().length) return unmark(); // you went to another page
      if (!target.isConnected || !target.getClientRects().length) { const x = refind && refind(); if (x) target = spot(x); }
      const b = target.getBoundingClientRect(), age = Date.now() - t0;
      // something above it loaded late and pushed it away: bring it back (twice at most)
      if (age > 1100 * (fixes + 1) && fixes < 2) { fixes++; if (b.bottom < 60 || b.top > innerHeight - 40) bring(target, true); }
      const l = Math.max(3, b.left - 6), t = Math.max(3, b.top - 6), w = Math.min(innerWidth - 3, b.right + 6) - l, h = Math.min(innerHeight - 3, b.bottom + 6) - t;
      ring.style.cssText = "left:" + l + "px;top:" + t + "px;width:" + Math.max(0, w) + "px;height:" + Math.max(0, h) + "px;opacity:" + (b.width && w > 0 && h > 0 ? 1 : 0);
      tip.hidden = !label || !b.width; // what it points at is gone: no label in the corner
      const above = t - tip.offsetHeight - 6;
      tip.style.top = (above > 6 ? above : Math.min(innerHeight - tip.offsetHeight - 8, t + 10)) + "px";
      tip.style.left = Math.max(8, Math.min(innerWidth - tip.offsetWidth - 8, l)) + "px";
    };
    place();
    const iv = setInterval(place, 40), end = setTimeout(() => unmark && unmark(), 2500);
    // Seen: any click, key, scroll or touch ends it at once.
    const EV = ["pointerdown", "keydown", "wheel", "touchmove"], seen = (e) => { if (!/^(Shift|Control|Alt|Meta)$/.test(e.key || "") && unmark) unmark(); };
    EV.forEach((x) => addEventListener(x, seen, { capture: true, passive: true }));
    unmark = () => { EV.forEach((x) => removeEventListener(x, seen, { capture: true })); clearInterval(iv); clearTimeout(end); ring.remove(); tip.remove(); unmark = null; };
    const input = approx ? null : el.matches("input:not([type=hidden]), select, textarea") ? el : target.matches(".set-line, .checkbox, .tf-addc, .wk-mode") ? target.querySelector("input:not([type=hidden]), select, textarea") : null;
    if (input) setTimeout(() => { try { input.focus({ preventScroll: true }); } catch (e) {} }, 500);
  }

  // ---------- matching ----------
  // Forgiving on purpose: spaces and punctuation don't matter ("agentrouter" =
  // "Agent Router"), small typos are fine ("agnet"), and letters in order match
  // ("agrt"). Exact and early matches still rank first.
  const compact = (s) => norm(s).replace(/[^a-z0-9]+/g, "");
  function typoOk(a, b) {
    // Levenshtein distance within 1 (2 for longer words), with an early exit.
    const max = a.length >= 7 ? 2 : 1;
    if (Math.abs(a.length - b.length) > max) return false;
    let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      let best = i;
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (cur[j] < best) best = cur[j];
      }
      if (best > max) return false;
      prev = cur;
    }
    return prev[b.length] <= max;
  }
  // Letters of q in order inside h, close together (an abbreviation like "blkedt"),
  // not scattered across unrelated words.
  function inOrder(q, h) {
    for (let s = h.indexOf(q[0]); s >= 0; s = h.indexOf(q[0], s + 1)) {
      let i = 1, j = s + 1;
      for (; j < h.length && i < q.length; j++) if (h[j] === q[i]) i++;
      if (i === q.length && j - s <= q.length * 2 + 1) return true;
    }
    return false;
  }
  function score(hay, q) {
    if (!q) return 0;
    const h = norm(hay);
    if (h.startsWith(q)) return 100;
    const i = (" " + h.replace(/[^a-z0-9]+/g, " ") + " ").indexOf(" " + q.replace(/[^a-z0-9]+/g, " ").trim());
    if (i >= 0 && /[a-z0-9]/.test(q)) return 85 - Math.min(35, i); // at the start of a word
    if (q.length <= 4 && h.includes(q)) return 20; // "ram" in "frame": only when nothing better is there
    if (h.includes(q)) return 50;
    const cq = compact(q), ch = compact(hay);
    if (!cq) return 0;
    const ci = ch.indexOf(cq);
    if (ci >= 0 && cq.length > 3) return 75 - Math.min(30, ci); // not for 3 letters: "api" is in "a picture"
    const qw = q.split(/[^a-z0-9]+/).filter(Boolean);
    const hw = h.split(/[^a-z0-9]+/).filter(Boolean);
    if (qw.every((w) => h.includes(w))) return 55;
    // Every typed word close to (or the start of) some word: small typos.
    if (qw.every((w) => hw.some((x) => x.startsWith(w) || (w.length >= 4 && (typoOk(w, x) || typoOk(w, x.slice(0, w.length))))))) return 45;
    // A typo in a run-together query: compare against the joined words too.
    if (cq.length >= 5 && hw.length > 1) {
      for (let a = 0; a < hw.length - 1; a++) if (typoOk(cq, hw[a] + hw[a + 1])) return 42;
    }
    if (cq.length >= 3 && inOrder(cq, ch)) return 25;
    return 0;
  }

  // ---------- smart task search ----------
  // "tasks I completed last month for acmedental clinic", "sam's tasks for the
  // upcoming week for bright roofing": who + client + when + done/due, read from the
  // sentence right here (no AI service, nothing sent anywhere). People come from
  // the workspace member list, clients from every task the extension has loaded,
  // so a name or client is only picked when it really exists. The background then
  // runs one filtered ClickUp query (SMART_TASKS).
  const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
  const ckey = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  const dStart = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x.getTime(); };
  const dEnd = (d) => { const x = new Date(d); x.setHours(23, 59, 59, 999); return x.getTime(); };
  // Weeks run Sunday to Saturday, like the calendar and the dashboard's "Due this
  // week" / "Due next week" (owner's call): on Sunday Oct 4, this week is Oct 4-10.
  const weekStartOf = (d) => { const x = new Date(dStart(d)); x.setDate(x.getDate() - x.getDay()); return x; };
  const shortDay = (ts) => new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" });
  let known = null;
  async function knownLists() {
    if (known && Date.now() - known.at < 60000) return known;
    const g = await chrome.storage.local.get(["clickupState", "insOpenCache", "perfHistory", "devPipeline", "clientNotes", "siteMonitorConfig"]).catch(() => ({}));
    const st = g.clickupState || {};
    const clients = new Map();
    const addC = (c) => { const k = ckey(c); if (k.length >= 3 && !clients.has(k)) clients.set(k, String(c).trim()); };
    const rows = (b) => b ? [].concat(b.tasks || [], b.deadlineTasks || [], b.trackedTasks || []) : [];
    for (const b of [st, st.todayFilter, st.thisWeek, st.nextWeek, st.custom, st.tomorrow]) for (const t of rows(b)) if (t && t.client) addC(t.client);
    for (const t of (g.insOpenCache && g.insOpenCache.tasks) || []) if (t && t.client) addC(t.client);
    for (const t of (g.perfHistory && g.perfHistory.done) || []) if (t && t.client) addC(t.client);
    for (const t of (g.devPipeline && g.devPipeline.tasks) || []) if (t && t.client) addC(t.client);
    for (const s of ((g.siteMonitorConfig && g.siteMonitorConfig.sites) || [])) if (s && s.name && !/^https?:/i.test(s.name)) addC(s.name);
    const members = (Array.isArray(st.members) ? st.members : []).filter((m) => m && m.id != null && m.name && !/^User \d+$/.test(m.name));
    known = { at: Date.now(), clients: [...clients.values()], members };
    return known;
  }
  // ---- when: every way people say a period ----
  // Returns candidate periods, best first; a second one is offered as "Or: …"
  // when the words can fairly mean two things ("last week" on a Saturday: the
  // week just worked, or the one before it). Each: { fromTs, toTs, label, past, mode? }.
  const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
  const PREV = "(?:last|previous|past|prior|preceding)";
  const NEXT = "(?:next|upcoming|coming|following)";
  // Small typos in the date words ("previos", "upcomming", "nxt wek") are fixed
  // first; names of clients and people are never touched (they aren't near these).
  const VOCAB = ["previous", "last", "next", "upcoming", "coming", "following", "week", "weeks", "month", "months", "today", "yesterday", "tomorrow",
    "completed", "finished", "weekend", "quarter", "overdue", "recently", "since", "between", "remaining", "pending"]
    .concat(WEEKDAYS, MONTHS);
  const SHORT = { prev: "previous", prv: "previous", nxt: "next", wk: "week", wks: "weeks", wek: "week", weeek: "week", mnt: "month", mon: "monday", tue: "tuesday", tues: "tuesday", wed: "wednesday", thu: "thursday", thur: "thursday", thurs: "thursday", fri: "friday", mth: "month", mnth: "month", tmrw: "tomorrow", tmr: "tomorrow", tdy: "today", yday: "yesterday", sept: "september" };
  function lev(a, b) {
    if (Math.abs(a.length - b.length) > 2) return 9;
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  }
  function fixWords(q) {
    return q.replace(/[a-z]+/g, (w) => {
      if (SHORT[w]) return SHORT[w];
      // Only longer words: a short real word ("many") must not turn into "may".
      if (w.length < 5 || VOCAB.includes(w)) return w;
      let best = null, bd = 9;
      for (const v of VOCAB) { const d = lev(w, v); if (d < bd) { bd = d; best = v; } }
      return bd <= (w.length >= 8 ? 2 : 1) ? best : w;
    });
  }
  // "sep 28", "28 sep", "september 28 2025", "28/9", "2026-09-28", "monday" -> a day (ms) or 0.
  function parseDay(s, now, preferPast) {
    s = String(s || "").trim();
    let m;
    const year = now.getFullYear();
    const mi = (name) => MONTHS.findIndex((x) => x.startsWith(name.slice(0, 3)));
    if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) return new Date(+m[1], +m[2] - 1, +m[3]).getTime();
    const pick = (mo, day, y) => {
      if (y) return new Date(y, mo, day).getTime();
      // No year: the latest one that isn't more than a week (looking back) or ten months ahead.
      const at = (v) => new Date(v, mo, day).getTime(), room = (preferPast ? 7 : 305) * 864e5;
      let v = year + 1; while (at(v) > dEnd(now) + room) v--;
      return at(v);
    };
    if ((m = /^(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?$/.exec(s))) return pick(+m[2] - 1, +m[1], m[3] ? (+m[3] < 100 ? 2000 + +m[3] : +m[3]) : 0);
    if ((m = /^([a-z]{3,9})\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?$/.exec(s)) && mi(m[1]) >= 0) return pick(mi(m[1]), +m[2], m[3] ? +m[3] : 0);
    if ((m = /^(\d{1,2})(?:st|nd|rd|th)? (?:of )?([a-z]{3,9})\.?(?:,? (\d{4}))?$/.exec(s)) && mi(m[2]) >= 0) return pick(mi(m[2]), +m[1], m[3] ? +m[3] : 0);
    const wd = WEEKDAYS.indexOf(s);
    if (wd >= 0) {
      const t = new Date(dStart(now));
      const diff = (wd - t.getDay() + 7) % 7;
      t.setDate(t.getDate() + (preferPast ? (diff === 0 ? 0 : diff - 7) : diff));
      return t.getTime();
    }
    if (s === "today") return dStart(now);
    if (s === "yesterday") return dStart(now) - 864e5;
    if (s === "tomorrow") return dStart(now) + 864e5;
    return 0;
  }
  // Month words only (so "completed 28 sep" isn't read as a date "completed 28").
  const MON_RX = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";
  const DATE_RX = "(\\d{4}-\\d{1,2}-\\d{1,2}|\\d{1,2}[/.]\\d{1,2}(?:[/.]\\d{2,4})?|" + MON_RX + "\\.? \\d{1,2}(?:st|nd|rd|th)?(?:,? \\d{4})?|\\d{1,2}(?:st|nd|rd|th)? (?:of )?" + MON_RX + "(?:,? \\d{4})?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|yesterday|tomorrow)";
  function parsePeriod(q) {
    const now = new Date();
    const today = dStart(now);
    const add = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
    const r = (from, to, label, past, extra) => ({ fromTs: dStart(from), toTs: dEnd(to), label, past, ...(extra || {}) });
    const cap = (s) => s.replace(/^./, (c) => c.toUpperCase());
    const mon = weekStartOf(now); // the Sunday this week started (name kept from the Monday days)
    const dow = now.getDay();
    // The work week is over: Saturday, Sunday, or Friday after 5 PM.
    // The work week is over: Saturday (the week's last day), or Friday after 5 PM.
    // Sunday is the first day of a new week.
    const weekDone = dow === 6 || (dow === 5 && now.getHours() >= 17);
    const monthStart = (y, m) => new Date(y, m, 1);
    const monthEnd = (y, m) => new Date(y, m + 1, 0);
    const pastHint = /\b(did|done|complet\w*|finish\w*|closed|was|were|worked|ago|last|previous|past|since|recently)\b/.test(q);
    const one = (x) => [x];
    let m;

    if (/\boverdue\b|\blate tasks?\b|\bmissed (?:deadline|due)/.test(q)) return one({ fromTs: 0, toTs: today - 1, label: "overdue (due before today)", past: false, mode: "due" });

    // Explicit ranges: "from sep 1 to sep 15", "between 1/9 and 15/9", "sep 1 - sep 15"
    if ((m = new RegExp("(?:from|between) " + DATE_RX + " (?:to|and|till|until|-) " + DATE_RX).exec(q)) || (m = new RegExp(DATE_RX + " ?(?:-|to|till|until) ?" + DATE_RX).exec(q))) {
      const a = parseDay(m[1], now, pastHint), b = parseDay(m[2], now, pastHint);
      if (a && b) { const lo = Math.min(a, b), hi = Math.max(a, b); return one(r(lo, hi, shortDay(lo) + " – " + shortDay(hi), hi < today)); }
    }
    if ((m = new RegExp("\\bsince " + DATE_RX).exec(q))) { const a = parseDay(m[1], now, true); if (a) return one(r(a, now, "since " + shortDay(a), true)); }

    if (/\bday after tomorrow\b/.test(q)) return one(r(add(now, 2), add(now, 2), "day after tomorrow", false));
    if (/\bday before yesterday\b/.test(q)) return one(r(add(now, -2), add(now, -2), "day before yesterday", true));
    if (/\btoday and tomorrow\b/.test(q)) return one(r(now, add(now, 1), "today and tomorrow", false));

    // "3 days ago", "2 weeks ago", "a month ago"
    if ((m = /\b(\d{1,2}|a|an|one|two|three) (day|week|month)s? ago\b/.exec(q))) {
      const n = { a: 1, an: 1, one: 1, two: 2, three: 3 }[m[1]] || +m[1];
      if (m[2] === "day") return one(r(add(now, -n), add(now, -n), n + " day" + (n > 1 ? "s" : "") + " ago", true));
      if (m[2] === "week") { const s = add(mon, -7 * n); return one(r(s, add(s, 6), n + " week" + (n > 1 ? "s" : "") + " ago", true)); }
      const s = monthStart(now.getFullYear(), now.getMonth() - n); return one(r(s, monthEnd(s.getFullYear(), s.getMonth()), cap(MONTHS[s.getMonth()]) + " (" + n + " month" + (n > 1 ? "s" : "") + " ago)", true));
    }
    // Rolling: "last 10 days", "past 2 weeks", "next 3 months"
    if ((m = new RegExp("\\b" + PREV + " (\\d{1,3}|two|three|few) (day|week|month)s?\\b").exec(q))) {
      const n = { two: 2, three: 3, few: 3 }[m[1]] || +m[1], days = m[2] === "day" ? n : m[2] === "week" ? 7 * n : 30 * n;
      return one(r(add(now, -days), now, "last " + n + " " + m[2] + "s", true));
    }
    if ((m = new RegExp("\\b" + NEXT + " (\\d{1,3}|two|three|few) (day|week|month)s?\\b").exec(q))) {
      const n = { two: 2, three: 3, few: 3 }[m[1]] || +m[1], days = m[2] === "day" ? n : m[2] === "week" ? 7 * n : 30 * n;
      return one(r(now, add(now, days), "next " + n + " " + m[2] + "s", false));
    }
    if (/\bfortnight\b/.test(q)) return new RegExp("\\b" + PREV).test(q) ? one(r(add(now, -14), now, "last 2 weeks", true)) : one(r(now, add(now, 14), "next 2 weeks", false));

    // Weekends
    if (/\bweekend\b/.test(q)) {
      // A weekend is Saturday + the Sunday after it (it spans two calendar weeks).
      // "This weekend" on a Sunday is the one we're in (yesterday + today).
      const sat = dow === 0 ? add(mon, -1) : add(mon, 6);
      if (new RegExp("\\b" + PREV + " weekend").test(q)) { const s = add(sat, -7); return one(r(s, add(s, 1), "last weekend", true)); }
      if (new RegExp("\\b" + NEXT + " weekend").test(q)) { const s = add(sat, 7); return one(r(s, add(s, 1), "next weekend", false)); }
      return one(r(sat, add(sat, 1), "this weekend", false));
    }

    // "week of oct 12" = the Mon-Sun week that day is in.
    if ((m = new RegExp("\\bweek of " + DATE_RX).exec(q))) {
      const d = parseDay(m[1], now, pastHint);
      if (d) { const s = weekStartOf(d); return one(r(s, add(s, 6), "week of " + shortDay(s.getTime()), add(s, 6).getTime() < today)); }
    }
    // Weeks
    if (new RegExp("\\b" + PREV + " (?:work ?)?week\\b").test(q)) {
      const before = r(add(mon, -7), add(mon, -1), "the week before", true);
      if (weekDone) return [r(mon, add(mon, 6), "last week (just ended)", true), before];
      return [r(add(mon, -7), add(mon, -1), "last week", true), r(add(now, -7), add(now, -1), "last 7 days", true)];
    }
    if (/\b(?:this week and next|this and next week)\b/.test(q)) return one(r(weekDone ? add(mon, 7) : mon, add(mon, 13), "this week and next", false));
    if (/\brest of (?:the|this) week\b/.test(q)) return one(r(now, add(mon, 6), "rest of this week", false));
    if (new RegExp("\\b" + NEXT + " (?:work ?)?week\\b").test(q)) {
      return [r(add(mon, 7), add(mon, 13), "next week", false), r(now, add(now, 7), "next 7 days", false)];
    }
    if (/\b(?:this|current) (?:work ?)?week\b|\bthis wk\b/.test(q) || /\bweek\b/.test(q)) {
      if (weekDone) return [r(mon, add(mon, 6), "this week (ending)", pastHint), r(add(mon, 7), add(mon, 13), "the coming week", false)];
      return one(r(mon, add(mon, 6), "this week", false));
    }

    // Weekdays: "last friday", "next tuesday", "on monday", "friday"
    if ((m = new RegExp("\\b(" + PREV.slice(3, -1) + "|" + NEXT.slice(3, -1) + "|this|on)? ?(" + WEEKDAYS.join("|") + ")\\b").exec(q))) {
      const w = WEEKDAYS.indexOf(m[2]);
      const isPrev = m[1] && new RegExp("^" + PREV + "$").test(m[1]);
      const isNext = m[1] && new RegExp("^" + NEXT + "$").test(m[1]);
      const t = new Date(today);
      let diff = (w - dow + 7) % 7;
      if (isPrev) diff = diff === 0 ? -7 : diff - 7;
      else if (isNext) diff = diff === 0 ? 7 : diff; // "next tuesday" = the coming one
      else if (pastHint && diff > 0) diff -= 7;
      t.setDate(t.getDate() + diff);
      return one(r(t, t, cap((isPrev ? "last " : isNext ? "next " : "") + m[2]) + " " + shortDay(t.getTime()), t.getTime() < today));
    }

    // Months
    if (new RegExp("\\b" + PREV + " month\\b").test(q)) {
      const s = monthStart(now.getFullYear(), now.getMonth() - 1);
      return [r(s, monthEnd(s.getFullYear(), s.getMonth()), "last month (" + cap(MONTHS[s.getMonth()]) + ")", true), r(add(now, -30), now, "last 30 days", true)];
    }
    if (new RegExp("\\b" + NEXT + " month\\b").test(q)) {
      const s = monthStart(now.getFullYear(), now.getMonth() + 1);
      return [r(s, monthEnd(s.getFullYear(), s.getMonth()), "next month (" + cap(MONTHS[s.getMonth()]) + ")", false), r(now, add(now, 30), "next 30 days", false)];
    }
    if (/\b(?:end of (?:the |this )?month|rest of (?:the |this )?month)\b/.test(q)) return one(r(now, monthEnd(now.getFullYear(), now.getMonth()), "rest of " + cap(MONTHS[now.getMonth()]), false));
    if (/\b(?:this|current) month\b|\bmonth\b/.test(q)) {
      const c = r(monthStart(now.getFullYear(), now.getMonth()), monthEnd(now.getFullYear(), now.getMonth()), "this month (" + cap(MONTHS[now.getMonth()]) + ")", pastHint);
      // In the first days of a month, "this month" might still mean the one just ended.
      if (now.getDate() <= 3) { const s = monthStart(now.getFullYear(), now.getMonth() - 1); return [c, r(s, monthEnd(s.getFullYear(), s.getMonth()), cap(MONTHS[s.getMonth()]) + " (just ended)", true)]; }
      return one(c);
    }

    // Quarters and years
    if (/\bquarter\b/.test(q)) {
      const qi = Math.floor(now.getMonth() / 3) + (new RegExp("\\b" + PREV + " quarter").test(q) ? -1 : new RegExp("\\b" + NEXT + " quarter").test(q) ? 1 : 0);
      const s = monthStart(now.getFullYear(), qi * 3);
      return one(r(s, monthEnd(s.getFullYear(), s.getMonth() + 2), "Q" + (((qi % 4) + 4) % 4 + 1) + " " + s.getFullYear(), s.getTime() < today && qi <= Math.floor(now.getMonth() / 3) - 1));
    }
    if (new RegExp("\\b" + PREV + " year\\b").test(q)) { const y = now.getFullYear() - 1; return one(r(new Date(y, 0, 1), new Date(y, 11, 31), String(y), true)); }
    if (/\b(?:this|current) year\b/.test(q)) return one(r(new Date(now.getFullYear(), 0, 1), new Date(now.getFullYear(), 11, 31), String(now.getFullYear()), pastHint));

    // One day by date: "on sep 28", "28 sep", "28/9"
    // Every date-looking phrase is tried ("task 12" before "sep 28" must not hide it).
    for (const mm of q.matchAll(new RegExp("\\b(?:on )?" + DATE_RX + "\\b", "g"))) {
      if (WEEKDAYS.includes(mm[1]) || ["today", "yesterday", "tomorrow"].includes(mm[1])) continue;
      const d = parseDay(mm[1], now, pastHint);
      if (d) return one(r(d, d, shortDay(d), d < today));
    }

    // Month names: "september", "sept 2025", "last september"
    for (let i = 0; i < 12; i++) {
      const mm = new RegExp("\\b(" + PREV.slice(3, -1) + "|" + NEXT.slice(3, -1) + "|this)? ?(?:" + MONTHS[i] + "|" + MONTHS[i].slice(0, 3) + ")\\b(?: (\\d{4}))?").exec(q);
      if (!mm) continue;
      let y = mm[2] ? +mm[2] : now.getFullYear();
      if (!mm[2]) {
        if (mm[1] && new RegExp("^" + PREV + "$").test(mm[1])) y = i >= now.getMonth() ? y - 1 : y;
        else if (mm[1] && new RegExp("^" + NEXT + "$").test(mm[1])) y = i <= now.getMonth() ? y + 1 : y;
        else if (i > now.getMonth() && pastHint) y -= 1; // "completed in november" (it's October) = last year's
        else if (!pastHint) y += i - now.getMonth() > 6 ? -1 : i - now.getMonth() < -6 ? 1 : 0; // "december" asked in January, "january" asked in December
      }
      const end = monthEnd(y, i);
      return one(r(monthStart(y, i), end, cap(MONTHS[i]) + (y !== now.getFullYear() ? " " + y : ""), end.getTime() < today));
    }

    if (/\b(?:recently|lately|recent)\b/.test(q)) return one(r(add(now, -14), now, "last 2 weeks", true));
    if (/\b(?:upcoming|coming up|soon)\b/.test(q)) return [r(now, add(now, 14), "next 2 weeks", false), r(add(mon, 7), add(mon, 13), "next week", false)];
    if (/\byesterday\b/.test(q)) return one(r(add(now, -1), add(now, -1), "yesterday", true));
    if (/\btoday\b/.test(q)) return one(r(now, now, "today", false));
    if (/\btomorrow\b/.test(q)) return one(r(add(now, 1), add(now, 1), "tomorrow", false));
    return [];
  }
  function bestClient(q, clients) {
    const words = q.split(/[^a-z0-9]+/).filter(Boolean);
    const skip = new Set(["task", "tasks", "the", "for", "client", "of", "my", "me", "and", "week", "month", "last", "next", "this", "that", "completed", "done", "due", "show", "see", "want"]);
    let best = null;
    for (let n = 3; n >= 1; n--) {
      for (let i = 0; i + n <= words.length; i++) {
        const span = words.slice(i, i + n);
        if (span.every((w) => skip.has(w))) continue;
        const g = span.join("");
        if (g.length < 4) continue;
        for (const c of clients) {
          const k = ckey(c);
          const hit = k === g || k.includes(g) || (g.includes(k) && k.length >= 5) || (k.replace(/seo$/, "").length >= 5 && g.startsWith(k.replace(/seo$/, "")));
          if (hit && (!best || g.length > best.len)) best = { name: c, len: g.length };
        }
      }
      if (best) break;
    }
    return best ? best.name : "";
  }
  function bestMember(q, members) {
    let best = null;
    for (const m of members) {
      const parts = m.name.toLowerCase().split(/[\s._@-]+/).filter((p) => p.length >= 3);
      if (!parts.length) continue;
      const full = parts.join(" ");
      let s = 0;
      if (q.includes(full)) s = 100;
      else if (parts.length > 1 && parts.every((p) => new RegExp("\\b" + p).test(q))) s = 90;
      else if (new RegExp("\\b" + parts[0] + "(?:'?s)?\\b").test(q)) s = 60;
      if (s && (!best || s > best.s)) best = { m, s, n: 1 }; else if (s && best && s === best.s) best.n++;
    }
    // A first name two people share is ambiguous - better ask than guess.
    return best && best.n === 1 ? best.m : null;
  }
  // A sentence -> the readings of it, best first (the second is the "Or: …" one).
  async function parseSmart(raw) {
    const q0 = " " + norm(raw).replace(/[’']s\b/g, "s") + " ";
    if (q0.trim().split(" ").length < 3) return null;
    const q = fixWords(q0); // date / status words with small typos fixed; names read from q0
    const k = await knownLists();
    const periods = parsePeriod(q);
    const client = bestClient(q0, k.clients);
    const person = bestMember(q0, k.members);
    const doneW = /\b(complet\w*|done|finish\w*|closed|did|worked on|delivered|wrapped up)\b/.test(q);
    const dueW = /\b(due|upcoming|pending|open|todo|to do|left|remaining|planned|scheduled|coming|overdue|outstanding)\b/.test(q);
    const taskW = /\btasks?\b|\bwork\b|\bjobs?\b|\bassignments?\b/.test(q);
    const mine = /\b(my|mine)\b/.test(q) && taskW && (doneW || dueW);
    if (!(taskW || doneW || dueW) || !(periods.length || client || person || mine)) return null;
    const now = new Date();
    const base = { assignee: person ? String(person.id) : "", personName: person ? person.name : "you", client }; // a named teammate wins over "I"/"my"
    const modeFor = (p) => p && p.mode ? p.mode : doneW ? "done" : dueW ? "due" : p && p.past ? "done" : "due";
    const list = periods.length ? periods : [null];
    return list.slice(0, 2).map((p) => {
      const mode = modeFor(p);
      const pp = p || (mode === "done" ? { fromTs: dStart(new Date(now.getTime() - 30 * 864e5)), toTs: dEnd(now), label: "last 30 days" } : { fromTs: dStart(now), toTs: dEnd(new Date(now.getTime() + 30 * 864e5)), label: "next 30 days" });
      return { ...base, mode, fromTs: pp.fromTs, toTs: pp.toTs, periodLabel: pp.label };
    });
  }
  const rangeText = (s) => !s.fromTs ? "until " + shortDay(s.toTs) : shortDay(s.fromTs) + (s.fromTs !== dStart(s.toTs) ? " – " + shortDay(s.toTs) : "");
  function smartLabel(s) {
    return (s.mode === "done" ? "completed" : "due") + " · " + s.periodLabel + " (" + rangeText(s) + ")" + (s.client ? " · " + s.client : "") + " · " + s.personName;
  }
  const fmtH = (ms) => { const m = Math.round((Number(ms) || 0) / 60000); const h = Math.floor(m / 60); return h ? h + "h" + (m % 60 ? " " + (m % 60) + "m" : "") : m + "m"; };
  async function runSmart(s) {
    resBox.innerHTML = '<div class="pcs-empty">Finding ' + esc(smartLabel(s)) + "…</div>";
    let r = null;
    try { r = await new Promise((res) => chrome.runtime.sendMessage({ type: "SMART_TASKS", q: s }, (x) => { void chrome.runtime.lastError; res(x || null); })); } catch (e) {}
    if (!back) return;
    const chip = (key, text) => '<span class="pcs-chip">' + esc(text) + (key ? ' <button type="button" data-drop="' + key + '" title="Remove this filter">✕</button>' : "") + "</span>";
    let h = '<div class="pcs-smart"><div class="pcs-chips">' + chip("", s.mode === "done" ? "Completed" : "Due") + chip("period", s.periodLabel + " · " + rangeText(s)) +
      (s.client ? chip("client", s.client) : "") + chip(s.assignee ? "person" : "", s.personName === "you" ? "Your tasks" : s.personName) + "</div>";
    if (!r || !r.ok) { h += '<div class="pcs-empty" style="color:var(--red)">' + esc((r && r.error) || "No answer from the extension.") + "</div></div>"; resBox.innerHTML = h; wireSmart(s); return; }
    const list = (r.tasks || []).slice().sort((a, b) => (s.mode === "done" ? b.doneAt - a.doneAt : (a.dueDateMs || 9e15) - (b.dueDateMs || 9e15)));
    const est = list.reduce((a, t) => a + (Number(t.estimateMs) || 0), 0), spent = list.reduce((a, t) => a + (Number(t.spentMs) || 0), 0);
    h += '<div class="pcs-sm" style="margin:6px 14px">' + list.length + " task" + (list.length === 1 ? "" : "s") + " · estimated " + fmtH(est) + " · tracked " + fmtH(spent) +
      (!r.isMe && !r.viaAdmin ? " · only what your own ClickUp access can see (save a workspace admin token in ClickUp setup to see everything)" : "") + "</div>";
    if (!list.length) h += '<div class="pcs-empty">No tasks match. Remove a filter above (✕) to widen it.</div>';
    for (const t of list.slice(0, 200)) {
      const when = s.mode === "done" ? (t.doneAt ? "done " + shortDay(t.doneAt) : "done") : (t.dueDateMs ? "due " + shortDay(t.dueDateMs) : "no due date");
      h += '<a class="pcs-it pcs-trow" href="' + esc(t.url) + '" target="_blank" rel="noopener"><span class="t" title="' + esc(t.name) + '">' + esc(t.name) + '</span><span class="w">' + esc([t.client, when, t.status].filter(Boolean).join(" · ")) + '</span><span class="w pcs-tm">' + (t.spentMs ? fmtH(t.spentMs) : "0m") + (t.estimateMs ? " / " + fmtH(t.estimateMs) : "") + "</span></a>";
    }
    if (list.length > 200) h += '<div class="pcs-sm" style="margin:6px 14px">…and ' + (list.length - 200) + " more.</div>";
    h += "</div>";
    items = []; sel = 0;
    resBox.innerHTML = h;
    wireSmart(s);
  }
  function wireSmart(s) {
    resBox.querySelectorAll("[data-drop]").forEach((b) => {
      b.onclick = () => {
        const k = b.getAttribute("data-drop");
        const n = { ...s };
        if (k === "client") n.client = "";
        if (k === "person") { n.assignee = ""; n.personName = "you"; }
        if (k === "period") { const now = new Date(); if (n.mode === "done") { n.fromTs = dStart(new Date(now.getTime() - 90 * 864e5)); n.toTs = dEnd(now); n.periodLabel = "last 90 days"; } else { n.fromTs = dStart(now); n.toTs = dEnd(new Date(now.getTime() + 90 * 864e5)); n.periodLabel = "next 90 days"; } }
        runSmart(n);
      };
    });
  }

  // ---------- UI ----------
  const css = document.createElement("style");
  css.textContent = `
    .pcs-how { position: fixed; right: 84px; bottom: 18px; z-index: 3098; width: min(380px, calc(100vw - 102px)); box-sizing: border-box; padding: 12px 14px; border: 1px solid var(--border); border-left: 4px solid var(--indigo, #6366f1); border-radius: 12px; background: var(--card); color: var(--text); box-shadow: 0 14px 36px rgba(0,0,0,.24); font-size: 13px; line-height: 1.5; }
    .pcs-how .h { display: flex; gap: 8px; align-items: flex-start; } .pcs-how .h b { flex: 1; font-size: 13.5px; } .pcs-how .h button { all: unset; cursor: pointer; padding: 0 6px; color: var(--muted); } .pcs-how .h button:focus-visible { outline: 2px solid var(--indigo, #6366f1); border-radius: 4px; }
    .pcs-how .a { max-height: 32vh; overflow: auto; margin: 6px 0 10px; color: var(--muted); } .pcs-how .f { display: flex; gap: 8px; }
    .pcs-ring { position: fixed; z-index: 3099; pointer-events: none; border: 3px solid var(--indigo, #6366f1); border-radius: 12px; box-shadow: 0 0 0 5px color-mix(in srgb, var(--indigo, #6366f1) 28%, transparent), 0 0 0 100vmax rgba(15, 18, 30, .16); animation: pcs-ring 1s ease-in-out 2; }
    @keyframes pcs-ring { 50% { box-shadow: 0 0 0 11px color-mix(in srgb, var(--indigo, #6366f1) 14%, transparent), 0 0 0 100vmax rgba(15, 18, 30, .16); } }
    @media (prefers-reduced-motion: reduce) { .pcs-ring { animation: none; } }
    .pcs-tip { position: fixed; z-index: 3100; max-width: min(420px, calc(100vw - 16px)); padding: 6px 10px; border-radius: 8px; background: var(--indigo, #6366f1); color: #fff; font-size: 12px; font-weight: 600; box-shadow: 0 8px 20px rgba(0,0,0,.25); pointer-events: none; }
    .pcs-back { position: fixed; inset: 0; z-index: 3000; background: rgba(0,0,0,.35); display: flex; justify-content: center; align-items: flex-start; padding-top: 10vh; }
    .pcs-box { width: min(600px, calc(100vw - 24px)); background: var(--card); color: var(--text); border: 1px solid var(--border); border-radius: 12px; box-shadow: 0 18px 40px rgba(0,0,0,.3); overflow: hidden; }
    .pcs-in { display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--border); }
    .pcs-in input { flex: 1; border: 0; outline: 0; background: transparent; color: var(--text); font: inherit; font-size: 15px; padding: 4px 2px; }
    .pcs-in kbd { font: 11px ui-monospace, monospace; color: var(--muted); border: 1px solid var(--border); border-radius: 4px; padding: 1px 5px; }
    .pcs-res { max-height: min(60vh, 440px); overflow: auto; padding: 4px 0 6px; }
    .pcs-grp { padding: 8px 14px 3px; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .05em; color: var(--muted); }
    .pcs-it { display: flex; align-items: baseline; gap: 10px; padding: 7px 14px; cursor: pointer; font-size: 13.5px; }
    .pcs-it .t { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pcs-it .w { flex: none; font-size: 11.5px; color: var(--muted); max-width: 45%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .pcs-it.on { background: var(--bg2, rgba(99,102,241,.12)); }
    .pcs-empty { padding: 16px 14px; color: var(--muted); font-size: 13px; }
    .pcs-btn, .sidenav .pcs-btn { display: flex; align-items: center; gap: 8px; width: 100%; font: inherit; font-size: 13px; color: var(--muted); background: var(--bg2, transparent); border: 1px solid var(--border); border-radius: 8px; padding: 7px 10px; cursor: pointer; margin-bottom: 8px; text-align: left; }
    .pcs-btn:hover, .sidenav .pcs-btn:hover { color: var(--text); border-color: var(--indigo, #6366f1); }
    .pcs-btn kbd, .sidenav .pcs-btn kbd { margin-left: auto; font: 11px ui-monospace, monospace; border: 1px solid var(--border); border-radius: 4px; padding: 0 5px; }
    .pcs-icon { font-size: 13px; }
    .pcs-it.g { display: block; }
    .pcs-it.g .t { display: block; white-space: normal; font-weight: 600; }
    .pcs-a { font-size: 12.5px; color: var(--muted); line-height: 1.45; margin-top: 2px; white-space: normal; }
    .pcs-it.g:not(.on) .pcs-a { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
    .pcs-it.ai .t { color: var(--indigo, #6366f1); font-weight: 600; }
    .pcs-ai { margin: 6px 10px 4px; padding: 10px 12px; border: 1px solid var(--indigo, #6366f1); border-radius: 10px; font-size: 13.5px; line-height: 1.45; }
    .pcs-aig + .pcs-aig { margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border); }
    .pcs-sm { font-size: 12px; color: var(--muted); margin: 2px 0 4px; }
    .pcs-row { display: flex; gap: 8px; margin-top: 8px; }
    .pcs-b { font: inherit; font-size: 12.5px; padding: 5px 10px; border-radius: 7px; border: 1px solid var(--border); background: transparent; color: var(--text); cursor: pointer; margin-top: 6px; }
    .pcs-b.pri { background: var(--indigo, #6366f1); border-color: var(--indigo, #6366f1); color: #fff; }
    .pcs-it.smart .t { color: var(--indigo, #6366f1); font-weight: 600; }
    .pcs-chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 14px 4px; }
    .pcs-chip { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 600; padding: 3px 9px; border-radius: 999px; background: rgba(99,102,241,.12); color: var(--indigo, #6366f1); }
    .pcs-chip button { border: 0; background: none; color: inherit; cursor: pointer; font-size: 11px; padding: 0 2px; opacity: .7; }
    .pcs-chip button:hover { opacity: 1; }
    a.pcs-it.pcs-trow { color: var(--text); text-decoration: none; }
    a.pcs-it.pcs-trow:hover { background: var(--bg2, rgba(99,102,241,.08)); }
    .pcs-it .pcs-tm { flex: none; min-width: 64px; text-align: right; font-weight: 600; color: var(--text); }
  `;
  document.head.appendChild(css);

  let back = null, input = null, resBox = null, items = [], sel = 0;
  async function open() {
    if (back) { input.focus(); return; }
    if (isOptions) { settingsIdx = null; PAGES = pagesNow(); } // fresh: Insights' lists, Site monitor rows... change
    back = document.createElement("div");
    back.className = "pcs-back";
    back.innerHTML = '<div class="pcs-box" role="dialog" aria-label="Search"><div class="pcs-in"><span aria-hidden="true">🔍</span>' +
      '<input type="text" placeholder="Search, or ask: how do I change due dates of many tasks?" aria-label="Search" /><kbd>Esc</kbd></div><div class="pcs-res"></div></div>';
    document.body.appendChild(back);
    input = back.querySelector("input");
    resBox = back.querySelector(".pcs-res");
    back.addEventListener("mousedown", (e) => { if (e.target === back) close(); });
    input.addEventListener("input", () => { sel = 0; search(); });
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); paintSel(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(0, sel - 1); paintSel(); }
      else if (e.key === "Enter") {
        e.preventDefault();
        // A sentence or a question (5+ words, or ending in "?") and nothing picked
        // with the arrows: the AI finds it and takes you there. A "find my tasks"
        // sentence still runs the task search, which it is built for.
        const q = input.value.trim();
        const long = q.split(/\s+/).filter(Boolean).length >= 5 || /\?\s*$/.test(q);
        // (a pasted task name that matches a result as typed still opens that result)
        const exact = items[0] && items[0].text && compact(items[0].text).includes(compact(q));
        if (long && sel === 0 && !exact && !(items[0] && items[0].type === "smart")) { askAI(q, true); return; }
        if (items[sel]) pick(items[sel]);
      }
      else if (e.key === "Escape") { e.preventDefault(); close(); }
    });
    input.focus();
    search().then(() => freshenIndex(false)).catch(() => {});
  }
  function close() { if (aiAbort) aiAbort.abort(); if (back) { back.remove(); back = null; } }
  async function search() {
    const q = norm(input.value);
    const [sets, tasks] = await Promise.all([settings(), taskIdx()]);
    if (!back) return;
    // A sentence ("I want to change the due dates of many tasks") is matched by its
    // meaningful words; a word or two by the forgiving matcher below.
    const qts = toks(q);
    const sentence = qts.length >= 2 || (qts.length === 1 && q.split(" ").length > 1); // "who is late": one word that means something
    const looseOf = new Map();
    const rank = (arr, key, max, mapOf, nlMin, minS = 1) => arr.map((x) => {
      let s = q ? Math.max(score(key(x), q), x.keys ? score(x.keys, q) - 10 : 0) : 0;
      const plain = (t) => " " + norm(t).replace(/[^a-z0-9]+/g, " ").trim() + " ", pq = plain(q);
      const times = (t) => (q.length > 2 ? plain(t).split(pq).length - 1 : 0);
      if (q && times(x.title || x.text)) { // the exact words beat words that mean the same; a name that is just those words beats one that mentions them
        const part = (pq.split(" ").length - 2) / (plain(x.title || x.text).split(" ").length - 2);
        s = Math.max(s, 118 + (part >= 1 ? 20 : part >= 0.5 && plain(x.title || x.text).startsWith(pq) ? 10 : 0) + part + (plain(x.title || x.text).startsWith(pq) || norm(x.title).includes("(" + q + ")") ? 1 : 0)); // between equals: starts with it, or gives it as the feature's name ("... (History)"), then the shorter one
      } else if (q && x.keys && times(x.keys)) s = Math.max(s, x.page ? 118 : 107 + Math.min(10, times(x.keys) + times(x.a))); // what the answer is really about comes before a passing mention
      if (x.page && q.length > 2 && norm(x.text).startsWith(q)) s = 145; // the start of a page's own name: "client" is the Clients page
      if (q.length > 3 && s < 40 && x.hint && norm(x.hint).includes(q)) s = 40; // named in its explanation
      if (sentence && mapOf) { const n = nlScore(qts, mapOf(x)); if (n >= nlMin) s = Math.max(s, n); }
      looseOf.set(x, s);
      return { x, s };
    })
      .filter((r) => !q || r.s >= minS).sort((a, b) => b.s - a.s).slice(0, max).map((r) => r.x);
    const guides = q ? rank(GUIDES, (x) => x.title, 3, guideMap, 35, 40) : []; // min 40: no loose letter matches on long titles
    const pages = q ? rank(PAGES, (x) => x.text, 3, null, 0, 45) : [];
    const groups = q
      ? [["Pages", pages], ["How to", guides], ["Settings", rank(sets.filter((x) => !x.section), (x) => x.text + " " + x.where, 8, itemMap, 45)], ["Tasks", taskHits(rank(tasks, (x) => x.text + " " + x.client, 40))], ["Actions", rank(ACTIONS, (x) => x.text, 4, itemMap, 45)]]
      : [["Actions", ACTIONS]];
    // Loose matches (letters in order, the middle of a word) only when nothing fits better.
    if (q) { const best = Math.max(0, ...groups.filter((g) => g[0] !== "Tasks" && g[1].length).map((g) => looseOf.get(g[1][0]))), good = (x) => looseOf.get(x) >= (best >= 118 ? 60 : 40); if (groups.some((g) => g[0] !== "Tasks" && g[1].some(good))) for (const g of groups) if (g[0] !== "Tasks") g[1] = g[1].filter(good); }
    // The group with the best match goes first (a page, a how-to or the setting itself); your tasks stay below them.
    if (q) { const top = (g) => (g[0] === "Tasks" ? 0 : g[1].length ? Math.floor(looseOf.get(g[1][0])) : -1); groups.sort((a, b) => top(b) - top(a)); }
    // Your other tasks (any status, any dates) live in the task index: offer to
    // read it once when it isn't there yet, and say how far it has got.
    if (q && !(ixMeta && ixMeta.state === "ready")) {
      const tg = groups.find((x) => x[0] === "Tasks");
      const building = ixMeta && ixMeta.state === "building" && !ixMeta.error;
      tg[1] = tg[1].concat([{ type: "ixbuild", text: building ? "⏳ Reading all your ClickUp tasks… " + Number(ixMeta.read || 0).toLocaleString() + " so far - results appear here as they come in"
        : "🔎 Not here? Search ALL your tasks - any status, any date, done or not (reads them from ClickUp once)" }]);
    }
    // Not it? Ask the AI (only when clicked).
    if (q.split(" ").length >= 3) groups.push([guides.length ? "Not it?" : "Ask", [{ type: "ai", text: "✨ Ask AI: “" + input.value.trim() + "”" }]]);
    // A question about tasks ("what I completed last month for Acme Dental") goes first.
    const smart = q ? await parseSmart(input.value) : null;
    if (!back) return;
    if (smart && smart.length) groups.unshift(["Find tasks", smart.map((s, i) => ({ type: "smart", s, text: (i ? "Or: " : "🔎 Show tasks ") + smartLabel(s) }))]);
    items = [];
    let html = "";
    for (const [name, list] of groups) {
      if (!list.length) continue;
      html += '<div class="pcs-grp">' + name + "</div>";
      for (const it of list) {
        const idx = items.push(it) - 1;
        const where = it.type === "setting" ? it.where || ""
          : it.type === "task" ? [it.client, it.due ? new Date(it.due).toLocaleDateString([], { month: "short", day: "numeric", year: new Date(it.due).getFullYear() === new Date().getFullYear() ? undefined : "numeric" }) : "no date", it.status].filter(Boolean).join(" · ")
          : "";
        if (it.type === "guide") html += '<div class="pcs-it g" data-i="' + idx + '"><span class="t">' + esc(it.title) + '</span><div class="pcs-a">' + esc(it.a) + "</div></div>";
        else html += '<div class="pcs-it' + (it.type === "ai" ? " ai" : it.type === "smart" ? " smart" : "") + '" data-i="' + idx + '"><span class="t">' + esc(it.text) + '</span><span class="w">' + esc(where) + "</span></div>";
      }
    }
    resBox.innerHTML = html || '<div class="pcs-empty">Nothing found for “' + esc(input.value) + "”.</div>";
    resBox.querySelectorAll(".pcs-it").forEach((el) => {
      el.onmousemove = () => { sel = Number(el.dataset.i); paintSel(); };
      el.onclick = () => pick(items[Number(el.dataset.i)]);
    });
    paintSel();
  }
  function paintSel() {
    if (!resBox) return;
    resBox.querySelectorAll(".pcs-it").forEach((el) => el.classList.toggle("on", Number(el.dataset.i) === sel));
    const on = resBox.querySelector(".pcs-it.on");
    if (on) on.scrollIntoView({ block: "nearest" });
  }
  function pick(it) {
    if (it.type === "ai") { askAI(input.value.trim()); return; }
    if (it.type === "smart") { runSmart(it.s); return; }
    if (it.type === "ixbuild") { freshenIndex(true); ixMeta = { ...(ixMeta || {}), state: "building", read: (ixMeta && ixMeta.read) || 0, error: "" }; search(); return; }
    if (it.type === "guide") {
      const act = it.action && ACTIONS.find((a) => (it.action === "float" ? /Float/ : /wrap-up/).test(a.text));
      close();
      if (act) { act.run(); return; }
      if (it.here && !isOptions && !GUIDE_TO[it.id] && !it.to) return; // it's right here in the popup
      goGuide(it);
      return;
    }
    close();
    if (it.type === "action") { it.run(); return; }
    if (it.type === "task") { goTask(it); return; }
    if (!isOptions) { chrome.tabs.create({ url: it.page ? optUrl("", it.tab) : optUrl(it.text, it.tab) }); window.close(); return; }
    if (it.page) { goSection(it.tab, it.text, it.set); return; }
    goSetting(it.tab, it.text, it.el);
  }

  // Opened from the popup with ?guide= (a How-to entry) or ?find= (a setting):
  // go to that spot once the page is ready.
  if (isOptions) {
    const gid = new URLSearchParams(location.search).get("guide");
    const g = gid && GUIDES.find((x) => x.id === gid);
    if (g) setTimeout(() => { goGuide(g); history.replaceState(null, "", location.pathname + location.hash); }, 500);
  }
  if (isOptions) {
    const find = new URLSearchParams(location.search).get("find");
    if (find) setTimeout(async () => {
      const hit = (await settings()).find((s) => s.text === find);
      if (hit && hit.section) goSection(hit.tab, hit.text); else goSetting(hit ? hit.tab : location.hash.slice(1).split("/")[0] || "dashboard", find, hit && hit.el);
      history.replaceState(null, "", location.pathname + location.hash);
    }, 600);
  }

  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") { e.preventDefault(); open(); }
  });
  window.PcmSearch = { open, flash };

  // Entry points: top of the options sidebar, and an icon in the popup header.
  const mac = /Mac/i.test(navigator.platform);
  if (isOptions) {
    const nav = document.getElementById("sideNav");
    if (nav) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "pcs-btn";
      b.innerHTML = '<span class="pcs-icon" aria-hidden="true">🔍</span><span>Search</span><kbd>' + (mac ? "⌘K" : "Ctrl K") + "</kbd>";
      b.onclick = open;
      nav.prepend(b);
    }
  } else {
    const acts = document.querySelector(".header .header-actions");
    if (acts) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "themeBtn";
      b.title = "Search settings, tasks and actions (" + (mac ? "⌘K" : "Ctrl+K") + ")";
      b.setAttribute("aria-label", "Search");
      b.textContent = "🔍";
      b.onclick = open;
      acts.prepend(b);
    }
  }

  // ---------- "Ask AI" (only when clicked) ----------
  // Chrome's built-in AI if this computer runs it, else the free online AI (after
  // the same consent as "Explain this task"). It only gets the question and the
  // list of answer titles, and must reply with ids from that list.
  let aiAbort = null;
  let guideDf = null;
  // How-to entries ranked by how well their words match a question (rare words count more:
  // "archived" says more than "task"). [{ g, s }], best first.
  function rankGuides(question) {
    const qts = toks(question);
    if (!guideDf) { guideDf = new Map(); for (const g of GUIDES) for (const t of guideMap(g).keys()) guideDf.set(t, (guideDf.get(t) || 0) + 1); }
    const idf = (t) => Math.log((GUIDES.length + 1) / (1 + (guideDf.get(t) || 0)));
    return GUIDES.map((g) => { const m = guideMap(g); return { g, s: qts.reduce((a, t) => a + tokHit(t, m) * idf(t), 0) * 10 + nlScore(qts, m) / 10 }; })
      .sort((a, b) => b.s - a.s);
  }
  async function askAI(question, autoGo) {
    const box = document.createElement("div");
    box.className = "pcs-ai";
    resBox.prepend(box);
    const say = (html) => { box.innerHTML = html; };
    if (!window.PcmAI) { say("The AI helper isn't loaded on this page."); return; }
    let engine = "online";
    try { engine = await window.PcmAI.engine(); } catch (e) {}
    if (engine === "online" && !window.PcmAI.onlineAllowed()) {
      say('<b>Use the free online AI?</b><div class="pcs-sm">This computer can\'t run Chrome\'s built-in AI, so your question (only the question) is sent to Pollinations.ai, a free public AI.</div>' +
        '<div class="pcs-row"><button type="button" class="pcs-b pri" data-ok>Yes, ask it</button><button type="button" class="pcs-b" data-no>Cancel</button></div>');
      const ok = await new Promise((res) => { box.querySelector("[data-ok]").onclick = () => res(true); box.querySelector("[data-no]").onclick = () => res(false); });
      if (!ok) { box.remove(); input.focus(); return; }
      window.PcmAI.allowOnline();
    }
    say("✨ Thinking… <span class=\"pcs-sm\">(" + (engine === "builtin" ? "Chrome's built-in AI" : "free online AI") + ")</span>");
    if (aiAbort) aiAbort.abort();
    aiAbort = new AbortController();
    const stopT = setTimeout(() => aiAbort && aiAbort.abort(), 30000);
    // Your tasks that match the words best are offered too, so "where's the GA4
    // alert task for that client" can land on the task itself.
    let taskCands = [];
    try {
      const qn = norm(question);
      taskCands = (await taskIdx()).map((t) => ({ t, s: Math.max(score(t.text + " " + t.client, qn), nlScore(toks(qn), tokMap([[t.text, 3], [t.client, 1]]))) }))
        .filter((x) => x.s >= 35).sort((a, b) => b.s - a.s).slice(0, 8).map((x) => x.t);
    } catch (e) {}
    // Only the closest ~25 How-to entries go to the AI: all of them is more than
    // Chrome's built-in AI takes in one go ("The input is too large").
    const gRank = rankGuides(question);
    const gCands = gRank.slice(0, 25).map((x) => x.g);
    // If the AI can't answer: the closest match by its words.
    const closest = taskCands[0] && !(gRank[0] && gRank[0].s >= 120) ? taskCands[0] : gRank[0] && gRank[0].s > 0 ? gRank[0].g : null;
    const ids = gCands.map((g) => g.id).concat(taskCands.map((t, i) => "task" + (i + 1)));
    const system = "You match a user's question to the features of a Chrome extension for ClickUp time tracking. " +
      "Reply ONLY with JSON like {\"ids\":[\"id1\"]}: up to 2 ids from the list, best first. If nothing in the list fits, reply {\"ids\":[]}. Never invent ids.";
    const prompt = "Question: " + question.slice(0, 300) + "\n\nFeatures (id: what it does):\n" + gCands.map((g) => g.id + ": " + g.title).join("\n") +
      (taskCands.length ? "\n\nThe person's own tasks (id: task name - client) - pick one of these when the question is about finding a particular task:\n" + taskCands.map((t, i) => "task" + (i + 1) + ": " + t.text + (t.client ? " - " + t.client : "")).join("\n") : "");
    let picked = [];
    try {
      const text = await window.PcmAI.generate(system, prompt, { signal: aiAbort.signal,
        schema: { type: "object", properties: { ids: { type: "array", maxItems: 2, items: { type: "string", enum: ids } } }, required: ["ids"] } });
      let got = [];
      try { const j = JSON.parse((String(text).match(/\{[\s\S]*\}/) || ["{}"])[0]); got = Array.isArray(j.ids) ? j.ids : []; } catch (e) {}
      if (!got.length) got = ids.filter((id) => new RegExp("\\b" + id + "\\b").test(String(text)));
      picked = [...new Set(got.map(String))].map((id) => /^task\d+$/.test(id) ? taskCands[Number(id.slice(4)) - 1] || null : GUIDES.find((g) => g.id === id)).filter(Boolean).slice(0, 2);
    } catch (e) {
      if (!back) return;
      const nm = closest ? (closest.type === "task" ? "Task: " + closest.text : closest.title) : "";
      say("The AI couldn't answer (" + esc((e && e.message) || e) + ")." + (closest
        ? (autoGo ? " Taking you to the closest match: <b>" + esc(nm) + "</b>…" : ' Closest match: <button type="button" class="pcs-b pri" data-cl>' + esc(nm) + "</button>")
        : " Try other words, or ask in Help &amp; issues."));
      const cl = box.querySelector("[data-cl]"); if (cl) cl.onclick = () => pick(closest);
      if (autoGo && closest) setTimeout(() => { if (back) pick(closest); }, 1200);
      return;
    } finally { clearTimeout(stopT); aiAbort = null; }
    if (!back) return;
    if (!picked.length) {
      say("<b>✨ Nothing in this extension does that yet.</b><div class=\"pcs-sm\">If you think it should, suggest it in Help &amp; issues.</div>" +
        '<div class="pcs-row"><button type="button" class="pcs-b pri" data-hub>Open Help &amp; issues</button></div>');
      box.querySelector("[data-hub]").onclick = () => pick(GUIDES.find((g) => g.id === "issue"));
      return;
    }
    say("<div class=\"pcs-sm\">✨ Best match" + (autoGo ? " - taking you there\u2026" : "") + "</div>" + picked.map((g, i) =>
      '<div class="pcs-aig"><b>' + esc(g.type === "task" ? "Task: " + g.text : g.title) + '</b><div class="pcs-a">' + esc(g.type === "task" ? [g.client, g.status].filter(Boolean).join(" \u00b7 ") : g.a) + '</div><button type="button" class="pcs-b pri" data-g="' + i + '">Go there</button></div>').join(""));
    box.querySelectorAll("[data-g]").forEach((b) => { b.onclick = () => pick(picked[Number(b.dataset.g)]); });
    // Enter on a question: straight to the best match after a moment to read it.
    if (autoGo) setTimeout(() => { if (back && picked[0]) pick(picked[0]); }, 900);
  }
  window.PcmSearch = { open, flash, _settings: settings, _goSetting: goSetting, _parse: parseSmart, _label: smartLabel, _guides: GUIDES, _locate: locate,
    rankGuides, goGuide: (id) => { const g = GUIDES.find((x) => x.id === id); if (g) goGuide(g); return !!g; } };
})();
