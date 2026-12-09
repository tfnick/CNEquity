"""Financial metric time series: cumulative / interval values with yoy and qoq.

``load_financial_metrics`` turns the long ``financial_statement_items`` table
into an analytic series, one row per ``(symbol, report_period, metric, basis)``
with ``value``, ``yoy`` and ``qoq`` attached. It is a query-time computation,
never a stored dataset: the figure for a period depends on the point-in-time
``as_of`` cutoff (a restatement changes it), so a static derived table would
either lie or need its own versioning.

Metrics resolve against the item dictionary (``domain/financial_items``) and
fall into four kinds, which decide how the ``basis`` is applied:

* ``duration`` (income / cashflow / indicator) — stored as year-to-date
  cumulative. ``cumulative`` returns the stored value; ``single``/``half``/
  ``year`` difference consecutive cumulative values (see ``_dur_value``).
* ``instant`` (balance sheet) — a point-in-time snapshot with no interval
  meaning: ``basis`` does not change the value (always the period-end balance),
  but the emitted periods still follow the basis, so ``half`` returns the
  Q2/Q4 period-end balances and ``year`` the Q4 one. ``yoy`` compares against
  the same period last year, ``qoq`` against the previous period of that basis.
* ``ratio`` (derived, e.g. ``gross_margin``, ``debt_to_assets``) — computed
  from constituent items, each taken at its own kind's basis: flow constituents
  are diffed for interval bases (single-quarter margin), while instant
  constituents stay period-end values (a balance ratio).
* ``turnover`` (period efficiency, e.g. ``roe``, ``total_asset_turnover``) —
  a duration flow over a balance averaged across the period, ``(start + end)
  / 2``. Turnover rates annualize the partial-period flow to a full year;
  ``周转天数`` inverts it into a 365-day holding period.

Year-over-year / quarter-over-quarter:
* amount metrics (unit ``yuan`` / ``yuan_per_share``): ``v / prev - 1`` (growth).
* ratio metrics (unit ``percent``): ``v - prev`` (percentage points), so a
  margin widening from 20% to 25% reads ``+5``, not ``+25%``.

The module reads only through :func:`cnequity.query.reader.load`, so it never
writes and cannot affect ingestion, backfill or the daily incremental.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import date

import polars as pl

from cnequity.domain.financial_items import BY_KEY

BASISES = ("cumulative", "single", "half", "year")

#: Quarter shift used for 环比 (qoq): the width of the basis's interval.
_QOQ_SHIFT = {"cumulative": 1, "single": 1, "half": 2, "year": 4}

_SCHEMA = {
    "symbol": pl.Utf8,
    "report_period": pl.Utf8,
    "metric": pl.Utf8,
    "basis": pl.Utf8,
    "value": pl.Float64,
    "yoy": pl.Float64,
    "qoq": pl.Float64,
    "unit": pl.Utf8,
    "label": pl.Utf8,
}


@dataclass(frozen=True)
class DerivedRatio:
    """A ratio computed from other items, each taken at its own kind's basis.

    Constituents may be ``duration`` (diffed for interval bases) or ``instant``
    (always the period-end value). Output periods still follow the basis.
    """

    label: str
    needs: tuple[tuple[str, str], ...]
    compute: Callable[..., pl.Expr]
    unit: str = "percent"
# 简单比率 指标
# ---------------------
# 定义衍生比率型指标的地方，引擎会根据这个定义自动计算：debt_to_assets yoy qoq
# 口径提醒：金额类 value 单位是元（下表换算成亿元），同比/环比是增速%；比率类（毛利率、资产负债率）value 是小数（下表乘 100 为 %），同比/环比是百分点差(pp)
# 关于经营性现金流的重要提醒：单季经营现金流呈现明显的季节性（Q1/Q2 通常为负、Q3/Q4 转正），会频繁穿越零点。此时 同比/环比 的「增速%」口径在数学上是对的（v/prev−1），但经济含义会失真（如 −129%、+876% 这种极端值）。看现金流请以绝对值（亿）为主，同比/环比仅作参考。
def _safe_ratio(numerator: pl.Expr, denominator: pl.Expr) -> pl.Expr:
    """``numerator / denominator``, null where the denominator is null or zero."""
    return (
        pl.when(denominator.is_null() | (denominator == 0))
        .then(None)
        .otherwise(numerator / denominator)
    )


DERIVED_RATIOS: dict[str, DerivedRatio] = {
    # 盈利能力
    "gross_margin": DerivedRatio(
        label="销售毛利率",
        needs=(("income", "revenue"), ("income", "operating_cost")),
        compute=lambda rev, cost: _safe_ratio(rev - cost, rev),
    ),
    "net_margin": DerivedRatio(
        label="营业净利率",
        needs=(("income", "netprofit"), ("income", "revenue")),
        compute=lambda net, rev: _safe_ratio(net, rev),
    ),
    # 费用率
    "sale_expense_ratio": DerivedRatio(
        label="销售费用率",
        needs=(("income", "sale_expense"), ("income", "revenue")),
        compute=lambda sale, rev: _safe_ratio(sale, rev),
    ),
    "manage_expense_ratio": DerivedRatio(
        label="管理费用率",
        needs=(("income", "manage_expense"), ("income", "revenue")),
        compute=lambda manage, rev: _safe_ratio(manage, rev),
    ),
    "finance_expense_ratio": DerivedRatio(
        label="财务费用率",
        needs=(("income", "finance_expense"), ("income", "revenue")),
        compute=lambda finance, rev: _safe_ratio(finance, rev),
    ),
    "period_expense_ratio": DerivedRatio(
        label="期间费用率",
        needs=(
            ("income", "sale_expense"),
            ("income", "manage_expense"),
            ("income", "finance_expense"),
            ("income", "revenue"),
        ),
        compute=lambda sale, manage, finance, rev: _safe_ratio(sale + manage + finance, rev),
    ),
    # 偿债能力
    "cash_ratio": DerivedRatio(
        label="现金比率",
        needs=(("balance", "monetary_funds"), ("balance", "total_current_liab")),
        compute=lambda cash, curr_liab: _safe_ratio(cash, curr_liab),
    ),
    "equity_multiplier": DerivedRatio(
        label="权益乘数",
        needs=(("balance", "total_assets"), ("balance", "total_equity")),
        compute=lambda assets, equity: _safe_ratio(assets, equity),
        unit="multiple",
    ),
    "debt_to_assets": DerivedRatio(
        label="资产负债率",
        needs=(("balance", "total_liabilities"), ("balance", "total_assets")),
        compute=lambda liabilities, assets: _safe_ratio(liabilities, assets),
    ),
    "cash_short_debt_ratio": DerivedRatio(
        label="现金短债比",
        needs=(
            ("balance", "monetary_funds"),
            ("balance", "short_loan"),
            ("balance", "noncurrent_liab_1year"),
        ),
        compute=lambda cash, short, one_year: _safe_ratio(
            cash, short.fill_null(0) + one_year.fill_null(0)
        ),
        unit="multiple",
    ),
}

#: 派生金额类指标（多科目合计），单位元。复用 DerivedRatio 的结构，但 kind 记为
#: "amount"，使同比/环比按金额类增速(%)计算（而非比率类的差值 pp）。
DERIVED_AMOUNTS: dict[str, DerivedRatio] = {
    "interest_bearing_debt": DerivedRatio(
        label="有息负债",
        needs=(
            ("balance", "short_loan"),
            ("balance", "noncurrent_liab_1year"),
            ("balance", "long_loan"),
            ("balance", "bond_payable"),
        ),
        compute=lambda short, one_year, long, bond: (
            short.fill_null(0)
            + one_year.fill_null(0)
            + long.fill_null(0)
            + bond.fill_null(0)
        ),
        unit="yuan",
    ),
}


@dataclass(frozen=True)
class Turnover:
    """A period-efficiency ratio: (annualized) flow over an average balance.

    ``flow`` is a duration item taken at the requested basis; ``balance`` is an
    instant item averaged over the period — ``(start + end) / 2``, where the
    start is the balance one interval before the period end. ``annualize``
    scales a partial-period flow to a full year (turnover rates); ``days``
    inverts the ratio into a 365-day holding period (周转天数).
    """

    label: str
    flow: tuple[str, str]
    balance: tuple[str, str]
    annualize: bool
    days: bool
    unit: str

# 期间效率型 指标
# ------------------
# 平均余额：_add_average_balances 通过自连接取「期初余额」（按 basis 决定回退季度数：cumulative=年初即去年Q4、single=上季、half=2季前、year=4季前），得 (期初+期末)/2。
# • 年化：_annualize_factor（cumulative=4/已过季数、single=×4、half=×2、year=×1）。
# • 值：周转率 = 年化流量 / 平均余额；周转天数 = 365 / 周转率；ROE 不年化。
TURNOVERS: dict[str, Turnover] = {
    "roe": Turnover(
        label="净资产收益率(平均)",
        flow=("income", "net_profit"),
        balance=("balance", "total_parent_equity"),
        annualize=False,
        days=False,
        unit="percent",
    ),
    "total_asset_turnover": Turnover(
        label="总资产周转率",
        flow=("income", "revenue"),
        balance=("balance", "total_assets"),
        annualize=True,
        days=False,
        unit="times",
    ),
    "accounts_receivable_turnover_days": Turnover(
        label="应收账款周转天数",
        flow=("income", "revenue"),
        balance=("balance", "accounts_receivable"),
        annualize=True,
        days=True,
        unit="days",
    ),
    "inventory_turnover_days": Turnover(
        label="存货周转天数",
        flow=("income", "operating_cost"),
        balance=("balance", "inventory"),
        annualize=True,
        days=True,
        unit="days",
    ),
}


@dataclass(frozen=True)
class _Metric:
    code: str
    label: str
    unit: str
    kind: str  # "duration" | "instant" | "ratio" | "turnover"
    items: tuple[tuple[str, str], ...]
    compute: Callable[..., pl.Expr] | None = None
    turnover: Turnover | None = None


def _item_key(code: str) -> tuple[str, str]:
    """Resolve an item code to ``(statement_type, item_code)``.

    A bare ``item_code`` must be unique across statement types; ``netprofit``,
    ``finance_expense`` and ``minority_interest`` appear in both income and
    cashflow, so those need the ``statement_type:item_code`` form.
    """
    if ":" in code:
        statement_type, item_code = code.split(":", 1)
        key = (statement_type, item_code)
        if key not in BY_KEY:
            raise ValueError(f"unknown financial item {code!r}")
        return key
    matches = [key for key in BY_KEY if key[1] == code]
    if not matches:
        raise ValueError(f"unknown financial item {code!r}")
    if len(matches) > 1:
        options = ", ".join(f"{s}:{i}" for s, i in matches)
        raise ValueError(f"item_code {code!r} is ambiguous; use one of: {options}")
    return matches[0]


def _resolve_metric(code: str) -> _Metric:
    ratio = DERIVED_RATIOS.get(code)
    if ratio is not None:
        return _Metric(code, ratio.label, ratio.unit, "ratio", ratio.needs, ratio.compute)
    amount = DERIVED_AMOUNTS.get(code)
    if amount is not None:
        return _Metric(code, amount.label, amount.unit, "amount", amount.needs, amount.compute)
    turnover = TURNOVERS.get(code)
    if turnover is not None:
        return _Metric(
            code,
            turnover.label,
            turnover.unit,
            "turnover",
            (turnover.flow, turnover.balance),
            turnover=turnover,
        )
    key = _item_key(code)
    item = BY_KEY[key]
    return _Metric(code, item.name_zh, item.unit, item.kind, (key,))


#: Unambiguous item codes surfaced in the compare-page dropdown, beside the
#: derived ratios and turnover metrics. Kept small so the picker stays readable.
CURATED_ITEM_CODES = (
    "revenue",
    "operating_cost",
    "net_profit",
    "income:netprofit",
    "total_assets",
    "total_liabilities",
    "total_equity",
    "total_parent_equity",
    "contract_liab",
    "cip",
    "inventory",
    "fixed_assets",
    "goodwill",
    "accounts_receivable",
    "monetary_funds",
    "total_current_liab",
    "net_cash_operate",
    "sale_expense",
    "manage_expense",
    "income:finance_expense",
)


def list_metrics() -> list[dict]:
    """Curated metric catalog for UI dropdowns: ``{code, label, unit, kind}``.

    Derived ratios and turnover/period-efficiency metrics come straight from the
    registries; a hand-picked item subset follows. ``kind`` is ``duration``,
    ``instant``, ``ratio`` or ``turnover`` so a UI can group the picker and
    format ``value``/``yoy``/``qoq`` by unit.
    """
    out: list[dict] = []
    for code, ratio in DERIVED_RATIOS.items():
        out.append({"code": code, "label": ratio.label, "unit": ratio.unit, "kind": "ratio"})
    for code, amount in DERIVED_AMOUNTS.items():
        out.append({"code": code, "label": amount.label, "unit": amount.unit, "kind": "amount"})
    for code, turnover in TURNOVERS.items():
        out.append(
            {"code": code, "label": turnover.label, "unit": turnover.unit, "kind": "turnover"}
        )
    for code in CURATED_ITEM_CODES:
        item = BY_KEY[_item_key(code)]
        out.append({"code": code, "label": item.name_zh, "unit": item.unit, "kind": item.kind})
    return out


def search_metrics(query: str, *, limit: int = 20) -> list[dict]:
    """Metrics whose code or Chinese label matches *query* (case-insensitive).

    Searches the derived ratios, turnover metrics and the full item dictionary.
    A bare ``item_code`` is returned when unambiguous, else the
    ``statement_type:item_code`` form (``netprofit`` → ``income:netprofit``).
    """
    q = query.strip().lower()
    if not q:
        return []
    counts: dict[str, int] = {}
    for _, item_code in BY_KEY:
        counts[item_code] = counts.get(item_code, 0) + 1
    out: list[dict] = []
    seen: set[str] = set()

    def add(code: str, label: str, unit: str, kind: str) -> None:
        if code in seen:
            return
        seen.add(code)
        out.append({"code": code, "label": label, "unit": unit, "kind": kind})

    for code, ratio in DERIVED_RATIOS.items():
        if q in code.lower() or q in ratio.label:
            add(code, ratio.label, ratio.unit, "ratio")
    for code, amount in DERIVED_AMOUNTS.items():
        if q in code.lower() or q in amount.label:
            add(code, amount.label, amount.unit, "amount")
    for code, turnover in TURNOVERS.items():
        if q in code.lower() or q in turnover.label:
            add(code, turnover.label, turnover.unit, "turnover")
    for (statement_type, item_code), item in BY_KEY.items():
        if q in item_code.lower() or q in item.name_zh:
            code = item_code if counts[item_code] == 1 else f"{statement_type}:{item_code}"
            add(code, item.name_zh, item.unit, item.kind)
    return out[:limit]


def quarter_index(period: str) -> int:
    """``"2023Q2"`` → ``2023 * 4 + 2`` (1-based quarter)."""
    return int(period[:4]) * 4 + int(period[5])


def shift_period(period: str, k: int) -> str:
    """``period`` shifted by ``k`` quarters (``k=-4`` is the year-ago period)."""
    idx = (int(period[:4]) * 4 + (int(period[5]) - 1)) + k
    return f"{idx // 4}Q{idx % 4 + 1}"


def _parse_period(value, *, start_side: bool) -> str | None:
    """Normalise a start/end bound to a ``"YYYYQn"`` label, or None for open."""
    if value is None:
        return None
    if isinstance(value, date):
        s = value.isoformat()
    else:
        s = str(value).strip()
    if len(s) == 4 and s.isdigit():
        return f"{s}Q1" if start_side else f"{s}Q4"
    if len(s) == 6 and s[4] == "Q" and s[:4].isdigit() and s[5].isdigit():
        return s
    day = date.fromisoformat(s[:10])
    quarter = (day.month - 1) // 3 + 1
    return f"{day.year}Q{quarter}"


def _period_to_date(period: str, *, end: bool) -> date:
    """A calendar date inside ``period``'s quarter, for the reader's date filter."""
    year, quarter = int(period[:4]), int(period[5])
    if end:
        return date(year, quarter * 3, 1)
    return date(year, (quarter - 1) * 3 + 1, 1)


def _as_list(value) -> list[str] | None:
    if value is None:
        return None
    if isinstance(value, str):
        return [value]
    return list(value)


def _col(key: tuple[str, str]) -> str:
    return f"{key[0]}:{key[1]}"


def _lag_guarded(name: str, n: int) -> pl.Expr:
    """``name`` shifted by ``n`` rows, null when that is not exactly ``n`` quarters back."""
    prev_qi = pl.col("_qi").shift(n).over("symbol")
    return (
        pl.when((pl.col("_qi") - prev_qi) == n)
        .then(pl.col(name).shift(n).over("symbol"))
        .otherwise(None)
    )


def _dur_value(column: str, basis: str) -> pl.Expr:
    """The interval value of a duration item at each report period."""
    if basis == "cumulative":
        return pl.col(column)
    if basis == "single":
        return (
            pl.when(pl.col("_quarter") == 1)
            .then(pl.col(column))
            .otherwise(pl.col(column) - _lag_guarded(column, 1))
        )
    if basis == "half":
        return (
            pl.when(pl.col("_quarter") == 2)
            .then(pl.col(column))
            .otherwise(pl.col(column) - _lag_guarded(column, 2))
        )
    # year: the Q4 cumulative value is the full year.
    return pl.col(column)


def _annualize_factor(basis: str) -> pl.Expr:
    """Scale a partial-period flow to a full year."""
    if basis == "cumulative":
        return 4.0 / pl.col("_quarter")
    if basis == "single":
        return pl.lit(4.0)
    if basis == "half":
        return pl.lit(2.0)
    return pl.lit(1.0)  # year


def _start_lag_expr(basis: str) -> pl.Expr:
    """Quarters back to the balance at the start of the period."""
    if basis == "cumulative":
        return pl.col("_quarter")  # the prior year's Q4
    if basis == "single":
        return pl.lit(1)
    if basis == "half":
        return pl.lit(2)
    return pl.lit(4)  # year


def _avg_col(key: tuple[str, str]) -> str:
    return f"_avg_{_col(key)}"


def _add_average_balances(
    wide: pl.DataFrame, balance_keys: list[tuple[str, str]], basis: str
) -> pl.DataFrame:
    """Add ``_avg_<item>`` columns: ``(start_balance + end_balance) / 2``.

    The start balance is the period-end balance ``k`` quarters earlier, where
    ``k`` is the basis interval width (for ``cumulative`` the prior year's Q4,
    so it varies with the quarter). A missing start period leaves the average
    null rather than guessing.
    """
    if not balance_keys:
        return wide
    wide = wide.with_columns((pl.col("_qi") - 1).alias("_qi0"))
    wide = wide.with_columns(
        (pl.col("_qi0") - _start_lag_expr(basis)).cast(pl.Int32).alias("_start_qi0")
    )
    for key in balance_keys:
        column = _col(key)
        balances = wide.select("symbol", "_qi0", pl.col(column).alias("_start_balance"))
        wide = (
            wide.join(
                balances,
                left_on=["symbol", "_start_qi0"],
                right_on=["symbol", "_qi0"],
                how="left",
            )
            .with_columns(
                ((pl.col(column) + pl.col("_start_balance")) / 2.0).alias(_avg_col(key))
            )
            .drop("_start_balance")
        )
    return wide


def _turnover_value(turnover: Turnover, basis: str) -> pl.Expr:
    flow = _dur_value(_col(turnover.flow), basis)
    if turnover.annualize:
        flow = flow * _annualize_factor(basis)
    average = pl.col(_avg_col(turnover.balance))
    if turnover.days:
        # 365 / (flow / average) = 365 * average / flow; a zero flow is undefined.
        return pl.when(flow.is_null() | (flow == 0)).then(None).otherwise(365.0 * average / flow)
    return _safe_ratio(flow, average)


def _value_expr(metric: _Metric, basis: str) -> pl.Expr:
    if metric.kind == "instant":
        return pl.col(_col(metric.items[0]))
    if metric.kind == "duration":
        return _dur_value(_col(metric.items[0]), basis)
    if metric.kind == "turnover":
        return _turnover_value(metric.turnover, basis)
    # ratio: each constituent is taken at its own kind's basis, so a balance
    # ratio uses period-end values while a flow ratio diffs first.
    exprs = [
        pl.col(_col(key)) if BY_KEY[key].kind == "instant" else _dur_value(_col(key), basis)
        for key in metric.items
    ]
    return metric.compute(*exprs)


def _growth(value: pl.Expr, prev: pl.Expr) -> pl.Expr:
    return pl.when(prev.is_null() | (prev == 0)).then(None).otherwise((value - prev) / prev)


def _compare(value: pl.Expr, prev: pl.Expr, *, is_ratio: bool) -> pl.Expr:
    if is_ratio:
        return value - prev
    return _growth(value, prev)


def _output_mask(basis: str) -> pl.Expr:
    """Which report periods a basis emits, applied uniformly to every metric."""
    if basis == "half":
        return pl.col("_quarter").is_in([2, 4])
    if basis == "year":
        return pl.col("_quarter") == 4
    return pl.lit(True)


def _empty_result() -> pl.DataFrame:
    return pl.DataFrame(schema=_SCHEMA)


def _to_wide(df: pl.DataFrame, keys: list[tuple[str, str]]) -> pl.DataFrame:
    columns = [_col(key) for key in keys]
    wide = (
        df.with_columns(
            pl.concat_str([pl.col("statement_type"), pl.lit(":"), pl.col("item_code")]).alias(
                "_key"
            )
        )
        .select("symbol", "report_period", "_key", "item_value")
        .unique(subset=["symbol", "report_period", "_key"], keep="last")
        .pivot(
            on="_key",
            index=["symbol", "report_period"],
            values="item_value",
            aggregate_function="first",
        )
    )
    missing = [column for column in columns if column not in wide.columns]
    if missing:
        wide = wide.with_columns(pl.lit(None, dtype=pl.Float64).alias(c) for c in missing)
    return wide.with_columns(
        (
            pl.col("report_period").str.slice(0, 4).cast(pl.Int32) * 4
            + pl.col("report_period").str.slice(5, 1).cast(pl.Int32)
        ).alias("_qi"),
        pl.col("report_period").str.slice(5, 1).cast(pl.Int32).alias("_quarter"),
    ).sort(["symbol", "_qi"])


def _compute(wide: pl.DataFrame, metrics: list[_Metric], basis: str) -> pl.DataFrame:
    parts: list[pl.DataFrame] = []
    for metric in metrics:
        is_ratio = metric.kind in ("ratio", "turnover")
        qoq_shift = _QOQ_SHIFT[basis]
        value = _value_expr(metric, basis)
        sub = wide.with_columns(value.alias("_v"))
        sub = sub.with_columns(
            _compare(pl.col("_v"), _lag_guarded("_v", 4), is_ratio=is_ratio).alias("_yoy"),
            _compare(pl.col("_v"), _lag_guarded("_v", qoq_shift), is_ratio=is_ratio).alias("_qoq"),
        )
        parts.append(
            sub.filter(_output_mask(basis))
            .select(
                "symbol",
                "report_period",
                pl.lit(metric.code).alias("metric"),
                pl.lit(basis).alias("basis"),
                pl.col("_v").alias("value"),
                pl.col("_yoy").alias("yoy"),
                pl.col("_qoq").alias("qoq"),
                pl.lit(metric.unit).alias("unit"),
                pl.lit(metric.label).alias("label"),
            )
            .cast(_SCHEMA)
        )
    if not parts:
        return _empty_result()
    return pl.concat(parts, how="vertical_relaxed").sort(
        ["symbol", "metric", "basis", "report_period"]
    )


def load_financial_metrics(
    metrics: list[str] | None = None,
    symbols: list[str] | None = None,
    *,
    basis: str = "cumulative",
    start: str | date | None = None,
    end: str | date | None = None,
    as_of: str | date | None = None,
    pit_mode: str = "best_effort",
    config=None,
    data_root=None,
) -> pl.DataFrame:
    """A long table of metric values with yoy and qoq per report period.

    Parameters
    ----------
    metrics:
        Metric codes. A bare ``item_code`` (``"revenue"``, ``"contract_liab"``,
        ``"cip"``), a ``statement_type:item_code`` for ambiguous codes, or a
        derived ratio name (``"gross_margin"``). Omit to query nothing — the
        caller must name at least one metric.
    symbols:
        ``['600519.SH', ...]``; ``None`` for every symbol in range.
    basis:
        ``cumulative`` (year-to-date), ``single`` (single quarter),
        ``half`` (H1=Q2, H2=Q4-Q2), or ``year`` (full year = Q4). Instant
        (balance-sheet) metrics ignore the interval and return every quarter's
        period-end value under every basis.
    start, end:
        Report-period window; each accepts ``"2020"``, ``"2020Q2"`` or a date.
        ``end=None`` means the latest period available. The read window is
        extended four quarters before ``start`` so the first year has a yoy base.
    as_of:
        Knowledge cutoff for the point-in-time read. Defaults to today: the
        latest known (restated) figure per period. Pass an earlier date for a
        historical view, and ``pit_mode="strict"`` to keep only what the lake
        held on that date.
    pit_mode:
        ``best_effort`` (default) or ``strict``.
    """
    from cnequity.query.reader import load, resolve_config

    if basis not in BASISES:
        raise ValueError(f"unsupported basis {basis!r}; use one of {', '.join(BASISES)}")
    if pit_mode not in ("best_effort", "strict"):
        raise ValueError(f"unsupported pit_mode {pit_mode!r}")

    resolved = [_resolve_metric(code) for code in (_as_list(metrics) or [])]
    if not resolved:
        raise ValueError("metrics is required: name at least one item_code or derived ratio")

    keys: list[tuple[str, str]] = []
    for metric in resolved:
        for key in metric.items:
            if key not in keys:
                keys.append(key)
    item_codes = list(dict.fromkeys(code for _, code in keys))

    start_period = _parse_period(start, start_side=True)
    end_period = _parse_period(end, start_side=False)
    fetch_start = shift_period(start_period, -4) if start_period else None

    if as_of is None:
        as_of_date = date.today()
    elif isinstance(as_of, date):
        as_of_date = as_of
    else:
        as_of_date = date.fromisoformat(str(as_of))

    cfg = resolve_config(config=config, data_root=data_root)
    df = load(
        "financial_statement_items",
        start=_period_to_date(fetch_start, end=False) if fetch_start else None,
        end=_period_to_date(end_period, end=True) if end_period else None,
        as_of=as_of_date,
        pit_mode=pit_mode,
        items=item_codes,
        symbols=_as_list(symbols),
        config=cfg,
    )
    if df.is_empty():
        return _empty_result()

    wide = _to_wide(df, keys)
    balance_keys = [m.turnover.balance for m in resolved if m.kind == "turnover"]
    wide = _add_average_balances(wide, balance_keys, basis)
    result = _compute(wide, resolved, basis)
    # Apply the caller's window only after yoy/qoq are computed, so the
    # four quarters fetched before `start` still serve as the yoy base.
    if start_period:
        result = result.filter(pl.col("report_period") >= start_period)
    if end_period:
        result = result.filter(pl.col("report_period") <= end_period)
    if result.is_empty():
        return _empty_result()
    return result
