"""
Scouting soupeře — automatický herní plán „Jak na <tým>“ pro každý tým ligy.

Vychází ze stejných dat, ze kterých se píše teams/<slug>.json (season.team_seasons + hráči
z season.players + rozpis), a z ligových průměrů. Nic nestahuje, nic nepřepočítává z pbp:
jen vybírá z hotových čísel to, co je pro přípravu na zápas podstatné, a píše to česky.
Postup je převzatý z ručních scoutingů v srsni-data/rozbory (Slavia, Děčín, Opava):

- **plán** — 8 bodů seřazených podle síly signálu (pořadí v lize, odchylka od průměru,
  velikost vzorku). Tón z pohledu soupeře: `good` = příležitost, `bad` = nebezpečí,
  `warn` = pozor na něco konkrétního,
- **klíčoví hráči** s rolí a tím, jak je bránit,
- **koho faulovat a koho ne** (trestné hody), **střelci** (hlídat / nechat střílet),
  **podkošoví hráči**,
- **sestavy**: hráč s největším dopadem (on/off), problémová a nejlepší dvojice, nejpoužívanější
  pětka,
- **forma** (posledních 5 zápasů), **změny v kádru** (kdo nehrál posledních 3 zápasy, kdo je nový),
- **čtvrtiny a koncovky**, **příští zápas**.

Výstup: data/<sezóna>/scouting/<slug>.json a scouting/index.json (přehled všech týmů).
"""
from __future__ import annotations

from datetime import datetime, timezone

# skloňování názvů týmů do textů (1. pád, 2. pád, 4. pád); jinak se použije label beze změny
CASES = {
    "pisek": ("Sršni", "Sršňů", "Sršně"),
    "slavia": ("Slavia", "Slavie", "Slavii"),
    "pardubice": ("Pardubice", "Pardubic", "Pardubice"),
    "ostrava": ("Ostrava", "Ostravy", "Ostravu"),
    "decin": ("Děčín", "Děčína", "Děčín"),
    "usti": ("Ústí", "Ústí", "Ústí"),
    "usk": ("USK", "USK", "USK"),
    "brno": ("Brno", "Brna", "Brno"),
    "opava": ("Opava", "Opavy", "Opavu"),
    "hradec": ("Hradec", "Hradce", "Hradec"),
    "olomoucko": ("Olomoucko", "Olomoucka", "Olomoucko"),
    "plzen": ("Plzeň", "Plzně", "Plzeň"),
    "nymburk": ("Nymburk", "Nymburka", "Nymburk"),
}
PLURAL = {"pisek", "pardubice"}  # „Sršni prohrávají“, „Pardubice prohrávají“

PLAN_SIZE = 8
RECENT = 3          # změny v kádru: posledních N zápasů týmu
FORM = 5            # forma: posledních N zápasů


def names(slug: str, label: str) -> tuple[str, str, str]:
    return CASES.get(slug, (label, label, label))


def _v(slug: str, sg: str, pl: str) -> str:
    """Sloveso podle čísla: _v('opava', 'prohrává', 'prohrávají')."""
    return pl if slug in PLURAL else sg


def fmt(x: float | None, d: int = 1) -> str:
    if x is None:
        return "—"
    s = f"{x:.{d}f}".replace(".", ",")
    return s.replace("-", "−")


def sgn(x: float | None, d: int = 1) -> str:
    if x is None:
        return "—"
    return ("+" if x > 0 else "") + fmt(x, d)


def pct(m: int, a: int) -> float | None:
    return 100.0 * m / a if a else None


SUFFIXES = {"jr", "jr.", "sr", "sr.", "ii", "iii", "iv"}


def _surname(name: str) -> tuple[str, str]:
    """(křestní jméno, příjmení) — přípony Jr./II zůstanou u příjmení, „Mc“ s velkým písmenem."""
    parts = str(name).split()
    if not parts:
        return "", str(name)
    suffix = ""
    if len(parts) > 2 and parts[-1].lower() in SUFFIXES:
        s = parts.pop().lower().rstrip(".")
        suffix = " " + (s.upper() if s.startswith("i") else s.capitalize() + ".")
    last = parts[-1]
    if len(last) > 2 and last[:2] == "Mc" and last[2].islower():
        last = "Mc" + last[2].upper() + last[3:]
    return (parts[0] if len(parts) > 1 else ""), last + suffix


