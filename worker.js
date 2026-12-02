/**
 * APP STORE (powered by SGV STUDIO) - public store page
 * (Cloudflare Worker, single file, no Wrangler / Node needed).
 *
 * Paste this whole file into: Workers & Pages -> your Worker -> Edit code -> Deploy.
 *
 * Reads apps.json from the central repo (SGVPROJECTS/sgv-app-store, main) and renders:
 *   /                store home: categories -> apps (?c= filters one category, ?q= searches name + description)
 *   /a/<id>          one app: Install / Download per platform (Android, Windows, Portable), screenshots, description
 *   /d/<id>/<plat>   302 redirect to that package on the app repo's GitHub release (supports ?v=<version> for older versions)
 *   /healthz         plain "ok" (for a quick check)
 *
 * Store name, publisher, developer info, support email, website and address come from the "store" object of apps.json
 * (admin app -> Store info). Download counts need the optional KV binding STATS (see wrangler.jsonc); without it the
 * page simply shows no download number. A count is raised each time /d/<id>/<plat> is opened (approximate).
 *
 * Optional settings (Worker -> Settings -> Variables): OWNER, REPO, BRANCH, PATH, STORE_NAME, GH_TOKEN (secret).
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

      const history = [];
      for (const h of arr(o.history).slice(0, 20)) {
        if (!h || typeof h !== "object" || !str(h.url) || !(Number(h.version) > 0)) continue;
        history.push({
          url: str(h.url),
          size: Number(h.size) > 0 ? Number(h.size) : 0,
          sha256: str(h.sha256),
          version: Number(h.version),
          vname: str(h.vname),
          uploadedAt: str(h.uploadedAt || h.createdAt || h.timestamp),
        });
      }

      builds[p.id] = {
        url: str(o.url),
        size: Number(o.size) > 0 ? Number(o.size) : 0,
        sha256: str(o.sha256),
        version: Number(o.version) > 0 ? Number(o.version) : 0,
        vname: str(o.vname),
        history,
      };
    }
    const shots = [];
    for (const sh of arr(x.shots).slice(0, 8)) {
      const url = str(sh && sh.url);
      if (!url) continue;
      shots.push({ url, w: Number(sh.w) > 0 ? Math.round(Number(sh.w)) : 0, h: Number(sh.h) > 0 ? Math.round(Number(sh.h)) : 0 });
    }
    apps.push({
      id,
      name: str(x.name) || id,
      category: str(x.category),
      desc: str(x.desc).slice(0, 1000),
      shots,
      repo: str(x.repo) || "sgvapp-" + id,
      icon: str(x.icon),
      thumb: (arr(x.thumbs).map((t) => str(t)).filter(Boolean)[0]) || str(x.thumb),
      builds,
    });
  }
  // a category with no visible app is not shown; an app of an unknown category goes to "Others"
  const known = new Set(cats.map((k) => k.id));
  for (const a of apps) if (!known.has(a.category)) a.category = "";
  const st = root && root.store && typeof root.store === "object" ? root.store : {};
  const email = str(st.email).slice(0, 100);
  const website = str(st.website).slice(0, 200);
  const info = {
    name: str(st.name).slice(0, 30),
    publisher: str(st.publisher).slice(0, 60),
    about: str(st.about).slice(0, 1000),
    email: /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email) ? email : "",
    website: /^https:\/\/[^\s"'<>]+$/.test(website) ? website : "",
    address: str(st.address).slice(0, 200),
  };
  return { cats, apps, info };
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
function str(v) {
  if (typeof v === "number" && Number.isFinite(v)) return String(v).trim();
  return typeof v === "string" ? v.trim() : "";
}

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

function versionDate(b) {
  const raw = str(b && b.uploadedAt);
  if (!raw) return "";
  const d = new Date(raw);
  if (!Number.isFinite(d.getTime())) return "";
  return "Uploaded " + new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Asia/Kolkata",
  }).format(d);
}

/* ----------------------------------------------------------------- pages */

const POWERED_BY = "SGV STUDIO";

