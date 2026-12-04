"""Sestaví všechna JSON data sezóny do data/<sezóna>/.

    python -m nbl.build                    # rozpis + FIBA + přepočet (výchozí sezóna podle data)
    python -m nbl.build --season 2026/27
    python -m nbl.build --offline          # jen přepočet z archivu raw/ (bez sítě)
    python -m nbl.build --debug            # vypíše ukázku HTML rozpisu (ladění scraperu)

Struktura výstupu (data/2026-27/):
    index.json              manifest: sezóna, čas, počty, týmy, cesty k souborům
    schedule.json           všechny zápasy ligy (odehrané i budoucí, s FIBA ID a odkazy)
    standings.json          tabulka
    league.json             ligové průměry + srovnávací tabulka týmů (ratingy, four factors, pořadí)
    leaders.json            žebříčky hráčů
    players.json            všichni hráči (sezónní součty, průměry, pokročilé metriky)
    teams/<slug>.json       sezóna týmu (+ hráči s deníkem, pětky, zápasy)
    matches/<fibaId>.json   rozbor zápasu
    raw/<fibaId>.json.gz    archiv surového FIBA data.json (zdroj pravdy pro přepočet)
"""
from __future__ import annotations

import argparse
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import fiba, metrics, schedule, scouting, season
from .teams import identify, is_reserve
from .util import read_json, write_json, write_json_gz

ROOT = Path(__file__).resolve().parent.parent
DATA = Path(os.environ.get("NBL_DATA_DIR") or ROOT / "data")


def season_dir(season_label: str) -> Path:
    return DATA / schedule.season_key(season_label)


def now_utc() -> datetime:
    return datetime.now(timezone.utc)


# ------------------------------------------------------------------ rozpis

def load_schedule(sdir: Path) -> list[dict]:
    return (read_json(sdir / "schedule.json", {}) or {}).get("fixtures", [])


def update_schedule(season_label: str, fixtures: list[dict], *, debug: bool = False) -> tuple[list[dict], dict]:
    fetcher = schedule.Fetcher()
    res = schedule.discover(season_label, fetcher, fixtures, debug=debug)
    found = res["fixtures"]
    if not found and fixtures:
        print("WARN rozpis se nepodařilo stáhnout — ponechávám uložený", file=sys.stderr)
        return fixtures, res
    if season_label == schedule.current_season():
        n = schedule.resolve_fiba_ids(found, fetcher)
    else:  # minulá sezóna: dohledat FIBA ID u všech zápasů (týmové stránky už ukazují novou sezónu)
        n = schedule.resolve_fiba_ids(found, fetcher, days_back=100000, days_ahead=0)
    print(f"rozpis: {len(found)} zápasů, {len(res['teams'])} týmů, zdroje {res['sources']}, nově FIBA ID: {n}")
    return found, res


# ------------------------------------------------------------------ FIBA

def apply_fiba_overrides(sdir: Path, fixtures: list[dict]) -> int:
    """Ručně zadaná FIBA ID z data/<sezóna>/fiba_overrides.json ({"<nblId>": <fibaId>}).

    Pojistka pro případ, že nbl.basketball FIBA odkaz neukáže nebo je nedostupný
    (od 11/2026 vrací runnerům GitHub Actions HTTP 403). Ruční ID má přednost.
    """
    overrides = read_json(sdir / "fiba_overrides.json", {}) or {}
    n = 0
    for f in fixtures:
        fid = overrides.get(str(f.get("nblId")))
        if fid and f.get("fibaId") != int(fid):
            f["fibaId"] = int(fid)
            schedule.finalize(f)
            n += 1
    return n


