// Ranky's drawing, shared by the sidebar pet (pet.js) and the background (background.js sends it to
// the ClickUp Tracker's desktop Ranky). Pure strings, no DOM: svg(mood, wx, costume) -> <svg>.
// Colours come from classes (.pb body, .pe edge, .ps stroke, .pl belly); css below has the defaults.
(function (g) {
  "use strict";
  // HAIR[0] = plain Ranky. The hair drawing below is used by the costumes (their own style objects).
  const HAIR = [{ at: 0, name: "Ranky" }];
  // Ranky (an original RankMeTop robot). INK = charcoal for the weather extras.
  const INK = "#1f2124";
  const WX = {
    sun: '<g class="wx"><rect x="15.5" y="27" width="11" height="7.5" rx="3" fill="' + INK + '"/><rect x="31.5" y="27" width="11" height="7.5" rx="3" fill="' + INK + '"/><path d="M26.5 30 L31.5 30" stroke="' + INK + '" stroke-width="1.6"/><path d="M18 28.6 L21 28.6" stroke="#fff" stroke-width="1" opacity=".7"/></g>',
    rain: '<g class="wx"><path d="M5 9 Q29 -15 53 9 Q47 5 41 9 Q35 5 29 9 Q23 5 17 9 Q11 5 5 9 Z" fill="#3e7bfa"/><path d="M29 -3 L29 -6" stroke="#2f5fd0" stroke-width="2" stroke-linecap="round"/><path d="M2 16 l-1.5 4 M56 15 l-1.5 4 M6 24 l-1.5 4" stroke="#6b9cff" stroke-width="1.4" stroke-linecap="round"/></g>',
    snow: '<g class="wx"><path d="M16 23 Q17 9 29 9 Q41 9 42 23 Z" fill="#dc3d43"/><rect x="15" y="20.5" width="28" height="4.5" rx="2.2" fill="#fff"/><circle cx="29" cy="8.5" r="3.2" fill="#fff"/></g>',
    hot: '<g class="wx"><path d="M47 20 C49 24 50 26 48 27.5 C46 29 44 27 45 25 Z" fill="#60a5fa"/><path d="M10 22 C11.5 25 12 27 10.6 28 C9.2 29 7.8 27.6 8.5 26 Z" fill="#60a5fa"/></g>',
  };
  // ---- the hair, built on the robot's helmet (centre 29,21.5, radii 18.5 x 15) ----
  const F = (n) => (+n).toFixed(1);
  // One tuft: wide at its base (bx,by, half-width w), bowing out to a point at (tx,ty).
  const tuft = (bx, by, w, tx, ty) => "M" + F(bx - w) + " " + F(by) + " Q" + F(bx - w * 0.2 + (tx - bx) * 0.3) + " " + F(by + (ty - by) * 0.6) + " " + F(tx) + " " + F(ty) +
    " Q" + F(bx + w + (tx - bx) * 0.6) + " " + F(by + (ty - by) * 0.35) + " " + F(bx + w) + " " + F(by) + " Z ";
  // A fan of tufts round the top of the helmet: from angle a0 to a1 (deg, -90 = straight up), fanning out.
  function crown(n, a0, a1, len, w, jag, out) {
    let d = "";
    for (let i = 0; i < n; i++) {
      const th = a0 + (a1 - a0) * i / (n - 1), r = th * Math.PI / 180;
      const bx = 29 + Math.cos(r) * 17.5, by = 21.5 + Math.sin(r) * 14;
      const ph = (-90 + (th + 90) * (out || 1.3)) * Math.PI / 180, mid = Math.cos((th + 90) * Math.PI / 180);
      const L = len * (0.62 + 0.38 * mid) * (jag && i % 2 ? 0.78 : 1);
      d += tuft(bx, by, w, bx + Math.cos(ph) * L, by + Math.sin(ph) * L);
    }
    return d;
  }
  const gradH = (t, H) => '<linearGradient id="rkH' + t + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + H.hi + '"/><stop offset=".5" stop-color="' + H.c + '"/><stop offset="1" stop-color="' + H.ln + '"/></linearGradient>' +
    '<linearGradient id="rkHb' + t + '" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' + H.c + '"/><stop offset="1" stop-color="' + H.ln + '"/></linearGradient>';
  // A flame-shaped glow round the whole robot (centre 29,32), its tongues leaning up.
  function auraPath(rx, ry, n) {
    let d = "";
    for (let i = 0; i <= n * 2; i++) {
      const a = Math.PI * 2 * i / (n * 2) - Math.PI / 2, tip = i % 2 === 0, k = tip ? 1.18 : 0.92, up = Math.sin(a) < 0 ? 1 + (-Math.sin(a)) * 0.25 : 1;
      d += (i ? " L" : "M") + F(29 + Math.cos(a) * rx * k) + " " + F(32 + Math.sin(a) * ry * k * (tip ? up : 1));
    }
    return d + " Z";
  }
  function hairBack(t, Hx) { // behind the robot: the aura, the long mane, the back layer of the crown
    const H = Hx || HAIR[t];
    if (!H || !H.c) return "";
    const aura = !H.aura ? "" : '<path class="pet-aura' + (H.flame ? " flame" : "") + '" d="' + auraPath(27, 30, 9) + '" fill="' + H.aura + '"/>';
    const mane = H.style === "mane" ? '<path d="' + [[-1, 0], [1, 0]].map(([sd]) => tuft(29 + sd * 15, 18, 9, 29 + sd * 26, 52) + tuft(29 + sd * 10, 12, 9, 29 + sd * 22, 60) + tuft(29 + sd * 4, 9, 8, 29 + sd * 13, 62)).join("") +
      '" fill="url(#rkHb' + t + ')" stroke="' + H.edge + '" stroke-width=".8" stroke-linejoin="round"/>' : "";
    const back = '<path d="' + crown(H.style === "wild" ? 10 : 8, -168, -12, H.len * 1.12, 8, H.style === "wild", 0.78) + '" fill="url(#rkHb' + t + ')" stroke="' + H.edge + '" stroke-width=".8" stroke-linejoin="round"/>';
    return '<defs>' + gradH(t, H) + "</defs>" + aura + mane + back;
  }
  function hairFront(t, Hx) { // over the helmet top: the front tufts, a cap, a fringe over the visor, lightning, sparkles
    const H = Hx || HAIR[t];
    if (!H || !H.c) return "";
    const wild = H.style === "wild";
    const cap = "M10.5 19 C11 9.5 19 6 29 6 C39 6 47 9.5 47.5 19 Q40 12.5 29 12.5 Q18 12.5 10.5 19 Z ";
    const front = crown(wild ? 9 : 7, -152, -28, H.len * 0.95, wild ? 6.5 : 7.5, wild, 0.62);
    const fringe = tuft(19, 11, 3.4, 17.5, 18.5) + tuft(25, 10.5, 3.4, 24.5, 19) + tuft(31.5, 10.5, 3.4, 32.5, 18.5) + tuft(38, 11, 3.2, 40, 17.5);
    const streaks = [-140, -110, -80, -50].map((th) => { const r = th * Math.PI / 180, bx = 29 + Math.cos(r) * 16, by = 21.5 + Math.sin(r) * 12.5, ph = (-90 + (th + 90) * 1.3) * Math.PI / 180;
      return "M" + F(bx) + " " + F(by) + " L" + F(bx + Math.cos(ph) * H.len * 0.55) + " " + F(by + Math.sin(ph) * H.len * 0.55); }).join(" ");
    const bolts = H.bolts ? '<g class="pet-bolt" stroke="#fffbe8" stroke-width="1.2" fill="none" stroke-linejoin="round" stroke-linecap="round"><path d="M3 10 l4 5 -3 1 4 6"/><path d="M56 6 l-3 6 3 1 -4 6"/><path d="M5 40 l3 4 -2 1 3 5"/></g>' : "";
    const spark = H.sparkle ? '<g class="pet-sparkle" fill="#fff"><path d="M7 -2 l1 2.5 2.5 1 -2.5 1 -1 2.5 -1 -2.5 -2.5 -1 2.5 -1 Z"/><path d="M52 -6 l.8 2 2 .8 -2 .8 -.8 2 -.8 -2 -2 -.8 2 -.8 Z"/><path d="M50 30 l.7 1.8 1.8 .7 -1.8 .7 -.7 1.8 -.7 -1.8 -1.8 -.7 1.8 -.7 Z"/></g>' : "";
    return '<path d="' + front + cap + fringe + '" fill="url(#rkH' + t + ')" stroke="' + H.edge + '" stroke-width="' + (wild ? 1.1 : 0.8) + '" stroke-linejoin="round"/>' +
      '<path d="' + streaks + '" stroke="' + H.hi + '" stroke-opacity=".75" stroke-width="1" fill="none" stroke-linecap="round"/>' + bolts + spark;
  }
  // The default Ranky: a little robot - white helmet with a dark visor and glowing eyes (they show the mood),
  // gold antenna ball and ear pods, a white body with the gold bar-chart badge, gold arms and boots, arrow tail.
  const GLOW0 = "#fff176";
  // The eyes on the visor, one face per mood; eyelids are clip shapes (what's above the lid line is hidden).
  // Moods: happy, laugh, party, alert (surprised), worried, anxious, sad, angry, annoyed, tired, relax, sleepy, search.
  // The eyes glance around (class gz, the CSS below): calm drift, quick darts when anxious, a side-eye when annoyed.
  const LIDS = { // [left x, y] -> [right x, y] of the left eye's lid line (dx from the eye's middle); the right eye is mirrored
    tired: [[-4, 21.6], [4, 21.6]], sad: [[-4, 22.2], [4, 19.4]], angry: [[-4, 19.2], [4, 22.4]], annoyed: [[-4, 21.3], [4, 21.3]] };
  function visor(mood, GLOW) {
    const lidClip = (x, side) => {
      const L = LIDS[mood]; if (!L) return "";
      const p = (q) => (side < 0 ? x + q[0] : x - q[0]) + " " + q[1];
      const bottom = mood === "annoyed" ? 24.7 : 30;
      return '<clipPath id="rkLid' + mood + side + '"><path d="M' + p(L[0]) + " L" + p(L[1]) + " L" + (side < 0 ? x + 5 : x - 5) + " " + bottom + " L" + (side < 0 ? x - 5 : x + 5) + " " + bottom + ' Z"/></clipPath>';
    };
    const e = (x, side) => {
      if (mood === "laugh" || mood === "party") return '<path d="M' + (x - 3) + ' 24 Q' + x + ' 19 ' + (x + 3) + ' 24" stroke="' + GLOW + '" stroke-width="2.2" fill="none" stroke-linecap="round"/>';
      if (mood === "relax") return '<path d="M' + (x - 3) + ' 22 Q' + x + ' 25.2 ' + (x + 3) + ' 22" stroke="' + GLOW + '" stroke-width="2" fill="none" stroke-linecap="round"/>';
      if (mood === "sleepy") return '<path d="M' + (x - 3) + ' 23 L' + (x + 3) + ' 23" stroke="' + GLOW + '" stroke-width="2" stroke-linecap="round"/>';
      const big = mood === "alert", small = mood === "anxious";
      const rx = small ? 2.3 : 2.9, ry = big ? 4.4 : small ? 3 : 3.7;
      const clip = LIDS[mood] ? ' clip-path="url(#rkLid' + mood + side + ')"' : "";
      const hx = mood === "annoyed" ? x + 1.3 : x + (mood === "worried" || mood === "sad" ? -1 : 1), hy = mood === "sad" || mood === "tired" ? 23.6 : 21;
      return lidClip(x, side) + '<g class="eye"' + clip + '><ellipse cx="' + x + '" cy="22.5" rx="' + rx + '" ry="' + ry + '" fill="' + GLOW + '"/><circle cx="' + hx + '" cy="' + hy + '" r="' + (small ? 0.8 : 1) + '" fill="#fff"/></g>' +
        (mood === "sad" ? '<path d="M' + (x + side * 1.6) + ' 26.6 q.5 1.4 0 2" stroke="#8fd3ff" stroke-width=".9" fill="none" stroke-linecap="round" opacity="' + (side < 0 ? ".9" : "0") + '"/>' : "");
    };
    const gz = mood === "search" ? "look" : /^(laugh|party|sleepy|relax)$/.test(mood) ? "" : "gz gz-" + mood;
    const eyes = (gz ? '<g class="' + gz + '">' : "<g>") + e(23.5, -1) + e(34.5, 1) + "</g>";
    const B = (d, w) => '<path d="' + d + '" stroke="' + GLOW + '" stroke-width="' + (w || 1.3) + '" stroke-linecap="round" fill="none" opacity=".85"/>';
    const brow = mood === "worried" || mood === "anxious" ? B("M20 18.6 L26 17 M38 18.6 L32 17")
      : mood === "angry" ? B("M19.6 16.4 L26.4 18.9 M38.4 16.4 L31.6 18.9", 1.6)
      : mood === "sad" ? B("M20.4 17.4 L26 16.4 M37.6 17.4 L32 16.4")
      : mood === "alert" ? B("M20.5 15.6 Q23.5 14.4 26.5 15.6 M31.5 15.6 Q34.5 14.4 37.5 15.6") : "";
    const M = (d) => '<path d="' + d + '" stroke="' + GLOW + '" stroke-width="1.3" fill="none" stroke-linecap="round"/>';
    const mouth = mood === "happy" || mood === "relax" ? M("M27 28.4 Q29 30 31 28.4")
      : mood === "laugh" || mood === "party" ? '<path d="M26 27.8 Q29 32 32 27.8 Z" fill="' + GLOW + '"/>'
      : mood === "sad" ? M("M27 29.6 Q29 27.9 31 29.6")
      : mood === "angry" ? M("M26.8 29.4 Q29 28.2 31.2 29.4")
      : mood === "annoyed" ? M("M27.4 28.9 L30.8 28.5")
      : mood === "anxious" ? M("M26.6 29 q.6 -.8 1.2 0 t1.2 0 t1.2 0 t1.2 0")
      : mood === "alert" ? '<ellipse cx="29" cy="29" rx="1.2" ry="1.5" fill="' + GLOW + '"/>'
      : mood === "tired" ? M("M27.6 29 L30.4 29") : "";
    return '<g filter="url(#rkGlow)">' + eyes + brow + mouth + "</g>";
  }
  const BODY = "M18 40 C18 35 23 34 29 34 C35 34 40 35 40 40 L40 48 C40 52 35 54 29 54 C23 54 18 52 18 48 Z";
  // Costume looks (picked on Ranky's card). Original designs: a hairstyle, an outfit over the body,
  // an extra on the head, a trim colour (acc) and the eye glow.
  const COSTUMES = {
    shinobi: { name: "Shinobi", eye: "#fff7c2", acc: ["#ffd29a", "#f58220", "#9a4a06"],
      hair: { style: "wild", len: 17, hi: "#fff6b0", c: "#ffd21f", ln: "#d98a00", edge: "#a86300" },
      body: '<path d="' + BODY + '" fill="#f58220"/><path d="M18 40 C18 35 23 34 29 34 C35 34 40 35 40 40 L40 41 L18 41 Z" fill="#1d1d24"/><path d="M29 41 L29 53.5" stroke="#fff" stroke-width=".8" opacity=".7"/>',
      top: '<path d="M10.6 9.5 Q29 2 47.4 9.5 L47 14 Q29 7.5 11 14 Z" fill="#1f2a44"/><rect x="21" y="6.6" width="16" height="6.4" rx="1.4" fill="#cfd6e2" stroke="#7f8899" stroke-width=".6"/><circle cx="22.8" cy="9.8" r=".7" fill="#7f8899"/><circle cx="35.2" cy="9.8" r=".7" fill="#7f8899"/>' +
        '<path d="M46 11 Q53 12 57 17 M46.5 12.5 Q52 15 54.5 21" stroke="#1f2a44" stroke-width="2.2" fill="none" stroke-linecap="round"/>' },
    blaze: { name: "Blaze Cloak", eye: "#fff2a8", acc: ["#fff3b8", "#ffc61a", "#b37700"],
      hair: { style: "up", len: 23, hi: "#ffffff", c: "#ffe066", ln: "#e0a100", edge: "#b37700", aura: "#ffcf2e", flame: 1, bolts: 1 },
      body: '<path d="' + BODY + '" fill="#ffd84a" stroke="#b37700" stroke-width=".6"/><path d="M20 38 Q24 42 21 46 M38 38 Q34 42 37 46 M23 51 Q29 48 35 51" stroke="#7a4a00" stroke-width="1" fill="none" stroke-linecap="round"/>' },
    mask: { name: "Spirit Mask", eye: "#ffe082", acc: ["#9aa0aa", "#3a3d44", "#111"],
      hair: { style: "wild", len: 18, hi: "#d9577a", c: "#8b1e3d", ln: "#4a0c1f", edge: "#2b0612" },
      body: '<path d="' + BODY + '" fill="#141418"/><path d="M23 34.5 L29 42 L35 34.5" stroke="#fff" stroke-width="1.6" fill="none"/>',
      head: '<path d="M29 9 C40 9 46.5 14 47 21.5 C47 29 41 35.5 29 36 Z" fill="#f4f4f6" stroke="#9aa0aa" stroke-width=".6"/><path d="M41 12 L37.5 33" stroke="#e0a100" stroke-width="1.8"/>' +
        '<ellipse cx="34.5" cy="22.5" rx="3" ry="2.4" fill="#0a0a0a"/><ellipse cx="34.5" cy="22.5" rx="1.5" ry="1.2" fill="#ffe082"/>' },
    blade: { name: "Blade", eye: "#ffd0a8", acc: ["#7ad1c6", "#1f8a7e", "#0b4a42"],
      hair: { style: "wild", len: 13, hi: "#8a3a3a", c: "#4a1414", ln: "#220606", edge: "#170404" },
      body: '<path d="' + BODY + '" fill="#1f8a7e"/><path d="M18 48 L40 48 L40 49.6 L18 49.6 Z" fill="#fff"/><path d="M20 48.8 l1.4 -1.2 1.4 1.2 -1.4 1.2 Z M25 48.8 l1.4 -1.2 1.4 1.2 -1.4 1.2 Z M30 48.8 l1.4 -1.2 1.4 1.2 -1.4 1.2 Z M35 48.8 l1.4 -1.2 1.4 1.2 -1.4 1.2 Z" fill="#1f8a7e"/><path d="M23 34.5 L29 41 L35 34.5" stroke="#0b4a42" stroke-width="1.4" fill="none"/>',
      back: '<path d="M6 53 L16 37" stroke="#2b2b2b" stroke-width="2.2" stroke-linecap="round"/><path d="M14 40 L18 36" stroke="#c9a227" stroke-width="2.6" stroke-linecap="round"/>',
      head: '<path d="M10.5 27 l-1.6 3 1.6 3 1.6 -3 Z M47.5 27 l-1.6 3 1.6 3 1.6 -3 Z" fill="#e0a100"/>' },
    ranger: { name: "Ranger", eye: "#fff176", acc: ["#c8a27a", "#8a5a33", "#4a2c14"],
      hair: { style: "wild", len: 10, hi: "#6b4a33", c: "#3b2616", ln: "#1e1209", edge: "#140b05" },
      back: '<path d="M13 30 Q8 45 9 57 L49 57 Q50 45 45 30 Z" fill="#2e5e3a" stroke="#1d3d25" stroke-width=".8"/>',
      body: '<path d="' + BODY + '" fill="#e9e2d0"/><path d="M19 36 L39 52 M39 36 L19 52" stroke="#6b4423" stroke-width="1.8"/><path d="M17 37 Q20 34 24 34.5 L22 44 Z M41 37 Q38 34 34 34.5 L36 44 Z" fill="#2e5e3a"/>' },
    volt: { name: "Volt", eye: "#fff176", acc: ["#fff3b8", "#ffd21f", "#b38a00"],
      back: '<path d="M2 44 L9 40 L7 37 L15 33 L13 38 L18 39" stroke="#b38a00" stroke-width="1" fill="#ffd21f" stroke-linejoin="round"/>',
      body: '<path d="' + BODY + '" fill="#ffd21f"/>',
      top: '<path d="M13 12 C8 3 7 -6 9.5 -9 C14 -4 17 4 18 9.5 Z" fill="#ffd21f" stroke="#b38a00" stroke-width=".8"/><path d="M9.6 -8.5 C9 -5 9.2 -2 10 0 C11.5 -2 11.5 -5 9.6 -8.5 Z" fill="#2aa9f2"/>' +
        '<path d="M45 12 C50 3 51 -6 48.5 -9 C44 -4 41 4 40 9.5 Z" fill="#ffd21f" stroke="#b38a00" stroke-width=".8"/><path d="M48.4 -8.5 C49 -5 48.8 -2 48 0 C46.5 -2 46.5 -5 48.4 -8.5 Z" fill="#2aa9f2"/>',
      head: '<ellipse cx="18.5" cy="29" rx="2.4" ry="1.5" fill="#4fc3f7" opacity=".85"/><ellipse cx="39.5" cy="29" rx="2.4" ry="1.5" fill="#4fc3f7" opacity=".85"/>' },
    // An original sea captain: black tricorn with a little skull and a red plume, eye patch, gold hoop, striped shirt and red sash.
    pirate: { name: "Pirate", eye: "#fff2c0", acc: ["#e8b878", "#9a6232", "#4a2c10"],
      body: '<clipPath id="rkPirB"><path d="' + BODY + '"/></clipPath><path d="' + BODY + '" fill="#f4f4f6"/>' +
        '<g clip-path="url(#rkPirB)" fill="#1f3a68"><rect x="17" y="36.4" width="24" height="2.2"/><rect x="17" y="40.6" width="24" height="2.2"/><rect x="17" y="44.8" width="24" height="2.2"/><rect x="17" y="51" width="24" height="3"/>' +
        '<rect x="17" y="47.6" width="24" height="3.2" fill="#c62828"/></g><path d="M38 48.6 L42.5 53.5 L40.2 54 Z M38.4 49.4 L40.6 55.4 L38.6 55.2 Z" fill="#a51f1f"/>',
      head: '<path d="M11.5 15.5 L20.5 19.5 M26.6 20.2 L46.5 15.2" stroke="#141416" stroke-width="1.1" stroke-linecap="round"/><ellipse cx="23.5" cy="22.6" rx="3.9" ry="3.5" fill="#141416"/><ellipse cx="22.6" cy="21.4" rx="1.2" ry=".7" fill="#fff" opacity=".25"/>' +
        '<circle cx="48.6" cy="29.2" r="2" fill="none" stroke="#e0a100" stroke-width="1"/>',
      top: '<path d="M6.5 11.5 Q29 4 51.5 11.5 Q46 6.5 41 6.8 Q38 -3.5 29 -3.5 Q20 -3.5 17 6.8 Q12 6.5 6.5 11.5 Z" fill="#1d1d22" stroke="#e0a100" stroke-width=".9" stroke-linejoin="round"/>' +
        '<path d="M8.5 10.4 Q29 3.6 49.5 10.4" stroke="#e0a100" stroke-width=".7" fill="none"/>' +
        '<circle cx="29" cy="1.6" r="2.4" fill="#f4f4f6"/><rect x="27.6" y="3.2" width="2.8" height="1.6" rx=".4" fill="#f4f4f6"/><circle cx="28.1" cy="1.5" r=".6" fill="#1d1d22"/><circle cx="29.9" cy="1.5" r=".6" fill="#1d1d22"/>' +
        '<path d="M25.6 5.4 L32.4 7.4 M32.4 5.4 L25.6 7.4" stroke="#f4f4f6" stroke-width=".9" stroke-linecap="round"/>' +
        '<path d="M40 5 Q48 -4 54 -2 Q49 1 46 4 Q50 4 52 6 Q46 7 41 7 Z" fill="#c62828" stroke="#7f1414" stroke-width=".5"/>' },
  };
  function robot(mood, wx, hs, cid) {
    const C = COSTUMES[cid];
    if (C) hs = 0; // a costume is its own look (no power-up hair on top)
    const H = C ? { acc: C.acc } : HAIR[hs] || {};
    const accId = C ? "C" + cid : hs;
    const acc = H.acc ? "url(#rkAcc" + accId + ")" : "url(#rkGold)", accS = H.acc ? 'stroke="' + H.acc[2] + '"' : 'class="ps"';
    const CH = C && C.hair ? { aura: "", ...C.hair, edge: C.hair.edge || C.hair.ln } : null;
    return '<defs><radialGradient id="rkWhite" cx=".35" cy=".28" r=".85"><stop offset="0" stop-color="#ffffff"/><stop offset=".6" stop-color="#eef0f5"/><stop offset="1" stop-color="#c9ced9"/></radialGradient>' +
      '<radialGradient id="rkGold" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="#fff3b8"/><stop offset=".45" stop-color="var(--pet-body,#fac724)"/><stop offset="1" stop-color="var(--pet-edge,#b8890a)"/></radialGradient>' +
      '<linearGradient id="rkVisor" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2b2f3a"/><stop offset="1" stop-color="#0c0d12"/></linearGradient>' +
      (H.acc ? '<radialGradient id="rkAcc' + accId + '" cx=".35" cy=".3" r=".8"><stop offset="0" stop-color="' + H.acc[0] + '"/><stop offset=".5" stop-color="' + H.acc[1] + '"/><stop offset="1" stop-color="' + H.acc[2] + '"/></radialGradient>' : "") +
      '<filter id="rkGlow" filterUnits="userSpaceOnUse" x="0" y="0" width="58" height="58"><feGaussianBlur stdDeviation=".9" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>' +
      (C ? (CH ? hairBack("c" + cid, CH) : "") + (C.back || "") : hairBack(hs)) +
      // tail (arrow) behind
      '<g class="tail"><path d="M41 46 Q51 45 51.5 33" class="ps" stroke-width="3.6" fill="none" stroke-linecap="round"/><path d="M51.5 25 L56.5 34 L46.5 34 Z" class="pe ps" stroke-width="1.2" stroke-linejoin="round"/></g>' +
      // boots, body, arms
      '<g class="leg-l"><ellipse cx="23" cy="54.6" rx="5" ry="3" fill="#141416"/><ellipse cx="21.6" cy="53.6" rx="2" ry=".9" fill="#fff" opacity=".25"/><rect x="19.5" y="50.5" width="7" height="2.6" rx="1.2" fill="' + acc + '"/></g>' +
      '<g class="leg-r"><ellipse cx="35" cy="54.6" rx="5" ry="3" fill="#141416"/><ellipse cx="33.6" cy="53.6" rx="2" ry=".9" fill="#fff" opacity=".25"/><rect x="31.5" y="50.5" width="7" height="2.6" rx="1.2" fill="' + acc + '"/></g>' +
      '<path d="' + BODY + '" fill="url(#rkWhite)" stroke="#b9bfcc" stroke-width=".8"/>' + (C && C.body ? C.body : "") +
      '<g class="arm-l"><path d="M18.5 39 C14 40 12.5 44 13.5 47.5 C15 48.5 17 47.5 18 46 Z" fill="' + acc + '" ' + accS + ' stroke-width=".8"/></g><g class="arm-r"><path d="M39.5 39 C44 40 45.5 44 44.5 47.5 C43 48.5 41 47.5 40 46 Z" fill="' + acc + '" ' + accS + ' stroke-width=".8"/></g>' +
      // the RankMeTop logo on the chest: a yellow disc with the black arrowhead
      '<g class="rk-logo"><circle cx="29" cy="44.5" r="6.4" fill="#fac724" stroke="#111" stroke-width=".7"/><path d="M31.69 40.47 L23.96 44.28 L28.89 44.84 L30.90 49.09 Z" fill="#111"/></g>' +
      // antenna (hidden under hair) and ear pods
      (hs || CH || (C && C.top) ? "" : '<path d="M29 7.5 L29 3.5" stroke="#9aa1b0" stroke-width="1.4"/><circle cx="29" cy="2.8" r="2.6" fill="url(#rkGold)" class="ps" stroke-width=".7"/>') +
      '<ellipse cx="10.5" cy="22" rx="3.6" ry="5.4" fill="' + acc + '" ' + accS + ' stroke-width=".8"/><ellipse cx="47.5" cy="22" rx="3.6" ry="5.4" fill="' + acc + '" ' + accS + ' stroke-width=".8"/>' +
      '<ellipse cx="9.8" cy="22" rx="1.6" ry="2.6" fill="#0a0a0a"/><ellipse cx="48.2" cy="22" rx="1.6" ry="2.6" fill="#0a0a0a"/>' +
      // helmet + visor
      '<ellipse cx="29" cy="21.5" rx="18.5" ry="15" fill="url(#rkWhite)" stroke="#b9bfcc" stroke-width=".9"/>' +
      '<path d="M14 11 Q29 3.5 44 11 L42.6 12.6 Q29 6 15.4 12.6 Z" fill="' + acc + '"/>' + // the gold band over the helmet
      '<rect x="15" y="12.5" width="28" height="19" rx="9.5" fill="url(#rkVisor)"/><path d="M18.5 16 Q22 13.8 27 14" stroke="#fff" stroke-opacity=".35" stroke-width="1.2" fill="none" stroke-linecap="round"/>' +
      visor(mood, (C && C.eye) || GLOW0) + (C && C.head ? C.head : "") +
      (C ? (CH ? hairFront("c" + cid, CH) : "") + (C.top || "") : hairFront(hs)) +
      '<path class="pet-drop" d="M47 9 C49 13 50 15 48 16.5 C46 18 44 16 45 14 Z" fill="#60a5fa"/>' +
      (WX[wx] && wx !== "sun" ? '<g transform="translate(0,-9)">' + WX[wx] + "</g>" : "") + // no shades: the visor is already dark
      (mood === "search" ? '<g class="mag"><path d="M45 47 L53 55" stroke="' + INK + '" stroke-width="3.2" stroke-linecap="round"/><circle cx="41" cy="43" r="6.5" fill="rgba(190,225,255,.55)" stroke="' + INK + '" stroke-width="2.4"/></g>' : "");
  }
  // av: a costume id (COSTUMES) or "ranky" for the plain robot; hs: the power-up stage.
  // Each look's own special move (trick "special"): what it throws / swings / casts, hidden until the move plays.
  const MOVES = { ranky: ["power", "Power up! ⚡"], volt: ["power", "Full charge! ⚡"], shinobi: ["throw", "Kunai throw! 🗡️"], blaze: ["throw", "Fireball! 🔥"],
    ranger: ["shoot", "Bullseye! 🏹"], blade: ["slash", "Sword slash! ⚔️"], pirate: ["slash", "Cutlass swing! 🏴‍☠️"], mask: ["spell", "Spirit spell! ✨"] };
  const moveOf = (av) => MOVES[av] || MOVES.ranky;
  // What the look holds in its right hand during the move (drawn on top, turning with the right arm; the hand is at 44,47
  // and the arm hangs along (0.55, 0.83) from the shoulder at 40,41).
  function held(av) {
    const k = moveOf(av)[0];
    if (av === "blade") return '<g class="fx fx-held"><path d="M45.4 48.6 Q50.6 53.4 52.4 60.4 Q49.6 54.6 44.6 49.4 Z" fill="#e9edf3" stroke="#8b93a3" stroke-width=".35"/><ellipse cx="44.9" cy="48.9" rx="1.9" ry="1" fill="#c9a23a" transform="rotate(-34 44.9 48.9)"/><path d="M42.3 44.6 L44.5 48.3" stroke="#1d1d22" stroke-width="1.6" stroke-linecap="round"/><path d="M42.6 45.2 l.9 .2 M43.3 46.4 l.9 .2 M43.9 47.5 l.9 .2" stroke="#7b1e1e" stroke-width=".4"/></g>';
    if (av === "pirate") return '<g class="fx fx-held"><path d="M45.2 48.8 Q53.2 52.6 53.6 60.8 Q51.2 58.6 48.6 57.6 Q47.4 52.2 44.4 49.6 Z" fill="#eef0f4" stroke="#8b93a3" stroke-width=".35"/><path d="M42.8 49.8 Q43.4 46.2 47.2 47.4" stroke="#d9a520" stroke-width="1.1" fill="none" stroke-linecap="round"/><path d="M42.4 44.8 L44.6 48.6" stroke="#4a2c10" stroke-width="1.7" stroke-linecap="round"/></g>';
    if (av === "ranger") return '<g class="fx fx-held"><path d="M50.6 43.6 Q49.6 51.4 38.6 52.6" stroke="#7a4a22" stroke-width="1.3" fill="none" stroke-linecap="round"/><path d="M50.6 43.6 L38.6 52.6" stroke="#eee" stroke-width=".35"/></g>';
    if (av === "shinobi") return '<g class="fx fx-held fx-ready"><path d="M44.6 48.6 L49.4 55.4 L45.6 48 Z" fill="#d7dbe3" stroke="#2a2a2a" stroke-width=".3"/><path d="M43.2 46.4 L44.8 48.6" stroke="#2f2219" stroke-width="1.1" stroke-linecap="round"/></g>';
    if (av === "blaze") return '<g class="fx fx-held fx-ready"><path d="M44.5 50 q-2.6 -3 -.4 -6.4 q.4 2 1.6 2.4 q-.2 -2.6 1.8 -4 q-.6 3 1 4.6 q1.4 1.8 -.4 3.4 q-1.6 1.2 -3.6 0 Z" fill="#ff8a1f"/><path d="M45.4 49.4 q-1.2 -1.6 .2 -3.4 q.6 1.4 1.6 1.8 q.4 1.2 -.4 1.8 q-.8 .4 -1.4 -.2 Z" fill="#ffe27a"/></g>';
    if (k === "spell") return '<g class="fx fx-held"><circle cx="44.6" cy="48.4" r="2.6" fill="#b58cff" opacity=".55"/><circle cx="44.6" cy="48.4" r="1.3" fill="#f1e6ff"/></g>';
    if (k === "power") return '<g class="fx fx-held"><path d="M45 46 l2.4 -2 -.6 2.6 2.4 -1" stroke="' + (av === "volt" ? "#fff176" : "#ffd84a") + '" stroke-width=".9" fill="none" stroke-linejoin="round"/></g>';
    return "";
  }
  function fx(av) {
    const k = moveOf(av)[0];
    if (k === "shoot") return '<g class="fx fx-shoot"><path d="M42 36.5 L55 36.5" stroke="#6b4423" stroke-width="1" stroke-linecap="round"/><path d="M57.5 36.5 l-3 -1.6 v3.2 Z" fill="#cfd4dc" stroke="#333" stroke-width=".3"/><path d="M42 36.5 l-1.6 -1.4 M42 36.5 l-1.6 1.4" stroke="#e85d3a" stroke-width=".9"/></g>';
    if (k === "throw") {
      const p = av === "blaze" ? '<circle cx="47" cy="38" r="3.2" fill="#ffb02e"/><circle cx="47.6" cy="37.6" r="1.8" fill="#fff3b0"/><path d="M44 38 q-3 -1.5 -5 0 q2 1.5 5 0" fill="#ff7a1a" opacity=".8"/>'
        : av === "ranger" ? '<path d="M38 38 L50 38" stroke="#6b4423" stroke-width="1" stroke-linecap="round"/><path d="M52 38 l-3 -1.6 v3.2 Z" fill="#cfd4dc" stroke="#333" stroke-width=".3"/><path d="M38 38 l-1.6 -1.4 M38 38 l-1.6 1.4" stroke="#e85d3a" stroke-width=".9"/>'
        : '<path d="M44 38 L52 37 L44 36 Z" fill="#d7dbe3" stroke="#2a2a2a" stroke-width=".35"/><rect x="40.6" y="36.5" width="3.6" height="1" rx=".3" fill="#2f2219"/><circle cx="39.8" cy="37" r=".9" fill="none" stroke="#2f2219" stroke-width=".5"/>';
      return '<g class="fx fx-throw">' + p + "</g>";
    }
    if (k === "slash") return '<path class="fx fx-slash" d="M56 19.2 A27 27 0 0 1 41.9 67.9" stroke="' + (av === "pirate" ? "#f3f5f9" : "#a7f5ea") + '" stroke-width="3.4" fill="none" stroke-linecap="round" pathLength="1" filter="url(#rkGlow)"/>';
    if (k === "spell") return '<g class="fx fx-spell"><ellipse cx="29" cy="54" rx="15" ry="3.4" fill="none" stroke="#b58cff" stroke-width="1"/><ellipse cx="29" cy="54" rx="10" ry="2.2" fill="none" stroke="#e1d0ff" stroke-width=".6" stroke-dasharray="1.5 1"/>' +
      '<path d="M12 40 l1 2 2 1 -2 1 -1 2 -1 -2 -2 -1 2 -1 Z M46 30 l.8 1.6 1.6 .8 -1.6 .8 -.8 1.6 -.8 -1.6 -1.6 -.8 1.6 -.8 Z M29 4 l.8 1.6 1.6 .8 -1.6 .8 -.8 1.6 -.8 -1.6 -1.6 -.8 1.6 -.8 Z" fill="#d9c2ff"/></g>';
    const c = av === "volt" ? "#fff176" : "#ffd84a";
    return '<g class="fx fx-power"><ellipse cx="29" cy="31" rx="24" ry="27" fill="none" stroke="' + c + '" stroke-width="2" opacity=".85"/><path d="M8 22 l4 4 -3 1 4 5 M50 20 l-4 5 3 1 -4 5" stroke="' + c + '" stroke-width="1.1" fill="none" stroke-linejoin="round"/></g>';
  }
  const svg = (mood, wx, av, hs) => '<svg viewBox="0 0 58 58" aria-hidden="true">' + robot(mood, wx, hs, av) + '<g class="fx-arm"><g transform="translate(44 47.5) scale(1.7) translate(-44 -47.5)">' + held(av) + "</g></g>" + fx(av) + "</svg>";
  // settings.petLook "c:<id>" = a costume, anything else = plain Ranky.
  const costumeFor = (s) => { const v = String((s && s.petLook) || ""); return v.startsWith("c:") && COSTUMES[v.slice(2)] ? v.slice(2) : "ranky"; };
  const css = ".pb{fill:var(--pet-body,#fac724)}.pe{fill:var(--pet-edge,#b8890a)}.ps{stroke:var(--pet-edge,#b8890a)}.pl{fill:var(--pet-belly,#fff6d6)}" +
    ".pet-aura{opacity:.5;filter:blur(2.5px);transform-origin:center;transform-box:fill-box;animation:rkAura 1.6s ease-in-out infinite alternate}.pet-aura.flame{opacity:.55;animation-duration:.45s}" +
    ".pet-bolt{animation:rkBolt 1.3s steps(1) infinite}.pet-sparkle{animation:rkAura 1.1s ease-in-out infinite alternate}" +
    "@keyframes rkAura{from{transform:scale(.94);opacity:.38}to{transform:scale(1.05);opacity:.65}}@keyframes rkBolt{0%,70%{opacity:0}72%,82%{opacity:1}84%{opacity:0}90%{opacity:.9}}" +
    // the eyes look around: a held glance left, back, up-right, back (translate only)
    ".gz{animation:rkGaze 9s ease-in-out infinite}.gz-alert{animation:rkGaze 4s ease-in-out infinite}.gz-anxious{animation:rkDart 1.7s steps(1) infinite}" +
    ".gz-worried{animation:rkGaze 5s ease-in-out infinite}.gz-tired{animation:rkDrift 11s ease-in-out infinite}.gz-sad{animation:rkDrift 9s ease-in-out infinite}" +
    ".gz-annoyed{animation:rkSide 7s ease-in-out infinite}.gz-angry{animation:rkGlare 6s ease-in-out infinite}" +
    "@keyframes rkGaze{0%,16%,46%,58%,92%,100%{transform:translate(0,0)}22%,40%{transform:translate(-1.7px,.3px)}64%,76%{transform:translate(1.6px,-.7px)}82%,88%{transform:translate(.5px,.6px)}}" +
    "@keyframes rkDart{0%{transform:translate(0,0)}14%{transform:translate(-1.5px,0)}28%{transform:translate(1.4px,-.4px)}42%{transform:translate(-.6px,.5px)}57%{transform:translate(1.5px,.2px)}71%{transform:translate(-1.3px,-.5px)}85%{transform:translate(.4px,0)}}" +
    "@keyframes rkDrift{0%,30%,100%{transform:translate(0,.6px)}50%,80%{transform:translate(-1px,1px)}}" +
    "@keyframes rkSide{0%,70%,100%{transform:translate(1.4px,0)}78%,92%{transform:translate(-.4px,-.5px)}}" +
    "@keyframes rkGlare{0%,40%,100%{transform:translate(0,0)}46%,60%{transform:translate(-1px,0)}66%,80%{transform:translate(1px,0)}}" +
    ".rk-nologo .rk-logo{display:none}" + // General › Features: Ranky without the RankMeTop logo
    "@media (prefers-reduced-motion:reduce){.gz{animation:none!important}}";
  // Tricks: put rk-<name> on the element holding the svg for TRICKS[name] ms (the svg and arms move, not the holder).
  const TRICKS = { jump: 750, wave: 1900, dance: 1700, special: 1500 }; // no turning or rolling: Ranky never rotates as a whole
  const tricks = ".rk-jump svg{animation:rkJump .75s cubic-bezier(.3,1.5,.5,1)}" +
    ".rk-wave .arm-r{transform-box:view-box;transform-origin:40px 41px;animation:rkWave 1.9s ease-in-out}" +
    ".rk-dance svg{animation:rkDance 1.7s ease-in-out}.rk-dance .arm-l,.rk-dance .arm-r{transform-box:view-box;animation:rkArm .425s ease-in-out 4 alternate}" +
    ".rk-dance .arm-l{transform-origin:18px 41px;--rk-a:100deg}.rk-dance .arm-r{transform-origin:40px 41px;--rk-a:-100deg;animation-delay:.2s}" +
    "@keyframes rkJump{0%,100%{transform:none}15%{transform:scale(1.12,.86)}50%{transform:translateY(-32%) scale(.94,1.08)}82%{transform:scale(1.06,.94)}}" +
    "@keyframes rkWave{0%,100%{transform:none}15%,45%,75%{transform:translate(1.5px,-1px) rotate(-130deg)}30%,60%{transform:translate(1.5px,-1px) rotate(-92deg)}}" +
    "@keyframes rkDance{0%,50%,100%{transform:none}12%,62%{transform:translate(-5%,-9%)}25%,75%{transform:none}37%,87%{transform:translate(5%,-9%)}}" +
    "@keyframes rkArm{from{transform:none}to{transform:rotate(var(--rk-a))}}" +
    // special: the look's own move (the arm throws / swings, the effect flies; Ranky itself only squashes)
    ".fx{opacity:0;pointer-events:none}.rk-special svg{overflow:visible}.rk-special .arm-l,.rk-special .arm-r{transform-box:view-box}.rk-special .arm-l{transform-origin:18px 41px}.rk-special .arm-r,.rk-special .fx-arm{transform-origin:40px 41px}.rk-special .fx-arm{transform-box:view-box}" +
    ".rk-special .fx-held{animation:rkHold 1.5s linear}.rk-special .fx-ready{animation:rkReady 1.5s linear}" +
    ".rk-special .fx-shoot{animation:rkShoot 1.5s ease-in}.rk-special svg:has(.fx-shoot) :is(.arm-r,.fx-arm){animation:rkAim 1.5s ease-in-out}" +
    "@keyframes rkHold{0%,4%{opacity:0}10%,84%{opacity:1}96%,100%{opacity:0}}@keyframes rkReady{0%,4%{opacity:0}10%,40%{opacity:1}44%,100%{opacity:0}}" +
    "@keyframes rkAim{0%,100%{transform:none}22%,82%{transform:rotate(-90deg)}}" +
    "@keyframes rkShoot{0%,44%{opacity:0;transform:none}48%{opacity:1;transform:none}100%{opacity:0;transform:translate(44px,0)}}" +
    ".rk-special .fx-throw{transform-box:view-box;transform-origin:44px 38px;animation:rkFly 1.5s ease-in}.rk-special svg:has(.fx-throw) :is(.arm-r,.fx-arm){animation:rkThrow 1.5s ease-in-out}" +
    ".rk-special .fx-slash{stroke-dasharray:1;animation:rkSlash 1.5s ease-out}.rk-special svg:has(.fx-slash) :is(.arm-r,.fx-arm){animation:rkSwing 1.5s ease-in-out}" +
    ".rk-special .fx-spell{transform-box:view-box;transform-origin:29px 54px;animation:rkSpell 1.5s ease-in-out}.rk-special svg:has(.fx-spell) .arm-l{--rk-a:120deg;animation:rkCast 1.5s ease-in-out}.rk-special svg:has(.fx-spell) :is(.arm-r,.fx-arm){--rk-a:-120deg;animation:rkCast 1.5s ease-in-out}" +
    ".rk-special .fx-power{transform-box:view-box;transform-origin:29px 31px;animation:rkPower 1.5s ease-out}.rk-special svg:has(.fx-power){animation:rkCharge 1.5s ease-in-out}.rk-special svg:has(.fx-power) .arm-l{--rk-a:60deg;animation:rkCast 1.5s ease-in-out}.rk-special svg:has(.fx-power) :is(.arm-r,.fx-arm){--rk-a:-60deg;animation:rkCast 1.5s ease-in-out}" +
    "@keyframes rkThrow{0%,100%{transform:none}30%{transform:rotate(-115deg)}45%,70%{transform:rotate(-40deg)}}" +
    "@keyframes rkFly{0%,40%{opacity:0;transform:translate(0,-6px) scale(1.7)}45%{opacity:1;transform:translate(0,-6px) scale(1.7)}85%{opacity:1}100%{opacity:0;transform:translate(42px,-14px) scale(1.7)}}" +
    "@keyframes rkSwing{0%,100%{transform:none}30%{transform:rotate(-110deg)}48%,75%{transform:rotate(30deg)}}" +
    "@keyframes rkSlash{0%,30%{opacity:0;stroke-dashoffset:1}33%{opacity:1;stroke-dashoffset:1}48%,72%{opacity:1;stroke-dashoffset:0}92%,100%{opacity:0;stroke-dashoffset:0}}" +
    "@keyframes rkCast{0%,100%{transform:none}25%,75%{transform:rotate(var(--rk-a))}}" +
    "@keyframes rkSpell{0%,15%{opacity:0;transform:scale(.3)}35%,70%{opacity:1;transform:scale(1)}100%{opacity:0;transform:scale(1.25)}}" +
    "@keyframes rkPower{0%,20%{opacity:0;transform:scale(.6)}35%{opacity:1;transform:scale(1)}45%{opacity:.4}55%{opacity:1;transform:scale(1.06)}65%{opacity:.5}75%{opacity:1}100%{opacity:0;transform:scale(1.2)}}" +
    "@keyframes rkCharge{0%,100%{transform:none}20%{transform:translateY(4%) scale(1.06,.9)}35%,70%{transform:translateY(-6%) scale(.97,1.05)}}" +
    // carried (while dragged): arms flail, boots kick, tail wags - the limbs move, never the whole Ranky
    ".rk-carry .arm-l,.rk-carry .arm-r,.rk-carry .leg-l,.rk-carry .leg-r,.rk-carry .tail{transform-box:view-box}" +
    ".rk-carry .arm-l{transform-origin:18px 41px;animation:rkFlailL .3s ease-in-out infinite alternate}.rk-carry .arm-r{transform-origin:40px 41px;animation:rkFlailR .3s ease-in-out infinite alternate-reverse}" +
    ".rk-carry .leg-l{transform-origin:23px 50px;animation:rkKick .26s ease-in-out infinite alternate}.rk-carry .leg-r{transform-origin:35px 50px;animation:rkKick .26s ease-in-out infinite alternate-reverse}" +
    ".rk-carry .tail{transform-origin:41px 46px;animation:rkWag .2s ease-in-out infinite alternate}" +
    "@keyframes rkFlailL{from{transform:rotate(20deg)}to{transform:rotate(115deg)}}@keyframes rkFlailR{from{transform:rotate(-20deg)}to{transform:rotate(-115deg)}}" +
    "@keyframes rkKick{from{transform:translateY(0) rotate(-14deg)}to{transform:translateY(-2px) rotate(14deg)}}@keyframes rkWag{from{transform:rotate(-16deg)}to{transform:rotate(16deg)}}" +
    "@media (prefers-reduced-motion:reduce){[class*=rk-] .fx{display:none}[class*=rk-] svg,[class*=rk-] .arm-l,[class*=rk-] .arm-r,[class*=rk-] .leg-l,[class*=rk-] .leg-r,[class*=rk-] .tail{animation:none!important}}";
  // Your own look (＋ My own) as one SVG, the same for the sidebar and the desktop Ranky, so they never differ.
  // it = { src, eyes: { lid, c, s, e: [[x, y, w, h, patch], [..]] } | null, badge: [x, y, w, h] | null, tone }, all in % of a square.
  // Moods move the eyes and draw brows / mouth in the eye colour; the hair above the head sways; the aura flickers behind;
  // the RankMeTop logo covers a bar-chart badge (class rk-logo, so "RankMeTop logo on Ranky" off hides it).
  const OWN_OK = /^data:image\/(png|gif|webp|jpeg|svg\+xml)[;,]/;
  const OWN_FACE = { brow: { worried: "M20 18.6 L26 17 M38 18.6 L32 17", anxious: "M20 18.6 L26 17 M38 18.6 L32 17", angry: "M19.6 16.4 L26.4 18.9 M38.4 16.4 L31.6 18.9", sad: "M20.4 17.4 L26 16.4 M37.6 17.4 L32 16.4", alert: "M20.5 15.6 Q23.5 14.4 26.5 15.6 M31.5 15.6 Q34.5 14.4 37.5 15.6" },
    mouth: { happy: "M27 28.4 Q29 30 31 28.4", relax: "M27 28.4 Q29 30 31 28.4", sad: "M27 29.6 Q29 27.9 31 29.6", angry: "M26.8 29.4 Q29 28.2 31.2 29.4", annoyed: "M27.4 28.9 L30.8 28.5", anxious: "M26.6 29 q.6 -.8 1.2 0 t1.2 0 t1.2 0 t1.2 0", tired: "M27.6 29 L30.4 29", worried: "M27.4 29.3 Q29 28.4 30.6 29.3" } };
  const ownCss = "svg.rk-osvg{overflow:visible}.rk-osvg *{transform-box:view-box}" +
    ".rk-obody{transform-origin:50px 96px;animation:rkOBreath 2.6s ease-in-out infinite}" +
    ".rk-ohop{transform-origin:50px 96px;animation:rkOHop 9s ease-in-out infinite}" +
    ".rk-ologo{display:none}.rk-nologo .rk-ologo{display:inline}" + // the logo drawn in your own look: covered when RankMeTop logo on Ranky is off
    ".rk-oaura{transform-origin:50px 80px;animation:rkOAura 1.3s ease-in-out infinite alternate}" +
    "" +
    ".rk-ohair{animation:rkOHair 2.8s ease-in-out infinite}" +
    ".rk-olid{filter:blur(.5px)}.rk-oeyes{animation:rkOLook 7s ease-in-out infinite}.rk-omood{transition:transform .35s ease}" +
    ".rk-oeye{transform-box:fill-box;transform-origin:center;animation:rkOBlink 4.5s infinite}" +
    ".rk-m-sleepy .rk-omood{transform:scaleY(.12)}.rk-m-relax .rk-omood{transform:scaleY(.3)}.rk-m-laugh .rk-omood,.rk-m-party .rk-omood{transform:scaleY(.35)}" +
    ".rk-m-alert .rk-omood{transform:scale(1.22)}.rk-m-anxious .rk-omood{transform:scale(.82)}.rk-m-angry .rk-omood,.rk-m-annoyed .rk-omood{transform:scaleY(.62)}" +
    ".rk-m-sad .rk-omood,.rk-m-tired .rk-omood,.rk-m-worried .rk-omood{transform:scaleY(.75) translateY(1px)}" +
    ".rk-m-search .rk-oeyes{animation-duration:2.4s}.rk-m-sleepy .rk-obody{animation-duration:4.5s}.rk-m-sleepy .rk-ohop{animation:none}" +
    ".rk-m-party .rk-ohop{animation:rkODance 1.7s ease-in-out infinite}.rk-m-angry .rk-oaura,.rk-m-alert .rk-oaura{animation-duration:.5s}" +
    ".rk-oburst{opacity:0;fill:none;stroke-width:3;transform-origin:50px 60px}" +
    ".rk-wave .rk-ohop{animation:rkOSway 1.9s ease-in-out}" +
    ".rk-special .rk-mv-power .rk-obody{animation:rkOPower 1.5s ease-in-out}.rk-special .rk-oeye{animation:rkOFlare 1.5s ease-in-out}" +
    ".rk-special .rk-mv-power .rk-oburst{animation:rkOBurst 1.1s ease-out}.rk-special .rk-mv-power .rk-oburst.b2{animation-delay:.35s}.rk-special .rk-oaura{animation:rkOAura .22s ease-in-out infinite alternate}" +
    // glow-up while a move plays: hair and body brighter, tail wags fast
    ".rk-special .rk-ohair{filter:brightness(1.35) saturate(1.3)}.rk-special .rk-otail{animation-duration:.35s}" +
    ".rk-otail{animation:rkOTail 1.9s ease-in-out infinite}" +
    // moves (picked per look): jump, energy ball at the hand, orbiting orbs, sparks
    ".rk-oball,.rk-oorbs,.rk-ospark{opacity:0}" +
    ".rk-special .rk-mv-jump .rk-ohop{animation:rkOBigJump 1.5s ease-in-out}" +
    ".rk-special .rk-mv-ball .rk-oball{animation:rkOBall 1.5s ease-in-out}.rk-special .rk-mv-ball .rk-oballr{animation:rkOSpin .3s linear infinite}" +
    ".rk-special .rk-mv-orbit .rk-oorbs{animation:rkOOrbit 1.5s linear}" +
    ".rk-special .rk-mv-sparks .rk-ospark{animation:rkOSpark .5s steps(2) 3}.rk-special .rk-mv-sparks .rk-ospark.s2{animation-delay:.12s}.rk-special .rk-mv-sparks .rk-ospark.s3{animation-delay:.25s}" +
    ".rk-oshine{animation:rkOShine 1.2s ease-out .15s 1 both}" +
    "@keyframes rkOTail{0%,100%{transform:rotate(-5deg)}50%{transform:rotate(9deg)}}" +
    "@keyframes rkOBigJump{0%,100%{transform:none}12%{transform:scale(1.08,.9)}30%{transform:translateY(-16px) scale(.94,1.07)}45%{transform:scale(1.08,.92)}55%{transform:scale(1.02,.98)}70%{transform:translateY(-10px) scale(.96,1.04)}85%{transform:scale(1.06,.94)}}" +
    "@keyframes rkOBall{0%{opacity:0;transform:scale(.1)}20%{opacity:1;transform:scale(1)}80%{opacity:1;transform:scale(1.15)}100%{opacity:0;transform:scale(1.6)}}" +
    "@keyframes rkOSpin{to{transform:rotate(360deg)}}" +
    "@keyframes rkOOrbit{0%{opacity:0;transform:rotate(0)}15%,85%{opacity:1}100%{opacity:0;transform:rotate(540deg)}}" +
    "@keyframes rkOSpark{0%{opacity:1}100%{opacity:0}}" +
    "@keyframes rkOShine{from{transform:translateX(-30px)}to{transform:translateX(130px)}}" +
    "@keyframes rkOBreath{0%,100%{transform:none}45%{transform:scale(1.025,.975)}70%{transform:scale(.985,1.03)}}" +
    "@keyframes rkOHop{0%,86%,100%{transform:none}89%{transform:translateY(-9px) scale(.96,1.05)}92%{transform:scale(1.07,.93)}95%{transform:scale(.98,1.02)}}" +
    "@keyframes rkOAura{0%{opacity:.72}40%{opacity:1}70%{opacity:.84}100%{opacity:1}}" +
    "@keyframes rkOGlow{from{filter:brightness(1) saturate(1)}to{filter:brightness(1.12) saturate(1.2)}}" +
    "@keyframes rkOHair{0%,100%{transform:skewX(0)}30%{transform:skewX(-2.2deg)}70%{transform:skewX(2.2deg)}}" +
    "@keyframes rkOLook{0%,28%,100%{transform:none}34%,46%{transform:translateX(calc(var(--sx,2px) * -1))}54%,66%{transform:translateX(var(--sx,2px))}72%{transform:none}}" +
    "@keyframes rkOBlink{0%,92%,100%{transform:scaleY(1)}95%{transform:scaleY(.1)}}" +
    "@keyframes rkODance{0%,100%{transform:none}15%,45%,75%{transform:translate(-5px,-6px) scale(.97,1.04)}30%,60%,90%{transform:translate(5px,0) scale(1.06,.94)}}" +
    "@keyframes rkOSway{0%,100%{transform:none}20%,60%{transform:translateX(-6px) scale(1.02,.98)}40%,80%{transform:translateX(6px) scale(1.02,.98)}}" +
    "@keyframes rkOPower{0%{transform:none;filter:none}35%{transform:scale(.94,1.06);filter:brightness(1.25)}55%{transform:translateY(-4px) scale(1.08);filter:brightness(1.6) saturate(1.6)}75%{transform:scale(1.03);filter:brightness(1.3)}100%{transform:none;filter:none}}" +
    "@keyframes rkOFlare{0%,100%{transform:none;filter:none}50%{transform:scale(1.35);filter:brightness(1.8)}}" +
    "@keyframes rkOBurst{0%{opacity:.95;transform:scale(.35)}100%{opacity:0;transform:scale(1.7)}}" +
    "@media (prefers-reduced-motion:reduce){.rk-osvg *{animation:none!important}}";
  // which of your looks Ranky wears: the picked one, or with Change with my day the first at 0h and the last at the day's target
  const ownList = (o) => (o && Array.isArray(o.list) ? o.list : o && o.src ? [{ src: o.src, name: o.name }] : []).filter((x) => x && OWN_OK.test(String(x.src)));
  const ownIdx = (o, st) => { const list = ownList(o), n = list.length; if (!n) return -1; const pick = Math.min(Math.max(0, Number(o.pick) || 0), n - 1); const ch = ownChain(o); if (!o.byDay || ch.length < 2 || !ch.includes(pick)) return pick; // a look outside the day steps stays put
    st = st || {}; const goal = Number(st.targetMs) || Number(st.estimateMs) || 0, f = goal ? (Number(st.spentMs) || 0) / goal : 0; return ch[Math.min(ch.length - 1, Math.max(0, Math.floor(f * (ch.length - 1) + 1e-9)))]; };
  // The looks Change with my day steps through: the ones ticked Day (none ticked = all of them).
  const ownChain = (o) => { const l = ownList(o), d = l.map((x, i) => (x && x.day ? i : -1)).filter((i) => i >= 0); return d.length ? d : l.map((x, i) => i); };
  const OWN_MOVES = ["power", "jump", "ball", "orbit", "sparks"];
  const ownSvg = (it, mood, opts) => {
    if (!it || !OWN_OK.test(String(it.src))) return "";
    opts = opts || {};
    const mv = OWN_MOVES.includes(it.move) ? it.move : "power";
    const N = (v) => Math.round((Number(v) || 0) * 100) / 100, m = /^[a-z]{2,12}$/.test(String(mood || "")) ? String(mood) : "";
    const col = (c, d) => (/^(#[0-9a-f]{3,8}|rgb\(\d{1,3},\d{1,3},\d{1,3}\))$/i.test(String(c || "")) ? String(c) : d);
    const id = "rkO" + String(it.src.length % 1000003) + (it.src.charCodeAt(60) || 0), esc = (x) => String(x).replace(/"/g, "&quot;");
    const E = it.eyes && Array.isArray(it.eyes.e) && it.eyes.e.length === 2 && it.eyes.e.every((q) => OWN_OK.test(String(q[4]))) ? it.eyes : null;
    const B = Array.isArray(it.badge) && it.badge.length === 4 ? it.badge.map(N) : null, tone = col(it.tone, "#fac724"), ec = E ? col(E.c, "#ffe14d") : "#ffe14d";
    let mx = 50, my = 40, d = 0;
    if (E) { const a = E.e[0], b = E.e[1]; mx = (N(a[0]) + N(a[2]) / 2 + N(b[0]) + N(b[2]) / 2) / 2; my = (N(a[1]) + N(a[3]) / 2 + N(b[1]) + N(b[3]) / 2) / 2; d = N(b[0]) + N(b[2]) / 2 - N(a[0]) - N(a[2]) / 2; }
    const hairY = 0; // no hair sway: a moving copy of the hair never lines up with the still body, so its seam flickered
    let s = '<svg class="rk-osvg rk-mv-' + mv + (m ? " rk-m-" + m : "") + '" viewBox="0 0 100 100" aria-hidden="true"><style>' + ownCss + "</style><defs>" +
      '<image id="' + id + '" href="' + esc(OWN_OK.test(String(it.body || "")) && OWN_OK.test(String(it.aura || "")) ? it.body : it.src) + '" width="100" height="100" preserveAspectRatio="xMidYMid meet"/>' +
      '<radialGradient id="rkOEyeG"><stop offset=".6" stop-color="#fff"/><stop offset="1" stop-color="#000"/></radialGradient>' +
      '<mask id="rkOEyeM" maskContentUnits="objectBoundingBox"><rect width="1" height="1" fill="url(#rkOEyeG)"/></mask>' +
      '<radialGradient id="' + id + 'tg"><stop offset="0" stop-color="#fff"/><stop offset=".35" stop-color="' + tone + '"/><stop offset="1" stop-color="' + tone + '" stop-opacity="0"/></radialGradient>' +
      '<linearGradient id="' + id + 'sg" x1="0" x2="1"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".75"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>' +
      '<mask id="' + id + 'am" style="mask-type:alpha" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100"><use href="#' + id + '"/></mask>';
    if (hairY > 4) s += '<linearGradient id="' + id + 'hg" gradientUnits="userSpaceOnUse" x1="0" y1="' + (hairY - 3) + '" x2="0" y2="' + (hairY + 3) + '"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#000"/></linearGradient>' +
      '<mask id="' + id + 'hm" maskUnits="userSpaceOnUse" x="-20" y="-40" width="140" height="160"><rect x="-20" y="-40" width="140" height="160" fill="url(#' + id + 'hg)"/></mask>' +
      '<linearGradient id="' + id + 'bg" gradientUnits="userSpaceOnUse" x1="0" y1="' + (hairY - 4) + '" x2="0" y2="' + (hairY - 3) + '"><stop offset="0" stop-color="#000"/><stop offset="1" stop-color="#fff"/></linearGradient>' +
      '<mask id="' + id + 'bm" maskUnits="userSpaceOnUse" x="-20" y="-40" width="140" height="160"><rect x="-20" y="-40" width="140" height="160" fill="url(#' + id + 'bg)"/></mask>';
    s += '</defs><g transform="translate(50 96) scale(1.5) translate(-50 -96)"><g class="rk-ohop"><g class="rk-obody">' +
      '<circle class="rk-oburst" cx="50" cy="60" r="30" fill="none" opacity="0" stroke="' + tone + '"/><circle class="rk-oburst b2" cx="50" cy="60" r="30" fill="none" opacity="0" stroke="' + tone + '"/>' +
      (OWN_OK.test(String(it.body || "")) && OWN_OK.test(String(it.aura || "")) ? '<image class="rk-oaura" href="' + esc(it.aura) + '" width="100" height="100" preserveAspectRatio="xMidYMid meet"/>' : "");
    const TL = it.tail && Array.isArray(it.tail.box) && Array.isArray(it.tail.piv) && OWN_OK.test(String(it.tail.src)) ? it.tail : null;
    const tailEl = TL ? '<g class="rk-otail" style="transform-origin:' + N(TL.piv[0]) + "px " + N(TL.piv[1]) + 'px"><image href="' + esc(TL.src) + '" x="' + N(TL.box[0]) + '" y="' + N(TL.box[1]) + '" width="' + N(TL.box[2]) + '" height="' + N(TL.box[3]) + '" preserveAspectRatio="none"/></g>' : "";
    s += hairY > 4 ? '<use class="rk-oimg" href="#' + id + '" mask="url(#' + id + 'bm)"/><g class="rk-ohair" style="transform-origin:50px ' + hairY + 'px"><use class="rk-oimg" href="#' + id + '" mask="url(#' + id + 'hm)"/></g>'
      : '<use class="rk-oimg" href="#' + id + '"/>';
    s += tailEl;
    if (opts.shine) s += '<g mask="url(#' + id + 'am)"><rect class="rk-oshine" x="-10" y="0" width="22" height="100" fill="url(#' + id + 'sg)" transform="skewX(-18)"/></g>';
    const LG = it.badge && Array.isArray(it.badge.logo) && it.badge.logo.length === 3 ? it.badge.logo.map(N) : null;
    if (LG) s += '<circle class="rk-ologo" cx="' + LG[0] + '" cy="' + LG[1] + '" r="' + LG[2] + '" fill="' + col(it.badge.fill, "#f6c21c") + '"/>';
    if (B) s += '<g class="rk-logo" transform="translate(' + B[0] + " " + B[1] + ") scale(" + N(B[2] / 13.6) + ") translate(-22.2 -37.7)" + '"><circle cx="29" cy="44.5" r="6.4" fill="#fac724" stroke="#111" stroke-width=".7"/><path d="M31.69 40.47 L23.96 44.28 L28.89 44.84 L30.90 49.09 Z" fill="#111"/></g>';
    if (E) {
      const lid = col(E.lid, "#111");
      s += E.e.map((q) => '<rect class="rk-olid" x="' + N(N(q[0]) - N(q[2]) * 0.1) + '" y="' + N(N(q[1]) - N(q[3]) * 0.1) + '" width="' + N(N(q[2]) * 1.2) + '" height="' + N(N(q[3]) * 1.2) + '" rx="' + N(N(q[2]) * 0.4) + '" fill="' + lid + '"/>').join("");
      s += '<g class="rk-oeyes" style="--sx:' + N(Math.min(3, Number(E.s) || 0)) + 'px"><g class="rk-omood" style="transform-origin:' + N(mx) + "px " + N(my) + 'px">' +
        E.e.map((q) => '<image class="rk-oeye" href="' + esc(q[4]) + '" x="' + N(q[0]) + '" y="' + N(q[1]) + '" width="' + N(q[2]) + '" height="' + N(q[3]) + '" preserveAspectRatio="none" mask="url(#rkOEyeM)"/>').join("") + "</g></g>";
      const L = (p, w) => '<path d="' + p + '" stroke="' + ec + '" stroke-width="' + w + '" stroke-linecap="round" fill="none"/>';
      const mo = m === "laugh" || m === "party" ? '<path d="M26 27.8 Q29 32 32 27.8 Z" fill="' + ec + '"/>' : m === "alert" ? '<ellipse cx="29" cy="29" rx="1.2" ry="1.5" fill="' + ec + '"/>' : OWN_FACE.mouth[m] ? L(OWN_FACE.mouth[m], 1.3) : "";
      const br = OWN_FACE.brow[m] ? L(OWN_FACE.brow[m], m === "angry" ? 1.6 : 1.3) : "", tear = m === "sad" ? '<path d="M21.9 26.6 q.5 1.4 0 2" stroke="#8fd3ff" stroke-width=".9" fill="none" stroke-linecap="round"/>' : "";
      const u = d / 11;
      if (br + mo + tear) s += '<g transform="translate(' + N(mx - 29 * u) + " " + N(my - 22.5 * u) + ") scale(" + N(u) + ')" style="filter:drop-shadow(0 0 1px ' + ec + ')">' + br + mo + tear + "</g>";
    }
    const hx = E ? N(mx - 1.75 * d) : 28, hy = E ? N(my + 1.75 * d) : 70, hr = E ? N(Math.max(4, d * 0.55)) : 6;
    if (mv === "ball") s += '<g class="rk-oball" style="transform-origin:' + hx + "px " + hy + 'px"><circle cx="' + hx + '" cy="' + hy + '" r="' + N(hr * 1.9) + '" fill="url(#' + id + 'tg)"/>' +
      '<g class="rk-oballr" style="transform-origin:' + hx + "px " + hy + 'px"><circle cx="' + hx + '" cy="' + hy + '" r="' + hr + '" fill="none" stroke="#fff" stroke-width=".9" stroke-dasharray="' + N(hr * 1.2) + " " + N(hr * 0.8) + '"/><circle cx="' + hx + '" cy="' + hy + '" r="' + N(hr * 0.6) + '" fill="none" stroke="' + tone + '" stroke-width=".8" stroke-dasharray="' + N(hr * 0.7) + " " + N(hr * 0.5) + '"/></g></g>';
    if (mv === "orbit") s += '<g transform="translate(50 58)"><g class="rk-oorbs">' + [0, 72, 144, 216, 288].map((g) => { const r2 = g * Math.PI / 180; return '<circle cx="' + N(34 * Math.cos(r2)) + '" cy="' + N(34 * Math.sin(r2)) + '" r="4" fill="url(#' + id + 'tg)"/>'; }).join("") + "</g></g>";
    if (mv === "sparks") s += [[24, 40, "s1"], [76, 36, "s2"], [20, 70, "s3"], [80, 66, "s1"], [50, 20, "s2"], [34, 88, "s3"]].map(([x, y, c]) => '<path class="rk-ospark ' + c + '" d="M' + x + " " + y + " l-2.6 6 h3 l-2.4 6.5 l6.5 -8.2 h-3.2 l2.6 -4.3 z" + '" fill="#fff" stroke="' + tone + '" stroke-width="1.1" stroke-linejoin="round" style="filter:drop-shadow(0 0 1.5px ' + tone + ')"/>').join("");
    return s + "</g></g></g></svg>";
  };
  g.PcmRankyArt = { svg, COSTUMES, costumeFor, css: css + tricks, tricks, TRICKS, moveOf, ownSvg, ownList, ownIdx, ownChain, OWN_MOVES };
})(typeof globalThis !== "undefined" ? globalThis : this);
