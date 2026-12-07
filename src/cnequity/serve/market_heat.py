"""HTTP for the market-heat page. Read-only: one computed summary endpoint."""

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


class MarketHeat(BaseModel):
    as_of: str | None = None
    temperature: float | None = None
    level: str | None = None
    stock_ratio: float | None = None
    cash_ratio: float | None = None
    series: dict = {}
    note: str | None = None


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