def assign_fiba_candidates(sdir: Path, fixtures: list[dict], fetch=None, now: datetime | None = None) -> int:
    """FIBA ID bez známého zápasu (data/<sezóna>/fiba_candidates.json, seznam čísel):
    stáhne data.json, podle týmů je přiřadí nejbližšímu odehranému zápasu bez FIBA ID
    a zapíše do fiba_overrides.json. Nepřiřazená ID zůstanou v seznamu.
    """
    cpath = sdir / "fiba_candidates.json"
    cands = [int(x) for x in read_json(cpath, []) or []]
    if not cands:
        return 0
    if fetch is None:
        import requests
        session = requests.Session()
        fetch = lambda fid: fiba.fetch(fid, session)  # noqa: E731
    now = now or now_utc()
    opath = sdir / "fiba_overrides.json"
    overrides = read_json(opath, {}) or {}
    assigned = {f.get("fibaId") for f in fixtures}
    left, n = [], 0
    for fid in cands:
        if fid in assigned:
            continue
        raw = fetch(fid)
        if not raw:
            left.append(fid)
            continue
        t1, t2 = (raw.get("tm") or {}).get("1") or {}, (raw.get("tm") or {}).get("2") or {}
        if raw_is_reserve(raw):
            print(f"WARN FIBA {fid} ({t1.get('name')} – {t2.get('name')}): rezerva/mládež, ne NBL", file=sys.stderr)
            continue
        pair = {identify(t1.get("name") or "", t1.get("shortName") or "")[0],
                identify(t2.get("name") or "", t2.get("shortName") or "")[0]}
        opts = [f for f in fixtures if not f.get("fibaId") and f.get("datetime")
                and {f.get("homeSlug"), f.get("awaySlug")} == pair
                and datetime.fromisoformat(f["datetime"]) <= now + timedelta(days=3)]
        if not opts:
            print(f"WARN FIBA {fid} ({t1.get('name')} – {t2.get('name')}): žádný zápas rozpisu bez FIBA ID", file=sys.stderr)
            left.append(fid)
            continue
        f = min(opts, key=lambda x: abs(datetime.fromisoformat(x["datetime"]) - now))
        f["fibaId"] = fid
        schedule.finalize(f)
        overrides[str(f["nblId"])] = fid
        assigned.add(fid)
        n += 1
        print(f"FIBA {fid} přiřazeno: {f.get('homeLabel')} – {f.get('awayLabel')} ({f.get('date')})")
    if n:
        write_json(opath, dict(sorted(overrides.items())))
        write_json(cpath, left)
    return n


def raw_path(sdir: Path, fid: int) -> Path:
    return sdir / "raw" / f"{fid}.json.gz"


def raw_is_reserve(raw: dict) -> bool:
    """FIBA záznam zápasu rezerv nebo mládeže (podle jmen obou týmů)."""
    tm = (raw or {}).get("tm") or {}
    return any(is_reserve((tm.get(k) or {}).get("name") or "", (tm.get(k) or {}).get("shortName") or "") for k in ("1", "2"))


def drop_reserve_ids(sdir: Path, fixtures: list[dict]) -> int:
    """Zápasům rozpisu odebere FIBA ID, která (podle archivu) patří zápasu rezerv/mládeže."""
    n = 0
    for f in fixtures:
        fid = f.get("fibaId")
        rp = raw_path(sdir, fid) if fid else None
        raw = read_json(rp) if rp and rp.exists() else None
        if raw and raw_is_reserve(raw):
            print(f"WARN FIBA {fid} u {f.get('home')} – {f.get('away')} je zápas rezerv/mládeže, odebírám", file=sys.stderr)
            f["fibaId"] = None
            # skóre převzaté z toho záznamu taky pryč (skutečné doplní scraper rozpisu z nbl.basketball)
            tm = raw.get("tm") or {}
            fake = sorted([(tm.get("1") or {}).get("score"), (tm.get("2") or {}).get("score")], key=lambda x: x or 0)
            sc = f.get("score") or {}
            if sc and sorted([sc.get("home"), sc.get("away")], key=lambda x: x or 0) == fake:
                f["score"], f["status"] = None, None
            schedule.finalize(f)
            n += 1
    return n


