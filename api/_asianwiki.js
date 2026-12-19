// Shared AsianWiki scraper & parser for Vercel Serverless Functions (zero deps)

const BASE_URL = "https://asianwiki.com";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const CATEGORY_KEYWORDS = [
  ["School / Youth", ["school", "high school", "youth", "teen", "student", "coming-of-age", "campus", "university"]],
  ["Horror / Supernatural", ["horror", "zombie", "supernatural", "ghost", "fantasy", "monster", "vampire", "occult", "demon", "exorcism", "scifi", "sci-fi", "magic", "spirit"]],
  ["Investigation / Law / Medical", ["medical", "hospital", "doctor", "lawyer", "legal", "courtroom", "law", "prosecutor", "detective", "investigation", "forensic", "police", "firefighter", "military"]],
  ["Thriller / Psychological", ["thriller", "psychological", "mystery", "suspense", "survival", "revenge", "serial killer", "black comedy"]],
  ["Action / Crime", ["action", "crime", "gangster", "noir", "heist", "spy", "espionage", "martial arts", "mafia", "yakuza", "cartel"]],
  ["Romance / Melo", ["romance", "romantic", "melodrama", "melo", "comedy", "slice of life", "healing", "family", "time travel"]],
];

const NON_DRAMA_PATTERNS = [
  "/ep.",
  "plot synopsis",
  "film awards",
  "drama awards",
  "list of ",
  "special:",
  "category:",
  "file:",
  "template:",
  "help:",
  "talk:",
  "user:",
  "box office",
];

const NOT_FOUND_MARKERS = [
  "There is currently no text in this page",
  'class="noarticletext"',
  "Just a moment...",
  "cf-challenge",
];

export function parseJsonBody(req) {
  if (!req.body) return {};
  if (typeof req.body === "string") {
    try {
      return JSON.parse(req.body);
    } catch {
      return {};
    }
  }
  return req.body;
}

export async function httpGet(url, { binary = false, timeoutMs = 15000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      redirect: "follow",
      signal: controller.signal,
      headers: {
        "User-Agent": USER_AGENT,
        Accept: binary
          ? "image/avif,image/webp,image/*,*/*;q=0.8"
          : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        Referer: `${BASE_URL}/`,
      },
    });
    if (!resp.ok) {
      const err = new Error(`HTTP ${resp.status}`);
      err.status = resp.status;
      throw err;
    }
    const finalUrl = resp.url || url;
    if (binary) {
      const buf = Buffer.from(await resp.arrayBuffer());
      return { data: buf, finalUrl, contentType: resp.headers.get("content-type") || "image/jpeg" };
    }
    const text = await resp.text();
    return { data: text, finalUrl, contentType: resp.headers.get("content-type") || "text/html" };
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeAsianwikiUrl(raw) {
  const value = String(raw || "").trim();
  if (!value) return null;
  if (value.startsWith("http://") || value.startsWith("https://")) {
    try {
      const parsed = new URL(value);
      const host = parsed.hostname.toLowerCase();
      if (host !== "asianwiki.com" && host !== "www.asianwiki.com") return null;
      if (!parsed.pathname || parsed.pathname === "/" || parsed.pathname === "/Main_Page") return null;
      return `https://asianwiki.com${parsed.pathname}`;
    } catch {
      return null;
    }
  }
  if (value.startsWith("/")) return `${BASE_URL}${value}`;
  const slug = value.replace(/\s+/g, "_");
  return `${BASE_URL}/${encodeURI(slug).replace(/\?/g, "%3F")}`;
}

