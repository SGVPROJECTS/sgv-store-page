/**
 * APP STORE (powered by SGV STUDIO)
 * Cloudflare Worker - single file
 *
 * Version history:
 * - Current version is the main Install/Download button.
 * - Previous versions appear under "Older versions".
 * - Each previous version shows its version, file size and upload date.
 * - Previous versions download using ?v=<version>.
 */

const DEFAULTS = {
  OWNER: "SGVPROJECTS",
  REPO: "sgv-app-store",
  BRANCH: "main",
  PATH: "apps.json",
  STORE_NAME: "APP STORE",
};

const PLATFORMS = [
  { id: "android", name: "Android" },
  { id: "windows", name: "Windows" },
  { id: "portable", name: "Portable" },
];

const FRESH_SECONDS = 60;
let lastGood = null;

/* CONFIG */

function cfg(env) {
  const e = env || {};
  const pick = (k) =>
    typeof e[k] === "string" && e[k].trim()
      ? e[k].trim()
      : DEFAULTS[k];

  return {
    owner: pick("OWNER"),
    repo: pick("REPO"),
    branch: pick("BRANCH"),
    path: pick("PATH"),
    storeName: pick("STORE_NAME"),
    token:
      typeof e.GH_TOKEN === "string" && e.GH_TOKEN.trim()
        ? e.GH_TOKEN.trim()
        : "",
  };
}

/* APPS.JSON */

async function fetchAppsJson(c) {
  const headers = { "User-Agent": "sgv-app-store-worker" };
  let url;

  if (c.token) {
    url = `https://api.github.com/repos/${c.owner}/${c.repo}/contents/${c.path}?ref=${encodeURIComponent(c.branch)}`;
    headers.Authorization = "Bearer " + c.token;
    headers.Accept = "application/vnd.github.raw+json";
  } else {
    url = `https://raw.githubusercontent.com/${c.owner}/${c.repo}/${c.branch}/${c.path}`;
  }

  const res = await fetch(url, {
    headers,
    cf: { cacheTtl: FRESH_SECONDS, cacheEverything: true },
  });

  if (!res.ok) {
    throw new Error("apps.json: HTTP " + res.status);
  }

  return parseStore(await res.text());
}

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

    if (!/^[a-z0-9][a-z0-9_-]{0,29}$/.test(id) || seenApp.has(id)) {
      continue;
    }

    if (x.visible === false) continue;

    seenApp.add(id);

    const builds = {};
    const b =
      x.builds && typeof x.builds === "object"
        ? x.builds
        : {};

    for (const p of PLATFORMS) {
      const o = b[p.id];

      if (!o || typeof o !== "object" || !str(o.url)) {
        continue;
      }

      /* PREVIOUS VERSION HISTORY */
      const history = [];
      const seenVer = new Set();
      const rawHistory = arr(o.history).slice(0, 20);

      for (let idx = 0; idx < rawHistory.length; idx++) {
        const h = rawHistory[idx];
        if (!h || typeof h !== "object" || !str(h.url)) {
          continue;
        }

        const rawVer = Number(h.version);
        const ver =
          Number.isFinite(rawVer) && rawVer > 0
            ? Math.floor(rawVer)
            : idx + 1;

        if (seenVer.has(ver)) continue;
        seenVer.add(ver);

        const rawDate =
          h.uploadedAt ?? h.createdAt ?? h.timestamp ?? "";

        history.push({
          url: str(h.url),
          size: Number(h.size) > 0 ? Number(h.size) : 0,
          sha256: str(h.sha256),
          version: ver,
          vname: str(h.vname),
          uploadedAt: str(rawDate),
        });
      }

      const curVerRaw = Number(o.version);
      builds[p.id] = {
        url: str(o.url),
        size: Number(o.size) > 0 ? Number(o.size) : 0,
        sha256: str(o.sha256),
        version:
          Number.isFinite(curVerRaw) && curVerRaw > 0
            ? Math.floor(curVerRaw)
            : 0,
        vname: str(o.vname),
        history,
      };
    }

    const thumbs = [];

    for (const t of [str(x.thumb), ...arr(x.thumbs).map(str)]) {
      if (t && !thumbs.includes(t) && thumbs.length < 8) {
        thumbs.push(t);
      }
    }

    const shots = [];

    for (const sh of arr(x.shots).slice(0, 8)) {
      const url = str(sh && sh.url);
      if (!url) continue;

      shots.push({
        url,
        w: Number(sh.w) > 0 ? Math.round(Number(sh.w)) : 0,
        h: Number(sh.h) > 0 ? Math.round(Number(sh.h)) : 0,
      });
    }

    apps.push({
      id,
      name: str(x.name) || id,
      category: str(x.category),
      desc: str(x.desc).slice(0, 1000),
      shots,
      repo: str(x.repo) || "sgvapp-" + id,
      icon: str(x.icon),
      thumbs,
      builds,
    });
  }

  const known = new Set(cats.map((k) => k.id));

  for (const a of apps) {
    if (!known.has(a.category)) a.category = "";
  }

  const st =
    root && root.store && typeof root.store === "object"
      ? root.store
      : {};

  const email = str(st.email).slice(0, 100);
  const website = str(st.website).slice(0, 200);

  const info = {
    name: str(st.name).slice(0, 30),
    publisher: str(st.publisher).slice(0, 60),
    about: str(st.about).slice(0, 1000),
    email: /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email)
      ? email
      : "",
    website: /^https:\/\/[^\s"'<>]+$/.test(website)
      ? website
      : "",
    address: str(st.address).slice(0, 200),
  };

  return { cats, apps, info };
}

