"""Commodity futures: search and a trend series (price + moving averages).

``commodity_bars`` stores main-continuous futures daily bars. The trend series
adds MA20/MA60, a percentile and 20/60-day momentum so a page can answer "is
the price trending up or down" at a glance.
"""

from __future__ import annotations

from datetime import date, timedelta

import polars as pl


def list_commodities() -> list[dict]:
    """Every commodity the dataset can hold (domestic + offshore), in the
    source's exchange-grouped order. Static: comes from the contract registry,
    not from what has been backfilled yet."""
    from cnequity.datasets.commodity_bars.source import DOMESTIC_CONTRACTS, OFFSHORE_CONTRACTS

    return [
        {"symbol": symbol, "name": name, "exchange": exchange}
        for symbol, _sina, name, exchange in (*DOMESTIC_CONTRACTS, *OFFSHORE_CONTRACTS)
    ]


def search_commodities(config, query: str, *, limit: int = 20) -> list[dict]:
    """Commodity symbols whose name or code matches *query*."""
    from cnequity.query.reader import load

    q = query.strip().lower()
    if not q:
        return []
    frame = load("commodity_bars", config=config)
    names = frame.select("symbol", "name", "exchange").unique().sort("symbol")
    matched = names.filter(
        pl.col("name").str.to_lowercase().str.contains(q, literal=True)
        | pl.col("symbol").str.to_lowercase().str.contains(q, literal=True)
    )
    return matched.head(limit).to_dicts()


def commodity_series(config, symbol: str, *, days: int = 1250) -> dict:
    """Price series with MA20/MA60 and a trend summary for *symbol*."""
    from cnequity.query.reader import load

    end = date.today()
    start = end - timedelta(days=int(days * 1.6) + 10)

    frame = load("commodity_bars", symbols=[symbol], start=start, end=end, config=config).sort(
        "trade_date"
    )
    if frame.is_empty():
        return {"symbol": symbol, "name": None, "series": {}, "note": "no data"}

    n = frame.height
    frame = frame.with_columns(
        pl.col("close").rolling_mean(20).alias("ma20"),
        pl.col("close").rolling_mean(60).alias("ma60"),
        (pl.col("close").rank() / n * 100.0).alias("pct"),
    )

    closes = frame["close"].to_list()
    last = frame.tail(1).row(0, named=True)
    close = float(last["close"])
    ma20 = last["ma20"]
    ma60 = last["ma60"]

    if ma20 is not None and ma60 is not None and close > ma20 > ma60:
        trend = "up"
    elif ma20 is not None and ma60 is not None and close < ma20 < ma60:
        trend = "down"
    else:
        trend = "sideways"

    def chg(k: int):
        if len(closes) > k and closes[-1 - k]:
            return float(closes[-1] / closes[-1 - k] - 1.0)
        return None

    def series(column: str) -> list[list]:
        return [
            [str(row["trade_date"]), None if row[column] is None else round(float(row[column]), 2)]
            for row in frame.select("trade_date", column).to_dicts()
        ]

    return {
        "symbol": symbol,
        "name": last["name"],
        "as_of": str(last["trade_date"]),
        "close": round(close, 2),
        "trend": trend,
        "percentile": round(float(last["pct"]), 1),
        "chg_20d": None if chg(20) is None else round(chg(20), 4),
        "chg_60d": None if chg(60) is None else round(chg(60), 4),
        "series": {
            "close": series("close"),
            "ma20": series("ma20"),
            "ma60": series("ma60"),
        },
    }
