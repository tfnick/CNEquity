"""HTTP for the financial-anomaly diagnosis page. Read-only."""

from __future__ import annotations

from datetime import date

from fastapi import FastAPI, HTTPException, Request
from pydantic import BaseModel

from cnequity.i18n import _


def _view(request: Request):
    view = request.app.state.view
    if view is None:
        raise HTTPException(409, _("Not configured yet"))
    return view


class Signal(BaseModel):
    id: str
    name: str
    level: str
    summary: str
    values: dict = {}
    dimension: str = ""


class Group(BaseModel):
    name: str
    abnormal: int
    note: str
    signals: list[str] = []


class Diagnosis(BaseModel):
    symbol: str
    name: str | None = None
    report_period: str | None = None
    risk_score: float | None = None
    risk_level: str | None = None
    signals: list[Signal] = []
    groups: list[Group] = []
    trends: dict = {}
    note: str | None = None


def install_fraud_diagnosis_routes(app: FastAPI) -> None:
    @app.get("/api/financial-diagnosis", response_model=Diagnosis)
    def financial_diagnosis(
        request: Request,
        symbol: str,
        peers: str | None = None,
        as_of: date | None = None,
    ) -> Diagnosis:
        """Financial-anomaly signals, a risk score and supporting trends."""
        from cnequity.query.fraud_diagnosis import diagnose
        from cnequity.query.reader import ReaderError, load

        view = _view(request)
        if not symbol.strip():
            raise HTTPException(422, _("symbol is required"))
        peer_list = [p.strip() for p in (peers or "").split(",") if p.strip()]
        try:
            result = diagnose(view.config, symbol.strip(), peers=peer_list, as_of=as_of)
        except ReaderError as exc:
            raise HTTPException(422, str(exc)) from exc

        if result.get("symbol"):
            try:
                inst = load("instruments", symbols=[symbol.strip()], config=view.config)
                if not inst.is_empty() and "name" in inst.columns:
                    result["name"] = inst["name"][0]
            except ReaderError:
                pass
        return Diagnosis(**result)