def fill_from_othermatches(fixtures: list[dict], raw: dict, ref_date: str | None) -> int:
    """FIBA ID souběžných zápasů z othermatches -> zápasy rozpisu bez FIBA ID (stejné týmy, ±2 dny)."""
    n = 0
    for om in fiba.other_matches(raw):
        if is_reserve(om["home"] or "", om["away"] or ""):
            continue  # rezerva/mládež klubu NBL (např. „BK Opava "B"“) — jiný zápas
        hs, as_ = identify(om["home"] or "")[0], identify(om["away"] or "")[0]
        for f in fixtures:
            if f.get("fibaId") or f.get("homeSlug") != hs or f.get("awaySlug") != as_:
                continue
            if ref_date and f.get("datetime"):
                d = abs((datetime.fromisoformat(f["datetime"]) - datetime.fromisoformat(ref_date)).days)
                if d > 2:
                    continue
            f["fibaId"] = om["fibaId"]
            schedule.finalize(f)
            n += 1
    return n


def fetch_games(sdir: Path, fixtures: list[dict]) -> dict:
    """Stáhne FIBA data pro zápasy, které už začaly a ještě nemají archiv dohraného stavu."""
    import requests
    session = requests.Session()
    now = now_utc()
    stats = {"fetched": 0, "final": 0, "live": 0, "missing": 0, "idsFromOther": 0}
    queue = [f for f in fixtures if f.get("fibaId") and f.get("datetime")]
    seen = set()
    while queue:
        f = queue.pop(0)
        fid = f["fibaId"]
        if fid in seen:
            continue
        seen.add(fid)
        kickoff = datetime.fromisoformat(f["datetime"])
        if kickoff - timedelta(minutes=15) > now:
            continue
        rp = raw_path(sdir, fid)
        if rp.exists() and metrics.is_finished(read_json(rp)):
            continue
        raw = fiba.fetch(fid, session)
        if raw is None:
            stats["missing"] += 1
            continue
        if raw_is_reserve(raw):
            print(f"WARN FIBA {fid}: zápas rezerv/mládeže, ne NBL — ID odebráno", file=sys.stderr)
            f["fibaId"] = None
            schedule.finalize(f)
            continue
        stats["fetched"] += 1
        n = fill_from_othermatches(fixtures, raw, f["datetime"])
        stats["idsFromOther"] += n
        if n:  # nově nalezená ID rovnou zpracovat ve stejném běhu
            queue += [x for x in fixtures if x.get("fibaId") and x["fibaId"] not in seen]
        if metrics.is_finished(raw):
            write_json_gz(rp, raw)
            stats["final"] += 1
        else:
            stats["live"] += 1
            # rozehraný stav se do archivu neukládá, jen když už zápas dávno měl skončit
            # (zapisovatel nezadal konec) — pak je to nejlepší data, která máme
            if kickoff + timedelta(hours=6) < now:
                write_json_gz(rp, raw)
    return stats


# ------------------------------------------------------------------ přepočet

REGULAR_PHASE = "Základní část"


def is_relegation(g: dict) -> bool:
    ph = ((g.get("fixture") or {}).get("phase") or "").lower()
    return "baráž" in ph or "baraz" in ph


def is_regular(g: dict) -> bool:
    ph = ((g.get("fixture") or {}).get("phase") or "").lower()
    return not ph or "základ" in ph or "zaklad" in ph


def write_seasons_manifest() -> None:
    """data/seasons.json — seznam sezón s daty (pro přepínač na webu). Bez času, ať necommituje změny zbytečně."""
    rows = []
    for d in sorted(DATA.glob("[0-9][0-9][0-9][0-9]-[0-9][0-9]"), reverse=True):
        idx = read_json(d / "index.json", None)
        if not idx:
            continue
        rows.append({"key": d.name, "label": idx.get("season") or d.name.replace("-", "/"),
                     "final": (idx.get("counts") or {}).get("final", 0),
                     "fixtures": (idx.get("counts") or {}).get("fixtures", 0)})
    write_json(DATA / "seasons.json", {"current": schedule.season_key(schedule.current_season()), "seasons": rows})


