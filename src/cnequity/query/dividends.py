"""股息率 (TTM) from ``corporate_actions`` cash ex-events and ``daily_bars`` close.

股息率 = 近365天每股现金分红合计 ÷ 当日收盘价。The numerator counts
``action_type == "cash_dividend"`` rows whose ``ex_date`` is strictly after
``trade_date - 365d`` and up to ``trade_date``, so a whole year's worth of
interim + annual cash dividends is captured without double-counting.
"""

from __future__ import annotations

import polars as pl

_SCHEMA = {
    "symbol": pl.Utf8,
    "trade_date": pl.Date,
    "ttm_dps": pl.Float64,
    "dividend_yield": pl.Float64,
}


def ttm_dividend_yield(daily_bars: pl.DataFrame, corporate_actions: pl.DataFrame) -> pl.DataFrame:
    """TTM dividend yield per ``(symbol, trade_date)``.

    ``daily_bars`` needs ``symbol``, ``trade_date``, ``close``;
    ``corporate_actions`` needs ``symbol``, ``ex_date``, ``action_type``,
    ``cash_dividend``. Returns ``symbol``, ``trade_date``, ``ttm_dps``
    (trailing 365-day dividends per share) and ``dividend_yield``
    (``ttm_dps / close``, null when the close is missing or non-positive).
    """
    if daily_bars.is_empty() or corporate_actions.is_empty():
        return pl.DataFrame(schema=_SCHEMA)

    div = (
        corporate_actions.filter(pl.col("action_type") == "cash_dividend")
        .group_by(["symbol", "ex_date"])
        .agg(pl.col("cash_dividend").sum())
        .sort(["symbol", "ex_date"])
        .with_columns(pl.col("cash_dividend").cum_sum().over("symbol").alias("cum_dps"))
        .select("symbol", "ex_date", "cum_dps")
    )

    price = daily_bars.select("symbol", "trade_date", "close").sort(["symbol", "trade_date"])

    # Cumulative dividends up to the trade date (backward asof: the last ex-date
    # on or before it), then up to the cutoff one year earlier.
    up_to = (
        price.join_asof(
            div,
            left_on="trade_date",
            right_on="ex_date",
            by="symbol",
            strategy="backward",
            check_sortedness=False,
        )
        .with_columns(pl.col("cum_dps").fill_null(0.0).alias("cum_upto"))
        .select("symbol", "trade_date", "close", "cum_upto")
    )
    before = (
        up_to.select("symbol", "trade_date")
        .with_columns((pl.col("trade_date") - pl.duration(days=365)).alias("cutoff"))
        .join_asof(
            div.select("symbol", "ex_date", "cum_dps"),
            left_on="cutoff",
            right_on="ex_date",
            by="symbol",
            strategy="backward",
            check_sortedness=False,
        )
        .with_columns(pl.col("cum_dps").fill_null(0.0).alias("cum_before"))
        .select("symbol", "trade_date", "cum_before")
    )

    out = (
        up_to.join(before, on=["symbol", "trade_date"], how="left")
        .with_columns((pl.col("cum_upto") - pl.col("cum_before")).clip(lower_bound=0.0).alias("ttm_dps"))
        .with_columns(
            pl.when(pl.col("close") > 0)
            .then(pl.col("ttm_dps") / pl.col("close"))
            .otherwise(None)
            .alias("dividend_yield")
        )
        .select("symbol", "trade_date", "ttm_dps", "dividend_yield")
    )
    return out
