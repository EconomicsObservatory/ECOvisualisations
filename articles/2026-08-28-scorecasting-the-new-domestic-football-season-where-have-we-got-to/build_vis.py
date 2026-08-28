"""Build the embeddable Vega-Lite charts for the gameweek-2 article.

Writes self-contained HTML into ./vis, matching the pattern and ECO theme config
of the previous article's vis/ files so the series stays visually consistent.
"""
import json
import re
from pathlib import Path

import pandas as pd

HERE = Path(__file__).parent
DATA = HERE / "data"
VIS = HERE / "vis"
PREV = HERE.parent / "2026-08-20-scorecasting-the-premier-league-what-prospects-for-the-2026-27-season" / "vis"

# Outcome colours are inherited from the published opening-weekend chart so the
# series reads consistently: turquoise = home, yellow = draw, blue = away.
HOME, DRAW, AWAY = "#36B7B4", "#F4C245", "#0063AF"
GREY = "#676A86"

LEAGUE_ORDER = ["Premier League", "Championship", "League One", "League Two",
                "National League", "National League North", "National League South"]


def eco_config() -> dict:
    """Reuse the exact theme config embedded in the previous article's charts."""
    src = (PREV / "fig2_week1_forecast.html").read_text()
    spec = json.loads(re.search(r'vegaEmbed\("#pl-opening",(\{.*\}),\{actions:false\}\);',
                                src, re.S).group(1))
    return spec["config"]


def wrap(div_id: str, spec: dict) -> str:
    return (
        f'<div id="{div_id}" style="margin:0 0 1rem;max-width:100%;overflow-x:auto;"></div>'
        '<script src="https://cdn.jsdelivr.net/npm/vega@5"></script>'
        '<script src="https://cdn.jsdelivr.net/npm/vega-lite@5"></script>'
        '<script src="https://cdn.jsdelivr.net/npm/vega-embed@6"></script>'
        f'<script>vegaEmbed("#{div_id}",{json.dumps(spec, separators=(",", ":"))},'
        '{actions:false});</script>'
    )


def fig_weekend_forecasts(config: dict) -> dict:
    d = pd.read_csv(DATA / "weekend-forecasts.csv")
    gw = {r.league: r.gameweek for r in d.drop_duplicates("league").itertuples()}
    options = [l for l in LEAGUE_ORDER if l in gw]
    labels = [f"{l} (GW{gw[l]})" for l in options]

    return {
        "$schema": "https://vega.github.io/schema/vega-lite/v5.20.1.json",
        "config": config,
        "width": 400,
        "height": {"step": 19},
        "datasets": {"d": json.loads(d.to_json(orient="records"))},
        "data": {"name": "d"},
        "params": [{
            "name": "league",
            "value": "Premier League",
            "bind": {"input": "select", "options": options, "labels": labels,
                     "name": "League  "},
        }],
        "transform": [{"filter": "datum.league === league"}],
        "encoding": {
            "y": {"field": "match", "type": "nominal",
                  "sort": {"field": "ord", "op": "min"},
                  "axis": {"title": None, "labelFontSize": 10.5, "labelLimit": 230}},
        },
        "layer": [
            {
                "mark": {"type": "bar", "height": 16, "stroke": "#ffffff", "strokeWidth": 1},
                "encoding": {
                    "x": {"field": "pct", "type": "quantitative", "stack": "normalize",
                          "axis": {"title": None, "format": ".0%", "grid": False,
                                   "values": [0, 0.2, 0.4, 0.6, 0.8, 1]}},
                    "color": {"field": "outcome", "type": "nominal",
                              "scale": {"domain": ["Home win", "Draw", "Away win"],
                                        "range": [HOME, DRAW, AWAY]},
                              "legend": {"title": None, "orient": "top",
                                         "labelColor": GREY}},
                    "order": {"field": "o", "type": "quantitative"},
                    "tooltip": [
                        {"field": "match", "title": "Match"},
                        {"field": "outcome", "title": "Outcome"},
                        {"field": "pct", "title": "Probability, %"},
                        {"field": "xg", "title": "Expected goals"},
                    ],
                },
            },
            {
                # Values in the bar as well as the tooltip: two of the three fills
                # sit under 3:1 on white, so the numbers must be readable directly.
                # Only drawn where the segment is wide enough to hold them.
                "transform": [{"filter": "datum.pct >= 12"}],
                "mark": {"type": "text", "fontSize": 9.5, "baseline": "middle"},
                "encoding": {
                    # No axis override here: on a shared scale an explicit null
                    # on any layer suppresses the merged axis entirely.
                    "x": {"field": "mid", "type": "quantitative",
                          "scale": {"domain": [0, 1]},
                          "axis": {"title": None, "format": ".0%", "grid": False,
                                   "values": [0, 0.2, 0.4, 0.6, 0.8, 1]}},
                    "text": {"field": "pct", "type": "quantitative", "format": ".0f"},
                    "color": {"value": "#122B39"},
                },
            },
        ],
        "resolve": {"scale": {"x": "shared"}},
    }


