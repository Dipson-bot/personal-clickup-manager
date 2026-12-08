// The card a Slack notification opens when its body is clicked (background.js slackQuickCard):
// the message with "👀" and "✅" (reactions), "On it" (replies "Looking into it" in its thread) and a box
// for your own reply (posted in the thread too, like Slack tab › Reply).
(async () => {
  const k = new URLSearchParams(location.search).get("k") || "";
  const $ = (id) => document.getElementById(id);
  const say = (t, bad) => { $("msg").textContent = t; $("msg").className = "msg" + (bad ? " err" : ""); };
  const g = await chrome.storage.local.get("slackMentions").catch(() => ({}));
  const it = (((g.slackMentions || {}).items) || []).find((x) => x.k === k);
  if (!it) { $("who").textContent = "That message isn't on the list any more."; document.querySelectorAll("button, textarea").forEach((b) => { b.disabled = true; }); return; }
  const send = async () => {
    const text = $("replyText").value.trim();
    if (!text) { $("replyText").focus(); return; }
    $("replySend").disabled = true; say("Sending…");
    const r = await new Promise((ok) => chrome.runtime.sendMessage({ type: "SLACK_MENTION_REPLY", k, text }, (x) => { void chrome.runtime.lastError; ok(x || null); }));
    if (r && r.ok) { say("Replied ✓"); setTimeout(() => window.close(), 1200); }
    else { say((r && r.error) || "No answer - reload the extension and try again.", true); $("replySend").disabled = false; }
  };
  $("replySend").onclick = send;
  $("replyText").onkeydown = (e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); send(); } };
  $("who").textContent = (it.whoName || "Someone") + (it.kind === "dm" ? " sent you a DM" : " tagged you");
  $("where").textContent = it.kind === "dm" ? "Direct message" : "#" + (it.channel || "a channel") + (it.client ? " · " + it.client : "");
  $("text").textContent = it.text || "";
  // Images and files in the message: previews of the images (read with your Slack sign-in), names of the rest.
  const files = it.files || [];
  // Nothing to show here (an attachment noted before files were kept): say so instead of an empty box.
  if (!it.text && !files.length && !new URLSearchParams(location.search).get("again")) {
    $("text").textContent = "Reading the message from Slack…";
    chrome.runtime.sendMessage({ type: "SLACK_ITEM_REFRESH", k }, (r) => { void chrome.runtime.lastError; if (r && r.ok && r.files) location.search = "?k=" + encodeURIComponent(k) + "&again=1"; else { $("text").textContent = "No text in this message here - it may be an image or a file. Open in Slack to see it."; $("text").style.color = "var(--muted)"; } });
  } else if (!it.text && !files.length) { $("text").textContent = "No text in this message here - it may be an image or a file. Open in Slack to see it."; $("text").style.color = "var(--muted)"; }
  if (files.length) {
    const box = document.createElement("div");
    box.className = "files";
    files.forEach((f, i) => {
      if (/^image\//.test(f.type)) {
        const im = document.createElement("img");
        im.alt = f.name; im.title = f.name + " - click to open in Slack";
        im.onclick = () => { if (it.link) chrome.tabs.create({ url: it.link }); };
        box.appendChild(im);
        chrome.runtime.sendMessage({ type: "SLACK_ITEM_FILE", k, i }, (r) => { void chrome.runtime.lastError; if (r && r.ok) im.src = "data:" + (r.type || "image/png") + ";base64," + r.b64; else { im.replaceWith(Object.assign(document.createElement("span"), { className: "file", textContent: "🖼 " + f.name })); } });
      } else box.appendChild(Object.assign(document.createElement("span"), { className: "file", textContent: "📎 " + f.name }));
    });
    $("text").appendChild(box);
    if (!it.text) $("text").insertBefore(document.createTextNode(files.length === 1 ? (/^image\//.test(files[0].type) ? "Sent an image:" : "Sent a file:") : "Sent " + files.length + " files:"), box);
  }
  document.title = $("who").textContent;
  $("open").onclick = (e) => { e.preventDefault(); if (it.link) chrome.tabs.create({ url: it.link }); window.close(); };
  document.querySelectorAll("button[data-act]").forEach((b) => {
    b.onclick = async () => {
      document.querySelectorAll("button[data-act]").forEach((x) => { x.disabled = true; });
      say("Sending…");
      const r = await new Promise((ok) => chrome.runtime.sendMessage({ type: "SLACK_QUICK_ACT", k, act: b.dataset.act }, (x) => { void chrome.runtime.lastError; ok(x || null); }));
      if (r && r.ok && b.dataset.act === "onit") { say("Replied: Looking into it ✓"); setTimeout(() => window.close(), 1200); return; }
      // A reaction keeps the card open: react, then still write a reply if you like.
      document.querySelectorAll("button[data-act]").forEach((x) => { x.disabled = false; });
      if (r && r.ok) { say(b.textContent + " added ✓ - write a reply below if you like, or close this."); b.disabled = true; b.classList.add("done"); }
      else say((r && r.error) || "No answer - reload the extension and try again.", true);
    };
  });
})();
