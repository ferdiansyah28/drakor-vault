"""Local web server & AsianWiki auto-fill API for DrakorVault (Python stdlib only)."""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import re
import sys
import threading
import time
import urllib.parse
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent
STATIC_DIR = ROOT / "public"
DATA_FILE = STATIC_DIR / "data" / "dramas.json"
POSTERS_DIR = STATIC_DIR / "posters"

sys.path.insert(0, str(ROOT))
import asianwiki  # noqa: E402

DATA_LOCK = threading.RLock()
SYNC_LOCK = threading.Lock()
SYNC_STATE: dict[str, Any] = {
    "running": False,
    "total": 0,
    "done": 0,
    "succeeded": 0,
    "failed": 0,
    "current_title": "",
    "message": "Idle",
    "stopped_reason": "",
}

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("image/svg+xml", ".svg")


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def load_db() -> dict[str, Any]:
    with DATA_LOCK:
        if not DATA_FILE.exists():
            return {"categories": [], "dramas": [], "meta": {}}
        return json.loads(DATA_FILE.read_text(encoding="utf-8"))


def save_db(db: dict[str, Any]) -> None:
    with DATA_LOCK:
        db.setdefault("meta", {})
        db["meta"]["total"] = len(db.get("dramas", []))
        db["meta"]["updated_at"] = now_iso()
        DATA_FILE.parent.mkdir(parents=True, exist_ok=True)
        tmp = DATA_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(db, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, DATA_FILE)


