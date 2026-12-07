---
需求名称: CNEquity 指标获取、加工准确性与增量计算机制分析
PRD 来源: 对话输入（围绕四类指标与增量计算的疑问）
生成时间: 2026-12-05
项目路径: D:\datalake\app\CNEquity
技术栈: Python 3.11+、Polars、DuckDB/DuckLake、pyarrow、FastAPI、click、pytest、ruff
模板类型: 详细模板（现状分析定制）
澄清记录: 0（沿用项目既有技术设计风格；采用全工程扫描、中文文档、输出到 docs/tech-design/）
文档版本: v1.0
---

# CNEquity 指标获取、加工准确性与增量计算机制分析

> 本文回答四个问题：
>
> 1. 哪些指标是从 raw 清洗归一化来的？
> 2. 哪些指标在采集过程中计算、不依赖纵向历史？
> 3. 哪些指标必须等历史数据完备才能计算？
> 4. 增量更新时，如何保证指标（尤其是衍生指标）只算该算的部分，又不算错？
>
> **说明**：本文是“现状说明”，不是功能变更设计。图中的颜色只用于区分
> 指标类别/处理职责，**没有新增/修改节点**需要高亮。

---

## 目录

- [1. 核心结论](#1-核心结论)
- [2. 指标分类：把四种疑问落到代码](#2-指标分类把四种疑问落到代码)
- [3. 全局数据流](#3-全局数据流)
- [4. 准确性保障体系：五道防线](#4-准确性保障体系五道防线)
- [5. 四类指标的形成机制](#5-四类指标的形成机制)
- [6. 增量计算机制：一个指标一种策略](#6-增量计算机制一个指标一种策略)
- [7. 增量正确性的难点与解法](#7-增量正确性的难点与解法)
- [8. 质量检查与验证命令](#8-质量检查与验证命令)
- [9. 风险、边界与常见误区](#9-风险边界与常见误区)
- [10. 代码地图](#10-代码地图)

---

## 1. 核心结论

CNEquity 的指标体系不是“一个统一的指标计算层”，而是**按数据的可重建性分成三层**：

| 层 | 物理位置 | 内容 | 准确性来源 |
|---|---|---|---|
| 采集层（curated） | `lake/data/main/<dataset>/` | 源端事实 + 少数同日计算的派生 | 契约校验、去重、来源优先级、原始留档 |
| 派生层（derived） | 同上，但独立修订 | 复权因子、行业指数、连续合约、Greeks、重采样 | 只读已提交输入、输入修订钉住、派生复核 |
| 查询语义层（ADS） | `query/` | 复权、PIT、股票池、`strict_adj` | 只读、按需计算、不落库 |

对四个疑问的直接回答：

1. **raw 清洗归一化**：绝大多数 curated 数据集属于这一类。适配器解析源响应后，
   统一经过 `validate_dataframe`（schema、主键、单位规则、bar 不变量）、
   `sanitize_dataset_rows`（剔除已知脏行）、`apply_value_rules`（占位 0 → NULL）、
   按主键去重（证据等级 → 抓取时间 → 来源优先级）。
2. **不依赖纵向历史的计算**：存在，但很少且边界清晰。典型是
   `option_greeks`（每个期权结算价独立计算 Black-76/BAW）和
   `sentiment_scores`（当日公告/新闻按 symbol 聚合）。`market_breadth`
   看似“同日统计”，实际还要前一日收盘价，属于“2 行纵向 + 横截面”。
3. **必须等历史完备**：`adj_factors`、`industry_index`、`trading_status`
   历史停牌推导、`futures_continuous`、`delisting_events`、
   `minute_bars_15m/30m/60m` 都依赖多行/跨期数据。
4. **增量**：项目没有“所有指标共用一个增量框架”，而是**按指标语义选择四种策略**：
   水位追加、内容摘要逐会话校验、血缘指纹触发重算、全量重建 + 无变化不发布。
   每种策略都有对应的正确性守卫（输入修订钉住、连续性水位、部分覆盖标记、
   发布门/审计门）。

一句话总结全局思路：

> **采集只写 staging，compact 才发布；派生只读已提交数据，独立修订发布；
> 完整性由规划器负责，正确性由契约和审计负责，增量由指标自身的数学性质决定。**

---

## 2. 指标分类：把四种疑问落到代码

### 2.1 分类定义

| 类别 | 判定标准 | 本项目中的名称 | 存储层 |
|---|---|---|---|
| A. raw → 归一化 | 值来自外部来源，加工只做口径统一/清洗/去重 | curated 采集数据集（78 个） | curated |
| B. 行级计算，不依赖历史 | 输出一行的值只由该行（及同日其他表）决定 | 行级派生（Greeks、情绪） | derived/curated |
| C. 历史完备后才能算 | 输出依赖多行时间序列或全历史累计 | 历史依赖派生 | derived |
| D. 增量机制 | 不是指标类型，而是 A/B/C 的计算调度方式 | 水位/摘要/血缘/全量 | — |

> 注意：**“横向”不等于“错误”**。行级派生只要输入正确，本身就是正确的；
> 需要警惕的是“把需要历史的指标做成了行级”，或者“把行级指标错误地做了全量重算”。

### 2.2 数据集映射

| 数据集 / 指标 | 类别 | 是否依赖历史 | 计算位置 |
|---|---|---|---|
| `daily_bars`、`financial_statement_items`、`valuation_metrics` | A | 否（源端事实） | `datasets/*` 适配器 |
| `corporate_actions`、`trading_status`、`instruments` | A（含合并规则） | 否，但去重依赖证据等级 | `datasets/*` + `domain/canonical.py` |
| `option_greeks` | B | 否（每行独立；同日 parity/利率 as-of 是辅助） | `derive/option_greeks.py` |
| `sentiment_scores` | B | 否（当日聚合） | `derive/sentiment_scores.py` |
| `market_breadth` | B + 2 行纵向 | 是（今日 vs 上一交易日） | `derive/market_breadth.py` |
| `industry_index` | B + C | 是（`pct_change` + PIT 成员 + 横截面加权） | `derive/industry_index.py` |
| `adj_factors` | C | 是（事件 step 全历史累计） | `derive/adj_factors.py`、`stock_factors.py` |
| `futures_continuous` | C | 是（前一日持仓量换月 + 累计复权） | `derive/futures_continuous.py` |
| 历史停牌推导 | C | 是（日历 × bar 缺口） | `derive/trading_status_history.py` |
| `delisting_events` | C | 是（最后 N 根 bar） | `steps/delisted.py` |
| `minute_bars_15m/30m/60m` | C（日内多行） | 是（同日多根分钟 bar） | `derive/minute_resample.py` |

### 2.3 为什么没有“统一指标层”

项目刻意不提供一个“计算所有因子”的黑盒，原因是：

- 不同指标的**依赖结构不同**：逐行、逐日、逐产品、全历史，混在一个框架里会导致
  要么过度重算，要么漏算。
- 不同指标的**可重建性不同**：快照类数据无法补历史，必须如实标注 `snapshot_only`。
- 研究口径需要**可解释、可追溯**：每个派生数据集都声明 `derived_from`、
  `input_datasets`、`outputs`，发布时记录输入修订（`steps/finalize.py:132`）。

---

## 3. 全局数据流

### 3.1 架构分层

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

package "外部来源" {
  [TDX / 交易所] as SRC1
  [EastMoney / Sina] as SRC2
  [Tushare / THS / CNINFO] as SRC3
}

package "采集与归一化（A 类）" #E8F4FD {
  [数据集适配器\ndatasets/*] as ADP
  [schema 与主键校验\nvalidate_dataframe] as VAL
  [占位值规则\nvalue_rules] as VR
  [脏行清洗\nsanitize_dataset_rows] as SAN
  [主键去重与来源优先级\ncanonical] as CAN
  [批次暂存\nStagingWriter] as STG
}

package "发布与治理" #EDE7F6 {
  [compact / LakeWrite\n检出 + 合并 + 提交] as CMP
  [发布门\npublication_gate] as PG
  [湖目录\nrevision / snapshot] as CAT
  [覆盖台账\n_attempts] as ATT
}

package "指标加工" {
  component "行级计算（B 类）\noption_greeks / sentiment" as ROW #FFF9C4
  component "历史依赖派生（C 类）\nadj_factors / industry_index\nfutures_continuous / 停牌历史" as HIST #D5F5E3
  component "增量决策\n水位 / 摘要 / 血缘 / 全量" as INC #FCE4EC
}

package "质量体系" #FFF3E0 {
  [写入校验] as Q1
  [发布门] as Q2
  [审计门 / cross-checks] as Q3
  [覆盖规划器 / verify] as Q4
}

package "消费层" {
  [load() 研究语义\n复权 / PIT / 股票池] as LOAD
  [scan() / SQL 视图] as SCAN
  [cne serve / MCP] as API
}

SRC1 --> ADP
SRC2 --> ADP
SRC3 --> ADP
ADP --> VAL
VAL --> VR
VR --> SAN
SAN --> CAN
CAN --> STG
STG --> CMP
CMP --> PG
PG --> CAT
CAT --> ATT
CAT --> ROW
CAT --> HIST
ROW --> INC
HIST --> INC
INC --> CAT
Q1 --> STG
Q2 --> CMP
Q3 --> CAT
Q4 --> CAT
CAT --> LOAD
CAT --> SCAN
CAT --> API

note right of INC
  增量策略由指标语义决定：
  逐会话独立、可水位追加、
  需全历史累计、依赖血缘
end note
@enduml
```

### 3.2 端到端主流程

```mermaid
graph TD
    A["外部来源响应"] --> B["适配器解析\n统一字段/单位/编码"]
    B --> C{"schema/主键\n校验通过?"}
    C -->|"否"| Q["整批拒绝或坏行进 _quarantine"]
    C -->|"是"| D["value_rules 占位值归 NULL\nsanitize 剔除已知脏行"]
    D --> E["写 staging\n原子写 + sha256 封条"]
    E --> F["compact 检出目标分区\n合并 + 主键去重"]
    F --> G{"发布门\n通过?"}
    G -->|"拦截"| Q
    G -->|"通过/off"| H["目录事务提交\n新 snapshot + revision + 覆盖答复"]
    H --> I{"指标类型"}
    I -->|"A 采集层"| J["直接可查"]
    I -->|"B 行级计算"| K["读已提交输入\n逐行/逐会话计算"]
    I -->|"C 历史依赖"| L["读已提交输入\n按历史窗口计算"]
    K --> M["派生修订发布\ninput_revisions 钉住"]
    L --> M
    M --> N["审计门 / cross-checks"]
    J --> O["load / scan / SQL / MCP"]
    N --> O
    Q --> R["修复后重跑\n发布数据不变"]

    classDef fail fill:#FFCDD2,stroke:#C62828,color:#7F1D1D
    classDef compute fill:#D5F5E3,stroke:#27AE60,color:#1D6A38
    classDef row fill:#FFF9C4,stroke:#F39C12,color:#7D5500
    class Q,R fail
    class K row
    class L,M compute
```

---

## 4. 准确性保障体系：五道防线

### 4.1 第一道：契约层（写之前就知道“什么算对”）

每个数据集在 `domain/datasets.py` 注册 `DatasetSpec`，在
`domain/schemas.py` 注册 schema 与主键。契约包括：

| 契约 | 作用 | 代码 |
|---|---|---|
| schema + 主键 | 列类型、必填、唯一键 | `domain/schemas.py` |
| `unit_contract` | 单位口径（元/股/手/比例） | `domain/datasets.py` |
| `value_rules` | 厂商占位 0、无成交占位值的统一处理 | `domain/value_rules.py:33` |
| `bar_kind` | 行情不变量（价格正数、高低包络等） | `domain/schemas.py` |
| `pit_quality` / `fetch_semantics` | PIT 等级与快照/按日语义 | `domain/datasets.py` |
| contract fingerprint | 发布时记录契约版本，可复现 | `domain/contracts.py`、`steps/finalize.py:208` |

`validate_dataframe`（`domain/schemas.py:1848`）是统一入口：
类型转换、必填校验、字符串非空、有限数值、bar 语义、`apply_value_rules`。
**所有写入、压缩、修复、读取都经过它**，避免“某个新适配器忘了清洗”。

### 4.2 第二道：采集层（来源不可靠时怎么活）

- **主备来源与回填来源**：`DatasetSpec.primary_source` / `backup_source` /
  `backfill_source`。例如 `daily_bars` 主 TDX、备 EastMoney；`adj_factors`
  主 Sina、备 Baostock；`financial_statement_items` 主 EastMoney、备 TDX 财务。
- **限速、重试、冷却**：`sources/*`、`domain/http_policy.py`，跨进程租约，
  避免把免费来源打挂。
- **原始留档**：`storage/raw_archive.py` 对高价值/快照数据保留压缩后的
  wire payload，按内容哈希寻址，可作为审计与回放证据；凭证类字段不会入库。
- **失败语义**：类型化异常 + `reason_code`，瞬时失败重试，持续失败
  `degraded`，不把失败伪装成空数据。

### 4.3 第三道：写入层（坏数据不进湖）

`StagingWriter`（`storage/parquet.py:144`）在落盘前执行：

1. `validate_dataframe`（schema/单位/业务规则）；
2. `sanitize_dataset_rows`（例如剔除周末/已知节假日的伪行情行，
   `domain/schemas.py:2062`）；
3. 原子写 + 封条（sha256），防止半写文件被 compact 读到。

允许部分行的数据集走 `write_usable_batch`：有效行通过，坏行进 `_quarantine`，
并在运行结果里记录数量。**“部分成功”是显式的，不会静默丢行。**

### 4.4 第四道：合并与发布层（同一主键只能有一个答案）

`compact`/`LakeWrite` 合并 staging 与已发布分区时：

- **按主键去重**：`dedupe_by_primary_key`（`domain/canonical.py:354`）。
  排序优先级（`canonical.py:188`）：
  1. 证据等级（如 `financial_statement_items` 的原始披露优先于重构值；
     `trading_status` 的交易所记录优先于快照）；
  2. `fetched_at`（新观测覆盖旧观测）；
  3. 主来源 > 备来源（`_source_rank_expr`）；
  4. `data_version`。
- **canonical policy 版本化**：`canonical_policy()` 返回规则名，
  规则变化必须改版本，便于追溯。
- **输入修订复核**：`LakeWrite.expect()`（`storage/lake_write.py:683`）
  在提交时检查“我读到的输入还是不是当前修订”；变了就拒绝提交（`InputChanged`），
  由下一次运行重算，避免把新旧输入混在一个结果里。
- **发布门**：`quality/publication.py:390` 在提交前离线审计候选数据；
  `off` / `shadow` / `block` 三档，`block` 只拦下新增/加重 error 的数据集。
- **目录事务与快照**：一次提交 = 一个新 snapshot；读者看到全部或全无。
  已发布数据不原地修改，修正发布为新 revision。

### 4.5 第五道：审计与覆盖层（发布后仍然可问责）

| 检查 | 回答的问题 | 代码 |
|---|---|---|
| `audit` | 已落地的数据对不对 | `quality/audit.py` |
| `cross_checks` | 跨数据集是否互相矛盾 | `quality/cross_checks.py` |
| `derived_checks` | 派生数据是否结构完整、指标自洽 | `quality/derived_checks.py` |
| `verify_lake` | 应该有的数据有没有到 | `quality/verify.py:456` |
| 覆盖规划器 | 哪些格子欠着、哪些已确认空白 | `equitylake_core/plan.py` |
| 新鲜度 | 水位是否落后 | `quality/freshness.py` |

**关键区分**：`audit` 管“对不对”，`verify` 管“有没有到”。
两者独立报告，避免“最新日期新鲜”掩盖“历史有洞”。

### 4.6 查询层：把口径责任交还给 `load()`

`query/reader.py:1064` 的 `load()` 承担研究语义：

- `adjust="hfq"/"qfq"/"total_return"`：只持久化 hfq，qfq 查询时推导；
- `strict_adj=True`：没有精确因子的行直接报错，避免“原始价格混进复权序列”；
  默认 `False` 时用 `factor=1.0` 并标记 `adj_is_exact=False`；
- `profile` / `universe`：版本化历史股票池，避免幸存者偏差；
- `as_of` / `pit_mode`：PIT 财报；`strict` 只保留证据齐全版本。

`scan()` 则故意**不做**这些语义，只返回原始字段，适合可复现的重管线。

---

## 5. 四类指标的形成机制

### 5.1 A 类：raw → 清洗归一化

**典型链路**：源响应 → 适配器解析 → `validate_dataframe` → `sanitize` →
`value_rules` → 写 staging。

| 例子 | 归一化动作 | 代码 |
|---|---|---|
| `daily_bars` | TDX 的“手”转“股”；统一 symbol 后缀；剔除周末/节假日伪行 | `datasets/bars/*`、`domain/schemas.py:2062` |
| `financial_statement_items` | 长表科目统一 `item_code`；校验报表族完整性；区分合并/母公司口径 | `domain/financial_statements.py`、`domain/schemas.py:1962` |
| `valuation_metrics` | 0 视为缺失（PE/PB/市值）；单位统一 | `domain/value_rules.py`、`domain/valuation.py` |
| `corporate_actions` | 送股/转增的合并口径处理；`unit_split` 必须显式给 `split_factor` | `domain/canonical.py:296`、`domain/schemas.py:1899` |
| `trading_status` | 旧版 `status` 中的 ST 拆到 `risk_warning`；证据等级排序 | `domain/trading_status.py`、`domain/canonical.py:151` |

**准确性要点**：这一类的正确性主要靠“口径统一 + 去重优先级 + 来源溯源”，
而不是复杂计算。每行都有 `source`、`data_version`、`fetched_at`。

### 5.2 B 类：行级计算，不依赖纵向历史

**`option_greeks`**（`derive/option_greeks.py:1`）：

- 每个期权结算价一行，输入：该行价格、行权价、到期日、当日标的结算价/远期、利率；
- 模型：欧式 Black-76，美式 BAW；
- 同日横截面辅助：CFFEX 指数期权用看涨看跌平价反推远期（`_parity_forwards`）；
  利率用 `shibor_3m` 的 as-of 值；
- **行与行之间不互相依赖**，因此可以逐会话重算（见 6.3）。

**`sentiment_scores`**（`derive/sentiment_scores.py:313`）：

- 当日公告标题 + 新闻标题（可选个股新闻）逐条打分；
- 按 `symbol` 求均值，输出当日得分与条数；
- 不使用历史情绪，因此回补某一天只需要那一天的公告/新闻。

**`market_breadth`**（`derive/market_breadth.py:101`）——边界案例：

- 统计涨跌家数、涨停/跌停家数、上涨占比；
- 但 `pct = (close - prev_close) / prev_close` 需要**上一交易日**的收盘价；
- 因此它是“横截面聚合 + 2 行纵向”，不是纯行级。缺前一交易日就无法计算。

### 5.3 C 类：必须等历史完备

| 指标 | 为什么需要历史 | 具体依赖 | 代码 |
|---|---|---|---|
| `adj_factors` | 复权因子是事件 step 的累计乘积 | 每个 symbol 的完整除权事件序列 + 交易日对齐 | `derive/adj_factors.py:352`、`stock_factors.py:296` |
| `industry_index` | 日收益需要前收盘；成员需要 PIT 快照 | `pct_change().over("symbol")`、`join_asof` 成员、横截面加权 | `derive/industry_index.py:170`、`:227` |
| 历史停牌推导 | 停牌是“应有 bar 但没有”的缺口 | 交易日历 × 每 symbol 的 bar 区间 | `derive/trading_status_history.py:62` |
| `futures_continuous` | 换月依赖前一日持仓量；复权因子跨 roll 累计 | 前一交易日全合约 OI、主/次月序列 | `derive/futures_continuous.py:95` |
| `delisting_events` | 末段形态需要最后 N 根 bar | `tail(_FINAL_WINDOW)`、相邻收益 | `steps/delisted.py:1498` |
| 15/30/60 分钟线 | 同日多根分钟 bar 聚合 | 该 symbol-day 的完整 1m/5m 输入 | `derive/minute_resample.py:103` |

**准确性要点**：

- `adj_factors` 的因子不是“每天独立算”，而是 `join_asof(backward)` 取“该日适用的最近事件”，
  再对事件修正做累计乘积；计算时会检查 step 是否超过合理上限
  （`adj_factors.py:955` 的连续性断言），防止供应商因子断裂。
- `industry_index` 的成员用 `join_asof(backward)` 取“当日已知的最新申万快照”，
  避免用今天的成分回算历史（幸存者/前视偏差）。
- 历史停牌只报告 **内部缺口**，并把每个 symbol 的窗口夹在自己的首末 bar 之间，
  避免把“今天还没抓到”误判为“全市场停牌”。

---

## 6. 增量计算机制：一个指标一种策略

### 6.1 四种增量策略

| 策略 | 适用指标 | 如何判断“该算哪些” | 代码 |
|---|---|---|---|
| **水位追加** | `adj_factors`、`industry_index` | 派生水位之后的新日期 + 事件刷新集合 | `derive/adj_factors.py:274`、`derive/industry_index.py:342` |
| **内容摘要逐会话** | `option_greeks`、分钟重采样 | 输入/输出/模型/依赖的摘要是否变化 | `derive/option_greeks.py:348`、`derive/minute_resample.py:103` |
| **血缘指纹** | 日线回补后的因子/停牌 | 回补前后输入指纹是否变化 | `derive/lineage.py`、`backfill_cmds.py:325` |
| **全量重建 + 无变化不发布** | `futures_continuous` | 累计因子必须从头算；逐分区比较内容 | `derive/futures_continuous.py:248`、`storage/derived_output.py:27` |

### 6.2 增量决策流程

```mermaid
graph TD
    A["derive 请求\n(日更 / cne derive / backfill 后置)"] --> B{"指标是否\n逐会话独立?"}
    B -->|"是"| C["读取输入与输出摘要\nstale_sessions()"]
    C --> D{"摘要缺失或变化?"}
    D -->|"否"| E([不重算：current])
    D -->|"是"| F["只重算这些会话分区"]
    B -->|"否"| G{"能否水位追加?"}
    G -->|"是"| H["last_contiguous_dense_date\n+ 事件刷新/自愈集合"]
    G -->|"否"| I["全量重建\n(累计因子/换月)"]
    H --> J["只读水印后的分区\n+ refresh_set 全历史"]
    I --> K["逐分区比较内容\n_same_facts"]
    F --> L["计算并写 DerivedOutput"]
    J --> L
    K --> L
    L --> M{"输入修订\n仍是当前?"}
    M -->|"否"| N["InputChanged：拒绝发布\n下次重跑"]
    M -->|"是"| O{"发布门\n通过?"}
    O -->|"否"| P["候选进 _quarantine\n已发布数据不变"]
    O -->|"是"| Q["提交派生修订\n记录 input_revisions"]
    Q --> R([完成])

    classDef fail fill:#FFCDD2,stroke:#C62828,color:#7F1D1D
    class N,P fail
```

### 6.3 各指标的增量实现

#### `adj_factors`：追加 + 事件刷新 + 自愈

`compute_adj_factors`（`derive/adj_factors.py:2034`）默认是 **append-only**：

- `watermark = _adj_factors_watermark(config)`；只取水位之后的新交易日；
- 但以下情况会触发**全历史重对齐**：
  - 当日有除权事件 / 新上市（`_event_refresh_symbols`）；
  - 之前抓取失败的 symbol（`_retry_symbols`）；
  - 因子缓存早于最新 ex-date（`_stale_cache_symbols`）；
  - 已有 bar 但因子表覆盖不到的历史（`_uncovered_symbols`，有每次运行上限）；
  - 显式 `refresh_symbols` / `realign_symbols`。
- `realign` 与 `refresh` 的区别：回补改变了 bar 日期但因子本身没变 → 只重新对齐；
  除权事件变化 → 重新抓取因子。
- 供应商因子缓存在 `meta/adj_factors_cache/`，避免每天为每个 symbol 重新请求；
  缓存是否可用由 `_needs_refresh` 判断。
- 只有 `full=True` 或没有水位时才 `full-replace`。

**正确性守卫**：

- 连续性断言：单个 step 超过合理倍数（约 10x）视为断裂（`adj_factors.py:955`）；
- 事件修正必须有独立证据：`stock_factors.py` 用交易所参考价、原生 pre_close、
  Baostock 事件、股本比例等交叉验证，证据不足则只报告不改写；
- 发布时记录 `factor_event_proofs`，下一次修正可以复用或复核
  （`steps/finalize.py:201`）。

#### `industry_index`：水位增量 + PIT 成员

`derive_industry_index`（`derive/industry_index.py:342`）：

- 默认从 `covered_through("industry_index")` 的下一天开始，到 `end`；
- 用 `_prior_trading_day` 多读一天作为 `pct_change` 的基准，算完再裁掉；
- 申万成员用 `join_asof(backward)`：每天用“当天已知”的成员快照；
- 因此**旧日期不会因为新成员快照而改变**，日常只需要算新日期；
- 只有定义/权重口径变化才需要 `full=True`。

**正确性守卫**：`derived_checks.py:275` 检查：

- 每个 `(trade_date, industry_code, level)` 是否同时有 `equal`/`amount` 两种权重；
- `n_excluded == n_members - n_priced`；
- 每个 PIT 成员组是否都有指数行（防止截断的 derive 悄悄漏掉整个行业）。

#### `option_greeks`：逐会话摘要

`derive_option_greeks`（`derive/option_greeks.py:384`）：

- 先 `stale_sessions()`：对每个有 `option_bars` 的会话，比较
  `option_bars` 当日摘要、`futures_bars` **当月**摘要、模型版本、
  输出摘要、依赖摘要；
- 只重算 stale 会话；`full=True` 才全量；
- 每算完一个会话写一个 receipt，下一次直接读取比较。

**为什么不能只用水位**：历史回补、交易所补发某天、模型版本变化，
都可能让“旧会话”过期，而水位只向前走，永远看不到它们。

#### `futures_continuous`：全量重建，但无变化不发布

`derive_futures_continuous`（`derive/futures_continuous.py:248`）：

- 复权因子是**从每个产品第一个交易日开始累计**的，扩展尾部会破坏累计基准，
  所以必须全量重建；
- 成本被“产品数量”而非“合约数量/日期数量”限制；
- `DerivedOutput.write` 用 `_same_facts`（忽略 `fetched_at`）比较分区内容，
  相同就不写、不发布（`storage/derived_output.py:27`）；
- 如果重建后某产品历史消失，会删除过时的旧月份分区（`futures_continuous.py:291`）。

#### 历史停牌推导：窗口化 + 事件驱动

- 日常由 `trading_status` 快照记录当日停牌；
- 只有 `cne init` 或 `cne backfill daily_bars` 改变 bar 历史时，才触发全历史/窗口重建；
- 支持 `start`/`end` 按年分块，避免 2001→今天的一次性 cross-join 撑爆内存
  （`derive/trading_status_history.py:16`）；
- 只报告内部缺口，窗口夹在 symbol 自身首末 bar 之间。

#### 分钟重采样：逐会话内容摘要

`derive_minute_resample`（`derive/minute_resample.py:253`）：

- 没有水位，因为输入是“某天的 1m/5m”；
- 每个 session 的 receipt 记录输入摘要、代码摘要、输出摘要；
- 只有摘要变化的 session 才重建；
- 因此回补某天的分钟数据，只会重算那一天，不会全量重跑两年。

### 6.4 增量如何减少计算量

| 手段 | 减少的是什么 | 例子 |
|---|---|---|
| 水位 | 不扫历史分区 | `industry_index` 只算新日期 |
| 事件刷新集合 | 只对受影响的 symbol 全历史重对齐 | `adj_factors` 除权日只重算当事 symbol |
| 供应商缓存 | 不重复请求不变的因子序列 | `meta/adj_factors_cache/` |
| 内容摘要 | 不重算输入未变的会话 | `option_greeks`、分钟重采样 |
| 血缘指纹 | 回补后只重算真正变化的范围 | `_after_daily_bars`、`_after_corporate_actions` |
| 分区级替换 | 不重写整个数据集 | `DerivedOutput.write/remove` |
| 无变化不发布 | 不产生空修订、不触发下游 | `_same_facts` |
| 覆盖规划器 | 不重复请求已确认空白的格子 | `_attempts` 台账 |
| 断点续跑 | 不重做已成功单元 | 财报按报告期 unit、回补按 slice |

---

## 7. 增量正确性的难点与解法

### 7.1 难点一：迟到的历史数据

**问题**：某天回补了 2019 年的日线，或者交易所补发了某天的期权结算价。
水位已经走到 2026 年，增量逻辑看不到 2019 年。

**解法**：

- 回补命令在完成后显式跑血缘后置：
  - `daily_bars` 回补后 → 复权因子 realign + 停牌窗口重算
    （`backfill_cmds.py:325`、`:500`）；
  - `corporate_actions` 回补后 → 受影响 symbol 的因子重抓
    （`backfill_cmds.py:459`）；
- 派生自身也有摘要/指纹兜底：即使没有显式后置，`option_greeks`、
  分钟重采样下一次 derive 也会发现输入摘要变化。

### 7.2 难点二：累计型指标不能用“增量追加”

**问题**：`futures_continuous` 的复权因子从产品首日开始累计；
只追加新日期会让新旧因子的基准不一致。

**解法**：

- 明确标记为“全量重建”；
- 用 `_same_facts` 避免无变化发布；
- 用输入修订钉住，避免重建过程中输入被改写。

### 7.3 难点三：输入在计算过程中变了

**问题**：derive 读了 `daily_bars` 的旧修订，算了 10 分钟，
期间另一个 backfill 发布了新的 `daily_bars`。

**解法**：

- `capture_derive_inputs` 记录输入的 `revision` / `revision_id` / `content_digest`
  （`steps/finalize.py:104`）；
- `publish_derived_revision` 在提交前再次比较当前指针
  （`steps/finalize.py:173`）；
- `LakeWrite.expect` 在持锁提交时再检查一次（`storage/lake_write.py:683`）；
- 任何不一致 → `InputChanged` → 拒绝发布，下次重跑；**不会把两代输入混进一个结果**。

### 7.4 难点四：水位“前进过头”

**问题**：某天有部分数据，水位直接跳过去，后面永远不会再补。

**解法**：

- `watermark_date` 对 `session_dense` 数据集使用
  `last_contiguous_dense_date`：**停在第一个内部空洞之前**，而不是原始最大日期
  （`quality/verify.py:498`）；
- `valuation_metrics` 用 `last_dense_valuation_date`，稀疏 tip 不推进水位；
- 缺失的格子由规划器继续报 `gap`。

### 7.5 难点五：输入本身不完整

**问题**：`daily_bars` 还缺 2018 年，`adj_factors` 却算出了 2018 年的因子。

**解法**：

- `capture_derive_inputs` 记录每个输入的 `coverage_status`；
  任一输入 `partial`，派生修订也标 `coverage_status=partial`
  （`steps/finalize.py:181`）；
- 运行结果标 `warning` / `reason_code=input_coverage_limited`；
- 规划器对派生数据集有 `blocked` 状态：输入还没答复该周期时，
  不把派生结果当作完整。

### 7.6 难点六：厂商数据本身错了

**问题**：复权因子出现不合理的 1000x step；财报把“本期”写成“上期”。

**解法**：

- **连续性断言**：复权因子 step 超限即报告（`adj_factors.py:955`）；
- **独立证据修正**：股票事件因子只在交易所参考价、pre_close、Baostock、
  股本比例等独立证据一致时才改写（`stock_factors.py`）；
- **跨数据集对账**：`daily_bars × adj_factors × corporate_actions`
  检查 hfq 连续性与除权事件是否解释得通（`quality/cross_checks.py:1`）；
- **PIT 证据等级**：财报 `pit_quality=reconstructed`，查询 `pit_mode="strict"`
  只保留证据齐全版本；
- **不猜**：证据不足时保留原值并报告 finding，不静默修正。

### 7.7 难点七：行级指标的“伪独立”

**问题**：`option_greeks` 看起来逐行独立，但远期用同日 parity、利率用历史 as-of、
期货结算价来自当月数据。

**解法**：

- 把这些“辅助依赖”纳入摘要：`_session_dependencies` + `_input_digests`
  （`option_greeks.py:320`、`:338`）；
- 任一依赖变化，该会话就算 stale；
- 因此“行级计算”并不等于“忽略依赖”，而是**依赖被显式建模**。

---

## 8. 质量检查与验证命令

### 8.1 检查矩阵

| 维度 | 检查内容 | 命令 / 代码 |
|---|---|---|
| 契约 | schema、主键、单位、必填 | 写入时自动 `validate_dataframe` |
| 口径 | 占位 0、无成交价、bar 不变量 | `value_rules`、`_validate_bar_semantics` |
| 去重 | 同主键冲突、来源优先级 | `dedupe_by_primary_key` |
| 跨表 | 行情 × 日历、估值 × 行情、因子 × 除权 | `cne check` / `quality/cross_checks.py` |
| 派生结构 | 指标集合完整、权重配对、计数自洽 | `quality/derived_checks.py` |
| 完整性 | empty / stale / interior / shallow | `cne verify`、`quality/verify.py` |
| 新鲜度 | 水位 vs 锚点 | `cne status --datasets` |
| 发布 | 新增 error 是否阻断 | `publication_gate` |
| 审计 | 发布后错误是否让运行失败 | `audit_gate` |

### 8.2 推荐验证流程

```bash
# 1. 看哪些数据集有空/旧/内部缺口
cne status --datasets

# 2. 覆盖完整性（只读，给出修复命令）
cne verify

# 3. 质量检查（跨表 + 派生结构）
cne check

# 4. 全湖审计
cne audit

# 5. 严格读取某个指标
python - <<'PY'
from cnequity.query import load
df = load("daily_bars", symbols=["600519.SH"], adjust="hfq", strict_adj=True)
PY
```

### 8.3 针对派生指标的专项判断

- **复权因子**：`cne check` 会报告无法解释的因子 step；
  需要修复时用 `cne repair adj_factors` 或重新 `cne derive adj_factors --full`。
- **行业指数**：`derived_checks` 会报告缺失的成员组/权重配对；
  用 `cne derive industry_index --start ... --end ...` 补齐。
- **Greeks / 重采样**：如果怀疑过期，直接 `cne derive option_greeks` /
  `cne derive minute_bars_15m`，摘要机制会只重算变化的会话。
- **连续合约**：任何输入变化后直接 `cne derive futures_continuous`，
  它会全量重建并只在内容变化时发布。

---

## 9. 风险、边界与常见误区

| 风险 / 误区 | 说明 | 正确认识 |
|---|---|---|
| “所有指标都能增量” | 累计型指标（连续合约）必须全量 | 项目按指标语义选择策略，不强行统一 |
| “水位到了就都到了” | 水位只代表可安全声称覆盖的连续区间 | 内部空洞会被水位挡住，由规划器继续补 |
| “行级指标没有依赖” | Greeks 依赖当日远期、利率、期货结算 | 依赖被摘要显式建模 |
| “源端值一定对” | 免费来源会错、会缺、会改口径 | 连续性断言 + 独立证据 + 跨表对账 |
| “修正是原地覆盖” | 已发布数据不改写 | 修正发布新 revision，可固定版本复现 |
| “快照数据能补历史” | 人气榜、新闻等只能从启用日积累 | `snapshot_only` 明确拒绝伪造历史 |
| “strict 模式更慢但没必要” | 默认 `strict_adj=False` 会用 1.0 因子 | 研究复权收益时应显式 `strict_adj=True` |
| “派生失败会污染主数据” | 派生写独立 checkout，失败不提交 | 已发布数据不受影响，重跑即可 |

---

## 10. 代码地图

| 关注点 | 文件 |
|---|---|
| 数据集契约 | `src/cnequity/domain/datasets.py`、`domain/schemas.py` |
| 单位/占位值规则 | `domain/value_rules.py`、`domain/units.py` |
| 主键去重与来源优先级 | `domain/canonical.py` |
| 写入校验与暂存 | `storage/parquet.py`、`domain/schemas.py:1848` |
| 合并与发布 | `storage/lake_write.py`、`storage/revisions.py` |
| 派生输出 | `storage/derived_output.py`、`steps/finalize.py:132` |
| 复权因子 | `derive/adj_factors.py`、`derive/stock_factors.py` |
| 行业指数 | `derive/industry_index.py` |
| 连续合约 | `derive/futures_continuous.py` |
| 期权 Greeks | `derive/option_greeks.py` |
| 分钟重采样 | `derive/minute_resample.py` |
| 停牌历史 | `derive/trading_status_history.py` |
| 市场宽度/情绪 | `derive/market_breadth.py`、`derive/sentiment_scores.py` |
| 血缘与指纹 | `derive/lineage.py`、`backfill_cmds.py:325` |
| 覆盖规划 | `src/equitylake_core/plan.py`、`quality/planned_coverage.py` |
| 覆盖验证 | `quality/verify.py` |
| 审计 | `quality/audit.py`、`quality/cross_checks.py`、`quality/derived_checks.py` |
| 发布门 | `quality/publication.py` |
| 查询语义 | `query/reader.py:1064`、`query/views.py` |
| 原始留档 | `storage/raw_archive.py` |

---

## 附录：一句话记忆

- **采集层**：源 → 适配器 → 校验 → 暂存 → 合并 → 发布；坏行不进湖。
- **行级指标**：输入当天/当行即可算，但依赖必须显式建模。
- **历史指标**：等输入完备，按水位/摘要/全量策略算。
- **增量正确性**：水位只走到连续处；摘要发现迟到变化；输入修订钉住结果；
  无变化不发布；失败不回滚已发布数据。
