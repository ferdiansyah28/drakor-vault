"""AsianWiki live scraper & parser using Python stdlib only."""

from __future__ import annotations

import hashlib
import html
import json
import re
import shutil
import ssl
import subprocess
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

BASE_URL = "https://asianwiki.com"
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

ALLOWED_IMAGE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif"}

CATEGORY_KEYWORDS = [
    ("School / Youth", ["school", "high school", "youth", "teen", "student", "coming-of-age", "campus", "university"]),
    ("Horror / Supernatural", ["horror", "zombie", "supernatural", "ghost", "fantasy", "monster", "vampire", "occult", "demon", "exorcism", "scifi", "sci-fi", "magic", "spirit"]),
    ("Investigation / Law / Medical", ["medical", "hospital", "doctor", "lawyer", "legal", "courtroom", "law", "prosecutor", "detective", "investigation", "forensic", "police", "firefighter", "military"]),
    ("Thriller / Psychological", ["thriller", "psychological", "mystery", "suspense", "survival", "revenge", "serial killer", "black comedy"]),
    ("Action / Crime", ["action", "crime", "gangster", "noir", "heist", "spy", "espionage", "martial arts", "mafia", "yakuza", "cartel"]),
    ("Romance / Melo", ["romance", "romantic", "melodrama", "melo", "comedy", "slice of life", "healing", "family", "time travel"]),
]

NON_DRAMA_PATTERNS = (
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
)

NOT_FOUND_MARKERS = (
    "There is currently no text in this page",
    "class=\"noarticletext\"",
    "Just a moment...",
    "cf-challenge",
)


def _ssl_context() -> ssl.SSLContext:
    ctx = ssl.create_default_context()
    return ctx


def _http_get(url: str, timeout: int = 18, binary: bool = False) -> tuple[bytes | str, str]:
    accept = (
        "image/avif,image/webp,image/*,*/*;q=0.8"
        if binary
        else "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"
    )
    curl_bin = shutil.which("curl.exe") or shutil.which("curl")
    if curl_bin:
        marker = b"\n__DRKV_META__:"
        cmd = [
            curl_bin,
            "-sS",
            "-L",
            "--max-time",
            str(timeout),
            "-A",
            USER_AGENT,
            "-H",
            f"Accept: {accept}",
            "-H",
            "Accept-Language: en-US,en;q=0.9",
            "-e",
            BASE_URL + "/",
            "-w",
            "\n__DRKV_META__:%{http_code}|%{url_effective}",
            url,
        ]
        # Avoid popping console windows on Windows
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.run(cmd, capture_output=True, creationflags=creationflags)
        if proc.returncode == 0 and marker in proc.stdout:
            payload, meta = proc.stdout.rsplit(marker, 1)
            meta_text = meta.decode("utf-8", errors="replace").strip()
            code_str, _, final_url = meta_text.partition("|")
            try:
                status_code = int(code_str)
            except ValueError:
                status_code = 0
            if status_code >= 400:
                raise urllib.error.HTTPError(url, status_code, f"HTTP {status_code}", None, None)
            final_url = final_url.strip() or url
            if binary:
                return payload, final_url
            return payload.decode("utf-8", errors="replace"), final_url
        if proc.returncode != 0:
            err = proc.stderr.decode("utf-8", errors="replace").strip()
            raise RuntimeError(f"curl error ({proc.returncode}): {err}")

    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": accept,
            "Accept-Language": "en-US,en;q=0.9",
            "Referer": BASE_URL + "/",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout, context=_ssl_context()) as resp:
        final_url = resp.geturl()
        raw = resp.read()
        if binary:
            return raw, final_url
        charset = resp.headers.get_content_charset() or "utf-8"
        return raw.decode(charset, errors="replace"), final_url


def normalize_asianwiki_url(raw: str) -> str | None:
    """Validate and normalize an AsianWiki URL or page slug."""
    value = (raw or "").strip()
    if not value:
        return None
    if value.startswith("http://") or value.startswith("https://"):
        parsed = urllib.parse.urlparse(value)
        if parsed.netloc.lower() not in {"asianwiki.com", "www.asianwiki.com"}:
            return None
        path = parsed.path or "/"
        if path in {"/", "/Main_Page"}:
            return None
        return urllib.parse.urlunparse(("https", "asianwiki.com", path, "", "", ""))
    if value.startswith("/"):
        return f"{BASE_URL}{value}"
    slug = value.replace(" ", "_")
    return f"{BASE_URL}/{urllib.parse.quote(slug, safe='()_:-,.!&\'')}"


