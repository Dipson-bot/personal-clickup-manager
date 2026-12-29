// Animations are drawn a few times a second instead of at the screen's full rate: on a 165 Hz screen Ranky's glow and
// shadow alone kept a whole CPU core busy. Each animation is paused and moved along by hand, so it lasts as long as before.
// 30 a second while Ranky does something, 15 while it only breathes, 2 while nobody is at the computer. A look with poses
// is drawn only when its picture changes. The endless ones (the strip's stripes and face, sweat, a glow) move for 2.5 s,
// then rest 7.5 s, unless the pointer is on them or Bounce is ticked.
"use strict";
(() => {
  let away = false, last = performance.now(), t = 0, turnAt = last, resting = false;
  const busy = (me) => /\brk-/.test(me ? me.className : "") || /(^|\s)(a-|run|land|genie-|stomp|v-)/.test(document.body.className);
  // one animation that can't be read must not end them all: they are paused and moved along here
  function step() { try { draw(); } catch (e) { clearTimeout(t); t = setTimeout(step, 250); } }
  function draw() {
    const now = performance.now(), d = Math.min(1000, now - last); last = now;
    // out of sight (the chat closed, the strip hidden): nothing to draw
    if (document.hidden || (document.getElementById("chat") && !document.body.classList.contains("on"))) { t = setTimeout(step, 250); return; }
    const me = document.getElementById("me"), act = busy(me), rests = !act && (!me || /\bnobounce\b/.test(document.body.className)) && !document.documentElement.matches(":hover");
    if (!rests) { resting = false; turnAt = now; }
    let any = false, smooth = false, shut = false;
    for (const a of document.getAnimations()) {
      if (!a.animationName || /^chat(In|Out)$/.test(a.animationName)) continue; // transitions, and the chat's open / close (it waits for their end)
      // Paused by us, Chrome no longer ends it when its style goes away (Bounce unticked): end it here
      if (a.playState === "paused" && !getComputedStyle(a.effect.target, a.effect.pseudoElement).animationName.split(", ").includes(a.animationName)) { a.cancel(); continue; }
      any = true;
      if (a.playState !== "paused") a.pause();
      const tm = a.effect.getComputedTiming();
      if (/^rkOP\d$/.test(a.animationName)) { // 4 pictures one after another: a step only when the picture changes
        a._at = (a._at || 0) + d; const f = a._at / tm.duration, ph = f < .195 ? .1 : f < .455 ? .3 : f < .725 ? .6 : f < 1 ? .85 : 1;
        if (a._ph !== ph) { a._ph = ph; a.currentTime = ph * tm.duration; }
        continue;
      }
      if (/Blink$|^blink$/.test(a.animationName) && tm.progress > .9) shut = true; // never at rest with shut eyes
      else if (resting && tm.iterations === Infinity && !/^(dots?|live)$/.test(a.animationName)) continue; // the "thinking" dots and the running dot say something: they go on
      smooth = true;
      a.currentTime = (Number(a.currentTime) || 0) + d;
    }
    if (rests && now - turnAt > (resting ? 7500 : 2500) && !shut) { resting = !resting; turnAt = now; }
    t = setTimeout(step, away ? 500 : !any ? 100 : !smooth ? 120 : act ? 33 : 66);
  }
  step();
  const on = (v) => { away = !!v; clearTimeout(t); step(); };
  if (window.ranky && window.ranky.onAway) window.ranky.onAway(on);
  if (window.tracker) window.tracker.on("away", on);
})();
