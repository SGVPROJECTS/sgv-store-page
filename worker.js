/**
 * SGV APPS (powered by SGV STUDIO) - public store page (Cloudflare Worker, single file, no Wrangler / Node needed).
 * Paste this whole file into: Workers & Pages -> your Worker -> Edit code -> Deploy.
 *
 * Reads apps.json from the central repo (SGVPROJECTS/sgv-app-store, main) and renders:
 *   /                 store home: categories that have many apps (BIG_CATEGORY_MIN or more) get their own section;
 *                     every other app is gathered in one "More apps" section. Everything is a list preview (icon + name),
 *                     thumbnails are only shown on the app's own page.
 *                     ?c=<categoryId> shows one category fully, ?q=<text> searches name + description
 *   /a/<appId>        one app: Install / Download with live progress, screenshots, description
 *   /d/<appId>/<plat> 302 redirect to that package on the app repo's GitHub release (no-JS fallback)
 *   /f/<appId>/<plat> same file streamed through this Worker (used by the live progress bar)
 *   /healthz          plain "ok"
 *
 * apps.json additions (all optional):
 *   store : "photo" (https image URL), "role", "facebook", "instagram", "github" (handle, @handle, or a link with or
 *           without https://). These show as buttons in the footer and on every app page.
 *           if "photo" is empty and "github" is set, the GitHub avatar is used.
 *
 * Optional settings (Worker -> Settings -> Variables): OWNER, REPO, BRANCH, PATH, STORE_NAME, GH_TOKEN (secret).
 * Optional KV binding STATS = download counter.
 */

const DEFAULTS = {
  OWNER: "SGVPROJECTS",
  REPO: "sgv-app-store",
  BRANCH: "main",
  PATH: "apps.json",
  STORE_NAME: "SGV APPS",
};

const PLATFORMS = [
  { id: "android", name: "Android", icon: "android" },
  { id: "windows", name: "Windows", icon: "windows" },
  { id: "portable", name: "Portable", icon: "usb" },
];

const PHOTO_HOSTS = ["github.com", "avatars.githubusercontent.com", "raw.githubusercontent.com", "user-images.githubusercontent.com"];

const FRESH_SECONDS = 60;
let lastGood = null;

// A category with at least this many apps gets its own section on the home page.
// Apps of smaller categories are listed together under "More apps".
const BIG_CATEGORY_MIN = 3;

/* ------------------------------------------------------------------ icons */

const ICONS = {
  search: "M15.5 14h-.8l-.3-.3A6.5 6.5 0 1 0 14 15.5l.3.3v.8l5 5 1.5-1.5-5-5zm-6 0a4.5 4.5 0 1 1 0-9 4.5 4.5 0 0 1 0 9z",
  download: "M5 20h14v-2H5v2zM19 9h-4V3H9v6H5l7 7 7-7z",
  android: "M6 18c0 .55.45 1 1 1h1v3.5c0 .83.67 1.5 1.5 1.5s1.5-.67 1.5-1.5V19h2v3.5c0 .83.67 1.5 1.5 1.5s1.5-.67 1.5-1.5V19h1c.55 0 1-.45 1-1V8H6v10zM3.5 8C2.67 8 2 8.67 2 9.5v7c0 .83.67 1.5 1.5 1.5S5 17.33 5 16.5v-7C5 8.67 4.33 8 3.5 8zm17 0c-.83 0-1.5.67-1.5 1.5v7c0 .83.67 1.5 1.5 1.5s1.5-.67 1.5-1.5v-7c0-.83-.67-1.5-1.5-1.5zm-4.97-5.84l1.3-1.3c.2-.2.2-.51 0-.71-.2-.2-.51-.2-.71 0l-1.48 1.48C13.85 1.23 12.95 1 12 1c-.96 0-1.86.23-2.66.63L7.85.15c-.2-.2-.51-.2-.71 0-.2.2-.2.51 0 .71l1.31 1.31C6.97 3.26 6 5.01 6 7h12c0-1.99-.97-3.75-2.47-4.84zM10 5H9V4h1v1zm5 0h-1V4h1v1z",
  windows: "M3 5.5l7.5-1v7H3v-6zm0 13l7.5 1v-7H3v6zM11.5 4.4L21 3v8.5h-9.5V4.4zm0 15.2V12.5H21V21l-9.5-1.4z",
  usb: "M15 7v4h1v2h-3V5h2l-3-4-3 4h2v8H8v-2.07c.7-.37 1.2-1.08 1.2-1.93 0-1.21-.99-2.2-2.2-2.2-1.21 0-2.2.99-2.2 2.2 0 .85.5 1.56 1.2 1.93V13c0 1.11.89 2 2 2h3v3.05c-.71.37-1.2 1.1-1.2 1.95 0 1.22.99 2.2 2.2 2.2 1.21 0 2.2-.98 2.2-2.2 0-.85-.49-1.58-1.2-1.95V15h3c1.11 0 2-.89 2-2v-2h1V7h-4z",
  mail: "M20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4l-8 5-8-5V6l8 5 8-5v2z",
  globe: "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm6.93 6h-2.95a15.65 15.65 0 0 0-1.38-3.56A8.03 8.03 0 0 1 18.93 8zM12 4.04c.83 1.2 1.48 2.53 1.91 3.96h-3.82c.43-1.43 1.08-2.76 1.91-3.96zM4.26 14C4.1 13.36 4 12.69 4 12s.1-1.36.26-2h3.38c-.08.66-.14 1.32-.14 2s.06 1.34.14 2H4.26zm.82 2h2.95c.32 1.25.78 2.45 1.38 3.56A7.987 7.987 0 0 1 5.08 16zm2.95-8H5.08a7.987 7.987 0 0 1 4.33-3.56A15.65 15.65 0 0 0 8.03 8zM12 19.96c-.83-1.2-1.48-2.53-1.91-3.96h3.82c-.43 1.43-1.08 2.76-1.91 3.96zM14.34 14H9.66c-.09-.66-.16-1.32-.16-2s.07-1.35.16-2h4.68c.09.65.16 1.32.16 2s-.07 1.34-.16 2zm.25 5.56c.6-1.11 1.06-2.31 1.38-3.56h2.95a8.03 8.03 0 0 1-4.33 3.56zM16.36 14c.08-.66.14-1.32.14-2s-.06-1.34-.14-2h3.38c.16.64.26 1.31.26 2s-.1 1.36-.26 2h-3.38z",
  pin: "M12 2C8.13 2 5 5.13 5 9c0 5.25 7 13 7 13s7-7.75 7-13c0-3.87-3.13-7-7-7zm0 9.5a2.5 2.5 0 0 1 0-5 2.5 2.5 0 0 1 0 5z",
  github: "M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.1.79-.25.79-.56v-2c-3.2.7-3.87-1.37-3.87-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.03 1.76 2.69 1.25 3.35.96.1-.74.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.28 1.18-3.09-.12-.29-.51-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.62 1.59.23 2.76.11 3.05.74.81 1.18 1.83 1.18 3.09 0 4.42-2.69 5.39-5.25 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z",
  facebook: "M22 12a10 10 0 1 0-11.56 9.88v-6.99H7.9V12h2.54V9.8c0-2.5 1.49-3.89 3.77-3.89 1.09 0 2.24.2 2.24.2v2.46h-1.26c-1.24 0-1.63.77-1.63 1.56V12h2.78l-.44 2.89h-2.34v6.99A10 10 0 0 0 22 12z",
  instagram: "M7 2h10a5 5 0 0 1 5 5v10a5 5 0 0 1-5 5H7a5 5 0 0 1-5-5V7a5 5 0 0 1 5-5zm0 2a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h10a3 3 0 0 0 3-3V7a3 3 0 0 0-3-3H7zm5 3.5a4.5 4.5 0 1 1 0 9 4.5 4.5 0 0 1 0-9zm0 2a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM17.25 5.5a1.25 1.25 0 1 1 0 2.5 1.25 1.25 0 0 1 0-2.5z",
  back: "M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z",
  chevron: "M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z",
  clock: "M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z",
  tag: "M21.41 11.58l-9-9A2 2 0 0 0 11 2H4a2 2 0 0 0-2 2v7c0 .55.22 1.05.59 1.42l9 9c.36.36.86.58 1.41.58.55 0 1.05-.22 1.41-.59l7-7c.37-.36.59-.86.59-1.41 0-.55-.23-1.06-.59-1.42zM5.5 7C4.67 7 4 6.33 4 5.5S4.67 4 5.5 4 7 4.67 7 5.5 6.33 7 5.5 7z",
  storage: "M2 20h20v-4H2v4zm2-3h2v2H4v-2zM2 4v4h20V4H2zm4 3H4V5h2v2zm-4 7h20v-4H2v4zm2-3h2v2H4v-2z",
  shield: "M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4zm-2 16l-4-4 1.41-1.41L10 14.17l6.59-6.59L18 9l-8 8z",
  history: "M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6c0-3.87 3.13-7 7-7s7 3.13 7 7-3.13 7-7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.954 8.954 0 0 0 13 21a9 9 0 0 0 0-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z",
  close: "M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z",
  check: "M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-2 15l-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z",
  apps: "M4 8h4V4H4v4zm6 12h4v-4h-4v4zm-6 0h4v-4H4v4zm0-6h4v-4H4v4zm6 0h4v-4h-4v4zm6-10v4h4V4h-4zm-6 4h4V4h-4v4zm6 6h4v-4h-4v4zm0 6h4v-4h-4v4z",
  save: "M17 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V7l-4-4zm-5 16a3 3 0 1 1 0-6 3 3 0 0 1 0 6zm3-10H5V5h10v4z",
  info: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z",
  person: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z",
  retry: "M17.65 6.35A7.96 7.96 0 0 0 12 4a8 8 0 1 0 7.74 10h-2.08A6 6 0 1 1 12 6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z",
  image: "M21 19V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2zM8.5 13.5l2.5 3 3.5-4.5 4.5 6H5l3.5-4.5z",
  share: "M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7a3.3 3.3 0 0 0 0-1.4l7.05-4.11A3 3 0 1 0 15 5c0 .24.04.47.09.7L8.04 9.81a3 3 0 1 0 0 4.38l7.12 4.16c-.05.21-.08.43-.08.65a2.92 2.92 0 1 0 2.92-2.92z",
};

