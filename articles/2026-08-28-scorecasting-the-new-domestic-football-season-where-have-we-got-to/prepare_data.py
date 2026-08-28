"""Build chart-ready data for the gameweek-2 scorecast article.

Outputs (to ./data):
  fixtures.csv          every fixture in all seven leagues, with a gameweek number
  weekend-forecasts.csv long-format win/draw/loss probabilities for the round
                        covering TARGET_WEEKEND, ready for the stacked-bar chart

Run:  python prepare_data.py
"""
from pathlib import Path

import pandas as pd

HERE = Path(__file__).parent
RAW = HERE / "raw"
OUT = HERE / "data"

# The round previewed by the article. Change this one line to regenerate for a
# later week; each league's own round covering the window is selected.
TARGET_WEEKEND = ("2026-08-27", "2026-09-02")

LEAGUES = {
    "pl": ("Premier League", "pl-match-forecasts-06-2026-08-18.csv"),
    "ch": ("Championship", "ch-match-forecasts-2026-2026-08-12.csv"),
    "l1": ("League One", "l1-match-forecasts-2026-2026-08-12.csv"),
    "l2": ("League Two", "l2-match-forecasts-2026-2026-08-12.csv"),
    "nl": ("National League", "nl-match-forecasts-2026-2026-08-08.csv"),
    "nln": ("National League North", "nln-match-forecasts-2026-2026-08-08.csv"),
    "nls": ("National League South", "nls-match-forecasts-2026-2026-08-08.csv"),
}

# Club names are shortened only where the full name would crowd the axis label.
SHORTEN = {
    "Brighton and Hove Albion": "Brighton & Hove Albion",
    "Dagenham and Redbridge": "Dagenham & Redbridge",
    "Hampton and Richmond Borough": "Hampton & Richmond",
    "Walton and Hersham": "Walton & Hersham",
    "Wolverhampton Wanderers": "Wolves",
    "Hemel Hempstead Town": "Hemel Hempstead",
    "Weston-super-Mare": "Weston-super-Mare",
}


def assign_gameweeks(d: pd.DataFrame, n_teams: int) -> pd.DataFrame:
    """Number the rounds of a double round-robin schedule.

    Greedy over date order: a round closes as soon as a team would play twice.
    That is exact for six of the seven leagues. Where fixtures have been moved to
    a separate midweek date the greedy pass leaves partial rounds, so a second
    pass merges partial rounds that share no team back into a full one.
    """
    size = n_teams // 2
    d = d.sort_values(["date", "team1"]).reset_index(drop=True)

    gw, seen, cur = [], set(), 1
    for _, r in d.iterrows():
        if r.team1 in seen or r.team2 in seen:
            cur += 1
            seen = set()
        seen |= {r.team1, r.team2}
        gw.append(cur)
    d["gameweek"] = gw

    # Merge partial rounds (rearranged fixtures) back into their nominal round.
    def teams_of(g):
        sub = d[d.gameweek == g]
        return set(sub.team1) | set(sub.team2)

    while True:
        counts = d.groupby("gameweek").size()
        partial = [g for g, n in counts.items() if n < size]
        merged = False
        for a in partial:
            for b in partial:
                if a >= b or counts[a] + counts[b] > size:
                    continue
                if teams_of(a) & teams_of(b):
                    continue
                d.loc[d.gameweek == b, "gameweek"] = a
                merged = True
                break
            if merged:
                break
        if not merged:
            break

    # Renumber densely in date order.
    order = d.groupby("gameweek").date.min().sort_values().index
    d["gameweek"] = d.gameweek.map({g: i + 1 for i, g in enumerate(order)})
    return d


def load() -> pd.DataFrame:
    frames = []
    for code, (name, fname) in LEAGUES.items():
        d = pd.read_csv(RAW / fname, index_col=0)
        d["date"] = pd.to_datetime(d.date)
        n_teams = len(set(d.team1) | set(d.team2))
        d = assign_gameweeks(d, n_teams)
        d["league"], d["league_code"], d["n_teams"] = name, code, n_teams
        frames.append(d)
    return pd.concat(frames, ignore_index=True)


