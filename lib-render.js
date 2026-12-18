// Rendering check (Site monitor › a site › Export report ▾ › Rendering check): what a page looks like with
// JavaScript on, with JavaScript off and as Google draws it (no scrolling), section by section.
// This file is the part both sides share: page groups for picking which pages to test (render-check.js),
// the in-page section reader and the issue rules (background.js). Plain script: globalThis.PcmRender.
"use strict";
(() => {
  const g = globalThis;
  if (g.PcmRender) return;

  // ---- Which pages to test: one sample per page template ----
  const CATS = [
    ["home", "Homepage"], ["service", "Service pages"], ["product", "Product pages"], ["collection", "Collection / category pages"],
    ["industry", "Industry pages"], ["location", "Location pages"], ["blog", "Blog posts"], ["landing", "Landing pages"],
    ["about", "About page"], ["contact", "Contact page"], ["other", "Other pages"],
  ];
  const STATES = "al|ak|az|ar|ca|co|ct|de|fl|ga|hi|id|il|in|ia|ks|ky|la|me|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|ok|or|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy|dc|uk|au|nz|ca|on|bc|ab|qc|nsw|vic|qld";
  const SKIP = /\/(tag|author|feed|wp-json|wp-admin|wp-content|wp-login|cart|checkout|my-account|account|login|privacy[^/]*|terms[^/]*|cookie[^/]*|disclaimer|accessibility|sitemap[^/]*|search|thank[^/]*|page\/\d+)(\/|$)|\.(xml|pdf|jpe?g|png|gif|webp|svg|zip|txt|php)$|[?&](s|p|replytocom|add-to-cart)=/i;
  const segs = (u) => { try { return new URL(u).pathname.split("/").filter(Boolean).map((s) => s.toLowerCase()); } catch (e) { return []; } };
  // A page's group from its address (and the sitemap it came from): the AI only refines this.
  function classify(url, src) {
    const s = segs(url), p = "/" + s.join("/") + "/", last = s[s.length - 1] || "", sm = String(src || "").toLowerCase();
    if (!s.length) return "home";
    if (s.length === 1 && /^(services?|solutions?|products?|locations?|areas?|industries|blog|news|shop)$/.test(last)) return "other"; // a hub listing the pages, not a sample of them
    if (/^(contact|contact-us|get-in-touch|reach-us)$/.test(last) || /\/contact(-us)?\//.test(p)) return "contact";
    if (/^(about|about-us|our-story|who-we-are|our-team|team|company)$/.test(last)) return "about";
    if (/product[-_]?cat|category/.test(sm) || /\/(collections?|product-category|categories|shop)\/?$/.test(p) || /\/(collections|product-category)\//.test(p)) return "collection";
    if (/product/.test(sm) || /\/(products?|shop|item|p)\/[^/]+/.test(p)) return "product";
    if (/\/(industr(y|ies)|who-we-serve|sectors?|markets?)\//.test(p)) return "industry";
    if (/\/(locations?|service-areas?|areas?-we-serve|areas?|cities|city|near-me)\//.test(p)) return "location";
    if (/\/(services?|solutions?|treatments?|practice-areas?)\//.test(p)) return "service";
    // "durham-nc" is a location; "hardwood-raleigh-nc" (more words before the state) is a service in a city
    if (new RegExp("^[a-z]+-(" + STATES + ")$").test(last)) return "location";
    if (/post/.test(sm) || /\/(blog|news|articles?|insights|resources|guides?|posts?)\/./.test(p) || /\/20\d\d\/\d\d\//.test(p) || /^(how|what|why|when|which|best|top|guide|tips)-/.test(last)) return "blog";
    if (/\/(lp|landing|offers?|promo)\//.test(p) || last.split("-").length >= 6) return "landing";
    if (/\/(services?|solutions?|what-we-do|treatments?|practice-areas?)\//.test(p) || s.length >= 2) return "service";
    return "other";
  }
  // Every candidate page, de-duplicated, with its group; the homepage first.
  function candidates(home, links, sitemap) {
    const out = new Map(), add = (u, o) => {
      let x; try { x = new URL(u, home); } catch (e) { return; }
      if (x.host.replace(/^www\./, "") !== new URL(home).host.replace(/^www\./, "") || SKIP.test(x.pathname + x.search)) return;
      x.hash = ""; const k = x.href.replace(/\/$/, "");
      const cur = out.get(k);
      if (cur) { if (o.nav) cur.nav = true; if (o.text && !cur.text) cur.text = o.text; return; }
      out.set(k, { url: x.href, text: String(o.text || "").slice(0, 80), nav: !!o.nav, src: o.src || "", cat: classify(x.href, o.src) });
    };
    add(home, { text: "Homepage" });
    for (const l of links || []) add(l.url, { text: l.text, nav: l.nav, src: "home" });
    for (const l of sitemap || []) add(l.url, { src: l.src });
    return [...out.values()];
  }
  // One page per group (the homepage, then pages in the menu, then the shortest address).
  function recommend(pages) {
    const by = {};
    for (const p of pages) (by[p.cat] = by[p.cat] || []).push(p);
    const pick = {};
    for (const [k, list] of Object.entries(by)) {
      if (k === "other") continue;
      pick[k] = list.slice().sort((a, b) => (b.nav - a.nav) || (segs(a.url).length - segs(b.url).length) || (a.url.length - b.url.length))[0].url;
    }
    return pick;
  }
  // The AI's view: a short numbered list; it answers with numbers only, so it can't invent an address.
  function aiPrompt(pages) {
    const list = pages.slice(0, 150).map((p, i) => i + ". " + p.url.replace(/^https?:\/\/[^/]+/, "") + (p.text ? " (" + p.text + ")" : "") + " [" + p.cat + "]").join("\n");
    return "These are pages of one website, each with a guessed group in [brackets]. Groups: " + CATS.map((c) => c[0]).join(", ") + ".\n"
      + "1) Fix any wrong group. 2) For each group pick the ONE page that best represents that page template (a typical page of the group, not an odd one).\n"
      + "Answer with JSON only: {\"moves\": {\"<number>\": \"<group>\"}, \"picks\": {\"<group>\": <number>}}. Use only numbers from the list.\n\n" + list;
  }
  function aiApply(pages, text) {
    const m = String(text || "").match(/\{[\s\S]*\}/);
    if (!m) return null;
    let j; try { j = JSON.parse(m[0]); } catch (e) { return null; }
    const ok = new Set(CATS.map((c) => c[0])), max = Math.min(pages.length, 150);
    const at = (n) => (Number.isInteger(Number(n)) && Number(n) >= 0 && Number(n) < max ? pages[Number(n)] : null);
    for (const [n, cat] of Object.entries((j && j.moves) || {})) { const p = at(n); if (p && ok.has(cat) && p.cat !== "home") p.cat = cat; }
    const picks = {};
    for (const [cat, n] of Object.entries((j && j.picks) || {})) { const p = at(n); if (p && ok.has(cat) && p.cat === cat) picks[cat] = p.url; }
    return picks;
  }

  // ---- In the page: its sections and what each shows (run by the debugger in every view) ----
  function locate() {
    const vw = document.documentElement.clientWidth, vh = innerHeight;
    const R = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) }; };
    const root = document.querySelector('[data-elementor-type="wp-page"],[data-elementor-type="single-page"],[data-elementor-type="single-post"],[data-elementor-type="wp-post"],[data-elementor-type="product"],main,#main,#content,[role="main"]') || document.body;
    const SEC = 'section,.e-con.e-parent,.elementor-top-section,.elementor-section:not(.elementor-inner-section),.wp-block-group,.wp-block-cover';
    const h2s = (el) => el.querySelectorAll("h1,h2").length;
    // A heading's section: the outermost section-like block around it that doesn't hold other big sections too.
    const sectionOf = (h) => {
      const ups = []; for (let e = h.parentElement; e && e !== root && root.contains(e); e = e.parentElement) if (e.matches(SEC)) ups.push(e);
      for (let i = ups.length - 1; i >= 0; i--) if (h2s(ups[i]) <= 1 || i === 0) return ups[i];
      let e = h; while (e.parentElement && e.parentElement !== root && root.contains(e.parentElement) && h2s(e.parentElement) <= 1) e = e.parentElement;
      return e === h ? h.parentElement : e;
    };
    const opOf = (el, stop) => { let o = 1; for (let e = el; e && e !== stop; e = e.parentElement) { const c = getComputedStyle(e); if (c.display === "none" || c.visibility === "hidden") return 0; o *= Number(c.opacity); } return o; };
    const LAZY = "[data-src],[data-lazy-src],[data-lzl-src],[data-lazyloaded],[data-srcset],[data-lazy-srcset],.lazyload,.lazy,.lzl";
    const html = document.documentElement.outerHTML;
    const plugin = /seraph[-_]accel|data-lzl-|o\/js-lzl/.test(html) ? "Seraphinite Accelerator" : /rocket-lazyload|data-rocket-|rocketlazyloadscript/.test(html) ? "WP Rocket"
      : /data-lazyloaded|litespeed/i.test(html) ? "LiteSpeed Cache" : /perfmatters/.test(html) ? "Perfmatters" : /smush/i.test(html) ? "Smush" : /lazysizes|class="[^"]*\blazyload\b/.test(html) ? "a lazy-load script" : "";
    const noscriptHide = [...document.querySelectorAll("noscript")].some((n) => /display\s*:\s*none/i.test(n.textContent || ""));
    const noscriptRule = (() => { for (const n of document.querySelectorAll("noscript")) { const m = (n.textContent || "").match(/[^{}<>]*\{[^}]*display\s*:\s*none[^}]*\}/i); if (m) return m[0].trim().slice(0, 120); } return ""; })();
    const opacityRule = (() => { for (const st of document.querySelectorAll("style")) { const m = (st.textContent || "").match(/[^{}]*\.lzl[^{}]*\{[^}]*opacity\s*:\s*0?\.0\d[^}]*\}/); if (m) return m[0].trim().slice(0, 120); } return ""; })();
    const delayJs = /type=["'](o\/js-lzl|rocketlazyloadscript|litespeed\/javascript)["']|data-pmdelayedscript/.test(html);
    const seen = new Set(), out = [];
    for (const h of document.querySelectorAll("h1,h2,h3")) {
      if (!root.contains(h) || h.closest("header,footer,nav,aside,[role=dialog]")) continue;
      const s = sectionOf(h);
      if (!s || seen.has(s)) continue;
      seen.add(s);
      if (out.length >= 40) break;
      const r = R(s), op = opOf(s, document.documentElement);
      const texts = [...s.querySelectorAll("h1,h2,h3,h4,h5,h6,p,li,a,span,td,blockquote")].filter((e) => !e.children.length && (e.textContent || "").trim().length > 2);
      let vis = 0, chars = 0, all = 0;
      for (const e of texts) { const n = e.textContent.trim().length; all += n; const b = e.getBoundingClientRect(); if (b.height > 0 && op > 0 && opOf(e, s) * op >= 0.5) { vis++; chars += n; } }
      const imgs = [...s.querySelectorAll("img")].filter((i) => i.matches(LAZY) || i.closest(".lzl") || Number(i.getAttribute("width") || 99) >= 40);
      const shown = imgs.filter((i) => { const b = i.getBoundingClientRect(); return i.complete && i.naturalWidth > 2 && b.width > 30 && b.height > 30 && !/^data:image\/(svg|gif)/.test(i.currentSrc || i.src) && opOf(i, s) * op >= 0.5; });
      const bg = [...s.querySelectorAll("[data-lzl-bg],[data-bg],[data-background],[data-lazy-background],[data-back]")];
      const maps = s.querySelectorAll('iframe[src*="google.com/maps"],iframe[data-src*="maps"],iframe[data-lzl-src*="maps"],iframe[src*="maps.google"]').length;
      const loader = [...s.querySelectorAll('[class*="loader"],[class*="spinner"],[class*="loading"]')].some((e) => { const b = e.getBoundingClientRect(); return b.width > 10 && b.height > 10 && opOf(e, s) * op > 0.3; });
      const collapsed = [...s.querySelectorAll("div,p,section")].filter((e) => (e.textContent || "").trim().length > 150 && e.scrollHeight > e.clientHeight + 30 && e.clientHeight > 0 && /hidden|clip/.test(getComputedStyle(e).overflowY)).length;
      out.push({ key: h.textContent.replace(/\s+/g, " ").trim().slice(0, 100), tag: h.tagName.toLowerCase(), ...r, op: Math.round(op * 100) / 100,
        textEls: texts.length, visEls: vis, chars, allChars: all, imgs: imgs.length, imgsShown: shown.length, lazyImgs: imgs.filter((i) => i.matches(LAZY) || i.closest(".lzl")).length,
        bgLazy: bg.length, bgPending: bg.filter((e) => getComputedStyle(e).backgroundImage === "none").length, maps, loader, collapsed,
        sel: s.getAttribute("data-id") ? ".elementor-element-" + s.getAttribute("data-id") : s.id ? "#" + s.id : "",
        h1: h.tagName === "H1" || !!s.querySelector("h1"),
        tel: ((s.querySelector('a[href^="tel:"]') || {}).textContent || "").replace(/\s+/g, " ").trim().slice(0, 30),
        widget: (() => { const c = s.innerHTML; return /trustindex|ti-widget/i.test(c) ? "Trustindex" : /elfsight|eapps-google-reviews/i.test(c) ? "Elfsight" : /\b(grw|rplg|wp-gr)[-_]/i.test(c) ? "Google Reviews" : /sbr[-_]|sb-reviews/i.test(c) ? "Smash Balloon Reviews" : /reviews-widget|google-reviews|wpreviews|brb[-_]/i.test(c) ? "a reviews widget" : ""; })(),
        bgSelf: s.matches(".lzl,[data-lzl-bg],[data-bg],[data-background],[data-lazy-background]"),
        bgInner: s.querySelectorAll("[data-lzl-bg],[data-bg],[data-background],[data-lazy-background]").length,
        phImgs: [...s.querySelectorAll("img")].filter((i) => /^data:/.test(i.getAttribute("src") || "") || i.hasAttribute("data-lzl-src") || i.hasAttribute("data-lazy-src") || (i.hasAttribute("data-src") && !i.getAttribute("src"))).length,
        lightText: (() => { const m = (getComputedStyle(h).color.match(/[\d.]+/g) || []).map(Number); return m.length >= 3 && 0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2] > 200; })(),
        pics: [...s.querySelectorAll("img")].map((im, n) => ({ n, b: im.getBoundingClientRect() })).filter((o) => o.b.width >= 120 && o.b.height >= 80).slice(0, 8)
          .map((o) => ({ n: o.n, x: Math.round(o.b.left + scrollX - r.x), y: Math.round(o.b.top + scrollY - r.y), w: Math.round(o.b.width), h: Math.round(o.b.height) })),
        hb: (() => { const b = h.getBoundingClientRect(); return { x: Math.round(b.left + scrollX - r.x), y: Math.round(b.top + scrollY - r.y), w: Math.round(b.width), h: Math.round(b.height) }; })(),
        lzl: !!(s.closest(".lzl") || s.querySelector(".lzl,[data-lzl-src],[data-lzl-bg]")), anim: !!(s.matches('.elementor-invisible,[data-settings*="animation"]') || s.querySelector('.elementor-invisible,[data-settings*="_animation"],[data-settings*="animation"]')) });
    }
    const top = Math.max(0, ...[...document.querySelectorAll('header,[data-elementor-type="header"],#masthead,.site-header')].map((e) => { const b = e.getBoundingClientRect(); return b.height > 0 && b.height < 600 && b.top + scrollY < 200 ? Math.round(b.bottom + scrollY) : 0; }));
    return { url: location.href, title: document.title, vw, vh, top, docH: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0), plugin, noscriptHide, noscriptRule, opacityRule, delayJs, sections: out.sort((a, b) => a.y - b.y) };
  }
  const LOCATE_JS = "(" + locate.toString() + ")()";

  // ---- The issues: each section compared across the three views ----
  // What a section is, in a few words, for the cause and fix (from its own facts, never a fixed sentence).
  const quote = (t) => "\u201c" + String(t || "").slice(0, 70) + "\u201d";
  const kindOf = (s, i) => s.h1 ? "the page's H1 " + quote(s.key) + " and the intro under it" + (i === 0 ? " (the first thing on the page)" : "")
    : s.widget || /review|testimonial|\bsay\b|rating/i.test(s.key) ? "the reviews section " + quote(s.key) + (s.widget ? " (drawn by " + s.widget + ")" : "")
    : s.tel ? "the call-to-action " + quote(s.key) + " with the phone number " + s.tel
    : s.maps ? "the map section " + quote(s.key) : "the section " + quote(s.key);
  const counts = (v) => !v || v.h <= 2 ? "nothing" : v.visEls + " of " + v.textEls + " text items" + (v.imgs ? " and " + v.imgsShown + " of " + v.imgs + " images" : "");
  const where = (s) => s.sel ? " (selector " + s.sel + ")" : "";
  const CAUSE = {
    anim: (P, G, s, gs, f, i) => ["Google's render catches " + kindOf(s, i) + " " + (gs && gs.op < 0.6 ? "faded to about " + Math.round(gs.op * 100) + "%" : "with only " + counts(gs) + " showing") + ": an entrance animation (Elementor Motion Effects) starts it hidden and only finishes when it scrolls into view, and Google's render does not scroll.",
      "Remove the entrance animation from this section" + where(s) + " (Advanced › Motion Effects › Entrance Animation: None)."],
    map: (P, G, s, gs, f, i) => ["The map in " + kindOf(s, i) + " is an embed that needs JavaScript" + (f && f.h > 2 ? "" : ", and with JavaScript off the section is missing") + ".", "Use native lazy loading for the images; optionally a static map image linking to Google Maps. Make sure the LocalBusiness schema carries the address and geo."],
    readmore: (P, G, s, gs, f, i) => ["A read-more script collapses the text of " + kindOf(s, i) + (G.delayJs ? " and " + P + " delays the scripts" : "") + ", so Google's render shows it cut off. The full text is still in the page HTML.",
      "Show the text in this section" + where(s) + " without a collapse, or exclude the read-more script (and jQuery) from script delay."],
    jsbuilt: (P, G, s, gs, f, i) => [kindOf(s, i).replace(/^t/, "T") + " holds only its heading" + (s.loader || (gs && gs.loader) ? " and a loading icon" : "") + " in every view: a script fills the items after the page loads, so neither Google nor other crawlers see them.",
      "Output the items (name, image, link) of this section" + where(s) + " in the page HTML, for example with an Elementor Loop Grid or a server-side query."],
    overflow: (P, G, s, g) => ["In Google's render the first section is drawn about " + (g ? g.h.toLocaleString() : "several thousand") + " px tall, so the H1 and intro are pushed far below the first screen. The block has no fixed height until delayed CSS or scripts run.",
      "Give the hero image" + where(s) + " explicit width and height and object-fit: cover in the critical CSS, so it can't grow before the scripts run."],
  };
  const SEV = { High: 3, Medium: 2, Low: 1 };
  const pct = (x) => Math.round(x * 100);
  // What a view shows. The JavaScript ON view is the visitor's page: it is described, never judged (slides a carousel
  // keeps to the side are by design). The other views are compared with it.
  function onText(s) {
    if (!s || s.h <= 2) return "Not drawn.";
    const p = [(s.visEls > 1 ? (s.imgsShown ? "Heading, text" : "Heading and text") : "Heading") + (s.imgsShown ? " and " + s.imgsShown + (s.imgsShown === 1 ? " image" : " images") : "") + " show."];
    if (s.loader) p.push("A loading icon is showing.");
    if (s.maps) p.push("Has a map.");
    return p.join(" ");
  }
  function cmpText(v, base) {
    if (!v || v.h <= 2) return "Missing: the section isn't drawn.";
    const p = [], r = v.visEls / Math.max(1, base ? base.visEls : v.visEls);
    p.push(v.op < 0.5 ? "Faded (about " + pct(v.op) + "% visible)." : r >= 0.85 ? "Text shows as for a visitor." : v.visEls === 0 ? "No text shows." : "Only " + v.visEls + " of the " + (base ? base.visEls : v.textEls) + " text items a visitor sees show.");
    if (base && base.imgsShown) p.push(v.imgsShown >= base.imgsShown ? "Images show." : v.imgsShown ? v.imgsShown + " of the " + base.imgsShown + " images a visitor sees show." : "No images show.");
    if (v.loader && !(base && base.loader)) p.push("A loading icon is showing.");
    if (v.collapsed && !(base && base.collapsed)) p.push("Text is collapsed (read more).");
    return p.join(" ");
  }
  // gp: where the section is in Google's own screenshot, and how much of it is blank there and for a visitor.
  const gBlank = (gp) => !!gp && gp.state === "ok" && gp.blank > 0.45 && gp.blank - gp.onBlank > 0.3;
  const gPics = (gp) => (gp && gp.state === "ok" && gp.pics) || [];
  const gLow = (gp) => !!(gp && gp.state === "ok" && gp.lowContrast);
  const gAny = (gp) => gBlank(gp) || gPics(gp).length > 0 || gLow(gp);
  // gp.pics: photos that are a flat area in Google's screenshot (white = washed out, else a solid block of colour).
  function picText(gp) {
    const p = gPics(gp), all = gp.picsAll || p.length, white = p.filter((x) => x.white).length;
    const what = white === p.length ? "washed out (almost white)" : white ? "washed out or a flat block of colour" : "a flat block of colour";
    return (all === 1 ? "The photo is " : p.length === all ? "The " + all + " photos are " : p.length + " of the " + all + " photos are ") + what + " where a visitor sees " + (all === 1 ? "it" : "them") + ".";
  }
  function shotText(gp) {
    if (!gp || gp.state === "none") return "Not found in Google's screenshot.";
    if (gp.state === "below") return "Below where Google's screenshot stops.";
    const p = [];
    if (gLow(gp)) p.push("The section shows, but its white heading sits on a light background and is hard to read.");
    if (gPics(gp).length) p.push(picText(gp) + (gLow(gp) ? "" : " Text shows."));
    if (!p.length && gBlank(gp)) p.push("Most of the section (about " + pct(gp.blank) + "%) is blank where a visitor sees content.");
    return p.join(" ") || "The section shows.";
  }
  const viewText = (s, base) => (base ? cmpText(s, base) : onText(s));
  const match = (list, s, i) => (list || []).find((x) => x.key === s.key && x.tag === s.tag) || null;
  // Cause and fix from this section's own markup: what is lazy (its container's background, a block's background,
  // its images, or a script-drawn widget), what Google's screenshot shows, and what the page's rules do with JavaScript off.
  function lazyText(P, G, s, mk, gp, gs, f, i, gBad, offHidden) {
    const ser = /Seraphinite/.test(P), one = mk.phImgs === 1, lazy = mk.bgSelf || mk.bgInner > 0 || mk.phImgs > 0;
    const why = [], fix = [];
    if (gp && gp.state === "ok" && gBad && (gLow(gp) || gPics(gp).length)) why.push("In Google's own screenshot of " + (s.widget ? "the reviews section" : "the section") + " \u201c" + s.key + "\u201d: " + [gLow(gp) ? "the white heading sits on a light background and is hard to read, because the background image behind it hadn't loaded" : "", gPics(gp).length ? picText(gp).replace(/^./, (c) => c.toLowerCase()).replace(/\.$/, "") + (mk.phImgs ? ", because " + (gPics(gp).length === 1 ? "it was" : "they were") + " still the lazy-load placeholder" : "") : ""].filter(Boolean).join("; ") + ".");
    else if (gp && gp.state === "ok") why.push(gBad ? "In Google's own screenshot most of " + kindOf(s, i) + " (about " + pct(gp.blank) + "%) is blank where a visitor sees content" + (mk.bgSelf && s.lightText ? ": its text is white and the background it sits on hadn't loaded" : !mk.bgSelf && mk.phImgs ? (one ? ": the photo was still a placeholder" : ": the photos were still placeholders") : "") + "." : "Google's own screenshot shows this section.");
    else if (gp && gp.state === "below") why.push("This section is below where Google's screenshot stops, so Google's view of it can't be checked there.");
    else if (gp) why.push("This section couldn't be found in Google's screenshot.");
    else why.push(gBad ? "In a Google-style render here (one tall window, no scrolling, like Google's renderer) " + (gs && gs.h > 2 ? "only " + counts(gs) + " show" : "it isn't drawn") + ", against " + counts(s) + " for a visitor." : "A Google-style render here (one tall window, no scrolling) shows it.");
    if (mk.bgSelf) why.push("The section's own container has its background image lazy loaded by " + P + (ser ? " (class 'lzl', attribute data-lzl-bg)" : "") + ".");
    else if (mk.bgInner) why.push((mk.bgInner === 1 ? "A block inside it has" : mk.bgInner + " blocks inside it have") + " a background image lazy loaded by " + P + (ser ? " (data-lzl-bg)" : "") + ".");
    if (mk.phImgs && ((gBad && (!gp || gPics(gp).length > 0 || gBlank(gp))) || !(mk.bgSelf || mk.bgInner))) why.push((one ? "Its image is" : "Its " + mk.phImgs + " images are") + " lazy loaded by " + P + ": src holds a blank placeholder and a script swaps in the real file" + (G.opRule ? ", and the page's style \u2018" + G.opRule + "\u2019 keeps " + (one ? "it" : "them") + " almost invisible until then" : "") + ".");
    if (!lazy && mk.lzl) why.push("It is marked as a " + P + " lazy block, drawn only when a script runs.");
    else if (!lazy) why.push(s.widget ? "Its content is drawn by " + s.widget + "'s script." : "Only a script adds this content to the page.");
    if (offHidden) why.push(G.nsRule && (mk.bgSelf || mk.bgInner || mk.lzl) ? "With JavaScript off, the noscript rule \u2018" + G.nsRule + "\u2019 hides every element with that class, so " + (mk.bgSelf ? "the whole section goes" + (s.h1 ? ", H1 included" : "") : "the block goes") + "; crawlers that don't run JavaScript (many AI and SEO crawlers) don't see it." : "With JavaScript off " + (!f || f.h <= 2 ? "the section is missing" : "only " + counts(f) + " show") + ", so crawlers that don't run JavaScript (many AI and SEO crawlers) miss it.");
    if (mk.bgSelf) fix.push("Exclude this container" + where(s) + " from " + P + "'s background lazy loading" + (s.h1 || i === 0 ? "; it is at the top of the page and shouldn't be lazy loaded at all" : "") + (s.lightText ? ", and give it a dark fallback background colour so the white text stays readable if the image is late" : "") + ".");
    else if (mk.bgInner) fix.push("Exclude the block with the lazy background in this section" + where(s) + " from " + P + "'s background lazy loading and give it a fallback background colour.");
    if (mk.phImgs && ((gBad && (!gp || gPics(gp).length > 0 || gBlank(gp))) || !(mk.bgSelf || mk.bgInner))) fix.push("Exclude " + (one ? "this image" : "these images") + " from " + P + "'s image lazy loading (or use the browser's own loading=\"lazy\" with the real file in src).");
    if (!lazy && mk.lzl) fix.push("Exclude this section" + where(s) + " from " + P + "'s lazy loading.");
    else if (!lazy) fix.push(s.widget ? "Output " + s.widget + "'s content in the page HTML (its HTML or server-side option if it has one), or add two or three review quotes as plain text." : "Put this section's content" + where(s) + " in the page HTML so it doesn't depend on a script.");
    else if (s.widget && offHidden) fix.push("The review texts come from " + s.widget + "'s script, so also put two or three quotes in the section as plain text.");
    return [why.join(" "), fix.join(" ")];
  }
  // views: { on, off, g } from locate(); requested: the address asked for; gpix (when Google's own screenshot was
  // taken): per section key, where it is in that screenshot { state: ok | below | none, blank, onBlank }.
  function findIssues(views, requested, gpix) {
    const { on, off, g } = views;
    const G = { noscriptHide: !!((off && off.noscriptHide) || (on && on.noscriptHide)), delayJs: !!(on && on.delayJs), nsRule: (off && off.noscriptRule) || (on && on.noscriptRule) || "", opRule: (off && off.opacityRule) || (on && on.opacityRule) || "" };
    const P = (on && on.plugin) || (off && off.plugin) || "the lazy-load script";
    const out = [];
    (on ? on.sections : []).forEach((s, i) => {
      const f = match(off && off.sections, s, i), gs = match(g && g.sections, s, i), gp = gpix ? gpix[s.key] || { state: "none" } : null;
      const mk = f || s; // the raw markup (before any script) is what the JavaScript-off view reads
      const text = s.chars > 40 || s.textEls > 3, big = s.h > 30 && (s.chars > 20 || s.imgsShown > 0);
      const offHidden = big && (!f || f.h <= 2 || (f.chars < s.chars * 0.3 && f.imgsShown < Math.max(1, s.imgsShown * 0.5)));
      const gFaded = gs && gs.h > 2 && gs.textEls > 1 && (gs.op < 0.6 || gs.visEls / gs.textEls < 0.6) && (s.textEls ? s.visEls / s.textEls : 1) >= 0.8;
      const gHidden = big && (!gs || gs.h <= 2);
      const gImgs = gs && gs.lazyImgs > 0 && s.imgsShown - gs.imgsShown >= Math.max(1, Math.ceil(s.imgsShown * 0.3));
      const gLess = gs && gs.h > 2 && s.chars > 60 && gs.chars < s.chars * 0.5;
      // Google's own screenshot decides when there is one; the Google-style render here only when there isn't.
      const gBad = gp ? big && gAny(gp) : !!(gFaded || gHidden || gImgs || gLess);
      const headOnly = s.chars <= s.key.length + 60 && s.h > 100 && s.imgsShown === 0 && (!f || f.chars <= f.key.length + 60) && (!gs || gs.chars <= gs.key.length + 60);
      const loader = s.loader || (f && f.loader) || (gs && gs.loader);
      const jsBuilt = loader && (headOnly || offHidden || (gs && gs.chars < s.chars * 0.5));
      const empty = headOnly && s.textEls <= 2 && s.h > 200 && !s.lzl && !s.anim;
      const overflow = !gp && i === 0 && gs && gs.h > 2500 && gs.h > s.h * 2;
      const lazy = mk.bgSelf || mk.bgInner > 0 || mk.phImgs > 0 || mk.lzl;
      const imagesOnly = (!mk.bgSelf && !mk.bgInner && mk.phImgs > 0) || (!!gp && gPics(gp).length > 0 && !gLow(gp) && !gBlank(gp));
      let cause = "", sev = "", why = "", fix = "";
      if (jsBuilt) cause = "jsbuilt", sev = "High";
      else if (overflow) cause = "overflow", sev = "High";
      else if (gBad && (s.anim || (f && f.anim)) && !lazy) cause = "anim", sev = text ? "High" : "Medium";
      else if (gBad) { cause = imagesOnly ? "lazyimg" : "lazyhide"; sev = s.h1 ? "High" : "Medium"; [why, fix] = lazyText(P, G, s, mk, gp, gs, f, i, true, offHidden); }
      else if (offHidden) { cause = "nojs"; sev = s.h1 ? "High" : imagesOnly && !text ? "Low" : "Medium"; [why, fix] = lazyText(P, G, s, mk, gp, gs, f, i, false, true); }
      else if (empty) cause = "jsbuilt", sev = "High";
      else if (s.maps && offHidden) cause = "map", sev = "Low";
      else if (!gp && gs && gs.collapsed && !s.collapsed) cause = "readmore", sev = "Low";
      if (!cause) return;
      if (!why) [why, fix] = CAUSE[cause](P, G, s, gs, f, i);
      out.push({ key: s.key, title: s.key || "Section " + (i + 1), cause, sev, why, fix, gState: gp ? gp.state : "render",
        seen: { on: onText(s), off: cmpText(f, s), gb: gp ? shotText(gp) : "Google-style render here: " + cmpText(gs, s) }, box: { on: s, off: f, gb: gs } });
    });
    const notes = [];
    try {
      const a = new URL(requested), b = new URL(on.url);
      if (a.host === b.host && (a.pathname.replace(/\/$/, "") !== b.pathname.replace(/\/$/, "") || /[?&]ab=/.test(b.search))) notes.push("With JavaScript on, the page moves to " + b.pathname + b.search + " (a script such as an A/B test). Check that the script leaves Google's own testing tools on the page Google indexes.");
    } catch (e) {}
    return { issues: out.sort((x, y) => SEV[y.sev] - SEV[x.sev]), notes, plugin: (on && on.plugin) || "", rules: { noscript: G.nsRule, opacity: G.opRule } };
  }
  // Rows of a grey picture that are flat (no detail): how much of a crop is blank.
  function blankRows(gray, w, h) {
    if (!h) return 0;
    let n = 0;
    for (let y = 0; y < h; y++) { let m = 0; for (let x = 0; x < w; x++) m += gray[y * w + x]; m /= w; let v = 0; for (let x = 0; x < w; x++) { const d = gray[y * w + x] - m; v += d * d; } if (v / w < 25) n++; }
    return n / h;
  }

  // sig: a grey picture squeezed to bands: for each row, the mean of each band of columns. Both pictures are the
  // same width. Returns where the template's rows match the image best, or null when the match is weak or the
  // best place isn't clearly better than any other (then the caller uses the Google-style render instead).
  function rowSig(gray, w, h, bands) {
    const bw = w / bands, out = new Float32Array(h * bands);
    for (let y = 0; y < h; y++) for (let b = 0; b < bands; b++) {
      let t = 0, n = 0; for (let x = Math.floor(b * bw); x < Math.floor((b + 1) * bw); x++) { t += gray[y * w + x]; n++; }
      out[y * bands + b] = n ? t / n : 0;
    }
    return out;
  }
  function findInShot(tpl, tplH, img, imgH, bands, lo, hi) {
    const n = tplH * bands, near = lo != null;
    if (tplH < 8 || imgH < tplH) return null;
    let m = 0; for (let i = 0; i < n; i++) m += tpl[i]; m /= n;
    let tv = 0; const tc = new Float32Array(n); for (let i = 0; i < n; i++) { tc[i] = tpl[i] - m; tv += tc[i] * tc[i]; }
    if (tv / n < 30) return null; // a near-blank section has nothing to match on
    const score = new Float32Array(imgH - tplH + 1).fill(-1), y0 = near ? Math.max(0, Math.floor(lo)) : 0, y1 = near ? Math.min(imgH - tplH, Math.ceil(hi)) : imgH - tplH;
    if (y1 < y0) return null;
    for (let y = y0; y <= y1; y++) {
      const o = y * bands; let im = 0; for (let i = 0; i < n; i++) im += img[o + i]; im /= n;
      let c = 0, iv = 0; for (let i = 0; i < n; i++) { const d = img[o + i] - im; c += d * tc[i]; iv += d * d; }
      score[y] = iv > 0 ? c / Math.sqrt(iv * tv) : 0;
    }
    let best = y0; for (let y = y0 + 1; y <= y1; y++) if (score[y] > score[best]) best = y;
    let other = -1; for (let y = y0; y <= y1; y++) if (Math.abs(y - best) > Math.max(6, tplH / 2) && score[y] > other) other = score[y];
    if (score[best] < 0.6 || score[best] - other < (near ? 0.05 : 0.1)) return null;
    return { y: best, score: Math.round(score[best] * 100) / 100, other: Math.round(other * 100) / 100 };
  }

  g.PcmRender = { CATS, classify, candidates, recommend, aiPrompt, aiApply, locate, LOCATE_JS, findIssues, viewText, onText, cmpText, shotText, picText, blankRows, rowSig, findInShot, SEV };
})();
