// Dashboard styles: Default, Split, Cards, Table. Each person picks their own
// (Tasks › ⋯ More › Dashboard style, or the theme menu); kept in storage as dashStyle.
// Only the look changes: the rows, their buttons and every feature stay the same.
// Default sets nothing on the page, so it is exactly the normal dashboard.
(() => {
  "use strict";
  const root = document.documentElement, panel = document.querySelector('.panel[data-panel="dashboard"]');
  if (!panel) return;
  const STYLES = [
    ["default", "Default", "Everything, grouped in boxes"],
    ["split", "Split", "Tasks on the left, details beside them"],
    ["cards", "Cards", "One card for each task"],
    ["table", "Table", "Compact, like a sheet"],
  ];
  const ok = (k) => (STYLES.some((s) => s[0] === k) ? k : "default");
  const get = () => root.dataset.dash || "default";
  let picked = "default";

  const css = document.createElement("style");
  css.textContent = `
  .ds-cu { display: none; } /* Split's own button */
  html[data-dash] { --ds-line: color-mix(in srgb, var(--text) 13%, var(--card)); }

  /* ---------- all three: no scroll box inside the page, nothing said twice ---------- */
  html[data-dash] #dashTasks .cu-tasklist { height: auto !important; max-height: none !important; overflow: visible !important; }
  html[data-dash] #dashTasks .cu-tasklist + .cu-grip { display: none; }
  html[data-dash] #dashTasks .cu-groupwrap:has(> .ex-client) .cu-task .cu-client { display: none; } /* its heading names it */
  html[data-dash] #dashTasks .cu-tasklist > .cu-mgroup.ex-client.ex-client { border: 0; border-radius: 0; background: none; box-shadow: none; }
  html[data-dash] #dashTasks .cu-tasklist > .cu-wkgroup.cu-wkgroup { border: 0 !important; background: none; }
  html[data-dash] #dashTasks .cu-tasklist > .cu-wend { display: none; }

  /* ---------- Split and Cards: a task takes two lines or a card, so widths dragged for the columns don't apply ---------- */
  html:is([data-dash="split"], [data-dash="cards"]) #dashTasks .cu-task :is(.cu-who, .cu-due, .estpairs) { width: auto !important; min-width: 0 !important; overflow: visible; }
  html:is([data-dash="split"], [data-dash="cards"]) #dashTasks .cu-task > .tn-cbar.tn-cbar { left: 3px; top: 10px; bottom: 10px; } /* its colour mark, at the edge */
  html:is([data-dash="split"], [data-dash="cards"]) #dashTasks > .pcs-sorthead { display: none; }

  /* ---------- Split: the tasks on the left; the week's numbers, or the task you click, beside them ---------- */
  /* shades worked out from the palette's own text and card colours, so the parts stand apart in every one of them */
  html[data-dash="split"] { --ds-acc: color-mix(in srgb, var(--indigo) 65%, var(--text)); --ds-row: var(--card); --ds-line: color-mix(in srgb, var(--text) 16%, var(--card)); --ds-edge: color-mix(in srgb, var(--text) 28%, var(--card)); --ds-head: color-mix(in srgb, var(--indigo) 17%, color-mix(in srgb, var(--text) 5%, var(--card))); --ds-gut: 28px; }
  html[data-dash="split"][data-theme="dark"] { --ds-row: color-mix(in srgb, var(--text) 6%, var(--card)); --ds-line: color-mix(in srgb, var(--text) 21%, var(--card)); --ds-edge: color-mix(in srgb, var(--text) 36%, var(--card)); --ds-head: color-mix(in srgb, var(--indigo) 24%, color-mix(in srgb, var(--text) 13%, var(--card))); }
  html[data-dash="split"]:has(#dashTasks :is(.ar-box, .ac-box)) { --ds-gut: 48px; }
  html[data-dash="split"] .panel[data-panel="dashboard"] { max-width: none !important; }
  /* each client is a box of its own: its heading on top, its tasks in it (.ds-last: the box ends here, see ends()) */
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-mgroup.ex-client.ex-client { margin: 20px 0 0; padding: 9px 14px; min-height: 0; border: 1px solid var(--ds-edge); border-radius: 12px 12px 0 0; background: var(--ds-head); }
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-mgroup.ex-client.ex-client:first-child { margin-top: 0; }
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-mgroup.ex-client > b { font-size: 16px; font-weight: 700; letter-spacing: -.01em; }
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-mgroup.ex-client > span { font-size: 12px; }
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-mgroup.ex-client > b { flex: 0 1 auto; min-width: 0; max-width: none; } html[data-dash="split"] #dashTasks .cu-tasklist > .cu-mgroup.ex-client > b + span, html[data-dash="split"] #dashTasks .cu-tasklist > .cu-mgroup.ex-client > b ~ span:not(:has(button)) { flex-shrink: 1000; min-width: 0; } /* the name is the last to be cut */
  html[data-dash="split"] #dashTasks .cu-tasklist:has(> .ex-client) > :not(.ex-client, .pcm-panel, #_#_) { border-left: 1px solid var(--ds-edge) !important; border-right: 1px solid var(--ds-edge) !important; }
  html[data-dash="split"] #dashTasks .cu-tasklist:has(> .ex-client) > .ds-last.ds-last { border-bottom: 1px solid var(--ds-edge) !important; border-radius: 0 0 12px 12px !important; }
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-mgroup.ex-client.ds-last.ds-last { border-radius: 12px !important; }
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-wkgroup:not(.cu-gfold) { display: flex; align-items: center; gap: 0 6px; white-space: nowrap; }
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-wkgroup > span:not(.cu-tgwrap) { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-wkgroup.now > b { color: var(--ds-acc); }
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-wkgroup:not(:hover, :focus-within) > .cu-tgwrap { display: none; } html[data-dash="split"] #dashTasks .cu-tasklist > .cu-wkgroup > .cu-tgwrap { margin: -4px 0; }
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-wkgroup.cu-wkgroup { margin: 0; padding: 8px 14px 7px; font-size: 12px; border-bottom: 1px solid var(--ds-line) !important; background: color-mix(in srgb, var(--ds-head) 45%, var(--ds-row)); }
  /* a task: its name, then everything about it on one line under it; every name starts at the same place */
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-task { position: relative; display: flex; flex-flow: row wrap; align-items: center; gap: 7px 10px; box-sizing: border-box; margin: 0; padding: 11px 14px 12px var(--ds-gut) !important; border: 0 !important; border-bottom: 1px solid var(--ds-line) !important; border-radius: 0 !important; }
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-task:not(.cu-done, .cu-ho, .ac-on) { background-color: var(--ds-row); }
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-task.cu-gfold { display: none; }
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-task.cu-sub { padding-left: calc(var(--ds-gut) + 20px) !important; }
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-task.cu-task:hover { background-color: color-mix(in srgb, var(--indigo) 12%, var(--ds-row)); }
  html[data-dash="split"] #dashTasks .cu-task .nmwrap { display: contents; }
  html[data-dash="split"] #dashTasks .cu-task > *, html[data-dash="split"] #dashTasks .cu-task .nmwrap > * { order: 9; margin-left: 0; margin-right: 0; }
  html[data-dash="split"] #dashTasks .cu-task > .cu-drag { position: absolute; left: 9px; top: 0; bottom: 0; width: 14px; padding: 0; justify-content: center; }
  html[data-dash="split"] #dashTasks .cu-task .nmwrap > :is(.ar-box, .ac-box) { position: absolute; left: 25px; top: 12px; margin: 0; }
  html[data-dash="split"] #dashTasks .cu-task .nmwrap .nm { order: 1; flex: 1 1 200px; min-width: 0; margin: 0; font-size: 14px; font-weight: 500; line-height: 1.4; text-decoration: none; white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  html[data-dash="split"] #dashTasks .cu-task .nmwrap > .cu-warnb { order: 2; }
  html[data-dash="split"] #dashTasks .cu-task > .xp-rowpick { order: 0; }
  html[data-dash="split"] #dashTasks .cu-task > .ds-cu { order: 3; flex: none; display: inline-flex; align-items: center; min-height: 22px; box-sizing: border-box; padding: 0 9px; border: 1px solid var(--ds-edge); border-radius: 7px; background: var(--card); color: var(--muted); font-size: 11.5px; font-weight: 500; text-decoration: none; white-space: nowrap; }
  html[data-dash="split"] #dashTasks .cu-task > .ds-cu:is(:hover, :focus-visible) { border-color: var(--indigo); color: var(--text); }
  html[data-dash="split"] #dashTasks .cu-task::before { content: ""; order: 4; position: static; flex: 0 0 100%; height: 0; margin-top: -7px; border: 0; } /* the second line starts here */
  html[data-dash="split"] #dashTasks .cu-task > .cu-prio { order: 5; } html[data-dash="split"] #dashTasks .cu-task > .cu-prio.p-none { visibility: hidden; }
  html[data-dash="split"] #dashTasks .cu-task .cu-due { order: 6; min-width: 58px !important; padding: 0; background: none; color: var(--muted); font-size: 12px; font-weight: 400; text-align: left; }
  html[data-dash="split"] #dashTasks .cu-task .cu-due:is(.today, .overdue) { padding: 1px 6px; background: color-mix(in srgb, currentColor 13%, transparent); font-weight: 600; text-align: center; }
  html[data-dash="split"] #dashTasks .cu-task .cu-due.today { color: var(--ds-acc); } html[data-dash="split"] #dashTasks .cu-task .cu-due.overdue { color: var(--red); }
  html[data-dash="split"] #dashTasks .cu-task .cu-who { order: 7; display: inline-flex; }
  html[data-dash="split"] #dashTasks .cu-task .cu-client { order: 8; width: auto; max-width: 40%; }
  html[data-dash="split"] #dashTasks .cu-task .tn-marks { order: 10; }
  html[data-dash="split"] #dashTasks .cu-mgroup.ex-client:not(:hover, :focus-within) :is(.cu-tgwrap, .pcm-grpbtn) { display: none; }
  /* tracked out of the estimate; a dashed line when there is no estimate */
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-task::after { content: ""; order: 10; position: static; flex: 1 1 50px; max-width: 230px; width: auto; height: 7px; margin-left: auto; border: 0; border-radius: 4px; background: linear-gradient(var(--ds-c, #22a355) 0 0) 0 0 / calc(var(--ds-p, 0) * 100%) 100% no-repeat, color-mix(in srgb, var(--text) 17%, var(--ds-row)); }
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-task.ds-over { --ds-c: var(--red, #dc2626); }
  html[data-dash="split"] #dashTasks .cu-tasklist > .cu-task.ds-noest::after { height: 0; border-top: 2px dashed color-mix(in srgb, var(--text) 24%, var(--ds-row)); border-radius: 0; background: none; }
  html[data-dash="split"] #dashTasks .cu-task > .estpairs { order: 11; min-width: 118px !important; font-size: 13px; }
  html[data-dash="split"] #dashTasks .cu-task > .cu-actions { order: 12; }
  html[data-dash="split"] #dashTasks .cu-task > :is(.cu-rowmsg, .cu-rowconfirm) { order: 13; }
  html[data-dash="split"] .dash-side { min-width: 0; }
  @media (min-width: 1180px) {
    html[data-dash="split"] .panel[data-panel="dashboard"].on { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); align-items: start; }
    html[data-dash="split"] .panel[data-panel="dashboard"].on > * { grid-column: 1 / -1; min-width: 0; }
    html[data-dash="split"] .panel[data-panel="dashboard"].on > #dashTasksCard { grid-column: 1; order: 1; }
    html[data-dash="split"] .panel[data-panel="dashboard"].on > .dash-side { display: block; grid-column: 2; order: 2; align-self: stretch; } /* as tall as the tasks: what is in it stops where they end */
    html[data-dash="split"] .panel[data-panel="dashboard"] .dash-top { grid-template-columns: minmax(0, 1fr); }
    html[data-dash="split"] .panel[data-panel="dashboard"].on > :is(#dashDoneCard, #dashWeekDaysCard, #dashExploreCard) { order: 3; }
    /* a task is open: its details take the numbers' place and stay in view while the list scrolls */
    html[data-dash="split"] .panel[data-panel="dashboard"].on:has(#dashTasks .pcm-panel) > #dashTasksCard { grid-column: 1 / -1; }
    html[data-dash="split"] .panel[data-panel="dashboard"].on:has(#dashTasks .pcm-panel) > .dash-side { display: none; }
    html[data-dash="split"] #dashTasks .cu-tasklist:has(> .pcm-panel) { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); column-gap: 20px; align-items: start; grid-template-rows: repeat(400, auto) 1fr; } /* the last row takes the height the details need */
    html[data-dash="split"] #dashTasks .cu-tasklist:has(> .pcm-panel) > * { grid-column: 1; }
    html[data-dash="split"] #dashTasks :is(.cu-tasklist, #_#_) > .cu-task + .pcm-panel.pcm-panel { grid-column: 2; grid-row: 1 / -1; position: sticky; top: 76px; max-height: calc(100vh - 92px); overflow-y: auto; margin: 0 !important; border-radius: 12px !important; }
    html[data-dash="split"] #dashTasks :is(.cu-tasklist, #_#_) > .cu-task:has(+ .pcm-panel) { margin: 0 !important; padding: 11px 14px 12px var(--ds-gut) !important; border: 0 !important; border-bottom: 1px solid var(--ds-line) !important; border-radius: 0 !important; box-shadow: inset 5px 0 0 var(--pcm-acc) !important; }
    html[data-dash="split"] #dashTasks :is(.cu-tasklist, #_#_) > .cu-task.ds-last:has(+ .pcm-panel) { border-bottom-color: var(--ds-edge) !important; border-radius: 0 0 12px 12px !important; }
    /* its row isn't right above it here, so the details say the name themselves, with the close button beside it */
    html[data-dash="split"] #dashTasks .pcm-head { position: relative; }
    html[data-dash="split"] #dashTasks .pcm-head.same { flex-flow: column; align-items: stretch; }
    html[data-dash="split"] #dashTasks .pcm-head > .pcm-title { order: 0; flex-flow: row wrap; gap: 10px; } html[data-dash="split"] #dashTasks .pcm-head > .pcm-title > .t { display: block; flex: 1 1 100%; box-sizing: border-box; padding-right: 40px; font-size: 16px; line-height: 1.4; }
    html[data-dash="split"] #dashTasks .pcm-meta-acts > .pcm-x { position: absolute; top: 10px; right: 10px; }
    html[data-dash="split"] #dashTasks .pcm-wnline { gap: 6px 8px; } html[data-dash="split"] #dashTasks :is(.pcm-wnline > b, .pcm-teamdocs-h) { flex-basis: 76px; }
  }
  @media (min-width: 1180px) and (min-height: 860px) { html[data-dash="split"] .panel[data-panel="dashboard"] .dash-top { position: sticky; top: 76px; } } /* a lower window couldn't show all of it */

  /* ---------- Cards ---------- */
  html[data-dash="cards"] #dashTasks .cu-tasklist { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 300px), 1fr)); gap: 12px; padding-top: 4px; }
  html[data-dash="cards"] #dashTasks .cu-tasklist > :not(.cu-task) { grid-column: 1 / -1; }
  html[data-dash="cards"] #dashTasks .cu-tasklist > .cu-mgroup.ex-client.ex-client { margin: 12px 0 0; padding: 0 0 8px; min-height: 0; border-bottom: 2px solid var(--ds-line); }
  html[data-dash="cards"] #dashTasks .cu-tasklist > .cu-mgroup.ex-client:first-child { margin-top: 0; }
  html[data-dash="cards"] #dashTasks .cu-tasklist > .cu-wkgroup { padding: 2px 0 0; }
  html[data-dash="cards"] #dashTasks .cu-tasklist > .cu-task { display: flex; flex-flow: row wrap; align-items: center; align-content: space-between; gap: 8px; min-height: 124px; box-sizing: border-box; margin: 0; padding: 12px 14px 14px !important; border: 1px solid var(--ds-line) !important; border-radius: 12px !important; background-color: color-mix(in srgb, var(--text) 2.5%, var(--card)); }
  html[data-dash="cards"] #dashTasks .cu-tasklist > .cu-task:hover { border-color: var(--indigo) !important; box-shadow: none; }
  html[data-dash="cards"] #dashTasks .cu-tasklist > .cu-task.cu-done { background-color: color-mix(in srgb, var(--green, #16a34a) 9%, var(--card)); box-shadow: none; }
  html[data-dash="cards"] #dashTasks .cu-tasklist > .cu-task.cu-gfold { display: none; }
  html[data-dash="cards"] #dashTasks .cu-task .nmwrap { display: contents; }
  html[data-dash="cards"] #dashTasks .cu-task > *, html[data-dash="cards"] #dashTasks .cu-task .nmwrap > * { order: 3; }
  html[data-dash="cards"] #dashTasks .cu-task > :is(.cu-drag, .cu-prio) { order: 1; }
  html[data-dash="cards"] #dashTasks .cu-task > .cu-prio.p-none { display: none; }
  html[data-dash="cards"] #dashTasks .cu-task .cu-due { order: 2; width: auto; padding: 1px 9px; }
  html[data-dash="cards"] #dashTasks .cu-task .cu-client { order: 2; width: auto; max-width: 60%; }
  html[data-dash="cards"] #dashTasks .cu-task .tn-marks { order: 4; margin-left: auto; }
  html[data-dash="cards"] #dashTasks .cu-task .nmwrap .nm { order: 6; flex: 1 0 100%; width: 100%; margin: 0; font-size: 14px; font-weight: 600; line-height: 1.4; white-space: normal; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; }
  html[data-dash="cards"] #dashTasks .cu-task .cu-who { order: 7; width: auto; }
  html[data-dash="cards"] #dashTasks .cu-task > .estpairs { order: 8; width: auto; min-width: 0; }
  html[data-dash="cards"] #dashTasks .cu-task > .cu-actions { order: 9; margin-left: auto; }
  html[data-dash="cards"] #dashTasks .cu-task.cu-sub::before { display: none; }
  /* how much of the estimate is tracked: a line along the bottom of the card */
  html[data-dash="cards"] #dashTasks .cu-tasklist > .cu-task::after { content: ""; position: absolute; left: 14px; bottom: 5px; top: auto; width: calc((100% - 28px) * var(--ds-p, 0)); height: 3px; border: 0; border-radius: 3px; background: var(--green, #16a34a); }
  html[data-dash="cards"] #dashTasks .cu-tasklist > .cu-task.ds-over::after { background: var(--red, #dc2626); }
  /* an open task's card is as wide as its details under it */
  html[data-dash="cards"] #dashTasks .cu-tasklist > .cu-task:has(+ .pcm-panel) { grid-column: 1 / -1; min-height: 0; }
  html[data-dash="cards"] #dashTasks :is(.cu-tasklist, #_#_) > .pcm-panel { margin-top: -12px !important; } /* closes the grid's gap under its card */

  /* ---------- Table ---------- */
  html[data-dash="table"] .panel[data-panel="dashboard"] { max-width: none !important; }
  html[data-dash="table"] .dash-top .dash-card { padding-top: 14px; padding-bottom: 14px; }
  html[data-dash="table"] #dashTasks .cu-tasklist { padding: 0; border: 1px solid var(--ds-line); border-radius: 0; }
  html[data-dash="table"] #dashTasks .cu-done-pill { inset: 5px 0 5px 8px; }
  html[data-dash="table"] #dashTasks > .pcs-sorthead { margin-bottom: 0; border-bottom: 0; }
  html[data-dash="table"] #dashTasks .cu-tasklist > .cu-mgroup.ex-client.ex-client { margin: 0; padding: 5px 10px; min-height: 0; background: var(--bg2); border-bottom: 1px solid var(--ds-line) !important; }
  html[data-dash="table"] #dashTasks .cu-tasklist > .cu-mgroup.ex-client > b { font-size: 13px; }
  html[data-dash="table"] #dashTasks .cu-tasklist > .cu-wkgroup.cu-wkgroup { margin: 0; padding: 3px 10px; font-size: 12px; border-bottom: 1px solid var(--ds-line) !important; }
  html[data-dash="table"] #dashTasks .cu-tasklist > .cu-task { margin: 0; padding: 0 8px !important; min-height: 32px; font-size: 13px; border: 0 !important; border-bottom: 1px solid var(--ds-line) !important; border-radius: 0 !important; align-items: center; flex-wrap: nowrap; }
  html[data-dash="table"] #dashTasks .cu-tasklist > .cu-task.has-msg { flex-wrap: wrap; }
  html[data-dash="table"] #dashTasks .cu-tasklist > .cu-task.cu-sub { padding-left: 40px !important; }
  html[data-dash="table"] #dashTasks .cu-tasklist > .cu-task:last-child { border-bottom: 0 !important; }
  html[data-dash="table"] #dashTasks .cu-task > :is(.nmwrap, .estpairs, .cu-actions) { align-self: stretch; align-items: center; }
  html[data-dash="table"] #dashTasks .cu-task :is(.cu-who, .cu-client, .cu-due) { align-self: stretch; display: inline-flex; align-items: center; justify-content: flex-start; }
  html[data-dash="table"] #dashTasks .cu-groupwrap:has(> .ex-client) .cu-task .cu-client { display: none; }
  html[data-dash="table"] #dashTasks .cu-task :is(.cu-who, .cu-client, .cu-due, .estpairs, .cu-actions) { box-sizing: border-box; padding-left: 9px; border-left: 1px solid var(--ds-line); border-radius: 0; }
  html[data-dash="table"] #dashTasks .cu-task .cu-who { width: 66px; min-width: 76px; } /* everyone fits, also in a narrower dragged column */
  html[data-dash="table"] #dashTasks .cu-task .cu-due { width: 72px; }
  html[data-dash="table"] #dashTasks .cu-task .cu-client:not(.cu-ho-pill, .cu-own-pill), html[data-dash="table"] #dashTasks .cu-task .cu-due { background: none; }
  html[data-dash="table"] #dashTasks .cu-task .cu-iconbtn { width: 24px; height: 22px; min-height: 0; padding: 0; }

  @container cutl (max-width: 560px) {
    html[data-dash="table"] #dashTasks .cu-task .cu-who { display: none; }
    html[data-dash="table"] #dashTasks .cu-task .cu-due { width: 54px; }
    html[data-dash="table"] #dashTasks .cu-task :is(.cu-due, .estpairs, .cu-actions) { padding-left: 5px; }
    html[data-dash="table"] #dashTasks .cu-task .estpairs { width: auto; min-width: 0; }
  }
  @container cutl (max-width: 380px) { html[data-dash="table"] #dashTasks .cu-task :is(.est-guess, .cu-prio) { display: none; } }

  /* ---------- the picker ---------- */
  .ds-pop { position: fixed; z-index: 2147483000; top: 72px; right: 24px; width: min(420px, calc(100vw - 32px)); max-height: calc(100vh - 84px); overflow-y: auto; box-sizing: border-box; padding: 16px; border: 1px solid var(--border); border-radius: 14px; background: var(--card); color: var(--text); box-shadow: 0 16px 44px rgba(0,0,0,.28); font-size: 13px; }
  .ds-top { display: flex; align-items: center; margin-bottom: 12px; } .ds-top b { flex: 1; font-size: 15px; }
  .ds-top button { border: 0; background: none; color: var(--muted); font-size: 15px; cursor: pointer; padding: 4px 8px; border-radius: 6px; } .ds-top button:hover { background: var(--bg2); color: var(--text); }
  .ds-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
  .ds-tile { display: block; text-align: left; margin: 0; padding: 8px 8px 10px; border: 1px solid var(--border); border-radius: 10px; background: var(--card); color: var(--text); font: inherit; cursor: pointer; }
  .ds-tile:hover { border-color: var(--indigo); } .ds-tile[aria-pressed="true"] { border-color: var(--indigo); box-shadow: 0 0 0 2px var(--indigo); }
  .ds-tile b, .ds-tile small { display: block; padding: 0 4px; } .ds-tile small { color: var(--muted); font-size: 12px; font-weight: 400; margin-top: 2px; line-height: 1.35; }
  .ds-pic { display: block; width: 100%; height: 74px; margin-bottom: 8px; border-radius: 6px; background: var(--bg2); color: var(--text); }
  `;
  document.head.appendChild(css);

  // Tiny drawings of each style, in the page's own colours.
  const R = (x, y, w, h, o, c) => '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="2" fill="' + (c || "currentColor") + '" opacity="' + o + '"/>';
  const PIC = {
    default: R(8, 7, 88, 18, .16) + R(102, 7, 70, 18, .16) + R(8, 31, 164, 9, .8, "var(--indigo)") + R(8, 43, 164, 6, .16) + R(8, 52, 164, 9, .8, "var(--indigo)") + R(8, 64, 164, 6, .16),
    split: [8, 25, 42, 59].map((y, i) => R(8, y, 88, 13, i === 1 ? .8 : .16, i === 1 ? "var(--indigo)" : "")).join("") + R(102, 8, 70, 64, .16) + R(108, 15, 44, 4, .6) + [28, 38, 48, 58].map((y) => R(108, y, 58, 3, .35)).join(""),
    cards: [8, 64, 120].map((x) => [7, 41].map((y) => R(x, y, 52, 28, .14) + R(x + 6, y + 7, 34, 3, .5) + R(x + 6, y + 21, 22, 3, .9, "var(--indigo)")).join("")).join(""),
    table: R(8, 7, 164, 8, .8, "var(--indigo)") + [19, 28, 37, 46, 55, 64].map((y) => R(8, y, 98, 4, .28) + R(110, y, 28, 4, .28) + R(142, y, 30, 4, .28)).join(""),
  };

  // The tracked share of each card (0 to 1), and "over" when it passed the estimate.
  function meters() {
    if (get() !== "cards" && get() !== "split") return;
    for (const r of panel.querySelectorAll("#dashTasks .cu-task")) {
      const t = r._cuTask || {}, est = Number(t.estimateMs) || 0, trk = r.querySelector(".trk");
      // The same time the row shows: everyone's on a shared task, and a running task counts on.
      const live = trk && trk.dataset.liveFrom ? Number(trk.dataset.liveBase) + Math.max(0, Date.now() - Number(trk.dataset.liveFrom)) : Number(t.spentMs) || 0;
      const spent = r.querySelector(".trk-all.tot") ? Math.max(live, Number(t.totalSpentMs) || 0) : live;
      r.style.setProperty("--ds-p", (est ? Math.min(1, spent / est) : 0).toFixed(3));
      r.classList.toggle("ds-over", est > 0 && spent > est + 2 * 60000); // red when the row's own time is (CU_OVER_GRACE_MS)
      r.classList.toggle("ds-noest", !est);
    }
  }
  // Split: a click on a task opens its details here, so opening it in ClickUp has its own button.
  function clickup() {
    if (get() !== "split") return;
    for (const r of panel.querySelectorAll("#dashTasks .cu-task")) {
      const nm = r.querySelector(".nm"), url = String((nm && nm.href) || "");
      let a = r.querySelector(".ds-cu");
      if (!/^https:/.test(url)) { if (a) a.remove(); continue; }
      if (!a) {
        a = document.createElement("a");
        a.className = "ds-cu"; a.textContent = "ClickUp \u2197"; a.title = "Open this task in ClickUp";
        a.target = "_blank"; a.rel = "noopener"; a.draggable = false;
        r.appendChild(a);
      }
      if (a.href !== url) a.href = url;
    }
  }
  // Split: where each client's box ends (its last row that shows; folding and refreshes move it).
  function ends() {
    if (get() !== "split") return;
    for (const l of panel.querySelectorAll("#dashTasks .cu-tasklist")) {
      let last = null;
      const end = () => { if (last) last.classList.add("ds-last"); };
      for (const n of l.children) {
        n.classList.remove("ds-last");
        if (n.classList.contains("ex-client")) { end(); last = n; }
        else if (last && !n.matches(".pcm-panel, .cu-gfold, .cu-wend, [hidden]")) last = n;
      }
      end();
    }
  }
  function paint(k) {
    if (ok(k) === "default") delete root.dataset.dash; else root.dataset.dash = k;
    meters(); clickup(); ends();
    window.dispatchEvent(new Event("resize")); // the column headings measure the rows again
  }
  function set(k) {
    picked = ok(k); paint(picked);
    try { localStorage.setItem("pcmDash", picked); } catch (e) {}
    chrome.storage.local.set({ dashStyle: picked }).catch(() => {});
  }
  // A search result or how-to that points at something this style leaves out: the
  // normal dashboard shows it, until you pick again or reopen the page.
  function showFor(el) {
    if (!root.dataset.dash || !panel.contains(el) || el.getClientRects().length) return;
    const k = root.dataset.dash;
    delete root.dataset.dash;
    if (el.getClientRects().length) paint("default"); else root.dataset.dash = k;
  }

  let pop = null;
  const close = () => { if (pop) { pop.remove(); pop = null; } };
  function open() {
    close();
    if (location.hash && location.hash !== "#dashboard") location.hash = "#dashboard"; // see it change
    pop = document.createElement("div");
    pop.className = "ds-pop"; pop.setAttribute("role", "dialog"); pop.setAttribute("aria-label", "Dashboard style");
    pop.innerHTML = '<div class="ds-top"><b>Dashboard style</b><button type="button" data-close aria-label="Close">\u2715</button></div><div class="ds-grid">' +
      STYLES.map(([k, n, d]) => '<button type="button" class="ds-tile" data-ds="' + k + '"><svg class="ds-pic" viewBox="0 0 180 76" preserveAspectRatio="none" aria-hidden="true">' + PIC[k] + "</svg><b>" + n + "</b><small>" + d + "</small></button>").join("") + "</div>";
    const mark = () => pop.querySelectorAll("[data-ds]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.ds === get())));
    pop.addEventListener("click", (e) => {
      const b = e.target.closest("[data-ds]");
      if (b) { set(b.dataset.ds); mark(); }
      if (e.target.closest("[data-close]")) close();
    });
    mark();
    document.body.appendChild(pop);
    (pop.querySelector('[aria-pressed="true"]') || pop.querySelector("[data-ds]")).focus();
  }
  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-dash-style]")) { setTimeout(open, 0); return; } // after the menu it is in has closed
    if (pop && !pop.contains(e.target)) close();
  });

  try { picked = ok(localStorage.getItem("pcmDash")); } catch (e) {} // at once, so the page never flashes the other look
  paint(picked);
  chrome.storage.local.get("dashStyle").then((g) => { if (g.dashStyle) { picked = ok(g.dashStyle); paint(picked); } }).catch(() => {});
  chrome.storage.onChanged.addListener((ch, area) => { if (area === "local" && ch.dashStyle && ok(ch.dashStyle.newValue) !== picked) { picked = ok(ch.dashStyle.newValue); paint(picked); } });
  const list = document.getElementById("dashTasks");
  if (list) {
    const seen = { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] };
    const mo = new MutationObserver(() => { mo.disconnect(); meters(); clickup(); ends(); mo.observe(list, seen); }); // not told about its own marks
    mo.observe(list, seen);
  }
  window.PcmDashStyle = { get, set, open, showFor };
})();