def _strip_tags(fragment: str) -> str:
    text = re.sub(r"<br\s*/?>", "\n", fragment, flags=re.IGNORECASE)
    text = re.sub(r"<script.*?</script>", " ", text, flags=re.IGNORECASE | re.DOTALL)
    text = re.sub(r"<style.*?</style>", " ", text, flags=re.IGNORECASE | re.DOTALL)
    text = re.sub(r"<[^>]+>", "", text)
    text = html.unescape(text)
    text = re.sub(r"\[\d+\]", "", text)
    text = re.sub(r"[ \t\r\f\v]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _extract_wg_categories(page_html: str) -> list[str]:
    match = re.search(r'"wgCategories"\s*:\s*(\[.*?\])', page_html, flags=re.DOTALL)
    if not match:
        return []
    try:
        cats = json.loads(match.group(1))
        return [str(c) for c in cats if isinstance(c, str)]
    except json.JSONDecodeError:
        return []


def _extract_page_title(page_html: str) -> str:
    m_h1 = re.search(r'<h1[^>]*id="firstHeading"[^>]*>(.*?)</h1>', page_html, flags=re.IGNORECASE | re.DOTALL)
    if m_h1:
        title = _strip_tags(m_h1.group(1))
        if title:
            return title
    m_title = re.search(r"<title>(.*?)</title>", page_html, flags=re.IGNORECASE | re.DOTALL)
    if m_title:
        title = _strip_tags(m_title.group(1))
        return re.sub(r"\s*-\s*AsianWiki\s*$", "", title).strip()
    return ""


def _extract_poster_url(page_html: str) -> str:
    # Prefer the main right-aligned infobox/poster thumbnail first.
    candidates: list[str] = []
    for block_match in re.finditer(
        r'<div[^>]*class="[^"]*thumb[^"]*tright[^"]*"[^>]*>(.*?)</div>\s*</div>',
        page_html,
        flags=re.IGNORECASE | re.DOTALL,
    ):
        for img in re.finditer(r'<img[^>]+src="([^"]+)"', block_match.group(1), flags=re.IGNORECASE):
            candidates.append(img.group(1))

    # Fallback: any /images/ image before the Cast heading.
    if not candidates:
        cast_pos = page_html.find('id="Cast"')
        scope = page_html[:cast_pos] if cast_pos > 0 else page_html[:35000]
        for img in re.finditer(r'<img[^>]+src="(/images/[^"]+)"', scope, flags=re.IGNORECASE):
            candidates.append(img.group(1))

    for src in candidates:
        low = src.lower()
        if any(bad in low for bad in ("logo.png", "magnify-clip", "icon", "placeholder", "no_image", "spacer", "banner", "ads")):
            continue
        if "/images/" not in src:
            continue
        # Upgrade MediaWiki /images/thumb/a/ab/Name.jpg/285px-Name.jpg -> /images/a/ab/Name.jpg
        thumb_m = re.match(r"^(?:https?://asianwiki\.com)?(/images/thumb/([^/]+/[^/]+/[^/]+))/[^/]+$", src)
        if thumb_m:
            path = "/images/" + thumb_m.group(2)
            return urllib.parse.urljoin(BASE_URL, path)
        return urllib.parse.urljoin(BASE_URL, src)
    return ""


def _extract_profile_fields(page_html: str) -> dict[str, str]:
    profile_data: dict[str, str] = {}
    m_profile = re.search(
        r'id="Profile"[^>]*>.*?</h2>(.*?)(?:<h2|<!--\s*NewPP|$)',
        page_html,
        flags=re.IGNORECASE | re.DOTALL,
    )
    if not m_profile:
        return profile_data

    section = m_profile.group(1)
    for li in re.finditer(r"<li[^>]*>(.*?)</li>", section, flags=re.IGNORECASE | re.DOTALL):
        text = _strip_tags(li.group(1))
        if ":" not in text:
            continue
        key, val = text.split(":", 1)
        clean_key = key.strip().lower()
        clean_val = val.strip()
        if clean_key and clean_val:
            profile_data[clean_key] = clean_val
    return profile_data


def _extract_synopsis(page_html: str) -> str:
    # Match AsianWiki's Plot Synopsis / Plot / Synopsis sections
    patterns = [
        r'id="Plot_Synopsis[^"]*"[^>]*>.*?</h2>(.*?)(?:<h2|$)',
        r'id="Synopsis[^"]*"[^>]*>.*?</h2>(.*?)(?:<h2|$)',
        r'id="Plot[^"]*"[^>]*>.*?</h2>(.*?)(?:<h2|$)',
    ]
    for pattern in patterns:
        m = re.search(pattern, page_html, flags=re.IGNORECASE | re.DOTALL)
        if not m:
            continue
        section = m.group(1)
        paragraphs = []
        for p in re.finditer(r"<p[^>]*>(.*?)</p>", section, flags=re.IGNORECASE | re.DOTALL):
            txt = _strip_tags(p.group(1))
            if txt and len(txt) > 15:
                paragraphs.append(txt)
        if paragraphs:
            return "\n\n".join(paragraphs)
        # Fallback if text sits directly without <p> tags
        plain = _strip_tags(section)
        if plain and len(plain) > 25:
            return plain
    return ""


def _extract_rating(page_html: str) -> tuple[int | None, int | None]:
    m = re.search(
        r"Current user rating:\s*<b>\s*(\d{1,3})\s*/\s*100\s*</b>(?:\s*\(\s*([\d,]+)\s*votes?\s*\))?",
        page_html,
        flags=re.IGNORECASE,
    )
    if not m:
        return None, None
    score = int(m.group(1))
    votes = int(m.group(2).replace(",", "")) if m.group(2) else None
    return score, votes


def _extract_cast(page_html: str, limit: int = 8) -> list[dict[str, str]]:
    m_cast = re.search(
        r'id="Cast"[^>]*>.*?</h2>(.*?)(?:<h2|<!--\s*NewPP|$)',
        page_html,
        flags=re.IGNORECASE | re.DOTALL,
    )
    if not m_cast:
        return []
    cast_html = m_cast.group(1)
    cast: list[dict[str, str]] = []
    seen: set[str] = set()

    # 1. Parse image grid table rows FIRST (AsianWiki puts main leads here!)
    for row in re.finditer(r"<tr[^>]*>(.*?)</tr>", cast_html, flags=re.IGNORECASE | re.DOTALL):
        for td in re.finditer(r"<td[^>]*>(.*?)</td>", row.group(1), flags=re.IGNORECASE | re.DOTALL):
            cell = td.group(1)
            if "<img" in cell.lower():
                continue
            link = re.search(r'<a[^>]+title="([^"]+)"[^>]*>(.*?)</a>', cell, flags=re.IGNORECASE | re.DOTALL)
            if not link:
                continue
            actor = _strip_tags(link.group(2))
            if not actor or actor in seen or len(actor) > 60:
                continue
            after_link = _strip_tags(cell[link.end():])
            role = re.sub(r"^[\s\-–:]+", "", after_link).strip()
            seen.add(actor)
            cast.append({"name": actor, "role": role[:60]})
            if len(cast) >= limit:
                return cast

    # 2. Fallback to bullet list cast items: "Actor Name - Character Name"
    for li in re.finditer(r"<li[^>]*>(.*?)</li>", cast_html, flags=re.IGNORECASE | re.DOTALL):
        text = _strip_tags(li.group(1))
        if " - " in text:
            actor, role = text.split(" - ", 1)
            actor = actor.strip()
            role = role.strip()
            if actor and actor not in seen and len(actor) < 60:
                seen.add(actor)
                cast.append({"name": actor, "role": role[:60]})
                if len(cast) >= limit:
                    return cast
    return cast


def _extract_year(release_date: str, categories: list[str]) -> int | None:
    m = re.search(r"\b(19\d{2}|20\d{2})\b", release_date or "")
    if m:
        return int(m.group(1))
    for cat in categories:
        cm = re.match(r"^(19\d{2}|20\d{2})\s+(?:South Korean|Korean|Drama|Film|Movie)", cat)
        if cm:
            return int(cm.group(1))
    return None


def _detect_type(page_title: str, profile: dict[str, str], categories: list[str]) -> str:
    if "movie" in profile:
        return "Film"
    if "drama" in profile or "tv movie" in profile:
        return "Film" if "tv movie" in profile else "Drama"
    cats_text = " ".join(categories).lower()
    if "film" in cats_text or "movie" in cats_text:
        return "Film"
    if "(korean movie)" in page_title.lower() or "(film)" in page_title.lower():
        return "Film"
    return "Drama"


def _suggest_category(categories: list[str], synopsis: str, fallback: str = "Romance / Melo") -> str:
    cats_text = " ".join(categories).lower()
    syn_text = (synopsis or "").lower()
    scores: list[tuple[int, str]] = []
    for cat_name, keywords in CATEGORY_KEYWORDS:
        cat_hits = sum(3 for kw in keywords if kw in cats_text)
        syn_hits = sum(1 for kw in keywords if kw in syn_text)
        scores.append((cat_hits + syn_hits, cat_name))
    scores.sort(key=lambda x: x[0], reverse=True)
    if scores and scores[0][0] > 0:
        return scores[0][1]
    return fallback


def is_valid_media_page(page_html: str) -> bool:
    if not page_html or len(page_html) < 500:
        return False
    if any(marker in page_html for marker in NOT_FOUND_MARKERS):
        return False
    cats = " ".join(_extract_wg_categories(page_html)).lower()
    has_profile = 'id="Profile"' in page_html
    if not has_profile:
        return False
    # Filter out actor/director biography pages when checking search hits
    if any(k in cats for k in ("drama series", "south korean films", "films", "web drama", "tv movie", "drama", "movie")):
        return True
    if re.search(r"<b>\s*(?:Drama|Movie|TV Movie)\s*:</b>", page_html, flags=re.IGNORECASE):
        return True
    return False


def _clean_display_title(raw_title: str) -> str:
    title = re.sub(r"\s*\((?:Korean|South Korean)\s+(?:Drama|Movie|Film)\)\s*$", "", raw_title, flags=re.IGNORECASE)
    title = re.sub(r"\s*\((?:20\d{2}|19\d{2})\s*(?:Drama|Movie|Film)?\)\s*$", "", title, flags=re.IGNORECASE)
    return title.strip()


def fetch_asianwiki_page(url_or_slug: str, timeout: int = 18) -> dict[str, Any]:
    """Fetch and parse a single AsianWiki drama/film page."""
    url = normalize_asianwiki_url(url_or_slug)
    if not url:
        raise ValueError("URL atau slug AsianWiki tidak valid.")

    page_html, final_url = _http_get(url, timeout=timeout, binary=False)
    assert isinstance(page_html, str)

    if any(marker in page_html for marker in ("Just a moment...", "cf-challenge")):
        raise RuntimeError("AsianWiki sedang membatasi akses otomatis (Cloudflare challenge). Coba lagi beberapa saat.")
    if "There is currently no text in this page" in page_html or 'class="noarticletext"' in page_html:
        raise LookupError(f"Halaman tidak ditemukan di AsianWiki: {url}")

    page_title = _extract_page_title(page_html)
    profile = _extract_profile_fields(page_html)
    categories = _extract_wg_categories(page_html)
    synopsis = _extract_synopsis(page_html)
    poster_url = _extract_poster_url(page_html)
    rating, votes = _extract_rating(page_html)
    cast = _extract_cast(page_html)

    media_type = _detect_type(page_title, profile, categories)
    release_date = profile.get("release date", "")
    year = _extract_year(release_date, categories)

    episodes = profile.get("episodes", "")
    runtime = profile.get("runtime", "")
    network = profile.get("network", "")
    director = profile.get("director", "")
    writer = profile.get("writer", "")
    hangul = profile.get("hangul", "")
    romanization = profile.get("revised romanization", "")
    country = profile.get("country", "")

    # Extract genre tags from MediaWiki categories
    genre_tags: list[str] = []
    for c in categories:
        low = c.lower()
        if any(skip in low for skip in ("south korean", "k ", "tvn", "sbs", "kbs", "mbc", "jtbc", "netflix", "disney", "tving", "coupang", "wavve", "ena", "ocn", "watcha", "apple tv")):
            continue
        if re.match(r"^(19|20)\d{2}\b", c):
            continue
        tag = re.sub(r"\s+(Drama Series|Drama|Films|Movies|Film|Movie)$", "", c).strip()
        if tag and tag not in genre_tags and tag.lower() not in {"drama series", "films", "movies"}:
            genre_tags.append(tag)

    return {
        "asianwiki_url": final_url,
        "asianwiki_title": page_title,
        "title": _clean_display_title(page_title),
        "type": media_type,
        "poster_url": poster_url,
        "synopsis": synopsis,
        "hangul": hangul,
        "romanization": romanization,
        "year": year,
        "release_date": release_date,
        "network": network,
        "episodes": episodes,
        "runtime": runtime,
        "director": director,
        "writer": writer,
        "country": country,
        "asianwiki_rating": rating,
        "asianwiki_votes": votes,
        "cast": cast,
        "genres": genre_tags[:6],
        "categories_raw": categories[:15],
        "suggested_category": _suggest_category(categories, synopsis),
        "is_media_page": is_valid_media_page(page_html),
    }


def _slug_variants(query: str, media_hint: str | None = None) -> list[str]:
    clean = re.sub(r"\s*\((?:film|movie|drama|series)\)\s*$", "", query.strip(), flags=re.IGNORECASE).strip()
    clean = clean.replace("’", "'")
    if not clean:
        return []

    def title_case_aw(text: str) -> str:
        small = {"of", "the", "a", "an", "in", "on", "at", "to", "for", "by", "and", "or", "with"}
        words = text.split()
        out = []
        for idx, w in enumerate(words):
            if w.isupper() and len(w) <= 4:
                out.append(w)
            elif idx > 0 and w.lower() in small and not words[idx - 1].endswith(":"):
                out.append(w.lower())
            else:
                out.append(w[:1].upper() + w[1:])
        return " ".join(out)

    bases = [clean, title_case_aw(clean)]
    # Deduplicate preserving order
    unique_bases: list[str] = []
    for b in bases:
        if b and b not in unique_bases:
            unique_bases.append(b)

    variants: list[str] = []
    for b in unique_bases:
        if media_hint == "Film":
            variants.extend([f"{b} (Korean Movie)", b, f"{b} (Netflix)", f"{b} (Movie)"])
        elif media_hint == "Drama":
            variants.extend([b, f"{b} (Korean Drama)", f"{b} (Netflix)"])
        else:
            variants.extend([b, f"{b} (Korean Drama)", f"{b} (Korean Movie)", f"{b} (Netflix)"])
        # Support "Title 2" -> AsianWiki "Title S2" / "Title Season 2" conventions
        m_num = re.match(r"^(.*?)\s+([2-9])$", b)
        if m_num:
            root_title, num = m_num.group(1), m_num.group(2)
            variants.extend([
                f"{root_title} S{num}",
                f"{root_title} Season {num}",
                f"{root_title} Part {num}",
            ])

    seen: set[str] = set()
    ordered: list[str] = []
    for v in variants:
        key = v.lower()
        if key not in seen:
            seen.add(key)
            ordered.append(v)
    return ordered[:6]


def search_asianwiki(query: str, limit: int = 8, media_hint: str | None = None) -> list[dict[str, Any]]:
    """Search AsianWiki for dramas/movies matching query or direct AsianWiki URL."""
    q = (query or "").strip()
    if not q:
        return []

    # Direct URL paste mode
    if "asianwiki.com/" in q.lower():
        norm = normalize_asianwiki_url(q)
        if norm:
            try:
                data = fetch_asianwiki_page(norm)
                return [{
                    "title": data["asianwiki_title"] or data["title"],
                    "url": data["asianwiki_url"],
                    "snippet": (data["synopsis"][:180] + "...") if len(data["synopsis"]) > 180 else data["synopsis"],
                    "type": data["type"],
                    "poster_url": data["poster_url"],
                    "year": data["year"],
                    "rating": data["asianwiki_rating"],
                }]
            except Exception:
                return [{"title": q, "url": norm, "snippet": "URL langsung AsianWiki", "type": ""}]

    results: list[dict[str, Any]] = []
    seen_urls: set[str] = set()

    def add_result(title: str, url: str, snippet: str = "", score: int = 0) -> None:
        if not url or url in seen_urls:
            return
        low_t = title.lower()
        if any(bad in low_t for bad in NON_DRAMA_PATTERNS):
            return
        seen_urls.add(url)
        results.append({
            "title": title,
            "url": url,
            "snippet": snippet,
            "type": "Film" if "(korean movie)" in low_t or "(film)" in low_t else ("Drama" if "(korean drama)" in low_t else ""),
            "_score": score,
        })

    # 1. Try Special:Search exact redirect first
    try:
        search_url = f"{BASE_URL}/index.php?search={urllib.parse.quote_plus(q)}&title=Special%3ASearch"
        page_html, final_url = _http_get(search_url, timeout=14, binary=False)
        assert isinstance(page_html, str)
        if "Special:Search" not in final_url and "search=" not in final_url and is_valid_media_page(page_html):
            title = _extract_page_title(page_html)
            profile = _extract_profile_fields(page_html)
            cats = _extract_wg_categories(page_html)
            synopsis = _extract_synopsis(page_html)
            poster = _extract_poster_url(page_html)
            rating, _ = _extract_rating(page_html)
            m_type = _detect_type(title, profile, cats)
            year = _extract_year(profile.get("release date", ""), cats)
            seen_urls.add(final_url)
            results.append({
                "title": title,
                "url": final_url,
                "snippet": (synopsis[:165] + "...") if len(synopsis) > 165 else synopsis,
                "type": m_type,
                "poster_url": poster,
                "year": year,
                "rating": rating,
                "_score": 100,
            })
        else:
            # Parse fulltext search hits from this response
            _parse_search_results(page_html, q, add_result)
    except Exception:
        pass

    # 2. If few results, also query fulltext=1 explicitly
    if len(results) < 3:
        try:
            ft_url = f"{BASE_URL}/index.php?search={urllib.parse.quote_plus(q)}&title=Special%3ASearch&fulltext=1"
            ft_html, _ = _http_get(ft_url, timeout=14, binary=False)
            assert isinstance(ft_html, str)
            _parse_search_results(ft_html, q, add_result)
        except Exception:
            pass

    # 3. Probe smart slug candidates directly if still empty
    if not results:
        for slug in _slug_variants(q, media_hint=media_hint):
            cand_url = normalize_asianwiki_url(slug)
            if not cand_url or cand_url in seen_urls:
                continue
            try:
                data = fetch_asianwiki_page(cand_url, timeout=12)
                if data.get("is_media_page"):
                    seen_urls.add(data["asianwiki_url"])
                    results.append({
                        "title": data["asianwiki_title"],
                        "url": data["asianwiki_url"],
                        "snippet": (data["synopsis"][:165] + "...") if len(data["synopsis"]) > 165 else data["synopsis"],
                        "type": data["type"],
                        "poster_url": data["poster_url"],
                        "year": data["year"],
                        "rating": data["asianwiki_rating"],
                        "_score": 95,
                    })
                    break
            except Exception:
                continue

    results.sort(key=lambda r: r.get("_score", 0), reverse=True)
    trimmed = []
    for item in results[:limit]:
        item.pop("_score", None)
        trimmed.append(item)
    return trimmed


def _parse_search_results(page_html: str, query: str, add_fn) -> None:
    q_words = set(re.findall(r"[a-z0-9]+", query.lower()))
    pattern = re.compile(
        r"<div class='mw-search-result-heading'>\s*<a href=\"([^\"]+)\"[^>]*title=\"([^\"]+)\"[^>]*>(.*?)</a>\s*</div>"
        r"(?:\s*<div class='searchresult'>(.*?)</div>)?",
        flags=re.IGNORECASE | re.DOTALL,
    )
    for m in pattern.finditer(page_html):
        href = html.unescape(m.group(1))
        title = html.unescape(m.group(2))
        snippet = _strip_tags(m.group(4) or "")
        url = normalize_asianwiki_url(href)
        if not url:
            continue
        t_low = title.lower()
        t_words = set(re.findall(r"[a-z0-9]+", t_low))
        overlap = len(q_words & t_words)
        score = overlap * 15
        if q_words and query.lower() in t_low:
            score += 40
        if "korean movie" in t_low or "korean drama" in t_low:
            score += 12
        # Penalize obviously wrong namespace or unrelated list pages
        if any(bad in t_low for bad in ("awards", "festival", "ost", "soundtrack")):
            score -= 25
        add_fn(title, url, snippet[:180], score)


def download_poster(poster_url: str, target_dir: Path, slug_id: str) -> str | None:
    """Download an AsianWiki poster image locally into target_dir and return relative filename."""
    if not poster_url:
        return None
    parsed = urllib.parse.urlparse(poster_url)
    if parsed.netloc.lower() not in {"asianwiki.com", "www.asianwiki.com"}:
        return None

    ext = Path(parsed.path).suffix.lower()
    if ext not in ALLOWED_IMAGE_EXTS:
        ext = ".jpg"

    safe_id = re.sub(r"[^a-zA-Z0-9_-]+", "-", slug_id).strip("-")[:70]
    if not safe_id:
        safe_id = hashlib.md5(poster_url.encode("utf-8")).hexdigest()[:12]

    target_dir.mkdir(parents=True, exist_ok=True)
    filename = f"{safe_id}{ext}"
    dest = target_dir / filename

    raw, _ = _http_get(poster_url, timeout=20, binary=True)
    assert isinstance(raw, bytes)
    if len(raw) < 1024:
        return None
    dest.write_bytes(raw)
    return filename


def resolve_drama_best_match(
    title: str,
    media_hint: str | None = None,
    candidate_slugs: list[str] | None = None,
    sleep_sec: float = 0.0,
) -> dict[str, Any] | None:
    """Try curated candidate slugs first, then smart slug variants, then AsianWiki search."""
    tried: set[str] = set()
    to_try: list[str] = []
    if candidate_slugs:
        to_try.extend(candidate_slugs)
    to_try.extend(_slug_variants(title, media_hint=media_hint))

    for slug in to_try:
        url = normalize_asianwiki_url(slug)
        if not url or url in tried:
            continue
        tried.add(url)
        try:
            data = fetch_asianwiki_page(url, timeout=14)
            if sleep_sec > 0:
                time.sleep(sleep_sec)
            if not data.get("is_media_page"):
                continue
            # If user expects Film and page is Drama (or vice versa), still remember it as fallback
            if media_hint and data.get("type") != media_hint:
                # Only skip if there are more explicit hints left
                continue_later = any("(korean movie)" in s.lower() or "(movie)" in s.lower() or "(korean drama)" in s.lower() for s in to_try[to_try.index(slug) + 1:])
                if continue_later:
                    continue
            return data
        except urllib.error.HTTPError as e:
            if e.code in (429, 503):
                time.sleep(1.5)
            continue
        except (LookupError, ValueError):
            continue
        except RuntimeError:
            # Cloudflare challenge — bubble up so batch sync can stop gracefully
            raise
        except Exception:
            continue

    # Fallback: Special:Search
    try:
        hits = search_asianwiki(title, limit=5, media_hint=media_hint)
        q_words = set(re.findall(r"[a-z0-9]+", title.lower()))
        for hit in hits:
            h_url = hit.get("url", "")
            if not h_url or h_url in tried:
                continue
            h_words = set(re.findall(r"[a-z0-9]+", hit.get("title", "").lower()))
            # Require at least reasonable word overlap so we don't fetch random pages
            if q_words and len(q_words & h_words) == 0:
                continue
            if len(q_words) >= 2 and len(q_words & h_words) < max(1, len(q_words) // 2):
                continue
            tried.add(h_url)
            try:
                data = fetch_asianwiki_page(h_url, timeout=14)
                if sleep_sec > 0:
                    time.sleep(sleep_sec)
                if data.get("is_media_page"):
                    return data
            except Exception:
                continue
    except Exception:
        pass

    return None