def fig_competitiveness(config: dict) -> dict:
    d = pd.read_csv(DATA / "weekend-competitiveness.csv")
    # Label the most open match in each division.
    tightest = d.loc[d.groupby("league").fav_pct.idxmin()].assign(lab=lambda x: x["match"])
    d = d.merge(tightest[["match", "league", "lab"]], on=["match", "league"], how="left")

    return {
        "$schema": "https://vega.github.io/schema/vega-lite/v5.20.1.json",
        "config": config,
        "width": 460,
        "height": {"step": 42},
        "datasets": {"c": json.loads(d.to_json(orient="records"))},
        "data": {"name": "c"},
        "encoding": {
            "y": {"field": "league", "type": "nominal", "sort": LEAGUE_ORDER,
                  "axis": {"title": None, "labelFontSize": 10.5, "labelLimit": 160}},
            "x": {"field": "fav_pct", "type": "quantitative",
                  "scale": {"domain": [30, 95]},
                  "axis": {"title": "Favourite's chance of winning (%)",
                           "grid": True, "gridDash": [1, 5], "values": [30, 40, 50, 60, 70, 80, 90]}},
        },
        "layer": [
            {
                "mark": {"type": "point", "filled": True, "size": 90, "opacity": 0.85,
                         "stroke": "#ffffff", "strokeWidth": 1.5},
                "encoding": {
                    "color": {"field": "fav_venue", "type": "nominal",
                              "scale": {"domain": ["Home", "Away"], "range": [HOME, AWAY]},
                              "legend": {"title": "Favourite is at", "orient": "top",
                                         "labelColor": GREY, "titleColor": GREY}},
                    "tooltip": [
                        {"field": "match", "title": "Match"},
                        {"field": "league", "title": "League"},
                        {"field": "date", "title": "Date"},
                        {"field": "favourite", "title": "Favourite"},
                        {"field": "home_pct", "title": "Home win, %"},
                        {"field": "draw_pct", "title": "Draw, %"},
                        {"field": "away_pct", "title": "Away win, %"},
                        {"field": "xg", "title": "Expected goals"},
                    ],
                },
            },
            {
                # Name the most open fixture in each division.
                "transform": [{"filter": "datum.lab != null"}],
                "mark": {"type": "text", "fontSize": 9, "dy": -13, "dx": -4, "align": "left",
                         "color": GREY},
                "encoding": {"text": {"field": "lab", "type": "nominal"}},
            },
        ],
    }


if __name__ == "__main__":
    VIS.mkdir(exist_ok=True)
    config = eco_config()

    out = [
        ("fig1_weekend_forecasts", "weekend-forecasts", fig_weekend_forecasts(config)),
        ("fig2_weekend_competitiveness", "weekend-competitiveness", fig_competitiveness(config)),
    ]
    for name, div, spec in out:
        path = VIS / f"{name}.html"
        path.write_text(wrap(div, spec))
        print(f"{path.relative_to(HERE)}  {path.stat().st_size / 1024:.1f} KB")