function decodeHtmlEntities(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function stripTags(fragment) {
  return decodeHtmlEntities(
    String(fragment || "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/\[\d+\]/g, "")
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractWgCategories(html) {
  const m = html.match(/"wgCategories"\s*:\s*(\[[\s\S]*?\])/);
  if (!m) return [];
  try {
    const arr = JSON.parse(m[1]);
    return Array.isArray(arr) ? arr.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function extractPageTitle(html) {
  const h1 = html.match(/<h1[^>]*id="firstHeading"[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1) {
    const t = stripTags(h1[1]);
    if (t) return t;
  }
  const title = html.match(/<title>([\s\S]*?)<\/title>/i);
  if (title) return stripTags(title[1]).replace(/\s*-\s*AsianWiki\s*$/i, "").trim();
  return "";
}

function extractPosterUrl(html) {
  const candidates = [];
  const blockRe = /<div[^>]*class="[^"]*thumb[^"]*tright[^"]*"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/gi;
  let bm;
  while ((bm = blockRe.exec(html)) !== null) {
    const imgRe = /<img[^>]+src="([^"]+)"/gi;
    let im;
    while ((im = imgRe.exec(bm[1])) !== null) candidates.push(im[1]);
  }
  if (!candidates.length) {
    const castIdx = html.indexOf('id="Cast"');
    const scope = castIdx > 0 ? html.slice(0, castIdx) : html.slice(0, 35000);
    const imgRe = /<img[^>]+src="(\/images\/[^"]+)"/gi;
    let im;
    while ((im = imgRe.exec(scope)) !== null) candidates.push(im[1]);
  }
  for (const src of candidates) {
    const low = src.toLowerCase();
    if (["logo.png", "magnify-clip", "icon", "placeholder", "no_image", "spacer", "banner", "ads"].some((b) => low.includes(b))) {
      continue;
    }
    if (!src.includes("/images/")) continue;
    const thumb = src.match(/^(?:https?:\/\/asianwiki\.com)?(\/images\/thumb\/([^/]+\/[^/]+\/[^/]+))\/[^/]+$/);
    if (thumb) return `${BASE_URL}/images/${thumb[2]}`;
    return new URL(src, BASE_URL).href;
  }
  return "";
}

function extractProfileFields(html) {
  const data = {};
  const m = html.match(/id="Profile"[^>]*>[\s\S]*?<\/h2>([\s\S]*?)(?:<h2|<!--\s*NewPP|$)/i);
  if (!m) return data;
  const liRe = /<li[^>]*>([\s\S]*?)<\/li>/gi;
  let lm;
  while ((lm = liRe.exec(m[1])) !== null) {
    const txt = stripTags(lm[1]);
    const idx = txt.indexOf(":");
    if (idx <= 0) continue;
    const k = txt.slice(0, idx).trim().toLowerCase();
    const v = txt.slice(idx + 1).trim();
    if (k && v) data[k] = v;
  }
  return data;
}

function extractSynopsis(html) {
  const patterns = [
    /id="Plot_Synopsis[^"]*"[^>]*>[\s\S]*?<\/h2>([\s\S]*?)(?:<h2|$)/i,
    /id="Synopsis[^"]*"[^>]*>[\s\S]*?<\/h2>([\s\S]*?)(?:<h2|$)/i,
    /id="Plot[^"]*"[^>]*>[\s\S]*?<\/h2>([\s\S]*?)(?:<h2|$)/i,
  ];
  for (const pat of patterns) {
    const m = html.match(pat);
    if (!m) continue;
    const paras = [];
    const pRe = /<p[^>]*>([\s\S]*?)<\/p>/gi;
    let pm;
    while ((pm = pRe.exec(m[1])) !== null) {
      const t = stripTags(pm[1]);
      if (t.length > 15) paras.push(t);
    }
    if (paras.length) return paras.join("\n\n");
    const plain = stripTags(m[1]);
    if (plain.length > 25) return plain;
  }
  return "";
}

function extractRating(html) {
  const m = html.match(/Current user rating:\s*<b>\s*(\d{1,3})\s*\/\s*100\s*<\/b>(?:\s*\(\s*([\d,]+)\s*votes?\s*\))?/i);
  if (!m) return { rating: null, votes: null };
  return {
    rating: Number(m[1]),
    votes: m[2] ? Number(m[2].replace(/,/g, "")) : null,
  };
}