def check(fx: pd.DataFrame) -> None:
    print("Gameweek assignment:")
    for code, (name, _) in LEAGUES.items():
        d = fx[fx.league_code == code]
        nt = d.n_teams.iloc[0]
        sizes = d.groupby("gameweek").size()
        dup = d.groupby("gameweek").apply(
            lambda g: len(set(g.team1) | set(g.team2)) != 2 * len(g), include_groups=False)
        ok = (d.gameweek.max() == 2 * (nt - 1)) and set(sizes) == {nt // 2} and not dup.any()
        print(f"  {name:<24} {d.gameweek.max():2} rounds x {nt // 2:2} matches  "
              f"[{'ok' if ok else 'CHECK'}]")

def short(name: str) -> str:
    return SHORTEN.get(name, name)


def weekend_round(fx: pd.DataFrame) -> pd.DataFrame:
    """Each league's round covering TARGET_WEEKEND.

    Leagues kicked off on different dates, so this is gameweek 2 in the Premier
    League but 3 in the EFL and 4/5 in the National Leagues. The round is picked
    by which gameweek has the most matches inside the window, then taken whole.
    """
    lo, hi = (pd.Timestamp(x) for x in TARGET_WEEKEND)
    rounds = []
    for code in LEAGUES:
        d = fx[fx.league_code == code]
        window = d[(d.date >= lo) & (d.date <= hi)]
        gw = window.gameweek.value_counts().idxmax()
        rounds.append(d[d.gameweek == gw])
    return pd.concat(rounds, ignore_index=True)


def forecasts_long(rnd: pd.DataFrame) -> pd.DataFrame:
    """One row per fixture per outcome, for the stacked bar chart."""
    rows = []
    for _, r in rnd.iterrows():
        label = f"{short(r.team1)} v {short(r.team2)} ({r.date.strftime('%a')})"
        xg = f"{r['sim.goals1']:.1f} - {r['sim.goals2']:.1f}"
        probs = [("Home win", r.outcomeH), ("Draw", r.outcomeD), ("Away win", r.outcomeA)]
        total = sum(p for _, p in probs)
        cum = 0.0
        for i, (outcome, p) in enumerate(probs):
            rows.append({
                "league": r.league, "league_code": r.league_code, "gameweek": r.gameweek,
                "match": label, "outcome": outcome, "pct": round(p * 100, 1), "o": i,
                # Midpoint of this segment on the normalised bar, so the in-segment
                # label can be centred (Vega-Lite stacks text at the segment edge).
                "mid": round((cum + p / 2) / total, 5),
                "ord": r.date.toordinal(), "xg": xg,
            })
            cum += p
    return pd.DataFrame(rows)


def competitiveness(rnd: pd.DataFrame) -> pd.DataFrame:
    """One row per fixture: how open the match is, for the cross-league dot plot."""
    rows = []
    for _, r in rnd.iterrows():
        h, d_, a = r.outcomeH, r.outcomeD, r.outcomeA
        fav_home = h >= a
        rows.append({
            "league": r.league, "league_code": r.league_code, "tier": TIER[r.league_code],
            "gameweek": r.gameweek,
            "match": f"{short(r.team1)} v {short(r.team2)}",
            "date": r.date.strftime("%a %d %b"),
            # The favourite's win probability: the lower it is, the more open the match.
            "fav_pct": round(max(h, a) * 100, 1),
            "favourite": short(r.team1 if fav_home else r.team2),
            "fav_venue": "Home" if fav_home else "Away",
            "gap": round(abs(h - a) * 100, 1),
            "home_pct": round(h * 100, 1), "draw_pct": round(d_ * 100, 1),
            "away_pct": round(a * 100, 1),
            "xg": f"{r['sim.goals1']:.1f} - {r['sim.goals2']:.1f}",
        })
    return pd.DataFrame(rows).sort_values(["tier", "fav_pct"])


TIER = {"pl": 1, "ch": 2, "l1": 3, "l2": 4, "nl": 5, "nln": 6, "nls": 7}


if __name__ == "__main__":
    OUT.mkdir(exist_ok=True)
    fx = load()
    check(fx)

    fx_out = fx.rename(columns={"sim.goals1": "xg1", "sim.goals2": "xg2"})[
        ["league", "league_code", "gameweek", "date", "team1", "team2",
         "xg1", "xg2", "outcomeH", "outcomeD", "outcomeA"]
    ].sort_values(["league_code", "gameweek", "date", "team1"])
    fx_out.to_csv(OUT / "fixtures.csv", index=False)
    print(f"\nfixtures.csv            {len(fx_out):,} fixtures, all gameweeks")

    rnd = weekend_round(fx)
    print("\nRound previewed by the article:")
    for code in LEAGUES:
        d = rnd[rnd.league_code == code]
        print(f"  {d.league.iloc[0]:<24} GW{d.gameweek.iloc[0]:<3} "
              f"{d.date.min().date()} .. {d.date.max().date()}  {len(d)} matches")

    long = forecasts_long(rnd)
    long.to_csv(OUT / "weekend-forecasts.csv", index=False)
    print(f"\nweekend-forecasts.csv   {len(long):,} rows ({len(rnd)} fixtures x 3 outcomes)")

    comp = competitiveness(rnd)
    comp.to_csv(OUT / "weekend-competitiveness.csv", index=False)
    print(f"weekend-competitiveness.csv {len(comp):,} fixtures")
