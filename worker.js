/**
 * SGV APP STORE - public store page (Cloudflare Worker, single file, no Wrangler / Node needed).
 * Paste this whole file into: Workers & Pages -> your Worker -> Edit code -> Deploy.
 *
 * Reads apps.json from the central repo (SGVPROJECTS/sgv-app-store, main) and renders:
 *   /                 store home: categories -> apps      (?c=<categoryId> filters one category, ?q=<text> searches name + description)
 *   /a/<appId>        one app: Install / Download per platform (Android, Windows, Portable)
 *   /d/<appId>/<plat> 302 redirect to that package on the app repo's GitHub release
 *   /healthz          plain "ok" (for a quick check)
 *
 * Optional settings (Worker -> Settings -> Variables): OWNER, REPO, BRANCH, PATH, STORE_NAME, GH_TOKEN (secret).
 * Only the current url/size/sha256/version/vname of a build is used; "history" is admin-only and ignored.
 */

const DEFAULTS = {
  OWNER: "SGVPROJECTS",
  REPO: "sgv-app-store",
  BRANCH: "main",
  PATH: "apps.json",
  STORE_NAME: "SGV App Store",
};

const PLATFORMS = [
  { id: "android", name: "Android" },
  { id: "windows", name: "Windows" },
  { id: "portable", name: "Portable" },
];

const FRESH_SECONDS = 60; // how long one apps.json copy is reused
let lastGood = null; // { data, at } - served if GitHub is down

/* ------------------------------------------------------------------ config */

function cfg(env) {
  const e = env || {};
  const pick = (k) => (typeof e[k] === "string" && e[k].trim() ? e[k].trim() : DEFAULTS[k]);
  return {
    owner: pick("OWNER"),
    repo: pick("REPO"),
    branch: pick("BRANCH"),
    path: pick("PATH"),
    storeName: pick("STORE_NAME"),
    token: typeof e.GH_TOKEN === "string" && e.GH_TOKEN.trim() ? e.GH_TOKEN.trim() : "",
  };
}

/* ------------------------------------------------------------- apps.json */

async function fetchAppsJson(c) {
  const headers = { "User-Agent": "sgv-app-store-worker" };
  let url;
  if (c.token) {
    // private central repo: GitHub API, raw content
    url = `https://api.github.com/repos/${c.owner}/${c.repo}/contents/${c.path}?ref=${encodeURIComponent(c.branch)}`;
    headers.Authorization = "Bearer " + c.token;
    headers.Accept = "application/vnd.github.raw+json";
  } else {
    url = `https://raw.githubusercontent.com/${c.owner}/${c.repo}/${c.branch}/${c.path}`;
  }
  const res = await fetch(url, { headers, cf: { cacheTtl: FRESH_SECONDS, cacheEverything: true } });
  if (!res.ok) throw new Error("apps.json: HTTP " + res.status);
  return parseStore(await res.text());
}

/** Turns the raw text into a clean, safe model. Throws on invalid JSON. */
function parseStore(text) {
  const root = JSON.parse(text);
  const cats = [];
  const seenCat = new Set();
  for (const x of arr(root && root.categories)) {
    const id = str(x && x.id);
    const name = str(x && x.name);
    if (!id || !name || seenCat.has(id)) continue;
    seenCat.add(id);
    cats.push({ id, name });
  }
  const apps = [];
  const seenApp = new Set();
  for (const x of arr(root && root.apps)) {
    const id = str(x && x.id);
    if (!/^[a-z0-9][a-z0-9_-]{0,29}$/.test(id) || seenApp.has(id)) continue;
    if (x.visible === false) continue; // hidden app: not on the page, not downloadable
    seenApp.add(id);
    const builds = {};
    const b = x.builds && typeof x.builds === "object" ? x.builds : {};
    for (const p of PLATFORMS) {
      const o = b[p.id];
      if (!o || typeof o !== "object" || !str(o.url)) continue;
      builds[p.id] = {
        url: str(o.url),
        size: Number(o.size) > 0 ? Number(o.size) : 0,
        sha256: str(o.sha256),
        version: Number(o.version) > 0 ? Number(o.version) : 0,
        vname: str(o.vname),
      };
    }
    apps.push({
      id,
      name: str(x.name) || id,
      category: str(x.category),
      desc: str(x.desc),
      repo: str(x.repo) || "sgvapp-" + id,
      icon: str(x.icon),
      builds,
    });
  }
  // a category with no visible app is not shown; an app of an unknown category goes to "Others"
  const known = new Set(cats.map((k) => k.id));
  for (const a of apps) if (!known.has(a.category)) a.category = "";
  return { cats, apps };
}