def slugify(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", (text or "").lower()).strip("-")[:50] or "entry"


def make_new_id(dramas: list[dict[str, Any]], title: str) -> str:
    max_order = max((int(d.get("order", 0)) for d in dramas), default=0)
    next_num = max_order + 1
    candidate = f"{next_num:03d}-{slugify(title)}"
    existing = {d.get("id") for d in dramas}
    suffix = 2
    while candidate in existing:
        candidate = f"{next_num:03d}-{slugify(title)}-{suffix}"
        suffix += 1
    return candidate


def apply_asianwiki_data(entry: dict[str, Any], info: dict[str, Any], overwrite_title: bool = False) -> None:
    entry["asianwiki_url"] = info.get("asianwiki_url", "") or entry.get("asianwiki_url", "")
    entry["asianwiki_title"] = info.get("asianwiki_title", "") or entry.get("asianwiki_title", "")
    if overwrite_title and info.get("title"):
        entry["title"] = info["title"]
    if info.get("type"):
        entry["type"] = info["type"]
    if info.get("poster_url"):
        entry["poster_url"] = info["poster_url"]
        try:
            local_name = asianwiki.download_poster(info["poster_url"], POSTERS_DIR, entry["id"])
            if local_name:
                entry["poster_local"] = f"/posters/{local_name}"
        except Exception:
            pass
    if info.get("synopsis"):
        entry["synopsis"] = info["synopsis"]
    for field in (
        "hangul",
        "romanization",
        "release_date",
        "network",
        "episodes",
        "runtime",
        "director",
        "writer",
        "country",
    ):
        val = info.get(field)
        if val:
            entry[field] = val
    if info.get("year") is not None:
        entry["year"] = info["year"]
    if info.get("asianwiki_rating") is not None:
        entry["asianwiki_rating"] = info["asianwiki_rating"]
    if info.get("asianwiki_votes") is not None:
        entry["asianwiki_votes"] = info["asianwiki_votes"]
    if info.get("cast"):
        entry["cast"] = info["cast"]
    if info.get("genres"):
        entry["genres"] = info["genres"]
    entry["synced"] = bool(entry.get("asianwiki_url") and (entry.get("poster_local") or entry.get("poster_url") or entry.get("synopsis")))
    entry["synced_at"] = now_iso()


def run_background_sync(only_missing: bool = True) -> None:
    try:
        db = load_db()
        dramas = db.get("dramas", [])
        targets = [
            d for d in dramas
            if (not only_missing) or (not d.get("synced")) or (not d.get("poster_local") and not d.get("poster_url"))
        ]
        with SYNC_LOCK:
            SYNC_STATE.update({
                "running": True,
                "total": len(targets),
                "done": 0,
                "succeeded": 0,
                "failed": 0,
                "current_title": "",
                "stopped_reason": "",
                "message": f"Menyinkronkan {len(targets)} judul dari AsianWiki...",
            })

        for item in targets:
            title = item.get("title", "")
            item_id = item.get("id", "")
            with SYNC_LOCK:
                SYNC_STATE["current_title"] = title
            try:
                info = None
                if item.get("asianwiki_url"):
                    info = asianwiki.fetch_asianwiki_page(item["asianwiki_url"])
                else:
                    info = asianwiki.resolve_drama_best_match(
                        title=title,
                        media_hint=item.get("type"),
                        candidate_slugs=item.get("asianwiki_hints") or [],
                        sleep_sec=0.15,
                    )
                if info:
                    with DATA_LOCK:
                        fresh_db = load_db()
                        for d in fresh_db.get("dramas", []):
                            if d.get("id") == item_id:
                                apply_asianwiki_data(d, info)
                                break
                        save_db(fresh_db)
                    with SYNC_LOCK:
                        SYNC_STATE["succeeded"] += 1
                else:
                    with SYNC_LOCK:
                        SYNC_STATE["failed"] += 1
            except RuntimeError as e:
                with SYNC_LOCK:
                    SYNC_STATE["stopped_reason"] = str(e)
                    SYNC_STATE["message"] = str(e)
                    SYNC_STATE["running"] = False
                return
            except Exception:
                with SYNC_LOCK:
                    SYNC_STATE["failed"] += 1
            finally:
                with SYNC_LOCK:
                    SYNC_STATE["done"] += 1
            time.sleep(0.25)

        with SYNC_LOCK:
            SYNC_STATE["running"] = False
            SYNC_STATE["current_title"] = ""
            SYNC_STATE["message"] = (
                f"Selesai! {SYNC_STATE['succeeded']} berhasil tersinkron, "
                f"{SYNC_STATE['failed']} belum ditemukan di AsianWiki."
            )
    except Exception as e:
        with SYNC_LOCK:
            SYNC_STATE["running"] = False
            SYNC_STATE["message"] = f"Error sinkronisasi: {e}"


class DrakorHandler(BaseHTTPRequestHandler):
    server_version = "DrakorVault/1.0"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # Concise server logs
        if "/api/sync-status" in (args[0] if args else ""):
            return
        print(f"[{self.log_date_time_string()}] {format % args}")

    def _send_json(self, status: int, payload: Any) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        if length > 20 * 1024 * 1024:
            raise ValueError("Ukuran request terlalu besar.")
        raw = self.rfile.read(length)
        data = json.loads(raw.decode("utf-8"))
        if not isinstance(data, dict):
            raise ValueError("Payload JSON harus berupa objek.")
        return data

    def _serve_file(self, base_dir: Path, rel_path: str, cache_seconds: int = 0) -> None:
        cleaned = urllib.parse.unquote(rel_path).lstrip("/\\")
        target = (base_dir / cleaned).resolve()
        try:
            target.relative_to(base_dir.resolve())
        except ValueError:
            self._send_json(403, {"error": "Akses ditolak."})
            return
        if not target.exists() or not target.is_file():
            self._send_json(404, {"error": "File tidak ditemukan."})
            return
        mime, _ = mimetypes.guess_type(str(target))
        data = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mime or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        if cache_seconds > 0:
            self.send_header("Cache-Control", f"public, max-age={cache_seconds}")
        else:
            self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        if path == "/api/health":
            db = load_db()
            dramas = db.get("dramas", [])
            synced = sum(1 for d in dramas if d.get("synced"))
            self._send_json(200, {"ok": True, "asianwiki": True, "total": len(dramas), "synced": synced})
            return

        if path == "/api/dramas":
            self._send_json(200, load_db())
            return

        if path == "/api/sync-status":
            with SYNC_LOCK:
                self._send_json(200, dict(SYNC_STATE))
            return

        if path == "/api/export":
            db = load_db()
            raw = json.dumps(db, ensure_ascii=False, indent=2).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Disposition", 'attachment; filename="drakor-vault-backup.json"')
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)
            return

        if path == "/api/poster-proxy":
            qs = urllib.parse.parse_qs(parsed.query)
            img_url = (qs.get("url") or [""])[0].strip()
            if not img_url:
                self._send_json(400, {"error": "Parameter url wajib diisi."})
                return
            img_parsed = urllib.parse.urlparse(img_url)
            if (
                img_parsed.scheme not in {"http", "https"}
                or img_parsed.netloc.lower() not in {"asianwiki.com", "www.asianwiki.com"}
                or not img_parsed.path.startswith("/images/")
            ):
                self._send_json(400, {"error": "Hanya gambar dari asianwiki.com/images/ yang diizinkan."})
                return
            try:
                raw, _ = asianwiki._http_get(img_url, timeout=15, binary=True)
                assert isinstance(raw, bytes)
                mime, _ = mimetypes.guess_type(img_parsed.path)
                self.send_response(200)
                self.send_header("Content-Type", mime or "image/jpeg")
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("Cache-Control", "public, max-age=86400")
                self.end_headers()
                self.wfile.write(raw)
            except Exception as e:
                self._send_json(502, {"error": f"Gagal memuat poster AsianWiki: {e}"})
            return

        if path in {"/", "/index.html"}:
            self._serve_file(STATIC_DIR, "index.html")
            return

        if path.startswith("/posters/"):
            self._serve_file(POSTERS_DIR, path[len("/posters/"):], cache_seconds=604800)
            return

        if path.startswith("/static/"):
            self._serve_file(STATIC_DIR, path[len("/static/"):])
            return

        if path == "/data/dramas.json":
            self._serve_file(STATIC_DIR / "data", "dramas.json")
            return

        # Convenience fallback for root-level assets like /styles.css, /app.js, /favicon.svg
        if "." in Path(path).name:
            self._serve_file(STATIC_DIR, path.lstrip("/"))
            return

        self._serve_file(STATIC_DIR, "index.html")

    def do_POST(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        try:
            body = self._read_json()
        except Exception as e:
            self._send_json(400, {"error": f"JSON tidak valid: {e}"})
            return

        if path == "/api/asianwiki/search":
            query = str(body.get("query", "")).strip()
            limit = max(1, min(15, int(body.get("limit", 8))))
            media_hint = body.get("media_hint") or None
            if not query:
                self._send_json(400, {"error": "Masukkan judul drama/film atau URL AsianWiki."})
                return
            try:
                hits = asianwiki.search_asianwiki(query, limit=limit, media_hint=media_hint)
                self._send_json(200, {"query": query, "results": hits})
            except Exception as e:
                self._send_json(502, {"error": f"Gagal mencari di AsianWiki: {e}"})
            return

        if path == "/api/asianwiki/fetch":
            url_or_slug = str(body.get("url", "") or body.get("query", "")).strip()
            if not url_or_slug:
                self._send_json(400, {"error": "URL atau judul AsianWiki wajib diisi."})
                return
            try:
                info = asianwiki.fetch_asianwiki_page(url_or_slug)
                self._send_json(200, info)
            except LookupError as e:
                self._send_json(404, {"error": str(e)})
            except ValueError as e:
                self._send_json(400, {"error": str(e)})
            except Exception as e:
                self._send_json(502, {"error": f"Gagal mengambil data dari AsianWiki: {e}"})
            return

        if path == "/api/dramas":
            title = str(body.get("title", "")).strip()
            aw_url = str(body.get("asianwiki_url", "")).strip()
            auto_fetch = bool(body.get("auto_fetch", False))
            if not title and not aw_url:
                self._send_json(400, {"error": "Judul atau URL AsianWiki wajib diisi."})
                return

            with DATA_LOCK:
                db = load_db()
                dramas = db.setdefault("dramas", [])
                new_id = make_new_id(dramas, title or aw_url.rsplit("/", 1)[-1])
                max_order = max((int(d.get("order", 0)) for d in dramas), default=0)
                entry: dict[str, Any] = {
                    "id": new_id,
                    "order": max_order + 1,
                    "title": title or "Untitled",
                    "raw_title": title or "Untitled",
                    "category": str(body.get("category") or "Romance / Melo"),
                    "type": str(body.get("type") or "Drama"),
                    "status": str(body.get("status") or "watched"),
                    "favorite": bool(body.get("favorite", False)),
                    "personal_rating": body.get("personal_rating"),
                    "rewatch_count": int(body.get("rewatch_count") or 0),
                    "notes": str(body.get("notes") or ""),
                    "watched_date": str(body.get("watched_date") or datetime.now().strftime("%Y-%m-%d")),
                    "asianwiki_hints": [],
                    "asianwiki_url": aw_url,
                    "asianwiki_title": str(body.get("asianwiki_title") or ""),
                    "poster_local": "",
                    "poster_url": str(body.get("poster_url") or ""),
                    "synopsis": str(body.get("synopsis") or ""),
                    "hangul": str(body.get("hangul") or ""),
                    "romanization": str(body.get("romanization") or ""),
                    "year": body.get("year"),
                    "release_date": str(body.get("release_date") or ""),
                    "network": str(body.get("network") or ""),
                    "episodes": str(body.get("episodes") or ""),
                    "runtime": str(body.get("runtime") or ""),
                    "director": str(body.get("director") or ""),
                    "writer": str(body.get("writer") or ""),
                    "country": str(body.get("country") or "South Korea"),
                    "asianwiki_rating": body.get("asianwiki_rating"),
                    "asianwiki_votes": body.get("asianwiki_votes"),
                    "cast": body.get("cast") if isinstance(body.get("cast"), list) else [],
                    "genres": body.get("genres") if isinstance(body.get("genres"), list) else [],
                    "synced": bool(aw_url or body.get("synopsis") or body.get("poster_url")),
                    "synced_at": now_iso() if (aw_url or body.get("synopsis") or body.get("poster_url")) else "",
                    "created_at": now_iso(),
                }

                # Download poster locally when adding with AsianWiki poster URL
                if entry["poster_url"] and "asianwiki.com" in entry["poster_url"]:
                    try:
                        local_name = asianwiki.download_poster(entry["poster_url"], POSTERS_DIR, new_id)
                        if local_name:
                            entry["poster_local"] = f"/posters/{local_name}"
                    except Exception:
                        pass

                # Optionally auto-fetch from AsianWiki right on save if metadata is missing
                if auto_fetch and (aw_url or title) and (not entry["synopsis"] or not entry["poster_local"]):
                    try:
                        info = (
                            asianwiki.fetch_asianwiki_page(aw_url)
                            if aw_url
                            else asianwiki.resolve_drama_best_match(title, media_hint=entry["type"])
                        )
                        if info:
                            apply_asianwiki_data(entry, info, overwrite_title=not title)
                    except Exception:
                        pass

                dramas.append(entry)
                save_db(db)
            self._send_json(201, entry)
            return

        m_sync = re.match(r"^/api/dramas/([^/]+)/sync$", path)
        if m_sync:
            drama_id = urllib.parse.unquote(m_sync.group(1))
            override_url = str(body.get("url") or body.get("asianwiki_url") or "").strip()
            overwrite_title = bool(body.get("overwrite_title", False))
            with DATA_LOCK:
                db = load_db()
                target = next((d for d in db.get("dramas", []) if d.get("id") == drama_id), None)
            if not target:
                self._send_json(404, {"error": "Drama tidak ditemukan."})
                return
            try:
                if override_url:
                    info = asianwiki.fetch_asianwiki_page(override_url)
                elif target.get("asianwiki_url"):
                    info = asianwiki.fetch_asianwiki_page(target["asianwiki_url"])
                else:
                    info = asianwiki.resolve_drama_best_match(
                        target.get("title", ""),
                        media_hint=target.get("type"),
                        candidate_slugs=target.get("asianwiki_hints") or [],
                    )
                if not info:
                    self._send_json(404, {"error": f"Tidak menemukan '{target.get('title')}' di AsianWiki. Coba paste URL AsianWiki langsung."})
                    return
                with DATA_LOCK:
                    db = load_db()
                    fresh = next((d for d in db.get("dramas", []) if d.get("id") == drama_id), None)
                    if not fresh:
                        self._send_json(404, {"error": "Drama tidak ditemukan."})
                        return
                    apply_asianwiki_data(fresh, info, overwrite_title=overwrite_title)
                    save_db(db)
                self._send_json(200, fresh)
            except Exception as e:
                self._send_json(502, {"error": f"Gagal sync dari AsianWiki: {e}"})
            return

        if path == "/api/sync-missing":
            only_missing = bool(body.get("only_missing", True))
            with SYNC_LOCK:
                if SYNC_STATE["running"]:
                    self._send_json(200, {"started": False, "state": dict(SYNC_STATE)})
                    return
            t = threading.Thread(target=run_background_sync, args=(only_missing,), daemon=True)
            t.start()
            self._send_json(202, {"started": True, "message": "Sinkronisasi AsianWiki dimulai di latar belakang."})
            return

        if path == "/api/import":
            incoming = body.get("dramas")
            if not isinstance(incoming, list):
                self._send_json(400, {"error": "Format backup tidak valid (missing dramas array)."})
                return
            with DATA_LOCK:
                current = load_db()
                categories = body.get("categories") if isinstance(body.get("categories"), list) else current.get("categories", [])
                new_db = {
                    "categories": categories,
                    "dramas": incoming,
                    "meta": {"total": len(incoming), "source": "AsianWiki", "imported_at": now_iso()},
                }
                save_db(new_db)
            self._send_json(200, {"ok": True, "total": len(incoming)})
            return

        self._send_json(404, {"error": "Endpoint tidak ditemukan."})

    def do_PUT(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        m = re.match(r"^/api/dramas/([^/]+)$", parsed.path)
        if not m:
            self._send_json(404, {"error": "Endpoint tidak ditemukan."})
            return
        drama_id = urllib.parse.unquote(m.group(1))
        try:
            body = self._read_json()
        except Exception as e:
            self._send_json(400, {"error": f"JSON tidak valid: {e}"})
            return

        allowed = {
            "title",
            "category",
            "type",
            "status",
            "favorite",
            "personal_rating",
            "rewatch_count",
            "notes",
            "watched_date",
            "synopsis",
            "poster_url",
            "asianwiki_url",
            "year",
            "network",
            "episodes",
            "runtime",
            "director",
            "writer",
            "hangul",
        }
        with DATA_LOCK:
            db = load_db()
            target = next((d for d in db.get("dramas", []) if d.get("id") == drama_id), None)
            if not target:
                self._send_json(404, {"error": "Drama tidak ditemukan."})
                return
            for key, val in body.items():
                if key in allowed:
                    target[key] = val
            # If user manually supplied a new AsianWiki poster URL, try caching locally
            if "poster_url" in body and isinstance(body["poster_url"], str) and "asianwiki.com" in body["poster_url"]:
                try:
                    local_name = asianwiki.download_poster(body["poster_url"], POSTERS_DIR, drama_id)
                    if local_name:
                        target["poster_local"] = f"/posters/{local_name}"
                except Exception:
                    pass
            target["updated_at"] = now_iso()
            save_db(db)
            self._send_json(200, target)

    def do_DELETE(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        m = re.match(r"^/api/dramas/([^/]+)$", parsed.path)
        if not m:
            self._send_json(404, {"error": "Endpoint tidak ditemukan."})
            return
        drama_id = urllib.parse.unquote(m.group(1))
        with DATA_LOCK:
            db = load_db()
            dramas = db.get("dramas", [])
            target = next((d for d in dramas if d.get("id") == drama_id), None)
            if not target:
                self._send_json(404, {"error": "Drama tidak ditemukan."})
                return
            db["dramas"] = [d for d in dramas if d.get("id") != drama_id]
            save_db(db)
        self._send_json(200, {"deleted": drama_id})


def main() -> None:
    parser = argparse.ArgumentParser(description="DrakorVault local server with live AsianWiki integration.")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()

    POSTERS_DIR.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer((args.host, args.port), DrakorHandler)
    print(f"DrakorVault aktif di http://{args.host}:{args.port}")
    print("Terhubung ke AsianWiki untuk pencarian & auto-fill poster + sinopsis.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nServer dihentikan.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