async function loadStore(c, ctx) {
  const cache = caches.default;
  const key = new Request(
    `https://sgv-store-cache.invalid/${c.owner}/${c.repo}/${c.branch}/${c.path}`
  );

  const hit = await cache.match(key);

  if (hit) {
    try {
      const data = await hit.json();
      lastGood = { data, at: Date.now() };
      return data;
    } catch (e) {}
  }

  try {
    const data = await fetchAppsJson(c);
    lastGood = { data, at: Date.now() };

    const put = cache.put(
      key,
      new Response(JSON.stringify(data), {
        headers: {
          "content-type": "application/json",
          "cache-control": "public, max-age=" + FRESH_SECONDS,
        },
      })
    );

    if (ctx && ctx.waitUntil) ctx.waitUntil(put);

    return data;
  } catch (e) {
    if (lastGood) return lastGood.data;
    throw e;
  }
}

/* HELPERS */

function arr(v) {
  return Array.isArray(v) ? v : [];
}

function str(v) {
  if (typeof v === "number" && Number.isFinite(v)) return String(v).trim();
  return typeof v === "string" ? v.trim() : "";
}

function esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtSize(n) {
  if (!n || n <= 0) return "";

  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(0) + " KB";
  if (n < 1024 * 1024 * 1024) {
    return (n / 1024 / 1024).toFixed(1) + " MB";
  }

  return (n / 1024 / 1024 / 1024).toFixed(2) + " GB";
}

function safeDownload(url, c, app) {
  let u;

  try {
    u = new URL(url);
  } catch (e) {
    return null;
  }

  if (
    u.protocol !== "https:" ||
    u.hostname !== "github.com" ||
    u.username ||
    u.password
  ) {
    return null;
  }

  const prefix = `/${c.owner}/${app.repo}/releases/download/`;

  if (
    !u.pathname.toLowerCase().startsWith(prefix.toLowerCase()) ||
    u.pathname.length === prefix.length
  ) {
    return null;
  }

  if (u.pathname.includes("..")) return null;

  return u.toString();
}

function isApk(url) {
  try {
    return new URL(url).pathname.toLowerCase().endsWith(".apk");
  } catch (e) {
    return false;
  }
}

function actionLabel(platform, build) {
  return platform === "android" && isApk(build.url)
    ? "Install"
    : "Download";
}

function versionText(b) {
  const cleanName = str(b && b.vname).replace(/^v/i, "");
  if (cleanName && b.version) {
    return `v${cleanName} (#${b.version})`;
  }
  if (cleanName) return "v" + cleanName;
  return b && b.version ? "release " + b.version : "";
}

/* VERSION UPLOAD DATE */

function versionDate(b) {
  const raw = str(b && b.uploadedAt);

  if (!raw) return "Upload date not recorded";

  const num = Number(raw);
  const d =
    /^\d+$/.test(raw) && Number.isFinite(num)
      ? new Date(raw.length === 10 ? num * 1000 : num)
      : new Date(raw);

  if (!Number.isFinite(d.getTime())) {
    return "Upload date not recorded";
  }

  return (
    "Uploaded " +
    new Intl.DateTimeFormat("en-IN", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "Asia/Kolkata",
    }).format(d)
  );
}

/* PAGE DESIGN */

