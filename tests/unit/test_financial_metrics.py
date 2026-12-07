"""Query-time financial metric series: cumulative / interval + yoy + qoq."""

from datetime import date, datetime, timezone

import polars as pl
import pytest

from cnequity.config import Config
from cnequity.query.financial_metrics import (
    list_metrics,
    load_financial_metrics,
    quarter_index,
    shift_period,
)

FETCHED = datetime(2024, 1, 1, tzinfo=timezone.utc)
AS_OF = "2025-01-01"


def _rows() -> list[dict]:
    rows = []
    for year in (2021, 2022, 2023):
        for q in (1, 2, 3, 4):
            period = f"{year}Q{q}"
            growth = 1.1 ** (year - 2021)
            revenue = 100.0 * growth * q
            cost = revenue * 0.5
            contract = 50.0 * growth + (q - 1) * 5.0
            total_assets = 1000.0 * growth
            total_liabilities = 400.0 * growth
            net_profit = 10.0 * growth * q
            total_parent_equity = 800.0 * growth
            inventory = 200.0 * growth
            announce = date(year + 1, 4, 30)
            for statement_type, item_code, value in (
                ("income", "revenue", revenue),
                ("income", "operating_cost", cost),
                ("income", "net_profit", net_profit),
                ("balance", "contract_liab", contract),
                ("balance", "total_assets", total_assets),
                ("balance", "total_liabilities", total_liabilities),
                ("balance", "total_parent_equity", total_parent_equity),
                ("balance", "inventory", inventory),
            ):
                rows.append(
                    {
                        "symbol": "600519.SH",
                        "report_period": period,
                        "statement_type": statement_type,
                        "item_code": item_code,
                        "item_value": value,
                        "announce_date": announce,
                        "source": "eastmoney",
                        "data_version": "v1",
                        "fetched_at": FETCHED,
                    }
                )
    return rows


@pytest.fixture
def lake(tmp_path):
    root = tmp_path / "data"
    curated = root / "curated"
    frame = pl.DataFrame(_rows())
    for period in frame["report_period"].unique().to_list():
        part = curated / "financial_statement_items" / f"report_period={period}"
        part.mkdir(parents=True, exist_ok=True)
        frame.filter(pl.col("report_period") == period).write_parquet(part / "part-0.parquet")
    return Config(data_root=root)


def _load(lake, metric, *, basis="cumulative", start="2022", end="2022") -> pl.DataFrame:
    return load_financial_metrics(
        [metric],
        ["600519.SH"],
        basis=basis,
        start=start,
        end=end,
        as_of=AS_OF,
        config=lake,
    )


# --- period arithmetic -------------------------------------------------------


def test_shift_period_crosses_year_boundary():
    assert shift_period("2021Q1", -1) == "2020Q4"
    assert shift_period("2020Q4", 1) == "2021Q1"
    assert shift_period("2023Q2", -4) == "2022Q2"


def test_quarter_index():
    assert quarter_index("2023Q2") == 2023 * 4 + 2


# --- duration: cumulative ----------------------------------------------------


def test_cumulative_revenue_value_and_yoy(lake):
    df = _load(lake, "revenue")
    rows = df.sort("report_period")
    assert rows.height == 4
    assert rows["report_period"].to_list() == ["2022Q1", "2022Q2", "2022Q3", "2022Q4"]
    assert rows["value"].to_list() == [pytest.approx(v) for v in (110.0, 220.0, 330.0, 440.0)]
    # yoy is +10% against 2021's matching quarter.
    assert rows["yoy"].to_list() == [pytest.approx(0.1)] * 4


def test_cumulative_qoq_compares_previous_quarter_cumulative(lake):
    df = _load(lake, "revenue")
    q2 = df.filter(pl.col("report_period") == "2022Q2")
    assert q2["qoq"][0] == pytest.approx(220.0 / 110.0 - 1.0)


# --- duration: interval bases ------------------------------------------------


def test_single_revenue_differences_consecutive_cumulative(lake):
    df = _load(lake, "revenue", basis="single")
    rows = df.sort("report_period")
    # Q1 has no prior quarter, so single == Q1 cumulative; the rest are 110 each.
    assert rows["value"].to_list() == [pytest.approx(v) for v in (110.0, 110.0, 110.0, 110.0)]


def test_half_revenue_emits_q2_and_q4_only(lake):
    df = _load(lake, "revenue", basis="half")
    rows = df.sort("report_period")
    assert rows["report_period"].to_list() == ["2022Q2", "2022Q4"]
    # H1 = Q2 cumulative (220); H2 = Q4 - Q2 (440 - 220).
    assert rows["value"].to_list() == [pytest.approx(220.0), pytest.approx(220.0)]


def test_year_revenue_emits_q4_only(lake):
    df = _load(lake, "revenue", basis="year")
    assert df.height == 1
    assert df["report_period"][0] == "2022Q4"
    assert df["value"][0] == pytest.approx(440.0)


# --- derived ratio -----------------------------------------------------------


