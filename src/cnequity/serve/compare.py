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

#: cninfo periodic-report titles per quarter (``2025Q4`` → ``2025年年度报告``).
_REPORT_TITLE = {1: "第一季度报告", 2: "半年度报告", 3: "第三季度报告", 4: "年度报告"}
#: cninfo announcement PDFs are stored as ``finalpage/...`` relative to this host.
_PDF_ROOT = "https://static.cninfo.com.cn/"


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


class ReportPdf(BaseModel):
    url: str
    title: str | None = None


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

    @app.get("/api/financial-metrics/search", response_model=MetricCatalog)
    def financial_metrics_search(
        request: Request,
        q: str,
        limit: Annotated[int, Query(ge=1, le=50)] = 20,
    ) -> MetricCatalog:
        """Metrics matching a code fragment or Chinese label."""
        from cnequity.query.financial_metrics import search_metrics

        _view(request)
        return MetricCatalog(metrics=[MetricInfo(**row) for row in search_metrics(q, limit=limit)])

    @app.get("/api/reports/pdf", response_model=ReportPdf)
    def report_pdf(request: Request, symbol: str, report_period: str) -> ReportPdf:
        """The cninfo PDF URL for a symbol's periodic report (``2025Q4`` → 年报)."""
        from cnequity.query.reader import ReaderError, load

        view = _view(request)
        if len(report_period) != 6 or report_period[4] != "Q" or report_period[5] not in "1234":
            raise HTTPException(422, _("report_period must look like 2025Q4"))
        quarter = int(report_period[5])
        pattern = f"{report_period[:4]}年{_REPORT_TITLE[quarter]}"
        try:
            frame = load("announcement_index", symbols=[symbol], as_of=date.today(), config=view.config)
        except ReaderError as exc:
            raise HTTPException(422, str(exc)) from exc
        hit = frame.filter(pl.col("title") == pattern).sort("announce_date", descending=True).head(1)
        if hit.is_empty():
            hit = (
                frame.filter(
                    pl.col("title").str.contains(pattern)
                    & ~pl.col("title").str.contains("摘要")
                    & ~pl.col("title").str.contains("修订")
                    & ~pl.col("title").str.contains("英文")
                    & ~pl.col("title").str.contains("全文")
                )
                .sort("announce_date", descending=True)
                .head(1)
            )
        if hit.is_empty():
            raise HTTPException(
                404, _("no {period} report for {symbol}").format(period=report_period, symbol=symbol)
            )
        row = hit.row(0, named=True)
        rel = str(row["url"] or "")
        url = rel if rel.startswith("http") else f"{_PDF_ROOT}{rel}"
        return ReportPdf(url=url, title=row["title"])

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