def analyze_archive(sdir: Path, fixtures: list[dict]) -> list[dict]:
    by_fid = {f["fibaId"]: f for f in fixtures if f.get("fibaId")}
    games = []
    for rp in sorted((sdir / "raw").glob("*.json.gz")):
        fid = int(rp.name.split(".")[0])
        raw = read_json(rp)
        if raw_is_reserve(raw):
            continue  # omylem archivovaný zápas rezerv/mládeže — do NBL statistik nepatří
        fx = by_fid.get(fid)
        fixture = {"fibaId": fid, **({k: fx.get(k) for k in ("nblId", "round", "roundNum", "phase", "datetime", "date", "time")} if fx else {})}
        try:
            g = metrics.analyze_game(raw, fixture)
        except Exception as e:  # jeden rozbitý zápas nesmí shodit celou sezónu
            print(f"WARN rozbor {fid} selhal: {e!r}", file=sys.stderr)
            continue
        g["fibaId"] = fid
        if g["status"] != "final" and _ended_without_marker(raw, g, fx):
            g["status"] = "final"  # zapisovatel neuzavřel zápas, ale 4. perioda skončila a skóre sedí
        if fx and g["status"] != "final" and fx.get("status") == "final" and fx.get("score"):
            g["incomplete"] = True  # FIBA záznam přerušený — skóre z NBL, statistiky jen částečné
            print(f"WARN {fid}: neúplný FIBA záznam ({g['home']['score']}:{g['away']['score']}), "
                  f"oficiálně {fx['score']['home']}:{fx['score']['away']}", file=sys.stderr)
        elif fx:
            # skóre a stav z FIBA mají přednost před tabulkou na webu
            fx["status"] = "final" if g["status"] == "final" else fx.get("status")
            fx["score"] = {"home": g["home"]["score"], "away": g["away"]["score"]}
            if g["home"]["slug"] != fx.get("homeSlug") and g["home"]["slug"] == fx.get("awaySlug"):
                print(f"WARN {fid}: FIBA má domácí/hosty prohozené oproti rozpisu", file=sys.stderr)
        games.append(g)
    return games


def _ended_without_marker(raw: dict, g: dict, fx: dict | None) -> bool:
    """Konec 4. periody (nebo prodloužení) bez „game end“, nerozhodné skóre nelze, a starý zápas."""
    pbp = raw.get("pbp") or []
    ended = any(e.get("actionType") == "period" and e.get("subType") == "end" and (e.get("period") or 0) >= 4
                for e in pbp[:3])
    if not ended or g["home"]["score"] == g["away"]["score"]:
        return False
    if fx and fx.get("score") and (fx["score"]["home"], fx["score"]["away"]) != (g["home"]["score"], g["away"]["score"]):
        return False
    dt = (fx or {}).get("datetime")
    return bool(dt) and datetime.fromisoformat(dt) + timedelta(hours=6) < now_utc()


def result_stubs(fixtures: list[dict], games: list[dict]) -> list[dict]:
    """Odehrané zápasy (podle NBL) bez úplných FIBA dat -> minimální záznam jen pro tabulku."""
    have = {g["fibaId"] for g in games if g["status"] == "final"}
    meta = {}
    for g in games:
        for side in ("home", "away"):
            meta.setdefault(g[side]["slug"], {k: g[side].get(k) for k in ("name", "label", "logo")})
    out = []
    for f in fixtures:
        if f.get("status") != "final" or not f.get("score") or f.get("fibaId") in have:
            continue
        side = lambda k: {"slug": f[k + "Slug"], **meta.get(f[k + "Slug"], {"name": f.get(k), "label": f.get(k + "Label"), "logo": None}),
                          "score": f["score"][k]}
        out.append({"fibaId": f.get("fibaId"), "status": "final", "period": 4, "home": side("home"), "away": side("away"),
                    "fixture": {"phase": f.get("phase"), "datetime": f.get("datetime")}})
    return out