const POWERED_BY = "SGV STUDIO";

const CSS = `
:root{--bg:#fff;--card:#fff;--text:#1f1f1f;--muted:#5f6368;--line:#dadce0;--brand:#0b57d0;--brand-text:#fff;--chip:#eef2fa;--bar:#f3f6fc}
@media (prefers-color-scheme:dark){:root{--bg:#131314;--card:#1e1f20;--text:#e3e3e3;--muted:#a8abb0;--line:#3c4043;--brand:#a8c7fa;--brand-text:#062e6f;--chip:#282a2c;--bar:#1b1c1d}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.45 "Google Sans",Roboto,system-ui,-apple-system,Segoe UI,sans-serif}
a{color:inherit;text-decoration:none}
.wrap{max-width:900px;margin:0 auto;padding:0 16px}
.top{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--line)}
.top .in{max-width:900px;margin:0 auto;padding:10px 16px;display:flex;align-items:center;gap:12px}
.brand{flex:none;font-weight:700;font-size:1.15rem;letter-spacing:.04em;color:var(--brand)}
.search{flex:1;min-width:0;display:flex;align-items:center;background:var(--bar);border-radius:999px;padding:0 6px 0 16px}
.search input{flex:1;min-width:0;border:0;background:transparent;color:var(--text);font:inherit;padding:10px 0;outline:0}
.search button{flex:none;border:0;background:transparent;color:var(--muted);padding:8px;display:flex;cursor:pointer}
.search svg{width:22px;height:22px;fill:currentColor}
.chips{display:flex;gap:8px;overflow-x:auto;padding:14px 0 4px;scrollbar-width:none}
.chip{flex:none;padding:7px 16px;border-radius:10px;border:1px solid var(--line);font-size:.92rem}
.chip.on{background:var(--chip);border-color:var(--chip);color:var(--brand);font-weight:600}
h2.cat-h{font-size:1.2rem;margin:22px 0 10px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(270px,1fr));gap:12px}
.card{display:flex;flex-wrap:wrap;align-items:center;gap:12px;border:1px solid var(--line);border-radius:16px;padding:12px;background:var(--card)}
.ico{flex:none;width:64px;height:64px;border-radius:22%;background:var(--chip);color:var(--brand);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:1.7rem;overflow:hidden}
.ico img{width:100%;height:100%;object-fit:cover}
.card .t{min-width:0;flex:1 1 0}
.card h3{margin:0;font-size:1.02rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.card .pub{color:var(--brand);font-size:.85rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.card .sub{color:var(--muted);font-size:.82rem;margin-top:2px}
.thumb{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:12px;background:var(--chip)}
.card .thumb{flex:0 0 100%}
.tstrip{display:flex;gap:10px;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:6px}
.tstrip a{flex:none;scroll-snap-align:start;width:min(320px,82%)}
.tstrip.one a{width:100%}
.tstrip img{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:14px;border:1px solid var(--line);background:var(--chip)}
.empty{padding:50px 10px;text-align:center;color:var(--muted)}
.found{color:var(--muted);font-size:.9rem;margin:14px 0 4px}
.found a{color:var(--brand)}
.back{display:inline-block;margin:14px 0 2px;color:var(--brand);font-size:.95rem}
.hero{display:flex;gap:18px;align-items:flex-start;margin:10px 0 18px}
.hero .ico{width:96px;height:96px;font-size:2.6rem}
.hero h1{margin:0;font-size:1.65rem;line-height:1.2}
.hero .pub{display:inline-block;margin-top:6px;color:var(--brand);font-weight:600}
.hero .sub{color:var(--muted);font-size:.9rem;margin-top:2px}
.stats{display:flex;align-items:stretch;margin:6px 0 20px}
.stats .s{flex:1;text-align:center;padding:2px 6px;border-left:1px solid var(--line)}
.stats .s:first-child{border-left:0}
.stats b{display:block;font-size:1.05rem}
.stats span{color:var(--muted);font-size:.85rem}
.install{display:block;text-align:center;background:var(--brand);color:var(--brand-text);padding:13px 20px;border-radius:999px;font-weight:600;font-size:1.05rem}
.avail{text-align:center;color:var(--muted);font-size:.86rem;margin:8px 0 18px}
details.more{margin:0 0 10px}
details.more>summary{cursor:pointer;color:var(--brand);padding:6px 2px;font-weight:600}
.row{border:1px solid var(--line);border-radius:14px;padding:12px;margin:8px 0}
.row .tp{display:flex;align-items:center;justify-content:space-between;gap:10px}
.row .pn{font-weight:600}
.row .meta{color:var(--muted);font-size:.88rem}
.old-row{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:8px;padding-top:8px;border-top:1px dashed var(--line)}
.old-meta{color:var(--muted);font-size:.85rem;min-width:0;flex:1}
.btn{display:inline-block;border:1px solid var(--line);color:var(--brand);padding:8px 18px;border-radius:999px;font-weight:600;white-space:nowrap}
.sec{display:flex;align-items:center;font-size:1.2rem;margin:26px 0 10px;font-weight:600}
.shots{display:flex;gap:10px;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:8px}
.shots a{flex:none;scroll-snap-align:start}
.shots img{display:block;height:340px;width:auto;max-width:none;border-radius:14px;border:1px solid var(--line);background:var(--chip)}
.shots img.land{height:200px}
.desc{white-space:pre-wrap;margin:0}
.pills{display:flex;flex-wrap:wrap;gap:10px;margin:18px 0 0}
.pill{padding:9px 18px;border-radius:12px;border:1px solid var(--line);font-size:.95rem}
.dev{border:1px solid var(--line);border-radius:16px;padding:14px}
.dev .who{font-weight:600}
.dev p{margin:8px 0 0;white-space:pre-wrap;color:var(--muted)}
.dev ul{list-style:none;margin:12px 0 0;padding:0}
.dev li{padding:6px 0;border-top:1px solid var(--line)}
.dev li a{color:var(--brand)}
details.sum{margin-top:10px;color:var(--muted);font-size:.85rem}
summary{cursor:pointer}
code{display:block;word-break:break-all;margin-top:4px;font:12px/1.4 ui-monospace,Menlo,Consolas,monospace;color:var(--text)}
footer{margin-top:40px;border-top:1px solid var(--line);background:var(--bar);padding:22px 0 30px;color:var(--muted);font-size:.9rem}
footer .cols{display:flex;flex-wrap:wrap;gap:24px 40px}
footer .cols>div{min-width:200px;flex:1 1 220px}
footer b{display:block;color:var(--text);margin-bottom:6px}
footer p{margin:0 0 4px;white-space:pre-wrap}
footer a{color:var(--brand)}
footer .pw{margin-top:20px;padding-top:14px;border-top:1px solid var(--line);display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px}
`;

