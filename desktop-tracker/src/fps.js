// Animations are drawn a few times a second instead of at the screen's full rate: on a 165 Hz screen Ranky's glow and
// shadow alone kept a whole CPU core busy. Each animation is paused and moved along by hand, so it lasts as long as before.
// 30 a second while Ranky does something, 15 while it only breathes, 2 while nobody is at the computer.
"use strict";
(() => {
  let away = false, last = performance.now(), t = 0;
  const busy = () => {
    const me = document.getElementById("me");
    return /\brk-/.test(me ? me.className : "") || /(^|\s)(a-|run|land|genie-|stomp|v-)/.test(document.body.className);
  };
  function step() {
    const now = performance.now(), d = Math.min(1000, now - last); last = now;
    let any = false;
    for (const a of document.getAnimations()) {
      if (!a.animationName || /^chat(In|Out)$/.test(a.animationName)) continue; // transitions, and the chat's open / close (it waits for their end)
      any = true;
      if (a.playState !== "paused") a.pause();
      a.currentTime = (Number(a.currentTime) || 0) + d;
    }
    t = setTimeout(step, away ? 500 : !any ? 100 : busy() ? 33 : 66);
  }
  step();
  const on = (v) => { away = !!v; clearTimeout(t); step(); };
  if (window.ranky && window.ranky.onAway) window.ranky.onAway(on);
  if (window.tracker) window.tracker.on("away", on);
})();
