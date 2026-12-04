"""Scouting „Jak na <tým>“ a ochrana před zápasy rezerv/mládeže (bez sítě)."""
import gzip
import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

from nbl import build, schedule, scouting
from nbl.metrics import analyze_game
from nbl.season import league_averages, players, team_seasons
from nbl.teams import is_reserve

FIX = Path(__file__).parent / "fixtures"


class Reserve(unittest.TestCase):
    def test_reserve_names(self):
        for n in ['BK Opava "B"', "MS Academy Ostrava", "Válečníci Děčín", "Sokol Písek Sršni", "Slavoj BK Litoměřice", "Opava B"]:
            self.assertTrue(is_reserve(n), n)
        for n in ["BK Opava", "NH Ostrava", "BK ARMEX ENERGY Děčín", "Sršni Photomate Písek", "PUMPA Basket Brno",
                  "BK Loko BaliMania  Plzeň", "SK Slavia Praha ERA NBK", "ERA Basketball Nymburk", "SLUNETA  Ústí nad Labem"]:
            self.assertFalse(is_reserve(n), n)

    def test_othermatches_skip_reserve(self):
        fx = [schedule.finalize({"nblId": 1, "fibaId": None, "datetime": "2026-11-14T18:00:00+01:00",
                                 "home": "NH Ostrava", "away": "BK Opava", "round": "12. kolo"})]
        raw = {"othermatches": [{"id": "999", "team1": {"teamName": "MS Academy Ostrava"}, "team2": {"teamName": 'BK Opava "B"'}}]}
        self.assertEqual(build.fill_from_othermatches(fx, raw, "2026-11-14T18:00:00+01:00"), 0)
        self.assertIsNone(fx[0]["fibaId"])

    def test_drop_reserve_id_and_copied_score(self):
        with tempfile.TemporaryDirectory() as d:
            sdir = Path(d)
            raw = {"tm": {"1": {"name": "MS Academy Ostrava", "score": 78}, "2": {"name": 'BK Opava "B"', "score": 72}}}
            build.write_json_gz(build.raw_path(sdir, 999), raw)
            fx = [schedule.finalize({"nblId": 1, "fibaId": 999, "datetime": "2026-11-14T18:00:00+01:00",
                                     "home": "NH Ostrava", "away": "BK Opava", "round": "12. kolo",
                                     "status": "final", "score": {"home": 78, "away": 72}})]
            self.assertEqual(build.drop_reserve_ids(sdir, fx), 1)
            self.assertIsNone(fx[0]["fibaId"])
            self.assertIsNone(fx[0]["score"])
            self.assertIsNone(fx[0]["links"]["fibaData"])
            self.assertEqual(build.drop_reserve_ids(sdir, fx), 0)


class Names(unittest.TestCase):
    def test_short_names(self):
        s = scouting.short_names([{"name": "Martin Svoboda"}, {"name": "Josef Svoboda"}, {"name": "Travis Harper Ii"},
                                  {"name": "John Mcghee"}, {"name": "Damon Edward Nicholas Jr"}])
        self.assertEqual(s["Martin Svoboda"], "M. Svoboda")
        self.assertEqual(s["Josef Svoboda"], "J. Svoboda")
        self.assertEqual(s["Travis Harper Ii"], "Harper II")
        self.assertEqual(s["John Mcghee"], "McGhee")
        self.assertEqual(s["Damon Edward Nicholas Jr"], "Nicholas Jr.")

    def test_cases(self):
        self.assertEqual(scouting.names("opava", "Opava"), ("Opava", "Opavy", "Opavu"))
        self.assertEqual(scouting.names("pisek", "Písek")[2], "Sršně")
        self.assertEqual(scouting.names("neznamy", "Xyz"), ("Xyz", "Xyz", "Xyz"))


class Scout(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        games = []
        for p in sorted(FIX.glob("*.json.gz")):
            with gzip.open(p, "rt", encoding="utf-8") as f:
                g = analyze_game(json.load(f), {"fibaId": int(p.name.split(".")[0])})
            if g["status"] == "final":
                games.append(g)
        cls.teams = team_seasons(games)
        cls.avg = league_averages(cls.teams)
        cls.pl = players(games)

    def doc(self, slug):
        t = self.teams[slug]
        return {**t, "season": "2026/27", "standing": {"pos": 1, "w": 1, "l": 0, "streak": "W1"},
                "players": [p for p in self.pl if p["team"] == slug],
                "fixtures": [{"nblId": 5, "fibaId": None, "round": "20. kolo", "datetime": "2026-12-30T18:00:00+01:00",
                              "home": t["name"], "away": "Soupeř", "homeSlug": slug, "awaySlug": "brno", "status": "scheduled"}]}

    def test_structure_every_team(self):
        now = datetime(2026, 12, 1, tzinfo=timezone.utc)
        for slug in self.teams:
            s = scouting.scout(self.doc(slug), self.avg, now=now)
            self.assertEqual(s["slug"], slug)
            self.assertLessEqual(len(s["plan"]), scouting.PLAN_SIZE)
            for it in s["plan"]:
                self.assertIn(it["tone"], ("good", "bad", "warn"))
                self.assertTrue(it["title"] and it["text"])
                self.assertNotIn("None", it["text"])
            self.assertEqual(len(s["quarters"]), 4)
            self.assertEqual(s["next"]["opponentSlug"], "brno")
            self.assertEqual(s["next"]["venue"], "home")
            self.assertTrue(s["keyPlayers"])
            json.dumps(s)  # serializovatelné
            e = scouting.index_entry(s)
            self.assertEqual(e["file"], f"scouting/{slug}.json")

    def test_plan_sorted_by_weight(self):
        for slug in self.teams:
            w = [x["weight"] for x in scouting.scout(self.doc(slug), self.avg)["plan"]]
            self.assertEqual(w, sorted(w, reverse=True))


if __name__ == "__main__":
    unittest.main()