const SEARCH_SVG =
  '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 14h-.8l-.3-.3A6.5 6.5 0 1 0 14 15.5l.3.3v.8l5 5 1.5-1.5-5-5zm-6 0a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9z"/></svg>';

function searchBar(q) {
  return `<form class="search" action="/" method="get" role="search"><input type="search" name="q" value="${esc(q)}" placeholder="Search apps" maxlength="60" autocomplete="off" aria-label="Search apps"><button type="submit" aria-label="Search">${SEARCH_SVG}</button></form>`;
}

function footerHtml(c) {
  const s = c.site || {};

  const left =
    `<div><b>${esc(c.storeName)}</b>` +
    `<p>${esc(s.publisher || "")}</p>` +
    (s.about
      ? `<p>${esc(s.about.length > 220 ? s.about.slice(0, 220) + "\u2026" : s.about)}</p>`
      : "") +
    `</div>`;

  let contact = "";

  if (s.email) {
    contact += `<p>Support: <a href="mailto:${esc(s.email)}">${esc(s.email)}</a></p>`;
  }

  if (s.website) {
    contact += `<p>Website: <a href="${esc(s.website)}" rel="noopener noreferrer" target="_blank">${esc(s.website.replace(/^https:\/\//, ""))}</a></p>`;
  }

  if (s.address) {
    contact += `<p>${esc(s.address)}</p>`;
  }

  const right = contact ? `<div><b>Contact</b>${contact}</div>` : "";
  const links = `<div><b>Browse</b><p><a href="/">All apps</a></p></div>`;
  const year = new Date().getFullYear();

  return `<footer><div class="wrap"><div class="cols">${left}${right}${links}</div><div class="pw"><span>\u00a9 ${year} ${esc(s.publisher || c.storeName)}</span><span>Powered by ${esc(POWERED_BY)}</span></div></div></footer>`;
}

