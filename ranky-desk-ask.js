// The desktop Ranky's chat (ClickUp Tracker: hover Ranky). The tracker can't run Chrome's built-in AI,
// so the background passes each question here (offscreen.html, a page, where LanguageModel exists)
// with a copy of what the sidebar Ranky reads, and this answers the way the sidebar Ranky does:
// quick answers from the day's facts, else the built-in AI with the How-to entries, else the closest How-to.
(() => {
  "use strict";
  const hm = (ms) => { const m = Math.round((Number(ms) || 0) / 60000); return (m >= 60 ? Math.floor(m / 60) + "h " : "") + (m % 60) + "m"; };
  const nm = (t) => String((t && (t.name || t.taskName)) || "a task").slice(0, 90);
  const AI_OPTS = { expectedInputs: [{ type: "text", languages: ["en"] }], expectedOutputs: [{ type: "text", languages: ["en"] }] };
  // the same as the sidebar Ranky's (pet.js RANKY_SYSTEM)
  const SYSTEM = "You are Ranky, the friendly AI helper inside a Chrome extension that manages ClickUp tasks and time for an SEO team member. " +
    "You can answer anything: work, SEO, websites, writing, code, general knowledge, and what is in attached pictures and files. " +
    "For questions about the user's day, tasks, meetings, Slack or the extension itself, use ONLY the facts and how-to entries given; never invent extension features, buttons, tasks, numbers or names, and say you don't know if they don't cover it. The current date and time are in the facts: use them for anything about today or now. Never guess anything that changes or that you can't know for sure (the time in another place, today's news, prices, exchange rates, weather, scores, live website data): say you don't have that information. If you aren't sure a fact is right, say so instead of making one up. You can't do things yourself (start, stop or pause a timer, complete or change a task, set reminders or rules): those are done by the app before you're asked, so never say you did one. If asked to do one, say you couldn't do that." +
    "For anything else, answer from your own knowledge. Be clear and plain: one to three sentences for a simple question, short steps or lines starting with - when more is needed. No markdown headings, no tables. Reply in the language the user writes in (for example Nepali in Devanagari), keeping task names, client names and the extension's button names as they are." +
    " If the question is how to do something in the extension, answer from the closest how-to entry. Reply ONLY with JSON {\"reply\": \"...\"}.";

  // files: [{ kind: "image", name, url (data URL) } | { kind: "text", name, text }] from the tracker's chat
  async function answer(q, G, past, files, spoken) {
    const P = window.PcmPetRules, now = Date.now();
    if (!P) return "I'm still waking up. Ask me again in a moment.";
    files = (Array.isArray(files) ? files : []).slice(0, 4).filter((x) => x && (x.kind === "image" ? /^data:image\//.test(String(x.url)) : x.kind === "text"));
    const f = P.dayFacts(G || {}, now), k = files.length ? "" : P.intentOf(q);
    if (k === "next" || k === "day" || k === "meet") return P.quickAnswer(k, f, now);
    if (k) return "That one needs the dashboard: right-click me › Open dashboard and ask me there.";
    const S = window.PcmSearch;
    const ranked = S && S.rankGuides ? S.rankGuides(q).filter((x) => x.s > 0).slice(0, 6).map((x) => x.g) : [];
    const fallback = ranked[0] ? "The closest how-to: " + ranked[0].title + ".\n" + String(ranked[0].a || "").slice(0, 500)
      : "I'm not sure about that one. Try other words, or open the dashboard and use Search.";
    const noAi = files.length ? "To read pictures and files I need an AI: Chrome's built-in AI, or your own AI key (extension: General › AI and work › AI)." : fallback;
    if (typeof LanguageModel === "undefined") return noAi;
    let ses = null;
    try {
      const imgs = await Promise.all(files.filter((x) => x.kind === "image").map((x) => fetch(x.url).then((r) => r.blob()).catch(() => null)));
      const opts = { ...AI_OPTS, expectedInputs: AI_OPTS.expectedInputs.concat(imgs.some(Boolean) ? [{ type: "image" }] : []) };
      if ((await LanguageModel.availability(opts)) === "unavailable") return noAi;
      ses = await LanguageModel.create({ ...opts, pcmTask: "chat", initialPrompts: [{ role: "system", content: SYSTEM }] });
      const facts = ["Now: " + new Date().toString() + " (UTC " + new Date().toISOString().slice(0, 16).replace("T", " ") + ")",
        "Time tracked today: " + hm(f.spent) + (f.target ? ", daily target " + hm(f.target) : "") + (f.est ? ", planned " + hm(f.est) : ""),
        "Tasks due today: " + f.total + " (" + f.done + " done)" + (f.left.length ? ". Not done: " + f.left.slice(0, 5).map(nm).join("; ") : ""),
        "Overdue: " + f.overdue.length + (f.overdue.length ? " (oldest: " + nm(f.overdue[0]) + ")" : ""),
        "Timer: " + (f.running ? "running on " + nm(f.running) : "not running"),
        "Next meeting: " + (f.meet ? String(f.meet.title || "a meeting") + " at " + new Date(f.meet.start).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "none known"),
        "Slack messages waiting for a reply: " + f.slack,
      ].join("\n");
      const prompt = "Facts about my day:\n" + facts + "\n\nHow-to entries (title - answer):\n" +
        (ranked.length ? ranked.map((g) => g.title + " - " + String(g.a || "").slice(0, 260)).join("\n") : "(none)") +
        (past ? "\n\nEarlier in this chat:\n" + past : "") +
        (files.length ? "\n\n" + files.filter((x) => x.kind === "text").map((x) => "Attached file \"" + String(x.name).slice(0, 80) + "\":\n" + String(x.text).slice(0, 30000)).join("\n\n") : "") +
        "\n\nQuestion: " + String(q).slice(0, 2000) +
        (spoken ? "\n\n(Asked out loud; your reply is read aloud. Answer in one to three short spoken sentences: no lists, links, symbols or markdown. The words may be slightly misheard: go with the most likely meaning.)" : "");
      const ac = new AbortController(), stop = setTimeout(() => ac.abort(), files.length ? 120000 : 60000);
      const input = imgs.some(Boolean) ? [{ role: "user", content: [{ type: "text", value: prompt }].concat(imgs.filter(Boolean).map((b) => ({ type: "image", value: b }))) }] : prompt;
      let text = "";
      try { text = await ses.prompt(input, { signal: ac.signal, responseConstraint: { type: "object", properties: { reply: { type: "string" } }, required: ["reply"] } }); }
      finally { clearTimeout(stop); }
      let j = {}; try { j = JSON.parse((String(text).match(/\{[\s\S]*\}/) || ["{}"])[0]); } catch (e) {}
      return String(j.reply || "").trim().slice(0, 4000) || fallback;
    } catch (e) { return files.length ? "I couldn't read that one. Try a smaller picture, or ask again." : fallback; }
    finally { try { if (ses) ses.destroy(); } catch (e) {} }
  }
  chrome.runtime.onMessage.addListener((msg, sender, send) => {
    if (!msg || msg.target !== "offscreen" || msg.type !== "RANKY_DESK_ASK") return;
    answer(String(msg.q || ""), msg.G || {}, String(msg.past || ""), msg.files, msg.spoken === true).then((text) => send({ text }), () => send({ text: "" }));
    return true;
  });
  // ✨ Client Description (background clientDescAI): the Description in one or two plain sentences.
  const NO_AI = "This needs an AI: Chrome's built-in AI, or your own AI key (General › AI and work › AI).";
  async function clientDesc(text) {
    if (typeof LanguageModel === "undefined") return { error: NO_AI };
    let ses = null;
    try {
      if ((await LanguageModel.availability(AI_OPTS)) === "unavailable") return { error: NO_AI };
      ses = await LanguageModel.create({ ...AI_OPTS, pcmTask: "desc", initialPrompts: [{ role: "system", content:
        "You write the short summary of an SEO or website task that the website's business owner reads in a report. " +
        "From the task description you are given, write one or two short, plain sentences: what was done on the site and, if the description says it, why it helps. " +
        "Use everyday words a business owner understands; leave out code, file names, plugin names and technical terms, or say them simply. " +
        "Only say what the description says: never add work, results or numbers. Never use the words client or customer: name the site or the business, or just say the site. " +
        "No markdown, no lists, no quotes. Reply ONLY with JSON {\"clientDescription\": \"...\"}." }] });
      const ac = new AbortController(), stop = setTimeout(() => ac.abort(), 60000);
      let out = "";
      try { out = await ses.prompt("Task description:\n" + String(text || "").slice(0, 8000), { signal: ac.signal, responseConstraint: { type: "object", properties: { clientDescription: { type: "string" } }, required: ["clientDescription"] } }); }
      finally { clearTimeout(stop); }
      let j = {}; try { j = JSON.parse((String(out).match(/\{[\s\S]*\}/) || ["{}"])[0]); } catch (e) {}
      const cd = String(j.clientDescription || "").replace(/\s+/g, " ").trim();
      return cd ? { cd } : { error: "The AI gave nothing back. Try again." };
    } catch (e) { return { error: "The AI couldn't write it just now. Try again." }; }
    finally { try { if (ses) ses.destroy(); } catch (e) {} }
  }
  chrome.runtime.onMessage.addListener((msg, sender, send) => {
    if (!msg || msg.target !== "offscreen" || msg.type !== "CLIENT_DESC_AI") return;
    clientDesc(String(msg.text || "")).then(send, () => send({ error: "The AI couldn't write it just now." }));
    return true;
  });
  // A PC command with a condition (background pcPlan): the AI only sorts the sentence, lib-pcplan.js checks what it says.
  async function pcPlanAi(system, text, schema) {
    if (typeof LanguageModel === "undefined") return "";
    let ses = null;
    try {
      if ((await LanguageModel.availability(AI_OPTS)) === "unavailable") return "";
      ses = await LanguageModel.create({ ...AI_OPTS, pcmTask: "chat", initialPrompts: [{ role: "system", content: system }] });
      const ac = new AbortController(), stop = setTimeout(() => ac.abort(), 45000);
      try { return String(await ses.prompt(text, { signal: ac.signal, responseConstraint: schema })); } finally { clearTimeout(stop); }
    } catch (e) { return ""; }
    finally { try { if (ses) ses.destroy(); } catch (e) {} }
  }
  chrome.runtime.onMessage.addListener((msg, sender, send) => {
    if (!msg || msg.target !== "offscreen" || msg.type !== "PC_PLAN_AI") return;
    pcPlanAi(String(msg.system || ""), String(msg.text || ""), msg.schema).then((text) => send({ text }), () => send({ text: "" }));
    return true;
  });
  window.PcmRankyDesk = { answer, clientDesc }; // dev-tools test
})();