const CSS = `:root{--bg:#fff;--card:#fff;--text:#1f1f1f;--muted:#5f6368;--line:#e1e3e6;--brand:#0b57d0;--brand-text:#fff;--chip:#eef2fa;--bar:#f3f6fc;--sh:0 1px 3px rgba(0,0,0,.12)} @media (prefers-color-scheme:dark){:root{--bg:#131314;--card:#1e1f20;--text:#e3e3e3;--muted:#a8abb0;--line:#3c4043;--brand:#a8c7fa;--brand-text:#062e6f;--chip:#282a2c;--bar:#1b1c1d;--sh:0 1px 3px rgba(0,0,0,.5)}} *{box-sizing:border-box;-webkit-tap-highlight-color:transparent} [hidden]{display:none!important} html{scroll-behavior:smooth} body{margin:0;background:var(--bg);color:var(--text);font:14px/1.4 "Google Sans",Roboto,system-ui,-apple-system,Segoe UI,sans-serif} a{color:inherit;text-decoration:none} img.fd{opacity:0;transition:opacity .3s}img.fd.in{opacity:1} @keyframes up{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}} .wrap{max-width:860px;margin:0 auto;padding:0 14px} .top{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--line)} .top .in{max-width:860px;margin:0 auto;padding:8px 14px;display:flex;align-items:center;gap:10px} .brand{flex:none;font-weight:700;font-size:1rem;letter-spacing:.03em;color:var(--brand)} .search{flex:1;min-width:0;display:flex;align-items:center;background:var(--bar);border-radius:999px;padding:0 4px 0 14px;transition:box-shadow .2s} .search:focus-within{box-shadow:0 0 0 2px var(--brand)} .search input{flex:1;min-width:0;border:0;background:transparent;color:var(--text);font:inherit;padding:8px 0;outline:0} .search button{flex:none;border:0;background:transparent;color:var(--muted);padding:6px;display:flex;cursor:pointer} .search svg{width:18px;height:18px;fill:currentColor} .chips{display:flex;gap:6px;overflow-x:auto;padding:10px 0 2px;scrollbar-width:none} .chip{flex:none;padding:5px 13px;border-radius:999px;border:1px solid var(--line);font-size:.85rem;transition:background .15s,transform .1s} .chip:hover{background:var(--chip)}.chip:active{transform:scale(.95)} .chip.on{background:var(--chip);border-color:var(--chip);color:var(--brand);font-weight:600} .sh-h{font-size:1.02rem;font-weight:600;margin:16px 0 8px} h2.cat-h{font-size:.95rem;margin:16px 0 8px;color:var(--muted);font-weight:600} .tstrip{display:flex;gap:12px;overflow-x:auto;scroll-snap-type:x mandatory;padding:2px 2px 10px;scrollbar-width:thin} .tc{position:relative;flex:0 0 80%;max-width:330px;scroll-snap-align:start;animation:up .35s both} .tcat{font-size:.72rem;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:var(--brand);margin:0 2px 5px} .tc .media{position:relative;display:block;border-radius:14px;overflow:hidden;background:var(--chip);box-shadow:var(--sh);aspect-ratio:16/9;transition:transform .2s,box-shadow .2s} .tc .media:hover{transform:translateY(-2px);box-shadow:0 4px 12px rgba(0,0,0,.2)} .tc .media:active{transform:scale(.98)} .tc .media img.tm{width:100%;height:100%;object-fit:cover;display:block} .tc .mi{position:absolute;left:8px;top:8px} .tc .mi .ico{width:38px;height:38px;font-size:1.1rem;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.35)} .tc .tb{display:flex;align-items:center;gap:8px;margin-top:8px} .tc .tn{flex:1;min-width:0} .tc .tn b{display:block;font-size:.95rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap} .tc .tn span{display:block;color:var(--muted);font-size:.78rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap} .ibtn{flex:none;background:var(--brand);color:var(--brand-text);padding:7px 18px;border-radius:999px;font-weight:600;font-size:.85rem;transition:transform .1s,filter .15s} .ibtn:hover{filter:brightness(1.1)}.ibtn:active{transform:scale(.94)} .tc .shr{position:absolute;right:8px;top:26px} .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:8px} .cw{position:relative} .card{display:flex;align-items:center;gap:10px;border:1px solid var(--line);border-radius:12px;padding:9px 46px 9px 9px;background:var(--card);transition:background .15s,transform .1s;animation:up .35s both} .card:hover{background:var(--chip)}.card:active{transform:scale(.985)} .ico{flex:none;width:44px;height:44px;border-radius:22%;background:var(--chip);color:var(--brand);display:flex;align-items:center;justify-content:center;font-weight:700;font-size:1.2rem;overflow:hidden} .ico img{width:100%;height:100%;object-fit:cover} .card .t{min-width:0;flex:1 1 0} .card h3{margin:0;font-size:.94rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap} .card .pub{color:var(--brand);font-size:.78rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis} .card .sub{color:var(--muted);font-size:.76rem;margin-top:1px} .thumb{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:12px;background:var(--chip)} .shr{flex:none;display:inline-flex;align-items:center;justify-content:center;width:30px;height:30px;border-radius:50%;border:0;background:rgba(255,255,255,.92);color:#0b57d0;cursor:pointer;padding:0;box-shadow:var(--sh);transition:transform .1s} .shr:hover{transform:scale(1.1)}.shr:active{transform:scale(.9)} .shr svg{width:16px;height:16px;fill:currentColor} .cw>.shr{position:absolute;right:8px;top:50%;margin-top:-15px;background:var(--bar);color:var(--brand);box-shadow:none} .hero .shr{margin-left:auto;background:var(--bar);color:var(--brand);box-shadow:none} .toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);background:#323232;color:#fff;padding:8px 16px;border-radius:999px;font-size:.85rem;z-index:20;opacity:0;pointer-events:none;transition:opacity .2s} .toast.on{opacity:1} .empty{padding:40px 10px;text-align:center;color:var(--muted)} .found{color:var(--muted);font-size:.85rem;margin:12px 0 4px} .found a{color:var(--brand)} .back{display:inline-block;margin:10px 0 2px;color:var(--brand);font-size:.88rem} .hero{display:flex;gap:14px;align-items:flex-start;margin:8px 0 14px} .hero .ico{width:68px;height:68px;font-size:1.8rem} .hero h1{margin:0;font-size:1.3rem;line-height:1.2} .hero .pub{display:inline-block;margin-top:4px;color:var(--brand);font-weight:600;font-size:.88rem} .hero .sub{color:var(--muted);font-size:.8rem;margin-top:1px} .stats{display:flex;align-items:stretch;margin:4px 0 14px} .stats .s{flex:1;text-align:center;padding:2px 6px;border-left:1px solid var(--line)} .stats .s:first-child{border-left:0} .stats b{display:block;font-size:.95rem} .stats span{color:var(--muted);font-size:.76rem} .install{display:block;text-align:center;background:var(--brand);color:var(--brand-text);padding:10px 18px;border-radius:999px;font-weight:600;font-size:.95rem;transition:transform .1s,filter .15s} .install:hover{filter:brightness(1.1)}.install:active{transform:scale(.98)} .avail{text-align:center;color:var(--muted);font-size:.78rem;margin:6px 0 12px} details.more{margin:0 0 8px} details.more>summary{cursor:pointer;color:var(--brand);padding:4px 2px;font-weight:600;font-size:.88rem} .row{border:1px solid var(--line);border-radius:12px;padding:10px;margin:6px 0} .row .tp{display:flex;align-items:center;justify-content:space-between;gap:10px} .row .pn{font-weight:600} .row .meta{color:var(--muted);font-size:.8rem} .old-row{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:8px;padding-top:8px;border-top:1px dashed var(--line)} .btn{display:inline-block;border:1px solid var(--line);color:var(--brand);padding:6px 14px;border-radius:999px;font-weight:600;font-size:.85rem;white-space:nowrap} .sec{display:flex;align-items:center;font-size:1.02rem;margin:20px 0 8px;font-weight:600} .shots{display:flex;gap:8px;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:6px} .shots a{flex:none;scroll-snap-align:start} .shots img{display:block;height:260px;width:auto;max-width:none;border-radius:12px;border:1px solid var(--line);background:var(--chip)} .shots img.land{height:150px} .desc{white-space:pre-wrap;margin:0} .pills{display:flex;flex-wrap:wrap;gap:8px;margin:14px 0 0} .pill{padding:6px 14px;border-radius:10px;border:1px solid var(--line);font-size:.85rem} .dev{border:1px solid var(--line);border-radius:12px;padding:12px} .dev .who{font-weight:600} .dev p{margin:6px 0 0;white-space:pre-wrap;color:var(--muted)} .dev ul{list-style:none;margin:10px 0 0;padding:0} .dev li{padding:5px 0;border-top:1px solid var(--line)} .dev li a{color:var(--brand)} details.sum{margin-top:8px;color:var(--muted);font-size:.8rem} summary{cursor:pointer} code{display:block;word-break:break-all;margin-top:4px;font:11px/1.4 ui-monospace,Menlo,Consolas,monospace;color:var(--text)} footer{margin-top:30px;border-top:1px solid var(--line);background:var(--bar);padding:18px 0 24px;color:var(--muted);font-size:.82rem} footer .cols{display:flex;flex-wrap:wrap;gap:18px 34px} footer .cols>div{min-width:180px;flex:1 1 200px} footer b{display:block;color:var(--text);margin-bottom:4px} footer p{margin:0 0 3px;white-space:pre-wrap} footer a{color:var(--brand)} footer .pw{margin-top:16px;padding-top:12px;border-top:1px solid var(--line);display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px} @media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important;scroll-behavior:auto!important}}`;

