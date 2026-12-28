// Esc everywhere: the one safety net behind every pop-up's own Esc handling.
// Most menus, dialogs and editors close on Esc themselves. When nothing did, Esc
// closes the topmost open pop-up / menu / dialog (with its own close button when
// it has one); with nothing open it leaves a text box, or presses the page's
// visible Back button. One step per press, never two.
// Parts opened inside a page (a person's card, a task's details, a "✕ Close" panel)
// are steps too: they are remembered as they are opened, and Esc closes the newest
// thing first, then the one before it, and only then goes back a page.
(() => {
  "use strict";
  const LAYER = '[role="dialog"], [role="menu"], [role="listbox"], [role="alertdialog"], dialog[open], [aria-modal="true"], .pcs-back, .pcal-pop:not(.pcal-inline), .pet-card, .sd-sharemenu, .cu-sharemenu, .pcm-planmenu, [id$="Pop"], [id$="Menu"], [id$="Sheet"]';
  const CLOSE = '[data-close], [data-x], .x, .close, .pcm-close, [aria-label="Close" i], [aria-label^="Close " i], [title="Close" i]';
  const CLOSE_TEXT = /^(×|✕|✖|close|cancel|not now)$/i;
  // "← Back", "← Site monitor", "← All teams"; never a bare ‹ (that is "previous month / week")
  const BACK_TEXT = /^(?:(?:←|⟵|⬅)\s*[A-Za-z]|back\b)/i;

  function shown(e) {
    if (!e || !e.isConnected || e.hidden || e.closest("[hidden]")) return false;
    const cs = getComputedStyle(e);
    if (cs.display === "none" || cs.visibility === "hidden") return false; // not opacity: pop-ups fade in from 0
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  // Open layers, innermost last (a layer inside another one counts once: the inner one).
  function layers() {
    const all = [...document.querySelectorAll(LAYER)].filter(shown);
    return all.filter((e) => !all.some((o) => o !== e && e.contains(o)));
  }
  function closeBtn(layer) {
    const own = (b) => shown(b) && !b.disabled;
    const byAttr = [...layer.querySelectorAll(CLOSE)].find(own);
    if (byAttr) return byAttr;
    return [...layer.querySelectorAll("button")].filter(own).find((b) => CLOSE_TEXT.test((b.textContent || "").trim()));
  }
  // A click that stays on the button (does not bubble), so other open pop-ups
  // don't take it as "a click outside me" and close too.
  const quiet = (el) => el.dispatchEvent(new MouseEvent("click", { bubbles: false, cancelable: true, view: window }));
  function press(el, layer, alone) {
    quiet(el);
    if (!shown(layer)) return true;
    if (alone) { el.click(); return !shown(layer); } // handlers on a parent need the normal click
    return false;
  }
  // alone: no other layer open, so a normal (bubbling) click is harmless.
  function closeLayer(layer, alone) {
    if (layer._esc) { layer._esc(); return true; } // it says itself how it closes
    const b = closeBtn(layer);
    if (b && press(b, layer, true)) return true;
    // A menu opened by a button: that button (aria-expanded) closes it again.
    const id = layer.id;
    const opener = (id && document.querySelector('[aria-controls="' + CSS.escape(id) + '"][aria-expanded="true"]')) ||
      [...(layer.parentElement ? layer.parentElement.querySelectorAll(':scope > [aria-expanded="true"], :scope > * > [aria-expanded="true"]') : [])].find((x) => !layer.contains(x));
    if (opener && press(opener, layer, alone)) return true;
    const was = openerOf.get(layer);
    if (was && was !== opener && shown(was) && press(was, layer, alone)) return true;
    if ("hidden" in layer && layer.matches('[role="menu"], [role="listbox"], [id$="Menu"], [id$="Pop"]')) { layer.hidden = true; return true; }
    if (!alone) return false;
    // Otherwise a click outside it, the way most pop-ups close.
    for (const t of ["pointerdown", "mousedown", "click"]) document.body.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window, clientX: 1, clientY: 1 }));
    return !shown(layer);
  }
  const editable = (t) => t && t.nodeType === 1 && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
  const page = () => [...document.querySelectorAll(".panel")].find(shown) || document;
  // The innermost one: "← All projects" comes before "← All teams" above it.
  function backBtn() {
    return [...page().querySelectorAll("button, a[role=button], a.back, .back")].filter((b) => !b.disabled).findLast((b) => shown(b) && (BACK_TEXT.test((b.textContent || "").trim()) || /^back\b/i.test(b.getAttribute("aria-label") || "")));
  }

  // When each layer showed up: with two or more open, Esc closes the newest one
  // (the page-wide handlers run in load order, not in the order things opened).
  const seen = new Map(), openerOf = new WeakMap();
  let mq = false, lastBtn = null;
  // The button that opened a layer closes it again (a toggle), without touching any other open layer.
  addEventListener("pointerdown", (e) => { lastBtn = e.target && e.target.closest ? e.target.closest('button, [role="button"], a, summary') : null; }, true);
  const note = () => { if (mq) return; mq = true; setTimeout(() => { mq = false; const now = layers(); for (const l of now) if (!seen.has(l)) { seen.set(l, performance.now()); if (lastBtn && !l.contains(lastBtn)) openerOf.set(l, lastBtn); } for (const l of [...seen.keys()]) if (!now.includes(l)) seen.delete(l); }, 30); };
  new MutationObserver(note).observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "class", "style", "open"] });
  const newest = (ls) => ls.slice().sort((a, b) => (seen.get(a) || 0) - (seen.get(b) || 0)).pop();

  // ---- parts opened inside a page ----
  const TOGGLE = "[aria-expanded], summary";
  // Never a step: menus of the frame, and folds that are a saved choice (hiding them is not "going back").
  const KEEP = 'nav, header, .sidenav, [aria-haspopup], [data-foldbtn], [data-fold], [data-open], [data-extopen], [data-ihopen], [data-optcollapse], [data-prjx]';
  const FOLD_TEXT = /^[▸▾]\s*(show|hide)$/i;
  const SHUT_TEXT = /^(?:[✕✖×]\s*)?close$/i, SHUT_MARK = /^[✕✖×]\s*close$/i;
  const words = (b) => (b.textContent || "").trim();
  const isOpen = (t) => (t.tagName === "SUMMARY" ? !!(t.parentElement && t.parentElement.open) : t.getAttribute("aria-expanded") === "true");
  const shuts = (re) => [...document.querySelectorAll("button")].filter((b) => re.test(words(b)) && !b.disabled && shown(b));
  // Pages redraw themselves, so a part is found again by its id or data-* values.
  function selOf(el) {
    if (el.id) return "#" + CSS.escape(el.id);
    const d = [...el.attributes].filter((a) => a.name.startsWith("data-") && a.name !== "data-tip").map((a) => "[" + a.name + '="' + CSS.escape(a.value) + '"]').join("");
    return d ? el.tagName.toLowerCase() + d : "";
  }
  let steps = []; // { el, sel, kind: "toggle" | "shut", at }
  const live = (s) => { const ok = (x) => shown(x) && (s.kind === "shut" ? SHUT_TEXT.test(words(x)) : isOpen(x)); return ok(s.el) ? s.el : (s.sel && [...document.querySelectorAll(s.sel)].find(ok)) || null; };
  const add = (el, kind, at) => { const sel = selOf(el); steps = steps.filter((s) => s.el !== el && !(sel && s.sel === sel)); steps.push({ el, sel, kind, at }); if (steps.length > 30) steps.shift(); };
  window.addEventListener("click", (e) => {
    if (!e.isTrusted || !e.target || !e.target.closest) return;
    const at = performance.now(), row = e.target.closest(".cu-task");
    const t = e.target.closest(TOGGLE) || (row && row.querySelector(".pcm-chev[aria-expanded]")); // a click on the row can open it too
    const tog = t && !t.closest(KEEP) && !FOLD_TEXT.test(words(t)) && !isOpen(t) ? { el: t, sel: selOf(t), kind: "toggle" } : null;
    const had = new Set(shuts(SHUT_TEXT)), hadLayers = new Set(layers());
    const look = () => {
      const now = tog && live(tog);
      if (now) add(now, "toggle", at);
      // A new "✕ Close": the part this click opened. One that belongs to a pop-up is the pop-up's own.
      for (const b of shuts(SHUT_TEXT)) { const l = b.closest(LAYER); if (!had.has(b) && !(l && !hadLayers.has(l))) add(b, "shut", at); }
    };
    setTimeout(look, 0); setTimeout(look, 350);
  }, true);
  // The newest part still open. inside: only parts within that pop-up.
  function step(inside) {
    steps = steps.filter((s) => live(s));
    const l = steps.filter((s) => !inside || inside.contains(live(s))).sort((a, b) => a.at - b.at).pop();
    return l ? { ...l, now: live(l) } : null;
  }
  const shut = (s) => { steps = steps.filter((x) => x.sel !== s.sel || x.el !== s.el); s.now.click(); };

  // Did a handler of the page's own already do something with this Esc? Anything on the page changed.
  let changed = false;
  const real = (l) => l.some((m) => (m.type === "attributes" ? m.target.getAttribute(m.attributeName) !== m.oldValue : m.addedNodes.length || m.removedNodes.length));
  const eye = new MutationObserver((l) => { changed = changed || real(l); });

  let before = null;
  // Capture: what was open before any handler ran.
  window.addEventListener("keydown", (e) => {
    before = e.key === "Escape" ? layers() : null;
    if (!before || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing) return;
    changed = false;
    eye.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeOldValue: true });
    setTimeout(() => eye.disconnect(), 0);
    if (!before.length) return;
    const top = newest(before);
    if (!editable(e.target)) {
      const s = step(top) || step();
      if (s && (top.contains(s.now) || s.at > (seen.get(top) ?? Infinity))) { e.preventDefault(); e.stopImmediatePropagation(); before = null; shut(s); return; }
    }
    if (before.length < 2) return;
    if (editable(e.target) && top.contains(e.target)) return; // typing in it: its own Esc (cancel an edit) first
    if (closeLayer(top, false)) { e.preventDefault(); e.stopImmediatePropagation(); before = null; }
  }, true);
  // Bubble, last of all: act only if nothing else handled this Esc.
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing) return;
    const was = before || []; before = null;
    changed = changed || real(eye.takeRecords());
    if (was.some((l) => !shown(l))) return; // someone already closed their layer
    if (changed) return; // or something else of the page
    const open = layers().filter((l) => was.includes(l));
    if (open.length) {
      const top = newest(open);
      if (top.matches(".sd-panel") && editable(e.target) && top.contains(e.target)) { e.preventDefault(); e.target.blur(); return; } // a whole page, not a small dialog
      if (closeLayer(top, open.length === 1)) e.preventDefault();
      return;
    }
    const t = e.target;
    if (editable(t)) { t.blur(); return; }
    // A part opened by itself (a link, a restored page) was never clicked open: its "✕ Close" still says it is there.
    const s = step(), x = s ? null : shuts(SHUT_MARK).filter((b) => page().contains(b)).pop();
    if (s || x) { e.preventDefault(); if (s) shut(s); else x.click(); return; }
    const b = backBtn();
    if (b) { e.preventDefault(); b.click(); }
  });
  window.PcmEsc = { layers, backBtn, step };
})();
