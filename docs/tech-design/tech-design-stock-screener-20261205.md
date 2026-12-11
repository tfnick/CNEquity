---
需求名称: CNEquity 选股中心（单季度营收与毛利率同比提升）
PRD 来源: 对话输入
生成时间: 2026-12-05
项目路径: D:\datalake\app\CNEquity
技术栈: Python 3.11+、DuckDB、Polars、SQL、Jupyter/Notebook
模板类型: 详细模板（SQL/Notebook 定制）
澄清记录: 4
文档版本: v1.0
---

# CNEquity 选股中心（单季度营收与毛利率同比提升）

> 目标：在现有数据湖之上，先以 **DuckDB SQL + Notebook 模板** 的方式实现一个可复用的选股中心。
> 示例需求：查询 **2026Q3 单季度营收同比提升、且单季度毛利率同比提升** 的 A 股（非金融、非 ST/停牌）。
>
> 本文只设计查询模板与运行方式，**不新增服务、不修改湖表结构、不新增数据集**。

---

## 目录

- [1. 需求概述](#1-需求概述)
- [2. 约束条件](#2-约束条件)
- [3. 架构设计](#3-架构设计)
- [4. 关键设计](#4-关键设计)
- [5. 接口与模板设计](#5-接口与模板设计)
- [6. 非功能需求](#6-非功能需求)
- [7. 风险点与待确认项](#7-风险点与待确认项)
- [8. 验证与自检](#8-验证与自检)
- [9. 开发排期](#9-开发排期)
- [10. 附录](#10-附录)

---

## 1. 需求概述

### 1.1 背景与价值

CNEquity 已经提供：

- `financial_statement_items`：按 `(symbol, report_period, statement_type, item_code, announce_date)` 组织的财务报表长表，包含 `revenue`（营业总收入）与 `operating_cost`（营业成本）；
- `instruments`：证券主数据（名称、交易所、`asset_type`、上市/退市日）；
- `trading_status`：每日交易状态与 ST/风险警示；
- `industry_members`：行业分类快照（含 `l1/l2/l3`）；
- DuckDB 只读视图与 `cne query --sql`，可以直接做 SQL 分析。

因此，选股中心不必先建新服务；**先把“正确的单季度指标 + 股票池过滤”固化成 SQL/Notebook 模板**，是最小、可验证、可复用的路径。

### 1.2 核心需求

1. 输入报告期（示例 `2026Q3`）与阈值；
2. 取 `revenue` / `operating_cost`，把**累计值转成单季度值**；
3. 计算单季度营收同比、单季度毛利率同比变化；
4. 过滤股票池：全 A、非金融、非 ST、非停牌；
5. 输出命中列表：代码、名称、行业、单季营收、营收同比、单季毛利率、毛利率变化、排名；
6. 输出可导出为 DataFrame / CSV / Parquet；
7. 数据缺失时安全失败，并给出补齐数据的具体命令。

### 1.3 非目标

- 不做实时行情选股；
- 不做前端页面/HTTP 服务（本次只交付 SQL/Notebook 模板）；
- 不做回测、组合优化、交易执行；
- 不修改湖表 schema，不新增派生数据集；
- 不把“最新重述”当作严格 PIT（严格 PIT 作为可选扩展）。

### 1.4 澄清记录

| 问题 | 用户选择 | 设计影响 |
|---|---|---|
| 产品形态 | **先做 SQL/Notebook 模板** | 不新增 CLI/HTTP；交付 `.sql` 与 `.ipynb` 模板 |
| “提升”口径 | **同比 YoY** | 2026Q3 单季 vs 2025Q3 单季；环比不参与筛选 |
| 股票池/PIT | **全 A 非金融 + 最新重述** | 剔除金融、ST/停牌；对同一报告期取最新重述值 |
| 结果输出 | **命中列表 + 指标 + 排名** | 输出代码、名称、行业、指标、排名，可导出 |

### 1.5 变更类型标识

| 标识 | 内容 | 说明 |
|---|---|---|
| 🆕 新增 | `scripts/research/screen_quarterly_growth.sql` | 单季度 YoY 选股 SQL 模板 |
| 🆕 新增 | `scripts/research/screen_quarterly_growth.ipynb` | 参数化执行、展示与导出 |
| 🆕 可选 | `fsi_single_quarter` 视图 | 固化累计转单季逻辑，供多次复用 |
| ⚠️ 兼容 | 现有湖表、schema、视图 | 只读查询，不改任何已发布数据 |
| ❌ 不变 | `financial_statement_items` 等数据集 | 不新增数据集、不改主键 |

---

## 2. 约束条件

### 2.1 技术约束

- 只使用现有技术栈：**DuckDB + Polars + SQL**；不引入新数据库或新 ETL 框架。
- 只读：查询不得写湖、不得触发 `cne backfill`（补齐数据由用户显式执行）。
- 复用现有视图：`financial_statement_items`、`instruments`、`trading_status`、`industry_members` 均由 `query/views.py` 提供。
- 财务数据是**累计口径**：Q2/Q3 的利润表与现金流量表是年初至今累计，必须先转单季。

### 2.2 数据约束

- `financial_statement_items` 必须已有四个报告期：
  - 本期：`2026Q3`
  - 本期上一季：`2026Q2`
  - 去年同期：`2025Q3`
  - 去年同期上一季：`2025Q2`
- 需要 `revenue` 与 `operating_cost` 两个 `item_code`；`operating_cost` 缺失的股票不参与毛利率条件。
- 2026Q3 报告应在 2026-10-31 前披露；若湖里没有，先补齐。
- 你当前湖的 L3（基本面）为空，直接运行会返回空结果；这是**数据就绪问题**，不是查询逻辑问题。

### 2.3 口径约束

- “最新重述”：同一 `(symbol, report_period, item_code)` 取 `announce_date` 最新、`evidence` 最高、`fetched_at` 最新的版本。
- “严格 PIT”是可选扩展：在 `latest` CTE 中增加 `announce_date <= as_of`，并配合 `pit_mode="strict"` 的语义。
- 金融股（银行/券商/保险/多元金融）的 `operating_cost` 与一般工商业不可比，默认剔除；行业名称需按湖里的实际 `l1_name/l2_name/l3_name` 调整。
- ST/停牌按**最新交易状态快照**过滤；如果某只股票没有状态行，模板默认保留（`coalesce` 为正常），结果中可标注“状态未知”。

---

## 3. 架构设计

### 3.1 系统架构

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

package "现有数据湖（只读）" {
  [financial_statement_items\n营业收入 / 营业成本] as FSI
  [instruments\n证券主数据] as INST
  [trading_status\nST / 停牌状态] as STATUS
  [industry_members\n行业分类] as IND
  database "DuckDB 只读视图\nquery/views.py" as VIEWS
}

package "本次新增：选股模板" #D5F5E3 {
  [🆕 screen_quarterly_growth.sql\n单季度 YoY 筛选] as SQL #D5F5E3
  [🆕 screen_quarterly_growth.ipynb\n参数 / 执行 / 导出] as NB #D5F5E3
  [🆕 可选：fsi_single_quarter 视图\n复用单季指标] as SQ #D5F5E3
}

package "输出" {
  [命中列表 + 指标 + 排名\nDataFrame / CSV / Parquet] as OUT
}

FSI --> VIEWS
INST --> VIEWS
STATUS --> VIEWS
IND --> VIEWS
VIEWS --> SQL
SQL --> NB
SQ --> SQL
NB --> OUT

note right of SQL
  只读查询
  不改湖、不改 schema
end note
@enduml
```

### 3.2 模块与文件

| 类型 | 文件 | 职责 |
|---|---|---|
| 🆕 SQL 模板 | `scripts/research/screen_quarterly_growth.sql` | 数据就绪检查 + 单季指标 + 筛选 + 排名 |
| 🆕 Notebook | `scripts/research/screen_quarterly_growth.ipynb` | 设置参数、执行 SQL、展示/导出结果 |
| 🆕 可选视图 | Notebook/SQL 内创建 `fsi_single_quarter` | 固化“累计转单季”逻辑，供多次复用 |
| 复用 | `query/views.py` | DuckDB 只读视图 |
| 复用 | `query/reader.py` | 如需 Python 侧读取，使用 `load()` |
| 复用 | `cli/consume_cmds.py` | `cne query --sql` 执行入口 |

### 3.3 数据流

```mermaid
graph TD
    A(["开始：报告期 2026Q3"]) --> B["数据就绪检查<br/>2026Q3/2026Q2/2025Q3/2025Q2"]:::new
    B --> C{"四个报告期齐全?"}
    C -->|"否"| D(["停止：提示 cne backfill financial_statement_items"]):::new
    C -->|"是"| E["读取 FSI<br/>revenue / operating_cost"]:::new
    E --> F["按最新重述去重<br/>announce_date/evidence/fetched_at"]:::new
    F --> G["透视累计值<br/>revenue_cum / cost_cum"]:::new
    G --> H["累计转单季<br/>Q3 - Q2"]:::new
    H --> I["计算营收 YoY<br/>与毛利率变化"]:::new
    I --> J["关联 instruments / trading_status / industry_members"]:::new
    J --> K["过滤：全A非金融<br/>非ST/停牌、cost 非空"]:::new
    K --> L{"有命中?"}
    L -->|"是"| M["按营收 YoY / 毛利率变化排序"]:::new
    M --> N(["输出命中列表 + 指标 + 排名"]):::new
    L -->|"否"| O(["返回空结果 + 原因统计"]):::new
    B -.->|"SQL错误/视图缺失"| P(["提示检查配置与湖目录"]):::new

    classDef new fill:#D5F5E3,stroke:#27AE60,color:#1D6A38
    classDef modified fill:#FFF9C4,stroke:#F39C12,color:#7D5500
```

---

## 4. 关键设计

### 4.1 数据来源与血缘

| 数据 | 用途 | 关键列 |
|---|---|---|
| `financial_statement_items` | 营收、营业成本、报告期、重述版本 | `symbol`、`report_period`、`statement_type`、`item_code`、`item_value`、`announce_date`、`evidence`、`fetched_at` |
| `instruments` | 股票池、名称、交易所、上市/退市 | `symbol`、`name`、`exchange`、`asset_type`、`list_date`、`delist_date` |
| `trading_status` | 剔除 ST/停牌 | `symbol`、`trade_date`、`status`、`risk_warning` |
| `industry_members` | 行业展示与金融股剔除 | `symbol`、`classification_system`、`as_of_date`、`l1/l2/l3_name` |

单季度指标不来自新的派生数据集，而是**查询时从 FSI 长表计算**；这样不会为了一个选股条件新增需要长期维护的湖表。

### 4.2 单季度指标公式

中国上市公司利润表/现金流量表按**年初至今累计**披露：

| 报告期 | 单季度值 |
|---|---|
| Q1 | `cum(Q1)` |
| Q2 | `cum(Q2) − cum(Q1)` |
| Q3 | `cum(Q3) − cum(Q2)` |
| Q4 | `cum(Q4) − cum(Q3)` |

因此本次 `2026Q3` 的单季营收：

```
revenue_q_2026Q3 = revenue_cum_2026Q3 − revenue_cum_2026Q2
revenue_q_2025Q3 = revenue_cum_2025Q3 − revenue_cum_2025Q2
```

单季毛利率：

```
gross_margin_q = (revenue_q − cost_q) / revenue_q
```

同比：

```
revenue_yoy = (revenue_q_2026Q3 − revenue_q_2025Q3) / revenue_q_2025Q3
gross_margin_change_pp = gross_margin_q_2026Q3 − gross_margin_q_2025Q3
```

筛选条件：

```
revenue_yoy > 0 AND gross_margin_change_pp > 0
```

### 4.3 最新重述 vs 严格 PIT

- **本次选择：最新重述**。同一 `(symbol, report_period, item_code)` 取：
  1. `announce_date` 最新；
  2. `evidence` 最高；
  3. `fetched_at` 最新。
- 严格 PIT 只需在 `latest` CTE 增加 `AND announce_date <= DATE '2026-10-31'`（或你的研究截止日），并接受“当时可能还没有最新重述值”。
- 结果中建议保留 `announce_date`/`evidence`/`fetched_at`（或至少 `data_version`），便于审计“这个数字是哪一版”。

### 4.4 股票池与过滤

| 过滤 | 规则 | 说明 |
|---|---|---|
| 全 A | `instruments.asset_type = 'stock'`，`exchange in ('SH','SZ','BJ')` | 排除 ETF/LOF/CDR |
| 上市状态 | `list_date <= 2026-09-30` 且 `delist_date is null or >= 2026-09-30` | 报告期末已上市、未退市 |
| 非 ST | 最新 `trading_status.risk_warning = false`（`coalesce`） | 缺失状态默认视为正常，结果可标注 |
| 非停牌 | 最新 `trading_status.status = 'normal'`（`coalesce`） | 缺失状态默认视为正常 |
| 非金融 | 最新 `industry_members` 的 `l1/l2/l3_name` 不含“银行/保险/证券/非银金融/多元金融” | 名称按湖里实际值调整 |
| 毛利率可算 | `revenue_q > 0` 且 `cost_q` 非空 | 成本缺失/营收非正的股票不参与毛利率条件 |

> 说明：东财行业名称可能随分类体系变化；模板把“金融行业关键词”放在一个可修改的 `regexp_matches` 里，不硬编码到 Python。

### 4.5 排名

默认排名：

```
ORDER BY revenue_yoy DESC, gross_margin_change_pp DESC, symbol
```

即“营收同比优先，毛利率变化次之”。如果希望等权综合分，可在 Notebook 中加：

```
score = 0.5 * percent_rank(revenue_yoy) + 0.5 * percent_rank(gross_margin_change_pp)
```

排名只是展示顺序，不改变命中条件；阈值（默认 0）可在 SQL/Notebook 顶部修改。

---

## 5. 接口与模板设计

### 5.1 SQL 参数

| 参数 | 示例 | 说明 |
|---|---|---|
| `cur_period` | `2026Q3` | 本期报告期 |
| `cur_prev_period` | `2026Q2` | 本期上一季（用于累计转单季） |
| `ly_period` | `2025Q3` | 去年同期 |
| `ly_prev_period` | `2025Q2` | 去年同期上一季 |
| `period_end` | `2026-09-30` | 股票池的上市/退市判断日 |
| `screen_as_of` | `2026-12-05` | 最新 ST/停牌、行业快照的截止日 |
| `min_revenue_yoy` | `0` | 营收同比阈值 |
| `min_gm_change_pp` | `0` | 毛利率变化阈值（比例，非百分数） |

### 5.2 完整 DuckDB SQL 模板

```sql
-- ============================================================
-- 单季度营收 & 毛利率同比提升选股（示例：2026Q3）
-- 只读查询；不改湖。参数按需修改。
-- ============================================================

WITH latest AS (
  SELECT
    symbol, report_period, item_code, item_value,
    announce_date, evidence, fetched_at
  FROM financial_statement_items
  WHERE statement_type = 'income'
    AND item_code IN ('revenue', 'operating_cost')
    AND report_period IN ('2026Q3', '2026Q2', '2025Q3', '2025Q2')
    -- 最新重述：不按 announce_date 截断
    -- 严格 PIT 时改为：AND announce_date <= DATE '2026-10-31'
  QUALIFY row_number() OVER (
    PARTITION BY symbol, report_period, item_code
    ORDER BY announce_date DESC NULLS LAST,
             evidence DESC NULLS LAST,
             fetched_at DESC NULLS LAST
  ) = 1
),

pivoted AS (
  SELECT
    symbol,
    report_period,
    max(CASE WHEN item_code = 'revenue' THEN item_value END) AS revenue_cum,
    max(CASE WHEN item_code = 'operating_cost' THEN item_value END) AS cost_cum
  FROM latest
  GROUP BY symbol, report_period
),

q3 AS (
  SELECT
    cur.symbol,
    cur.revenue_cum - cur_prev.revenue_cum AS revenue_q_cur,
    cur.cost_cum    - cur_prev.cost_cum    AS cost_q_cur,
    ly.revenue_cum  - ly_prev.revenue_cum  AS revenue_q_ly,
    ly.cost_cum     - ly_prev.cost_cum     AS cost_q_ly
  FROM pivoted cur
  JOIN pivoted cur_prev
    ON cur_prev.symbol = cur.symbol AND cur_prev.report_period = '2026Q2'
  JOIN pivoted ly
    ON ly.symbol = cur.symbol AND ly.report_period = '2025Q3'
  JOIN pivoted ly_prev
    ON ly_prev.symbol = cur.symbol AND ly_prev.report_period = '2025Q2'
  WHERE cur.report_period = '2026Q3'
),

scored AS (
  SELECT
    *,
    CASE WHEN revenue_q_ly > 0
         THEN (revenue_q_cur - revenue_q_ly) / revenue_q_ly
    END AS revenue_yoy,
    CASE WHEN revenue_q_cur > 0
         THEN (revenue_q_cur - cost_q_cur) / revenue_q_cur
    END AS gross_margin_cur,
    CASE WHEN revenue_q_ly > 0
         THEN (revenue_q_ly - cost_q_ly) / revenue_q_ly
    END AS gross_margin_ly
  FROM q3
),

with_change AS (
  SELECT
    *,
    gross_margin_cur - gross_margin_ly AS gross_margin_change_pp
  FROM scored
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
FROM with_change m
JOIN inst i
  ON i.symbol = m.symbol
LEFT JOIN status_latest s
  ON s.symbol = m.symbol
LEFT JOIN industry_latest ind
  ON ind.symbol = m.symbol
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

### 5.3 数据就绪检查 SQL

在跑选股 SQL 之前，先确认四个报告期都有数据：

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

- 如果缺少 2026Q3/2026Q2/2025Q3/2025Q2，先补齐：
  ```bash
  cne backfill financial_statement_items --start 2025-01-01 --end 2026-12-31 --source tdx_fin
  ```
  或使用 `--source eastmoney_f10`（只补 F10 缺失的期间）。
- 你当前湖的 L3 为空，直接跑会返回空结果；这是数据未就绪，不是 SQL 错误。

### 5.4 Notebook 结构

建议 `scripts/research/screen_quarterly_growth.ipynb`：

| Cell | 内容 |
|---|---|
| 1 | 参数：`config_path`/`data_root`、报告期、阈值、`top_n` |
| 2 | 连接 DuckDB：`views_connection(cfg)`；运行数据就绪 SQL |
| 3 | 若数据缺失，打印补齐命令并停止 |
| 4 | 运行选股 SQL，转成 Polars DataFrame |
| 5 | 展示 Top N，打印命中数、缺失 `cost` 数、剔除金融/ST 数 |
| 6 | 导出 CSV/Parquet（可选） |

Notebook 连接示例：

```python
from contextlib import closing
import polars as pl
from cnequity.query.views import views_connection
from cnequity.query.reader import resolve_config

cfg = resolve_config(config_path="configs/cnequity.toml")
with closing(views_connection(cfg)) as con:
    df = pl.from_arrow(con.sql(SQL).to_arrow_table())
print(df.head(20))
```

### 5.5 命令行运行

```bash
# 只跑 SQL（把文件内容传入；Windows 下建议用 Python/Notebook 读取文件）
cne query --config configs/cnequity.toml --sql "$(cat scripts/research/screen_quarterly_growth.sql)"
```

> 如果 SQL 较长，推荐在 Notebook 或 Python 里读取 `.sql` 文件后执行，避免 shell 引号问题。

---

## 6. 非功能需求

### 6.1 性能

- `financial_statement_items` 按 `report_period` 分区；SQL 只读 4 个报告期、2 个 `item_code`，扫描量很小。
- `QUALIFY` + 窗口函数在 DuckDB 内完成，不需要 Python 逐只股票循环。
- `instruments`/`trading_status`/`industry_members` 的关联都是小表/最新快照。
- 预计全市场选股在秒级到十几秒；若频繁运行，可把 `with_change` 之后的结果物化成 DuckDB 表或视图。

### 6.2 正确性

- 先做累计转单季，再算同比；不能直接用 `cum(Q3)` 与 `cum(Q3)` 比。
- 最新重述按 `announce_date/evidence/fetched_at` 去重；严格 PIT 需显式截断。
- 毛利率需要 `revenue_q > 0` 且 `cost_q` 非空；金融股默认剔除。
- 缺失的报告期用 inner join 排除，避免用不完整的前值硬减。

### 6.3 可复现

- 在 Notebook 中记录：`config_path`、查询时间、报告期、阈值、`data_version`/`revision`（如需要）。
- 如需严格复现，给 `financial_statement_items` 读加 `revision` 或 `as_of` 条件（`load()` 支持 `revision`/`as_of`；SQL 需自行加 `announce_date` 过滤）。

### 6.4 安全

- 只读 SQL；不写湖、不发起回填。
- 如需导出，写到用户指定目录；不要写 `lake/data`。
- 不包含 token/凭证。

---

## 7. 风险点与待确认项

| 风险 | 影响 | 应对 |
|---|---|---|
| 湖里没有 2026Q3 | 返回空结果 | 先跑数据就绪检查；用 `cne backfill financial_statement_items` 补齐 |
| `operating_cost` 缺失 | 毛利率为空，股票被排除 | 结果统计中单独计数；金融股本就默认剔除 |
| 金融行业名称不一致 | 金融股可能漏剔除 | 维护 `regexp_matches` 关键词；或改用 `profile`/行业白名单 |
| ST/停牌快照滞后 | 可能把已停牌/ST 股票纳入 | 使用最新 `trading_status`；在结果中标注状态来源日期 |
| 最新重述 vs PIT | 不能直接用于严格回测 | 回测时加 `announce_date <= as_of`，并记录 `announce_date` |
| 负营收/零营收 | 毛利率/YoY 无意义 | `revenue_q > 0` 才计算；负数不参与 |
| 报告期字符串变化 | SQL 过滤失效 | 统一 `YYYYQn` 格式；参数化报告期 |
| 排名口径主观 | 结果顺序不同 | 默认“营收同比优先、毛利率变化次之”，可在 Notebook 改综合分 |

**待确认项**

- 金融行业关键词是否需要按你的行业源（东财/申万）调整；
- 是否需要把“最新重述”改为“严格 PIT”；
- 是否需要把排名改为等权综合分；
- 是否需要把结果物化成 `fsi_single_quarter` 表/视图。

---

## 8. 验证与自检

### 8.1 测试用例（手工/SQL）

| 用例 | 预期 |
|---|---|
| 2026Q3/2026Q2/2025Q3/2025Q2 齐全 | 返回命中列表与指标 |
| 缺 2025Q2 | 数据就绪 SQL 报缺；选股 SQL 返回空 |
| 某股票 `operating_cost` 为空 | 不进入命中列表 |
| 某银行为东财 L1“银行” | 被行业过滤剔除 |
| 某股票 `risk_warning=true` | 被 ST 过滤剔除 |
| 某股票 `status='suspended'` | 被停牌过滤剔除 |
| 营收同比为正、毛利率变化为负 | 不命中 |
| 营收同比为负、毛利率变化为正 | 不命中 |
| 两项都为正 | 命中，按营收同比/毛利率变化排序 |

> 已用 DuckDB 内存样本执行本 SQL：样本中 **1 只**满足双条件；金融股、ST 股、缺 `operating_cost` 的股票、营收负增长的股票均被正确排除。

### 8.2 设计自检

**一致性**
- [x] 使用现有 DuckDB 视图与数据集名，不新增 schema。
- [x] 字段名与 `financial_statement_items`/`instruments`/`trading_status`/`industry_members` 一致。
- [x] 命名与项目风格一致（snake_case、SQL 模板）。

**完整性**
- [x] 覆盖报告期、单季转换、YoY、毛利率、股票池、行业、ST/停牌、排名、导出。
- [x] 覆盖缺失数据、成本为空、无命中、SQL 错误等异常路径。
- [x] 澄清记录已落实到设计。

**可行性**
- [x] 只用 DuckDB/Polars/SQL，不引入新技术。
- [x] 可直接在 `cne query --sql` 或 Notebook 中执行。
- [x] 不修改湖，不需要重新跑衍生任务。

---

## 9. 开发排期

| 阶段 | 任务 | 产出 |
|---|---|---|
| 1 | 数据就绪检查 SQL + 单季指标 SQL | `screen_quarterly_growth.sql` 初版 |
| 2 | 股票池/行业/ST 过滤 + 排名 | SQL 终版 |
| 3 | Notebook 参数化、展示、CSV/Parquet 导出 | `screen_quarterly_growth.ipynb` |
| 4 | 用 2026Q3 真实数据验收；补边界用例 | 验收记录 |

> 本次不新增服务，工作量主要在 SQL 口径与数据就绪验证。

---

## 10. 附录

### A. 通用累计转单季规则

| 报告期 | 单季度值 |
|---|---|
| Q1 | `cum(Q1)` |
| Q2 | `cum(Q2) − cum(Q1)` |
| Q3 | `cum(Q3) − cum(Q2)` |
| Q4 | `cum(Q4) − cum(Q3)` |

本模板固定 Q3；如果改为 Q1/Q2/Q4，按上表调整 `q3` CTE 的减项。

### B. 关键文件

| 文件 | 用途 |
|---|---|
| `src/cnequity/domain/schemas.py` | FSI/instruments/trading_status/industry_members schema 与主键 |
| `src/cnequity/domain/financial_items.py` | `revenue` / `operating_cost` 等 item_code 定义 |
| `src/cnequity/query/views.py` | DuckDB 只读视图 |
| `src/cnequity/query/reader.py` | `load()`/`scan()`，严格 PIT 的 Python 侧入口 |
| `src/cnequity/cli/consume_cmds.py` | `cne query --sql` |
| `src/cnequity/serve/app.py` | 现有 FastAPI 服务（本次不扩展） |
| `src/cnequity/mcp_server/catalog.py` | 现有 MCP 工具（本次不扩展） |

### C. 术语

| 术语 | 说明 |
|---|---|
| 累计值 | 年初至今的利润表/现金流量表口径 |
| 单季度值 | 本期累计减去上一期累计（Q1 除外） |
| 最新重述 | 同一报告期取最新披露/最高证据/最新抓取的版本 |
| 严格 PIT | 按 `as_of` 只看当时已披露的版本 |
| 毛利率 | `(营业收入 − 营业成本) / 营业收入` |

### D. 参考资料

- `docs/zh/datasets/schema.md` 的 `financial_statement_items` 段
- `docs/zh/datasets/query-guide.md` 的 PIT 说明
- `docs/tech-design/tech-design-cnequity-architecture-20261204.md`
- `docs/tech-design/cnequity-dataset-lineage-20261204.md`

---

**文档生成信息**

- 生成工具：prd-to-tech-design skill
- 扫描范围：`domain/schemas.py`、`domain/financial_items.py`、`query/views.py`、`query/reader.py`、`cli/consume_cmds.py`、`serve/app.py`、`mcp_server/catalog.py`、`docs/zh/datasets/*`
- 维护者：CNEquity 维护者
- 审核状态：待审核
- 使用模板：详细模板（SQL/Notebook 定制）
