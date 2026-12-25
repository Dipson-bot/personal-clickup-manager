// A report shown in the viewer, with its own buttons working. This page is a sandbox page (manifest "sandbox"):
// it has no access to the extension, its storage or its sign-ins, so the report's scripts can't reach them.
// The viewer sends the report once; it then replaces this page.
window.addEventListener("message", (e) => {
  if (e.source !== window.parent || !e.data || typeof e.data.html !== "string") return;
  document.open(); document.write(e.data.html); document.close(); // also drops this listener: one report per frame
  // Esc in the report closes the window it is shown in, unless the report used it itself.
  window.addEventListener("keydown", (k) => { if (k.key === "Escape" && !k.defaultPrevented) window.parent.postMessage({ reportFrame: "esc" }, "*"); });
});
window.parent.postMessage({ reportFrame: "ready" }, "*");