function page(c, title, body, status, q) {
  const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<title>${esc(title)}</title>
<style>${CSS}</style>
</head><body>
<div class="top"><div class="in"><a class="brand" href="/">${esc(c.storeName)}</a>${searchBar(q || "")}</div></div>
<main class="wrap">
${body}
</main>
${footerHtml(c)}
</body></html>`;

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

/* IMAGES */

function imgSrc(app, kind, url, c) {
  if (!url || !safeDownload(url, c, app)) return null;

  const f = decodeURIComponent(
    (new URL(url).pathname.split("/").pop() || "")
      .replace(/%(?![0-9a-fA-F]{2})/g, "%25")
  );

  return `/i/${encodeURIComponent(app.id)}/${kind}?f=${encodeURIComponent(f)}`;
}

function iconHtml(app, c) {
  const src = imgSrc(app, "icon", app.icon, c);

  if (src) {
    return `<div class="ico"><img src="${esc(src)}" alt="" loading="lazy"></div>`;
  }

  const letter = (app.name.trim().charAt(0) || "?").toUpperCase();
  return `<div class="ico">${esc(letter)}</div>`;
}

function thumbHtml(app, c) {
  for (let i = 0; i < app.thumbs.length; i++) {
    const src = imgSrc(app, "t" + i, app.thumbs[i], c);

    if (src) {
      return `<img class="thumb" src="${esc(src)}" alt="" loading="lazy">`;
    }
  }

  return "";
}

function thumbsHtml(app, c) {
  let out = "";
  let n = 0;

  for (let i = 0; i < app.thumbs.length; i++) {
    const src = imgSrc(app, "t" + i, app.thumbs[i], c);

    if (!src) continue;

    n++;

    out += `<a href="${esc(src)}" target="_blank" rel="noopener noreferrer"><img src="${esc(src)}" alt="Thumbnail ${n} of ${esc(app.name)}" loading="lazy"></a>`;
  }

  return out
    ? `<div class="tstrip${n === 1 ? " one" : ""}">${out}</div>`
    : "";
}

function catName(store, id) {
  const k = store.cats.find((x) => x.id === id);
  return k ? k.name : "Others";
}

function primaryBuild(app, c) {
  for (const p of PLATFORMS) {
    const b = app.builds[p.id];

    if (b && safeDownload(b.url, c, app)) {
      return { p, b };
    }
  }

  return null;
}

function fmtCount(n) {
  if (n < 1000) return String(n);
  if (n < 1000000) return Math.floor(n / 100) / 10 + "K+";
  return Math.floor(n / 100000) / 10 + "M+";
}

function cardHtml(a, store, c) {
  const pr = primaryBuild(a, c);

  const plats = PLATFORMS
    .filter((p) => a.builds[p.id] && safeDownload(a.builds[p.id].url, c, a))
    .map((p) => p.name);

  const sub = plats.length
    ? [plats.join(" \u00b7 "), pr && fmtSize(pr.b.size)].filter(Boolean).join(" \u00b7 ")
    : "No package yet";

  const pub = (c.site && c.site.publisher) || "";

  return `<a class="card" href="/a/${encodeURIComponent(a.id)}">${thumbHtml(a, c)}${iconHtml(a, c)}<div class="t"><h3>${esc(a.name)}</h3>${pub ? `<div class="pub">${esc(pub)}</div>` : ""}<div class="sub">${esc(sub)}</div></div></a>`;
}

function byName(a, b) {
  return a.name.localeCompare(b.name);
}

/* HOME PAGE */

function homePage(c, store, url) {
  const q = str(url.searchParams.get("q")).slice(0, 60);

  if (q) {
    const needle = q.toLowerCase();
    const pub = (c.site && c.site.publisher) || "";

    const hits = store.apps
      .filter((a) =>
        (
          a.name +
          " " +
          a.desc +
          " " +
          catName(store, a.category) +
          " " +
          pub
        ).toLowerCase().includes(needle)
      )
      .sort(byName);

    let body =
      `<p class="found">${hits.length} ${hits.length === 1 ? "result" : "results"} for \u201c${esc(q)}\u201d \u00b7 <a href="/">Clear</a></p>`;

    body += hits.length
      ? `<section class="grid">${hits.map((a) => cardHtml(a, store, c)).join("")}</section>`
      : `<div class="empty">No app matches your search.</div>`;

    return page(c, q + " - " + c.storeName, body, 200, q);
  }

  const wanted = str(url.searchParams.get("c"));
  const shownCats = [];

  for (const k of store.cats) {
    if (store.apps.some((a) => a.category === k.id)) {
      shownCats.push(k);
    }
  }

  if (store.apps.some((a) => a.category === "")) {
    shownCats.push({ id: "_others", name: "Others" });
  }

  const active = shownCats.some((k) => k.id === wanted) ? wanted : "";

  let chips = `<a class="chip${active ? "" : " on"}" href="/">All</a>`;

  for (const k of shownCats) {
    chips += `<a class="chip${active === k.id ? " on" : ""}" href="/?c=${encodeURIComponent(k.id)}">${esc(k.name)}</a>`;
  }

  let body = shownCats.length ? `<nav class="chips">${chips}</nav>` : "";
  let any = false;

  for (const k of shownCats) {
    if (active && active !== k.id) continue;

    const list = store.apps
      .filter((a) =>
        k.id === "_others"
          ? a.category === ""
          : a.category === k.id
      )
      .sort(byName);

    if (!list.length) continue;

    any = true;
    body += `<h2 class="cat-h">${esc(k.name)}</h2><section class="grid">`;

    for (const a of list) {
      body += cardHtml(a, store, c);
    }

    body += `</section>`;
  }

  if (!any) {
    body += `<div class="empty">No apps in the store yet.</div>`;
  }

  return page(c, c.storeName, body);
}

/* APP DETAILS */

function shotsHtml(app, c) {
  let out = "";

  for (let i = 0; i < app.shots.length; i++) {
    const sh = app.shots[i];
    const src = imgSrc(app, "s" + i, sh.url, c);

    if (!src) continue;

    const dims =
      sh.w && sh.h
        ? ` width="${sh.w}" height="${sh.h}"`
        : "";

    const cls =
      sh.w && sh.h && sh.w > sh.h
        ? ' class="land"'
        : "";

    out += `<a href="${esc(src)}" target="_blank" rel="noopener noreferrer"><img${cls}${dims} src="${esc(src)}" alt="Screenshot of ${esc(app.name)}" loading="lazy"></a>`;
  }

  return out ? `<div class="shots">${out}</div>` : "";
}

function devHtml(c) {
  const s = c.site || {};

  if (!s.publisher && !s.about && !s.email && !s.website && !s.address) {
    return "";
  }

  let h = `<h2 class="sec" id="dev">Developer info</h2><div class="dev">`;

  if (s.publisher) {
    h += `<div class="who">${esc(s.publisher)}</div>`;
  }

  if (s.about) {
    h += `<p>${esc(s.about)}</p>`;
  }

  let li = "";

  if (s.email) {
    li += `<li>Support email: <a href="mailto:${esc(s.email)}">${esc(s.email)}</a></li>`;
  }

  if (s.website) {
    li += `<li>Website: <a href="${esc(s.website)}" rel="noopener noreferrer" target="_blank">${esc(s.website.replace(/^https:\/\//, ""))}</a></li>`;
  }

  if (s.address) {
    li += `<li>Address: ${esc(s.address)}</li>`;
  }

  if (li) h += `<ul>${li}</ul>`;

  return h + `</div>`;
}

function appPage(c, store, app, downloads) {
  const pr = primaryBuild(app, c);
  const pub = (c.site && c.site.publisher) || "";

  let body =
    `<a class="back" href="/${app.category ? "?c=" + encodeURIComponent(app.category) : ""}">&larr; ${esc(catName(store, app.category))}</a>`;

  body +=
    `<div class="hero">${iconHtml(app, c)}<div><h1>${esc(app.name)}</h1>` +
    (pub ? `<a class="pub" href="#dev">${esc(pub)}</a>` : "") +
    `<div class="sub">${esc(catName(store, app.category))}</div></div></div>`;

  if (pr) {
    const avail = PLATFORMS.filter(
      (p) =>
        app.builds[p.id] &&
        safeDownload(app.builds[p.id].url, c, app)
    );

    const stats = [];
    const ver = versionText(pr.b);

    if (ver) {
      stats.push([ver.replace(/^release /, "#"), "Version"]);
    }

    if (pr.b.size) {
      stats.push([fmtSize(pr.b.size), "Size"]);
    }

    if (downloads !== null && downloads !== undefined) {
      stats.push([fmtCount(downloads), "Downloads"]);
    } else {
      stats.push([
        String(avail.length),
        avail.length === 1 ? "Platform" : "Platforms",
      ]);
    }

    body +=
      `<div class="stats">${stats.map((x) => `<div class="s"><b>${esc(x[0])}</b><span>${esc(x[1])}</span></div>`).join("")}</div>`;

    body +=
      `<a class="install" href="/d/${encodeURIComponent(app.id)}/${pr.p.id}" rel="nofollow">${actionLabel(pr.p.id, pr.b)}${avail.length > 1 ? " \u00b7 " + pr.p.name : ""}</a>`;

    body +=
      `<div class="avail">Available for ${esc(avail.map((p) => p.name).join(", "))}</div>`;

    const hasAnyHistory = avail.some((p) =>
      app.builds[p.id].history.some((h) => safeDownload(h.url, c, app))
    );

    if (avail.length > 1 || pr.b.sha256 || hasAnyHistory) {
      let rows = "";

      for (const p of avail) {
        const b = app.builds[p.id];

        const meta = [
          versionText(b),
          fmtSize(b.size),
        ].filter(Boolean).join(" \u00b7 ");

        rows +=
          `<div class="row"><div class="tp"><div><div class="pn">${p.name}</div><div class="meta">${esc(meta)}</div></div>` +
          `<a class="btn" href="/d/${encodeURIComponent(app.id)}/${p.id}" rel="nofollow">${actionLabel(p.id, b)}</a></div>`;

        if (b.sha256) {
          rows +=
            `<details class="sum"><summary>SHA-256</summary><code>${esc(b.sha256)}</code></details>`;
        }

        /* SHOW PREVIOUS VERSIONS */
        const olds = b.history.filter(
          (h) => safeDownload(h.url, c, app)
        );

        if (olds.length) {
          rows +=
            `<details class="sum" open><summary>Older versions (${olds.length})</summary>`;

          for (const h of olds) {
            const hm = [
              versionText(h),
              fmtSize(h.size),
              versionDate(h),
            ].filter(Boolean).join(" \u00b7 ");

            rows +=
              `<div class="old-row"><div class="old-meta">${esc(hm)}</div>` +
              `<a class="btn" href="/d/${encodeURIComponent(app.id)}/${p.id}?v=${encodeURIComponent(h.version)}" rel="nofollow">${actionLabel(p.id, h)}</a></div>`;
          }

          rows += `</details>`;
        }

        rows += `</div>`;
      }

      const summaryLabel =
        avail.length > 1
          ? "All downloads & older versions"
          : hasAnyHistory
          ? "Older versions & checksum"
          : "Checksum";

      body +=
        `<details class="more" open><summary>${summaryLabel}</summary>${rows}</details>`;
    }
  } else {
    body +=
      `<div class="empty">No package has been published for this app yet.</div>`;
  }

  const th = thumbsHtml(app, c);

  if (th) {
    body += `<div style="margin:14px 0 0">${th}</div>`;
  }

  const shots = shotsHtml(app, c);

  if (shots) {
    body += `<div style="margin-top:18px">${shots}</div>`;
  }

  if (app.desc) {
    body +=
      `<h2 class="sec">About this app</h2><p class="desc">${esc(app.desc)}</p>`;
  }

  let pills =
    `<a class="pill" href="/${app.category ? "?c=" + encodeURIComponent(app.category) : ""}">${esc(catName(store, app.category))}</a>`;

  for (const p of PLATFORMS) {
    if (
      app.builds[p.id] &&
      safeDownload(app.builds[p.id].url, c, app)
    ) {
      pills += `<span class="pill">${p.name}</span>`;
    }
  }

  body += `<div class="pills">${pills}</div>`;
  body += devHtml(c);

  return page(c, app.name + " - " + c.storeName, body);
}

function notFound(c, text) {
  return page(
    c,
    "Not found - " + c.storeName,
    `<div class="empty">${esc(text || "This page does not exist.")}<br><br><a class="back" href="/">&larr; Back to the store</a></div>`,
    404
  );
}

function unavailable(c) {
  return page(
    c,
    c.storeName,
    `<div class="empty">The store list cannot be loaded right now. Please try again in a minute.</div>`,
    503
  );
}

/* IMAGE PROXY */

const IMG_TYPES = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

async function imageResponse(c, app, kind) {
  let url = null;

  if (kind === "icon") {
    url = app.icon;
  } else {
    const i = parseInt(kind.slice(1), 10);
    url =
      kind[0] === "t"
        ? app.thumbs[i]
        : app.shots[i] && app.shots[i].url;
  }

  const target = url ? safeDownload(url, c, app) : null;

  if (!target) {
    return new Response("Not found", {
      status: 404,
      headers: { "content-type": "text/plain" },
    });
  }

  const ext = (
    new URL(target).pathname.split(".").pop() || ""
  ).toLowerCase();

  const type = IMG_TYPES[ext];

  if (!type) {
    return new Response("Not found", {
      status: 404,
      headers: { "content-type": "text/plain" },
    });
  }

  let res;

  try {
    res = await fetch(target, {
      redirect: "follow",
      headers: { "User-Agent": "sgv-app-store-worker" },
      cf: { cacheTtl: 86400, cacheEverything: true },
    });
  } catch (e) {
    return new Response("Image unavailable", {
      status: 502,
      headers: { "content-type": "text/plain" },
    });
  }

  if (!res.ok) {
    return new Response("Image unavailable", {
      status: 502,
      headers: { "content-type": "text/plain" },
    });
  }

  return new Response(res.body, {
    headers: {
      "content-type": type,
      "cache-control": "public, max-age=86400",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'",
      "cross-origin-resource-policy": "same-origin",
    },
  });
}

/* DOWNLOAD COUNTER */

async function getCount(env, id) {
  if (!env || !env.STATS) return null;

  try {
    const v = await env.STATS.get("dl:" + id);
    const n = parseInt(v || "0", 10);

    return n > 0 ? n : 0;
  } catch (e) {
    return null;
  }
}

async function bump(env, id) {
  try {
    const k = "dl:" + id;
    const n =
      parseInt((await env.STATS.get(k)) || "0", 10) || 0;

    await env.STATS.put(k, String(n + 1));
  } catch (e) {}
}

/* ROUTER */

export default {
  async fetch(request, env, ctx) {
    const c = cfg(env);
    const url = new URL(request.url);

    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", {
        status: 405,
        headers: { allow: "GET, HEAD" },
      });
    }

    const path = url.pathname.replace(/\/+$/, "") || "/";

    if (path === "/healthz") {
      return new Response("ok", {
        headers: { "content-type": "text/plain" },
      });
    }

    let store;

    try {
      store = await loadStore(c, ctx);
    } catch (e) {
      return unavailable(c);
    }

    c.site = store.info || {};

    if (c.site.name) {
      c.storeName = c.site.name;
    }

    if (path === "/") {
      return homePage(c, store, url);
    }

    let m = path.match(/^\/a\/([^/]+)$/);

    if (m) {
      const app = store.apps.find(
        (a) => a.id === safeDecode(m[1])
      );

      if (!app) {
        return notFound(c, "This app was not found.");
      }

      return appPage(
        c,
        store,
        app,
        await getCount(env, app.id)
      );
    }

    m = path.match(/^\/i\/([^/]+)\/(icon|[ts]\d)$/);

    if (m) {
      const app = store.apps.find(
        (a) => a.id === safeDecode(m[1])
      );

      return app
        ? imageResponse(c, app, m[2])
        : notFound(c, "This image was not found.");
    }

    m = path.match(/^\/d\/([^/]+)\/([^/]+)$/);

    if (m) {
      const app = store.apps.find(
        (a) => a.id === safeDecode(m[1])
      );

      const plat = safeDecode(m[2]);

      const build =
        app && PLATFORMS.some((p) => p.id === plat)
          ? app.builds[plat]
          : null;

      if (!build) {
        return notFound(c, "This download was not found.");
      }

      /* SELECT REQUESTED VERSION */
      let pick = build;
      const rawV = str(url.searchParams.get("v"));

      if (rawV !== "") {
        const wantV = parseInt(rawV, 10);

        if (!Number.isFinite(wantV) || wantV <= 0) {
          return notFound(c, "Invalid version requested.");
        }

        if (wantV !== build.version) {
          const foundOld = build.history.find(
            (h) => Number(h.version) === wantV
          );

          if (!foundOld) {
            return notFound(c, "This version was not found.");
          }

          pick = foundOld;
        }
      }

      const target = safeDownload(pick.url, c, app);

      if (!target) {
        return notFound(c, "This download is not available.");
      }

      if (
        request.method === "GET" &&
        env &&
        env.STATS &&
        ctx &&
        ctx.waitUntil
      ) {
        ctx.waitUntil(bump(env, app.id));
      }

      return new Response(null, {
        status: 302,
        headers: {
          location: target,
          "cache-control": "no-store",
          "referrer-policy": "no-referrer",
        },
      });
    }

    return notFound(c);
  },
};

function safeDecode(s) {
  try {
    return decodeURIComponent(s);
  } catch (e) {
    return "";
  }
}
