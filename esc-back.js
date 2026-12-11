// Esc everywhere: the one safety net behind every pop-up's own Esc handling.
// Most menus, dialogs and editors close on Esc themselves. When nothing did, Esc
// closes the topmost open pop-up / menu / dialog (with its own close button when
// it has one); with nothing open it leaves a text box, or presses the page's
// visible Back button. One layer per press, never two.
(() => {
  "use strict";
  const LAYER = '[role="dialog"], [role="menu"], [role="listbox"], [role="alertdialog"], dialog[open], [aria-modal="true"], .pcs-back, .pcal-pop, .pet-card, [id$="Pop"], [id$="Menu"], [id$="Sheet"]';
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
  function backBtn() {
    const scope = document.querySelector(".panel.active, .panel:not([hidden])") || document;
    return [...scope.querySelectorAll("button, a[role=button], a.back, .back")].find((b) => shown(b) && (BACK_TEXT.test((b.textContent || "").trim()) || /^back\b/i.test(b.getAttribute("aria-label") || "")));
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

  let before = null;
  // Capture: what was open before any handler ran.
  window.addEventListener("keydown", (e) => {
    before = e.key === "Escape" ? layers() : null;
    if (!before || before.length < 2 || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing) return;
    const top = newest(before);
    if (editable(e.target) && top.contains(e.target)) return; // typing in it: its own Esc (cancel an edit) first
    if (closeLayer(top, false)) { e.preventDefault(); e.stopImmediatePropagation(); before = null; }
  }, true);
  // Bubble, last of all: act only if nothing else handled this Esc.
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing) return;
    const was = before || []; before = null;
    if (was.some((l) => !shown(l))) return; // someone already closed their layer
    const open = layers().filter((l) => was.includes(l));
    if (open.length) {
      const top = newest(open);
      if (closeLayer(top, open.length === 1)) e.preventDefault();
      return;
    }
    const t = e.target;
    if (editable(t)) { t.blur(); return; }
    const b = backBtn();
    if (b) { e.preventDefault(); b.click(); }
  });
  window.PcmEsc = { layers, backBtn };
})();
