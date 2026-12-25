// Runs inside a Google file shown in the extension's own file window (viewer.js). A key pressed in there never
// reaches the extension, so Esc is passed on - unless Google needs it first (a cell being edited, an open menu or dialog).
(() => {
  "use strict";
  const own = "chrome-extension://" + chrome.runtime.id;
  if (window.top === window || location.ancestorOrigins[location.ancestorOrigins.length - 1] !== own) return;
  const seen = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 1 && r.height > 1 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight && s.visibility !== "hidden" && s.display !== "none"; };
  // Sheets keeps its cell editor on the page all the time, moved out of sight when no cell is being edited.
  const BUSY = ".input-box, .goog-menu, .docs-dialog, .modal-dialog, .docs-findinput-container, [role=dialog], [role=alertdialog], [role=menu], [role=listbox]";
  const busy = () => {
    const d = (() => { try { return window.parent !== window.top && window.parent.document ? window.parent.document : document; } catch (e) { return document; } })(); // Docs types into a small empty frame of its own
    const a = document.activeElement;
    return [...d.querySelectorAll(BUSY)].some(seen) || !!(a && a.matches("input, textarea, select") && seen(a));
  };
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing || busy()) return;
    window.top.postMessage({ pcmFrameEsc: 1 }, own);
  }, true);
})();
