---
需求名称: CNEquity 选股中心完整技术设计（单股票历史 + 全市场筛选 + 指标扩展）
PRD 来源: 对话输入
生成时间: 2026-12-05
项目路径: D:\datalake\app\CNEquity
技术栈: Python 3.11+、DuckDB、Polars、SQL、Jupyter/Notebook
模板类型: 详细模板（SQL/Notebook + Python 指标助手）
澄清记录: 4（复用前序确认）
文档版本: v1.0
---

# CNEquity 选股中心完整技术设计

> 目标：在现有数据湖之上做一个“选股中心”，同时支持：
> 1. **单只股票**：历史单季度营收、毛利率及同比/环比；
> 2. **全市场**：按单季度指标横截面筛选，输出命中列表、指标与排名；
> 3. **可扩展**：新增指标时只加指标定义，不为每个指标复制一套 SQL。
>
> 本次交付以 **SQL/Notebook 模板 + 可选 Python 指标助手** 为主，**不新增服务、不修改湖表结构、不新增数据集**。

---

## 目录

- [1. 需求概述](#1-需求概述)
- [2. 约束条件](#2-约束条件)
- [3. 总体架构](#3-总体架构)
- [4. 数据与指标模型](#4-数据与指标模型)
- [5. 指标注册表](#5-指标注册表)
- [6. 通用单季长表与 SQL](#6-通用单季长表与-sql)
- [7. Python 指标助手](#7-python-指标助手)
- [8. 接口与模板](#8-接口与模板)
- [9. 非功能需求](#9-非功能需求)
- [10. 风险与边界](#10-风险与边界)
- [11. 验证与自检](#11-验证与自检)
- [12. 实施计划](#12-实施计划)
- [13. 附录](#13-附录)

---

## 1. 需求概述

### 1.1 背景与价值

CNEquity 已经提供：

- `financial_statement_items`：按 `(symbol, report_period, statement_type, item_code, announce_date)` 组织的财务报表长表，包含 30 个核心科目和约 470 个 F10 科目；
- `instruments`：证券主数据（名称、交易所、`asset_type`、上市/退市日）；
- `trading_status`：每日交易状态与 ST/风险警示；
- `industry_members`：行业分类快照（`l1/l2/l3`）；
- `valuation_metrics`、`daily_bars`、`share_structure`：估值、行情、股本；
- DuckDB 只读视图与 `cne query --sql`，以及 Python `load()` / `scan()`。

因此，选股中心不需要先建一个新服务。第一步应该把“正确的单季度指标口径”和“可扩展的指标定义”固化成模板，再逐步扩展。

### 1.2 核心需求

**P0：单股票历史单季指标**

- 输入：`symbol`、起止报告期；
- 输出：每个季度的单季营收、单季毛利率、营收同比、营收环比、毛利率同比（pp）、毛利率环比（pp）；
- 处理：累计转单季、Q1 特殊、缺季度返回空、最新重述 vs PIT。

**P0：全市场横截面选股**

- 输入：报告期（示例 `2026Q3`）、筛选条件、阈值、股票池；
- 输出：命中列表 + 指标 + 行业 + 排名；
- 示例：2026Q3 单季营收同比 > 0，且单季毛利率同比变化 > 0；
- 股票池：全 A、非金融、非 ST/停牌；
- 版本：最新重述（可选严格 PIT）。

**P1：指标扩展**

- 不新增 SQL 即可加入更多财务指标（净利润、净利率、费用率、经营现金流、ROE 近似等）；
- 可扩展到估值/行情/股本/行业指标（PE/PB、市值、每股指标、行业分位）；
- 通过“指标注册表 + 通用单季长表 + Python 助手”实现。

### 1.3 非目标

- 不做实时行情选股；
- 不做前端页面/HTTP 服务（本次只交付 SQL/Notebook + 可选 Python 助手）；
- 不做回测、组合优化、交易执行；
- 不修改湖表 schema，不新增派生数据集；
- 不把“最新重述”当作严格 PIT。

### 1.4 澄清记录

| 问题 | 用户选择 | 设计影响 |
|---|---|---|
| 产品形态 | **先做 SQL/Notebook 模板** | 不新增 CLI/HTTP；交付 `.sql` 与 `.ipynb` |
| “提升”口径 | **同比 YoY** | 2026Q3 单季 vs 2025Q3 单季；环比仅展示 |
| 股票池/PIT | **全 A 非金融 + 最新重述** | 剔除金融、ST/停牌；取最新重述值 |
| 结果输出 | **命中列表 + 指标 + 排名** | 代码、名称、行业、指标、排名，可导出 |

> 本轮没有新增高优先级歧义；以上 4 个决策继续作为设计依据。

### 1.5 变更类型标识

| 标识 | 内容 | 说明 |
|---|---|---|
| 🆕 新增 | `scripts/research/single_stock_quarterly.ipynb` | 单股票历史单季指标 |
| 🆕 新增 | `scripts/research/screen_quarterly_growth.sql` / `.ipynb` | 全市场横截面选股 |
| 🆕 新增 | `fsi_single_quarter` DuckDB 视图 | 通用累计转单季/期末值 |
| 🆕 新增 | `metrics/financial_metrics.yml` | 指标注册表 |
| 🆕 可选 | `cnequity/research/financial_metrics.py` | 任意指标组合的 Python 助手 |
| 🆕 可选 | `financial_metrics_quarterly` 视图/表 | 高频场景物化 |
| ⚠️ 兼容 | 现有湖表、schema、视图 | 只读查询，不改已发布数据 |
| ❌ 不变 | `financial_statement_items` 等数据集 | 不新增数据集、不改主键 |

---

## 2. 约束条件

### 2.1 技术约束

- 只使用现有技术栈：**DuckDB + Polars + SQL**；不引入新数据库或新 ETL 框架。
- 只读：查询不得写湖、不得触发 `cne backfill`（补齐数据由用户显式执行）。
- 复用现有视图：`financial_statement_items`、`instruments`、`trading_status`、`industry_members`、`valuation_metrics`、`daily_bars`、`share_structure`。
- 财务数据是**累计口径**：Q2/Q3 的利润表与现金流量表是年初至今累计，必须先转单季。
- 科目单位是 source-native：金额元、比率百分数、每股元；展示层统一转换。

### 2.2 数据约束

- 单季 YoY 至少需要四个报告期：
  - 本期：`2026Q3`
  - 本期上一季：`2026Q2`
  - 去年同期：`2025Q3`
  - 去年同期上一季：`2025Q2`
- 单股票历史序列需要该股票所有可用报告期；缺季度时返回 `NULL`，不能跨季硬减。
- 需要 `revenue` 与 `operating_cost` 两个 item_code；成本缺失的股票不参与毛利率条件。
- 2026Q3 报告应在 2026-10-31 前披露；若湖里没有，先补齐。
- 你当前湖的 L3（基本面）为空，直接运行会返回空结果；这是**数据就绪问题**，不是查询逻辑问题。

### 2.3 口径约束

- “最新重述”：同一 `(symbol, report_period, item_code)` 取 `announce_date` 最新、`evidence` 最高、`fetched_at` 最新的版本。
- “严格 PIT”是可选扩展：在去重前增加 `announce_date <= as_of`，并接受“当时可能还没有最新重述值”。
- 金融股（银行/券商/保险/多元金融）的 `operating_cost` 与一般工商业不可比，默认剔除；行业名称需按湖里的实际值调整。
- ST/停牌按最新交易状态快照过滤；缺失状态默认保留，结果中标注“状态未知”。

---

## 3. 总体架构

### 3.1 分层架构

```plantuml
@startuml
skinparam componentStyle rectangle
skinparam backgroundColor #FAFAFA
skinparam component {
  BackgroundColor #E8F4FD
  BorderColor #2980B9
  FontColor #2C3E50
  FontSize 13
}
skinparam package {
  BackgroundColor #FFFFFF
  BorderColor #B0BEC5
}
skinparam note {
  BackgroundColor #FFFDE7
  BorderColor #F9A825
}

package "L0 数据湖（现有，只读）" {
  [financial_statement_items\n财务报表长表] as FSI
  [instruments\n证券主数据] as INST
  [trading_status\nST / 停牌] as STATUS
  [industry_members\n行业分类] as IND
  [valuation_metrics\n估值] as VAL
  [daily_bars\n行情] as BARS
  [share_structure\n股本] as SHARES
  database "DuckDB 只读视图\nquery/views.py" as VIEWS
}

package "L1 通用单季层（本次新增）" #D5F5E3 {
  [🆕 fsi_single_quarter\n累计转单季/期末值] as SQ #D5F5E3
}

package "L2 指标定义层（本次新增）" #D5F5E3 {
  [🆕 指标注册表\nmetrics/financial_metrics.yml] as REG #D5F5E3
}

package "L3 计算层（本次新增）" #D5F5E3 {
  [🆕 quarterly_metrics()\n任意指标组合 + YoY/QoQ] as QM #D5F5E3
  [🆕 screen_quarterly()\n横截面筛选 + 排名] as SC #D5F5E3
  [🆕 可选：financial_metrics_quarterly\n固定宽表] as WV #D5F5E3
}

package "L4 模板与输出（本次新增）" #D5F5E3 {
  [🆕 single_stock_quarterly.ipynb] as NB1 #D5F5E3
  [🆕 screen_quarterly_growth.sql / .ipynb] as NB2 #D5F5E3
  [时间序列 / 命中列表\nDataFrame / CSV / Parquet] as OUT #D5F5E3
}

FSI --> VIEWS
INST --> VIEWS
STATUS --> VIEWS
IND --> VIEWS
VAL --> VIEWS
BARS --> VIEWS
SHARES --> VIEWS

VIEWS --> SQ
SQ --> QM
REG --> QM
REG --> WV
QM --> NB1
QM --> SC
SC --> NB2
WV --> NB1
WV --> NB2
NB1 --> OUT
NB2 --> OUT

note right of SQ
  所有 item_code 共用
  不为每个指标写 SQL
end note

note right of REG
  声明 kind / unit / compare
  公式依赖自动排序
end note
@enduml
```

### 3.2 模块与文件

| 类型 | 文件 | 职责 |
|---|---|---|
| 🆕 SQL 模板 | `scripts/research/screen_quarterly_growth.sql` | 全市场单季 YoY 选股 |
| 🆕 Notebook | `scripts/research/screen_quarterly_growth.ipynb` | 选股参数、执行、导出 |
| 🆕 Notebook | `scripts/research/single_stock_quarterly.ipynb` | 单股票历史单季指标 |
| 🆕 DuckDB 视图 | `fsi_single_quarter` | 所有 item_code 的累计转单季/期末值 |
| 🆕 指标注册表 | `metrics/financial_metrics.yml` | 指标、公式、类型、单位、比较方式 |
| 🆕 可选 | `cnequity/research/financial_metrics.py` | `quarterly_metrics()` / `screen_quarterly()` |
| 复用 | `query/views.py` | DuckDB 只读视图 |
| 复用 | `query/reader.py` | `load()` / `scan()` / PIT / revision |
| 复用 | `cli/consume_cmds.py` | `cne query --sql` |

### 3.3 主流程

```mermaid
graph TD
    A(["开始：选择模式"]) --> B["设置报告期/股票/指标/阈值"]:::new
    B --> C{"数据就绪?<br/>报告期与指标齐全"}:::new
    C -->|"否"| D(["停止：提示 cne backfill financial_statement_items"]):::new
    C -->|"是"| E["读取 FSI<br/>按最新重述去重"]:::new
    E --> F["fsi_single_quarter<br/>累计转单季 / 期末值"]:::new
    F --> G["指标注册表<br/>解析 kind/公式/单位"]:::new
    G --> H{"模式?"}
    H -->|"单股票"| I["quarterly_metrics<br/>序列 + YoY/QoQ"]:::new
    H -->|"全市场"| J["screen_quarterly<br/>过滤 + 排名"]:::new
    I --> K(["输出历史单季表"]):::new
    J --> L{"有命中?"}
    L -->|"是"| M(["输出命中列表 + 指标 + 排名"]):::new
    L -->|"否"| N(["返回空结果 + 原因统计"]):::new
    E -.->|"SQL错误/视图缺失"| O(["提示检查配置与湖目录"]):::new
    G -.->|"未知指标/公式错误"| P(["报错：指标未注册或公式非法"]):::new

    classDef new fill:#D5F5E3,stroke:#27AE60,color:#1D6A38
    classDef modified fill:#FFF9C4,stroke:#F39C12,color:#7D5500
```

### 3.4 指标类型处理流程

```mermaid
graph TD
    A["指标定义"] --> B{"kind?"}
    B -->|"flow"| C["累计转单季<br/>Q1=累计，Q2-Q4相减"]:::new
    B -->|"stock"| D["期末值<br/>不做差"]:::new
    B -->|"ratio"| E["用单季组件重算"]:::new
    B -->|"reported_ratio"| F["使用源端值<br/>标注累计口径"]:::new
    B -->|"per_share"| G["单季净利润/股本<br/>近似标注"]:::new
    B -->|"market"| H["报告期末或前一交易日<br/>关联估值/行情"]:::new
    C --> I["计算 YoY / QoQ"]:::new
    D --> I
    E --> I
    F --> I
    G --> I
    H --> I
    I --> J(["输出指标序列"]):::new

    classDef new fill:#D5F5E3,stroke:#27AE60,color:#1D6A38
    classDef modified fill:#FFF9C4,stroke:#F39C12,color:#7D5500
```

---

## 4. 数据与指标模型

### 4.1 数据来源与血缘

| 数据 | 用途 | 关键列 |
|---|---|---|
| `financial_statement_items` | 财务科目（收入、成本、利润、现金流、资产负债） | `symbol`、`report_period`、`statement_type`、`item_code`、`item_value`、`announce_date`、`evidence`、`fetched_at` |
| `instruments` | 股票池、名称、交易所、上市/退市 | `symbol`、`name`、`exchange`、`asset_type`、`list_date`、`delist_date` |
| `trading_status` | 剔除 ST/停牌 | `symbol`、`trade_date`、`status`、`risk_warning` |
| `industry_members` | 行业展示、金融股剔除、行业分位 | `symbol`、`classification_system`、`as_of_date`、`l1/l2/l3_name` |
| `valuation_metrics` | PE/PB、市值 | `symbol`、`trade_date`、`pe_ttm`、`pb`、`total_mv`、`float_mv` |
| `daily_bars` | 期末交易日、价格 | `symbol`、`trade_date`、`close` |
| `share_structure` | 股本、每股指标 | `symbol`、`change_date`、`total_shares`、`float_shares` |

### 4.2 指标类型

| 类型 | 例子 | 单季处理 | 同比/环比 |
|---|---|---|---|
| `flow` | 营收、净利润、经营现金流、资本开支 | `cum_t − cum_{t−1}`；Q1 用累计 | 百分比变化 |
| `stock` | 总资产、总负债、存货、应收账款 | 期末值，不做差 | 百分比变化 |
| `ratio` | 毛利率、净利率、费用率、资产负债率 | 用单季组件重新计算 | 百分点变化 |
| `reported_ratio` | 源端 ROE、源端毛利率 | 通常不能直接相减；优先用组件重算 | 百分点变化，标注口径 |
| `per_share` | EPS、BPS、每股经营现金流 | 单季净利润 ÷ 股本；BPS 用期末值 | 百分比变化/百分点 |
| `market` | PE、PB、市值 | 报告期末或期末前一交易日 | 百分比变化 |
| `industry_relative` | 行业中位数、行业分位 | 同日行业快照 + 横截面窗口 | 百分点/排名变化 |

### 4.3 单季度转换规则

| 报告期 | 单季度值 |
|---|---|
| Q1 | `cum(Q1)` |
| Q2 | `cum(Q2) − cum(Q1)` |
| Q3 | `cum(Q3) − cum(Q2)` |
| Q4 | `cum(Q4) − cum(Q3)` |

- 只有 `qidx − prev_qidx = 1` 才做减法；缺季度时返回 `NULL`，不能跨季硬减。
- `stock` 类指标不做减法，直接用期末值。
- `ratio` 类指标用单季组件重新计算，不能直接减源端累计比率。
- `per_share` 类指标需要股本；没有加权股本时用期末股本近似并标注。

### 4.4 同比/环比规则

| 指标类型 | 同比/环比 |
|---|---|
| `flow`、`market`、`per_share` | 百分比变化 `(current − prior) / abs(prior)` |
| `ratio`、`reported_ratio` | 百分点变化 `current − prior`（输出 pp） |
| `stock` | 百分比变化；如果是资产负债率等比率，按 ratio 处理 |

- 同比：`qidx − 4`，且 `qidx − qidx_ly = 4`。
- 环比：`qidx − 1`；Q1 的上一季是去年 Q4，且 `qidx − prev_qidx = 1`。
- 前值为 0 或负值时，增长率为 `NULL`；比率类仍可算 pp。

### 4.5 最新重述 vs 严格 PIT

- **默认：最新重述**。同一 `(symbol, report_period, item_code)` 取：
  1. `announce_date` 最新；
  2. `evidence` 最高；
  3. `fetched_at` 最新。
- **严格 PIT**：在去重前增加 `announce_date <= as_of`；结果只反映当时已知的版本。
- 结果中保留 `announce_date`/`evidence`/`fetched_at`，便于审计“这个数字是哪一版”。

### 4.6 股票池与过滤

| 过滤 | 规则 | 说明 |
|---|---|---|
| 全 A | `instruments.asset_type = 'stock'`，`exchange in ('SH','SZ','BJ')` | 排除 ETF/LOF/CDR |
| 上市状态 | `list_date <= 报告期末` 且 `delist_date is null or >= 报告期末` | 报告期末已上市、未退市 |
| 非 ST | 最新 `trading_status.risk_warning = false`（`coalesce`） | 缺失状态默认视为正常，结果可标注 |
| 非停牌 | 最新 `trading_status.status = 'normal'`（`coalesce`） | 缺失状态默认视为正常 |
| 非金融 | 最新 `industry_members` 的 `l1/l2/l3_name` 不含“银行/保险/证券/非银金融/多元金融” | 名称按湖里实际值调整 |
| 毛利率可算 | `revenue_q > 0` 且 `cost_q` 非空 | 成本缺失/营收非正的股票不参与毛利率条件 |

### 4.7 排名与评分

默认排名：

```
ORDER BY revenue_yoy DESC, gross_margin_change_pp DESC, symbol
```

可选等权综合分：

```
score = 0.5 * percent_rank(revenue_yoy)
      + 0.5 * percent_rank(gross_margin_change_pp)
```

排名只影响展示顺序，不改变命中条件；阈值（默认 0）可在 SQL/Notebook 顶部修改。

---

## 5. 指标注册表

### 5.1 MetricDefinition

建议用 YAML 或 Python dataclass 声明指标：

```python
@dataclass(frozen=True)
class MetricDefinition:
    metric_id: str
    label: str
    kind: Literal["flow", "stock", "ratio", "reported_ratio", "per_share", "market", "industry_relative"]
    source: str = "financial_statement_items"
    statement_type: str | None = None
    item_code: str | None = None
    formula: str | None = None          # 引用其他 metric_id / item_code
    unit: str = "yuan"                  # yuan / pct / yuan_per_share
    compare: Literal["pct", "pp"] = "pct"
    join: str | None = None             # 非 FSI 指标的连接规则
    note: str | None = None
```

### 5.2 指标注册表示例

```yaml
metrics:
  revenue:
    label: 营业总收入
    source: financial_statement_items
    statement_type: income
    item_code: revenue
    kind: flow
    unit: yuan
    compare: pct

  operating_cost:
    label: 营业成本
    source: financial_statement_items
    statement_type: income
    item_code: operating_cost
    kind: flow
    unit: yuan
    compare: pct

  gross_profit:
    label: 毛利
    kind: flow
    formula: revenue - operating_cost
    unit: yuan
    compare: pct

  gross_margin:
    label: 毛利率
    kind: ratio
    formula: (revenue - operating_cost) / revenue
    unit: pct
    compare: pp

  net_profit:
    label: 净利润
    source: financial_statement_items
    statement_type: income
    item_code: net_profit
    kind: flow
    unit: yuan
    compare: pct

  net_margin:
    label: 净利率
    kind: ratio
    formula: net_profit / revenue
    unit: pct
    compare: pp

  expense_ratio:
    label: 三费费用率
    kind: ratio
    formula: (sale_expense + manage_expense + finance_expense) / revenue
    unit: pct
    compare: pp

  roe_approx:
    label: 单季 ROE（近似）
    kind: ratio
    formula: net_profit / ((total_equity + lag(total_equity)) / 2)
    unit: pct
    compare: pp
    note: 用期初期末平均权益近似，不等于年报披露的累计 ROE

  pe_ttm:
    label: PE(TTM)
    source: valuation_metrics
    item_code: pe_ttm
    kind: market
    join: last_trading_day_before(report_period_end)
    unit: ratio
    compare: pct
```

### 5.3 公式安全与依赖解析

- 公式只允许：指标 ID、数字、`+ - * /`、括号、`lag(...)` 等白名单函数；**不要使用 `eval` 执行任意用户输入**。
- 解析后做拓扑排序：`gross_margin` 依赖 `revenue`/`operating_cost`；`net_margin` 依赖 `net_profit`/`revenue`。
- 循环依赖、未知指标、除零/空值在解析阶段报错；不要静默返回 0。
- 同一指标在不同来源有不同口径时，用 `source`/`note` 明确，不要混用。

---

## 6. 通用单季长表与 SQL

### 6.1 `fsi_single_quarter` 视图

```sql
CREATE OR REPLACE VIEW fsi_single_quarter AS
WITH latest AS (
  SELECT symbol, report_period, statement_type, item_code, item_value,
         announce_date, evidence, fetched_at
  FROM financial_statement_items
  QUALIFY row_number() OVER (
    PARTITION BY symbol, report_period, item_code
    ORDER BY announce_date DESC NULLS LAST,
             evidence DESC NULLS LAST,
             fetched_at DESC NULLS LAST
  ) = 1
),
flagged AS (
  SELECT *,
         CAST(substr(report_period, 1, 4) AS INTEGER) AS yr,
         CAST(substr(report_period, 6, 1) AS INTEGER) AS q,
         CAST(substr(report_period, 1, 4) AS INTEGER) * 4
           + CAST(substr(report_period, 6, 1) AS INTEGER) AS qidx,
         lag(item_value) OVER (
           PARTITION BY symbol, item_code ORDER BY report_period
         ) AS prev_value,
         lag(CAST(substr(report_period, 1, 4) AS INTEGER) * 4
             + CAST(substr(report_period, 6, 1) AS INTEGER)) OVER (
           PARTITION BY symbol, item_code ORDER BY report_period
         ) AS prev_qidx
  FROM latest
)
SELECT
  symbol, report_period, yr, q, qidx, statement_type, item_code,
  CASE
    -- 利润表 / 现金流量表：累计转单季
    WHEN statement_type IN ('income', 'cashflow') AND q = 1 THEN item_value
    WHEN statement_type IN ('income', 'cashflow') AND qidx - prev_qidx = 1
      THEN item_value - prev_value
    -- 资产负债表：期末值
    WHEN statement_type = 'balance' THEN item_value
    -- indicator：先保留源端值，由指标层决定是否可单季化
    ELSE item_value
  END AS value_q,
  item_value AS value_cum,
  announce_date, evidence, fetched_at
FROM flagged;
```

说明：

- 所有 `item_code` 自动可用，不需要为每个指标改视图；
- `income`/`cashflow` 自动累计转单季；
- `balance` 保持期末值；
- `indicator` 先保留源端值，指标层用 `kind` 决定是否可单季化；
- 严格 PIT 版本：在 `latest` 的 `WHERE` 中加 `AND announce_date <= DATE '2026-10-31'`。

### 6.2 单股票历史单季 SQL

```sql
WITH pivoted AS (
  SELECT symbol, report_period, qidx, q,
         max(CASE WHEN item_code = 'revenue' THEN value_q END) AS revenue_q,
         max(CASE WHEN item_code = 'operating_cost' THEN value_q END) AS cost_q
  FROM fsi_single_quarter
  WHERE symbol = '600519.SH'
    AND item_code IN ('revenue', 'operating_cost')
  GROUP BY symbol, report_period, qidx, q
),
margins AS (
  SELECT *,
         CASE WHEN revenue_q > 0
              THEN (revenue_q - cost_q) / revenue_q
         END AS gross_margin_q
  FROM pivoted
),
series AS (
  SELECT *,
         lag(revenue_q)    OVER w AS prev_revenue_q,
         lag(revenue_q, 4) OVER w AS revenue_q_ly,
         lag(qidx)         OVER w AS prev_qidx,
         lag(qidx, 4)      OVER w AS qidx_ly,
         lag(gross_margin_q)    OVER w AS prev_gm,
         lag(gross_margin_q, 4) OVER w AS gm_ly
  FROM margins
  WINDOW w AS (PARTITION BY symbol ORDER BY qidx)
)
SELECT
  report_period,
  revenue_q,
  gross_margin_q,
  CASE WHEN qidx - qidx_ly = 4 AND revenue_q_ly > 0
       THEN (revenue_q - revenue_q_ly) / revenue_q_ly
  END AS revenue_yoy,
  CASE WHEN qidx - prev_qidx = 1 AND prev_revenue_q > 0
       THEN (revenue_q - prev_revenue_q) / prev_revenue_q
  END AS revenue_qoq,
  gross_margin_q - gm_ly     AS gross_margin_yoy_pp,
  gross_margin_q - prev_gm   AS gross_margin_qoq_pp
FROM series
ORDER BY qidx;
```

> `series` CTE 里的 `lag(qidx) AS prev_qidx` 用于判断“上一季是否正好相邻”；缺季度时 `qidx - prev_qidx != 1`，环比返回 `NULL`。

### 6.3 全市场选股 SQL

```sql
WITH cur AS (
  SELECT symbol,
         max(CASE WHEN item_code = 'revenue' THEN value_q END) AS revenue_q_cur,
         max(CASE WHEN item_code = 'operating_cost' THEN value_q END) AS cost_q_cur
  FROM fsi_single_quarter
  WHERE report_period = '2026Q3'
    AND item_code IN ('revenue', 'operating_cost')
  GROUP BY symbol
),
ly AS (
  SELECT symbol,
         max(CASE WHEN item_code = 'revenue' THEN value_q END) AS revenue_q_ly,
         max(CASE WHEN item_code = 'operating_cost' THEN value_q END) AS cost_q_ly
  FROM fsi_single_quarter
  WHERE report_period = '2025Q3'
    AND item_code IN ('revenue', 'operating_cost')
  GROUP BY symbol
),
metrics AS (
  SELECT
    cur.symbol,
    cur.revenue_q_cur,
    cur.cost_q_cur,
    ly.revenue_q_ly,
    ly.cost_q_ly,
    CASE WHEN ly.revenue_q_ly > 0
         THEN (cur.revenue_q_cur - ly.revenue_q_ly) / ly.revenue_q_ly
    END AS revenue_yoy,
    CASE WHEN cur.revenue_q_cur > 0
         THEN (cur.revenue_q_cur - cur.cost_q_cur) / cur.revenue_q_cur
    END AS gross_margin_cur,
    CASE WHEN ly.revenue_q_ly > 0
         THEN (ly.revenue_q_ly - ly.cost_q_ly) / ly.revenue_q_ly
    END AS gross_margin_ly
  FROM cur
  JOIN ly ON ly.symbol = cur.symbol
),
scored AS (
  SELECT *,
         gross_margin_cur - gross_margin_ly AS gross_margin_change_pp
  FROM metrics
),
inst AS (
  SELECT symbol, name, exchange, asset_type, list_date, delist_date
  FROM instruments
  WHERE asset_type = 'stock'
    AND exchange IN ('SH', 'SZ', 'BJ')
    AND (list_date IS NULL OR list_date <= DATE '2026-09-30')
    AND (delist_date IS NULL OR delist_date >= DATE '2026-09-30')
),
status_latest AS (
  SELECT symbol, status, risk_warning
  FROM trading_status
  WHERE trade_date <= DATE '2026-12-05'
  QUALIFY row_number() OVER (
    PARTITION BY symbol
    ORDER BY trade_date DESC, fetched_at DESC
  ) = 1
),
industry_latest AS (
  SELECT symbol, l1_name, l2_name, l3_name
  FROM industry_members
  WHERE classification_system = 'eastmoney'
  QUALIFY row_number() OVER (
    PARTITION BY symbol
    ORDER BY as_of_date DESC
  ) = 1
)
SELECT
  row_number() OVER (
    ORDER BY m.revenue_yoy DESC NULLS LAST,
             m.gross_margin_change_pp DESC NULLS LAST,
             m.symbol
  ) AS rank,
  m.symbol,
  i.name,
  i.exchange,
  ind.l1_name AS industry_l1,
  ind.l2_name AS industry_l2,
  ind.l3_name AS industry_l3,
  m.revenue_q_cur AS single_quarter_revenue,
  m.revenue_q_ly  AS prior_year_same_quarter_revenue,
  round(m.revenue_yoy * 100, 2) AS revenue_yoy_pct,
  round(m.gross_margin_cur * 100, 2) AS gross_margin_pct,
  round(m.gross_margin_change_pp * 100, 2) AS gross_margin_change_pp,
  m.cost_q_cur AS single_quarter_operating_cost
FROM scored m
JOIN inst i ON i.symbol = m.symbol
LEFT JOIN status_latest s ON s.symbol = m.symbol
LEFT JOIN industry_latest ind ON ind.symbol = m.symbol
WHERE coalesce(s.status, 'normal') = 'normal'
  AND coalesce(s.risk_warning, false) = false
  AND NOT regexp_matches(
        coalesce(ind.l1_name, '') || ' ' ||
        coalesce(ind.l2_name, '') || ' ' ||
        coalesce(ind.l3_name, ''),
        '银行|保险|证券|非银金融|多元金融'
      )
  AND m.revenue_yoy > 0
  AND m.gross_margin_change_pp > 0
ORDER BY m.revenue_yoy DESC NULLS LAST,
         m.gross_margin_change_pp DESC NULLS LAST,
         m.symbol;
```

### 6.4 数据就绪检查 SQL

```sql
SELECT report_period, item_code, count(*) AS rows,
       max(announce_date) AS latest_announce
FROM financial_statement_items
WHERE statement_type = 'income'
  AND item_code IN ('revenue', 'operating_cost')
  AND report_period IN ('2026Q3', '2026Q2', '2025Q3', '2025Q2')
GROUP BY report_period, item_code
ORDER BY report_period, item_code;
```

- 缺报告期时先补齐：
  ```bash
  cne backfill financial_statement_items --start 2025-01-01 --end 2026-12-31 --source tdx_fin
  ```
  或使用 `--source eastmoney_f10`（只补 F10 缺失的期间）。

---

## 7. Python 指标助手

### 7.1 `quarterly_metrics()` API

```python
def quarterly_metrics(
    symbols: Sequence[str] | None,
    metrics: Sequence[str],
    *,
    config: Config | None = None,
    data_root: str | Path | None = None,
    start: str | date | None = None,
    end: str | date | None = None,
    as_of: str | date | None = None,       # None = 最新重述
    strict_pit: bool = False,
    wide: bool = True,
) -> pl.DataFrame:
    ...
```

职责：

1. 解析指标注册表，收集依赖的 `item_code`；
2. 从 `fsi_single_quarter` 或 `load()` 取数；
3. 按 `kind` 计算单季值；
4. 计算 `yoy` / `qoq`（按 `compare` 选择 pct/pp）；
5. 返回宽表：`symbol, report_period, qidx, <metrics>, <metrics>_yoy, <metrics>_qoq`。

### 7.2 输出 schema

| 列 | 说明 |
|---|---|
| `symbol` | 规范证券代码 |
| `report_period` | `YYYYQn` |
| `qidx` | `year*4 + quarter` |
| `<metric>` | 单季值/期末值/比率 |
| `<metric>_yoy` | 同比（pct 或 pp） |
| `<metric>_qoq` | 环比（pct 或 pp） |
| `announce_date` / `evidence` | 版本信息（可选） |

### 7.3 `screen_quarterly()` API

```python
def screen_quarterly(
    report_period: str,
    conditions: Sequence[MetricCondition],
    *,
    universe: str = "all_a_non_financial",
    as_of: str | date | None = None,
    rank_by: Sequence[str] = ("revenue_yoy", "gross_margin_change_pp"),
    limit: int | None = None,
) -> pl.DataFrame:
    ...
```

- `conditions` 是 `(metric, op, threshold)`；例如 `("revenue_yoy", ">", 0)`。
- 复用 `quarterly_metrics()`，再叠加 `instruments`/`trading_status`/`industry_members` 过滤。
- 输出列与 SQL 模板一致。

### 7.4 扩展到估值/行情/股本/行业

| 指标来源 | 连接方式 | 例子 |
|---|---|---|
| `financial_statement_items` | `symbol + report_period` | 营收、净利润、毛利率 |
| `valuation_metrics` | `symbol + 报告期末前最后一个交易日` | PE/PB、市值 |
| `daily_bars` | `symbol + 报告期末前最后一个交易日` | 收盘价、区间收益 |
| `share_structure` | `symbol + change_date <= 报告期末` 取最新 | 总股本、流通股本、每股指标 |
| `industry_members` | `symbol + as_of_date` 取报告期末/最新快照 | 行业中位数、行业分位 |

- 对 `market` 指标，先找报告期末前最后一个交易日，再取该日估值/行情，避免用未来数据。
- 对 `industry_relative`，用报告期末的行业快照，不要用今天的行业分类回看历史。
- 对 `per_share`，没有加权股本时用期末股本近似，并在结果中标注。

---

## 8. 接口与模板

### 8.1 SQL 参数

| 参数 | 示例 | 说明 |
|---|---|---|
| `cur_period` | `2026Q3` | 本期报告期 |
| `ly_period` | `2025Q3` | 去年同期 |
| `period_end` | `2026-09-30` | 股票池上市/退市判断 |
| `screen_as_of` | `2026-12-05` | ST/停牌、行业快照截止日 |
| `min_revenue_yoy` | `0` | 营收同比阈值 |
| `min_gm_change_pp` | `0` | 毛利率变化阈值 |

### 8.2 Notebook 结构

**单股票历史** `single_stock_quarterly.ipynb`：

1. 参数：`symbol`、起止报告期、指标列表、最新重述/PIT；
2. 数据就绪检查；
3. 调用 `quarterly_metrics()` 或执行单股票 SQL；
4. 展示表格/折线图；
5. 导出 CSV/Parquet。

**全市场选股** `screen_quarterly_growth.ipynb`：

1. 参数：报告期、阈值、股票池、排名；
2. 数据就绪检查；
3. 执行选股 SQL 或 `screen_quarterly()`；
4. 展示 Top N、命中数、缺失成本/剔除金融/ST 统计；
5. 导出 CSV/Parquet。

### 8.3 命令行

```bash
# 短 SQL 可直接执行
cne query --config configs/cnequity.toml --sql "SELECT ..."

# 长 SQL 建议在 Notebook/Python 中读取文件后执行，避免 shell 引号问题
```

### 8.4 文件路径

| 文件 | 说明 |
|---|---|
| `scripts/research/single_stock_quarterly.ipynb` | 单股票历史 |
| `scripts/research/screen_quarterly_growth.sql` | 选股 SQL 模板 |
| `scripts/research/screen_quarterly_growth.ipynb` | 选股 Notebook |
| `metrics/financial_metrics.yml` | 指标注册表 |
| `src/cnequity/research/financial_metrics.py` | 可选 Python 助手 |

---

## 9. 非功能需求

### 9.1 性能

- FSI 按 `report_period` 分区；查询只读需要的报告期和 `item_code`，扫描量小。
- `fsi_single_quarter` 的窗口函数在 DuckDB 内完成，不需要 Python 逐股票循环。
- 单股票历史通常毫秒级；全市场选股秒级到十几秒。
- 高频场景可物化 `financial_metrics_quarterly` 或按报告期缓存。

### 9.2 正确性

- 先累计转单季，再算同比/环比；Q1 不减。
- 缺季度时返回 `NULL`，不能跨季硬减。
- 最新重述按 `announce_date/evidence/fetched_at` 去重；严格 PIT 需显式截断。
- 毛利率需要 `revenue_q > 0` 且 `cost_q` 非空。
- 比率类指标用单季组件重算，不直接减源端累计比率。
- 金融股默认剔除；行业名称需按湖里实际值调整。

### 9.3 可复现

- 记录 `config_path`、报告期、阈值、`data_version`/`revision`。
- 严格回测时使用 `as_of` / `announce_date` 过滤，或 `load(..., pit_mode="strict")`。
- 不把“最新重述”结果当作历史 PIT 结果。

### 9.4 安全

- 只读 SQL；不写湖、不发起回填。
- 公式解析使用白名单，不执行任意用户输入。
- 导出写到用户指定目录；不要写 `lake/data`。

---

## 10. 风险与边界

| 风险 | 影响 | 应对 |
|---|---|---|
| 湖里没有 2026Q3 | 返回空结果 | 先跑数据就绪检查；用 `cne backfill financial_statement_items` 补齐 |
| `operating_cost` 缺失 | 毛利率为空，股票被排除 | 结果统计单独计数；金融股默认剔除 |
| 金融行业名称不一致 | 金融股可能漏剔除 | 维护 `regexp_matches` 关键词；或改用行业白名单 |
| ST/停牌快照滞后 | 可能纳入已停牌/ST 股票 | 使用最新 `trading_status`；结果标注状态日期 |
| 最新重述 vs PIT | 不能直接用于严格回测 | 回测加 `announce_date <= as_of`；记录版本 |
| 缺季度 | 单季/同比/环比错误 | 只有 `qidx` 差 1/4 才计算；否则 `NULL` |
| 负营收/零营收 | 比率无意义 | `revenue_q > 0` 才计算；负数不参与 |
| 源端累计比率 | 直接相减会错 | 优先用组件重算；否则标注“累计比率” |
| 每股指标股本变化 | 近似误差 | 使用期末股本并标注；有加权股本时替换 |
| 行业快照时点 | 历史行业错配 | 用报告期末/对应日期的行业快照 |
| 排名口径主观 | 结果顺序不同 | 默认双指标排序；可改综合分 |

**待确认项**

- 金融行业关键词是否按你的行业源（东财/申万）调整；
- 是否需要严格 PIT；
- 是否需要综合评分；
- 是否需要物化 `financial_metrics_quarterly`。

---

## 11. 验证与自检

### 11.1 测试用例

| 用例 | 预期 |
|---|---|
| 四个报告期齐全 | 返回命中/序列 |
| 缺 2025Q2 | 数据就绪 SQL 报缺；单季/同比为空 |
| Q1 单季 | 直接等于累计，不减上一年 Q4 |
| 缺季度 | 单季/环比返回 `NULL`，不跨季硬减 |
| `operating_cost` 为空 | 不参与毛利率条件 |
| 银行/券商 | 被行业过滤剔除 |
| ST/停牌 | 被状态过滤剔除 |
| 营收同比正、毛利率变化负 | 不命中 |
| 营收同比负、毛利率变化正 | 不命中 |
| 两项都正 | 命中并按排名输出 |
| 最新重述 vs PIT | 两个口径结果可解释、可追溯 |

### 11.2 已完成验证

- `fsi_single_quarter` 视图已在 DuckDB 内存样本中验证：Q1 直接用累计，Q2–Q4 正确相减。
- 单股票序列已在 DuckDB 内存样本中验证：营收/毛利率/同比/环比输出正确。
- 全市场选股 SQL 已在 DuckDB 内存样本中验证：命中 1 只；金融、ST、缺成本、负增长样本均被排除。

### 11.3 设计自检

**一致性**
- [x] 使用现有 DuckDB 视图与数据集名，不新增湖表。
- [x] 字段名与 FSI/instruments/trading_status/industry_members 一致。
- [x] 命名与项目风格一致（snake_case、SQL 模板）。

**完整性**
- [x] 覆盖单股票历史、全市场选股、指标扩展。
- [x] 覆盖 Q1、缺季度、成本为空、金融/ST/停牌、无命中、SQL 错误。
- [x] 澄清记录已落实到设计。

**可行性**
- [x] 只用 DuckDB/Polars/SQL，不引入新技术。
- [x] 可直接在 `cne query --sql` 或 Notebook 中执行。
- [x] 不修改湖，不需要重新跑衍生任务。

---

## 12. 实施计划

| 阶段 | 内容 | 产出 |
|---|---|---|
| 1 | `fsi_single_quarter` 视图 + 单股票历史 SQL/Notebook | 单股票时间序列 |
| 2 | 指标注册表 + `quarterly_metrics()` | 任意指标组合 |
| 3 | 全市场选股 SQL/Notebook + 股票池过滤 | 选股中心 |
| 4 | 扩展估值/行情/股本/行业指标 | 更多指标 |
| 5 | 高频场景物化宽表/视图 | 性能优化 |

---

## 13. 附录

### A. 单季度公式

| 报告期 | 单季度值 |
|---|---|
| Q1 | `cum(Q1)` |
| Q2 | `cum(Q2) − cum(Q1)` |
| Q3 | `cum(Q3) − cum(Q2)` |
| Q4 | `cum(Q4) − cum(Q3)` |

### B. 常用指标示例

| 指标 | 公式/科目 | 类型 |
|---|---|---|
| 营收 | `revenue` | flow |
| 毛利 | `revenue - operating_cost` | flow |
| 毛利率 | `(revenue - operating_cost) / revenue` | ratio |
| 净利率 | `net_profit / revenue` | ratio |
| 三费费用率 | `(sale_expense + manage_expense + finance_expense) / revenue` | ratio |
| 经营现金流 | `net_cash_operate` | flow |
| 自由现金流 | `net_cash_operate - capex` | flow |
| 资产负债率 | `total_liabilities / total_assets` | ratio（期末值） |
| EPS（近似） | `net_profit_q / total_shares` | per_share |
| PE(TTM) | `valuation_metrics.pe_ttm` | market |
| 市值 | `valuation_metrics.total_mv` | market |

### C. 关键文件

| 文件 | 用途 |
|---|---|
| `src/cnequity/domain/schemas.py` | FSI/instruments/trading_status/industry_members/valuation_metrics schema |
| `src/cnequity/domain/financial_items.py` | `revenue` / `operating_cost` 等 item_code 定义 |
| `src/cnequity/domain/financial_statements.py` | PIT vintage/evidence 规则 |
| `src/cnequity/query/views.py` | DuckDB 只读视图 |
| `src/cnequity/query/reader.py` | `load()` / `scan()` / PIT / revision |
| `src/cnequity/cli/consume_cmds.py` | `cne query --sql` |
| `src/cnequity/serve/app.py` | 现有 FastAPI 服务（本次不扩展） |
| `src/cnequity/mcp_server/catalog.py` | 现有 MCP 工具（本次不扩展） |

### D. 术语

| 术语 | 说明 |
|---|---|
| 累计值 | 年初至今的利润表/现金流量表口径 |
| 单季度值 | 本期累计减去上一期累计（Q1 除外） |
| 最新重述 | 同一报告期取最新披露/最高证据/最新抓取的版本 |
| 严格 PIT | 按 `as_of` 只看当时已披露的版本 |
| flow | 期间流量，需要累计转单季 |
| stock | 时点存量，使用期末值 |
| ratio | 由组件计算的比率，用单季组件重算 |
| reported_ratio | 源端直接给出的比率，通常不直接相减 |

### E. 参考资料

- `docs/zh/datasets/schema.md` 的 `financial_statement_items` 段
- `docs/zh/datasets/query-guide.md` 的 PIT 说明
- `docs/tech-design/tech-design-cnequity-architecture-20261204.md`
- `docs/tech-design/cnequity-dataset-lineage-20261204.md`
- `docs/tech-design/tech-design-stock-screener-20261205.md`（本设计的前置版本）

---

**文档生成信息**

- 生成工具：prd-to-tech-design skill
- 扫描范围：`domain/schemas.py`、`domain/financial_items.py`、`domain/financial_statements.py`、`query/views.py`、`query/reader.py`、`cli/consume_cmds.py`、`docs/zh/datasets/*`
- 维护者：CNEquity 维护者
- 审核状态：待审核
- 使用模板：详细模板（SQL/Notebook + Python 指标助手）