const SEARCH_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 14h-.8l-.3-.3A6.5 6.5 0 1 0 14 15.5l.3.3v.8l5 5 1.5-1.5-5-5zm-6 0a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9z"/></svg>';

const SHARE_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11c.54.5 1.25.81 2.04.81 1.66 0 3-1.34 3-3s-1.34-3-3-3-3 1.34-3 3c0 .24.04.47.09.7L8.04 9.81C7.5 9.31 6.79 9 6 9c-1.66 0-3 1.34-3 3s1.34 3 3 3c.79 0 1.5-.31 2.04-.81l7.12 4.16c-.05.21-.08.43-.08.65 0 1.61 1.31 2.92 2.92 2.92s2.92-1.31 2.92-2.92-1.31-2.92-2.92-2.92z"/></svg>';

function shareBtn(app, c) {
  return `<button type="button" class="shr" data-share="/a/${esc(encodeURIComponent(app.id))}" data-title="${esc(app.name + " - " + c.storeName)}" ` +
    `data-text="${esc("Get " + app.name + " on " + c.storeName)}" aria-label="Share ${esc(app.name)}" title="Share">${SHARE_SVG}</button>`;
}

const SHARE_JS = `<script>(function(){var t;function toast(m){var e=document.getElementById("toast");if(!e)return;e.textContent=m;e.className="toast on";clearTimeout(t);t=setTimeout(function(){e.className="toast"},2200)}function copy(u){if(navigator.clipboard&&window.isSecureContext){return navigator.clipboard.writeText(u).then(function(){toast("Link copied")},function(){old(u)})}old(u)}function old(u){var a=document.createElement("textarea");a.value=u;a.setAttribute("readonly","");a.style.cssText="position:fixed;top:0;left:0;opacity:0";document.body.appendChild(a);a.select();var ok=false;try{ok=document.execCommand("copy")}catch(e){}document.body.removeChild(a);toast(ok?"Link copied":"Copy failed: "+u)}var imgs=document.images;for(var i=0;i<imgs.length;i++){(function(im){if(im.complete)return;im.classList.add("fd");var d=function(){im.classList.add("in")};im.addEventListener("load",d);im.addEventListener("error",d)})(imgs[i])}var qi=document.querySelector(".search input");if(qi&&document.querySelector("[data-s]")){qi.addEventListener("input",function(){var n=qi.value.trim().toLowerCase(),cs=document.querySelectorAll("[data-s]"),secs=document.querySelectorAll("[data-sec]"),shown=0,k;for(k=0;k<cs.length;k++){var h=n&&cs[k].getAttribute("data-s").indexOf(n)<0;cs[k].hidden=!!h;if(!h)shown++}for(k=0;k<secs.length;k++){secs[k].hidden=!secs[k].querySelector("[data-s]:not([hidden])")}var nm=document.getElementById("nomatch");if(nm)nm.hidden=!(n&&!shown)})}document.addEventListener("click",function(ev){var b=ev.target.closest&&ev.target.closest("[data-share]");if(!b)return;ev.preventDefault();ev.stopPropagation();var u=new URL(b.getAttribute("data-share"),location.origin).toString();if(navigator.share){navigator.share({title:b.getAttribute("data-title")||"",text:b.getAttribute("data-text")||"",url:u}).catch(function(e){if(e&&e.name!=="AbortError")copy(u)})}else{copy(u)}})})();</script>`;