function ic(name, cls) {
  const d = ICONS[name] || "";
  return `<svg class="ic${cls ? " " + cls : ""}" viewBox="0 0 24 24" aria-hidden="true"><path ${name === "instagram" ? 'fill-rule="evenodd" ' : ""}d="${d}"/></svg>`;
}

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
    url = `https://api.github.com/repos/${c.owner}/${c.repo}/contents/${c.path}?ref=${encodeURIComponent(c.branch)}`;
    headers.Authorization = "Bearer " + c.token;
    headers.Accept = "application/vnd.github.raw+json";
  } else {
    // ?cb= changes every minute, so GitHub's own raw cache (about 5 min) cannot keep serving an old apps.json
    url = `https://raw.githubusercontent.com/${c.owner}/${c.repo}/${c.branch}/${c.path}?cb=${Math.floor(Date.now() / (FRESH_SECONDS * 1000))}`;
  }
  const res = await fetch(url, { headers, cf: { cacheTtl: FRESH_SECONDS, cacheEverything: true } });
  if (!res.ok) throw new Error("apps.json: HTTP " + res.status);
  return parseStore(await res.text());
}

const SOCIAL = {
  facebook: { label: "Facebook", hosts: ["facebook.com", "fb.com", "fb.me"], base: "https://www.facebook.com/" },
  instagram: { label: "Instagram", hosts: ["instagram.com", "instagr.am"], base: "https://www.instagram.com/" },
  github: { label: "GitHub", hosts: ["github.com"], base: "https://github.com/" },
};

/**
 * Social handle -> { url, h } or null. Accepts "name", "@name", "facebook.com/name", "www.instagram.com/name/"
 * and full https:// links (query strings and #parts are dropped). The link must belong to that site.
 */
function social(v, kind) {
  const def = SOCIAL[kind];
  v = str(v).slice(0, 200);
  if (!def || !v) return null;
  if (/^(https?:\/\/|www\.|m\.|[a-z0-9-]+(\.[a-z0-9-]+)+\/)/i.test(v)) {
    let u;
    try { u = new URL(/^https?:\/\//i.test(v) ? v : "https://" + v); } catch (e) { return null; }
    if (u.username || u.password) return null;
    const host = u.hostname.toLowerCase().replace(/^(www|m|mobile|web)\./, "");
    if (!def.hosts.includes(host)) return null;
    const segs = u.pathname.split("/").filter(Boolean);
    const seg = segs[0] || "";
    const keepQuery = kind === "facebook" && seg === "profile.php";
    const url = "https://" + u.hostname + u.pathname + (keepQuery ? u.search : "");
    const ok = /^[A-Za-z0-9._-]{1,50}$/.test(seg.replace(/^@/, "")) && !keepQuery;
    return { url, h: ok ? "@" + seg.replace(/^@/, "") : def.label };
  }
  const h = v.replace(/^@/, "").replace(/\/+$/, "");
  if (!/^[A-Za-z0-9._-]{1,50}$/.test(h)) return null;
  return { url: def.base + h, h: "@" + h };
}

function photoUrl(v, gh) {
  v = str(v);
  if (v) {
    try {
      const u = new URL(v);
      if (u.protocol === "https:" && !u.username && !u.password && PHOTO_HOSTS.includes(u.hostname)) return u.toString();
    } catch (e) { /* ignore */ }
    return "";
  }
  if (gh && /^@[A-Za-z0-9._-]+$/.test(gh.h)) return `https://github.com/${gh.h.slice(1)}.png`;
  return "";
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
    if (!/^[a-z0-9][a-z0-9_-]{0,29}$/.test(id) || seenApp.has(id)) continue;
    if (x.visible === false) continue;
    seenApp.add(id);
    const builds = {};
    const b = x.builds && typeof x.builds === "object" ? x.builds : {};
    for (const p of PLATFORMS) {
      const o = b[p.id];
      if (!o || typeof o !== "object" || !str(o.url)) continue;
      const history = [];
      for (const h of arr(o.history)) {
        if (!h || typeof h !== "object" || !str(h.url) || !(Number(h.version) > 0)) continue;
        if (isHidden(h)) continue;   // hidden by the owner (admin app): not listed, not downloadable
        history.push({
          url: str(h.url),
          size: Number(h.size) > 0 ? Number(h.size) : 0,
          sha256: str(h.sha256),
          version: Number(h.version),
          vname: str(h.vname),
          uploadedAt: Number(h.uploadedAt) > 0 ? Number(h.uploadedAt) : 0,
        });
      }
      builds[p.id] = {
        url: str(o.url),
        size: Number(o.size) > 0 ? Number(o.size) : 0,
        sha256: str(o.sha256),
        version: Number(o.version) > 0 ? Number(o.version) : 0,
        vname: str(o.vname),
        uploadedAt: Number(o.uploadedAt) > 0 ? Number(o.uploadedAt) : 0,
        history,
      };
    }
    const thumbs = [];
    for (const t of [str(x.thumb), ...arr(x.thumbs).map(str)]) if (t && !thumbs.includes(t) && thumbs.length < 8) thumbs.push(t);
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
      thumbs,
      builds,
    });
  }
  const known = new Set(cats.map((k) => k.id));
  for (const a of apps) if (!known.has(a.category)) a.category = "";
  const st = root && root.store && typeof root.store === "object" ? root.store : {};
  const email = str(st.email).slice(0, 100);
  const website = str(st.website).slice(0, 200);
  const gh = social(st.github, "github");
  const info = {
    publisher: str(st.publisher).slice(0, 60),
    role: str(st.role).slice(0, 40),
    about: str(st.about).slice(0, 1000),
    email: /^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(email) ? email : "",
    website: /^https:\/\/[^\s"'<>]+$/.test(website) ? website : "",
    address: str(st.address).slice(0, 200),
    photo: photoUrl(st.photo, gh),
    facebook: social(st.facebook, "facebook"),
    instagram: social(st.instagram, "instagram"),
    github: gh,
  };
  return { cats, apps, info };
}