def short_names(players: list[dict]) -> dict[str, str]:
    """Jméno do textu: příjmení, při shodě příjmení v týmu „J. Příjmení“."""
    split = {p["name"]: _surname(p["name"]) for p in players}
    count: dict[str, int] = {}
    for first, last in split.values():
        count[last] = count.get(last, 0) + 1
    return {n: (last if count[last] == 1 or not first else f"{first[0]}. {last}") for n, (first, last) in split.items()}


def _per40(p: dict, k: str) -> float | None:
    return 40.0 * p["totals"][k] / p["min"] if p.get("min") else None


def _item(tone: str, title: str, text: str, weight: float, key: str) -> dict:
    return {"tone": tone, "title": title, "text": text, "weight": round(weight, 2), "key": key}


def _ft_lists(P: list[dict], S: dict, avg_ft: float) -> tuple[list[dict], list[dict]]:
    """(koho faulovat, koho nefaulovat) — hráči s dost pokusy, seřazení podle počtu TH."""
    rows = []
    for p in P:
        t = p["totals"]
        if t["fta"] >= 8 and p["min"] >= 40:
            rows.append({"name": p["name"], "short": S[p["name"]], "ftm": t["ftm"], "fta": t["fta"],
                         "pct": round(100 * t["ftm"] / t["fta"], 1), "ftaPer40": round(_per40(p, "fta") or 0, 1)})
    bad = sorted([r for r in rows if r["pct"] < min(65.0, avg_ft - 3)], key=lambda r: (-r["fta"], r["pct"]))
    good = sorted([r for r in rows if r["pct"] >= max(78.0, avg_ft + 8)], key=lambda r: -r["fta"])
    return bad[:4], good[:4]


def _shooters(P: list[dict], S: dict, avg3: float) -> tuple[list[dict], list[dict]]:
    """(střelci, které hlídat; hráči, které nechat střílet z dálky)."""
    rows = []
    for p in P:
        t = p["totals"]
        if t["tpa"] >= 15 and p["min"] >= 60:
            z = p.get("zones") or {}
            rows.append({"name": p["name"], "short": S[p["name"]], "tpm": t["tpm"], "tpa": t["tpa"],
                         "pct": round(100 * t["tpm"] / t["tpa"], 1),
                         "share": round(100 * t["tpa"] / t["fga"]) if t["fga"] else None,
                         "corner": [((z.get("corner3") or {}).get("m") or 0), ((z.get("corner3") or {}).get("a") or 0)]})
    guard = sorted([r for r in rows if r["pct"] >= max(36.0, avg3 + 3)], key=lambda r: -r["tpm"])
    leave = sorted([r for r in rows if r["pct"] <= min(28.0, avg3 - 4) and r["tpa"] >= 20], key=lambda r: -r["tpa"])
    return guard[:4], leave[:4]


def _rim(P: list[dict], S: dict) -> list[dict]:
    rows = []
    for p in P:
        z = (p.get("zones") or {}).get("paint") or {}
        if (z.get("a") or 0) >= 15:
            rows.append({"name": p["name"], "short": S[p["name"]], "m": z["m"], "a": z["a"], "pct": round(100 * z["m"] / z["a"], 1),
                         "oreb": p["totals"]["oreb"]})
    return sorted([r for r in rows if r["pct"] >= 55], key=lambda r: -r["m"])[:3]


def _role(p: dict) -> str:
    t = p["totals"]
    fga = t["fga"] or 0
    a40, r40 = _per40(p, "ast") or 0, _per40(p, "reb") or 0
    paint = ((p.get("zones") or {}).get("paint") or {}).get("a") or 0
    if a40 >= 6:
        return "rozehrávač"
    if fga and t["tpa"] / fga >= 0.6:
        return "střelec"
    if fga and paint / fga >= 0.6 and r40 >= 8:
        return "podkošový hráč"
    if fga and t["fta"] / fga >= 0.45:
        return "najíždí na koš"
    if r40 >= 9:
        return "doskakovač"
    return "křídlo"