function searchBar(q) {
  return `<form class="search" action="/" method="get" role="search"><input type="search" name="q" value="${esc(q)}" ` +
    `placeholder="Search apps" maxlength="60" autocomplete="off" aria-label="Search apps"><button type="submit" aria-label="Search">${SEARCH_SVG}</button></form>`;
}

function footerHtml(c) {
  const s = c.site || {};
  const left = `<div><b>${esc(c.storeName)}</b>` +
    `<p>${esc(s.publisher || "")}</p>` + (s.about ? `<p>${esc(s.about.length > 220 ? s.about.slice(0, 220) + "\u2026" : s.about)}</p>` : "") + `</div>`;
  let contact = "";
  if (s.email) contact += `<p>Support: <a href="mailto:${esc(s.email)}">${esc(s.email)}</a></p>`;
  if (s.website) contact += `<p>Website: <a href="${esc(s.website)}" rel="noopener noreferrer" target="_blank">${esc(s.website.replace(/^https:\/\//, ""))}</a></p>`;
  if (s.address) contact += `<p>${esc(s.address)}</p>`;
  const right = contact ? `<div><b>Contact</b>${contact}</div>` : "";
  const links = `<div><b>Browse</b><p><a href="/">All apps</a></p></div>`;
  const year = new Date().getFullYear();
  return `<footer><div class="wrap"><div class="cols">${left}${right}${links}</div>` +
    `<div class="pw"><span>\u00a9 ${year} ${esc(s.publisher || c.storeName)}</span><span>Powered by ${esc(POWERED_BY)}</span></div></div></footer>`;
}

