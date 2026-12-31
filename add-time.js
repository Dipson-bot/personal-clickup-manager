// Time you forgot to track, added afterwards as a time entry in ClickUp on the day
// and times you pick - like ClickUp's own "Add time". "+ Add missed time" under the
// Extra task controls (dashboard, popup, side panel), and "+ Add time" on any task
// (window.PcmAddTime, used by task-panel.js).
(() => {
  "use strict";
  const send = (msg, ms) => new Promise((ok) => {
    let done = false;
    const to = setTimeout(() => { done = true; ok(null); }, ms || 30000);
    try { chrome.runtime.sendMessage(msg, (r) => { if (done) return; done = true; clearTimeout(to); void chrome.runtime.lastError; ok(r || null); }); } catch (e) { clearTimeout(to); ok(null); }
  });
  const pad = (n) => String(n).padStart(2, "0");
  const ymd = (d) => d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  const hm = (d) => pad(d.getHours()) + ":" + pad(d.getMinutes());
  const fmt = (ms) => { const m = Math.round(ms / 60000); const h = Math.floor(m / 60); return (h ? h + "h " : "") + (m % 60) + "m"; };

  const css = document.createElement("style");
  css.textContent = `
  .amt-link { display: inline-block; margin: 6px 0 2px; padding: 0; border: 0; background: none; font: inherit; font-size: 12px; font-weight: 600; color: var(--indigo, #6366f1); cursor: pointer; }
  .amt-link:hover { text-decoration: underline; }
  .amt-form { margin: 6px 0 4px; padding: 10px; border: 1px solid var(--border, #d4d4d8); border-radius: 9px; background: var(--card, transparent); font-size: 12px; display: flex; flex-direction: column; gap: 8px; }
  .amt-form .amt-r { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 8px; }
  .amt-form label { font-weight: 600; margin: 0; }
  .amt-form input { width: auto; font: inherit; font-size: 12px; padding: 4px 7px; border: 1px solid var(--border, #d4d4d8); border-radius: 6px; background: var(--card, transparent); color: var(--text, inherit); }
  .amt-form input.amt-what { flex: 1 1 160px; min-width: 120px; }
  .amt-form .amt-dur { font-weight: 700; color: var(--green, #16a34a); }
  .amt-form .amt-dur.bad { color: var(--red, #dc2626); }
  .amt-form button { font: inherit; font-size: 12px; font-weight: 600; padding: 4px 12px; border-radius: 7px; border: 1px solid var(--border, #d4d4d8); background: transparent; color: inherit; cursor: pointer; }
  .amt-form button.go { background: var(--indigo, #6366f1); border-color: var(--indigo, #6366f1); color: #fff; }
  .amt-form button:disabled { opacity: .5; cursor: default; }
  .amt-form .amt-msg { font-size: 11.5px; color: var(--muted, #71717a); }
  .amt-form .amt-msg.err { color: var(--red, #dc2626); }
  .amt-form .amt-msg.ok { color: var(--green, #16a34a); }
  .amt-form input.amt-len { width: 96px; font-weight: 700; }
  .amt-form .amt-day-n, .amt-form .amt-day-n2 { font-size: 11.5px; color: var(--muted, #71717a); }`;
  document.head.appendChild(css);

  // A length put on a day: from the start when it was set by hand, else ending where it ended; never past midnight. Also used by builtin-tracking.js.
  function fitTimes(len, d, from, to) {
    if (!(len > 0) || len > 12 * 3600000 || !d) return null;
    const last = new Date(d + "T23:59").getTime();
    let b = from ? new Date(d + "T" + from).getTime() + len : to ? new Date(d + "T" + to).getTime() : last;
    b = Math.min(Math.max(b, new Date(d + "T00:00").getTime() + len), last);
    return [hm(new Date(b - len)), hm(new Date(b))];
  }
  window.PcmTimeFit = fitTimes;
  // From or To changed by hand: the other one moves with it and the length stays. t "HH:MM", dir 1 = To, -1 = From.
  const otherTime = (len, t, dir) => { const m = (((Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) + dir * Math.round(len / 60000)) % 1440) + 1440) % 1440; return pad(Math.floor(m / 60)) + ":" + pad(m % 60); };
  window.PcmTimeOther = otherTime;

  // The form. o.taskId: the task it goes on (none = the Extra task); o.onClose, o.onDone(added).
  function make(o) {
      const form = document.createElement("div");
      form.className = "amt-form";
      const close = () => { form.remove(); if (o.onClose) o.onClose(); };
      const end = new Date(); end.setSeconds(0, 0); end.setMinutes(Math.floor(end.getMinutes() / 5) * 5);
      const start = new Date(end.getTime() - 30 * 60000);
      form.innerHTML =
        '<div class="amt-r"><label>How long</label><input type="text" class="amt-len" maxlength="12" placeholder="46m, 1h 30m" title="Type the time you worked, like 46m or 1h 30m: From and To follow by themselves" aria-label="How long"><label>on</label><input type="date" class="amt-day" aria-label="Day"><span class="amt-dur"></span><span class="amt-day-n"></span></div>' +
        '<div class="amt-r"><label>From</label><input type="time" class="amt-from" aria-label="From"><label>to</label><input type="time" class="amt-to" aria-label="To"><span class="amt-day-n2">ends now by itself · change one and the other follows</span></div>' +
        '<div class="amt-r"><label>' + (o.taskId ? "Note" : "What was it?") + '</label><input type="text" class="amt-what" maxlength="200" value="' + (o.taskId ? "" : "Meeting") + '" placeholder="' + (o.taskId ? "What you did (optional)" : "e.g. Meeting with the team") + '"></div>' +
        '<div class="amt-r"><button type="button" class="go">Add to ClickUp</button><button type="button" class="no">Cancel</button><span class="amt-msg"></span></div>';
      const $ = (s) => form.querySelector(s);
      $(".amt-day").value = ymd(end); $(".amt-day").max = ymd(new Date());
      $(".amt-from").value = hm(start); $(".amt-to").value = hm(end); $(".amt-len").value = "30m";
      const span = () => {
        const d = $(".amt-day").value, f = $(".amt-from").value, t = $(".amt-to").value;
        if (!d || !f || !t) return null;
        const a = new Date(d + "T" + f).getTime(), b = new Date(d + "T" + t).getTime();
        return { a, b };
      };
      // The typed length sets the times: they end where they ended (now, for today), or start at the From you set yourself.
      let fromSet = false, toSet = false;
      const fit = () => {
        const r = fitTimes(window.PcmDurMs($(".amt-len").value), $(".amt-day").value, fromSet && $(".amt-from").value, $(".amt-to").value);
        if (r) { $(".amt-from").value = r[0]; $(".amt-to").value = r[1]; }
      };
      const onEdit = (e) => {
        const c = e.target.classList;
        const isTo = c.contains("amt-to");
        if (isTo || c.contains("amt-from")) {
          if (isTo) toSet = true; else fromSet = true;
          $(".amt-day-n2").textContent = ""; // no longer ending now by itself
          const len = window.PcmDurMs($(".amt-len").value), v = e.target.value;
          if (fromSet && toSet) { const s = span(); if (s && s.b > s.a) $(".amt-len").value = fmt(s.b - s.a); } // both by hand: they give the length
          else if (v && len > 0) $(isTo ? ".amt-from" : ".amt-to").value = otherTime(len, v, isTo ? -1 : 1);
        } else if (!c.contains("amt-what")) { if (c.contains("amt-len") && fromSet) toSet = false; fit(); }
        check();
      };
      const check = () => {
        const s = span(), dur = $(".amt-dur"), len = window.PcmDurMs($(".amt-len").value);
        let err = "";
        if (!(len > 0)) err = "type how long, like 46m or 1h 30m";
        else if (len > 12 * 3600000) err = "12 hours at most";
        else if (!s) err = "pick a day and both times";
        else if (!(s.b > s.a)) err = "it has to end after it starts, on the same day";
        else if (s.b - s.a > 12 * 3600000) err = "12 hours at most";
        else if (s.b > new Date().setHours(24, 0, 0, 0)) err = "pick today or an earlier day";
        dur.textContent = err || "= " + fmt(s.b - s.a);
        dur.className = "amt-dur" + (err ? " bad" : "");
        $(".amt-day-n").textContent = err ? "" : "counts on " + new Date(s.a).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }) + (s.b > Date.now() + 60000 ? " \u00b7 ends later than now, but counts as tracked right away" : "");
        $(".go").disabled = !!err;
        return err ? null : s;
      };
      form.addEventListener("input", onEdit);
      form.addEventListener("change", onEdit);
      form.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target.matches(".amt-len, .amt-what")) { e.preventDefault(); if (!$(".go").disabled) $(".go").click(); } });
      fit(); check(); // fit: just after midnight the last half hour began yesterday
      const msg = (t, k) => { const m = $(".amt-msg"); m.textContent = t; m.className = "amt-msg" + (k ? " " + k : ""); };
      $(".no").onclick = close;
      $(".go").onclick = async () => {
        const s = check();
        if (!s) return;
        $(".go").disabled = true;
        msg("Saving in ClickUp…");
        const r = await send({ type: "CLICKUP_ADD_TIME", ...(o.taskId ? { taskId: o.taskId, name: o.name || "" } : {}), startMs: s.a, durationMs: s.b - s.a, description: $(".amt-what").value.trim() }, 30000);
        if (r && r.ok) {
          msg("Added " + fmt(s.b - s.a) + " to " + (o.taskId ? "this task" : r.taskName || "the Extra task") + " ✓" + (r.kept ? " (kept in the extension: ClickUp refused it)" : "") + " - the totals update in a moment.", "ok");
          setTimeout(close, 3500);
          if (o.onDone) o.onDone(s.b - s.a);
          return;
        }
        $(".go").disabled = false;
        // No answer isn't a no: it may be in ClickUp already, so don't invite a second one.
        msg(r ? "Couldn't add it: " + (r.error || "ClickUp gave no reason") : "No answer yet. It may have been added: look at the task's time before you press Add again.", "err");
      };
      setTimeout(() => { if (form.isConnected) { $(".amt-len").focus(); $(".amt-len").select(); } }, 0);
      return form;
  }
  window.PcmAddTime = make;
  function build(host) {
    const link = document.createElement("button");
    link.type = "button";
    link.className = "amt-link";
    link.textContent = "+ Add missed time";
    link.title = "Forgot to track a meeting or extra work? Add it afterwards to the Extra task";
    let form = null;
    link.onclick = () => {
      if (form) { form.remove(); form = null; return; }
      form = make({ onClose: () => { form = null; } });
      link.after(form);
    };
    host.after(link);
  }
  const place = () => {
    const host = document.getElementById("cuXMode");
    if (host && !document.querySelector(".amt-link")) build(host);
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", place); else place();
})();
