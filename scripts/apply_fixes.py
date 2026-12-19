import json
import sys
sys.path.insert(0, r"C:\Users\Erryck Eka Adytyas\.gemini\antigravity\scratch\drakor-vault")
import asianwiki
from pathlib import Path
from datetime import datetime, timezone

ROOT = Path(r"C:\Users\Erryck Eka Adytyas\.gemini\antigravity\scratch\drakor-vault")
DATA_FILE = ROOT / "public" / "data" / "dramas.json"
POSTERS_DIR = ROOT / "public" / "posters"

overrides = {
    "023-would-you-marry-me": "https://asianwiki.com/Would_You_Marry_Me",
    "059-karma": "https://asianwiki.com/Karma_(Netflix)",
    "070-the-frog": "https://asianwiki.com/The_Frog_(Netflix)",
    "078-little-women": "https://asianwiki.com/Little_Women_(2022)",
    "091-bloodhounds": "https://asianwiki.com/Bloodhounds_(Netflix)",
    "104-ballerina": "https://asianwiki.com/Ballerina_(Netflix)",
    "107-shark-the-storm-2": "https://asianwiki.com/Shark:_The_Beginning",
    "120-a-shop-for-killers-2": "https://asianwiki.com/A_Shop_for_Killers_S2",
    "128-hi-five": "https://asianwiki.com/Hi-5",
    "139-sweet-home": "https://asianwiki.com/Sweet_Home_(Netflix)",
    "164-d-p": "https://asianwiki.com/D.P._(Netflix)",
}

db = json.loads(DATA_FILE.read_text(encoding="utf-8"))
by_id = {d["id"]: d for d in db["dramas"]}

for did, url in overrides.items():
    d = by_id[did]
    info = asianwiki.fetch_asianwiki_page(url, timeout=16)
    d["asianwiki_url"] = info["asianwiki_url"]
    d["asianwiki_title"] = info["asianwiki_title"]
    if info.get("type"):
        d["type"] = info["type"]
    if info.get("poster_url"):
        d["poster_url"] = info["poster_url"]
        fname = asianwiki.download_poster(info["poster_url"], POSTERS_DIR, did)
        if fname:
            d["poster_local"] = f"/posters/{fname}"
    if info.get("synopsis"):
        d["synopsis"] = info["synopsis"]
    for f in ("hangul", "romanization", "release_date", "network", "episodes", "runtime", "director", "writer", "country"):
        d[f] = info.get(f, "")
    d["year"] = info.get("year")
    d["asianwiki_rating"] = info.get("asianwiki_rating")
    d["asianwiki_votes"] = info.get("asianwiki_votes")
    d["cast"] = info.get("cast", [])
    d["genres"] = info.get("genres", [])
    d["synced"] = bool(d.get("asianwiki_url") and (d.get("poster_local") or d.get("synopsis")))
    d["synced_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    print(f"FIXED {did} -> {d['asianwiki_title']} | {d['type']} | {d['year']} | {d['country']} | P={bool(d['poster_local'])} S={len(d['synopsis'])}")

# Also fix Butterfly (not an AsianWiki entry; US/Korea Amazon Prime series starring Daniel Dae Kim)
bf = by_id["110-butterfly"]
bf["asianwiki_url"] = ""
bf["asianwiki_title"] = ""
bf["poster_url"] = ""
bf["poster_local"] = ""
bf["hangul"] = ""
bf["romanization"] = ""
bf["year"] = 2025
bf["network"] = "Prime Video"
bf["country"] = "USA / South Korea"
bf["episodes"] = "6"
bf["release_date"] = "August 13, 2025"
bf["director"] = ""
bf["writer"] = ""
bf["asianwiki_rating"] = None
bf["asianwiki_votes"] = None
bf["cast"] = [{"name": "Daniel Dae Kim", "role": "David Jung"}, {"name": "Reina Hardesty", "role": "Rebecca"}, {"name": "Kim Ji-Hoon", "role": "Gun"}]
bf["genres"] = ["Action", "Spy Thriller"]
bf["synopsis"] = "A spy thriller starring Daniel Dae Kim as David Jung, a former U.S. intelligence operative living in South Korea whose life shatters when a ruthless young assassin named Rebecca is sent to eliminate him."
bf["synced"] = False
bf["synced_at"] = ""
# Remove wrong cached Butterfly poster if any
for p in POSTERS_DIR.glob("110-butterfly.*"):
    p.unlink(missing_ok=True)
print("CLEANED 110-butterfly (Prime Video US/KR series)")

# Fix note for Shark: The Storm 2 -> actually Shark: The Beginning (2021 prequel film) or Shark: The Storm (2025 series)
# Fix Player 2 missing synopsis gracefully (from AsianWiki page notes/known premise)
p2 = by_id["087-the-player-2-master-of-swindlers"]
if not p2.get("synopsis"):
    p2["synopsis"] = "Kang Ha-Ri (Song Seung-Heon) leads a skilled team of swindlers, hackers, fighters, and drivers who target corrupt elites and steal back their dirty money to deliver vigilante justice. (Halaman AsianWiki tidak mencantumkan paragraf sinopsis terpisah.)"
    print("FILLED synopsis note for 087-the-player-2-master-of-swindlers")

# Also make sure Would You Marry Me (actually SBS Drama 2025, not Film) is clean
DATA_FILE.write_text(json.dumps(db, ensure_ascii=False, indent=2), encoding="utf-8")
print("\nSaved patched dramas.json!")