def test_gross_margin_is_derived_and_constant_at_fifty_percent(lake):
    for basis in ("cumulative", "single", "half", "year"):
        df = _load(lake, "gross_margin", basis=basis)
        assert df["value"].drop_nulls().to_list() == [pytest.approx(0.5)] * df.height
        assert df["unit"][0] == "percent"
        # Ratio yoy/qoq are percentage-point differences; a constant margin is 0.
        assert df["yoy"].drop_nulls().to_list() == [pytest.approx(0.0)] * (
            df["yoy"].drop_nulls().len()
        )


# --- derived ratio over instant constituents --------------------------------


def test_debt_to_assets_follows_half_period_filter(lake):
    df = _load(lake, "debt_to_assets", basis="half")
    rows = df.sort("report_period")
    # Balance-constituent ratio still follows the basis period filter: Q2/Q4 only.
    assert rows["report_period"].to_list() == ["2022Q2", "2022Q4"]
    assert rows["value"].to_list() == [pytest.approx(0.4), pytest.approx(0.4)]
    assert df["unit"][0] == "percent"
    # Ratio → yoy/qoq are percentage-point differences; a constant ratio is 0.
    assert rows["yoy"].drop_nulls().to_list() == [pytest.approx(0.0)] * 2


# --- turnover / period efficiency --------------------------------------------


def test_total_asset_turnover_annualizes_flow_and_averages_balance(lake):
    df = _load(lake, "total_asset_turnover", basis="single")
    q2 = df.filter(pl.col("report_period") == "2022Q2")
    # single revenue Q2 = 220 - 110 = 110; annualized ×4 = 440.
    # total_assets is flat within 2022 (1100), so average = 1100.
    assert q2["value"][0] == pytest.approx(440.0 / 1100.0)
    assert df["unit"][0] == "times"


def test_inventory_turnover_days_inverts_the_ratio(lake):
    df = _load(lake, "inventory_turnover_days", basis="single")
    q2 = df.filter(pl.col("report_period") == "2022Q2")
    # single operating_cost Q2 = 110 - 55 = 55; annualized ×4 = 220.
    # inventory flat within 2022 = 220, average = 220 → days = 365 * 220 / 220.
    assert q2["value"][0] == pytest.approx(365.0)
    assert df["unit"][0] == "days"


def test_roe_uses_average_parent_equity_not_period_end(lake):
    df = _load(lake, "roe", basis="single")
    q2 = df.filter(pl.col("report_period") == "2022Q2")
    # single net_profit Q2 = 22 - 11 = 11; average parent equity = 880.
    assert q2["value"][0] == pytest.approx(11.0 / 880.0)
    assert df["unit"][0] == "percent"


# --- instant (balance sheet) -------------------------------------------------


def test_instant_metric_follows_half_period_filter(lake):
    df = _load(lake, "contract_liab", basis="half")
    rows = df.sort("report_period")
    assert rows["report_period"].to_list() == ["2022Q2", "2022Q4"]
    # Period-end balances at the half-year ends: 60, 70.
    assert rows["value"].to_list() == [pytest.approx(60.0), pytest.approx(70.0)]
    # yoy vs the same period last year.
    assert rows["yoy"].to_list() == [
        pytest.approx(60.0 / 55.0 - 1.0),
        pytest.approx(70.0 / 65.0 - 1.0),
    ]
    # qoq vs the previous half's period-end balance (shift 2).
    assert rows["qoq"].to_list() == [
        pytest.approx(60.0 / 65.0 - 1.0),
        pytest.approx(70.0 / 60.0 - 1.0),
    ]


def test_instant_metric_follows_year_period_filter(lake):
    df = _load(lake, "contract_liab", basis="year")
    rows = df.sort("report_period")
    assert rows["report_period"].to_list() == ["2022Q4"]
    assert rows["value"].to_list() == [pytest.approx(70.0)]


# --- resolution errors -------------------------------------------------------


def test_ambiguous_item_code_is_rejected(lake):
    with pytest.raises(ValueError, match="ambiguous"):
        load_financial_metrics(["netprofit"], ["600519.SH"], as_of=AS_OF, config=lake)


def test_unknown_item_code_is_rejected(lake):
    with pytest.raises(ValueError, match="unknown financial item"):
        load_financial_metrics(["no_such_item"], ["600519.SH"], as_of=AS_OF, config=lake)


def test_metrics_is_required(lake):
    with pytest.raises(ValueError, match="metrics is required"):
        load_financial_metrics(None, ["600519.SH"], as_of=AS_OF, config=lake)


# --- metric catalog ----------------------------------------------------------


def test_list_metrics_catalog_is_well_formed():
    catalog = list_metrics()
    codes = [row["code"] for row in catalog]
    assert len(codes) == len(set(codes)), "duplicate metric codes"
    assert {"gross_margin", "roe", "debt_to_assets", "revenue", "contract_liab"} <= set(codes)
    for row in catalog:
        assert set(row) == {"code", "label", "unit", "kind"}
        assert row["kind"] in {"duration", "instant", "ratio", "turnover"}
    # Ambiguous items are disambiguated with a statement_type prefix.
    assert "income:netprofit" in codes
    assert "income:finance_expense" in codes
