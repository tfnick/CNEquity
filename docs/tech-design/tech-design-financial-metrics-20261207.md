# 财务指标时序查询（累积 / 单季 / 半年 / 年 + 同比 / 环比）技术设计文档

---
**文档元信息**
- 需求名称：基于 `financial_statement_items` 的任意股票、任意报告期区间的累积/区间指标查询（含同比、环比）
- PRD 来源：对话输入（结合代码与 `mcp_query_cne`）
- 生成时间：2026-12-07
- 项目路径：D:\code\cbkk\CNEquity
- 技术栈：Python 3.10+ / Polars / DuckDB(Parquet) / 东方财富·通达信·同花顺·巨潮资讯（存量）
- 模板类型：标准模板（含详细实现章节）
- 文档版本：v1.0
- 澄清记录：4（API 形态、时点口径、毛利率算法、输出形态）
---

## 目录
- [1. 需求概述](#1-需求概述)
- [2. 架构设计](#2-架构设计)
- [3. 接口设计](#3-接口设计)
- [4. 数据与指标模型（无存储变更）](#4-数据与指标模型)
- [5. 非功能需求](#5-非功能需求)
- [6. 风险点与待确认项](#6-风险点与待确认项)
- [7. 常见问题与故障排查](#7-常见问题与故障排查)
- [8. 开发排期](#8-开发排期)
- [9. 设计自检清单](#9-设计自检清单)

---

## 1. 需求概述

### 1.1 背景与价值

**背景**：`financial_statement_items` 数据集已把全市场财报标准化成长表（`symbol / report_period / statement_type / item_code / item_value / announce_date`），并以 PIT 方式存取版本。但当前对外能力只有「原始长表读取」：
- `reader.load("financial_statement_items", as_of=..., items=[...])` 返回的是**一码一行的原始 fact**，不含任何跨期加工；
- `profile.load_profile(fields=["fsi:revenue", ...])` 只取「截至 as_of 的最新一期值」，不能给出一条 2020→今 的时序；
- MCP 侧 `query_fundamentals` 同样只按 `as_of` 取单期快照。

用户想要的是**直接得到一条可分析的时间序列**：给定股票 + 指标 + 区间，直接返回每个报告期的「累积值 / 单季值」以及「同比 / 环比」，而不是让 agent 手工把原始长表 pivot、差分、再算增长率。

**业务价值**：
- 把「累积 vs 单季、同比 vs 环比」这套财报分析的基本功做成**一个原语**，Python 与 MCP 两层都可用。
- 统一「资产负债表科目（时点）」「利润表/现金流科目（流量）」「派生比率（毛利率）」三类指标的口径，避免使用者对同一事实做不一致的差分/加总。
- 为 agent（`mcp_query_cne` 场景）省去大量 pivot + 移位手工计算，同时保证口径正确（尤其是单季毛利率这类必须差分后再求比的指标）。

**目标用户**：通过 Python API 或 MCP 查询财务指标时序的分析者 / 智能体。

### 1.2 核心功能

| 功能模块 | 功能描述 | 优先级 |
|---------|---------|--------|
| 报告期算术 | `report_period`（`"YYYYQn"`）的季索引、前移/后移 N 季、区间窗口映射 | P0 |
| 指标解析 | 把 `revenue / contract_liab / cip / gross_margin` 等解析为底层 item 或派生比率配方 | P0 |
| 口径计算 | 累积(YTD)、单季、半年、全年四种 basis 的值计算（按 `Item.kind` 区分差分/期末值） | P0 |
| 同比/环比 | 金额类=增速（`v/prev−1`），比率类=差值(pp)，shift −4 / −basis 宽度 | P0 |
| Python API | `query/financial_metrics.py::load_financial_metrics()`，长表返回 | P0 |
| MCP 工具 | `mcp_server/tools.py::query_financial_metrics`，列式分页返回 | P0 |
| 单元测试 | 季算术、差分、同比/环比、毛利率、缺失期边界 | P1 |

### 1.3 影响范围

**新增模块**：
- `src/cnequity/query/financial_metrics.py` —— 指标解析 + 口径计算引擎 + `load_financial_metrics()`。

**修改模块**：
- `src/cnequity/query/__init__.py` —— 追加 `load_financial_metrics` 导出。
- `src/cnequity/mcp_server/tools.py` —— 新增 `query_financial_metrics` 工具函数（复用 `_read` / `_frame_payload` / `_symbols` / `_clamp_limit`）。
- `src/cnequity/mcp_server/catalog.py` —— 在 `TOOLS` 中登记 descriptor + handler，`describe_lake` 的文案里补充一句工具引导。

**影响系统**：无存储/调度/写入路径变更；纯查询层新增，对存量数据集零改动。

**对 `financial_statement_items` 采集的影响（明确为零）**：
- 不改动写入路径：不触碰 `steps/fundamentals.py` 的 `step_financial_statement_items` / `_f10_backfill` / `_financials_from_tdx_fin`，也不触碰 `datasets/financial_statement_items/*` 的任一源适配器、`domain/schemas.py` 的 schema 与主键、`domain/financial_statements.py` 的 vintage/evidence 规则。
- 全量拉取（`cne backfill financial_statement_items`）与每日增量（`cne run daily` 的 fundamentals 组）**完全不受影响**：本功能只通过 `reader.load()` 只读读取，且读锁与写锁互不阻塞（见 `mcp_query_cne/lock_design.md`）。
- 不产生任何写 staging/curated/meta 的副作用；MCP 工具标记 `readOnlyHint=True` 与现有一致。

### 1.4 澄清记录

#### 技术相关澄清
- **问题 1：API 形态**
  - **存量代码现状**：查询能力分两层——`query/`（Python API：`load`、`load_profile`、`scan`）与 `mcp_server/`（6 个工具：`describe_lake`、`resolve_symbol`、`query_bars`、`query_fundamentals`、`query_dataset`、`run_sql`）。
  - **用户答案**：**Python API + MCP 工具**。
  - **设计方案**：新增 `load_financial_metrics()` 并暴露为 MCP `query_financial_metrics`，风格对齐 `query_fundamentals`。

- **问题 2：时点口径（PIT）**
  - **存量代码现状**：`financial_statement_items` 是 PIT 数据集，`load()` 强制要求 `as_of`。
  - **用户答案**：**默认最新口径 + 可选 `as_of`**。
  - **设计方案**：`as_of` 缺省取今天（`pit_mode="best_effort"`，含重述后最新值）；显式传 `as_of`/`pit_mode="strict"` 时走严格 PIT。

- **问题 3：毛利率算法**
  - **存量代码现状**：`indicator.gross_margin`（`XSMLL` 销售毛利率）只有累积口径，无法给单季。
  - **用户答案**：**由 `revenue`/`operating_cost` 派生**。
  - **设计方案**：`gross_margin = (revenue − operating_cost) / revenue`，累积/单季分别对分子分母先按各自口径取值再求比。

- **问题 4：输出形态**
  - **用户答案**：**长表**。
  - **设计方案**：一行 `(symbol, report_period, metric, basis)`，附 `value / yoy / qoq / unit / label`。

---

## 2. 架构设计

### 2.1 整体架构

新增一个**查询期计算层** `query/financial_metrics.py`，位于存量 `reader.load`（数据读取）与 `mcp_server`（对外工具）之间。不落任何派生数据，全部在读取后即时计算——因为口径依赖 `as_of` 的 vintage 选择，静态派生表无法表达「某个时点的重述口径」。

```mermaid
graph TD
    subgraph MCP["MCP 层 mcp_server/"]
        QF["query_fundamentals<br/>原有·单期 PIT 快照"]
        RS["run_sql<br/>原有·DuckDB 聚合"]
        QFM["query_financial_metrics<br/>新增工具"]:::new
    end

    subgraph QUERY["查询层 query/"]
        RL["reader.load()<br/>原有·PIT 长表读取"]
        PF["profile.load_profile()<br/>原有·单期 profile"]
        FM["financial_metrics.py<br/>load_financial_metrics()"]:::new
    end

    subgraph DOMAIN["领域层 domain/"]
        FI["financial_items.py<br/>BY_KEY / Item.kind"]
        FS["financial_statements.py<br/>季度索引辅助"]
    end

    QFM --> FM
    FM --> RL
    FM --> FI
    FM --> FS

    NOTE["财务指标引擎<br/>1) 解析 metrics → item 集合 + 比率配方<br/>2) 报告期窗口 + 前移 4 季取同比基期<br/>3) reader.load() 取 PIT 长表<br/>4) pivot → 按 Item.kind 计算<br/>　 duration 差分 / instant 期末值 / ratio 派生<br/>5) 同比 shift(-4)、环比 shift(-basis 宽度)<br/>6) reshape 回长表"]:::note
    FM -.-> NOTE

    classDef new fill:#D5F5E3,stroke:#27AE60,color:#1D6A38
    classDef note fill:#FFFDE7,stroke:#F9A825,color:#7D5500
```

### 2.2 模块划分

| 模块名称 | 路径 | 职责 |
|---------|------|------|
| 指标注册表 + 解析 | `query/financial_metrics.py` | `METRIC_ALIASES`、`DERIVED_RATIOS`、`_resolve_metric()` |
| 报告期算术 | 同上 | `quarter_index()`、`shift_period()`、`_period_window()` |
| 口径计算引擎 | 同上 | `_load_items()`、`_to_wide()`、`_compute_basis()`、`_compute_ratio()`、`_yoy_qoq()` |
| 对外函数 | 同上 | `load_financial_metrics()` |
| MCP 工具 | `mcp_server/tools.py` | `query_financial_metrics()` |
| 工具登记 | `mcp_server/catalog.py` | `TOOLS` 追加 descriptor/handler |

### 2.3 技术选型（基于存量代码）

| 技术分类 | 技术选型 | 使用原因 |
|---------|---------|---------|
| 数据读取 | `cnequity.query.reader.load()` | 复用 PIT vintage 折叠、`items`/`symbols`/`as_of` 过滤、`report_period` 分区剪枝 |
| 计算引擎 | Polars（`pivot` + `shift().over()` + `pl.when`） | 与全项目一致；窗口移位用 `shift(4).over("symbol")` 表达同比 |
| 指标语义 | `domain/financial_items.BY_KEY[*].kind` | `instant`/`duration` 决定差分还是期末值 |
| MCP 返回 | `mcp_server.tools._frame_payload` | 复用列式分页、`total`/`truncated`、sources 汇总 |

**新增技术**：无。不引入任何新依赖。

### 2.4 设计模式

- **注册表（Registry）**：指标别名与派生比率配方集中声明，与 `financial_items.ITEMS` 字典同风格。
- **策略（Strategy）**：按 `Item.kind` 分派三种口径计算（duration 差分 / instant 期末值 / ratio 派生），避免 if-else 散落。

**复用的公共组件**：
- `domain/financial_items.BY_KEY` —— item 字典（kind/unit/name_zh）。
- `domain/financial_statements._quarter_index`（`src/cnequity/domain/financial_statements.py:129`）—— `"YYYYQn" → year*4+q`。
- `datasets/financial_statement_items/tdx_fin.previous_period`（`tdx_fin.py:294`）—— 上一季。

### 2.5 设计决策记录

| 决策编号 | 决策内容 | 候选方案 | 选择理由 |
|---------|---------|---------|---------|
| ADR-001 | 查询期计算而非派生数据集 | 1. `cne derive` 落派生表<br>2. 查询期即时计算 | 口径依赖 `as_of` 的 vintage；落表无法表达重述/PIT，且派生表需要维护增量。选 2 |
| ADR-002 | `as_of` 默认今天 | 1. 强制必填<br>2. 默认今天 + 可选 | 用户场景是「2020 至今」的当前视图，缺省今天最直觉；保留 `as_of` 支持严格 PIT。选 2 |
| ADR-003 | 比率类同比/环比用差值(pp) | 1. 统一增速<br>2. 金额增速、比率差值 | 毛利率 20%→25% 说「+25%」会造成 5pp 被误读为 25% 增速。金额类 `v/prev−1`、比率类 `v−prev`。选 2 |
| ADR-004 | 指标标识 = `<item_code>` 或 `<statement_type>:<item_code>` | 1. 仅 item_code<br>2. 复合键 | `netprofit`/`finance_expense`/`minority_interest` 在 income 与 cashflow 同名；仅 item_code 会歧义。选 2（唯一时用裸 item_code，歧义时用前缀显式指定） |

**ADR-003 详解**：同比/环比对「金额类」（unit=`yuan`/`yuan_per_share`，如营收、合同负债、在建工程）定义为 `value / prev − 1`（增速，小数）；对「比率类」（unit=`percent`，如毛利率）定义为 `value − prev`（百分点差值）。这样返回值的单位与 `unit` 列一致、可直接展示，不会把 pp 变化误读成百分比增速。

---

## 3. 接口设计

### 3.1 Python API

**位置**：`src/cnequity/query/financial_metrics.py`

```python
from cnequity.query.financial_metrics import load_financial_metrics

df = load_financial_metrics(
    metrics=["revenue", "gross_margin", "contract_liab", "cip"],
    symbols=["600519.SH"],
    basis="cumulative",        # cumulative | single | half | year
    start="2020-01-01",        # 起（日历日期或 "YYYYQn" 或 "YYYY"）
    end=None,                  # 止，None=至今
    as_of=None,                # None=今天；否则严格到该日（PIT）
    pit_mode="best_effort",    # best_effort | strict
    config=None,
    data_root=None,
) -> pl.DataFrame
```

**参数说明**：

| 参数名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| `metrics` | `list[str] \| None` | 否 | 指标列表；`None`=全部支持指标。元素为 `<item_code>` 或 `<statement_type>:<item_code>` 或派生比率名（`gross_margin`） |
| `symbols` | `list[str] \| None` | 否 | `['600519.SH', ...]`；`None`=范围内全部（大查询慎用） |
| `basis` | `str` | 否 | `cumulative`(默认) / `single` / `half` / `year` |
| `start` / `end` | `str \| date \| None` | 否 | 报告期窗口；`end=None` 取最新可得期 |
| `as_of` | `str \| date \| None` | 否 | 知识截止日；缺省今天 |
| `pit_mode` | `str` | 否 | `best_effort`(默认) / `strict` |

**返回 schema（长表）**：

| 列 | 类型 | 说明 |
|----|------|------|
| `symbol` | Utf8 | 证券代码 |
| `report_period` | Utf8 | 区间**末季**（如 `"2023Q2"`；`half` 只出 Q2/Q4，`year` 只出 Q4） |
| `metric` | Utf8 | 指标（`revenue` / `gross_margin` / `contract_liab` / `cip` …） |
| `basis` | Utf8 | `cumulative` / `single` / `half` / `year` |
| `value` | Float64 | 指标值 |
| `yoy` | Float64 | 同比（shift −4 季；金额=增速、比率=pp，可为 null） |
| `qoq` | Float64 | 环比（shift −basis 宽度；可为 null） |
| `unit` | Utf8 | `yuan` / `percent` / `yuan_per_share` |
| `label` | Utf8 | 中文名（`营业总收入` / `销售毛利率` / `合同负债` / `在建工程`） |

**示例（示意值，非真实数据）**——贵州茅台 600519.SH 营收与单季营收：

| symbol | report_period | metric | basis | value | yoy | qoq |
|--------|---------------|--------|-------|-------|-----|-----|
| 600519.SH | 2020Q1 | revenue | cumulative | R1 | — | — |
| 600519.SH | 2020Q2 | revenue | cumulative | R2 | R2/R2'−1 | R2/R1−1 |
| 600519.SH | 2020Q2 | revenue | single | R2−R1 | (R2−R1)/(R2'−R1')−1 | (R2−R1)/R1−1 |
| 600519.SH | 2020Q2 | gross_margin | cumulative | (R2−C2)/R2 | … | … |

### 3.2 MCP 工具

**工具名**：`query_financial_metrics`（登记于 `catalog.py`，handler 指向 `tools.query_financial_metrics`）。

```python
def query_financial_metrics(
    config: Config, *,
    symbols: Any = None,
    metrics: Any = None,
    basis: str = "cumulative",
    start: str | None = None,
    end: str | None = None,
    as_of: str | None = None,
    pit_mode: str = "best_effort",
    limit: int | None = None,
    offset: int = 0,
) -> dict:
```

返回 `_frame_payload` 列式分页 payload（`columns` + `rows` + `total` + `truncated`），并附 `origin="lake"`、`basis`、`pit_mode`、以及 `semantics` 说明字段（对齐 `query_fundamentals` 的写法）。

`catalog.py` 中 descriptor 要点（让 agent 知道口径与不适用场景）：
- `basis` 枚举及含义；`metrics` 支持 `item_code` / `statement_type:item_code` / 派生比率名。
- 明确：比率类指标同比/环比为 pp 差值、金额类为增速。
- 明确：`contract_liab`/`cip` 是时点科目，`single/half/year` 区间口径下仍返回期末值（无区间概念）。

---

## 4. 数据与指标模型

> 本章替代「数据库设计」：**无任何存储变更**，全部为查询期计算。核心是「指标分类」与「报告期算术」两套规则。

### 4.1 指标分类与解析

底层 item 已由 `financial_items.Item.kind` 给出两种天然类型：
- `balance` → `instant`（时点）：合同负债 `contract_liab`、在建工程 `cip`、货币资金、总资产等。
- `income/cashflow/indicator` → `duration`（流量）：营收 `revenue`、营业成本 `operating_cost`、净利润、经营现金流等，**存值即年初至今累积(YTD)**。

派生比率单独注册：

```python
@dataclass(frozen=True)
class DerivedRatio:
    label: str
    needs: tuple[tuple[str, str], ...]                 # 底层 item key 列表
    compute: Callable[..., float | None]               # 由各 item 值算比率

DERIVED_RATIOS: dict[str, DerivedRatio] = {
    "gross_margin": DerivedRatio(
        label="销售毛利率",
        needs=(("income", "revenue"), ("income", "operating_cost")),
        compute=lambda rev, cost: None if rev in (None, 0) else (rev - cost) / rev,
    ),
}
```

`_resolve_metric(code)`：
1. `code` 在 `DERIVED_RATIOS` → 返回派生比率配方；
2. 含 `":"` → 直接切 `(statement_type, item_code)` 并在 `BY_KEY` 校验；
3. 裸 `item_code` → 在 `BY_KEY` 里查 `key[1] == code` 的匹配；唯一则返回，否则 `ValueError` 提示用 `statement_type:item_code` 消歧。

**扩展性保证（关键）**：
- **无需改代码即可扩展**：`_resolve_metric` 第 3 步直通 `BY_KEY`，因此字段字典 `domain/financial_items.ITEMS` 里全部 ~500 个 item（含所有 `balance` 时点科目）**天然可查**——只要传对应 `item_code` 或 `statement_type:item_code`，value/同比/环比 都由 4.3 的规则自动推导，`Item.kind`/`unit`/`name_zh` 从字典读取，无任何新增映射。
- **派生比率有明确扩展点**：新增一个比率（如 `roe`、`net_margin`）只需在 `DERIVED_RATIOS` 追加一条 `DerivedRatio`，无需触碰计算引擎。
- **时点指标一等公民**：`instant` 项与 `duration` 项同一入口、同一返回 schema，仅取值规则不同（期末值、无区间差分），见 4.3（B）。

### 4.2 报告期算术

```python
def quarter_index(period: str) -> int:                 # "2023Q2" -> 2023*4 + 2
def shift_period(period: str, k: int) -> str:          # k=-4 去年同期，k=-1 上季
def period_window(start, end, latest_available) -> list[str]
```

- `start`/`end` 接受 `"2020"`（→`2020Q1`）、`"2020Q2"`、`"2020-01-01"`（映射到所在季 `_quarter_label`，与 `reader.py:640` 一致）。
- 取数窗口在用户窗口基础上**向前扩展 4 季**（`start_period` 前移 4 季），保证窗口内首年的同比有基期。

### 4.3 口径计算规则

计算规则按 `Item.kind` 分两类，**`basis` 只对「流量/比率」类产生区间语义；对「时点」类完全透明**。

**（A）duration / ratio 项**——设 `YTD(p)` 为 duration 项在 `report_period=p` 的累积值，`basis` 决定「区间宽度 n」与「输出期过滤」：

| basis | n（差分宽度） | 输出报告期 | duration 项 value | ratio 项 value |
|-------|--------------|-----------|------------------|---------------|
| `cumulative` | 0 | Q1..Q4 | `YTD(p)` | 各底层项取累积后再求比 |
| `single` | 1 | Q1..Q4 | `YTD(p) − YTD(p−1)`（Q1 无 p−1，=YTD(Q1)） | 各底层项取单季后再求比 |
| `half` | 2 | Q2、Q4 | `YTD(p) − YTD(p−2)`（Q2 无 p−2，=YTD(Q2)） | 各底层项取半年后再求比 |
| `year` | 4 | Q4 | `YTD(p)`（=YTD(Q4)） | 各底层项取全年后再求比 |

**（B）instant 项（资产负债表时点科目）**——时点科目没有「区间」概念，`basis` 不改变其取值，也**不受 single/half/year 的输出期过滤**：任何 `basis` 下都返回窗口内**每个报告期（Q1..Q4 全量）的期末值**。这正是 `contract_liab`、`cip` 等时点指标可扩展查询值/同比/环比的基础。

**同比/环比**（在同一序列上做移位比较）：

| 指标类型 | yoy | qoq |
|---------|-----|-----|
| duration / ratio | `shift(−4)`（与去年同期同口径比） | `shift(−n)`，n = basis 宽度（cumulative/single=1、half=2、year=4） |
| instant | `shift(−4)`（与去年同季期末值比） | `shift(−1)`（与上季期末值比） |

其中 `cmp`：
- 金额类：`v / prev − 1`（prev 为 0 或 null → null）
- 比率类：`v − prev`

> 说明：`cumulative` 的环比是「本期 YTD vs 上期 YTD」（增速），与 `single` 的「本季 vs 上季」含义不同；两者都返回，语义由 `basis` 列区分。`year` 的环比即同比（同 shift −4）。

### 4.4 计算流程

```mermaid
graph TD
    A(["load_financial_metrics(metrics, symbols, basis, start, end, as_of, pit_mode)"]):::new
    B["解析 metrics<br/>→ 底层 item 集合 + 派生比率配方"]:::new
    C["计算报告期窗口<br/>start/end → report_period 列表<br/>并前移 4 季取同比基期"]:::new
    D["reader.load('financial_statement_items',<br/>as_of, pit_mode, items, symbols)"]
    E{"湖内是否有数据?"}
    F(["返回空表 + 明确说明"])
    G["长表 → 宽表 pivot<br/>键=(statement_type, item_code)"]:::new
    H["按 quarter_index 排序<br/>按 symbol 分组"]:::new
    I["逐 metric 取 basis 值"]:::new
    J{"item 属于哪类?"}
    K["duration(利润/现金流)<br/>累积=原值; 单季/半年/年=差分"]:::new
    L["instant(资产负债表)<br/>恒取期末值, 区间口径无差分"]:::new
    M["ratio(派生比率)<br/>分子/分母先按 basis 取值, 再求比"]:::new
    N["同比=shift(-4); 环比=shift(-basis 宽度)<br/>金额=增速 / 比率=pp"]:::new
    O["reshape 回长表<br/>symbol/report_period/metric/basis<br/>/value/yoy/qoq/unit/label"]:::new
    P(["返回长表 DataFrame"])

    A --> B --> C --> D --> E
    E -->|否| F
    E -->|是| G --> H --> I --> J
    J -->|duration| K
    J -->|instant| L
    J -->|ratio| M
    K --> N
    L --> N
    M --> N
    N --> O --> P

    classDef new fill:#D5F5E3,stroke:#27AE60,color:#1D6A38
```

**关键步骤说明**：
1. **B**：`revenue`→`("income","revenue")`；`gross_margin`→需要 `revenue`+`operating_cost` 两个 item；`contract_liab`→`("balance","contract_liab")`；`cip`→`("balance","cip")`。
2. **C**：`_period_window()` 生成目标报告期（`half` 只保留 Q2/Q4、`year` 只保留 Q4），取数窗口再前移 4 季。
3. **D**：直接复用 `reader.load()`，获得已折叠到「as_of 当前 vintage」的长表；这一步天然完成 PIT 语义。
4. **G**：`df.pivot(on="item_code", index=["symbol","report_period"], values="item_value", ...)`，同时按 `statement_type` 分列避免 `netprofit` 同名冲突。
5. **K/L/M/N**：见 4.3 规则表；`shift().over("symbol")` 完成同比/环比移位。
6. **O**：`melt`/`unpivot` 回长表，附 `unit`/`label`。

---

## 5. 非功能需求

### 5.1 性能

| 指标 | 目标 | 依据/手段 |
|-----|------|----------|
| 单股票、20 年、单 basis、4 指标 | < 数百 ms | `load()` 已按 `symbols` + `report_period` 分区剪枝 + PIT 折叠；后续 pivot/shift 是内存内 O(行数) |
| 全市场扫描 | 需谨慎 | 走 `symbols` 或窄 `start/end`；不提供无界全市场聚合（聚合建议走 `run_sql`） |

### 5.2 安全与正确性

- 只读：不写任何数据集，MCP 工具 `readOnlyHint=True` 与现有一致。
- PIT 诚实性：`pit_mode="strict"` 复用 `reader.load` 的严格证据过滤，重建值（evidence=1）被排除；返回 payload 附 `pit_mode` 说明。
- 边界处理：除数/基期为 0 或 null → 返回 null（不抛异常）；窗口内首年同比/首期环比自然为 null。

### 5.3 可用性

- 空湖 / 空结果：MCP 工具走 `_read` 的 `LakeEmpty` → `ToolError` 明确提示，不静默返回空。

---

## 6. 风险点与待确认项

### 6.1 技术风险

| 风险点 | 等级 | 影响 | 应对 |
|--------|------|------|------|
| `item_code` 同名歧义（`netprofit` 等跨 income/cashflow） | 中 | 取错列 | 指标标识支持 `statement_type:item_code`；`_resolve_metric` 唯一性校验，歧义时报错并提示前缀 |
| 单季差分依赖上季数据缺失 | 中 | 单季值 null | 取数窗口前移 4 季；仍缺则该期 value 为 null，不臆造 |
| 比率类环比/同比口径被误读 | 中 | 5pp 被读成 5% 增速 | ADR-003：比率类返回 pp 差值；MCP descriptor 与 `semantics` 显式声明 |
| 全市场无界查询内存 | 低 | OOM | Python 层建议带 `symbols`；MCP 层不做额外限制（与 `query_fundamentals` 一致，靠 `limit` 分页） |

### 6.2 业务风险

| 风险点 | 等级 | 影响 | 应对 |
|--------|------|------|------|
| 「半年/年」区间定义歧义 | 低 | H2/全年口径与用户预期不符 | 明确 `half`=Q2/H1 与 Q4/H2（Q4−Q2）、`year`=Q4 累积；文档与 descriptor 写清 |

### 6.3 已澄清问题

- ✅ API 形态 → Python API + MCP 工具。
- ✅ 时点口径 → 默认最新（as_of=今天, best_effort）+ 可选 as_of/strict。
- ✅ 毛利率 → 由 `revenue`/`operating_cost` 派生。
- ✅ 输出形态 → 长表。

### 6.4 待确认项

无（生成前已澄清 4 项）。

---

## 7. 常见问题与故障排查

### 7.1 FAQ

| 问题 | 原因 | 解决 |
|-----|------|------|
| `gross_margin` 单季有值、累积也有值，但两者不同 | 单季毛利率=单季(营收−成本)/单季营收，与累计毛利率口径不同 | 按 `basis` 列区分；需要哪个口径选哪个 |
| `contract_liab`/`cip` 的 single 与 cumulative 一模一样 | 时点科目无区间概念 | 属预期行为；区间口径下仍返回期末值 |
| 某些期 `yoy`/`qoq` 是 null | 基期（去年同季/上期）缺失，或 divisor=0 | 预期行为，非错误 |
| `netprofit` 报歧义错 | income 与 cashflow 同名 | 改用 `income:netprofit` 或 `cashflow:netprofit` |
| strict 模式下历史期大量为空 | 回填值 evidence=1，严格 PIT 排除 | 改 `pit_mode="best_effort"`，或用当日 `as_of` |

### 7.2 故障排查

1. 空表 → 确认 `start/end` 是否在 `describe_lake` 给出的 `coverage_start/coverage_end` 内；确认 `symbols` 拼写（用 `resolve_symbol`）。
2. 值对不上 → 确认 `as_of`（重述口径）与 `basis`（累积 vs 单季）。
3. 报 `unknown item_code` → `domain/financial_items.ITEMS` 里核对，或传 `statement_type:item_code`。

---

## 8. 开发排期

| 阶段 | 任务 | 交付物 | 依赖 |
|-----|------|--------|------|
| 实现 | `query/financial_metrics.py`：解析 + 报告期算术 + 计算引擎 + `load_financial_metrics()` | 新模块 | — |
| 集成 | `query/__init__.py` 导出；`mcp_server/tools.py` + `catalog.py` 登记工具 | 可调 API + MCP 工具 | 实现 |
| 测试 | 单测：季算术、差分、同比/环比、毛利率、缺失期/除零边界 | `tests/unit/test_financial_metrics.py` | 集成 |
| 验证 | 用 `600519.SH`/`601869.SH`(长飞光纤) 各跑 cumulative/single 样例 | 手工验证 | 测试 |

> 说明：任务粒度小、无存储/迁移，不引入里程碑级排期。

---

## 9. 设计自检清单

### 一致性 ✅
- [x] 接口风格对齐 `load_profile`/`query_fundamentals`（长表、`_frame_payload` 列式返回）
- [x] 命名对齐：`load_financial_metrics` / `query_financial_metrics`，snake_case
- [x] 复用 `Item.kind`、`BY_KEY`、`reader.load` 既有契约，不另造字典

### 完整性 ✅
- [x] 覆盖两个样例：季度累积 + 单季，及半年/年区间
- [x] 三类指标（duration/instant/ratio）口径齐全
- [x] 同比/环比（含金额增速 vs 比率 pp）已定义
- [x] 异常/边界：空湖、除零、缺基期、同名 item 歧义均处理

### 可行性 ✅
- [x] 纯查询层，无存储变更、无新依赖
- [x] 计算可用 Polars `pivot` + `shift().over()` 直接编码实现
- [x] 图表（mermaid 架构图 + mermaid 流程图）可渲染，新增节点已着色标注

### 待修正项
- [ ] 无

---

## 附录

### A. 术语表

| 术语 | 说明 |
|-----|------|
| YTD | Year-To-Date，年初至今累积值，`duration` 项存值即此 |
| basis | 口径：cumulative/single/half/year |
| instant | 时点科目（资产负债表），无区间概念 |
| duration | 流量科目（利润/现金流），存值为 YTD |
| pp | percentage point，百分点（比率差值单位） |

### B. 参考资料
- 存量技术设计：`docs/tech-design/tech-design-financial-statement-items-20261207.md`（数据模型/多源/PIT）
- `domain/financial_items.py`（item 字典与 `kind`）
- `domain/financial_statements.py`（v2 schema、`_quarter_index`）
- `query/reader.py`（`load` PIT 读取）、`query/profile.py`（长表 profile 范式）、`mcp_server/tools.py`（工具范式）

### C. 变更记录

| 版本 | 日期 | 修改人 | 修改内容 |
|-----|------|--------|---------|
| v1.0 | 2026-12-07 | Claude | 初始版本 |
