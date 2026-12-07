"""Financial-anomaly diagnosis: red-flag signals, a risk score and evidence.

Reads ``financial_statement_items`` for one symbol (plus optional peer symbols
for relative signals) and runs a set of classic red-flag checks — 大存大贷,
cash-flow/profit divergence, receivable/inventory anomalies and so on. Output
is deliberately neutral: "异常信号 + 风险评分", never a fraud verdict.
"""

from __future__ import annotations

from datetime import date

import polars as pl

#: Item codes read for the signals. All are unambiguous across statement types.
_ITEMS = [
    "monetary_funds",
    "short_loan",
    "long_loan",
    "bond_payable",
    "noncurrent_liab_1year",
    "lease_liab",
    "total_assets",
    "total_equity",
    "fe_interest_income",
    "fe_interest_expense",
    "net_profit",
    "net_cash_operate",
    "revenue",
    "operating_cost",
    "accounts_receivable",
    "inventory",
    "goodwill",
    "total_other_rece",
    "prepayment",
    "sales_services",
]

_DEBT_PARTS = ("short_loan", "long_loan", "bond_payable", "noncurrent_liab_1year", "lease_liab")

#: Signal weights (sum 100). 判定系数: normal=0, watch=0.5, abnormal=1.0.
_WEIGHTS = {
    "big_deposit_loan": 15,
    "ocf_profit_divergence": 15,
    "receivable_growth": 10,
    "cash_collection": 10,
    "inventory_anomaly": 10,
    "gross_margin": 10,
    "fund_occupation": 10,
    "deposit_yield": 5,
    "finance_cost": 5,
    "goodwill_ratio": 5,
    "cf_reconciliation": 5,
}

#: Signal → dimension for cross-validation grouping.
_DIMENSIONS = {
    "big_deposit_loan": "存贷",
    "deposit_yield": "存贷",
    "finance_cost": "存贷",
    "ocf_profit_divergence": "利润现金流",
    "cf_reconciliation": "利润现金流",
    "cash_collection": "收入质量",
    "receivable_growth": "收入质量",
    "gross_margin": "收入质量",
    "inventory_anomaly": "资产质量",
    "goodwill_ratio": "资产质量",
    "fund_occupation": "资产质量",
}

_LEVELS = (
    (0, 20, "low"),
    (20, 40, "medium"),
    (40, 60, "medium_high"),
    (60, 101, "high"),
)


def _ratio(num, den):
    if num is None or den in (None, 0):
        return None
    return num / den


def _interest_debt(row) -> float:
    return sum(float(row.get(k) or 0.0) for k in _DEBT_PARTS)


def _shift(period: str, k: int) -> str:
    year, quarter = int(period[:4]), int(period[5])
    idx = year * 4 + (quarter - 1) + k
    return f"{idx // 4}Q{idx % 4 + 1}"


def _level(temperature: float) -> str:
    for lo, hi, code in _LEVELS:
        if lo <= temperature < hi:
            return code
    return "low"


