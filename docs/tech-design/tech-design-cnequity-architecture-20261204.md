---
需求名称: CNEquity 架构与数据分层处理流程（新人上手指南）
PRD 来源: 对话输入
生成时间: 2026-12-04
项目路径: D:\datalake\app\CNEquity
技术栈: Python 3.11+、Polars、DuckDB/DuckLake、pyarrow、FastAPI、click、pytest、ruff
模板类型: 详细模板（架构定制）
澄清记录: 0（默认采用全工程扫描、中文文档、输出到 docs/tech-design/）
文档版本: v1.0
---

# CNEquity 架构与数据分层处理流程

> 本文面向准备阅读/贡献代码的新人，从数据架构师视角说明：项目目标、两层架构、数据分层与处理流程、存储与发布、质量体系、消费接口、扩展点和上手路径。
>
> **说明**：本文是“现状说明”，不是功能变更设计，因此图中的颜色只用于区分职责类型，**没有新增/修改节点**需要高亮。

---

## 目录

- [1. 项目目标与定位](#1-项目目标与定位)
- [2. 约束条件](#2-约束条件)
- [3. 总体架构](#3-总体架构)
- [4. 数据分层与数据集契约](#4-数据分层与数据集契约)
- [5. 数据采集与加工流程](#5-数据采集与加工流程)
- [6. 存储与发布机制](#6-存储与发布机制)
- [7. 质量体系](#7-质量体系)
- [8. 消费接口](#8-消费接口)
- [9. 关键扩展点（贡献代码从这里开始）](#9-关键扩展点贡献代码从这里开始)
- [10. 代码地图](#10-代码地图)
- [11. 测试与质量门](#11-测试与质量门)
- [12. 新人上手路径](#12-新人上手路径)
- [13. 风险点与注意事项](#13-风险点与注意事项)
- [14. 常见问题与故障排查](#14-常见问题与故障排查)
- [15. 附录](#15-附录)

---

## 1. 项目目标与定位

### 1.1 背景与价值

CNEquity 是一个**在本机运行的中国市场研究数据湖**：从公开或自有授权的来源持续采集，统一口径后存为开放的 Parquet，再通过 Python、SQL、控制台和只读 MCP 查询（`docs/zh/architecture/overview.md:3`）。

它解决的不是“临时取一个数”，而是：

- **同一份历史被多项研究反复使用**，需要知道数据从哪来、覆盖到哪、何时改过。
- **避免幸存者偏差**：保留退市股与版本化历史股票池。
- **研究口径可检查**：复权因子、PIT 财报、历史股票池都有证据要求。
- **纠错可追溯**：已发布数据不原地修改，修正发布成新修订。
- **可恢复**：任何一步失败都不破坏已发布数据，重跑从断点继续。

### 1.2 目标用户

| 用户 | 典型诉求 |
|---|---|
| 量化研究者 | 跨分红/送转的历史收益、PIT 财报、历史股票池 |
| 回测/模型开发者 | 可直接读取的 Parquet/DuckDB，固定修订复现 |
| AI Agent 使用者 | `cne mcp` 只读工具，直接问 A 股历史 |
| 数据工程贡献者 | 新增数据集、来源适配器、质量检查、派生计算 |

### 1.3 设计原则（代码与文档都在执行）

来自 `docs/zh/architecture/overview.md:17-23`：

1. **如实描述质量**：缺失写 `NULL`，休市不补造行情，来源失败保留旧数据并把运行标为 `degraded`。
2. **数据在用户手里**：本地开放格式，采集范围/来源/调度由配置决定。
3. **研究口径可检查**：原始价格与复权因子分开存；历史股票池、PIT、复权各有证据要求，证据不足时严格查询拒绝返回。
4. **纠错可追溯**：已发布数据不原地修改；修正发布成新修订。
5. **可恢复**：失败不破坏已发布数据，续跑从停下处继续。

### 1.4 明确边界

- 项目处于 **0.x**，**不含回测引擎或下单执行**；湖可作为下游输入。
- **仓库不附带市场数据**；磁盘、调度、上游可达性由使用者承担。
- 代码许可 Apache-2.0，**不授予上游数据的再分发权**（`docs/zh/legal-and-data-sources.md`）。
- 快照类数据只能从启用那天起积累，不能凭空补出历史。

---

## 2. 约束条件

### 2.1 技术约束

- Python **3.11+**（classifiers 覆盖 3.11–3.14），`src` 布局，setuptools 打包（`pyproject.toml`）。
- 数据层固定为 **Polars + DuckDB/DuckLake + Parquet + SQLite**；**没有 ORM**。pandas 仅用于 Excel/PDF 解析，不作为数据层。
- 入口：`cne = cnequity.cli.main:cli`（`pyproject.toml:143-147`）。
- 依赖一次性安装，不拆 extras；来源在配置里启用但包缺失是 `cne doctor` 要抓的问题。

### 2.2 运行约束

- 免费来源不稳定：限速、重试、冷却、降级是常态，不是异常。
- TDX 在中国大陆以外通常不可达；演示/建湖需要合适网络出口。
- 快照数据集（新闻、人气榜等）历史从启用日开始。
- 调度按**北京时间**触发，与宿主机时区无关（`configs/cnequity.example.toml` 的 `[job.daily]`）。

### 2.3 合规与安全约束

- 只读 MCP/控制台；任务操作走白名单（`ops/catalog.py`）。
- 凭证不写清单/检查点/溯源；配置字段 `repr=False`，原始响应归档前清洗 URL/参数。
- 不提交密钥；pre-commit 的 gitleaks 与 CI 的 secret-scan 双重拦截。
- 数据许可与代码许可分离。

---

## 3. 总体架构

### 3.1 两层架构

代码明确分为两层（`docs/zh/architecture/overview.md:29`）：

| 层 | 路径 | 职责 | 硬约束 |
|---|---|---|---|
| 市场无关的湖引擎 | `src/equitylake_core/` | 湖目录、写入、覆盖台账、规划器、锁 | 不得出现 A 股/厂商/数据集名称 |
| A 股市场层 | `src/cnequity/` | 数据集契约、来源适配器、调度、质量、查询语义、CLI | 通过注册表向核心声明数据集 |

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

actor "研究者 / AI Agent" as USER

package "消费层" {
  [cne CLI] as CLI
  [Python API\nload() / scan()] as PYAPI
  [DuckDB SQL 视图] as SQLV
  [cne serve\n只读控制台] as SERVE
  [cne mcp\n只读 MCP] as MCP
}

package "编排层 cnequity/orchestrator" {
  [JobEngine\nwaves / phases] as ENGINE
  [步骤注册表\nSTEP_REGISTRY] as REG
  [运行清单\nManifest] as MANIFEST
}

package "加工层 cnequity" {
  [来源适配器\ndatasets/* + sources/*] as ADAPTERS
  [流水线步骤\nsteps/*] as STEPS
  [派生计算\nderive/*] as DERIVE
  [质量检查\nquality/*] as QUALITY
}

package "湖引擎 equitylake_core" {
  [覆盖规划器\nplan] as PLAN
  [原子发布 / 修订\nwrite / read] as PUBLISH
  [锁\nlock] as LOCK
}

package "存储" {
  database "DuckLake 目录\nlake/catalog.sqlite" as CATALOG
  folder "已发布 Parquet\nlake/data/main/..." as LAKE
  folder "暂存\nstaging/" as STAGING
  folder "元数据\nmeta/" as META
}

USER --> CLI
USER --> PYAPI
USER --> SERVE
USER --> MCP

CLI --> ENGINE
SERVE --> PYAPI
MCP --> PYAPI
PYAPI --> CATALOG
SQLV --> CATALOG
SQLV --> LAKE

ENGINE --> REG
ENGINE --> STEPS
ENGINE --> MANIFEST
MANIFEST --> META
STEPS --> ADAPTERS
STEPS --> STAGING
STEPS --> PLAN
PLAN --> CATALOG
STEPS --> PUBLISH
PUBLISH --> CATALOG
PUBLISH --> LAKE
DERIVE --> PUBLISH
QUALITY --> META
@enduml
```

### 3.2 模块职责表

| 模块 | 路径 | 职责 |
|---|---|---|
| CLI | `src/cnequity/cli/` | 参数解析、调用引擎、渲染输出；`main.py` 导入即注册命令 |
| 配置 | `src/cnequity/config/` | TOML 加载/校验、模板、凭证来源、升级 |
| 领域 | `src/cnequity/domain/` | `DatasetSpec`、schema/主键、符号、分区、PIT、findings、市场时间 |
| 来源传输 | `src/cnequity/sources/` | TDX/EastMoney/交易所/Sina/THS/Tushare 等连接、限速、重试、解析公共部分 |
| 数据集适配器 | `src/cnequity/datasets/<dataset>/` | 每数据集按来源拆模块，产出 DataFrame |
| 流水线步骤 | `src/cnequity/steps/` | `@register_step`；写 staging，不直接发布 |
| 编排 | `src/cnequity/orchestrator/` | 引擎、注册表、阶段、wave、依赖、worker、清单、锁 |
| 存储 | `src/cnequity/storage/` | `StagingWriter`、`LakeWrite`、修订、快照、覆盖、Parquet |
| 质量 | `src/cnequity/quality/` | 审计、各类检查、发布门、审计门 |
| 派生 | `src/cnequity/derive/` | 复权因子、行业指数、停牌历史、Greeks 等 |
| 查询 | `src/cnequity/query/` | `load()`/`scan()`、DuckDB 视图 |
| 诊断/运维 | `src/cnequity/diagnostics/`、`ops/` | doctor、preflight、来源健康、白名单任务 |
| 服务/MCP | `src/cnequity/serve/`、`mcp_server/` | 只读控制台 API 与 MCP 工具 |

### 3.3 依赖方向（有测试强制）

1. **分层棘轮**：`tests/unit/test_import_layers.py` 给每个模块排名，只允许导入更低层；`import_layer_baseline.txt` 只能缩小。
2. **核心边界**：`tests/unit/test_core_boundary.py` 禁止核心模块出现数据集/厂商字符串，或导入适配器/步骤/派生。
3. **只读层隔离**：`tests/unit/test_architecture_boundaries.py` 禁止 `query/`、`quality/` 导入 `cnequity.steps`。

> 新人最容易犯的错：在 `query/` 里为了复用而 `import cnequity.steps`，或在 `equitylake_core` 里写 `if dataset == "daily_bars"`。这两条都会被测试拦下。

### 3.4 关键设计决策

| 决策 | 选择 | 理由 |
|---|---|---|
| 存储 | DuckLake 目录 + 文件即分区 Parquet | 快照即版本；读者固定快照得到一致视图；无需长事务 |
| 写入 | 采集先落 staging，再检出/合并/发布 | 失败不破坏已发布数据；可续跑；发布原子 |
| 增量 | 覆盖台账 + 规划器 | 建湖/日更/回补/修复问同一个问题：哪些格子欠着 |
| 研究语义 | `load()` 承担复权/股票池/PIT | `scan()`/SQL 只读原始字段，避免隐式口径 |
| 质量 | 写入校验 + 发布门 + 审计门 | 坏行不进湖；发布前可拦；发布后只决定运行状态 |
| 错误 | 类型化异常 + `reason_code` + `StepResult` | 失败可归因、可降级、可续跑 |
| 扩展 | 数据集注册表 + 步骤注册表 | 新增数据集只需三处声明，核心不感知市场 |

### 3.5 数仓分层视角（辅助理解）

把项目映射到传统数仓的 **ODS → DWD → DWS → ADS** 分层，可以快速建立“数据从哪来、在哪里被加工、最终怎么被消费”的心智模型。注意这是**概念映射**，不是物理上的强制分层。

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

package "数据源 Source" {
  [TDX / 交易所 / EastMoney\nSina / THS / Tushare] as SRC
}

package "ODS 贴源层\n原始响应 + 批次暂存" {
  [原始响应归档\nmeta/raw（可选）] as ODS_RAW
  [批次暂存\nstaging/数据集/run_id=...] as ODS_STG
}

package "DWD 明细层\ncurated：已校验、去重、带溯源" {
  [采集数据集 78 个\ninstruments / daily_bars / corporate_actions ...] as DWD
}

package "DWS 派生层\nderived：跨表/跨期计算" {
  [派生数据集 8 个\nadj_factors / industry_index / 停牌历史 / Greeks ...] as DWS
}

package "ADS 应用层\n查询语义 + 只读服务" {
  [Python load / scan] as ADS_PY
  [DuckDB 视图 / SQL] as ADS_SQL
  [cne serve API] as ADS_SERVE
  [cne mcp 工具] as ADS_MCP
  [cne storage export] as ADS_EXPORT
}

package "元数据与治理\n贯穿所有层" {
  [湖目录\ncatalog.sqlite：快照 + 修订] as CAT
  [覆盖台账\n_attempts] as COV
  [运行清单\nmanifest.db] as MAN
  [质量\nfindings + 发布门/审计门] as QUAL
  [调度与锁\nrun / write / reader] as OPS
}

SRC --> ODS_RAW
SRC --> ODS_STG
ODS_STG --> DWD : compact\n校验 + 合并 + 发布门
ODS_RAW ..> DWD : 审计 / 回放证据
DWD --> DWS : derive\n读已提交输入
DWD --> ADS_PY
DWS --> ADS_PY
DWD --> ADS_SQL
DWS --> ADS_SQL
DWD --> ADS_SERVE
DWS --> ADS_SERVE
DWD --> ADS_MCP
DWS --> ADS_MCP
DWD --> ADS_EXPORT
DWS --> ADS_EXPORT
CAT .> ODS_STG
CAT .> DWD
CAT .> DWS
COV .> DWD
MAN .> ODS_STG
QUAL .> DWD
QUAL .> DWS
OPS .> ODS_STG
@enduml
```

**分层映射**

| 传统数仓层 | 本项目对应 | 物理位置 | 主要加工动作 |
|---|---|---|---|
| **ODS 贴源层** | 原始响应归档 + 批次暂存 | `meta/raw/`（可选）、`staging/<数据集>/run_id=...` | 适配器取数 → 按批次落盘 → 校验 + 封条；staging 是**临时层**，发布后清理 |
| **DWD 明细层** | curated 采集数据集（78 个） | `lake/data/main/<数据集>/<分区>/` | 类型/主键/业务规则校验、去重、写溯源列；按主键排序、写成后不改 |
| **DWS 派生层** | derived 派生数据集（8 个） | 同上（derived 层） | 读**已提交**的 DWD 计算：复权因子、行业指数、停牌历史、Greeks 等；发布为独立修订 |
| **ADS 应用层** | 查询语义 + 只读服务 | `query/`、`duckdb/`、`serve/`、`mcp_server/` | `load()` 复权/股票池/PIT；SQL 视图；控制台、MCP、`storage export` |
| **元数据/治理** | 湖目录、覆盖台账、运行清单、质量、锁 | `lake/catalog.sqlite`、`meta/` | 快照与修订、覆盖答复、findings、运行账本、调度与锁 |

**与传统数仓的关键差异**

1. **ODS 不默认长期保留**：原始响应归档是可选项，`staging/` 是临时层，发布后清理；传统 ODS 通常是长期贴源镜像。
2. **DWD 不是原始镜像**：curated 已做口径归一、校验和去重，并带 `source` / `data_version` / `fetched_at`；原始字节只留在可选归档里。
3. **DWS 不是固定宽表/星型模型**：derived 既含行级派生（复权因子、停牌历史），也含聚合（行业指数）；共享维度由 `instruments`、`trading_calendar` 等数据集承担，而不是独立维表。
4. **ADS 不是独立物理层**：它是查询语义 + DuckDB 视图 + 只读服务，直接读 DWD/DWS；用 revision/snapshot 固定版本复现。
5. **加工方式是 ELT + 湖仓发布**：转换用 Polars/DuckDB 完成，发布是“目录事务 + 快照”，不是传统批量分区覆盖。
6. **数据流可反向**：派生层发现输入缺口时可以触发明细层回补（如复权因子回补价格），但回补仍走同一套 staging → compact → 发布路径，并受修订复核约束。

> 一句话记忆：**源 → ODS（贴源/暂存）→ DWD（curated 明细）→ DWS（derived 派生）→ ADS（查询/服务）**；元数据、覆盖、质量、锁贯穿每一层。

---

## 4. 数据分层与数据集契约

### 4.1 研究分层 L0–L9

数据集按研究用途分为 L0–L9（`domain/datasets.py:64`、README「数据范围」）：

| 层级 | 用途 | 代表数据集 |
|---|---|---|
| L0 | 基础参考 | 证券主数据、交易日历、交易状态、曾用名 |
| L1 | 行情 | 日线、指数、涨跌停、复权因子、分钟线/分笔、退市事件 |
| L2 | 公司事件 | 公司行为、公告索引、业绩预告、增减持、回购 |
| L3 | 基本面 | 财报、主营构成、估值、股本、股东、一致预期 |
| L4 | 资金面 | 北向、融资融券、龙虎榜、资金流、大宗交易 |
| L5 | 结构行业 | 指数成分、行业/板块成分、行业指数 |
| L6 | 宏观 | 宏观指标、市场宽度 |
| L7 | 舆情与轮动 | 新闻、快讯、互动易、情绪、人气、板块行情 |
| L8 | 风险合规 | 股权质押、解禁、监管事件 |
| L9 | 衍生品 | 期货/期权合约、逐合约行情、连续合约、Greeks |

当前注册表统计（`DATASETS`）：

| 维度 | 数量 |
|---|---|
| 数据集总数 | **86** |
| 存储层：curated / derived | **78 / 8** |
| 研究层级 | L4=17、L7=13、L1=12、L2=9、L9=9、L3=9、L0=8、L5=4、L8=3、L6=2 |
| 支持档位 | core=12、extended=17、best_effort=44、optional=13 |

### 4.2 存储层 vs 研究分层

这是两个**正交**概念（`domain/datasets.py:107-125`）：

- `layer`：Parquet 存在哪里（`curated` 采集数据 / `derived` 派生数据）。
- `tier`：数据用来做什么（L0–L9）。
- 例：`adj_factors` 是 derived 存储，但属于 L1 研究输入。

### 4.3 DatasetSpec：数据集契约

每个数据集在 `domain/datasets.py` 声明一个 `DatasetSpec`，关键字段：

| 字段 | 含义 |
|---|---|
| `tier` / `layer` / `support` | 研究层级 / 存储层 / 支持档位 |
| `partition_col` / `partition_granularity` | 分区键与粒度（day/month/quarter/year；None=单文件） |
| `date_col` | 查询日期列，默认同分区列 |
| `fetch_semantics` | `by_date`（按日可补）或 `snapshot`（只抓运行日） |
| `watermark` | 是否维护日期水位 |
| `pit_quality` | PIT 证据等级（strict/reconstructed/best_effort） |
| `backfill_source` | 允许 snapshot 数据集回补的历史来源 |
| `history_horizon_days` / `history_floor_date` / `source_retired_date` | 来源能力边界（滚动条数 / 固定起点 / 已停更） |
| `primary_source` / `backup_source` / `backup_gaps` | 主备来源及其覆盖缺口 |
| `partial_rows` | 是否允许按行隔离坏数据 |

`tests/unit/test_dataset_registry.py` 检查注册表与 `domain/schemas.py` 的 schema/主键同步。

### 4.4 支持档位

| 档位 | 含义 | 默认 |
|---|---|---|
| `core` | 核心承诺：可重建历史、日更稳定、有独立核对 | 开启 |
| `extended` | 可重建、稳定但非必需，或单一来源 | 开启 |
| `best_effort` | 不可重建（快照从启用水起）或不稳定 | 默认关闭 |
| `optional` | 有独立开关 | 默认关闭 |

### 4.5 单一事实源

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

package "单一事实源" {
  [domain/datasets.py\nDATASETS: DatasetSpec] as SPEC
  [domain/schemas.py\nDATASET_SCHEMAS + 主键] as SCHEMA
  [steps/*\n@register_step] as STEP
}

package "消费者" {
  [覆盖规划器 plan] as PLAN
  [compact / 发布] as COMPACT
  [查询 load / scan] as QUERY
  [DuckDB 视图] as VIEWS
  [审计 / 质量检查] as AUDIT
  [文档 / 数据集目录] as DOCS
}

SPEC --> PLAN
SPEC --> COMPACT
SPEC --> QUERY
SPEC --> VIEWS
SPEC --> AUDIT
SPEC --> DOCS
SCHEMA --> COMPACT
SCHEMA --> QUERY
STEP --> COMPACT

note bottom of SPEC
  新增数据集 = DatasetSpec
  + schemas/主键
  + 一个已注册步骤
end note
@enduml
```

---

## 5. 数据采集与加工流程

### 5.1 端到端主流程

```mermaid
graph TD
    A["配置文件 configs/*.toml"] --> B["cne CLI<br/>init / daily / backfill / events"]
    B --> C["JobEngine<br/>按 wave / phase 调度"]
    C --> D["步骤注册表<br/>依赖解析与锁"]
    D --> E["来源适配器<br/>TDX / EastMoney / 交易所 / Sina / THS / Tushare"]
    E --> F{"采集是否成功?"}
    F -->|"是"| G["写入 staging<br/>校验 + 原子写 + 封条"]
    F -->|"否"| H["类型化错误<br/>标记 degraded / failed"]
    G --> I["compact / LakeWrite<br/>检出 + 合并 + 去重 + 校验"]
    I --> J{"发布门是否通过?"}
    J -->|"通过或 off"| K["目录事务提交<br/>新快照 + 修订 + 覆盖答复"]
    J -->|"拦截"| L["候选分区进 _quarantine"]
    K --> M["已发布 Parquet<br/>lake/data/main"]
    K --> N["覆盖台账 _attempts"]
    M --> O["查询层<br/>load / scan / DuckDB"]
    M --> P["派生层<br/>复权因子 / 行业指数 / 停牌 / Greeks"]
    P --> K
    O --> Q["研究者 / cne serve / cne mcp"]
    H --> R["cne run retry / 下次续跑"]
    R --> C

    classDef fail fill:#FFCDD2,stroke:#C62828,color:#7F1D1D
    classDef store fill:#E8F4FD,stroke:#2980B9,color:#1F3A5F
    classDef compute fill:#D5F5E3,stroke:#27AE60,color:#1D6A38
    class H,L fail
    class G,I,K,M,N store
    class C,D,E,O,P compute
```

**关键点**

1. **配置驱动**：采集哪些数据集、用哪些来源、并发/限速、调度组，全部来自 TOML。
2. **注册表驱动**：步骤通过 `@register_step` 注册，引擎按 `depends_on` 组 wave；`finalize` 组的步骤总在同组最后。
3. **两段式落盘**：步骤只写 `staging/`；`compact` 才把候选分区发布进湖。
4. **派生数据也走发布**：`derive_*` 生成独立的 derived revision，不与采集数据混写。

### 5.2 建湖 `cne init`

`--profile quick`：全市场最近约 3 年；`--profile full`：全市场自 2016-01-01 起（`setup_cmds.py:44-63`）。demo/sample 是独立小湖，不走正式湖配置。

```mermaid
graph TD
    S(["cne init --profile quick|full"]) --> P1["phase1_reference<br/>instruments + trading_calendar"]
    P1 --> P2C["phase2c<br/>daily_bars 全市场回补"]
    P2C --> P2A["phase2a<br/>corporate_actions 全历史"]
    P2A --> P3["phase3<br/>index_bars + trading_status 当前快照"]
    P3 --> P4["phase4_finalize<br/>compact → 复权因子 → 行业指数 → 审计"]
    P4 --> P5["phase5<br/>停牌历史派生 + compact"]
    P5 --> E(["建湖完成：日线可查"])
    P1 -.->|"失败"| X1["阻断：停止后续阶段"]
    P2C -.->|"失败"| X1
    P2A -.->|"失败"| X2["非阻断：继续，留下欠账"]
    P3 -.->|"失败"| X2
    P4 -.->|"非阻断步骤失败"| X3["已发布数据保留<br/>lake_usable=true"]
    X2 --> P4
    X3 --> E
    X1 --> R(["重跑 cne init 续跑"])
    X2 --> R
```

- 阶段与步骤定义在 `orchestrator/init_phases.py:9-22`；默认顺序在 `:68-75`。
- `phase2a`（公司行为）与 `phase3`（指数/状态）是**非阻断**阶段；失败不阻止日线发布，下次 init 只补欠账。
- 续跑依据运行账本：已成功的批次不重拉，历史窗口记录在 run 元数据里。

### 5.3 日更 `cne run daily`

日更由 **waves（固定主干）** + **schedule groups（附加数据集）** 组成，配置在 `[[job.daily.waves]]` 与 `[job.daily.groups.*]`。

```mermaid
graph TD
    S(["cne run daily"]) --> W1["wave: reference<br/>instruments / trading_calendar / trading_status"]
    W1 --> W2["wave: corp_actions_to_bars<br/>corporate_actions → daily_bars"]
    W2 --> W3["wave: parallel_core<br/>index_bars"]
    W3 --> W4["wave: finalize<br/>compact → 复权因子 → 行业指数 → 同行快照 → 审计"]
    W4 --> G["按时间依次运行调度组<br/>core → capital → signals → fundamentals → macro_risk → research → derivatives …"]
    G --> C(["每个组以 compact 结束"])
    W1 -.->|"非交易日且非 events 家族"| SKIP(["skipped: non_trading_day"])
    W4 -.->|"审计 error 且 audit_gate=block"| FAIL(["运行 failed<br/>已发布数据不撤回"])
```

默认调度组（北京时间，`configs/cnequity.example.toml`）：

| 组 | 时间 | 主要内容 |
|---|---|---|
| `core` | 16:00 | 参考、公司行为、日线、指数、财报、股本、复权、行业指数 |
| `capital` | 17:00 | 资金流、北向、融资融券、估值、板块成分 |
| `signals` | 17:20 | 龙虎榜、大宗交易 |
| `fundamentals` | 17:35 | 业绩预约、指数/行业成分、股东人数 |
| `macro_risk` | 17:55 | 宏观、市场宽度、解禁、商品 |
| `research` | 18:15 | ETF 资料、机构持仓、一致预期、人气、板块、情绪 |
| `derivatives` | 18:30 | 期货/期权合约与行情、连续合约、Greeks |
| `intraday` | 18:45 | 分钟线及 15/30/60 分钟重采样 |
| `ticks` | 19:00 | 分笔成交 |
| `actions_sweep` | 19:30（每周） | 全市场公司行为兜底扫描 |

- `daily` 家族共用 `daily_ingestion` 锁；组之间串行，重叠的组会被丢弃而不是排队。
- 非交易日直接 `skipped: non_trading_day`（events 家族除外）。

### 5.4 回补 `cne backfill`

回补和建湖/日更问的是同一个问题：**这个范围里哪些格子应有却还没有**（`equitylake_core/plan.py:1-8`）。

```mermaid
graph TD
    A["cne backfill <dataset> --start/--end"] --> B["构造 Scope<br/>数据集 + 实体 + 时间窗 + redo"]
    B --> C["规划器读取湖<br/>不发起请求"]
    C --> D["枚举应有格子<br/>切法 + 交易日历 + 证券范围"]
    D --> E["减去已发布行"]
    E --> F["减去覆盖台账中已确认空白的格子"]
    F --> G["剩余 gap 交给来源"]
    G --> H["按批次采集 → staging"]
    H --> I["compact / 发布"]
    I --> J(["覆盖台账更新"])
    G -.->|"来源不覆盖该窗口"| K["capability_limit<br/>记录原因"]
    K --> J
```

- `redo` 控制是否重问已确认空白：`gaps`（默认）/ `empty` / `all`。
- 来源能力边界由 `DatasetSpec` 的 `history_horizon_days` / `history_floor_date` / `source_retired_date` 表达，避免把“取不到”误判为“还没取”。

### 5.5 事件流 `cne run events`

新闻、公告等**按自然日历**发布，不看交易日历，使用独立的 `events_ingestion` 锁，可与晚间日更并行（`orchestrator/engine.py:176-186`）。

默认事件组：

| 组 | 时间 | 内容 |
|---|---|---|
| `disclosures` | 20:00 | 公告索引 + compact |
| `regulatory` | 20:20 | 监管事件（读取已提交公告的派生） |
| `news_wire` | 21:00 | 新闻标题、快讯 + compact |

```mermaid
graph TD
    S(["cne run events / 系统定时器"]) --> D["events_ingestion 锁<br/>不看交易日历"]
    D --> G1["组 disclosures 20:00<br/>announcement_index → compact"]
    G1 --> G2["组 regulatory 20:20<br/>读取已提交公告 → regulatory_events → compact"]
    G2 --> G3["组 news_wire 21:00<br/>news_headlines / flash_news_wire → compact"]
    G3 --> E(["事件数据可查"])
    D -.->|"同一组重复触发"| L["锁被占：本次丢弃<br/>不排队"]
    G1 -.->|"来源失败"| X["记录 degraded<br/>下次按对账尾重读"]
    G2 -.->|"公告尚未提交"| Y["regulatory 为空或延后"]
```

- 事件流与晚间日更使用不同锁，可并行；但同组重复触发会被丢弃，不做排队。
- 新闻/公告按对账尾重读，跳过某次触发不会丢数据。

### 5.6 失败、降级与续跑

```mermaid
graph TD
    A["运行开始"] --> B["获取运行锁 + 运行账本"]
    B --> C["执行 wave / phase"]
    C --> D{"步骤结果"}
    D -->|"success"| E["继续下一步"]
    D -->|"warning / degraded"| F["记录 reason_code，继续"]
    D -->|"failed 且阻断"| G["停止后续阶段"]
    D -->|"failed 且非阻断"| H["继续，留下 owed_steps"]
    E --> K["finalize: compact / 审计"]
    F --> K
    G --> I["运行 failed"]
    H --> J["可能 lake_usable=true"]
    I --> L["进程退出即释放锁"]
    J --> L
    K --> L
    L --> M(["下次 cne init / cne run retry 从账本续跑"])
```

- 状态词汇：`running`、`success`、`degraded`、`failed`、`skipped`、`blocked`、`interrupted`、`superseded`；批次另有 `queued`、`stale`。
- `success` / `degraded` / 跳过 → 退出码 0；真正失败非 0。
- 锁由操作系统持有，进程退出即释放；**不要靠删锁文件恢复**。

---

## 6. 存储与发布机制

### 6.1 湖目录布局

| 路径 | 内容 |
|---|---|
| `lake/catalog.sqlite` | 湖目录库：文件归属快照、数据集修订、覆盖台账 |
| `lake/data/main/<数据集>/<分区>/` | 已发布 Parquet |
| `staging/` | 采集中批次、发布前检出分区 |
| `_quarantine/` | 被发布门/写入校验拦下的候选与隔离行 |
| `meta/` | `manifest.db`、质量报告、来源缓存、原始响应、快照、锁 |
| `duckdb/` | SQL 视图库 |
| `logs/`、`backups/` | 命令日志、元数据备份 |

**文件即分区**：一个文件只属于一个分区，目录名是分区值；按主键排序写出，写成后不改；发布登记新文件、整文件删除被替换的旧文件；检出用硬链接。

### 6.2 写入与发布路径

```mermaid
graph TD
    A["步骤产出 DataFrame"] --> B["StagingWriter.write_batch"]
    B --> C{"写入校验通过?"}
    C -->|"整批"| D["原子写 Parquet + 封条 sha256"]
    C -->|"部分行允许"| E["write_usable_batch<br/>有效行通过，坏行进 _quarantine"]
    C -->|"失败"| F["整批拒绝<br/>批次 failed"]
    D --> G["compact: 检出目标分区"]
    E --> G
    G --> H["合并 + 去重<br/>证据类别 / fetched_at / 来源优先级"]
    H --> I["复核基础修订与输入修订"]
    I -->|"已变化"| J["拒绝提交<br/>已发布数据不变，重跑即可"]
    I -->|"未变化"| K{"发布门 publication_gate"}
    K -->|"off / 通过"| L["一个目录事务提交<br/>快照 + 修订 + 覆盖答复"]
    K -->|"block 且新增 error"| M["只拦下问题数据集<br/>其余继续"]
    M --> L
    L --> N(["读者看到全部或全无"])
    J --> O(["重新运行 cne backfill / daily"])
```

- `StagingWriter`（`storage/parquet.py:144`）先 `validate_dataframe` + `sanitize_dataset_rows`，再原子写并封条。
- `LakeWrite`（`storage/lake_write.py:566`）负责检出、合并、提交；提交前复核基础修订与声明输入。
- 只读消费不会持写锁；写锁只在提交时短暂持有。

### 6.3 修订、快照与保留

- 每次发布产生 revision（编号 + id），记录在湖目录。
- **每次目录提交是一个快照**；快照号就是整个湖的版本，读者固定快照得到一致视图。
- 保留：最近 `keep_generations` 个修订中、`keep_days` 天内当过当前修订的；`cne storage hold` 登记的在保留期内保留。
- 已发布数据不原地修改；修正发布新修订。
- 被清理的修订仍有记录，再读会明确失败，不会改读更新版本。
- 长期复现：`cne snapshot create --research` + 查询参数/配置/软件版本。

### 6.4 覆盖台账与规划器

覆盖状态（`equitylake_core/plan.py:14-30`）：

```mermaid
graph TD
    A["请求范围 scope"] --> B["枚举应有格子<br/>切法 + 交易日历 + 证券范围"]
    B --> C{"已发布行存在?"}
    C -->|"是"| D{"后续尝试证明不完整?"}
    D -->|"否"| E(["covered：不请求"])
    D -->|"是"| G(["gap：交给来源"])
    C -->|"否"| F{"台账 _attempts 记录已问且为空<br/>且过确认期?"}
    F -->|"是"| H(["empty：不请求"])
    F -->|"否"| I{"派生数据集的输入尚未答复该周期?"}
    I -->|"是"| J(["blocked：先补输入"])
    I -->|"否"| K{"周期尚未结束/未到可判定时间?"}
    K -->|"是"| L(["not_due：本次不请求"])
    K -->|"否"| G
```

- “应有”由登记切法、交易日历、证券范围推出。
- “已有”每次从已发布行现算，不存副本。
- “问过且为空 / 部分回答”写 `_attempts`，与数据同快照提交。

### 6.5 锁与并发

| 锁 | 用途 |
|---|---|
| 运行锁 `meta/locks/` | 同类任务同时只跑一个；daily 与 events 各一把 |
| 写锁 `lake/write.lock` | 提交修订时持有 |
| 维护锁 `lake/maintenance.lock` | 托管读写共享；升级等需要湖空闲的操作独占 |
| 读锁 `lake/readers.lock`、`snapshot-locks/` | 读者共享；保留清理只在无读者时删文件 |
| 调度锁 `locks/` | 系统定时任务与控制台操作页共用 |

锁由操作系统持有，进程退出即释放；锁文件存在不代表仍有进程持锁。

---

## 7. 质量体系

### 7.1 三层质量

| 层 | 时机 | 失败时 | 默认 |
|---|---|---|---|
| 写入校验 | 每次写入 | 坏行不进入湖 | 始终开启 |
| 发布门 `publication_gate` | 提交前审计候选数据 | `block` 拒绝新增/加重 error；`shadow` 只记录 | `off` |
| 审计门 `audit_gate` | 发布后 `cne audit`/`cne check` | `block` 让运行失败，不撤回已发布数据；`shadow` 只记录 | `shadow` |

### 7.2 Findings

- 统一形状：`dataset`、`check`、`severity`、`message` + 证据键（`domain/findings.py:34`）。
- 严重度：`error`（事实错误/必需数据缺失）、`warning`（值得注意但数据可用）、`info`（证据记录）。
- 跨来源比对只报告差异，不改写行。
- 行级溯源列：`source`、`data_version`、`fetched_at`；没有行级质量等级。

### 7.3 独立检查维度

新鲜度、覆盖完整性、口径正确是**三个独立检查**：最新日期新鲜不代表历史完整。审计会分别报告。

---

## 8. 消费接口

### 8.1 Python API

`query/reader.py:1064` 的 `load()` 承担研究语义：

```python
from cnequity.query import load

bars = load(
    "daily_bars",
    symbols=["600519.SH"],
    start="2024-01-01",
    end="2024-12-31",
    adjust="hfq",          # qfq / hfq / total_return
    profile="cn_a_sh_sz_research_v1",
    revision=None,         # 或固定 revision / revision_map
)
```

- `adjust`：`qfq` / `hfq` / `total_return`；只持久化 hfq，qfq 查询时推导。
- `profile` / `universe`：版本化历史股票池，避免幸存者偏差。
- `as_of` / `pit_mode`：PIT 财报；`strict` 只保留证据齐全的版本。
- `scan()`（`query/reader.py:1383`）返回 `LazyFrame`，无复权/股票池/PIT 语义，适合重管线；与 `read_scope()` 配合防止保留清理删文件。

### 8.2 SQL 与 DuckDB 视图

- 视图由 `query/views.py` 生成，落在 `duckdb/`；`cne query --sql` 可直接查。
- 外部工具不要直读 `lake/data`；需要独立 Parquet 时用 `cne storage export`。

### 8.3 CLI 命令面

| 命令 | 用途 |
|---|---|
| `cne init` | 建湖（quick/full/demo/sample） |
| `cne run daily/events/...` | 日更与事件流 |
| `cne backfill <dataset>` | 按覆盖缺口回补 |
| `cne derive <dataset>` | 派生计算 |
| `cne check` / `cne verify` / `cne audit` | 验收与质量 |
| `cne status` | 运行/覆盖/新鲜度 |
| `cne schedule install` | 安装系统定时任务 |
| `cne serve` | 只读控制台 |
| `cne mcp` | 只读 MCP 服务 |
| `cne snapshot` / `cne storage` | 快照与存储维护 |
| `cne doctor` / `cne upgrade` | 环境体检与升级 |

### 8.4 MCP 工具（只读）

`mcp_server/catalog.py:41` 定义 6 个工具：

| 工具 | 用途 |
|---|---|
| `describe_lake` | 先看湖里有什么、覆盖窗口、口径契约 |
| `resolve_symbol` | 名称/代码片段解析成带后缀的 symbol |
| `query_bars` | 行情查询 |
| `query_fundamentals` | 财报查询 |
| `query_dataset` | 其他数据集查询 |
| `run_sql` | 只读 SQL 聚合 |

### 8.5 控制台 API

`serve/app.py` 提供只读 API（节选）：

`/api/health`、`/api/coverage/recent`、`/api/tiers`、`/api/datasets`、`/api/read/{dataset}`、`/api/datasets/{dataset}`、`.../partitions`、`.../dates`、`.../rows`、`.../provenance`、`/api/quality`、`/api/runs`、`/api/runs/daily-matrix`、`/api/heatmap`。

---

## 9. 关键扩展点（贡献代码从这里开始）

### 9.1 新增一个数据集

**落点（三处必须齐全）**：

1. `domain/datasets.py` 增加一条 `DatasetSpec`。
2. `domain/schemas.py` 增加 schema 与主键。
3. `steps/` 增加并注册一个步骤，确保 `steps/__init__.py` 导入它。

**通常还需要**：

- 来源适配器：`datasets/<dataset>/<source>.py` 或 `source.py`（走 core source 协议时）。
- 加入调度：`[[job.daily.waves]]` 或 `[job.daily.groups.*]` / `[job.events.groups.*]`。
- 测试：`tests/unit/test_<topic>.py`；至少覆盖解析、窗口、空值/异常。
- 文档与契约：`docs/zh/datasets/catalog.md`、`contracts/`（若版本变化由 CI 检查）。
- 若是派生数据：放 `derive/`，以 finalize 组步骤发布 derived revision。

**常见坑**：只改注册表忘了 schema/主键；忘记步骤注册；把快照数据集当 `by_date` 回补；没有声明来源能力边界。

### 9.2 新增来源适配器

- **公共传输/限速/重试**放 `sources/`；**数据集专属解析/归一化**放 `datasets/<dataset>/`。
- 使用 core source 协议（`equitylake_core/source.py` 的 `Request`/`Response`/`Fetcher`/`Policy`）时，适配器命名 `source.py`。
- 错误用类型化异常或 `reason_code`；瞬时错误才重试。
- 不要把厂商逻辑塞进 `query/` 或 `quality/`。

### 9.3 新增流水线步骤

```python
from cnequity.orchestrator.registry import register_step

@register_step(
    "my_dataset",
    group="core",
    depends_on=["instruments"],
    input_datasets=("instruments",),
    outputs=("my_dataset",),
)
def step_my_dataset(config, trade_date, run_id, context) -> dict:
    ...
    return {"rows_read": n, "rows_written": n, "status": "success"}
```

- 步骤签名固定；结果写 staging，不直接发布。
- 结果契约见 `orchestrator/outcomes.py:166`；部分失败键要登记。
- `finalize` 组步骤在同组最后运行；派生步骤需声明输入和输出。

### 9.4 新增质量检查

- 在 `quality/` 增加检查函数，返回 `finding(...)`。
- 注册到审计流程；只读，不修改数据行。
- `error` 才影响门禁；`warning`/`info` 只报告。

### 9.5 新增 CLI / MCP / 运维操作

| 扩展 | 落点 |
|---|---|
| CLI 命令 | `cli/<topic>_cmds.py` + 在 `cli/main.py` 导入 |
| MCP 工具 | `mcp_server/catalog.py` 的 `TOOLS` + `mcp_server/tools.py` handler |
| 控制台操作 | `ops/catalog.py` 的白名单条目 |
| 配置项 | `config/loader.py` + `config/templates/cnequity.example.toml`（与 `configs/cnequity.example.toml` 保持一致） |

### 9.6 新增派生数据集

- 放 `derive/`，读取**已提交**的输入；输出走 `DerivedOutput` + `publish_derived_revision`。
- 例子：`steps/finalize.py:815`（复权因子）、`:1043`（行业指数）。
- 声明 `input_datasets` 与 `outputs`，让发布前复核输入修订。

---

## 10. 代码地图

| 关注点 | 文件 |
|---|---|
| 入口 | `pyproject.toml:143-147`、`src/cnequity/cli/main.py` |
| 命令实现 | `src/cnequity/cli/*_cmds.py`、`_root.py`、`_shared.py` |
| 配置 | `src/cnequity/config/loader.py`、`templates/cnequity.example.toml` |
| 数据集契约 | `src/cnequity/domain/datasets.py`、`domain/schemas.py` |
| 步骤注册 | `src/cnequity/orchestrator/registry.py`、`steps/__init__.py` |
| 引擎 | `src/cnequity/orchestrator/engine.py`、`init_phases.py`、`outcomes.py` |
| 暂存写入 | `src/cnequity/storage/parquet.py:144` |
| 发布/合并 | `src/cnequity/storage/lake_write.py:566` |
| 修订/快照 | `src/cnequity/storage/revisions.py`、`snapshots.py` |
| 覆盖规划 | `src/equitylake_core/plan.py`、`coverage.py` |
| 质量 | `src/cnequity/quality/audit.py`、`gate.py`、`publication.py` |
| 查询 | `src/cnequity/query/reader.py`、`views.py` |
| 来源 | `src/cnequity/sources/*` |
| 数据集适配器 | `src/cnequity/datasets/<dataset>/*` |
| MCP | `src/cnequity/mcp_server/catalog.py`、`tools.py` |
| 控制台 | `src/cnequity/serve/app.py` |
| 诊断 | `src/cnequity/diagnostics/`、`ops/catalog.py` |
| 测试 | `tests/unit/`、`tests/integration/` |
| 开发脚本 | `scripts/dev/`（`i18n_catalog.py`、`doc_translations.py`、`sync_docs.py`、`pre_push.sh`） |

---

## 11. 测试与质量门

### 11.1 本地命令

```bash
ruff check .
ruff format --check .
pytest tests/unit -q
pytest tests/unit -q -n auto          # 并行
CNE_SKIP_SLOW=1 pytest tests/unit -q  # 跳过慢测
```

### 11.2 架构约束测试（改代码前必读）

| 测试 | 约束 |
|---|---|
| `tests/unit/test_import_layers.py` | 只允许向下导入；基线只能缩小 |
| `tests/unit/test_core_boundary.py` | 核心层不得含数据集/厂商知识 |
| `tests/unit/test_architecture_boundaries.py` | `query/`、`quality/` 不得导入 `steps` |
| `tests/unit/test_dataset_registry.py` | 注册表与 schema 同步 |
| `tests/unit/test_step_result_contract.py` | 部分失败键/完成标志完整 |
| `tests/unit/test_docs_i18n.py` | 中英文档一一对应 |
| `tests/unit/test_i18n_catalog.py` | 文案目录与 `.mo` 一致 |

### 11.3 CI 覆盖

`.github/workflows/ci.yml`：ruff、生成文档同步、数据集契约、离线测试矩阵（3.11 与 3.14 全量，3.12/3.13 安装，Windows/macOS 分片）、密钥扫描、wheel 检查。

### 11.4 pre-commit / pre-push

- pre-commit：`ruff-check --fix`、`ruff-format`、`gitleaks`、文档翻译检查。
- pre-push：`scripts/dev/pre_push.sh` 跑快速单元测试。
- 不要用 `--no-verify` 绕过。

---

## 12. 新人上手路径

### 第 1 天：跑起来并建立心智模型

1. 读 `README.md`、`docs/zh/architecture/overview.md`、本文。
2. 离线体验（无需网络）：

```bash
pip install cnequity
cne init --profile sample
cne serve --config configs/cnequity.sample.toml
```

3. 有大陆网络时体验真实源：

```bash
cne init --profile demo
cne serve --config configs/cnequity.demo.toml
```

4. 用 Python 读一次数据，理解 `load()` 语义：

```python
from cnequity.query import load
print(load("daily_bars", symbols=["600519.SH"]).tail())
```

### 第 1 周：读代码并做第一个贡献

1. 读三个架构测试（见 11.2），知道哪些边界不能碰。
2. 读 `domain/datasets.py` 的一个 `DatasetSpec`、对应 `datasets/<dataset>/` 适配器、`steps/` 步骤。
3. 从低风险改动开始：
   - 修文档/补充测试；
   - 修 `domain/` 里的纯函数；
   - 给现有数据集补一个来源解析分支；
   - 再尝试新增数据集/步骤。
4. 提交前跑 ruff + 单测；改中文文档要同步 `docs/en`；改文案要更新 `.po`/`.mo`。

### 推荐阅读顺序

```
README
 → docs/zh/architecture/overview.md
 → 本文
 → domain/datasets.py（挑 1 个数据集）
 → datasets/<该数据集>/*
 → steps/ 中对应步骤
 → orchestrator/engine.py + init_phases.py
 → storage/parquet.py + lake_write.py
 → query/reader.py
 → tests/unit/test_import_layers.py 等边界测试
```

---

## 13. 风险点与注意事项

| 风险 | 说明 | 应对 |
|---|---|---|
| 免费来源不稳定 | 限速/封禁/改接口是常态 | 类型化错误 + 重试/冷却 + 主备来源；不要绕过限速 |
| TDX 网络受限 | 大陆外通常不可达 | 换网络出口；固定可信 `[tdx_protocol.hosts]`；离线用 sample |
| 幸存者偏差 | 今天的名单不是历史股票池 | 查询时用 `profile`；保留退市股 |
| PIT 误用 | 历史回填是重构而非当时可得 | 研究需严格时用 `pit_mode="strict"` 并记录模式 |
| 快照数据无历史 | 人气榜/新闻从启用水起 | 明确告知；不要伪造历史 |
| 直接读湖文件 | 绕过目录/修订/锁 | 用 `cne storage export` 或查询 API |
| 删除锁文件“修复” | 锁由进程持有，文件不代表持有 | 等进程退出或按文档处理 |
| 0.x 变更 | API/契约仍在演进 | 固定修订/快照；读 CHANGELOG 与升级文档 |
| 跨平台差异 | Windows/macOS 的进程池/锁/路径不同 | 看 `cne config create` 生成的 workers；CI 覆盖三平台 |
| 数据许可 | 代码许可不等于数据许可 | 遵守上游许可，不再分发数据 |

---

## 14. 常见问题与故障排查

| 现象 | 可能原因 | 排查 |
|---|---|---|
| `instruments` 卡在 “waiting for tdx_protocol concurrency slot” | TDX 主机不可达/半开连接；并发上限 1，自动探测在排队 | 触发线程栈；`cne sources probe --only tdx_protocol --config ...`；固定 `[tdx_protocol.hosts]` |
| 建湖中途有阶段失败但日线可查 | 非阻断阶段（公司行为/指数状态）失败 | `cne init` 重跑只补欠账；看 `owed_steps` |
| 某天没有数据但运行成功 | 非交易日 / 来源确认空白 / 数据尚未到可判定时间 | `cne status` 看 `reason_code`；覆盖台账 |
| 查询报缺数据集 | 数据集未初始化/未发布 | `cne init` 或 `cne backfill <dataset>` |
| `cne check` 非零 | 覆盖缺口/质量 error/新鲜度 | 看 findings 与 `cne verify` 建议 |
| 保留后旧修订读不到 | 修订已过保留期 | 用 `cne storage hold` 固定；或恢复快照 |
| 升级后湖打不开 | 版本迁移未完成 | 先备份；`cne upgrade` 预览后 `--apply` |
| MCP 查不到实时价 | 湖是历史数据，不是行情终端 | 用 `describe_lake` 看覆盖；快照数据从启用日累积 |

---

## 15. 附录

### A. 术语表

| 术语 | 说明 |
|---|---|
| 数据集（dataset） | 一个登记了主键、schema、分区、历史模式的表 |
| 批次（batch） | 一次采集落盘的单位；有心跳，可重试 |
| 步骤（step） | 注册在 `STEP_REGISTRY` 的流水线函数 |
| wave | 一组按依赖/并行策略执行的步骤 |
| 阶段（phase） | 建湖时按顺序执行的步骤组 |
| 运行（run） | 一次命令/调度的执行记录 |
| 修订（revision） | 数据集一次发布的版本 |
| 快照（snapshot） | 湖目录的一次提交，代表整个湖的一致版本 |
| 覆盖台账（_attempts） | 记录“问过且为空/部分回答”的账本 |
| PIT | Point-in-Time，按当时可得信息查询 |
| 复权（qfq/hfq） | 前复权/后复权；只持久化 hfq |
| 股票池 profile | 版本化的历史证券范围与过滤规则 |
| staging | 采集中的暂存区 |
| curated / derived | 采集数据 / 派生数据的存储层 |
| compact | 把 staging 候选分区合并发布进湖 |
| 发布门 / 审计门 | 提交前 / 发布后的质量闸门 |
| 来源租约（source lease） | 跨进程的并发/限速凭证 |

### B. 参考资料

- `docs/zh/architecture/overview.md` — 整体设计（中文源）
- `docs/en/architecture/overview.md` — 英文翻译
- `README.md` / `README.en.md` — 项目定位与快速开始
- `docs/zh/datasets/catalog.md` — 数据集目录
- `docs/zh/datasets/schema.md` — 字段与单位
- `docs/zh/datasets/query-guide.md` — 查询与研究口径
- `docs/zh/operations/runbook.md` — 日常运维
- `.trellis/spec/backend/` — 后端开发规范（目录、存储、错误、日志、质量）

### C. 变更记录

| 版本 | 日期 | 修改人 | 修改内容 |
|---|---|---|---|
| v1.0 | 2026-12-04 | CNEquity | 初始版本：目标、架构、数据分层、流程、存储、质量、扩展点、上手路径 |

---

**文档生成信息**

- 生成工具：prd-to-tech-design skill
- 扫描范围：全工程（`src/equitylake_core`、`src/cnequity`、`tests`、`scripts/dev`、`docs`、`configs`）
- 维护者：CNEquity 维护者
- 审核状态：待审核
- 使用模板：详细模板（架构定制）