function extractCast(html, limit = 8) {
  const m = html.match(/id="Cast"[^>]*>[\s\S]*?<\/h2>([\s\S]*?)(?:<h2|<!--\s*NewPP|$)/i);
  if (!m) return [];
  const castHtml = m[1];
  const cast = [];
  const seen = new Set();

  // Image table first (main leads)
  const trRe = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let tr;
  while ((tr = trRe.exec(castHtml)) !== null) {
    const tdRe = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    let td;
    while ((td = tdRe.exec(tr[1])) !== null) {
      const cell = td[1];
      if (/<img/i.test(cell)) continue;
      const link = cell.match(/<a[^>]+title="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
      if (!link) continue;
      const actor = stripTags(link[2]);
      if (!actor || seen.has(actor) || actor.length > 60) continue;
      const after = stripTags(cell.slice(link.index + link[0].length)).replace(/^[\s\-–:]+/, "").trim();
      seen.add(actor);
      cast.push({ name: actor, role: after.slice(0, 60) });
      if (cast.length >= limit) return cast;
    }
  }

  // Fallback bullet list
  const liRe = /<li[^>]*>([\s\S]*?)<\/li>/gi;
  let li;
  while ((li = liRe.exec(castHtml)) !== null) {
    const txt = stripTags(li[1]);
    if (!txt.includes(" - ")) continue;
    const [a, ...rest] = txt.split(" - ");
    const actor = a.trim();
    if (!actor || seen.has(actor) || actor.length >= 60) continue;
    seen.add(actor);
    cast.push({ name: actor, role: rest.join(" - ").trim().slice(0, 60) });
    if (cast.length >= limit) return cast;
  }
  return cast;
}

function extractYear(releaseDate, categories) {
  const m = String(releaseDate || "").match(/\b(19\d{2}|20\d{2})\b/);
  if (m) return Number(m[1]);
  for (const cat of categories) {
    const cm = cat.match(/^(19\d{2}|20\d{2})\s+(?:South Korean|Korean|Drama|Film|Movie)/);
    if (cm) return Number(cm[1]);
  }
  return null;
}

function detectType(pageTitle, profile, categories) {
  if ("movie" in profile) return "Film";
  if ("tv movie" in profile) return "Film";
  if ("drama" in profile) return "Drama";
  const cats = categories.join(" ").toLowerCase();
  if (cats.includes("film") || cats.includes("movie")) return "Film";
  if (/\((?:korean movie|film)\)/i.test(pageTitle)) return "Film";
  return "Drama";
}

function suggestCategory(categories, synopsis, fallback = "Romance / Melo") {
  const catsText = categories.join(" ").toLowerCase();
  const synText = String(synopsis || "").toLowerCase();
  let best = fallback;
  let bestScore = 0;
  for (const [name, keywords] of CATEGORY_KEYWORDS) {
    let score = 0;
    for (const kw of keywords) {
      if (catsText.includes(kw)) score += 3;
      if (synText.includes(kw)) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      best = name;
    }
  }
  return best;
}

function isValidMediaPage(html) {
  if (!html || html.length < 500) return false;
  if (NOT_FOUND_MARKERS.some((m) => html.includes(m))) return false;
  if (!html.includes('id="Profile"')) return false;
  const cats = extractWgCategories(html).join(" ").toLowerCase();
  if (["drama series", "south korean films", "films", "web drama", "tv movie", "drama", "movie"].some((k) => cats.includes(k))) {
    return true;
  }
  return /<b>\s*(?:Drama|Movie|TV Movie)\s*:<\/b>/i.test(html);
}

function cleanDisplayTitle(rawTitle) {
  return String(rawTitle || "")
    .replace(/\s*\((?:Korean|South Korean)\s+(?:Drama|Movie|Film)\)\s*$/i, "")
    .replace(/\s*\((?:20\d{2}|19\d{2})\s*(?:Drama|Movie|Film)?\)\s*$/i, "")
    .trim();
}

export async function fetchAsianwikiPage(urlOrSlug) {
  const url = normalizeAsianwikiUrl(urlOrSlug);
  if (!url) throw new Error("URL atau slug AsianWiki tidak valid.");

  const { data: html, finalUrl } = await httpGet(url, { timeoutMs: 14000 });
  if (html.includes("Just a moment...") || html.includes("cf-challenge")) {
    const err = new Error("AsianWiki sedang membatasi akses dari server cloud (Cloudflare). Coba tempel poster & sinopsis manual atau jalankan start.bat di lokal.");
    err.status = 502;
    throw err;
  }
  if (html.includes("There is currently no text in this page") || html.includes('class="noarticletext"')) {
    const err = new Error(`Halaman tidak ditemukan di AsianWiki: ${url}`);
    err.status = 404;
    throw err;
  }

  const pageTitle = extractPageTitle(html);
  const profile = extractProfileFields(html);
  const categories = extractWgCategories(html);
  const synopsis = extractSynopsis(html);
  const posterUrl = extractPosterUrl(html);
  const { rating, votes } = extractRating(html);
  const cast = extractCast(html);
  const mediaType = detectType(pageTitle, profile, categories);
  const releaseDate = profile["release date"] || "";
  const year = extractYear(releaseDate, categories);

  const genres = [];
  for (const c of categories) {
    const low = c.toLowerCase();
    if (["south korean", "k ", "tvn", "sbs", "kbs", "mbc", "jtbc", "netflix", "disney", "tving", "coupang", "wavve", "ena", "ocn", "watcha", "apple tv"].some((s) => low.includes(s))) {
      continue;
    }
    if (/^(19|20)\d{2}\b/.test(c)) continue;
    const tag = c.replace(/\s+(Drama Series|Drama|Films|Movies|Film|Movie)$/i, "").trim();
    if (tag && !genres.includes(tag) && !["drama series", "films", "movies"].includes(tag.toLowerCase())) {
      genres.push(tag);
    }
  }

  return {
    asianwiki_url: finalUrl,
    asianwiki_title: pageTitle,
    title: cleanDisplayTitle(pageTitle),
    type: mediaType,
    poster_url: posterUrl,
    synopsis,
    hangul: profile["hangul"] || "",
    romanization: profile["revised romanization"] || "",
    year,
    release_date: releaseDate,
    network: profile["network"] || "",
    episodes: profile["episodes"] || "",
    runtime: profile["runtime"] || "",
    director: profile["director"] || "",
    writer: profile["writer"] || "",
    country: profile["country"] || "",
    asianwiki_rating: rating,
    asianwiki_votes: votes,
    cast,
    genres: genres.slice(0, 6),
    suggested_category: suggestCategory(categories, synopsis),
    is_media_page: isValidMediaPage(html),
  };
}

function slugVariants(query, mediaHint) {
  const clean = String(query || "")
    .replace(/\s*\((?:film|movie|drama|series)\)\s*$/i, "")
    .replace(/’/g, "'")
    .trim();
  if (!clean) return [];
  const small = new Set(["of", "the", "a", "an", "in", "on", "at", "to", "for", "by", "and", "or", "with"]);
  const words = clean.split(/\s+/);
  const titleCased = words
    .map((w, idx) => {
      if (w === w.toUpperCase() && w.length <= 4) return w;
      if (idx > 0 && small.has(w.toLowerCase()) && !words[idx - 1].endsWith(":")) return w.toLowerCase();
      return w.charAt(0).toUpperCase() + w.slice(1);
    })
    .join(" ");

  const bases = [clean, titleCased].filter((v, i, a) => v && a.indexOf(v) === i);
  const variants = [];
  for (const b of bases) {
    if (mediaHint === "Film") variants.push(`${b} (Korean Movie)`, b, `${b} (Netflix)`);
    else variants.push(b, `${b} (Korean Drama)`, `${b} (Korean Movie)`, `${b} (Netflix)`);
    const m = b.match(/^(.*?)\s+([2-9])$/);
    if (m) variants.push(`${m[1]} S${m[2]}`, `${m[1]} Season ${m[2]}`);
  }
  return variants.filter((v, i, a) => a.findIndex((x) => x.toLowerCase() === v.toLowerCase()) === i).slice(0, 6);
}

function parseSearchResults(html, query, addFn) {
  const qWords = new Set(String(query || "").toLowerCase().match(/[a-z0-9]+/g) || []);
  const re = /<div class='mw-search-result-heading'>\s*<a href="([^"]+)"[^>]*title="([^"]+)"[^>]*>([\s\S]*?)<\/a>\s*<\/div>(?:\s*<div class='searchresult'>([\s\S]*?)<\/div>)?/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const url = normalizeAsianwikiUrl(decodeHtmlEntities(m[1]));
    if (!url) continue;
    const title = decodeHtmlEntities(m[2]);
    const snippet = stripTags(m[4] || "").slice(0, 180);
    const tLow = title.toLowerCase();
    const tWords = new Set(tLow.match(/[a-z0-9]+/g) || []);
    let overlap = 0;
    for (const w of qWords) if (tWords.has(w)) overlap += 1;
    let score = overlap * 15;
    if (qWords.size && tLow.includes(query.toLowerCase())) score += 40;
    if (tLow.includes("korean movie") || tLow.includes("korean drama")) score += 12;
    if (["awards", "festival", "ost", "soundtrack"].some((b) => tLow.includes(b))) score -= 25;
    addFn(title, url, snippet, score);
  }
}