def diagnose(config, symbol: str, *, peers: list[str] | None = None, as_of: date | None = None) -> dict:
    """Run the red-flag checks for *symbol* and return signals + score + trends."""
    from cnequity.query.reader import load

    symbols = [symbol] + [p for p in (peers or []) if p != symbol]
    as_of_date = as_of or date.today()

    df = load(
        "financial_statement_items",
        symbols=symbols,
        items=_ITEMS,
        as_of=as_of_date,
        pit_mode="best_effort",
        config=config,
    )
    if df.is_empty():
        return {"symbol": symbol, "name": None, "note": "no data"}

    wide = (
        df.select("symbol", "report_period", "item_code", "item_value")
        .unique(subset=["symbol", "report_period", "item_code"], keep="last")
        .pivot(
            on="item_code",
            index=["symbol", "report_period"],
            values="item_value",
            aggregate_function="first",
        )
        .sort(["symbol", "report_period"])
    )

    target = wide.filter(pl.col("symbol") == symbol)
    if target.is_empty():
        return {"symbol": symbol, "name": None, "note": "no data"}

    latest = target["report_period"].max()
    rows = {r["report_period"]: r for r in target.to_dicts()}
    cur = rows[latest]
    prev = rows.get(_shift(latest, -1))
    prev_year = rows.get(_shift(latest, -4))

    # --- metrics -------------------------------------------------------------
    monetary = cur.get("monetary_funds")
    total_assets = cur.get("total_assets")
    total_equity = cur.get("total_equity")
    interest_debt = _interest_debt(cur)
    prev_monetary = (prev or {}).get("monetary_funds")
    avg_monetary = _ratio((monetary or 0) + (prev_monetary or 0), 2) if monetary is not None else None
    prev_interest_debt = _interest_debt(prev) if prev else None
    avg_debt = _ratio(interest_debt + (prev_interest_debt or 0), 2) if prev_interest_debt is not None else None

    fe_income = cur.get("fe_interest_income")
    fe_expense = cur.get("fe_interest_expense")
    net_profit = cur.get("net_profit")
    ocf = cur.get("net_cash_operate")
    revenue = cur.get("revenue")
    cost = cur.get("operating_cost")
    ar = cur.get("accounts_receivable")
    inventory = cur.get("inventory")
    goodwill = cur.get("goodwill")
    occupation = (cur.get("total_other_rece") or 0) + (cur.get("prepayment") or 0)
    sales_cash = cur.get("sales_services")

    metrics = {
        "monetary_ratio": _ratio(monetary, total_assets),
        "debt_ratio": _ratio(interest_debt, total_assets),
        "deposit_yield": _ratio(fe_income, avg_monetary),
        "finance_cost": _ratio(fe_expense, avg_debt),
        "gross_margin": _ratio((revenue or 0) - (cost or 0), revenue) if revenue is not None else None,
        "cash_collection": _ratio(sales_cash, revenue),
        "goodwill_ratio": _ratio(goodwill, total_equity),
        "occupation_ratio": _ratio(occupation, total_assets),
        "cf_reconciliation": _ratio(abs((net_profit or 0) - (ocf or 0)), abs(net_profit or 0)) if net_profit not in (None, 0) else None,
    }

    def growth(cur_item, prev_item):
        cur_v = cur.get(cur_item)
        base_v = prev_year.get(prev_item) if prev_year else None
        return _ratio(cur_v - base_v, base_v) if cur_v is not None and base_v not in (None, 0) else None

    rev_growth = growth("revenue", "revenue")
    ar_growth = growth("accounts_receivable", "accounts_receivable")
    inv_growth = growth("inventory", "inventory")

    # signal 4: 近 6 期净利润>0 且 经营现金流<0 的期数
    neg_ocf_periods = 0
    for period in sorted(rows)[-6:]:
        r = rows[period]
        if (r.get("net_profit") or 0) > 0 and (r.get("net_cash_operate") or 0) < 0:
            neg_ocf_periods += 1

    # --- signals -------------------------------------------------------------
    signals: list[dict] = []

    def add(sig_id, level, summary, values):
        signals.append({"id": sig_id, "name": _NAME[sig_id], "level": level, "summary": summary, "values": values, "dimension": _DIMENSIONS[sig_id]})

    # 1 大存大贷
    mr, dr, dy = metrics["monetary_ratio"], metrics["debt_ratio"], metrics["deposit_yield"]
    if mr is not None and dr is not None and dy is not None and mr > 0.20 and dr > 0.30 and dy < 0.01:
        add("big_deposit_loan", "abnormal", f"货币资金占比 {mr:.1%}（>20%）且 有息负债占比 {dr:.1%}（>30%）且 存款收益率 {dy:.2%}（<1%）", {"monetary_ratio": round(mr, 4), "debt_ratio": round(dr, 4), "deposit_yield": round(dy, 4)})
    elif mr is not None and dr is not None and (mr > 0.20 or dr > 0.30):
        add("big_deposit_loan", "watch", f"货币资金占比 {mr:.1%}、有息负债占比 {dr:.1%}，两高未完全同时满足", {"monetary_ratio": round(mr, 4), "debt_ratio": round(dr, 4)})
    else:
        add("big_deposit_loan", "normal", f"货币资金占比 {mr if mr is None else round(mr,4)}、有息负债占比 {dr if dr is None else round(dr,4)}", {})

    # 2 存款收益率
    if dy is None:
        add("deposit_yield", "normal", "无法判定（利息收入或货币资金缺失）", {})
    elif dy < 0.005:
        add("deposit_yield", "abnormal", f"存款收益率 {dy:.2%}（<0.5%）", {"deposit_yield": round(dy, 4)})
    elif dy < 0.01:
        add("deposit_yield", "watch", f"存款收益率 {dy:.2%}（0.5%~1%）", {"deposit_yield": round(dy, 4)})
    else:
        add("deposit_yield", "normal", f"存款收益率 {dy:.2%}", {"deposit_yield": round(dy, 4)})

    # 3 融资成本（有息负债占比过低时不判定，避免近零分母）
    fc = metrics["finance_cost"]
    fc_debt_ratio = metrics["debt_ratio"]
    if fc is None or fc_debt_ratio is None or fc_debt_ratio <= 0.05:
        add("finance_cost", "normal", "不适用（有息负债占比过低或无数据）", {})
    elif fc < 0.02 or fc > 0.12:
        add("finance_cost", "abnormal", f"融资成本 {fc:.2%}（<2% 或 >12%）", {"finance_cost": round(fc, 4)})
    elif fc < 0.03 or fc > 0.10:
        add("finance_cost", "watch", f"融资成本 {fc:.2%}（边缘）", {"finance_cost": round(fc, 4)})
    else:
        add("finance_cost", "normal", f"融资成本 {fc:.2%}", {"finance_cost": round(fc, 4)})

    # 4 现金流净利润背离
    if neg_ocf_periods >= 2:
        add("ocf_profit_divergence", "abnormal", f"近6期有 {neg_ocf_periods} 期 净利润>0 但 经营现金流<0", {"periods": neg_ocf_periods})
    elif neg_ocf_periods == 1:
        add("ocf_profit_divergence", "watch", f"近6期有 1 期 净利润>0 但 经营现金流<0", {"periods": neg_ocf_periods})
    else:
        add("ocf_profit_divergence", "normal", "未发现净利润与经营现金流持续背离", {"periods": neg_ocf_periods})

    # 5 收现比
    cc = metrics["cash_collection"]
    if cc is None:
        add("cash_collection", "normal", "无法判定", {})
    elif cc < 0.8:
        add("cash_collection", "abnormal", f"收现比 {cc:.2f}（<0.8）", {"cash_collection": round(cc, 4)})
    elif cc < 0.95:
        add("cash_collection", "watch", f"收现比 {cc:.2f}（0.8~0.95）", {"cash_collection": round(cc, 4)})
    else:
        add("cash_collection", "normal", f"收现比 {cc:.2f}", {"cash_collection": round(cc, 4)})

    # 6 应收高增（应收账款占总资产过低时不判定，避免小基数误报）
    ar_ratio = _ratio(ar, total_assets)
    gap_ar = None if ar_growth is None or rev_growth is None else ar_growth - rev_growth
    if ar_ratio is None or ar_ratio <= 0.02:
        add("receivable_growth", "normal", "不适用（应收账款占总资产比例过低）", {})
    elif gap_ar is None:
        add("receivable_growth", "normal", "无法判定", {})
    elif gap_ar > 0.30:
        add("receivable_growth", "abnormal", f"应收增速 {ar_growth:.1%} 快于营收 {rev_growth:.1%}（差 {gap_ar:.1%}）", {"gap": round(gap_ar, 4)})
    elif gap_ar > 0.15:
        add("receivable_growth", "watch", f"应收增速快于营收 {gap_ar:.1%}", {"gap": round(gap_ar, 4)})
    else:
        add("receivable_growth", "normal", f"应收增速与营收增速差 {gap_ar:.1%}", {"gap": round(gap_ar, 4)})

    # 7 存货异常（存货占总资产过低时不判定，避免小基数误报）
    inv_ratio = _ratio(inventory, total_assets)
    gap_inv = None if inv_growth is None or rev_growth is None else inv_growth - rev_growth
    if inv_ratio is None or inv_ratio <= 0.02:
        add("inventory_anomaly", "normal", "不适用（存货占总资产比例过低）", {})
    elif gap_inv is None:
        add("inventory_anomaly", "normal", "无法判定", {})
    elif gap_inv > 0.30:
        add("inventory_anomaly", "abnormal", f"存货增速 {inv_growth:.1%} 快于营收 {rev_growth:.1%}（差 {gap_inv:.1%}）", {"gap": round(gap_inv, 4)})
    elif gap_inv > 0.15:
        add("inventory_anomaly", "watch", f"存货增速快于营收 {gap_inv:.1%}", {"gap": round(gap_inv, 4)})
    else:
        add("inventory_anomaly", "normal", f"存货增速与营收增速差 {gap_inv:.1%}", {"gap": round(gap_inv, 4)})

    # 8 商誉占比
    gw = metrics["goodwill_ratio"]
    if gw is None:
        add("goodwill_ratio", "normal", "无法判定（商誉或净资产缺失）", {})
    elif gw > 0.30:
        add("goodwill_ratio", "abnormal", f"商誉/净资产 {gw:.1%}（>30%）", {"goodwill_ratio": round(gw, 4)})
    elif gw > 0.15:
        add("goodwill_ratio", "watch", f"商誉/净资产 {gw:.1%}（15%~30%）", {"goodwill_ratio": round(gw, 4)})
    else:
        add("goodwill_ratio", "normal", f"商誉/净资产 {gw:.1%}", {"goodwill_ratio": round(gw, 4)})

    # 9 资金占用
    occ = metrics["occupation_ratio"]
    if occ is None:
        add("fund_occupation", "normal", "无法判定", {})
    elif occ > 0.15:
        add("fund_occupation", "abnormal", f"(其他应收+预付)/总资产 {occ:.1%}（>15%）", {"occupation_ratio": round(occ, 4)})
    elif occ > 0.10:
        add("fund_occupation", "watch", f"(其他应收+预付)/总资产 {occ:.1%}（10%~15%）", {"occupation_ratio": round(occ, 4)})
    else:
        add("fund_occupation", "normal", f"(其他应收+预付)/总资产 {occ:.1%}", {"occupation_ratio": round(occ, 4)})

    # 10 毛利率（对比自身历史中位数 或 同业中位数）
    peer_margins = []
    if peers:
        for r in wide.filter(pl.col("symbol").is_in(peers)).to_dicts():
            rv = r.get("revenue"); cv = r.get("operating_cost")
            if rv not in (None, 0) and cv is not None:
                peer_margins.append((rv - cv) / rv)
    gm = metrics["gross_margin"]
    base_gm = None
    if peer_margins:
        peer_margins.sort()
        base_gm = peer_margins[len(peer_margins) // 2]
        base_label = "同业中位数"
    else:
        hist = [(_ratio((r.get("revenue") or 0) - (r.get("operating_cost") or 0), r.get("revenue"))) for r in rows.values()]
        hist = [h for h in hist if h is not None]
        if hist:
            hist.sort()
            base_gm = hist[len(hist) // 2]
            base_label = "自身5年中位数"
    if gm is None or base_gm is None:
        add("gross_margin", "normal", "无法判定", {})
    else:
        diff = gm - base_gm
        if abs(diff) > 0.10:
            add("gross_margin", "abnormal", f"毛利率 {gm:.1%} 偏离{base_label} {base_gm:.1%}（差 {diff:.1%}）", {"gross_margin": round(gm, 4), "base": round(base_gm, 4)})
        elif abs(diff) > 0.05:
            add("gross_margin", "watch", f"毛利率 {gm:.1%} 偏离{base_label} {diff:.1%}", {"gross_margin": round(gm, 4), "base": round(base_gm, 4)})
        else:
            add("gross_margin", "normal", f"毛利率 {gm:.1%}（{base_label} {base_gm:.1%}）", {"gross_margin": round(gm, 4)})

    # 11 现金流勾稽
    rec = metrics["cf_reconciliation"]
    if rec is None:
        add("cf_reconciliation", "normal", "无法判定", {})
    elif rec > 1.5:
        add("cf_reconciliation", "abnormal", f"|净利润-经营现金流|/|净利润| = {rec:.2f}（>1.5）", {"ratio": round(rec, 4)})
    elif rec > 1.0:
        add("cf_reconciliation", "watch", f"|净利润-经营现金流|/|净利润| = {rec:.2f}（1.0~1.5）", {"ratio": round(rec, 4)})
    else:
        add("cf_reconciliation", "normal", f"|净利润-经营现金流|/|净利润| = {rec:.2f}", {"ratio": round(rec, 4)})

    # --- score ----------------------------------------------------------------
    score = 0.0
    for sig in signals:
        w = _WEIGHTS.get(sig["id"], 0)
        coeff = {"normal": 0.0, "watch": 0.5, "abnormal": 1.0}[sig["level"]]
        score += w * coeff
    score = round(score, 1)

    # --- cross-validation groups ---------------------------------------------
    groups: dict[str, dict] = {}
    for sig in signals:
        if sig["level"] == "abnormal":
            g = groups.setdefault(sig["dimension"], {"name": sig["dimension"], "abnormal": 0, "signals": []})
            g["abnormal"] += 1
            g["signals"].append(sig["name"])
    group_notes = [
        {"name": g["name"], "abnormal": g["abnormal"], "note": _dimension_note(g["name"], g["abnormal"]), "signals": g["signals"]}
        for g in groups.values()
        if g["abnormal"] >= 1
    ]

    # --- trends ---------------------------------------------------------------
    def trend(item):
        return [[p, None if rows[p].get(item) is None else round(float(rows[p][item]), 2)] for p in sorted(rows)]

    return {
        "symbol": symbol,
        "name": None,
        "report_period": latest,
        "risk_score": score,
        "risk_level": _level(score),
        "signals": signals,
        "groups": group_notes,
        "trends": {
            "monetary_funds": trend("monetary_funds"),
            "interest_debt": [[p, round(sum(float(rows[p].get(x) or 0.0) for x in _DEBT_PARTS), 2)] for p in sorted(rows)],
            "net_cash_operate": trend("net_cash_operate"),
            "net_profit": trend("net_profit"),
        },
    }


_NAME = {
    "big_deposit_loan": "大存大贷",
    "deposit_yield": "存款收益率异常",
    "finance_cost": "融资成本异常",
    "ocf_profit_divergence": "现金流净利润背离",
    "cash_collection": "收现比偏低",
    "receivable_growth": "应收账款异常高增",
    "inventory_anomaly": "存货异常",
    "goodwill_ratio": "商誉占比过高",
    "fund_occupation": "资金占用",
    "gross_margin": "毛利率异常",
    "cf_reconciliation": "现金流勾稽失衡",
}


def _dimension_note(dimension: str, abnormal: int) -> str:
    if abnormal >= 2:
        return f"{dimension}维度存在 {abnormal} 项异常，建议重点核实"
    return f"{dimension}维度存在 {abnormal} 项异常"