/** Link-preview tags (WhatsApp, Telegram, Facebook, X ...): title, description and the app's image. */
function metaTags(c, title, m) {
  if (!m) return "";
  let h = `<meta property="og:type" content="website"><meta property="og:site_name" content="${esc(c.storeName)}">` +
    `<meta property="og:title" content="${esc(m.title)}"><meta property="og:url" content="${esc(m.url)}">` +
    `<meta name="description" content="${esc(m.desc)}"><meta property="og:description" content="${esc(m.desc)}">`;
  if (m.image) h += `<meta property="og:image" content="${esc(m.image)}"><meta name="twitter:card" content="${m.wide ? "summary_large_image" : "summary"}"><meta name="twitter:image" content="${esc(m.image)}">`;
  return h;
}

function page(c, title, body, status, q, meta) {
  const nb = new Uint8Array(12);
  crypto.getRandomValues(nb);
  const nonce = btoa(String.fromCharCode.apply(null, nb));
  const js = SHARE_JS.replace("<script>", `<script nonce="${nonce}">`);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${esc(title)}</title>${metaTags(c, title, meta)}<style>${CSS}</style></head><body><div class="top"><div class="in"><a class="brand" href="/">${esc(c.storeName)}</a>${searchBar(q || "")}</div></div><main class="wrap">${body}</main>${footerHtml(c)}<div id="toast" class="toast" role="status" aria-live="polite"></div>${js}</body></html>`;
  return new Response(html, {
    status: status || 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=60",
      "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; img-src 'self' https://github.com https://*.githubusercontent.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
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

/** Thumbnail (wide cover image) must be a release asset of the same repo, else none is shown. */
function thumbHtml(app, c) {
  const src = app.thumb ? safeDownload(app.thumb, c, app) : null;
  if (!src) return "";
  return `<img class="thumb" src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
}

function catName(store, id) {
  const k = store.cats.find((x) => x.id === id);
  return k ? k.name : "Others";
}

/** First package a visitor should get: Android, else the first one that exists and is a valid release link. */
function primaryBuild(app, c) {
  for (const p of PLATFORMS) {
    const b = app.builds[p.id];
    if (b && safeDownload(b.url, c, app)) return { p, b };
  }
  return null;
}

function fmtCount(n) {
  if (n < 1000) return String(n);
  if (n < 1000000) return Math.floor(n / 100) / 10 + "K+";
  return Math.floor(n / 100000) / 10 + "M+";
}

function searchText(a, store, c) {
  return (a.name + " " + a.desc + " " + catName(store, a.category) + " " + ((c.site && c.site.publisher) || "")).toLowerCase();
}

/** Compact list row (icon, name, platforms, share). Never shows the thumbnail: that is what the preview cards are for. */
function cardHtml(a, store, c) {
  const pr = primaryBuild(a, c);
  const plats = PLATFORMS.filter((p) => a.builds[p.id] && safeDownload(a.builds[p.id].url, c, a)).map((p) => p.name);
  const sub = plats.length ? [plats.join(" · "), pr && fmtSize(pr.b.size)].filter(Boolean).join(" · ") : "No package yet";
  const pub = (c.site && c.site.publisher) || "";
  return `<div class="cw" data-s="${esc(searchText(a, store, c))}"><a class="card" href="/a/${encodeURIComponent(a.id)}">${iconHtml(a, c)}<div class="t"><h3>${esc(a.name)}</h3>` +
    (pub ? `<div class="pub">${esc(pub)}</div>` : "") + `<div class="sub">${esc(sub)}</div></div></a>${shareBtn(a, c)}</div>`;
}

function hasThumb(a, c) { return !!(a.thumb && safeDownload(a.thumb, c, a)); }

/** Thumbnail preview card: category on top, thumbnail with the app icon at its top-left, Install button below. */
function thumbCardHtml(a, store, c) {
  const pr = primaryBuild(a, c);
  const plats = PLATFORMS.filter((p) => a.builds[p.id] && safeDownload(a.builds[p.id].url, c, a)).map((p) => p.name);
  const sub = plats.length ? [plats.join(" · "), pr && fmtSize(pr.b.size)].filter(Boolean).join(" · ") : "No package yet";
  const href = "/a/" + encodeURIComponent(a.id);
  const btn = pr
    ? `<a class="ibtn" href="/d/${encodeURIComponent(a.id)}/${pr.p.id}" rel="nofollow">${actionLabel(pr.p.id, pr.b)}</a>`
    : `<a class="ibtn" href="${href}">View</a>`;
  return `<div class="tc" data-s="${esc(searchText(a, store, c))}"><div class="tcat">${esc(catName(store, a.category))}</div>` +
    `<a class="media" href="${href}" aria-label="${esc(a.name)}"><img class="tm" src="${esc(safeDownload(a.thumb, c, a))}" alt="" loading="lazy" referrerpolicy="no-referrer">` +
    `<span class="mi">${iconHtml(a, c)}</span></a>` + shareBtn(a, c) +
    `<div class="tb"><a class="tn" href="${href}"><b>${esc(a.name)}</b><span>${esc(sub)}</span></a>${btn}</div></div>`;
}

