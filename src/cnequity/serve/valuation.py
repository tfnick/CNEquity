"""HTTP for the valuation page: PE/PB/PS/market-cap, turnover and unlock series.

Read-only: answers come from three datasets through ``reader.load`` and never write.
"""

from __future__ import annotations

from datetime import date, timedelta
from typing import Annotated, Any

import polars as pl
from fastapi import FastAPI, HTTPException, Query, Request
from pydantic import BaseModel, Field

from cnequity.i18n import _

_MAX_SYMBOLS = 10


def _view(request: Request):
    view = request.app.state.view
    if view is None:
        raise HTTPException(409, _("Not configured yet"))
    return view


class ValuationPage(BaseModel):
    valuation: list[dict[str, Any]] = Field(description="valuation_metrics rows.")
    amount: list[dict[str, Any]] = Field(description="daily_bars amount (成交额) rows.")
    unlock: list[dict[str, Any]] = Field(description="Upcoming share-unlock events.")
    shareholders: list[dict[str, Any]] = Field(description="shareholder_counts rows (股东户数).")
    dividend_yield: list[dict[str, Any]] = Field(description="TTM 股息率 rows.")


def install_valuation_routes(app: FastAPI) -> None:
    @app.get("/api/valuation", response_model=ValuationPage)
    def valuation(
        request: Request,
        symbols: str,
        start: date | None = None,
        end: date | None = None,
    ) -> ValuationPage:
        """Valuation, turnover and unlock series for a symbol list."""
        from cnequity.query.reader import ReaderError, load

        view = _view(request)
        symbol_list = [s.strip() for s in symbols.split(",") if s.strip()]
        if not symbol_list:
            raise HTTPException(422, _("symbols is required"))
        if len(symbol_list) > _MAX_SYMBOLS:
            raise HTTPException(422, _("at most {n} symbols").format(n=_MAX_SYMBOLS))
        try:
            valuation_frame = load(
                "valuation_metrics", symbols=symbol_list, start=start, end=end, config=view.config
            )
            amount_frame = load(
                "daily_bars", symbols=symbol_list, start=start, end=end, config=view.config
            )
            unlock_frame = load("share_unlock_schedule", symbols=symbol_list, config=view.config)
            shareholder_frame = load(
                "shareholder_counts",
                symbols=symbol_list,
                start=start,
                end=end,
                as_of=date.today(),
                config=view.config,
            )
            # TTM dividend yield needs the 365 days before the window's first
            # close, so the trailing sum is complete at the left edge.
            div_start = (start - timedelta(days=365)) if start is not None else None
            corporate_frame = load(
                "corporate_actions", symbols=symbol_list, start=div_start, end=end, config=view.config
            )
        except ReaderError as exc:
            raise HTTPException(422, str(exc)) from exc

        valuation_cols = [
            "symbol",
            "trade_date",
            "pe_ttm",
            "pb",
            "ps_ttm",
            "pe_dynamic",
            "total_mv",
            "float_mv",
        ]
        unlock_frame = unlock_frame.filter(pl.col("unlock_date") >= date.today())
        unlock_cols = ["symbol", "unlock_date", "unlock_shares", "unlock_ratio", "unlock_type"]

        shareholder_cols = ["symbol", "count_date", "holder_count", "holder_count_change_pct"]
        from cnequity.query.dividends import ttm_dividend_yield

        yield_frame = ttm_dividend_yield(amount_frame, corporate_frame)

        return ValuationPage(
            valuation=valuation_frame.select([c for c in valuation_cols if c in valuation_frame.columns]).to_dicts(),
            amount=amount_frame.select("symbol", "trade_date", "amount").to_dicts(),
            unlock=unlock_frame.select([c for c in unlock_cols if c in unlock_frame.columns]).to_dicts(),
            shareholders=shareholder_frame.select(
                [c for c in shareholder_cols if c in shareholder_frame.columns]
            ).to_dicts(),
            dividend_yield=yield_frame.to_dicts(),
        )
