// Initial Technical Checklist (Site monitor › Export report): 14 technical SEO checks on one
// site, the same rules and wording as the team's earlier checklist tool. Plain web requests
// from the background (no sign-in); PageSpeed and Core Web Vitals through the PageSpeed key(s);
// the two Search Console checks through the team hub's data hubs (opts.gsc).
// Each result: { status: "Pass" | "Fail", remarks, links, recommendation }.

export const TECH_CHECKS = ["HTTPS Secure?", "Consistent Redirection of the main http versions", "Trailing slash consistency?",
  "Canonical version properly set?", "Robots.txt file present and optimized?", "Sitemap.xml present, updated, and submitted?",
  "Page Speed", "CWV status", "URLs in Sitemap", "Correct Schema Present", "Correct Canonical Tags", "Responsive",
  "Check for Low Value Pages", "HTML Sitemap Present & Optimized"];

const r = (status, remarks, links, recommendation) => ({ status, remarks: remarks || "", links: links || "", recommendation: recommendation || "" });
const errText = (e) => String((e && e.message) || e).slice(0, 100);
export const normUrl = (u) => (/^https?:\/\//i.test(u) ? u : "https://" + u);
const hostOf = (u) => { try { return new URL(normUrl(u)).host; } catch (e) { return ""; } };
const bare = (h) => h.replace(/^www\./, "");

// One page, cached for the run. { status, url (after redirects), text }.
function fetcher(timeoutMs) {
  const cache = new Map();
  return (url, keep) => {
    if (keep !== false && cache.has(url)) return cache.get(url);
    const p = (async () => {
      const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeoutMs || 15000);
      try {
        const res = await fetch(url, { redirect: "follow", cache: "no-store", credentials: "omit", signal: ctl.signal });
        const text = (await res.text()).slice(0, 4000000);
        return { status: res.status, url: res.url || url, text };
      } finally { clearTimeout(t); }
    })();
    if (keep !== false) cache.set(url, p);
    return p;
  };
}
const attr = (tag, name) => { const m = tag.match(new RegExp("\\b" + name + "\\s*=\\s*(\"([^\"]*)\"|'([^']*)'|([^\\s>]+))", "i")); return m ? (m[2] ?? m[3] ?? m[4] ?? "") : null; };
const tags = (html, name) => html.match(new RegExp("<" + name + "\\b[^>]*>", "gi")) || [];
export function internalLinks(html, base, count) {
  const host = hostOf(base), out = [];
  for (const a of tags(html, "a")) {
    const href = attr(a, "href");
    if (!href || /^(#|javascript:|mailto:|tel:)/i.test(href)) continue;
    let u; try { u = new URL(href, base); } catch (e) { continue; }
    if (u.host !== host || !u.pathname || u.pathname === "/" || /\.(jpe?g|pdf|png|webp|gif|svg)$/i.test(u.pathname)) continue;
    u.hash = "";
    if (!out.includes(u.href)) out.push(u.href);
    if (out.length >= count) break;
  }
  return out;
}
const lastPart = (u) => { const p = String(u).split("?")[0].split("#")[0].replace(/\/+$/, ""); const s = p.split("/").pop(); return /^https?:$/.test(s) || !s || p.split("/").length <= 3 ? "Home" : s; };

export async function runTechChecks(url, opts = {}) {
  url = normUrl(url);
  const get = fetcher(opts.timeoutMs);
  const host = hostOf(url), dom = bare(host), base = new URL(url).origin;
  const home = await get(url).catch(() => null);
  const html = home ? home.text : "";
  const links = home ? internalLinks(html, home.url, 3) : [];
  const out = {};
  const run = async (name, fn) => { try { out[name] = await fn(); } catch (e) { out[name] = r("Fail", "Error: " + errText(e), url, "Check manually"); } };

  await run("HTTPS Secure?", async () => {
    if (!home) return r("Fail", "Couldn't open the site over HTTPS (certificate or connection problem)", url, "Fix SSL certificate issues (expired, self-signed, or invalid certificate)");
    return home.url.startsWith("https://")
      ? r("Pass", "Site uses HTTPS with valid SSL certificate", home.url, "Maintain SSL certificate renewal and monitor expiration dates")
      : r("Fail", "Site not using HTTPS or redirects to HTTP", home.url, "Install SSL certificate and implement 301 redirects from HTTP to HTTPS");
  });
  await run("Consistent Redirection of the main http versions", async () => {
    const vars = ["http://" + dom, "https://" + dom, "http://www." + dom, "https://www." + dom];
    const finals = {};
    for (const v of vars) finals[v] = await get(v).then((x) => x.url).catch((e) => "Error: " + errText(e).slice(0, 50));
    const uniq = [...new Set(Object.values(finals).filter((v) => !v.startsWith("Error")))];
    return uniq.length === 1
      ? r("Pass", "All variations consistently redirect to: " + uniq[0], uniq[0], "Maintain consistent redirection rules in .htaccess or server config")
      : r("Fail", "Inconsistent redirections detected:\n" + vars.map((v) => v + " → " + finals[v]).join("\n"), vars.join(", "), "Implement 301 redirects to ensure all variations point to one canonical URL (preferably HTTPS with or without www)");
  });
  await run("Trailing slash consistency?", async () => {
    for (const u of [url].concat(links.slice(0, 1))) {
      const clean = u.replace(/\/+$/, "");
      const a = await get(clean), b = await get(clean + "/");
      if (a.url !== b.url) return r("Fail", "Inconsistent trailing slash behavior detected", a.url + " vs " + b.url, "Ensure consistent trailing slash behavior across the site with 301 redirects");
    }
    return r("Pass", "Trailing slash consistency appears correct", url, "");
  });
  const canonical = async () => {
    const lines = [];
    for (const p of [url].concat(links.slice(0, 2))) {
      const page = await get(p);
      const tag = tags(page.text, "link").find((t) => /\brel\s*=\s*["']?canonical/i.test(t));
      const href = tag && attr(tag, "href");
      if (!href) { lines.push("✗ " + lastPart(p) + ": Missing"); continue; }
      // The same page, whatever the http/https, www, trailing slash or case (the earlier tool's
      // "one contains the other" passed a canonical pointing to the homepage on every page).
      const k = (x) => { try { const u = new URL(String(x).trim(), page.url); return (bare(u.host) + u.pathname).toLowerCase().replace(/\/+$/, ""); } catch (e) { return String(x); } };
      lines.push(k(p) === k(href) || k(page.url) === k(href) ? "✓ " + lastPart(p) + ": Self-ref" : "✗ " + lastPart(p) + ": Points to " + lastPart(href));
    }
    const ok = lines.every((l) => l.startsWith("✓"));
    return r(ok ? "Pass" : "Fail", lines.join("\n"), url, ok ? "" : "Ensure all internal pages have self-referencing canonical tags");
  };
  await run("Canonical version properly set?", canonical);
  out["Correct Canonical Tags"] = out["Canonical version properly set?"]; // same check
  let robots = null;
  await run("Robots.txt file present and optimized?", async () => {
    const ru = base + "/robots.txt";
    robots = await get(ru).catch(() => null);
    if (!robots || robots.status !== 200) return r("Fail", "robots.txt is MISSING", ru, "Create robots.txt");
    const t = robots.text.toLowerCase();
    if (!(t.includes("user-agent:") && (t.includes("disallow:") || t.includes("allow:")))) return r("Fail", "No valid directives found in robots.txt", ru, "Add proper User-agent and Allow/Disallow directives");
    return r("Pass", "robots.txt exists but may need to update after GSC task", ru, t.includes("sitemap:") ? "" : "Consider declaring sitemap in robots.txt");
  });
  let sitemap = null;
  await run("Sitemap.xml present, updated, and submitted?", async () => {
    for (const p of ["/sitemap.xml", "/sitemap.xml/", "/site-map", "/site-map/", "/sitemap", "/sitemap/"]) {
      const x = await get(base + p).catch(() => null);
      if (x && x.status === 200 && /<urlset|<sitemapindex/i.test(x.text)) { sitemap = x; break; }
    }
    if (!sitemap && robots && robots.status === 200) {
      for (const line of robots.text.split(/\r?\n/)) {
        if (!/^sitemap:/i.test(line.trim())) continue;
        const x = await get(line.trim().slice(8).trim()).catch(() => null);
        if (x && x.status === 200) { sitemap = x; break; }
      }
    }
    if (!sitemap) return r("Fail", "Sitemap.xml NOT found at standard locations (/sitemap.xml, /site-map, /sitemap) or in robots.txt", base + "/sitemap.xml", "Create XML sitemap and specify it in robots.txt");
    const g = opts.gsc ? await opts.gsc().catch((e) => ({ error: errText(e) })) : null;
    if (!g || g.error || !g.site) return r("Pass", g && g.error ? "XML sitemap exists (GSC check failed: " + String(g.error).slice(0, 50) + ")" : "XML sitemap exists (GSC property not found to verify submission)", sitemap.url, g && g.error ? "Manually verify sitemap submission in GSC" : "Verify GSC access and property setup");
    if (!g.sitemaps.length) return r("Fail", "XML sitemap exists but no sitemaps submitted to GSC", sitemap.url, "Submit sitemap to GSC: " + g.site);
    const sub = g.sitemaps.some((s) => sitemap.url.includes(s) || s.includes(sitemap.url));
    return sub ? r("Pass", "XML sitemap exists and is submitted to GSC", sitemap.url, "")
      : r("Fail", "XML sitemap exists but NOT submitted to GSC. Found: " + sitemap.url, sitemap.url, "Submit sitemap to GSC: " + g.site);
  });
  // PageSpeed + CWV: one mobile run (the API's answer carries both).
  const psiLink = "https://pagespeed.web.dev/report?url=" + url;
  // Mobile (the pass / fail, as before) and desktop, side by side.
  const [psi, psiD] = opts.psi ? await Promise.all([opts.psi(url, "mobile").catch((e) => ({ error: errText(e) })), opts.psi(url, "desktop").catch((e) => ({ error: errText(e) }))]) : [{ error: "no key" }, { error: "no key" }];
  const score = (j) => (j && !j.error ? Math.round((((j.lighthouseResult || {}).categories || {}).performance || {}).score * 100) || 0 : null);
  await run("Page Speed", async () => {
    if (psi.error === "no key") return r("Fail", "PageSpeed Insights API key not configured", "https://developers.google.com/speed/docs/insights/v5/get-started", "Add a PageSpeed key (Site monitor › Tools › PageSpeed settings) to enable this check");
    if (psi.error) return r("Fail", "PageSpeed API error: " + psi.error, url, "Verify API key is valid and URL is accessible");
    const sc = score(psi), dk = score(psiD);
    return r(sc >= 50 ? "Pass" : "Fail", "PageSpeed Score (Mobile): " + sc + "/100\nPageSpeed Score (Desktop): " + (dk == null ? "not read (" + psiD.error + ")" : dk + "/100"), psiLink,
      sc >= 90 ? "Excellent performance! Maintain current optimization practices" : sc >= 50 ? "Good performance but room for improvement. Review PageSpeed Insights suggestions" : "Poor performance. Implement critical optimizations: compress images, minify CSS/JS, enable caching");
  });
  await run("CWV status", async () => {
    if (psi.error) return r("Fail", psi.error === "no key" ? "API key not configured" : "API error: " + psi.error, url, "");
    const le = psi.loadingExperience || {};
    if (le.overall_category) {
      const m = le.metrics || {}, pass = ["FAST", "AVERAGE"].includes(le.overall_category);
      const lcp = (m.LARGEST_CONTENTFUL_PAINT_MS || {}).percentile, cls = (m.CUMULATIVE_LAYOUT_SHIFT_SCORE || {}).percentile;
      return r(pass ? "Pass" : "Fail", "Field Data (" + le.overall_category + "): LCP=" + (lcp == null ? "N/A" : lcp / 1000 + "s") + ", CLS=" + (cls == null ? "N/A" : cls / 100), psiLink, pass ? "" : "Improve Real User Experience metrics");
    }
    const au = (psi.lighthouseResult || {}).audits || {}, lcpA = au["largest-contentful-paint"] || {}, clsA = au["cumulative-layout-shift"] || {};
    const pass = (Number(lcpA.numericValue) || 0) / 1000 < 3 && (Number(clsA.numericValue) || 0) < 0.2;
    return r(pass ? "Pass" : "Fail", "Lab Data: LCP=" + (lcpA.displayValue || "N/A") + ", CLS=" + (clsA.displayValue || "N/A"), psiLink, pass ? "" : "Optimize based on Lighthouse suggestions");
  });
  await run("URLs in Sitemap", async () => {
    const sm = await get(base + "/sitemap.xml").catch(() => null);
    if (!sm || sm.status !== 200) return r("Fail", "sitemap.xml not accessible", base + "/sitemap.xml", "Create and publish XML sitemap");
    const kids = (sm.text.match(/<sitemap\b[\s\S]*?<\/sitemap>/gi) || []).map((x) => ((x.match(/<loc>\s*([^<\s]+)\s*<\/loc>/i) || [])[1] || "").replace(/&amp;/g, "&")).filter(Boolean);
    if (kids.length) {
      let total = 0;
      for (const k of kids.slice(0, 5)) { const c = await get(k).catch(() => null); if (c) total += (c.text.match(/<url\b/gi) || []).length; }
      return total > 0 ? r("Pass", "Sitemap index with " + kids.length + " sitemaps. Estimated " + total + "+ URLs", sm.url, "Ensure all URLs in sitemap are indexable and up-to-date")
        : r("Pass", "Sitemap index found with " + kids.length + " child sitemaps", sm.url, "Verify child sitemaps contain valid URLs");
    }
    const n = (sm.text.match(/<url\b/gi) || []).length;
    return n > 0 ? r("Pass", "Sitemap contains " + n + " URLs", sm.url, "Ensure sitemap is updated regularly and submitted to Google Search Console")
      : r("Fail", "Sitemap found but contains no URLs", sm.url, "Generate sitemap with all indexable pages");
  });
  await run("Correct Schema Present", async () => {
    const blocks = [...html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
    const types = [];
    for (const b of blocks) {
      try {
        const d = JSON.parse(b);
        const add = (x) => { if (x && typeof x === "object") { const t = x["@type"]; if (t) [].concat(t).forEach((y) => types.push(String(y))); (x["@graph"] || []).forEach(add); } };
        [].concat(d).forEach(add);
      } catch (e) {}
    }
    const n = blocks.length;
    return r(n > 0 ? "Pass" : "Fail", "Found " + n + " JSON-LD script(s). Types: " + (types.length ? [...new Set(types)].join(", ") : "None"), "https://validator.schema.org/#url=" + url,
      n > 1 ? "Multiple JSON-LD scripts detected. Consider consolidating into a single script for better crawl efficiency." : n === 0 ? "No Schema.org detected. Implement relevant JSON-LD schema (Organization, LocalBusiness, etc.)" : "");
  });
  await run("Responsive", async () => {
    const tag = tags(html, "meta").find((t) => /\bname\s*=\s*["']?viewport/i.test(t));
    const c = tag ? attr(tag, "content") : "";
    if (!c) return r("Fail", "No viewport meta tag found", url, "Add viewport meta tag: <meta name='viewport' content='width=device-width, initial-scale=1'>");
    const good = /width=device-width/i.test(c) && /initial-scale=1/i.test(c);
    return good ? r("Pass", "Proper viewport meta tag found: " + c, "https://search.google.com/test/mobile-friendly?url=" + url, "Test on actual mobile devices and use Google Mobile-Friendly Test")
      : r("Pass", "Viewport meta tag found but may not be optimal: " + c, url, "Update viewport to: <meta name='viewport' content='width=device-width, initial-scale=1'>");
  });
  await run("Check for Low Value Pages", async () => {
    const g = opts.gsc ? await opts.gsc().catch((e) => ({ error: errText(e) })) : null;
    if (!g || !g.site) return r("Fail", g && g.error ? "Error querying GSC: " + g.error : "GSC Property NOT FOUND for this domain", url, g && g.error ? "Verify GSC access and API permissions" : "Add and verify property in Google Search Console");
    const link = "https://search.google.com/search-console/performance/search-analytics?resource_id=" + encodeURIComponent(g.site);
    if (g.error) return r("Fail", "Error querying GSC: " + g.error, url, "Verify GSC access and API permissions");
    if (g.low > 0) return r("Fail", "Found " + g.low + " low-value pages (" + (g.pages ? (g.low / g.pages * 100).toFixed(1) : "0.0") + "% of " + g.pages + " total pages) with ≤1 clicks and ≤10 impressions", link, "Review low-value pages for content quality, consolidation, or noindex consideration");
    return r("Pass", "No significant low-value pages found (analyzed " + g.pages + " pages)", link, "");
  });
  await run("HTML Sitemap Present & Optimized", async () => {
    const foot = (html.match(/<footer\b[\s\S]*?<\/footer>/i) || [""])[0];
    const cand = [];
    for (const a of foot.match(/<a\b[^>]*>[\s\S]*?<\/a>/gi) || []) {
      const href = attr(a, "href") || "";
      if (/sitemap|site-map/i.test(href) || /sitemap/i.test(a.replace(/<[^>]+>/g, ""))) { try { cand.push(new URL(href, base).href); } catch (e) {} }
    }
    for (const p of ["/sitemap", "/sitemap/", "/html-sitemap", "/html-sitemap/", "/site-map", "/site-map/"]) cand.push(base + p);
    for (const c of [...new Set(cand)]) {
      const x = await get(c).catch(() => null);
      if (x && x.status === 200 && /sitemap|site-map/i.test(x.text) && !/<urlset|<sitemapindex/i.test(x.text.slice(0, 2000))) return r("Pass", "HTML sitemap found at: " + x.url, x.url, "");
    }
    return r("Fail", "No HTML sitemap detected in footer or common paths", url, "Create an HTML sitemap for better UX and crawlability");
  });
  return out;
}

// Search Console property for a site, the earlier tool's order: exact URL, same host,
// sc-domain:, then any property naming the domain. props = the property list.
export function bestGscProperty(siteUrl, props) {
  const u = normUrl(siteUrl), clean = u.replace(/\/+$/, ""), host = hostOf(u).toLowerCase(), dom = bare(host);
  const list = (props || []).map(String);
  return list.find((p) => p.replace(/\/+$/, "") === clean)
    || list.find((p) => p.includes("://") && hostOf(p).toLowerCase() === host)
    || list.find((p) => p.toLowerCase() === "sc-domain:" + dom)
    || list.find((p) => bare(p.toLowerCase().replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/.*$/, "")) === dom) || "";
}
// Which Google account covers a site: the accounts list (Admin › Technical reports) first,
// then whichever account the data hubs say sees its Search Console property.
export function accountForSite(siteUrl, accounts, gscAcct, prop) {
  const dom = bare(hostOf(siteUrl).toLowerCase());
  const key = (d) => bare(String(d).toLowerCase().replace(/^sc-domain:/, "").replace(/^https?:\/\//, "").replace(/\/.*$/, ""));
  for (const a of accounts || []) if (a && a.email && (a.domains || []).some((d) => key(d) === dom)) return String(a.email).toLowerCase();
  return prop && gscAcct && gscAcct[prop] ? String(gscAcct[prop]).toLowerCase() : "";
}
