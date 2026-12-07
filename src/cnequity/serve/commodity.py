"""HTTP for the commodity page. Read-only: search and one trend series."""

from __future__ import annotations

from typing import Annotated

from fastapi import FastAPI, HTTPException, Query, Request
from pydantic import BaseModel

from cnequity.i18n import _


def _view(request: Request):
    view = request.app.state.view
    if view is None:
        raise HTTPException(409, _("Not configured yet"))
    return view


class Commodity(BaseModel):
    symbol: str
    name: str
    exchange: str | None = None


class CommoditySearch(BaseModel):
    commodities: list[Commodity]


class CommodityList(BaseModel):
    commodities: list[Commodity]


class CommoditySeries(BaseModel):
    symbol: str
    name: str | None = None
    as_of: str | None = None
    close: float | None = None
    trend: str | None = None
    percentile: float | None = None
    chg_20d: float | None = None
    chg_60d: float | None = None
    series: dict = {}
    note: str | None = None


def install_commodity_routes(app: FastAPI) -> None:
    @app.get("/api/commodities", response_model=CommodityList)
    def commodities(request: Request) -> CommodityList:
        """The full commodity list, grouped by exchange, for the picker."""
        from cnequity.query.commodity import list_commodities

        _view(request)
        return CommodityList(commodities=[Commodity(**row) for row in list_commodities()])

    @app.get("/api/commodities/search", response_model=CommoditySearch)
    def commodities_search(
        request: Request,
        q: str,
        limit: Annotated[int, Query(ge=1, le=50)] = 20,
    ) -> CommoditySearch:
        """Commodities matching a name fragment or code."""
        from cnequity.query.commodity import search_commodities

        view = _view(request)
        return CommoditySearch(commodities=[Commodity(**row) for row in search_commodities(view.config, q, limit=limit)])

    @app.get("/api/commodity", response_model=CommoditySeries)
    def commodity(
        request: Request,
        symbol: str,
        days: Annotated[int, Query(ge=120, le=2500)] = 1250,
    ) -> CommoditySeries:
        """Price series with MA20/MA60 and a trend summary for one commodity."""
        from cnequity.query.commodity import commodity_series
        from cnequity.query.reader import ReaderError

        view = _view(request)
        if not symbol.strip():
            raise HTTPException(422, _("symbol is required"))
        try:
            result = commodity_series(view.config, symbol.strip(), days=days)
        except ReaderError as exc:
            raise HTTPException(422, str(exc)) from exc
        return CommoditySeries(**result)