async function loadStore(c, ctx) {
  const cache = caches.default;
  const key = new Request(`https://sgv-store-cache.invalid/v3/${c.owner}/${c.repo}/${c.branch}/${c.path}`);
  const hit = await cache.match(key);
  if (hit) {
    try {
      const data = await hit.json();
      lastGood = { data, at: Date.now() };
      return data;
    } catch (e) { /* fall through */ }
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
    if (lastGood) return lastGood.data;
    throw e;
  }
}

/* --------------------------------------------------------------- helpers */

function arr(v) { return Array.isArray(v) ? v : []; }
function str(v) { return typeof v === "string" ? v.trim() : ""; }
function enc(s) { return encodeURIComponent(s); }

/** hidden flag of an old version: true / "true" / 1 (the admin app writes true) */
function isHidden(h) {
  const v = h && h.hidden;
  return v === true || v === 1 || (typeof v === "string" && v.trim().toLowerCase() === "true");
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

function safeDownload(url, c, app) {
  let u;
  try { u = new URL(url); } catch (e) { return null; }
  if (u.protocol !== "https:" || u.hostname !== "github.com" || u.username || u.password) return null;
  const prefix = `/${c.owner}/${app.repo}/releases/download/`;
  if (!u.pathname.toLowerCase().startsWith(prefix.toLowerCase()) || u.pathname.length === prefix.length) return null;
  if (u.pathname.includes("..")) return null;
  return u.toString();
}

function isApk(url) {
  try { return new URL(url).pathname.toLowerCase().endsWith(".apk"); } catch (e) { return false; }
}

function actionLabel(platform, build) {
  return platform === "android" && isApk(build.url) ? "Install" : "Download";
}

function fileName(url) {
  try {
    const last = new URL(url).pathname.split("/").pop() || "download";
    return decodeURIComponent(last.replace(/%(?![0-9a-fA-F]{2})/g, "%25")).replace(/[^\w.\- ()]/g, "_") || "download";
  } catch (e) { return "download"; }
}

function versionText(b) {
  if (b.vname) return "v" + b.vname;
  return b.version ? "release " + b.version : "";
}

function versionDate(b) {
  if (!b.uploadedAt) return "";
  try {
    return new Intl.DateTimeFormat("en-IN", {
      year: "numeric", month: "short", day: "numeric",
      hour: "2-digit", minute: "2-digit", hour12: true, timeZone: "Asia/Kolkata"
    }).format(new Date(b.uploadedAt)) + " IST";
  } catch (e) { return ""; }
}

async function fillDates(c, app) {
  const builds = Object.values(app.builds || {});
  const items = [];
  for (const b of builds) { items.push(b); for (const h of b.history) items.push(h); }
  const need = items.filter((x) => !x.uploadedAt && safeDownload(x.url, c, app));
  if (!need.length) return;
  const tags = new Map();
  const headers = { "User-Agent": "sgv-app-store-worker", Accept: "application/vnd.github+json" };
  if (c.token) headers.Authorization = "Bearer " + c.token;
  for (const x of need) {
    let u, tag, file;
    try {
      u = new URL(x.url);
      const parts = u.pathname.split("/");
      tag = decodeURIComponent(parts[5] || ""); file = decodeURIComponent(parts.slice(6).join("/"));
    } catch (e) { continue; }
    if (!tag || !file) continue;
    if (!tags.has(tag)) {
      tags.set(tag, fetch(`https://api.github.com/repos/${c.owner}/${app.repo}/releases/tags/${encodeURIComponent(tag)}`,
        { headers, cf: { cacheTtl: 86400, cacheEverything: true } })
        .then((r) => (r.ok ? r.json() : null)).then((j) => (j && Array.isArray(j.assets) ? j.assets : [])).catch(() => []));
    }
    const assets = await tags.get(tag);
    const a = assets.find((y) => y && y.name === file);
    const t = a ? Date.parse(a.created_at || a.updated_at || "") : NaN;
    if (t > 0) x.uploadedAt = t;
  }
}

/* ----------------------------------------------------------------- styles */

const POWERED_BY = "SGV STUDIO";

const FONTS_HREF = "https://fonts.googleapis.com/css2?family=Orbitron:wght@600;800&family=Rajdhani:wght@500;600;700&display=swap";

const CSS = `
:root{
--bg:#fbfaff;--card:#fff;--text:#1a1a24;--muted:#626577;--line:#e4e1f2;--brand:#6a3df0;--brand-text:#fff;
--chip:#f0ecff;--bar:#f4f1ff;--cyan:#0891b2;--green:#15894b;--amber:#c2570c;--shadow:0 1px 3px rgba(40,20,120,.08)}
@media (prefers-color-scheme:dark){:root{
--bg:#0e0d16;--card:#171525;--text:#e8e6f5;--muted:#9a98b2;--line:#2b2842;--brand:#a58bff;--brand-text:#1a0f4d;
--chip:#231f3a;--bar:#14121f;--cyan:#4fd8f2;--green:#5be39a;--amber:#ffb454;--shadow:none}}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html{font-size:14px}
body{margin:0;background:var(--bg);color:var(--text);font:500 1rem/1.4 "Rajdhani","Segoe UI",system-ui,-apple-system,Roboto,sans-serif}
a{color:inherit;text-decoration:none}
button{font:inherit;color:inherit}
.ic{width:1.15em;height:1.15em;fill:currentColor;flex:none;vertical-align:-.2em}
.wrap{max-width:860px;margin:0 auto;padding:0 12px}
.gf{font-family:"Orbitron","Rajdhani",sans-serif}

.top{position:sticky;top:0;z-index:5;background:var(--bg);border-bottom:1px solid var(--line)}
.top .in{max-width:860px;margin:0 auto;padding:7px 12px;display:flex;align-items:center;gap:10px}
.brand{flex:none;display:flex;align-items:center;gap:6px;font-family:"Orbitron",sans-serif;font-weight:800;font-size:.9rem;letter-spacing:.06em;color:var(--brand)}
.brand .ic{width:1.3em;height:1.3em}
.search{flex:1;min-width:0;display:flex;align-items:center;background:var(--bar);border:1px solid var(--line);border-radius:999px;padding:0 4px 0 12px}
.search input{flex:1;min-width:0;border:0;background:transparent;color:var(--text);font:inherit;font-size:.95rem;padding:6px 0;outline:0}
.search button{flex:none;border:0;background:transparent;color:var(--muted);padding:5px;display:flex;cursor:pointer}
.search .ic{width:18px;height:18px}

.cat{margin-top:16px}
.ch{display:flex;align-items:center;justify-content:space-between;margin-bottom:7px}
.ch h2{margin:0;display:flex;align-items:center;gap:6px;font-family:"Orbitron",sans-serif;font-size:.74rem;font-weight:800;letter-spacing:.07em;text-transform:uppercase}
.ch h2 .ic{color:var(--brand)}
.ch .all{display:flex;align-items:center;color:var(--brand);font-size:.85rem;font-weight:700}
.ch .all .ic{width:1.3em;height:1.3em}

.lrow::-webkit-scrollbar,.shots::-webkit-scrollbar,.tstrip::-webkit-scrollbar{display:none}
.lrow{display:grid;grid-auto-flow:column;grid-template-rows:repeat(3,auto);grid-auto-columns:min(250px,84%);gap:4px 10px;overflow-x:auto;scroll-snap-type:x proximity;margin-top:6px;padding-bottom:4px;scrollbar-width:none}
.lrow .lc{scroll-snap-align:start}
.lc{display:flex;align-items:center;gap:9px;padding:6px 4px;border-radius:12px}
.lc:active{background:var(--chip)}
.lc>.ic{color:var(--muted);width:1.3em;height:1.3em}
.gl{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:4px 10px;margin-top:8px}
.t{min-width:0;flex:1 1 0}
.t h3{margin:0;font-size:.98rem;font-weight:700;line-height:1.2;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.t .pub{color:var(--brand);font-size:.8rem;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.t .sub{display:flex;align-items:center;gap:5px;color:var(--muted);font-size:.78rem;margin-top:1px;white-space:nowrap;overflow:hidden}
.t .sub .ic{width:12px;height:12px}
.ico{flex:none;width:44px;height:44px;border-radius:22%;background:var(--chip);color:var(--brand);display:flex;align-items:center;justify-content:center;font-family:"Orbitron",sans-serif;font-weight:800;font-size:1.1rem;overflow:hidden}
.ico.s{width:32px;height:32px;font-size:.85rem}
.ico img{width:100%;height:100%;object-fit:cover}
.empty{padding:40px 10px;text-align:center;color:var(--muted)}
.found{color:var(--muted);font-size:.85rem;margin:12px 0 4px}
.found a{color:var(--brand)}
.back{display:inline-flex;align-items:center;gap:4px;margin:10px 0 2px;color:var(--brand);font-size:.9rem;font-weight:700}

.hero{display:flex;gap:13px;align-items:center;margin:10px 0 12px}
.hero .ico{width:68px;height:68px;font-size:1.7rem}
.hero h1{margin:0;font-family:"Orbitron",sans-serif;font-size:1.05rem;line-height:1.25}
.hero .pub{display:inline-block;margin-top:3px;color:var(--brand);font-weight:700;font-size:.9rem}
.hero .sub{color:var(--muted);font-size:.82rem}
.hero .hi{flex:1;min-width:0}
.shr{flex:none;align-self:flex-start;width:40px;height:40px;border-radius:50%;border:1px solid var(--line);background:var(--card);display:flex;align-items:center;justify-content:center;padding:0;cursor:pointer}
.shr .ic{width:20px;height:20px;color:var(--brand)}
.shbox{display:flex;flex-wrap:wrap;gap:7px;margin:0 0 12px;padding:10px;border:1px solid var(--line);border-radius:12px;background:var(--bar)}
.shbox[hidden]{display:none}
.shbox a,.shbox button{display:inline-flex;align-items:center;gap:5px;padding:6px 13px;border-radius:99px;border:1px solid var(--line);background:var(--card);font-weight:700;font-size:.85rem;cursor:pointer}
.shbox input{width:100%;min-width:0;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--text);font:inherit;font-size:.82rem;padding:6px 8px}
.stats{display:flex;align-items:stretch;margin:4px 0 14px;border:1px solid var(--line);border-radius:12px;background:var(--card);padding:8px 0}
.stats .s{flex:1;text-align:center;padding:0 6px;border-left:1px solid var(--line)}
.stats .s:first-child{border-left:0}
.stats b{display:flex;align-items:center;justify-content:center;gap:4px;font-size:.95rem}
.stats span{color:var(--muted);font-size:.76rem}
.stats .s:nth-child(1) b{color:var(--brand)}.stats .s:nth-child(2) b{color:var(--green)}.stats .s:nth-child(3) b{color:var(--cyan)}

a.install,a.btn{display:inline-flex;align-items:center;justify-content:center;gap:7px;font-weight:700}
a.install{width:100%;background:var(--brand);color:var(--brand-text);padding:10px 16px;border-radius:999px;font-size:1rem;letter-spacing:.03em;text-transform:uppercase}
a.btn{border:1px solid var(--line);color:var(--brand);padding:5px 13px;border-radius:999px;font-size:.88rem;white-space:nowrap;background:var(--card)}
.avail{display:flex;align-items:center;justify-content:center;gap:6px;color:var(--muted);font-size:.8rem;margin:7px 0 12px}
details.more{margin:0 0 8px}
details.more>summary{cursor:pointer;display:flex;align-items:center;gap:6px;color:var(--brand);padding:5px 2px;font-weight:700;font-size:.92rem}
summary{cursor:pointer}
.row{border:1px solid var(--line);border-radius:12px;padding:10px;margin:7px 0;background:var(--card)}
.row .tp{display:flex;align-items:center;justify-content:space-between;gap:10px}
.row .pn{display:flex;align-items:center;gap:6px;font-weight:700;font-size:.98rem}
.row .pn .ic{color:var(--brand)}
.meta{display:flex;flex-wrap:wrap;gap:2px 11px;margin-top:3px}
.meta span{display:inline-flex;align-items:center;gap:4px;line-height:1.3}
.meta .ic{width:12px;height:12px}
.m-v{color:var(--brand);font-size:.86rem;font-weight:700}
.m-s{color:var(--green);font-size:.78rem;font-weight:600}
.m-d{color:var(--amber);font-size:.72rem;font-weight:500}
details.sum{margin-top:8px;color:var(--muted);font-size:.8rem}
details.sum summary{display:flex;align-items:center;gap:5px;font-weight:600}
code{display:block;word-break:break-all;margin-top:4px;font:11px/1.4 ui-monospace,Menlo,Consolas,monospace;color:var(--text)}
.olds .tp{margin-top:7px;padding-top:7px;border-top:1px dashed var(--line)}

.prog{margin-top:9px;padding:9px 10px;border:1px solid var(--line);border-radius:12px;background:var(--bar)}
.prog[hidden]{display:none}
.prog .pt{display:flex;align-items:center;justify-content:space-between;font-size:.85rem;font-weight:700}
.prog .pl{display:flex;align-items:center;gap:5px}
.prog .pl.ok{color:var(--green)}
.prog .pp{color:var(--brand);font-family:"Orbitron",sans-serif;font-size:.78rem}
.bar{height:7px;border-radius:99px;background:var(--line);overflow:hidden;margin:7px 0 5px}
.bar i{display:block;height:100%;width:0;border-radius:99px;background:linear-gradient(90deg,var(--brand),var(--cyan));transition:width .15s linear}
.bar.ind i{width:40%!important;animation:ind 1.1s ease-in-out infinite}
@keyframes ind{0%{margin-left:-40%}100%{margin-left:100%}}
.prog .pm{display:flex;align-items:center;justify-content:space-between;color:var(--muted);font-size:.76rem}
.prog button{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--line);background:var(--card);border-radius:999px;padding:4px 11px;cursor:pointer;font-weight:700;font-size:.8rem}
.prog button.save{width:100%;justify-content:center;background:var(--green);border-color:var(--green);color:#fff;padding:9px;font-size:.95rem;margin-top:3px}
.prog .err{color:var(--amber);font-size:.85rem;font-weight:600;display:flex;align-items:center;gap:5px}
.prog .acts{display:flex;gap:8px;margin-top:7px}

.sec{display:flex;align-items:center;gap:6px;font-family:"Orbitron",sans-serif;font-size:.76rem;letter-spacing:.07em;text-transform:uppercase;margin:20px 0 8px;font-weight:800}
.sec .ic{color:var(--brand)}
.tstrip{display:flex;gap:8px;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:4px}
.tstrip a{flex:none;scroll-snap-align:start;width:min(250px,76%)}
.tstrip.one a{width:min(340px,100%)}
.tstrip img{display:block;width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:12px;border:1px solid var(--line);background:var(--chip)}
.shots{display:flex;gap:8px;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:6px}
.shots a{flex:none;scroll-snap-align:start}
.shots img{display:block;height:250px;width:auto;max-width:none;border-radius:12px;border:1px solid var(--line);background:var(--chip)}
.shots img.land{height:150px}
.desc{white-space:pre-wrap;margin:0;font-size:.95rem}
.pills{display:flex;flex-wrap:wrap;gap:7px;margin:14px 0 0}
.pill{display:inline-flex;align-items:center;gap:5px;padding:5px 12px;border-radius:99px;border:1px solid var(--line);font-size:.85rem;font-weight:600;background:var(--card)}
.pill .ic{color:var(--brand)}

.dev{border:1px solid var(--line);border-radius:14px;padding:12px;background:var(--card)}
.ci{display:flex;gap:8px;align-items:flex-start;padding:5px 0;font-size:.9rem;word-break:break-word}
.ci .ic{color:var(--brand);margin-top:2px}
.ci a{color:var(--brand);font-weight:600}
.ci.pl2{color:var(--muted);white-space:pre-wrap}

.av{flex:none;width:62px;height:62px;border-radius:50%;padding:3px;background:conic-gradient(var(--brand),var(--cyan),var(--green),var(--brand))}
.avi{position:relative;width:100%;height:100%;border-radius:50%;background:var(--chip);color:var(--brand);overflow:hidden;display:flex;align-items:center;justify-content:center;font-family:"Orbitron",sans-serif;font-weight:800;font-size:1.3rem;border:2px solid var(--bg)}
.avi img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.soc{display:inline-flex;align-items:center;gap:6px;padding:5px 12px 5px 9px;border-radius:99px;border:1px solid var(--line);background:var(--card);font-size:.84rem;font-weight:700;max-width:100%}
.soc span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.soc .ic{width:16px;height:16px}
.soc.fb .ic{color:#1877f2}.soc.ig .ic{color:#e1306c}.soc.gh .ic{color:var(--text)}
.socs{display:flex;flex-wrap:wrap;gap:7px}

footer{margin-top:30px;background:var(--bar);color:var(--muted);font-size:.9rem}
footer::before{content:"";display:block;height:3px;background:linear-gradient(90deg,var(--brand),var(--cyan),var(--green))}
footer .fin{padding:20px 0 14px}
footer .fd{display:flex;align-items:center;gap:13px}
footer .nm{font-family:"Orbitron",sans-serif;font-size:.95rem;font-weight:800;color:var(--text);line-height:1.2}
footer .rl{display:inline-flex;align-items:center;gap:5px;margin-top:3px;color:var(--brand);font-size:.8rem;font-weight:700;text-transform:uppercase;letter-spacing:.08em}
footer .ab{margin:12px 0 0;white-space:pre-wrap;line-height:1.45}
footer .fg{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:0 24px;margin-top:10px}
footer .socs{margin-top:12px}
footer .store{display:flex;align-items:center;gap:6px;margin-top:16px;padding-top:12px;border-top:1px solid var(--line);font-family:"Orbitron",sans-serif;font-size:.74rem;font-weight:800;letter-spacing:.08em;color:var(--text)}
footer .store .ic{color:var(--brand)}
footer .pw{display:flex;flex-wrap:wrap;justify-content:space-between;gap:4px;padding:10px 0 18px;border-top:1px solid var(--line);font-size:.8rem}
footer .pw b{color:var(--brand);font-weight:700}
`;

/* ------------------------------------------------------------------ script (live download) */

function dlScript() {
  return `(function(){
var SV=${JSON.stringify(ic("save"))},XV=${JSON.stringify(ic("close"))},RV=${JSON.stringify(ic("retry"))},CK=${JSON.stringify(ic("check"))},DL=${JSON.stringify(ic("download"))},WN=${JSON.stringify(ic("info"))};
function mb(n){return n>=1073741824?(n/1073741824).toFixed(2)+" GB":n>=1048576?(n/1048576).toFixed(1)+" MB":Math.max(1,Math.round(n/1024))+" KB";}
document.addEventListener("click",function(e){
 var a=e.target.closest&&e.target.closest("a.dl");
 if(!a||!window.fetch||!window.ReadableStream||!window.Blob||!window.AbortController)return;
 e.preventDefault();run(a);
});
function run(a){
 var z=a.closest("[data-dlz]");if(!z)return;
 var p=z.querySelector(".prog");if(!p||z.getAttribute("data-busy"))return;
 z.setAttribute("data-busy","1");a.style.display="none";p.hidden=false;
 var ctl=new AbortController(),name=a.getAttribute("data-name")||"download",expect=+a.getAttribute("data-size")||0;
 p.innerHTML='<div class="pt"><span class="pl">'+DL+'<span class="plt">Connecting\\u2026</span></span><span class="pp">0%</span></div><div class="bar ind"><i></i></div><div class="pm"><span class="px"></span><button type="button" class="cx">'+XV+'<span>Cancel</span></button></div>';
 var plt=p.querySelector(".plt"),pp=p.querySelector(".pp"),bar=p.querySelector(".bar"),fill=bar.firstChild,px=p.querySelector(".px");
 p.querySelector(".cx").onclick=function(){ctl.abort();};
 function reset(){z.removeAttribute("data-busy");a.style.display="";p.hidden=true;p.innerHTML="";}
 function fail(){
  p.innerHTML='<div class="err">'+WN+'<span>Download failed. Check your connection.</span></div><div class="acts"><button type="button" class="rt">'+RV+'<span>Retry</span></button><button type="button" class="cl">'+XV+'<span>Close</span></button></div>';
  p.querySelector(".rt").onclick=function(){reset();run(a);};
  p.querySelector(".cl").onclick=reset;
 }
 function done(chunks,got){
  var ext=name.split(".").pop().toLowerCase();
  var blob=new Blob(chunks,{type:ext==="apk"?"application/vnd.android.package-archive":"application/octet-stream"});
  var url=URL.createObjectURL(blob);
  p.innerHTML='<div class="pt"><span class="pl ok">'+CK+'<span>Download complete</span></span><span class="pp">100%</span></div><div class="bar"><i style="width:100%"></i></div><button type="button" class="save">'+SV+'<span>Save to device \\u00b7 '+mb(got)+'</span></button>';
  p.querySelector(".save").onclick=function(){
   var l=document.createElement("a");l.href=url;l.download=name;document.body.appendChild(l);l.click();l.remove();
  };
 }
 fetch(a.getAttribute("data-f"),{signal:ctl.signal,cache:"no-store"}).then(function(r){
  if(!r.ok||!r.body)throw new Error("http");
  var total=+r.headers.get("content-length")||expect,got=0,chunks=[],t0=Date.now(),rd=r.body.getReader();
  plt.textContent="Downloading\\u2026";
  if(total)bar.className="bar";
  function pump(){return rd.read().then(function(s){
   if(s.done)return;
   chunks.push(s.value);got+=s.value.length;
   var sec=(Date.now()-t0)/1000||1;
   if(total){var pc=Math.min(100,got/total*100);fill.style.width=pc+"%";pp.textContent=Math.floor(pc)+"%";}
   px.textContent=mb(got)+(total?" / "+mb(total):"")+" \\u00b7 "+mb(got/sec)+"/s";
   return pump();
  });}
  return pump().then(function(){done(chunks,got);});
 }).catch(function(){if(ctl.signal.aborted){reset();return;}fail();});
}
})();`;
}

/* ----------------------------------------------------------------- share */

/** Share panel, used when the browser has no native share sheet. */
function shareBox(c, app) {
  const link = (c.origin || "") + "/a/" + enc(app.id);
  const text = app.name + " - " + c.storeName;
  return `<div class="shbox" hidden>` +
    `<a href="${esc("https://wa.me/?text=" + enc(text + "\n" + link))}" target="_blank" rel="noopener noreferrer">WhatsApp</a>` +
    `<a href="${esc("https://t.me/share/url?url=" + enc(link) + "&text=" + enc(text))}" target="_blank" rel="noopener noreferrer">Telegram</a>` +
    `<button type="button" class="cpy">Copy link</button>` +
    `<input type="text" readonly value="${esc(link)}" aria-label="App link"></div>`;
}

function shareScript() {
  return `(function(){
var b=document.querySelector(".shr"),x=document.querySelector(".shbox");
if(!b||!x)return;
var i=x.querySelector("input"),y=x.querySelector(".cpy");
b.onclick=function(){
 if(navigator.share){
  navigator.share({title:b.getAttribute("data-title"),url:i.value}).catch(function(e){if(!e||e.name!=="AbortError")x.hidden=false;});
 }else x.hidden=!x.hidden;
};
function ok(){y.textContent="Copied \\u2713";setTimeout(function(){y.textContent="Copy link";},1800);}
function old(){i.focus();i.select();try{if(document.execCommand("copy"))ok();}catch(e){}}
y.onclick=function(){
 if(navigator.clipboard)navigator.clipboard.writeText(i.value).then(ok,old);else old();
};
})();`;
}

/* ----------------------------------------------------------------- pages */

function searchBar(q) {
  return `<form class="search" action="/" method="get" role="search"><input type="search" name="q" value="${esc(q)}" ` +
    `placeholder="Search apps" maxlength="60" autocomplete="off" aria-label="Search apps"><button type="submit" aria-label="Search">${ic("search")}</button></form>`;
}

function contactRows(s) {
  let h = "";
  if (s.email) h += `<div class="ci">${ic("mail")}<span><a href="mailto:${esc(s.email)}">${esc(s.email)}</a></span></div>`;
  if (s.website) h += `<div class="ci">${ic("globe")}<span><a href="${esc(s.website)}" rel="noopener noreferrer" target="_blank">${esc(s.website.replace(/^https:\/\//, ""))}</a></span></div>`;
  if (s.address) h += `<div class="ci pl2">${ic("pin")}<span>${esc(s.address)}</span></div>`;
  return h;
}

function socialPills(s) {
  const defs = [["facebook", "fb"], ["instagram", "ig"], ["github", "gh"]];
  let h = "";
  for (const [k, cls] of defs) {
    const v = s[k];
    if (v && v.url) h += `<a class="soc ${cls}" href="${esc(v.url)}" rel="noopener noreferrer nofollow" target="_blank" aria-label="${k}">${ic(k)}<span>${esc(v.h)}</span></a>`;
  }
  return h ? `<div class="socs">${h}</div>` : "";
}

function avatarHtml(s) {
  const letter = ((s.publisher || "?").trim().charAt(0) || "?").toUpperCase();
  const img = s.photo ? `<img src="/i/_dev/photo" alt="" loading="lazy" onerror="this.remove()">` : "";
  return `<div class="av"><div class="avi">${esc(letter)}${img}</div></div>`;
}

function footerHtml(c) {
  const s = c.site || {};
  const year = new Date().getFullYear();
  let dev = "";
  const hasDev = s.publisher || s.about || s.email || s.website || s.address || s.facebook || s.instagram || s.github;
  if (hasDev) {
    dev += `<div class="fd">${avatarHtml(s)}<div><div class="nm">${esc(s.publisher || c.storeName)}</div>` +
      `<div class="rl">${ic("person")}${esc(s.role || "Developer")}</div></div></div>`;
    if (s.about) dev += `<p class="ab">${esc(s.about)}</p>`;
    const rows = contactRows(s);
    if (rows) dev += `<div class="fg">${rows}</div>`;
    dev += socialPills(s);
  }
  return `<footer><div class="wrap"><div class="fin">${dev}` +
    `<div class="store">${ic("apps")}<span>${esc(c.storeName)}</span></div></div>` +
    `<div class="pw"><span>\u00a9 ${year} ${esc(s.publisher || c.storeName)}. All rights reserved.</span><span>Powered by <b>${esc(POWERED_BY)}</b></span></div></div></footer>`;
}

/** Link preview tags (WhatsApp, Telegram, Facebook, X ...): meta = { desc, image (path on this site), path }. */
function metaTags(c, title, meta) {
  meta = meta || {};
  const origin = c.origin || "";
  const desc = (meta.desc || "Download apps from " + c.storeName + ".").replace(/\s+/g, " ").trim().slice(0, 200);
  let h = `<meta name="description" content="${esc(desc)}">\n` +
    `<meta property="og:site_name" content="${esc(c.storeName)}">\n<meta property="og:type" content="website">\n` +
    `<meta property="og:title" content="${esc(title)}">\n<meta property="og:description" content="${esc(desc)}">\n`;
  if (origin) h += `<meta property="og:url" content="${esc(origin + (meta.path || "/"))}">\n`;
  if (origin && meta.image) {
    const img = origin + meta.image;
    h += `<meta property="og:image" content="${esc(img)}">\n<meta property="og:image:secure_url" content="${esc(img)}">\n` +
      `<meta name="twitter:card" content="${meta.wide ? "summary_large_image" : "summary"}">\n<meta name="twitter:image" content="${esc(img)}">\n`;
  } else h += `<meta name="twitter:card" content="summary">\n`;
  h += `<meta name="twitter:title" content="${esc(title)}">\n<meta name="twitter:description" content="${esc(desc)}">\n`;
  return h;
}

function page(c, title, body, status, q, script, meta) {
  const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#fbfaff" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0e0d16" media="(prefers-color-scheme: dark)">
<title>${esc(title)}</title>
${metaTags(c, title, meta)}<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${FONTS_HREF}">
<style>${CSS}</style>
</head><body>
<div class="top"><div class="in"><a class="brand" href="/">${ic("apps")}<span>${esc(c.storeName)}</span></a>${searchBar(q || "")}</div></div>
<main class="wrap">
${body}
</main>
${footerHtml(c)}
${script ? `<script>${script}</script>` : ""}
</body></html>`;
  return new Response(html, {
    status: status || 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "public, max-age=60",
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; " +
        "script-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

function imgSrc(app, kind, url, c) {
  if (!url || !safeDownload(url, c, app)) return null;
  const f = decodeURIComponent((new URL(url).pathname.split("/").pop() || "").replace(/%(?![0-9a-fA-F]{2})/g, "%25"));
  return `/i/${enc(app.id)}/${kind}?f=${enc(f)}`;
}

function iconHtml(app, c, small) {
  const cls = small ? "ico s" : "ico";
  const src = imgSrc(app, "icon", app.icon, c);
  if (src) return `<div class="${cls}"><img src="${esc(src)}" alt="" loading="lazy"></div>`;
  const letter = (app.name.trim().charAt(0) || "?").toUpperCase();
  return `<div class="${cls}">${esc(letter)}</div>`;
}

function thumbsHtml(app, c) {
  let out = "", n = 0;
  for (let i = 0; i < app.thumbs.length; i++) {
    const src = imgSrc(app, "t" + i, app.thumbs[i], c);
    if (!src) continue;
    n++;
    out += `<a href="${esc(src)}" target="_blank" rel="noopener noreferrer"><img src="${esc(src)}" alt="Thumbnail ${n} of ${esc(app.name)}" loading="lazy"></a>`;
  }
  return out ? `<div class="tstrip${n === 1 ? " one" : ""}">${out}</div>` : "";
}

function catName(store, id) {
  const k = store.cats.find((x) => x.id === id);
  return k ? k.name : "Others";
}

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

function subLine(a, c) {
  const pr = primaryBuild(a, c);
  const plats = PLATFORMS.filter((p) => a.builds[p.id] && safeDownload(a.builds[p.id].url, c, a));
  if (!plats.length) return "No package yet";
  const size = pr ? fmtSize(pr.b.size) : "";
  return plats.map((p) => ic(p.icon)).join("") + (size ? `<span>${esc(size)}</span>` : "");
}

function listCard(a, c) {
  const pub = (c.site && c.site.publisher) || "";
  return `<a class="lc" href="/a/${enc(a.id)}">${iconHtml(a, c)}<div class="t"><h3>${esc(a.name)}</h3>` +
    (pub ? `<div class="pub">${esc(pub)}</div>` : "") + `<div class="sub">${subLine(a, c)}</div></div>${ic("chevron")}</a>`;
}

function byName(a, b) { return a.name.localeCompare(b.name); }

/** Wrapped list of list-preview cards (used for one category, "More apps" and search results). */
function listBlock(list, c) {
  return `<div class="gl">${list.map((a) => listCard(a, c)).join("")}</div>`;
}

function homePage(c, store, url) {
  const q = str(url.searchParams.get("q")).slice(0, 60);

  if (q) {
    const needle = q.toLowerCase();
    const pub = (c.site && c.site.publisher) || "";
    const hits = store.apps
      .filter((a) => (a.name + " " + a.desc + " " + catName(store, a.category) + " " + pub).toLowerCase().includes(needle))
      .sort(byName);
    let body = `<p class="found">${hits.length} ${hits.length === 1 ? "result" : "results"} for \u201c${esc(q)}\u201d \u00b7 <a href="/">Clear</a></p>`;
    body += hits.length ? listBlock(hits, c) : `<div class="empty">No app matches your search.</div>`;
    return page(c, q + " - " + c.storeName, body, 200, q);
  }

  const inCat = (id) => store.apps.filter((a) => a.category === id).sort(byName);
  const wanted = str(url.searchParams.get("c"));

  // big categories = their own section; every other app (small or unknown category) goes to "More apps"
  const big = store.cats.filter((k) => inCat(k.id).length >= BIG_CATEGORY_MIN);
  const bigIds = new Set(big.map((k) => k.id));
  const rest = store.apps.filter((a) => !bigIds.has(a.category)).sort(byName);

  if (wanted) {
    const k = store.cats.find((x) => x.id === wanted);
    const list = k ? inCat(k.id) : wanted === "_more" ? rest : [];
    if (list.length) {
      const title = k ? k.name : "More apps";
      let body = `<a class="back" href="/">${ic("back")}All apps</a>`;
      body += `<div class="cat"><div class="ch"><h2>${ic("apps")}${esc(title)}</h2></div>${listBlock(list, c)}</div>`;
      return page(c, title + " - " + c.storeName, body);
    }
  }

  let body = "";
  for (const k of big) {
    body += `<section class="cat"><div class="ch"><h2>${ic("apps")}${esc(k.name)}</h2>` +
      `<a class="all" href="/?c=${enc(k.id)}">All${ic("chevron")}</a></div>` +
      `<div class="lrow">${inCat(k.id).map((a) => listCard(a, c)).join("")}</div></section>`;
  }
  if (rest.length) {
    body += `<section class="cat"><div class="ch"><h2>${ic("apps")}${big.length ? "More apps" : "All apps"}</h2></div>${listBlock(rest, c)}</section>`;
  }
  if (!body) body = `<div class="empty">No apps in the store yet.</div>`;
  return page(c, c.storeName, body);
}

function shotsHtml(app, c) {
  let out = "";
  for (const sh of app.shots) {
    const src = imgSrc(app, "s" + app.shots.indexOf(sh), sh.url, c);
    if (!src) continue;
    const dims = sh.w && sh.h ? ` width="${sh.w}" height="${sh.h}"` : "";
    const cls = sh.w && sh.h && sh.w > sh.h ? ' class="land"' : "";
    out += `<a href="${esc(src)}" target="_blank" rel="noopener noreferrer"><img${cls}${dims} src="${esc(src)}" alt="Screenshot of ${esc(app.name)}" loading="lazy"></a>`;
  }
  return out ? `<div class="shots">${out}</div>` : "";
}

function devHtml(c) {
  const s = c.site || {};
  if (!s.publisher && !s.about && !s.email && !s.website && !s.address && !s.facebook && !s.instagram && !s.github) return "";
  let h = `<h2 class="sec" id="dev">${ic("person")}Developer info</h2><div class="dev"><div class="fd" style="display:flex;align-items:center;gap:12px">${avatarHtml(s)}<div>`;
  h += `<div class="gf" style="font-weight:800;font-size:.95rem">${esc(s.publisher || c.storeName)}</div>`;
  h += `<div style="color:var(--brand);font-size:.8rem;font-weight:700;text-transform:uppercase;letter-spacing:.08em">${esc(s.role || "Developer")}</div></div></div>`;
  if (s.about) h += `<p style="margin:10px 0 0;white-space:pre-wrap;color:var(--muted);font-size:.9rem">${esc(s.about)}</p>`;
  const rows = contactRows(s);
  if (rows) h += `<div style="margin-top:8px">${rows}</div>`;
  const soc = socialPills(s);
  if (soc) h += `<div style="margin-top:8px">${soc}</div>`;
  return h + `</div>`;
}

function metaHtml(b) {
  const v = versionText(b), s = fmtSize(b.size), d = versionDate(b);
  const parts = [];
  if (v) parts.push(`<span class="m-v">${ic("tag")}${esc(v)}</span>`);
  if (s) parts.push(`<span class="m-s">${ic("storage")}${esc(s)}</span>`);
  if (d) parts.push(`<span class="m-d">${ic("clock")}${esc(d)}</span>`);
  return parts.length ? `<div class="meta">${parts.join("")}</div>` : "";
}

/** A download link that the page script turns into a live download with progress bar (plain redirect without JS). */
function dlLink(app, p, b, cls, label, v) {
  const q = v ? "?v=" + v : "";
  const lbl = label || actionLabel(p.id, b);
  return `<a class="${cls} dl" href="/d/${enc(app.id)}/${p.id}${q}" rel="nofollow" data-f="/f/${enc(app.id)}/${p.id}${q}" ` +
    `data-size="${b.size || 0}" data-name="${esc(fileName(b.url))}">${ic(lbl.startsWith("Install") ? "android" : "download")}<span>${esc(lbl)}</span></a>`;
}

function appPage(c, store, app, downloads) {
  const pr = primaryBuild(app, c);
  const pub = (c.site && c.site.publisher) || "";
  let body = `<a class="back" href="/${app.category ? "?c=" + enc(app.category) : ""}">${ic("back")}${esc(catName(store, app.category))}</a>`;
  body += `<div class="hero">${iconHtml(app, c)}<div class="hi"><h1>${esc(app.name)}</h1>` +
    (pub ? `<a class="pub" href="#dev">${esc(pub)}</a>` : "") +
    `<div class="sub">${esc(catName(store, app.category))}</div></div>` +
    `<button type="button" class="shr" data-title="${esc(app.name + " - " + c.storeName)}" aria-label="Share app link" title="Share">${ic("share")}</button></div>` +
    shareBox(c, app);

  if (pr) {
    const avail = PLATFORMS.filter((p) => app.builds[p.id] && safeDownload(app.builds[p.id].url, c, app));
    const stats = [];
    const ver = versionText(pr.b);
    if (ver) stats.push([ver.replace(/^release /, "#"), "Version", "tag"]);
    if (pr.b.size) stats.push([fmtSize(pr.b.size), "Size", "storage"]);
    if (downloads !== null && downloads !== undefined) stats.push([fmtCount(downloads), "Downloads", "download"]);
    else stats.push([String(avail.length), avail.length === 1 ? "Platform" : "Platforms", "apps"]);
    body += `<div class="stats">${stats.map((x) => `<div class="s"><b>${ic(x[2])}${esc(x[0])}</b><span>${esc(x[1])}</span></div>`).join("")}</div>`;
    const mainLbl = actionLabel(pr.p.id, pr.b) + (avail.length > 1 ? " \u00b7 " + pr.p.name : "");
    body += `<div data-dlz>${dlLink(app, pr.p, pr.b, "install", mainLbl)}<div class="prog" hidden></div></div>`;
    body += `<div class="avail">${avail.map((p) => ic(p.icon)).join("")}<span>Available for ${esc(avail.map((p) => p.name).join(", "))}</span></div>`;
    if (avail.length > 1 || pr.b.sha256 || pr.b.history.length) {
      let rows = "";
      for (const p of avail) {
        const b = app.builds[p.id];
        rows += `<div class="row" data-dlz><div class="tp"><div><div class="pn">${ic(p.icon)}${p.name}</div>${metaHtml(b)}</div>` +
          `${dlLink(app, p, b, "btn")}</div><div class="prog" hidden></div>`;
        if (b.sha256) rows += `<details class="sum"><summary>${ic("shield")}SHA-256</summary><code>${esc(b.sha256)}</code></details>`;
        const olds = b.history.filter((h) => safeDownload(h.url, c, app));
        if (olds.length) {
          rows += `<details class="sum olds"><summary>${ic("history")}Older versions (${olds.length})</summary>`;
          for (const h of olds) {
            rows += `<div data-dlz><div class="tp"><div>${metaHtml(h)}</div>${dlLink(app, p, h, "btn", null, h.version)}</div><div class="prog" hidden></div></div>`;
          }
          rows += `</details>`;
        }
        rows += `</div>`;
      }
      body += `<details class="more"><summary>${ic("shield")}${avail.length > 1 ? "All downloads" : "Checksum"}</summary>${rows}</details>`;
    }
  } else {
    body += `<div class="empty">No package has been published for this app yet.</div>`;
  }

  const th = thumbsHtml(app, c);
  if (th) body += `<div style="margin:12px 0 0">${th}</div>`;
  const shots = shotsHtml(app, c);
  if (shots) body += `<div style="margin-top:12px">${shots}</div>`;
  if (app.desc) body += `<h2 class="sec">${ic("info")}About this app</h2><p class="desc">${esc(app.desc)}</p>`;
  let pills = `<a class="pill" href="/${app.category ? "?c=" + enc(app.category) : ""}">${ic("apps")}${esc(catName(store, app.category))}</a>`;
  for (const p of PLATFORMS) if (app.builds[p.id] && safeDownload(app.builds[p.id].url, c, app)) pills += `<span class="pill">${ic(p.icon)}${p.name}</span>`;
  body += `<div class="pills">${pills}</div>`;
  body += devHtml(c);
  // link preview: first thumbnail, else first screenshot, else the icon
  let image = "", wide = false;
  for (let i = 0; i < app.thumbs.length && !image; i++) {
    const p = imgSrc(app, "t" + i, app.thumbs[i], c);
    if (p) { image = p; wide = true; }
  }
  for (let i = 0; i < app.shots.length && !image; i++) {
    const p = imgSrc(app, "s" + i, app.shots[i].url, c);
    if (p) { image = p; wide = app.shots[i].w > app.shots[i].h; }
  }
  if (!image) image = imgSrc(app, "icon", app.icon, c) || "";
  const desc = app.desc || ("Download " + app.name + (pub ? " by " + pub : "") + " from " + c.storeName + ".");
  return page(c, app.name + " - " + c.storeName, body, 200, "", dlScript() + "\n" + shareScript(),
    { desc, image, wide, path: "/a/" + enc(app.id) });
}

function notFound(c, text) {
  return page(c, "Not found - " + c.storeName,
    `<div class="empty">${esc(text || "This page does not exist.")}<br><br><a class="back" href="/">${ic("back")}Back to the store</a></div>`, 404);
}

function unavailable(c) {
  return page(c, c.storeName,
    `<div class="empty">The store list cannot be loaded right now. Please try again in a minute.</div>`, 503);
}

/* ------------------------------------------------------------ image proxy */

const IMG_TYPES = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
const IMG_HEADERS = {
  "cache-control": "public, max-age=86400",
  "x-content-type-options": "nosniff",
  "content-security-policy": "default-src 'none'",
  "cross-origin-resource-policy": "same-origin",
};

function plain(status, text) { return new Response(text, { status, headers: { "content-type": "text/plain" } }); }

async function imageResponse(c, app, kind) {
  let url = null;
  if (kind === "icon") url = app.icon;
  else {
    const i = parseInt(kind.slice(1), 10);
    url = kind[0] === "t" ? app.thumbs[i] : app.shots[i] && app.shots[i].url;
  }
  const target = url ? safeDownload(url, c, app) : null;
  if (!target) return plain(404, "Not found");
  const ext = (new URL(target).pathname.split(".").pop() || "").toLowerCase();
  const type = IMG_TYPES[ext];
  if (!type) return plain(404, "Not found");
  let res;
  try {
    res = await fetch(target, { redirect: "follow", headers: { "User-Agent": "sgv-app-store-worker" }, cf: { cacheTtl: 86400, cacheEverything: true } });
  } catch (e) { return plain(502, "Image unavailable"); }
  if (!res.ok) return plain(502, "Image unavailable");
  return new Response(res.body, { headers: { "content-type": type, ...IMG_HEADERS } });
}

/** Developer photo (store.photo, or the GitHub avatar), proxied so the page only talks to its own domain. */
async function devPhotoResponse(site) {
  if (!site || !site.photo) return plain(404, "Not found");
  let res;
  try {
    res = await fetch(site.photo, { redirect: "follow", headers: { "User-Agent": "sgv-app-store-worker" }, cf: { cacheTtl: 86400, cacheEverything: true } });
  } catch (e) { return plain(502, "Image unavailable"); }
  const type = (res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (!res.ok || !/^image\/(png|jpeg|webp|gif)$/.test(type)) return plain(404, "Not found");
  return new Response(res.body, { headers: { "content-type": type, ...IMG_HEADERS } });
}

/* ------------------------------------------------------- download counter */

async function getCount(env, id) {
  if (!env || !env.STATS) return null;
  try {
    const v = await env.STATS.get("dl:" + id);
    const n = parseInt(v || "0", 10);
    return n > 0 ? n : 0;
  } catch (e) { return null; }
}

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
    c.origin = url.origin;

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
    c.site = store.info || {};
    // store name is fixed (SGV APPS, or the STORE_NAME variable) - not taken from apps.json

    if (path === "/") return homePage(c, store, url);

    if (path === "/i/_dev/photo") return devPhotoResponse(c.site);

    let m = path.match(/^\/a\/([^/]+)$/);
    if (m) {
      const app = store.apps.find((a) => a.id === safeDecode(m[1]));
      if (!app) return notFound(c, "This app was not found.");
      try { await fillDates(c, app); } catch (e) { /* dates are optional */ }
      return appPage(c, store, app, await getCount(env, app.id));
    }

    m = path.match(/^\/i\/([^/]+)\/(icon|[ts]\d)$/);
    if (m) {
      const app = store.apps.find((a) => a.id === safeDecode(m[1]));
      return app ? imageResponse(c, app, m[2]) : notFound(c, "This image was not found.");
    }

    m = path.match(/^\/([df])\/([^/]+)\/([^/]+)$/);
    if (m) {
      const stream = m[1] === "f";
      const app = store.apps.find((a) => a.id === safeDecode(m[2]));
      const plat = safeDecode(m[3]);
      const build = app && PLATFORMS.some((p) => p.id === plat) ? app.builds[plat] : null;
      if (!build) return notFound(c, "This download was not found.");
      let pick = build;
      const wantV = parseInt(url.searchParams.get("v") || "", 10);
      if (wantV > 0 && wantV !== build.version) {
        pick = build.history.find((h) => h.version === wantV);
        if (!pick) return notFound(c, "This version was not found.");
      }
      const target = safeDownload(pick.url, c, app);
      if (!target) return notFound(c, "This download is not available.");

      if (!stream) {
        if (request.method === "GET" && env && env.STATS && ctx && ctx.waitUntil) ctx.waitUntil(bump(env, app.id));
        return new Response(null, {
          status: 302,
          headers: { location: target, "cache-control": "no-store", "referrer-policy": "no-referrer" },
        });
      }

      // /f/: stream the file through the Worker so the page can show real-time progress
      let up;
      try {
        up = await fetch(target, { redirect: "follow", headers: { "User-Agent": "sgv-app-store-worker" } });
      } catch (e) { return plain(502, "Download unavailable"); }
      if (!up.ok || !up.body) return plain(502, "Download unavailable");
      if (request.method === "GET" && env && env.STATS && ctx && ctx.waitUntil) ctx.waitUntil(bump(env, app.id));
      const name = fileName(pick.url);
      const h = {
        "content-type": "application/octet-stream",
        "content-disposition": `attachment; filename="${name}"`,
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
      };
      const len = up.headers.get("content-length");
      if (len) h["content-length"] = len;
      else if (pick.size) h["x-file-size"] = String(pick.size);
      return new Response(up.body, { status: 200, headers: h });
    }

    return notFound(c);
  },
};

function safeDecode(s) {
  try { return decodeURIComponent(s); } catch (e) { return ""; }
}