def _player_notes(p: dict, S: dict, team_min: float) -> list[str]:
    t, n = p["totals"], []
    gp = p["gp"] or 1
    n.append(f"{fmt(p['perGame']['pts'])} bodu na zápas, TS {fmt(p.get('ts'), 0)} %, USG {fmt(p.get('usg'), 0)} %")
    z = p.get("zones") or {}
    paint = z.get("paint") or {}
    if (paint.get("a") or 0) >= 15:
        n.append(f"ve výmalbě {paint['m']}/{paint['a']}")
    if t["tpa"] >= 10:
        c = z.get("corner3") or {}
        corner = f", z rohu {c.get('m', 0)}/{c.get('a', 0)}" if (c.get("a") or 0) >= 8 else ""
        n.append(f"trojky {t['tpm']}/{t['tpa']} ({fmt(pct(t['tpm'], t['tpa']), 0)} %){corner}")
    if t["fta"] >= 10:
        n.append(f"TH {t['ftm']}/{t['fta']} ({fmt(pct(t['ftm'], t['fta']), 0)} %)")
    a40, to40, pf40 = _per40(p, "ast") or 0, _per40(p, "to") or 0, _per40(p, "pf") or 0
    if a40 >= 5:
        n.append(f"{fmt(a40)} asistence na 40 minut")
    if to40 >= 4:
        n.append(f"{fmt(to40)} ztráty na 40 minut")
    if pf40 >= 6:
        n.append(f"{fmt(pf40)} faulu na 40 minut")
    if t["oreb"] >= max(10, 1.5 * gp):
        n.append(f"{t['oreb']} útočných doskoků")
    on, off = p.get("on") or {}, p.get("off") or {}
    if on.get("net") is not None and off.get("net") is not None and on.get("min", 0) >= 0.2 * team_min:
        d = on["net"] - off["net"]
        if abs(d) >= 10:
            n.append(f"tým s ním {sgn(on['net'])}, bez něj {sgn(off['net'])} na 100 držení")
    return n


def _rotation(t: dict, P: list[dict], S: dict) -> dict:
    log = sorted(t.get("log") or [], key=lambda r: r.get("date") or "")
    if len(log) < RECENT + 2:
        return {"recent": [], "out": [], "new": []}
    recent = [r["fibaId"] for r in log[-RECENT:]]
    first_recent = log[-RECENT]["date"]
    out, new = [], []
    for p in P:
        pl = p.get("log") or []
        played = [g for g in pl if (g.get("min") or 0) > 0]
        if not played:
            continue
        in_recent = [g for g in played if g["fibaId"] in recent]
        if not in_recent and p["gp"] >= 3 and p["min"] / max(1, p["gp"]) >= 10:
            last = max(g.get("date") or "" for g in played)
            out.append({"name": p["name"], "short": S[p["name"]], "gp": p["gp"], "ppg": p["perGame"]["pts"],
                        "mpg": round(p["min"] / p["gp"], 1), "last": last})
        first = min(g.get("date") or "" for g in played)
        if first >= first_recent and in_recent and p["min"] / max(1, p["gp"]) >= 10:
            new.append({"name": p["name"], "short": S[p["name"]], "gp": p["gp"], "ppg": p["perGame"]["pts"],
                        "mpg": round(p["min"] / max(1, p["gp"]), 1), "first": first})
    out.sort(key=lambda r: -r["mpg"])
    new.sort(key=lambda r: -r["mpg"])
    return {"recent": [{"fibaId": r["fibaId"], "date": r["date"], "opponent": r["opponentLabel"]} for r in log[-RECENT:]],
            "out": out, "new": new}


def _next_game(t: dict, slug: str, now: datetime) -> dict | None:
    iso = now.isoformat()
    for f in sorted(t.get("fixtures") or [], key=lambda f: f.get("datetime") or ""):
        if f.get("status") == "final" or not f.get("datetime") or f["datetime"] < iso[:10]:
            continue
        home = f.get("homeSlug") == slug
        return {"datetime": f["datetime"], "round": f.get("round"), "venue": "home" if home else "away",
                "opponent": f.get("away") if home else f.get("home"),
                "opponentSlug": f.get("awaySlug") if home else f.get("homeSlug"), "nblId": f.get("nblId")}
    return None


