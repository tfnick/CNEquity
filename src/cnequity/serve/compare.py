"""HTTP for the stock-compare page: symbol search and financial-metric series.

Read-only: these routes answer from the lake through the same ``load()`` /
``load_financial_metrics()`` paths a researcher uses, and never write.
"""

from __future__ import annotations

from datetime import date
from typing import Annotated, Any

import polars as pl
from fastapi import FastAPI, HTTPException, Query, Request
from pydantic import BaseModel, Field

from cnequity.i18n import _

_MAX_SYMBOLS = 10
_MAX_METRICS = 20
_BASISES = ("cumulative", "single", "half", "year")
_PIT_MODES = ("best_effort", "strict")


def _view(request: Request):
    view = request.app.state.view
    if view is None:
        raise HTTPException(409, _("Not configured yet"))
    return view


class Instrument(BaseModel):
    symbol: str
    name: str
    exchange: str | None = None
    asset_type: str | None = None
    list_date: date | None = None
    delist_date: date | None = None


class SearchResult(BaseModel):
    symbols: list[Instrument]


class MetricInfo(BaseModel):
    code: str
    label: str
    unit: str
    kind: str


class MetricCatalog(BaseModel):
    metrics: list[MetricInfo]


class FinancialMetricsPage(BaseModel):
    basis: str
    as_of: date
    rows: list[dict[str, Any]] = Field(description="One row per (symbol, period, metric).")


def install_compare_routes(app: FastAPI) -> None:
    @app.get("/api/instruments/search", response_model=SearchResult)
    def instruments_search(
        request: Request,
        q: str,
        limit: Annotated[int, Query(ge=1, le=50)] = 20,
    ) -> SearchResult:
        """Name fragment or code prefix to a lake symbol; delisted names last."""
        from cnequity.query.reader import ReaderError, load

        text = q.strip()
        if not text:
            raise HTTPException(422, _("q must be a non-empty name fragment or code"))
        view = _view(request)
        try:
            frame = load("instruments", config=view.config)
        except ReaderError as exc:
            raise HTTPException(422, str(exc)) from exc
        code = text.split(".")[0].upper()
        matched = frame.filter(
            pl.col("symbol").str.to_uppercase().str.starts_with(code)
            | pl.col("name").fill_null("").str.contains(text, literal=True)
        )
        if "delist_date" in matched.columns:
            matched = matched.sort(pl.col("delist_date").is_not_null())
        columns = [c for c in ("symbol", "name", "exchange", "asset_type", "list_date", "delist_date") if c in matched.columns]
        return SearchResult(symbols=[Instrument(**row) for row in matched.head(limit).select(columns).to_dicts()])

    @app.get("/api/financial-metrics/metrics", response_model=MetricCatalog)
    def financial_metrics_catalog(request: Request) -> MetricCatalog:
        """The curated metric catalog the compare-page dropdown renders."""
        from cnequity.query.financial_metrics import list_metrics

        _view(request)
        return MetricCatalog(metrics=[MetricInfo(**row) for row in list_metrics()])

    @app.get("/api/financial-metrics", response_model=FinancialMetricsPage)
    def financial_metrics(
        request: Request,
        symbols: str,
        metrics: str,
        basis: str = "cumulative",
        start: str | None = None,
        end: str | None = None,
        as_of: date | None = None,
        pit_mode: str = "best_effort",
    ) -> FinancialMetricsPage:
        """A financial-metric comparison series: value, yoy and qoq per period.

        ``symbols`` and ``metrics`` are comma-separated. The response is the
        long table from :func:`load_financial_metrics`, which the page pivots
        into a per-metric comparison table.
        """
        from cnequity.query.financial_metrics import load_financial_metrics
        from cnequity.query.reader import ReaderError

        if basis not in _BASISES:
            raise HTTPException(422, _("basis must be one of {bases}").format(bases=", ".join(_BASISES)))
        if pit_mode not in _PIT_MODES:
            raise HTTPException(422, _("pit_mode must be one of {modes}").format(modes=", ".join(_PIT_MODES)))
        symbol_list = [s.strip() for s in symbols.split(",") if s.strip()]
        metric_list = [m.strip() for m in metrics.split(",") if m.strip()]
        if not symbol_list:
            raise HTTPException(422, _("symbols is required"))
        if not metric_list:
            raise HTTPException(422, _("metrics is required"))
        if len(symbol_list) > _MAX_SYMBOLS:
            raise HTTPException(422, _("at most {n} symbols").format(n=_MAX_SYMBOLS))
        if len(metric_list) > _MAX_METRICS:
            raise HTTPException(422, _("at most {n} metrics").format(n=_MAX_METRICS))

        view = _view(request)
        try:
            frame = load_financial_metrics(
                metrics=metric_list,
                symbols=symbol_list,
                basis=basis,
                start=start,
                end=end,
                as_of=as_of,
                pit_mode=pit_mode,
                config=view.config,
            )
        except (ValueError, ReaderError) as exc:
            raise HTTPException(422, str(exc)) from exc
        return FinancialMetricsPage(
            basis=basis,
            as_of=as_of or date.today(),
            rows=frame.to_dicts(),
        )