async function loadStore(c, ctx) {
  const cache = caches.default;
  const key = new Request(`https://sgv-store-cache.invalid/${c.owner}/${c.repo}/${c.branch}/${c.path}`);
  const hit = await cache.match(key);
  if (hit) {
    try {
      const data = await hit.json();
      lastGood = { data, at: Date.now() };
      return data;
    } catch (e) { /* fall through to a fresh fetch */ }
  }
  try {
    const data = await fetchAppsJson(c);
    lastGood = { data, at: Date.now() };
    const put = cache.put(
      key,
      new Response(JSON.stringify(data), {
        headers: { "content-type": "application/json", "cache-control": "public, max-age=" + FRESH_SECONDS },
      })
    );
    if (ctx && ctx.waitUntil) ctx.waitUntil(put);
    return data;
  } catch (e) {
    if (lastGood) return lastGood.data; // stale copy is better than an error page
    throw e;
  }
}

/* --------------------------------------------------------------- helpers */

function arr(v) { return Array.isArray(v) ? v : []; }
function str(v) { return typeof v === "string" ? v.trim() : ""; }

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function fmtSize(n) {
  if (!n || n <= 0) return "";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + " MB";
  return (n / 1024 / 1024 / 1024).toFixed(2) + " GB";
}

/** Is this url really a release download of THIS app's repo? (apps.json text is never trusted blindly) */
function safeDownload(url, c, app) {
  let u;
  try { u = new URL(url); } catch (e) { return null; }
  if (u.protocol !== "https:" || u.hostname !== "github.com" || u.username || u.password) return null;
  const prefix = `/${c.owner}/${app.repo}/releases/download/`;
  if (!u.pathname.startsWith(prefix) || u.pathname.length === prefix.length) return null;
  if (u.pathname.includes("..")) return null;
  return u.toString();
}

/** Icon must be a release asset of the same repo, else a letter placeholder is shown. */
function safeIcon(url, c, app) {
  return url ? safeDownload(url, c, app) : null;
}

function isApk(url) {
  try { return new URL(url).pathname.toLowerCase().endsWith(".apk"); } catch (e) { return false; }
}

function actionLabel(platform, build) {
  return platform === "android" && isApk(build.url) ? "Install" : "Download";
}

function versionText(b) {
  if (b.vname) return "v" + b.vname;
  return b.version ? "release " + b.version : "";
}

/* ----------------------------------------------------------------- pages */