def build(season_label: str, *, scrape: bool = True, fetch: bool = True, debug: bool = False) -> dict:
    sdir = season_dir(season_label)
    fixtures = load_schedule(sdir)
    teams_meta = (read_json(sdir / "schedule.json", {}) or {}).get("teams", {})
    if scrape:
        fixtures, res = update_schedule(season_label, fixtures, debug=debug)
        teams_meta.update(res.get("teams") or {})
    n = apply_fiba_overrides(sdir, fixtures)
    if n:
        print(f"ručně zadaná FIBA ID: {n}")
    n = drop_reserve_ids(sdir, fixtures)
    if n:
        print(f"odebraná FIBA ID zápasů rezerv/mládeže: {n}")
    if fetch:
        assign_fiba_candidates(sdir, fixtures)
        st = fetch_games(sdir, fixtures)
        print(f"FIBA: {st}")
    for f in fixtures:
        schedule.finalize(f)
    games = analyze_archive(sdir, fixtures)
    final_games = [g for g in games if g["status"] == "final"]

    for g in games:
        write_json(sdir / "matches" / f"{g['fibaId']}.json", metrics.public(g), compact=True)

    # tabulka jen ze základní části (nadstavba a play-off by ji zkreslily); statistiky ze všech zápasů
    # tabulka z oficiálních výsledků: i zápasy, u kterých FIBA záznam chybí nebo je přerušený
    regular = [g for g in final_games + result_stubs(fixtures, games) if is_regular(g)]
    table = season.standings(regular or final_games)
    # baráž (soupeř z 1. ligy) do sezónních statistik nepatří; rozbor zápasu zůstává
    stat_games = [g for g in final_games if not is_relegation(g)]
    teams = season.team_seasons(stat_games)
    pl = season.players(stat_games)
    league_avg = season.league_averages(teams)
    team_games = {s: t["games"] for s, t in teams.items()}
    by_team: dict[str, list] = {}
    for p in pl:
        by_team.setdefault(p["team"], []).append(p)

    generated = now_utc().isoformat(timespec="seconds")
    for f in fixtures:
        schedule.finalize(f)
    fixtures.sort(key=lambda f: (f.get("datetime") or "", f["nblId"]))
    played_fids = {g["fibaId"] for g in games if not g.get("incomplete")}
    for f in fixtures:
        f["hasStats"] = f.get("fibaId") in played_fids

    write_json(sdir / "schedule.json", {
        "season": season_label, "generatedAt": generated, "source": schedule.SCHEDULE_URL,
        "counts": {"total": len(fixtures), "final": sum(f["status"] == "final" for f in fixtures),
                   "scheduled": sum(f["status"] == "scheduled" for f in fixtures),
                   "withFiba": sum(bool(f.get("fibaId")) for f in fixtures)},
        "teams": teams_meta, "fixtures": fixtures,
    })
    phases = sorted({(g.get("fixture") or {}).get("phase") or "" for g in final_games} - {""})
    write_json(sdir / "standings.json", {"season": season_label, "generatedAt": generated,
                                         "phase": REGULAR_PHASE if regular and len(regular) < len(final_games) else None,
                                         "phases": phases, "table": table})
    league_rows = []
    for row in table:
        t = teams.get(row["slug"])
        if not t:
            continue
        league_rows.append({
            "slug": t["slug"], "name": t["name"], "label": t["label"], "logo": t["logo"], "games": t["games"],
            "w": row["w"], "l": row["l"], "perGame": t["perGame"], "adv": t["adv"], "oppAdv": t["oppAdv"],
            "factors": t["factors"], "ranks": t["ranks"], "clutch": t["clutch"], "attack": t["attack"],
        })
    write_json(sdir / "league.json", {"season": season_label, "generatedAt": generated,
                                      "averages": league_avg, "teams": league_rows})
    write_json(sdir / "leaders.json", {"season": season_label, "generatedAt": generated,
                                       **season.leaders(pl, team_games)})
    write_json(sdir / "players.json", {"season": season_label, "generatedAt": generated,
                                       "players": season.strip_player_logs(pl)})
    scout_index = []
    for slug, t in teams.items():
        fx = [f for f in fixtures if slug in (f.get("homeSlug"), f.get("awaySlug"))]
        team_doc = {
            "season": season_label, "generatedAt": generated, **t,
            "standing": next((r for r in table if r["slug"] == slug), None),
            "players": by_team.get(slug, []),
            "fixtures": [{k: f.get(k) for k in ("nblId", "fibaId", "round", "datetime", "home", "away",
                                                 "homeSlug", "awaySlug", "status", "score", "links")} for f in fx],
        }
        write_json(sdir / "teams" / f"{slug}.json", team_doc)
        # scouting „Jak na <tým>“ — ze stejných dat, takže se přepočítá po každém zápase
        try:
            sc = scouting.scout(team_doc, league_avg)
        except Exception as e:  # scouting nesmí shodit build sezóny
            print(f"WARN scouting {slug} selhal: {e!r}", file=sys.stderr)
            continue
        write_json(sdir / "scouting" / f"{slug}.json", {"generatedAt": generated, **sc})
        scout_index.append(scouting.index_entry(sc))
    order = {r["slug"]: i for i, r in enumerate(table)}
    scout_index.sort(key=lambda s: order.get(s["slug"], 99))
    write_json(sdir / "scouting" / "index.json", {"season": season_label, "generatedAt": generated, "teams": scout_index})

    index = {
        "season": season_label, "generatedAt": generated,
        "counts": {"fixtures": len(fixtures), "final": len(final_games), "teams": len(teams), "players": len(pl)},
        "teams": [{"slug": r["slug"], "name": r["name"], "label": r["label"], "logo": r["logo"],
                   "file": f"teams/{r['slug']}.json"} for r in table],
        "files": {"schedule": "schedule.json", "standings": "standings.json", "league": "league.json",
                  "leaders": "leaders.json", "players": "players.json",
                  "team": "teams/{slug}.json", "scouting": "scouting/{slug}.json", "scoutingIndex": "scouting/index.json",
                  "match": "matches/{fibaId}.json", "raw": "raw/{fibaId}.json.gz"},
        "games": [{"fibaId": g["fibaId"], "date": (g.get("fixture") or {}).get("date"),
                   "home": g["home"]["slug"], "away": g["away"]["slug"],
                   "score": [g["home"]["score"], g["away"]["score"]], "status": g["status"]}
                  for g in sorted(games, key=lambda g: ((g.get("fixture") or {}).get("datetime") or "", g["fibaId"]))],
    }
    write_json(sdir / "index.json", index)
    write_seasons_manifest()
    print(f"hotovo: {len(final_games)} dohraných zápasů, {len(teams)} týmů, {len(pl)} hráčů -> {sdir}")
    return index


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--season", default=None, help='např. "2026/27" (výchozí: podle dnešního data)')
    ap.add_argument("--offline", action="store_true", help="bez sítě, jen přepočet z archivu")
    ap.add_argument("--no-scrape", action="store_true", help="nestahovat rozpis z nbl.basketball")
    ap.add_argument("--no-fetch", action="store_true", help="nestahovat FIBA data")
    ap.add_argument("--debug", action="store_true", help="vypsat ukázky HTML rozpisu")
    a = ap.parse_args(argv)
    season_label = a.season or schedule.current_season()
    build(season_label, scrape=not (a.offline or a.no_scrape), fetch=not (a.offline or a.no_fetch), debug=a.debug)
    return 0


if __name__ == "__main__":
    sys.exit(main())