export async function searchAsianwiki(query, limit = 8, mediaHint = null) {
  const q = String(query || "").trim();
  if (!q) return [];

  if (q.toLowerCase().includes("asianwiki.com/")) {
    const norm = normalizeAsianwikiUrl(q);
    if (norm) {
      try {
        const d = await fetchAsianwikiPage(norm);
        return [
          {
            title: d.asianwiki_title || d.title,
            url: d.asianwiki_url,
            snippet: d.synopsis.length > 180 ? `${d.synopsis.slice(0, 180)}...` : d.synopsis,
            type: d.type,
            poster_url: d.poster_url,
            year: d.year,
            rating: d.asianwiki_rating,
          },
        ];
      } catch {
        return [{ title: q, url: norm, snippet: "URL langsung AsianWiki", type: "" }];
      }
    }
  }

  const results = [];
  const seen = new Set();
  const addResult = (title, url, snippet = "", score = 0) => {
    if (!url || seen.has(url)) return;
    const low = title.toLowerCase();
    if (NON_DRAMA_PATTERNS.some((b) => low.includes(b))) return;
    seen.add(url);
    results.push({
      title,
      url,
      snippet,
      type: low.includes("(korean movie)") || low.includes("(film)") ? "Film" : low.includes("(korean drama)") ? "Drama" : "",
      _score: score,
    });
  };

  try {
    const searchUrl = `${BASE_URL}/index.php?search=${encodeURIComponent(q)}&title=Special%3ASearch`;
    const { data: html, finalUrl } = await httpGet(searchUrl, { timeoutMs: 12000 });
    if (!finalUrl.includes("Special:Search") && !finalUrl.includes("search=") && isValidMediaPage(html)) {
      const title = extractPageTitle(html);
      const profile = extractProfileFields(html);
      const cats = extractWgCategories(html);
      const synopsis = extractSynopsis(html);
      const poster = extractPosterUrl(html);
      const { rating } = extractRating(html);
      seen.add(finalUrl);
      results.push({
        title,
        url: finalUrl,
        snippet: synopsis.length > 165 ? `${synopsis.slice(0, 165)}...` : synopsis,
        type: detectType(title, profile, cats),
        poster_url: poster,
        year: extractYear(profile["release date"] || "", cats),
        rating,
        _score: 100,
      });
    } else {
      parseSearchResults(html, q, addResult);
    }
  } catch {
    // fallback below
  }

  if (results.length < 3) {
    try {
      const ftUrl = `${BASE_URL}/index.php?search=${encodeURIComponent(q)}&title=Special%3ASearch&fulltext=1`;
      const { data: ftHtml } = await httpGet(ftUrl, { timeoutMs: 12000 });
      parseSearchResults(ftHtml, q, addResult);
    } catch {
      // ignore
    }
  }

  if (!results.length) {
    for (const slug of slugVariants(q, mediaHint)) {
      const cand = normalizeAsianwikiUrl(slug);
      if (!cand || seen.has(cand)) continue;
      try {
        const d = await fetchAsianwikiPage(cand);
        if (d.is_media_page) {
          seen.add(d.asianwiki_url);
          results.push({
            title: d.asianwiki_title,
            url: d.asianwiki_url,
            snippet: d.synopsis.length > 165 ? `${d.synopsis.slice(0, 165)}...` : d.synopsis,
            type: d.type,
            poster_url: d.poster_url,
            year: d.year,
            rating: d.asianwiki_rating,
            _score: 95,
          });
          break;
        }
      } catch {
        continue;
      }
    }
  }

  results.sort((a, b) => (b._score || 0) - (a._score || 0));
  return results.slice(0, limit).map(({ _score, ...rest }) => rest);
}