const CSS = `
:root{--bg:#f5f7fb;--card:#fff;--text:#16202e;--muted:#5d6b7e;--line:#dde3ec;--brand:#1f5fbf;--brand-text:#fff;--chip:#e8eef8}
@media (prefers-color-scheme:dark){:root{--bg:#0f141b;--card:#18202b;--text:#e8edf4;--muted:#9aa8ba;--line:#2a3544;--brand:#4b8df0;--brand-text:#0b1220;--chip:#223045}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
a{color:inherit;text-decoration:none}
.wrap{max-width:860px;margin:0 auto;padding:0 14px 40px}
header{padding:20px 0 10px}
header h1{margin:0;font-size:1.5rem}
header h1 a{color:var(--brand)}
header p{margin:4px 0 0;color:var(--muted);font-size:.95rem}
.chips{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0}
.chip{padding:6px 14px;border-radius:999px;background:var(--chip);font-size:.9rem}
.chip.on{background:var(--brand);color:var(--brand-text)}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:12px}
.card{display:flex;gap:12px;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px}
.ico{flex:none;width:56px;height:56px;border-radius:13px;background:var(--chip);color:var(--brand);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:1.5rem;overflow:hidden}
.ico img{width:100%;height:100%;object-fit:cover}
.card .t{min-width:0}
.card h3{margin:0;font-size:1.05rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.card p{margin:2px 0 6px;color:var(--muted);font-size:.9rem;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.tags{display:flex;flex-wrap:wrap;gap:5px}
.tag{font-size:.75rem;padding:2px 8px;border-radius:999px;background:var(--chip);color:var(--muted)}
.empty{padding:40px 10px;text-align:center;color:var(--muted)}
.back{display:inline-block;margin:14px 0 4px;color:var(--brand)}
.hero{display:flex;gap:16px;align-items:center;margin:8px 0 16px}
.hero .ico{width:84px;height:84px;border-radius:20px;font-size:2.4rem}
.hero h2{margin:0;font-size:1.5rem}
.hero .cat{color:var(--muted);font-size:.95rem}
.desc{white-space:pre-wrap;margin:0 0 18px}
.row{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px;margin-bottom:10px}
.row .top{display:flex;align-items:center;justify-content:space-between;gap:10px}
.row .pn{font-weight:600}
.row .meta{color:var(--muted);font-size:.88rem}
.btn{display:inline-block;background:var(--brand);color:var(--brand-text);padding:9px 20px;border-radius:10px;font-weight:600;white-space:nowrap}
details{margin-top:8px;color:var(--muted);font-size:.85rem}
summary{cursor:pointer}
code{display:block;word-break:break-all;margin-top:4px;font:12px/1.4 ui-monospace,Menlo,Consolas,monospace;color:var(--text)}
.search{display:flex;gap:8px;margin:12px 0 4px}
.search input{flex:1;min-width:0;padding:10px 14px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--text);font:inherit}
.search button{padding:10px 18px;border:0;border-radius:10px;background:var(--brand);color:var(--brand-text);font:inherit;font-weight:600}
.found{color:var(--muted);font-size:.9rem;margin:10px 0}
.found a{color:var(--brand)}
footer{margin-top:30px;text-align:center;color:var(--muted);font-size:.8rem}
`;

function page(c, title, body, status) {
  const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head><body><div class="wrap">
<header><h1><a href="/">${esc(c.storeName)}</a></h1><p>Apps for Android, Windows and portable use</p></header>
${body}
<footer>${esc(c.storeName)}</footer>
</div></body></html>`;
  return new Response(html, {
    status: status || 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=60",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https://github.com https://*.githubusercontent.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

function iconHtml(app, c) {
  const src = safeIcon(app.icon, c, app);
  if (src) return `<div class="ico"><img src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer"></div>`;
  const letter = (app.name.trim().charAt(0) || "?").toUpperCase();
  return `<div class="ico">${esc(letter)}</div>`;
}

function catName(store, id) {
  const k = store.cats.find((x) => x.id === id);
  return k ? k.name : "Others";
}

function cardHtml(a, c) {
  const tags = PLATFORMS.filter((p) => a.builds[p.id]).map((p) => `<span class="tag">${p.name}</span>`).join("");
  return `<a class="card" href="/a/${encodeURIComponent(a.id)}">${iconHtml(a, c)}<div class="t"><h3>${esc(a.name)}</h3>` +
    `<p>${esc(a.desc)}</p><div class="tags">${tags || '<span class="tag">No package yet</span>'}</div></div></a>`;
}

function byName(a, b) { return a.name.localeCompare(b.name); }

function searchBar(q) {
  return `<form class="search" action="/" method="get" role="search"><input type="search" name="q" value="${esc(q)}" ` +
    `placeholder="Search apps" maxlength="60" autocomplete="off" aria-label="Search apps"><button type="submit">Search</button></form>`;
}

