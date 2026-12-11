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
  function visor(mood, GLOW) {
    const e = (x) => mood === "laugh" || mood === "party" ? '<path d="M' + (x - 3) + ' 24 Q' + x + ' 19 ' + (x + 3) + ' 24" stroke="' + GLOW + '" stroke-width="2.2" fill="none" stroke-linecap="round"/>'
      : mood === "sleepy" ? '<path d="M' + (x - 3) + ' 23 L' + (x + 3) + ' 23" stroke="' + GLOW + '" stroke-width="2" stroke-linecap="round"/>'
      : '<g class="eye"><ellipse cx="' + x + '" cy="22.5" rx="2.9" ry="' + (mood === "alert" ? 4.4 : 3.7) + '" fill="' + GLOW + '"/><circle cx="' + (x + (mood === "worried" ? -1 : 1)) + '" cy="21" r="1" fill="#fff"/></g>';
    const eyes = mood === "search" ? '<g class="look">' + e(23.5) + e(34.5) + "</g>" : e(23.5) + e(34.5);
    const brow = mood === "worried" ? '<path d="M19.5 17.5 L26 19 M38.5 17.5 L32 19" stroke="' + GLOW + '" stroke-width="1.3" stroke-linecap="round" opacity=".8"/>' : "";
    const mouth = mood === "happy" ? '<path d="M27 28.4 Q29 30 31 28.4" stroke="' + GLOW + '" stroke-width="1.3" fill="none" stroke-linecap="round"/>'
      : mood === "laugh" || mood === "party" ? '<path d="M26 27.8 Q29 32 32 27.8 Z" fill="' + GLOW + '"/>' : "";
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
      '<ellipse cx="23" cy="54.6" rx="5" ry="3" fill="#141416"/><ellipse cx="35" cy="54.6" rx="5" ry="3" fill="#141416"/><ellipse cx="21.6" cy="53.6" rx="2" ry=".9" fill="#fff" opacity=".25"/><ellipse cx="33.6" cy="53.6" rx="2" ry=".9" fill="#fff" opacity=".25"/>' +
      '<rect x="19.5" y="50.5" width="7" height="2.6" rx="1.2" fill="' + acc + '"/><rect x="31.5" y="50.5" width="7" height="2.6" rx="1.2" fill="' + acc + '"/>' +
      '<path d="' + BODY + '" fill="url(#rkWhite)" stroke="#b9bfcc" stroke-width=".8"/>' + (C && C.body ? C.body : "") +
      '<g class="arm-l"><path d="M18.5 39 C14 40 12.5 44 13.5 47.5 C15 48.5 17 47.5 18 46 Z" fill="' + acc + '" ' + accS + ' stroke-width=".8"/></g><g class="arm-r"><path d="M39.5 39 C44 40 45.5 44 44.5 47.5 C43 48.5 41 47.5 40 46 Z" fill="' + acc + '" ' + accS + ' stroke-width=".8"/></g>' +
      // the RankMeTop logo on the chest: a yellow disc with the black arrowhead
      '<circle cx="29" cy="44.5" r="6.4" fill="#fac724" stroke="#111" stroke-width=".7"/><path d="M31.69 40.47 L23.96 44.28 L28.89 44.84 L30.90 49.09 Z" fill="#111"/>' +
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
  const svg = (mood, wx, av, hs) => '<svg viewBox="0 0 58 58" aria-hidden="true">' + robot(mood, wx, hs, av) + "</svg>";
  // settings.petLook "c:<id>" = a costume, anything else = plain Ranky.
  const costumeFor = (s) => { const v = String((s && s.petLook) || ""); return v.startsWith("c:") && COSTUMES[v.slice(2)] ? v.slice(2) : "ranky"; };
  const css = ".pb{fill:var(--pet-body,#fac724)}.pe{fill:var(--pet-edge,#b8890a)}.ps{stroke:var(--pet-edge,#b8890a)}.pl{fill:var(--pet-belly,#fff6d6)}" +
    ".pet-aura{opacity:.5;filter:blur(2.5px);transform-origin:center;transform-box:fill-box;animation:rkAura 1.6s ease-in-out infinite alternate}.pet-aura.flame{opacity:.55;animation-duration:.45s}" +
    ".pet-bolt{animation:rkBolt 1.3s steps(1) infinite}.pet-sparkle{animation:rkAura 1.1s ease-in-out infinite alternate}" +
    "@keyframes rkAura{from{transform:scale(.94);opacity:.38}to{transform:scale(1.05);opacity:.65}}@keyframes rkBolt{0%,70%{opacity:0}72%,82%{opacity:1}84%{opacity:0}90%{opacity:.9}}";
  // Tricks: put rk-<name> on the element holding the svg for TRICKS[name] ms (the svg and arms move, not the holder).
  const TRICKS = { jump: 750, wave: 1900, dance: 1700 }; // no turning or rolling: Ranky never rotates as a whole
  const tricks = ".rk-jump svg{animation:rkJump .75s cubic-bezier(.3,1.5,.5,1)}" +
    ".rk-wave .arm-r{transform-box:view-box;transform-origin:40px 41px;animation:rkWave 1.9s ease-in-out}" +
    ".rk-dance svg{animation:rkDance 1.7s ease-in-out}.rk-dance .arm-l,.rk-dance .arm-r{transform-box:view-box;animation:rkArm .425s ease-in-out 4 alternate}" +
    ".rk-dance .arm-l{transform-origin:18px 41px;--rk-a:100deg}.rk-dance .arm-r{transform-origin:40px 41px;--rk-a:-100deg;animation-delay:.2s}" +
    "@keyframes rkJump{0%,100%{transform:none}15%{transform:scale(1.12,.86)}50%{transform:translateY(-32%) scale(.94,1.08)}82%{transform:scale(1.06,.94)}}" +
    "@keyframes rkWave{0%,100%{transform:none}15%,45%,75%{transform:translate(1.5px,-1px) rotate(-130deg)}30%,60%{transform:translate(1.5px,-1px) rotate(-92deg)}}" +
    "@keyframes rkDance{0%,50%,100%{transform:none}12%,62%{transform:translate(-5%,-9%)}25%,75%{transform:none}37%,87%{transform:translate(5%,-9%)}}" +
    "@keyframes rkArm{from{transform:none}to{transform:rotate(var(--rk-a))}}" +
    "@media (prefers-reduced-motion:reduce){[class*=rk-] svg,[class*=rk-] .arm-l,[class*=rk-] .arm-r{animation:none!important}}";
  g.PcmRankyArt = { svg, COSTUMES, costumeFor, css: css + tricks, tricks, TRICKS };
})(typeof globalThis !== "undefined" ? globalThis : this);