function byName(a, b) { return a.name.localeCompare(b.name); }

function homePage(c, store, url) {
  const q = str(url.searchParams.get("q")).slice(0, 60);

  // search: flat LIST preview over all apps (name + description + category + publisher, case-insensitive)
  if (q) {
    const needle = q.toLowerCase();
    const hits = store.apps.filter((a) => searchText(a, store, c).includes(needle)).sort(byName);
    let body = `<p class="found">${hits.length} ${hits.length === 1 ? "result" : "results"} for \u201c${esc(q)}\u201d \u00b7 <a href="/">Clear</a></p>`;
    body += hits.length
      ? `<section class="grid">${hits.map((a) => cardHtml(a, store, c)).join("")}</section>`
      : `<div class="empty">No app matches your search.</div>`;
    return page(c, q + " - " + c.storeName, body, 200, q);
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
  const inCat = (a) => !active || (active === "_others" ? a.category === "" : a.category === active);

  let body = shownCats.length ? `<nav class="chips">${chips}</nav>` : "";

  // 1) thumbnail previews: apps that have a thumbnail (grouped by category order, category label on every card)
  const featured = [];
  for (const k of shownCats) {
    for (const a of store.apps.filter((x) => (k.id === "_others" ? x.category === "" : x.category === k.id)).sort(byName)) {
      if (inCat(a) && hasThumb(a, c)) featured.push(a);
    }
  }
  if (featured.length) {
    body += `<section data-sec><h2 class="sh-h">Featured</h2><div class="tstrip">${featured.map((a) => thumbCardHtml(a, store, c)).join("")}</div></section>`;
  }

  // 2) list preview: only apps WITHOUT a thumbnail (an app is never shown twice)
  let any = featured.length > 0;
  let list = "";
  for (const k of shownCats) {
    if (active && active !== k.id) continue;
    const apps = store.apps
      .filter((a) => (k.id === "_others" ? a.category === "" : a.category === k.id) && !hasThumb(a, c))
      .sort(byName);
    if (!apps.length) continue;
    any = true;
    list += `<section data-sec><h2 class="cat-h">${esc(k.name)}</h2><div class="grid">${apps.map((a) => cardHtml(a, store, c)).join("")}</div></section>`;
  }
  if (list) body += (featured.length ? `<h2 class="sh-h">All apps</h2>` : "") + list;
  if (!any) body += `<div class="empty">No apps in the store yet.</div>`;
  body += `<div class="empty" id="nomatch" hidden>No app matches your search.</div>`;
  return page(c, c.storeName, body);
}

function shotsHtml(app, c) {
  let out = "";
  for (const sh of app.shots) {
    const src = safeDownload(sh.url, c, app);
    if (!src) continue;
    const dims = sh.w && sh.h ? ` width="${sh.w}" height="${sh.h}"` : "";
    const cls = sh.w && sh.h && sh.w > sh.h ? ' class="land"' : "";
    out += `<a href="${esc(src)}" target="_blank" rel="noopener noreferrer"><img${cls}${dims} src="${esc(src)}" alt="Screenshot of ${esc(app.name)}" loading="lazy" referrerpolicy="no-referrer"></a>`;
  }
  return out ? `<div class="shots">${out}</div>` : "";
}

function devHtml(c) {
  const s = c.site || {};
  if (!s.publisher && !s.about && !s.email && !s.website && !s.address) return "";
  let h = `<h2 class="sec" id="dev">Developer info</h2><div class="dev">`;
  if (s.publisher) h += `<div class="who">${esc(s.publisher)}</div>`;
  if (s.about) h += `<p>${esc(s.about)}</p>`;
  let li = "";
  if (s.email) li += `<li>Support email: <a href="mailto:${esc(s.email)}">${esc(s.email)}</a></li>`;
  if (s.website) li += `<li>Website: <a href="${esc(s.website)}" rel="noopener noreferrer" target="_blank">${esc(s.website.replace(/^https:\/\//, ""))}</a></li>`;
  if (s.address) li += `<li>Address: ${esc(s.address)}</li>`;
  if (li) h += `<ul>${li}</ul>`;
  return h + `</div>`;
}

function appPage(c, store, app, downloads, origin) {
  const pr = primaryBuild(app, c);
  const pub = (c.site && c.site.publisher) || "";
  let body = `<a class="back" href="/${app.category ? "?c=" + encodeURIComponent(app.category) : ""}">&larr; ${esc(catName(store, app.category))}</a>`;
  body += `<div class="hero">${iconHtml(app, c)}<div><h1>${esc(app.name)}</h1>` +
    (pub ? `<a class="pub" href="#dev">${esc(pub)}</a>` : "") +
    `<div class="sub">${esc(catName(store, app.category))}</div></div>${shareBtn(app, c)}</div>`;

  if (pr) {
    const avail = PLATFORMS.filter((p) => app.builds[p.id] && safeDownload(app.builds[p.id].url, c, app));
    const hasAnyHistory = avail.some((p) => app.builds[p.id].history.some((h) => safeDownload(h.url, c, app)));
    const stats = [];
    const ver = versionText(pr.b);
    if (ver) stats.push([ver.replace(/^release /, "#"), "Version"]);
    if (pr.b.size) stats.push([fmtSize(pr.b.size), "Size"]);
    if (downloads !== null && downloads !== undefined) stats.push([fmtCount(downloads), "Downloads"]);
    else stats.push([String(avail.length), avail.length === 1 ? "Platform" : "Platforms"]);
    body += `<div class="stats">${stats.map((x) => `<div class="s"><b>${esc(x[0])}</b><span>${esc(x[1])}</span></div>`).join("")}</div>`;
    body += `<a class="install" href="/d/${encodeURIComponent(app.id)}/${pr.p.id}" rel="nofollow">${actionLabel(pr.p.id, pr.b)}${avail.length > 1 ? " \u00b7 " + pr.p.name : ""}</a>`;
    body += `<div class="avail">Available for ${esc(avail.map((p) => p.name).join(", "))}</div>`;
    if (avail.length > 1 || pr.b.sha256 || hasAnyHistory) {
      let rows = "";
      for (const p of avail) {
        const b = app.builds[p.id];
        const meta = [versionText(b), fmtSize(b.size)].filter(Boolean).join(" \u00b7 ");
        rows += `<div class="row"><div class="tp"><div><div class="pn">${p.name}</div><div class="meta">${esc(meta)}</div></div>` +
          `<a class="btn" href="/d/${encodeURIComponent(app.id)}/${p.id}" rel="nofollow">${actionLabel(p.id, b)}</a></div>`;
        if (b.sha256) rows += `<details class="sum"><summary>SHA-256</summary><code>${esc(b.sha256)}</code></details>`;

        const olds = b.history.filter((h) => safeDownload(h.url, c, app));
        if (olds.length) {
          rows += `<details class="sum"><summary>Older versions (${olds.length})</summary>`;
          for (const h of olds) {
            const hm = [versionText(h), fmtSize(h.size), versionDate(h)].filter(Boolean).join(" \u00b7 ");
            rows += `<div class="old-row"><div class="meta">${esc(hm)}</div>` +
              `<a class="btn" href="/d/${encodeURIComponent(app.id)}/${p.id}?v=${encodeURIComponent(h.version)}" rel="nofollow">${actionLabel(p.id, h)}</a></div>`;
          }
          rows += `</details>`;
        }

        rows += `</div>`;
      }
      const sumLabel = avail.length > 1 ? "All downloads" : hasAnyHistory ? "Older versions" : "Checksum";
      body += `<details class="more"><summary>${sumLabel}</summary>${rows}</details>`;
    }
  } else {
    body += `<div class="empty">No package has been published for this app yet.</div>`;
  }

  const th = thumbHtml(app, c);
  if (th) body += `<div style="margin:14px 0 0">${th}</div>`;
  const shots = shotsHtml(app, c);
  if (shots) body += `<div style="margin-top:18px">${shots}</div>`;
  if (app.desc) body += `<h2 class="sec">About this app</h2><p class="desc">${esc(app.desc)}</p>`;
  let pills = `<a class="pill" href="/${app.category ? "?c=" + encodeURIComponent(app.category) : ""}">${esc(catName(store, app.category))}</a>`;
  for (const p of PLATFORMS) if (app.builds[p.id] && safeDownload(app.builds[p.id].url, c, app)) pills += `<span class="pill">${p.name}</span>`;
  body += `<div class="pills">${pills}</div>`;
  body += devHtml(c);
  const hasThumb = !!(app.thumb && safeDownload(app.thumb, c, app));
  const hasIcon = !!safeIcon(app.icon, c, app);
  const plats = PLATFORMS.filter((p) => app.builds[p.id] && safeDownload(app.builds[p.id].url, c, app)).map((p) => p.name);
  const desc = (app.desc || (plats.length ? "Download " + app.name + " for " + plats.join(", ") + "." : app.name)).replace(/\s+/g, " ").slice(0, 200);
  const meta = {
    title: app.name + " - " + c.storeName,
    desc,
    url: origin + "/a/" + encodeURIComponent(app.id),
    image: hasThumb ? origin + "/i/" + encodeURIComponent(app.id) + "/thumb" : hasIcon ? origin + "/i/" + encodeURIComponent(app.id) + "/icon" : "",
    wide: hasThumb,
  };
  return page(c, app.name + " - " + c.storeName, body, 200, "", meta);
}

function notFound(c, text) {
  return page(c, "Not found - " + c.storeName,
    `<div class="empty">${esc(text || "This page does not exist.")}<br><br><a class="back" href="/">&larr; Back to the store</a></div>`, 404);
}

function unavailable(c) {
  return page(c, c.storeName,
    `<div class="empty">The store list cannot be loaded right now. Please try again in a minute.</div>`, 503);
}

/* ------------------------------------------------------- download counter */

/** Total downloads of an app, or null when the KV binding STATS is not set up. */
async function getCount(env, id) {
  if (!env || !env.STATS) return null;
  try {
    const v = await env.STATS.get("dl:" + id);
    const n = parseInt(v || "0", 10);
    return n > 0 ? n : 0;
  } catch (e) { return null; }
}

/** +1 (approximate: two downloads at the same instant can count as one). Never throws. */
async function bump(env, id) {
  try {
    const k = "dl:" + id;
    const n = parseInt((await env.STATS.get(k)) || "0", 10) || 0;
    await env.STATS.put(k, String(n + 1));
  } catch (e) { /* counting must never break a download */ }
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
    try { store = await loadStore(c, ctx); } catch (e) { return unavailable(c); }
    c.site = store.info || {};
    if (c.site.name) c.storeName = c.site.name;

    if (path === "/") return homePage(c, store, url);

    let m = path.match(/^\/a\/([^/]+)$/);
    if (m) {
      const app = store.apps.find((a) => a.id === safeDecode(m[1]));
      if (!app) return notFound(c, "This app was not found.");
      return appPage(c, store, app, await getCount(env, app.id), url.origin);
    }

    // app image through this Worker (crawlers like WhatsApp do not follow GitHub's download redirects reliably)
    m = path.match(/^\/i\/([^/]+)\/(icon|thumb)$/);
    if (m) {
      const app = store.apps.find((a) => a.id === safeDecode(m[1]));
      const src = app ? safeDownload(m[2] === "icon" ? app.icon : app.thumb, c, app) : null;
      if (!src) return new Response("Not found", { status: 404 });
      const hdr = { "User-Agent": "sgv-app-store-worker" };
      if (c.token) hdr.Authorization = "Bearer " + c.token;
      const up = await fetch(src, { headers: hdr, redirect: "follow", cf: { cacheTtl: 86400, cacheEverything: true } });
      if (!up.ok) return new Response("Not found", { status: 404 });
      const ct = (up.headers.get("content-type") || "").toLowerCase();
      const ext = new URL(src).pathname.toLowerCase();
      const type = ct.startsWith("image/") ? ct : ext.endsWith(".png") ? "image/png" : ext.endsWith(".webp") ? "image/webp" : "image/jpeg";
      return new Response(up.body, { headers: { "content-type": type, "cache-control": "public, max-age=86400", "x-content-type-options": "nosniff" } });
    }

    m = path.match(/^\/d\/([^/]+)\/([^/]+)$/);
    if (m) {
      const app = store.apps.find((a) => a.id === safeDecode(m[1]));
      const plat = safeDecode(m[2]);
      const build = app && PLATFORMS.some((p) => p.id === plat) ? app.builds[plat] : null;
      if (!build) return notFound(c, "This download was not found.");

      let pick = build;
      const rawV = str(url.searchParams.get("v"));
      if (rawV !== "") {
        const wantV = parseInt(rawV, 10);
        if (!Number.isFinite(wantV) || wantV <= 0) {
          return notFound(c, "This version was not found.");
        }
        if (wantV !== build.version) {
          const foundOld = build.history.find((h) => Number(h.version) === wantV);
          if (!foundOld) return notFound(c, "This version was not found.");
          pick = foundOld;
        }
      }

      const target = safeDownload(pick.url, c, app);
      if (!target) return notFound(c, "This download is not available.");
      if (request.method === "GET" && env && env.STATS && ctx && ctx.waitUntil) ctx.waitUntil(bump(env, app.id));
      return new Response(null, { status: 302, headers: { location: target, "cache-control": "no-store", "referrer-policy": "no-referrer" } });
    }

    return notFound(c);
  },
};

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch (e) { return ""; }
}