function homePage(c, store, url) {
  const q = str(url.searchParams.get("q")).slice(0, 60);

  // search: flat result list over all categories (name + description, case-insensitive)
  if (q) {
    const needle = q.toLowerCase();
    const hits = store.apps.filter((a) => (a.name + " " + a.desc).toLowerCase().includes(needle)).sort(byName);
    let body = searchBar(q) + `<p class="found">${hits.length} ${hits.length === 1 ? "result" : "results"} for \u201c${esc(q)}\u201d \u00b7 <a href="/">Clear</a></p>`;
    body += hits.length
      ? `<section class="grid">${hits.map((a) => cardHtml(a, c)).join("")}</section>`
      : `<div class="empty">No app matches your search.</div>`;
    return page(c, q + " - " + c.storeName, body);
  }

  const wanted = str(url.searchParams.get("c"));
  const shownCats = [];
  for (const k of store.cats) if (store.apps.some((a) => a.category === k.id)) shownCats.push(k);
  if (store.apps.some((a) => a.category === "")) shownCats.push({ id: "_others", name: "Others" });

  const active = shownCats.some((k) => k.id === wanted) ? wanted : "";
  let chips = `<a class="chip${active ? "" : " on"}" href="/">All</a>`;
  for (const k of shownCats) {
    chips += `<a class="chip${active === k.id ? " on" : ""}" href="/?c=${encodeURIComponent(k.id)}">${esc(k.name)}</a>`;
  }

  let body = store.apps.length ? searchBar("") : "";
  if (shownCats.length) body += `<nav class="chips">${chips}</nav>`;
  let any = false;
  for (const k of shownCats) {
    if (active && active !== k.id) continue;
    const list = store.apps
      .filter((a) => (k.id === "_others" ? a.category === "" : a.category === k.id))
      .sort(byName);
    if (!list.length) continue;
    any = true;
    body += `<h2 style="font-size:1.1rem;margin:18px 0 8px">${esc(k.name)}</h2><section class="grid">`;
    for (const a of list) body += cardHtml(a, c);
    body += `</section>`;
  }
  if (!any) body += `<div class="empty">No apps in the store yet.</div>`;
  return page(c, c.storeName, body);
}

function appPage(c, store, app) {
  let body = `<a class="back" href="/${app.category ? "?c=" + encodeURIComponent(app.category) : ""}">&larr; ${esc(catName(store, app.category))}</a>`;
  body += `<div class="hero">${iconHtml(app, c)}<div><h2>${esc(app.name)}</h2><div class="cat">${esc(catName(store, app.category))}</div></div></div>`;
  if (app.desc) body += `<p class="desc">${esc(app.desc)}</p>`;

  let rows = "";
  for (const p of PLATFORMS) {
    const b = app.builds[p.id];
    if (!b || !safeDownload(b.url, c, app)) continue;
    const meta = [versionText(b), fmtSize(b.size)].filter(Boolean).join(" \u00b7 ");
    rows += `<div class="row"><div class="top"><div><div class="pn">${p.name}</div><div class="meta">${esc(meta)}</div></div>` +
      `<a class="btn" href="/d/${encodeURIComponent(app.id)}/${p.id}" rel="nofollow">${actionLabel(p.id, b)}</a></div>`;
    if (b.sha256) rows += `<details><summary>SHA-256</summary><code>${esc(b.sha256)}</code></details>`;
    rows += `</div>`;
  }
  body += rows || `<div class="empty">No package has been published for this app yet.</div>`;
  return page(c, app.name + " - " + c.storeName, body);
}

function notFound(c, text) {
  return page(c, "Not found - " + c.storeName,
    `<div class="empty">${esc(text || "This page does not exist.")}<br><br><a class="back" href="/">&larr; Back to the store</a></div>`, 404);
}

function unavailable(c) {
  return page(c, c.storeName,
    `<div class="empty">The store list cannot be loaded right now. Please try again in a minute.</div>`, 503);
}

/* ---------------------------------------------------------------- router */

export default {
  async fetch(request, env, ctx) {
    const c = cfg(env);
    const url = new URL(request.url);

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
    }
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/healthz") return new Response("ok", { headers: { "content-type": "text/plain" } });

    let store;
    try {
      store = await loadStore(c, ctx);
    } catch (e) {
      return unavailable(c);
    }

    if (path === "/") return homePage(c, store, url);

    let m = path.match(/^\/a\/([^/]+)$/);
    if (m) {
      const app = store.apps.find((a) => a.id === safeDecode(m[1]));
      return app ? appPage(c, store, app) : notFound(c, "This app was not found.");
    }

    m = path.match(/^\/d\/([^/]+)\/([^/]+)$/);
    if (m) {
      const app = store.apps.find((a) => a.id === safeDecode(m[1]));
      const plat = safeDecode(m[2]);
      const build = app && PLATFORMS.some((p) => p.id === plat) ? app.builds[plat] : null;
      if (!build) return notFound(c, "This download was not found.");
      const target = safeDownload(build.url, c, app);
      if (!target) return notFound(c, "This download is not available.");
      return new Response(null, {
        status: 302,
        headers: { location: target, "cache-control": "no-store", "referrer-policy": "no-referrer" },
      });
    }

    return notFound(c);
  },
};

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch (e) { return ""; }
}