def scout(t: dict, league_avg: dict, *, now: datetime | None = None) -> dict:
    """Scouting jednoho týmu. `t` = obsah teams/<slug>.json (sezóna týmu + standing, players, fixtures)."""
    now = now or datetime.now(timezone.utc)
    slug, label = t["slug"], t["label"]
    nom, gen, acc = names(slug, label)
    R = t.get("ranks") or {}
    of = R.get("of") or 12
    adv, opp, tot, otot = t["adv"], t.get("oppAdv") or {}, t["totals"], t["oppTotals"]
    avg = (league_avg or {}).get("adv") or {}
    G = max(1, t["games"])
    team_min = t.get("minutes") or 40.0 * G
    P = sorted(t.get("players") or [], key=lambda p: -p["min"])
    S = short_names(P)
    low = lambda k: R.get(k) is not None and R[k] > of - 3   # mezi posledními třemi v lize
    high = lambda k: R.get(k) is not None and R[k] <= 3       # mezi prvními třemi
    plan: list[dict] = []

    # --- čtvrtiny ---
    log = t.get("log") or []
    qtot = [[0, 0] for _ in range(4)]
    qwon = [0, 0, 0, 0]
    for r in log:
        for i, q in enumerate((r.get("quarters") or [])[:4]):
            qtot[i][0] += q[0]; qtot[i][1] += q[1]
            qwon[i] += q[0] > q[1]
    qd = [(a - b) / G for a, b in qtot]
    worst = min(range(4), key=lambda i: qd[i])
    best = max(range(4), key=lambda i: qd[i])
    if qd[worst] <= -2.5:
        title = "Rozjet zápas" if worst == 0 else f"Využít {worst + 1}. čtvrtinu"
        plan.append(_item("good", title,
                          f"{nom} {_v(slug, 'prohrává', 'prohrávají')} {worst + 1}. čtvrtiny <b>{qtot[worst][0]}:{qtot[worst][1]}</b> "
                          f"({sgn(qd[worst])} na zápas), vyhraných jen {qwon[worst]} z {len(log)}.",
                          min(10, abs(qd[worst]) * 1.3), "q_worst"))
    if qd[best] >= 3:
        plan.append(_item("bad", f"Pozor na {best + 1}. čtvrtinu",
                          f"{best + 1}. čtvrtiny {_v(slug, 'vyhrává', 'vyhrávají')} {nom} <b>{qtot[best][0]}:{qtot[best][1]}</b> "
                          f"({sgn(qd[best])} na zápas).", min(9, qd[best] * 1.1), "q_best"))

    # --- koncovky ---
    seg = t.get("segments") or {}
    l5 = seg.get("last5") or [0, 0]
    d5 = (l5[0] - l5[1]) / G
    cl = t.get("clutch") or {}
    if d5 >= 1.8:
        plan.append(_item("bad", "Nepustit je do koncovky",
                          f"Posledních 5 minut zápasů {_v(slug, 'vyhrává', 'vyhrávají')} {nom} <b>{l5[0]}:{l5[1]}</b>"
                          + (f", vyrovnané koncovky {cl.get('w', 0)}-{cl.get('l', 0)}" if cl.get("games") else "") + ".",
                          min(9, d5 * 2.2), "close_good"))
    elif d5 <= -1.8:
        plan.append(_item("good", "Koncovky jim nejdou",
                          f"Posledních 5 minut zápasů {_v(slug, 'prohrává', 'prohrávají')} {nom} <b>{l5[0]}:{l5[1]}</b>"
                          + (f", vyrovnané koncovky {cl.get('w', 0)}-{cl.get('l', 0)}" if cl.get("games") else "") + ". Držet se v kontaktu.",
                          min(9, -d5 * 2.2), "close_bad"))

    # --- ztráty ---
    to_heavy = sorted([p for p in P if p["min"] >= 60 and (_per40(p, "to") or 0) >= 3.5], key=lambda p: -p["totals"]["to"])[:2]
    if low("tov") or (adv.get("tov") or 0) >= (avg.get("tov") or 99) + 2:
        who = ", ".join(f"{S[p['name']]} {p['totals']['to']}" for p in to_heavy)
        plan.append(_item("good", "Tlačit na míč",
                          f"Ztráty v <b>{fmt(adv['tov'])} % držení</b> ({R.get('tov')}. v lize, průměr {fmt(avg.get('tov'))} %)."
                          + (f" Nejvíc ztrát: {who}." if who else ""), 6 + (adv["tov"] - (avg.get("tov") or 0)), "tov_high"))
    elif high("tov"):
        plan.append(_item("warn", "Míč neztrácí",
                          f"Ztráty jen v <b>{fmt(adv['tov'])} % držení</b> ({R.get('tov')}. v lize). Body z presinku nečekat, bránit postupný útok.",
                          4, "tov_low"))
    if high("stl_pct"):
        plan.append(_item("bad", "Chránit míč",
                          f"{nom} {_v(slug, 'má', 'mají')} {tot['stl']} zisků ({R['stl_pct']}. v lize), body ze ztrát soupeře "
                          f"<b>{tot['offto']}:{otot['offto']}</b>.", 5.5, "stl"))

    # --- doskok ---
    orebs = sorted(P, key=lambda p: -p["totals"]["oreb"])[:3]
    if high("orb"):
        plan.append(_item("bad", "Blokovat doskok",
                          f"Útočný doskok <b>{fmt(adv['orb'])} %</b> ({R['orb']}. v lize), druhé šance {tot['second']}:{otot['second']}. "
                          f"Útočné doskoky: " + ", ".join(f"{S[p['name']]} {p['totals']['oreb']}" for p in orebs) + ".",
                          5 + (adv["orb"] - (avg.get("orb") or 0)) / 2, "orb"))
    if low("drb"):
        plan.append(_item("good", "Jít na útočný doskok",
                          f"{nom} {_v(slug, 'sbírá', 'sbírají')} jen <b>{fmt(adv['drb'])} %</b> doskoků pod vlastním košem ({R['drb']}. v lize). "
                          f"Druhé šance soupeřů {otot['second']} bodů.", 5 + ((avg.get("drb") or 0) - adv["drb"]) / 2, "drb"))

    # --- obrana koše ---
    oz = (t.get("oppZones") or {}).get("paint") or {}
    opp_paint = pct(oz.get("m") or 0, oz.get("a") or 0)
    if low("blk_pct") or (opp_paint or 0) >= 60:
        plan.append(_item("good", "Hrát přes výmalbu",
                          f"Soupeři {gen} trefují ve výmalbě <b>{fmt(opp_paint, 0)} %</b>"
                          f" a {nom} {_v(slug, 'má', 'mají')} jen {tot['blk']} bloků za {G} zápasů ({R.get('blk_pct')}. v lize).",
                          4 + max(0, (opp_paint or 0) - 55) / 2, "rim_d"))

    # --- trestné hody ---
    foul, nofoul = _ft_lists(P, S, avg.get("ft") or 70)
    if (low("ft") or (adv.get("ft") or 100) < (avg.get("ft") or 70) - 4) and foul:
        plan.append(_item("warn", "Když faulovat, tak správné hráče",
                          f"Trestné hody <b>{fmt(adv['ft'], 0)} %</b> ({tot['ftm']}/{tot['fta']}, {R.get('ft')}. v lize). "
                          + ", ".join(f"{r['short']} {r['ftm']}/{r['fta']}" for r in foul[:3]) + "."
                          + (f" Naopak nefaulovat {nofoul[0]['short']} ({nofoul[0]['ftm']}/{nofoul[0]['fta']})." if nofoul else ""),
                          5 + ((avg.get("ft") or 70) - adv["ft"]) / 2, "ft_low"))
    elif high("ft") and nofoul:
        plan.append(_item("warn", "Nefaulovat",
                          f"Trestné hody <b>{fmt(adv['ft'], 0)} %</b> ({R['ft']}. v lize). "
                          + ", ".join(f"{r['short']} {r['ftm']}/{r['fta']}" for r in nofoul[:3]) + ".", 4.5, "ft_high"))
    if low("opp_ftr"):
        prone = sorted([p for p in P if p["min"] >= 60 and (_per40(p, "pf") or 0) >= 5.5], key=lambda p: -(_per40(p, "pf") or 0))[:3]
        plan.append(_item("good", "Útočit na koš a na fauly",
                          f"Soupeři {gen} chodí často na čáru: {fmt(opp.get('opp_ftr'), 0)} proměněných TH na 100 střel "
                          f"({R['opp_ftr']}. v lize)." + (" Na faulech: " + ", ".join(f"{S[p['name']]} {fmt(_per40(p, 'pf'))}/40 min" for p in prone) + "." if prone else ""),
                          5, "foul_prone"))

    # --- střelba z dálky ---
    guard, leave = _shooters(P, S, avg.get("three") or 33)
    z = t.get("zones") or {}
    if low("three") or (adv.get("three") or 100) <= (avg.get("three") or 33) - 3:
        plan.append(_item("good", "Pustit je ke střele z dálky",
                          f"Trojky <b>{fmt(adv['three'], 0)} %</b> ({tot['tpm']}/{tot['tpa']}, {R.get('three')}. v lize)."
                          + (" " + ", ".join(f"{r['short']} {r['tpm']}/{r['tpa']}" for r in leave[:2]) + "." if leave else "")
                          + (f" Výjimka: <b>{guard[0]['short']}</b> ({guard[0]['tpm']}/{guard[0]['tpa']}), toho nenechávat volného." if guard else ""),
                          5 + ((avg.get("three") or 33) - adv["three"]) / 1.5, "three_low"))
    elif high("three") and guard:
        plan.append(_item("bad", "Zavřít trojky",
                          f"Trojky <b>{fmt(adv['three'], 0)} %</b> ({R['three']}. v lize). Hlídat: "
                          + ", ".join(f"{r['short']} {r['tpm']}/{r['tpa']} ({fmt(r['pct'], 0)} %)" for r in guard[:3]) + ".",
                          5 + (adv["three"] - (avg.get("three") or 33)) / 1.5, "three_high"))
    elif guard:
        plan.append(_item("warn", "Hlídat střelce",
                          f"{guard[0]['short']} trefil trojky {guard[0]['tpm']}/{guard[0]['tpa']} ({fmt(guard[0]['pct'], 0)} %)"
                          + (f", {guard[1]['short']} {guard[1]['tpm']}/{guard[1]['tpa']}" if len(guard) > 1 else "") + ".", 3.5, "shooter"))
    c3 = z.get("corner3") or {}
    if (c3.get("a") or 0) >= 25 and (c3.get("pct") or 0) >= 39:
        cs = sorted([p for p in P if ((p.get("zones") or {}).get("corner3") or {}).get("m", 0) >= 4],
                    key=lambda p: -p["zones"]["corner3"]["m"])[:3]
        plan.append(_item("warn", "Zavřít rohy",
                          f"Z rohu {_v(slug, 'dává', 'dávají')} {nom} <b>{c3['m']}/{c3['a']} ({fmt(c3['pct'], 0)} %)</b>"
                          + (", mimo roh " + f"{z['above3']['m']}/{z['above3']['a']} ({fmt(z['above3']['pct'], 0)} %)" if z.get("above3") else "") + "."
                          + (" Z rohu: " + ", ".join(f"{S[p['name']]} {p['zones']['corner3']['m']}/{p['zones']['corner3']['a']}" for p in cs) + "." if cs else ""),
                          3 + (c3["pct"] - 35) / 2, "corner"))

    # --- podkošoví hráči ---
    rim = _rim(P, S)
    rim = [r for i, r in enumerate(rim) if i == 0 or r["m"] >= G]
    if rim and rim[0]["m"] >= 2 * G and rim[0]["pct"] >= 58:
        plan.append(_item("bad", "Zavřít koš " + " a ".join(r["short"] for r in rim[:2]),
                          "Ve výmalbě " + ", ".join(f"<b>{r['short']} {r['m']}/{r['a']}</b>" for r in rim[:2])
                          + f". Body z výmalby {tot['paint']}:{otot['paint']}.", 4 + (rim[0]["pct"] - 55) / 4, "rim"))

    # --- tempo, lavička, protiútoky ---
    if high("pace") and R.get("pace", 99) <= 2:
        plan.append(_item("warn", "Nenechat je běhat",
                          f"Tempo {fmt(adv['pace'])} držení na 40 minut ({R['pace']}. v lize), z rychlého útoku {tot['fast']}:{otot['fast']}.",
                          3.5, "pace_hi"))
    fb = (tot["fast"] - otot["fast"]) / G
    if fb <= -3:
        plan.append(_item("good", "Běžet",
                          f"Z rychlého útoku {_v(slug, 'prohrává', 'prohrávají')} {nom} <b>{tot['fast']}:{otot['fast']}</b>. Návrat do obrany jim nejde.",
                          3 + abs(fb) / 2, "fast_d"))
    bd = (tot["bench"] - otot["bench"]) / G
    if bd >= 8:
        plan.append(_item("bad", "Silná lavička",
                          f"Lavička {_v(slug, 'dává', 'dávají')} <b>{fmt(tot['bench'] / G)} bodu na zápas</b> (soupeři {fmt(otot['bench'] / G)}). "
                          "Při střídání nepouštět do hry slabší sestavu.", 3 + bd / 4, "bench_hi"))
    elif bd <= -8:
        plan.append(_item("good", "Slabá lavička",
                          f"Lavičky {_v(slug, 'prohrává', 'prohrávají')} {nom} <b>{tot['bench']}:{otot['bench']}</b>. Tlačit v minutách, kdy střídají.",
                          3 + abs(bd) / 4, "bench_lo"))

    # --- sestavy ---
    impact = None
    cands = [p for p in P if (p.get("on") or {}).get("min", 0) >= 0.25 * team_min and (p.get("off") or {}).get("min", 0) >= 0.1 * team_min
             and p["on"].get("net") is not None and p["off"].get("net") is not None]
    if cands:
        k = max(cands, key=lambda p: p["on"]["net"] - p["off"]["net"])
        d = k["on"]["net"] - k["off"]["net"]
        impact = {"name": k["name"], "short": S[k["name"]], "on": k["on"]["net"], "off": k["off"]["net"], "diff": round(d, 1),
                  "min": k["on"]["min"], "offMin": k["off"]["min"]}
        if d >= 12:
            plan.append(_item("warn", f"Klíčový hráč: {S[k['name']]}",
                              f"S ním {_v(slug, 'je', 'jsou')} {nom} <b>{sgn(k['on']['net'])}</b> na 100 držení, bez něj {sgn(k['off']['net'])}. "
                              f"Minuty bez něj ({fmt(k['off']['min'], 0)} z {fmt(team_min, 0)}) jsou příležitost.", 3 + d / 6, "impact"))
    lu = t.get("lineups") or {}
    pairs = [r for r in lu.get("pairs") or [] if r["min"] >= max(30, 2.5 * G)]
    worst_pair = min(pairs, key=lambda r: r["pm"]) if pairs else None
    best_pair = max(pairs, key=lambda r: r["pm"]) if pairs else None
    if worst_pair and worst_pair["pm"] <= -10:
        a, b = worst_pair["players"]
        plan.append(_item("good", f"Minuty, kdy hrají {S.get(a, a)} a {S.get(b, b)}",
                          f"Spolu {fmt(worst_pair['min'], 0)} minut, skóre <b>{worst_pair['pf']}:{worst_pair['pa']}</b>, "
                          f"soupeř proti nim eFG {fmt(worst_pair.get('oefg'), 0)} %. To jsou minuty na útok.",
                          3 + abs(worst_pair["pm"]) / 10, "bad_pair"))
    fives = lu.get("fives") or []
    top5 = max(fives, key=lambda r: r["min"]) if fives else None

    # --- výběr plánu ---
    plan.sort(key=lambda x: -x["weight"])
    chosen, seen = [], set()
    for it in plan:
        if it["key"] in seen:
            continue
        chosen.append(it); seen.add(it["key"])
        if len(chosen) == PLAN_SIZE:
            break
    # aspoň dvě příležitosti, pokud nějaké jsou
    goods = [x for x in plan if x["tone"] == "good" and x not in chosen]
    while sum(x["tone"] == "good" for x in chosen) < 2 and goods and len(chosen) >= PLAN_SIZE:
        drop = next((x for x in reversed(chosen) if x["tone"] != "good"), None)
        if not drop:
            break
        chosen.remove(drop); chosen.append(goods.pop(0))
    chosen.sort(key=lambda x: -x["weight"])

    # --- klíčoví hráči ---
    recent_ids = {r["fibaId"] for r in sorted(log, key=lambda r: r.get("date") or "")[-RECENT:]}
    key_players = []
    for p in P:
        if len(key_players) >= 6:
            break
        if p["gp"] < max(1, G // 3):
            continue
        active = any(g["fibaId"] in recent_ids and (g.get("min") or 0) > 0 for g in p.get("log") or [])
        key_players.append({"name": p["name"], "short": S[p["name"]], "shirt": p.get("shirt"), "role": _role(p),
                            "gp": p["gp"], "gs": p["gs"], "mpg": round(p["min"] / max(1, p["gp"]), 1),
                            "ppg": p["perGame"]["pts"], "rpg": p["perGame"]["reb"], "apg": p["perGame"]["ast"],
                            "ts": p.get("ts"), "usg": p.get("usg"), "active": active, "notes": _player_notes(p, S, team_min)})

    rot = _rotation(t, P, S)
    form = [{"fibaId": r["fibaId"], "date": r["date"], "opponent": r["opponentLabel"], "opponentSlug": r.get("opponentSlug"),
             "venue": r["venue"], "score": r["score"], "result": r["result"], "net": r.get("net")}
            for r in sorted(log, key=lambda r: r.get("date") or "")[-FORM:]]
    fpf = sum(r["score"][0] for r in form); fpa = sum(r["score"][1] for r in form)
    st = t.get("standing") or {}
    return {
        "season": t.get("season"), "slug": slug, "name": t["name"], "label": label, "logo": t.get("logo"),
        "coach": t.get("coach"), "cases": {"nom": nom, "gen": gen, "acc": acc},
        "games": t["games"],
        "record": {"pos": st.get("pos"), "w": st.get("w"), "l": st.get("l"), "streak": st.get("streak"),
                   "home": st.get("home"), "away": st.get("away"), "last5": st.get("last5")},
        "ratings": {"ortg": adv.get("ortg"), "drtg": adv.get("drtg"), "net": adv.get("net"), "pace": adv.get("pace"),
                    "ranks": {k: R.get(k) for k in ("ortg", "drtg", "net", "pace")}, "of": of},
        "next": _next_game(t, slug, now),
        "plan": chosen,
        "keyPlayers": key_players,
        "foulTargets": foul, "dontFoul": nofoul,
        "shooters": {"guard": guard, "leave": leave}, "rim": rim,
        "lineups": {
            "impact": impact,
            "bestPair": best_pair and {"players": best_pair["players"], "short": [S.get(n, n) for n in best_pair["players"]],
                                       "min": best_pair["min"], "pf": best_pair["pf"], "pa": best_pair["pa"], "pm": best_pair["pm"]},
            "worstPair": worst_pair and {"players": worst_pair["players"], "short": [S.get(n, n) for n in worst_pair["players"]],
                                         "min": worst_pair["min"], "pf": worst_pair["pf"], "pa": worst_pair["pa"], "pm": worst_pair["pm"]},
            "topFive": top5 and {"players": top5["players"], "short": [S.get(n, n) for n in top5["players"]], "min": top5["min"],
                                 "pf": top5["pf"], "pa": top5["pa"], "pm": top5["pm"], "games": top5.get("games")},
        },
        "form": {"games": form, "pf": fpf, "pa": fpa},
        "rotation": rot,
        "quarters": [{"q": i + 1, "pf": qtot[i][0], "pa": qtot[i][1], "won": qwon[i], "perGame": round(qd[i], 1)} for i in range(4)],
        "closing": {"last5": l5, "last3": seg.get("last3"), "first3": seg.get("first3"), "clutch": cl},
    }


def index_entry(s: dict) -> dict:
    return {"slug": s["slug"], "name": s["name"], "label": s["label"], "logo": s.get("logo"), "record": s["record"],
            "games": s["games"], "next": s.get("next"), "net": s["ratings"]["net"],
            "headline": [{"tone": x["tone"], "title": x["title"]} for x in s["plan"][:3]],
            "file": f"scouting/{s['slug']}.json"}
