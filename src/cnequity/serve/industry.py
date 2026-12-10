"""HTTP for industry-based symbol quick-pick.

Read-only: builds the EastMoney industry hierarchy (level 1/2/3) and member
lists from ``industry_members`` so the compare/valuation pages can offer
"click an industry, pick its constituents".
"""

from __future__ import annotations

from typing import Annotated, Any

import polars as pl
from fastapi import FastAPI, HTTPException, Query, Request
from pydantic import BaseModel, Field

from cnequity.i18n import _


def _view(request: Request):
    view = request.app.state.view
    if view is None:
        raise HTTPException(409, _("Not configured yet"))
    return view


class IndustryNode(BaseModel):
    code: str
    name: str
    level: int
    member_count: int
    children: list["IndustryNode"] = Field(default_factory=list)


IndustryNode.model_rebuild()


class IndustryTree(BaseModel):
    as_of: str | None = None
    levels: list[IndustryNode] = Field(default_factory=list)


class IndustryMember(BaseModel):
    symbol: str
    name: str | None = None
    market_cap: float | None = None


class IndustryMembers(BaseModel):
    as_of: str | None = None
    rows: list[IndustryMember] = Field(default_factory=list)


def _latest_eastmoney_members(config) -> pl.DataFrame:
    """The newest eastmoney industry snapshot, one row per symbol."""
    from cnequity.query.reader import load

    frame = load("industry_members", config=config)
    frame = frame.filter(pl.col("classification_system") == "eastmoney")
    if frame.is_empty():
        return frame
    latest = frame["as_of_date"].max()
    return frame.filter(pl.col("as_of_date") == latest)


def _build_tree(frame: pl.DataFrame) -> list[dict]:
    """Nest the flat (symbol → l1/l2/l3) snapshot into a three-level tree."""

    def level_agg(code_col: str, name_col: str) -> list[dict]:
        return (
            frame.filter(pl.col(code_col).is_not_null())
            .group_by([code_col, name_col])
            .agg(pl.col("symbol").n_unique().alias("member_count"))
            .rename({code_col: "code", name_col: "name"})
            .sort("code")
            .to_dicts()
        )

    l1 = level_agg("l1_code", "l1_name")
    l2 = level_agg("l2_code", "l2_name")
    l3 = level_agg("l3_code", "l3_name")

    l2_parent = {
        r["l2_code"]: r["l1_code"]
        for r in frame.filter(pl.col("l2_code").is_not_null())
        .group_by("l2_code")
        .agg(pl.col("l1_code").first().alias("l1_code"))
        .to_dicts()
    }
    l3_parent = {
        r["l3_code"]: r["l2_code"]
        for r in frame.filter(pl.col("l3_code").is_not_null())
        .group_by("l3_code")
        .agg(pl.col("l2_code").first().alias("l2_code"))
        .to_dicts()
    }

    l2_nodes: dict[str, dict] = {}
    l2_by_parent: dict[str, list[dict]] = {}
    for r in l2:
        node = {"code": r["code"], "name": r["name"], "level": 2, "member_count": r["member_count"], "children": []}
        l2_nodes[r["code"]] = node
        l2_by_parent.setdefault(l2_parent.get(r["code"]), []).append(node)

    l3_by_parent: dict[str, list[dict]] = {}
    for r in l3:
        l3_by_parent.setdefault(l3_parent.get(r["code"]), []).append(
            {"code": r["code"], "name": r["name"], "level": 3, "member_count": r["member_count"], "children": []}
        )
    for code, node in l2_nodes.items():
        node["children"] = l3_by_parent.get(code, [])

    return [
        {
            "code": r["code"],
            "name": r["name"],
            "level": 1,
            "member_count": r["member_count"],
            "children": l2_by_parent.get(r["code"], []),
        }
        for r in l1
    ]


def _members_for(frame: pl.DataFrame, code: str, config) -> tuple[str | None, list[dict]]:
    """Member symbols for *code* at any level, with name and latest market cap."""
    from cnequity.query.reader import load

    members = (
        frame.filter(
            (pl.col("l1_code") == code) | (pl.col("l2_code") == code) | (pl.col("l3_code") == code)
        )
        .select("symbol")
        .unique()
    )
    as_of = str(frame["as_of_date"].max()) if not frame.is_empty() else None
    if members.is_empty():
        return as_of, []

    instruments = load("instruments", config=config)
    if "name" in instruments.columns:
        members = members.join(instruments.select("symbol", "name"), on="symbol", how="left")
    else:
        members = members.with_columns(pl.lit(None, dtype=pl.Utf8).alias("name"))

    valuation = load("valuation_metrics", symbols=list(members["symbol"]), config=config)
    if not valuation.is_empty() and "total_mv" in valuation.columns:
        latest = valuation["trade_date"].max()
        market_caps = valuation.filter(pl.col("trade_date") == latest).select(
            "symbol", pl.col("total_mv").alias("market_cap")
        )
        members = members.join(market_caps, on="symbol", how="left")
    else:
        members = members.with_columns(pl.lit(None, dtype=pl.Float64).alias("market_cap"))

    members = members.sort("market_cap", descending=True, nulls_last=True)
    return as_of, members.to_dicts()


def install_industry_routes(app: FastAPI) -> None:
    @app.get("/api/industries", response_model=IndustryTree)
    def industries(request: Request) -> IndustryTree:
        """The three-level industry hierarchy with per-node member counts."""
        from cnequity.query.reader import ReaderError

        view = _view(request)
        try:
            frame = _latest_eastmoney_members(view.config)
        except ReaderError as exc:
            raise HTTPException(422, str(exc)) from exc
        if frame.is_empty():
            return IndustryTree(as_of=None, levels=[])
        return IndustryTree(
            as_of=str(frame["as_of_date"].max()),
            levels=[IndustryNode(**n) for n in _build_tree(frame)],
        )

    @app.get("/api/industries/{code}/members", response_model=IndustryMembers)
    def industry_members(request: Request, code: str) -> IndustryMembers:
        """Constituents of an industry code, market-cap descending (nulls last)."""
        from cnequity.query.reader import ReaderError

        view = _view(request)
        try:
            frame = _latest_eastmoney_members(view.config)
            as_of, rows = _members_for(frame, code, view.config)
        except ReaderError as exc:
            raise HTTPException(422, str(exc)) from exc
        return IndustryMembers(as_of=as_of, rows=[IndustryMember(**r) for r in rows])
