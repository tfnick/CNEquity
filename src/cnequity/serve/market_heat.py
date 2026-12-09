"""HTTP for the market-heat page. Read-only: one computed summary endpoint."""

from __future__ import annotations

from typing import Annotated

import polars as pl
from fastapi import FastAPI, HTTPException, Query, Request
from pydantic import BaseModel

from cnequity.i18n import _


def _view(request: Request):
    view = request.app.state.view
    if view is None:
        raise HTTPException(409, _("Not configured yet"))
    return view


class MarketHeat(BaseModel):
    as_of: str | None = None
    temperature: float | None = None
    level: str | None = None
    stock_ratio: float | None = None
    cash_ratio: float | None = None
    margin_value: float | None = None
    series: dict = {}
    note: str | None = None


class SectorTurnoverRow(BaseModel):
    sector_name: str
    amount: float
    change_pct: float | None = None


class SectorTurnoverPage(BaseModel):
    as_of: str | None = None
    rows: list[SectorTurnoverRow] = []


def install_market_heat_routes(app: FastAPI) -> None:
    @app.get("/api/market-heat", response_model=MarketHeat)
    def market_heat(
        request: Request,
        days: Annotated[int, Query(ge=250, le=2500)] = 1250,
    ) -> MarketHeat:
        """Market temperature and a contrarian position hint, plus percentile series."""
        from cnequity.query.market_heat import compute_market_heat
        from cnequity.query.reader import ReaderError

        view = _view(request)
        try:
            result = compute_market_heat(view.config, days=days)
        except ReaderError as exc:
            raise HTTPException(422, str(exc)) from exc
        return MarketHeat(**result)

    @app.get("/api/sector-turnover", response_model=SectorTurnoverPage)
    def sector_turnover(
        request: Request,
        limit: Annotated[int, Query(ge=1, le=100)] = 20,
    ) -> SectorTurnoverPage:
        """Latest day's industry sectors ranked by turnover amount (成交额), descending."""
        from cnequity.query.reader import ReaderError, load

        view = _view(request)
        try:
            frame = load("sector_bars", config=view.config)
        except ReaderError as exc:
            raise HTTPException(422, str(exc)) from exc
        if frame.is_empty():
            return SectorTurnoverPage(as_of=None, rows=[])
        latest = frame["trade_date"].max()
        rows = (
            frame.filter((pl.col("trade_date") == latest) & (pl.col("board_type") == "industry"))
            .sort("amount", descending=True)
            .head(limit)
            .select("sector_name", "amount", "change_pct")
        )
        return SectorTurnoverPage(
            as_of=str(latest),
            rows=[SectorTurnoverRow(**r) for r in rows.to_dicts()],
        )
