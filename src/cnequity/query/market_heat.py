"""Market heat: a composite temperature (0-100) and a contrarian position hint.

Four sub-indicators — valuation median, breadth, volume and margin balance —
are each normalised to their historical percentile over the window, then blended
into one temperature. Percentile (not an absolute threshold) is what makes the
gauge comparable across eras. All weights and bands live here as constants so
the model is one place to tune.
"""

from __future__ import annotations

from datetime import date, timedelta

import polars as pl

#: Sub-indicator weights; sum to 1.
_WEIGHTS = {"valuation": 0.40, "breadth": 0.25, "volume": 0.20, "margin": 0.15}

#: Temperature bands → level code. Contrarian: cold = accumulate, hot = cash.
_BANDS = (
    (0, 20, "overcooled", 0.90, 0.10),
    (20, 40, "cool", 0.60, 0.40),
    (40, 60, "neutral", 0.40, 0.60),
    (60, 80, "hot", 0.20, 0.80),
    (80, 101, "overheated", 0.10, 0.90),
)


def _percentile(column: str, n: int) -> pl.Expr:
    """Rank of *column* within the window as a 0-100 percentile."""
    return pl.col(column).rank() / pl.lit(n) * 100.0


def _level(temperature: float) -> tuple[str, float, float]:
    for lo, hi, code, stock, cash in _BANDS:
        if lo <= temperature < hi:
            return code, stock, cash
    return "neutral", 0.40, 0.60


def compute_market_heat(config, *, days: int = 1250) -> dict:
    """Daily percentile series and today's temperature / position hint."""
    from cnequity.query.reader import load, scan

    end = date.today()
    # Calendar days to cover `days` trading sessions, plus slack for holidays.
    start = end - timedelta(days=int(days * 1.6) + 10)

    bars = (
        scan("daily_bars", start=start, end=end, config=config)
        .select("trade_date", "symbol", "close", "volume")
        .unique(subset=["symbol", "trade_date"], keep="last")
        .sort(["symbol", "trade_date"])
        .with_columns(
            (pl.col("close") > pl.col("close").shift(1).over("symbol")).cast(pl.Float64).alias("up")
        )
        .group_by("trade_date")
        .agg(pl.col("up").mean().alias("breadth"), pl.col("volume").sum().alias("volume"))
        .sort("trade_date")
        .collect()
    )

    valuation = (
        load("valuation_metrics", start=start, end=end, config=config)
        .filter(pl.col("pe_ttm") > 0)
        .group_by("trade_date")
        .agg(pl.col("pe_ttm").median().alias("valuation"))
        .sort("trade_date")
    )
    margin = (
        load("margin_trading", start=start, end=end, config=config)
        .group_by("trade_date")
        .agg(pl.col("margin_balance").sum().alias("margin"))
        .sort("trade_date")
    )

    daily = (
        bars.join(valuation, on="trade_date", how="left")
        .join(margin, on="trade_date", how="left")
        .sort("trade_date")
        .with_columns(pl.col("valuation").forward_fill(), pl.col("margin").forward_fill())
        .filter(pl.col("valuation").is_not_null() & pl.col("margin").is_not_null())
    )
    if daily.height < 20:
        return {
            "as_of": None,
            "temperature": None,
            "level": None,
            "stock_ratio": None,
            "cash_ratio": None,
            "series": {},
            "note": "insufficient data",
        }

    n = daily.height
    daily = daily.with_columns(
        _percentile("valuation", n).alias("valuation_pct"),
        _percentile("breadth", n).alias("breadth_pct"),
        _percentile("volume", n).alias("volume_pct"),
        _percentile("margin", n).alias("margin_pct"),
    ).with_columns(
        (
            _WEIGHTS["valuation"] * pl.col("valuation_pct")
            + _WEIGHTS["breadth"] * pl.col("breadth_pct")
            + _WEIGHTS["volume"] * pl.col("volume_pct")
            + _WEIGHTS["margin"] * pl.col("margin_pct")
        ).alias("temperature")
    )

    def series(column: str) -> list[list]:
        return [
            [str(row["trade_date"]), None if row[column] is None else round(float(row[column]), 2)]
            for row in daily.select("trade_date", column).to_dicts()
        ]

    current = daily.filter(pl.col("temperature").is_not_null()).tail(1)
    if current.is_empty():
        return {
            "as_of": None,
            "temperature": None,
            "level": None,
            "stock_ratio": None,
            "cash_ratio": None,
            "series": {},
            "note": "insufficient data",
        }
    current = current.row(0, named=True)
    temperature = round(float(current["temperature"]), 1)
    level, stock, cash = _level(temperature)
    return {
        "as_of": str(current["trade_date"]),
        "temperature": temperature,
        "level": level,
        "stock_ratio": stock,
        "cash_ratio": cash,
        "margin_value": round(float(current["margin"]), 2) if current["margin"] is not None else None,
        "series": {
            "temperature": series("temperature"),
            "valuation_percentile": series("valuation_pct"),
            "valuation_value": series("valuation"),
            "breadth_percentile": series("breadth_pct"),
            "volume_percentile": series("volume_pct"),
            "margin_percentile": series("margin_pct"),
            "margin_value": series("margin"),
            "volume_value": series("volume"),
        },
    }
