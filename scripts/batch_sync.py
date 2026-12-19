"""Batch sync posters, synopses, cast & metadata from AsianWiki for data/dramas.json."""

from __future__ import annotations

import argparse
import concurrent.futures
import json
import os
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_FILE = ROOT / "public" / "data" / "dramas.json"
POSTERS_DIR = ROOT / "public" / "posters"

sys.path.insert(0, str(ROOT))
import asianwiki  # noqa: E402

LOCK = threading.Lock()


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def save_db(db: dict) -> None:
    db.setdefault("meta", {})
    db["meta"]["total"] = len(db.get("dramas", []))
    db["meta"]["updated_at"] = now_iso()
    tmp = DATA_FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(db, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, DATA_FILE)


def sync_one(entry: dict) -> tuple[str, bool, dict | None, str]:
    title = entry["title"]
    try:
        info = None
        if entry.get("asianwiki_url"):
            info = asianwiki.fetch_asianwiki_page(entry["asianwiki_url"], timeout=16)
        else:
            info = asianwiki.resolve_drama_best_match(
                title=title,
                media_hint=entry.get("type"),
                candidate_slugs=entry.get("asianwiki_hints") or [],
                sleep_sec=0.05,
            )
        if not info:
            return entry["id"], False, None, "NOT_FOUND"

        local_poster = entry.get("poster_local", "")
        if info.get("poster_url"):
            try:
                fname = asianwiki.download_poster(info["poster_url"], POSTERS_DIR, entry["id"])
                if fname:
                    local_poster = f"/posters/{fname}"
            except Exception:
                pass
        info["_local_poster"] = local_poster
        return entry["id"], True, info, "OK"
    except RuntimeError as e:
        return entry["id"], False, None, f"BLOCKED: {e}"
    except Exception as e:
        return entry["id"], False, None, f"ERROR: {e}"


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--only-missing", action="store_true")
    parser.add_argument("--overrides", default="", help="Optional JSON file mapping id or title -> asianwiki_url")
    args = parser.parse_args()

    db = json.loads(DATA_FILE.read_text(encoding="utf-8"))
    dramas = db["dramas"]

    if args.overrides:
        ov_path = Path(args.overrides)
        if ov_path.exists():
            ov = json.loads(ov_path.read_text(encoding="utf-8"))
            for d in dramas:
                if d["id"] in ov:
                    d["asianwiki_url"] = ov[d["id"]]
                elif d["title"] in ov:
                    d["asianwiki_url"] = ov[d["title"]]

    targets = [
        d for d in dramas
        if (not args.only_missing)
        or (not d.get("synced"))
        or (not d.get("poster_local"))
    ]
    print(f"Starting AsianWiki sync for {len(targets)}/{len(dramas)} items with {args.workers} workers...")

    by_id = {d["id"]: d for d in dramas}
    ok_count = 0
    miss_list: list[tuple[str, str, str]] = []
    done = 0

    POSTERS_DIR.mkdir(parents=True, exist_ok=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        future_map = {pool.submit(sync_one, d): d for d in targets}
        for fut in concurrent.futures.as_completed(future_map):
            orig = future_map[fut]
            item_id, ok, info, status = fut.result()
            done += 1
            if ok and info:
                d = by_id[item_id]
                d["asianwiki_url"] = info.get("asianwiki_url", "")
                d["asianwiki_title"] = info.get("asianwiki_title", "")
                if info.get("type"):
                    d["type"] = info["type"]
                if info.get("poster_url"):
                    d["poster_url"] = info["poster_url"]
                if info.get("_local_poster"):
                    d["poster_local"] = info["_local_poster"]
                if info.get("synopsis"):
                    d["synopsis"] = info["synopsis"]
                for f in ("hangul", "romanization", "release_date", "network", "episodes", "runtime", "director", "writer", "country"):
                    if info.get(f):
                        d[f] = info[f]
                if info.get("year") is not None:
                    d["year"] = info["year"]
                if info.get("asianwiki_rating") is not None:
                    d["asianwiki_rating"] = info["asianwiki_rating"]
                if info.get("asianwiki_votes") is not None:
                    d["asianwiki_votes"] = info["asianwiki_votes"]
                if info.get("cast"):
                    d["cast"] = info["cast"]
                if info.get("genres"):
                    d["genres"] = info["genres"]
                d["synced"] = bool(d.get("asianwiki_url") and (d.get("poster_local") or d.get("synopsis")))
                d["synced_at"] = now_iso()
                ok_count += 1
                has_p = "P" if d.get("poster_local") else "-"
                has_s = "S" if d.get("synopsis") else "-"
                print(f"[{done:03d}/{len(targets)}] OK [{has_p}{has_s}] {orig['title']} -> {d['asianwiki_title']} ({d.get('year') or '?'})")
            else:
                miss_list.append((item_id, orig["title"], status))
                print(f"[{done:03d}/{len(targets)}] MISS ({status}) {orig['title']}")

            if done % 15 == 0:
                with LOCK:
                    save_db(db)

    save_db(db)
    print(f"\nDONE: {ok_count}/{len(targets)} synced successfully. Missing: {len(miss_list)}")
    if miss_list:
        print("Unmatched titles:")
        for item_id, t, st in miss_list:
            print(f"  - {item_id} | {t} | {st}")


if __name__ == "__main__":
    main()
