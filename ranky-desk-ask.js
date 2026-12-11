// The desktop Ranky's chat (ClickUp Tracker: hover Ranky). The tracker can't run Chrome's built-in AI,
// so the background passes each question here (offscreen.html, a page, where LanguageModel exists)
// with a copy of what the sidebar Ranky reads, and this answers the way the sidebar Ranky does:
// quick answers from the day's facts, else the built-in AI with the How-to entries, else the closest How-to.
(() => {
  "use strict";
  const hm = (ms) => { const m = Math.round((Number(ms) || 0) / 60000); return (m >= 60 ? Math.floor(m / 60) + "h " : "") + (m % 60) + "m"; };
  const nm = (t) => String((t && (t.name || t.taskName)) || "a task").slice(0, 90);
  const AI_OPTS = { expectedInputs: [{ type: "text", languages: ["en"] }], expectedOutputs: [{ type: "text", languages: ["en"] }] };
  const SYSTEM = "You are Ranky, the small friendly helper of a Chrome extension that manages ClickUp tasks and time for an SEO team member. " +
    "Answer in 1 to 3 short, plain sentences. Use ONLY the facts and how-to entries given; never invent features, buttons, tasks, numbers or names. " +
    "If the question is how to do something in the extension, answer from the closest how-to entry. If nothing given answers it, say you don't know. " +
    "Reply ONLY with JSON {\"reply\": \"...\"}.";

  async function answer(q, G, past) {
    const P = window.PcmPetRules, now = Date.now();
    if (!P) return "I'm still waking up. Ask me again in a moment.";
    const f = P.dayFacts(G || {}, now), k = P.intentOf(q);
    if (k === "next" || k === "day" || k === "meet") return P.quickAnswer(k, f, now);
    if (k) return "That one needs the dashboard: right-click me › Open dashboard and ask me there.";
    const S = window.PcmSearch;
    const ranked = S && S.rankGuides ? S.rankGuides(q).filter((x) => x.s > 0).slice(0, 6).map((x) => x.g) : [];
    const fallback = ranked[0] ? "The closest how-to: " + ranked[0].title + ".\n" + String(ranked[0].a || "").slice(0, 500)
      : "I'm not sure about that one. Try other words, or open the dashboard and use Search.";
    if (typeof LanguageModel === "undefined") return fallback;
    let ses = null;
    try {
      if ((await LanguageModel.availability(AI_OPTS)) === "unavailable") return fallback;
      ses = await LanguageModel.create({ ...AI_OPTS, initialPrompts: [{ role: "system", content: SYSTEM }] });
      const facts = [
        "Time tracked today: " + hm(f.spent) + (f.target ? ", daily target " + hm(f.target) : "") + (f.est ? ", planned " + hm(f.est) : ""),
        "Tasks due today: " + f.total + " (" + f.done + " done)" + (f.left.length ? ". Not done: " + f.left.slice(0, 5).map(nm).join("; ") : ""),
        "Overdue: " + f.overdue.length + (f.overdue.length ? " (oldest: " + nm(f.overdue[0]) + ")" : ""),
        "Timer: " + (f.running ? "running on " + nm(f.running) : "not running"),
        "Next meeting: " + (f.meet ? String(f.meet.title || "a meeting") + " at " + new Date(f.meet.start).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "none known"),
        "Slack messages waiting for a reply: " + f.slack,
      ].join("\n");
      const prompt = "Facts about my day:\n" + facts + "\n\nHow-to entries (title - answer):\n" +
        (ranked.length ? ranked.map((g) => g.title + " - " + String(g.a || "").slice(0, 260)).join("\n") : "(none)") +
        (past ? "\n\nEarlier in this chat:\n" + past : "") + "\n\nQuestion: " + String(q).slice(0, 400);
      const ac = new AbortController(), stop = setTimeout(() => ac.abort(), 30000);
      let text = "";
      try { text = await ses.prompt(prompt, { signal: ac.signal, responseConstraint: { type: "object", properties: { reply: { type: "string" } }, required: ["reply"] } }); }
      finally { clearTimeout(stop); }
      let j = {}; try { j = JSON.parse((String(text).match(/\{[\s\S]*\}/) || ["{}"])[0]); } catch (e) {}
      return String(j.reply || "").trim().slice(0, 800) || fallback;
    } catch (e) { return fallback; }
    finally { try { if (ses) ses.destroy(); } catch (e) {} }
  }
  chrome.runtime.onMessage.addListener((msg, sender, send) => {
    if (!msg || msg.target !== "offscreen" || msg.type !== "RANKY_DESK_ASK") return;
    answer(String(msg.q || ""), msg.G || {}, String(msg.past || "")).then((text) => send({ text }), () => send({ text: "" }));
    return true;
  });
  window.PcmRankyDesk = { answer }; // dev-tools test
})();
