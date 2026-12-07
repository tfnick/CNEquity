---
需求名称：financial_statement_items 数据集多源架构与字段标准化分析
PRD 来源：对话输入（结合代码与 financial_statement_items_f10_fields.md）
生成时间：2026-12-07
项目路径：E:\mcp_query_cne（分析对象 cnequity 包，/d/soft/python3/Lib/site-packages/cnequity）
技术栈：Python / Polars / DuckDB(Parquet) / 东方财富·通达信·同花顺·巨潮资讯
模板类型：详细模板（描述性分析）
澄清记录：0（需求为对存量设计的分析，无待澄清模糊点）
---

# 数据集 financial_statement_items 技术设计分析

## 1. 需求概述

本分析要回答四个问题：

1. `financial_statement_items` 数据集的**整体设计**是什么样？
2. 每个**数据源**（东方财富 DMSK/F10、通达信 tdxfin、同花顺官方、巨潮资讯）各起什么作用，分别**影响哪些报表字段**？
3. 项目作者**如何思考与选择**这些源、在字段上**如何取舍**？
4. 多个源如何配合成一个**标准化数据模型**，字段名如何统一、字段的**数据内涵**在不同源之间如何保持一致？

> 说明：需求原文中的「各个数据集」按上下文应理解为「各个**数据源**」，下文按数据源口径分析。

结论先行：

- 数据集用 **`item_code` 作为唯一标准键**，由一份**字段字典契约**（`domain/financial_items.py`）统一定义；每个源只负责「把自家字段名翻译成这个键」，这就是字段标准化的核心。
- 数据的**事实身份**是 `(symbol, report_period, statement_type, item_code)`，再叠加 `announce_date` 作为**主键的一部分**——同一事实被重述时是「新增一个版本(vintage)」而非「覆盖」，从而让多源、多次披露可以共存而不互相污染。
- 每条记录还带 `vintage_kind`（版本成因）与 `evidence`（可信度等级），用于点时间(PIT)查询时决定「哪条记录算数」。
- 主源东方财富负责**全量字段**；通达信/同花顺/巨潮是**备用/补充/修复**源，各有明确的字段取舍，**宁可留空也不猜测字段含义**。

---

## 2. 核心数据模型：字段字典契约

字段字典是整套设计的「宪法」，定义在 `domain/financial_items.py`（约 500 个条目）。

### 2.1 一个 Item 的定义

```python
@dataclass(frozen=True)
class Item:
    statement_type: str          # balance / income / cashflow / indicator
    item_code: str               # 标准化键，如 operating_cost
    name_zh: str                 # 中文释义，如 营业成本
    unit: str                    # yuan / yuan_per_share / percent
    f10: Mapping[str, str]       # 各公司族(F10)字段名：{G/B/I/S: 字段}
    lico: str | None             # 业绩报表 RPT_LICO_FN_CPD 字段名
```

### 2.2 四个维度

| 维度 | 取值 | 含义 |
|---|---|---|
| `statement_type` | balance / income / cashflow / indicator | 三大报表 + 财务指标 |
| `item_code` | 小写英文蛇形，如 `operating_cost` | **唯一标准键** |
| 公司族 family | G一般企业 / B银行 / I保险 / S证券 | 同一含义在不同类型公司下的报表科目不同 |
| 单位 | yuan / yuan_per_share / percent | 除 `basic_eps`/`diluted_eps` 为元/股，三大报表均为元 |

关键点：**「字段」的标准化键是 `item_code`，而 `name_zh` 是给人看的中文释义**。不同源在自家 API 里的字段名（如东财 `OPERATE_COST`、通达信第 74 字段）都被映射到同一个 `item_code`。

### 2.3 公司族（family）语义

同一 `item_code` 在不同公司族下含义不同，字典显式记录：

```python
("revenue", "营业总收入", "G:TOTAL_OPERATE_INCOME BIS:OPERATE_INCOME"),
```

即：一般企业的 `revenue` = 营业总收入（`TOTAL_OPERATE_INCOME`），而银行/保险/证券的 `revenue` = 营业收入（`OPERATE_INCOME`，银行不披露营业总收入）。`Item.families` 属性给出该字段适用于哪些族。

### 2.4 遗留 30 键（LEGACY_KEYS）

字典还保留了数据集「一直持有」的 30 个旧键（`revenue`、`operating_cost`、`sale_expense`、`net_profit`、`total_assets`、`fixed_assets`、`monetary_funds`、`inventory`、`net_cash_operate`、`capex`、`end_cash`、以及 `roe/eps/gross_margin` 等 8 个指标），这是历史上 DMSK 路径的产物，也是新旧两套字段名并存的由来。

---

## 3. 总体架构

```mermaid
graph TD
    subgraph SRC["数据源适配层 datasets/financial_statement_items/"]
        DMSK["东方财富 DMSK+LICO<br/>eastmoney_legacy.py"]
        F10["东方财富 F10<br/>f10.py"]
        TDX["通达信 tdxfin<br/>tdx_fin.py"]
        THS["同花顺官方 API<br/>ths_official.py"]
        CNI["巨潮资讯公告 PDF<br/>cninfo_originals.py"]
    end

    DICT["字段字典 financial_items.py<br/>item_code · 中文名 · 单位 · family"]
    PIT["PIT / 版本 / 证据层 financial_statements.py<br/>announce_date · vintage_kind · evidence"]
    LAKE[("存储 lake/data/main/financial_statement_items")]

    DMSK -->|"映射 item_code"| DICT
    F10 -->|"映射 item_code"| DICT
    TDX -->|"映射 item_code"| DICT
    THS -->|"映射 item_code"| DICT
    CNI -->|"映射 item_code"| DICT
    DICT -->|"标准化事实 FACT_KEYS"| PIT
    PIT -->|"写入 vintage"| LAKE
```

> - **字段字典**：`item_code` 是唯一标准键，各源把自家字段名翻译成同一 `item_code`，字段口径在此统一；含义不一致的源字段宁可不映射（留空），也不猜测。
> - **PIT / 版本 / 证据层**：事实身份 = symbol+report_period+statement_type+item_code；`announce_date` 进主键 → 重述即新增版本；`evidence` 排序 → 决定 PIT 下取哪条。

---

## 4. 各数据源的作用与字段影响

`domain/datasets.py` 中 `financial_statement_items` 的注册规格：

```python
primary_source          = 'eastmoney'       # 主源
backup_source           = 'tdx_fin'         # 备用源（通达信）
supplementary_sources   = ('ths_official',) # 补充源（同花顺官方）
repair_sources          = ('cninfo',)       # 修复源（巨潮原始公告）
backfill_source_overrides = ('tdx_fin', 'eastmoney_f10')  # --source 可选
reconstructed_sources   = (('eastmoney','daily:','eastmoney_backfill'),
                           ('tdx_fin','tdx_fin:','tdx_fin_backfill'))
```

### 4.1 主源：东方财富（两条写入路径）

**路径 A：`eastmoney_legacy.py`（DMSK + 业绩报表）—— 30 个遗留字段 + 权威披露日**

数据来源：
- `RPT_LICO_FN_CPD`（业绩报表）：每股/比率指标 + **唯一的首次披露日期**；
- `RPT_DMSK_FN_BALANCE/_INCOME/_CASHFLOW`（财务报表）：因子库真正需要的那批科目。

影响字段（30 个遗留键）：

| statement | 字段 |
|---|---|
| income | `revenue`、`operating_cost`、`operating_profit`、`total_profit`、`net_profit`、`net_profit_deducted`、`income_tax`、`sale_expense`、`manage_expense`、`finance_expense` |
| balance | `total_assets`、`total_liabilities`、`total_equity`、`inventory`、`accounts_receivable`、`monetary_funds`、`fixed_assets` |
| cashflow | `net_cash_operate`、`net_cash_invest`、`net_cash_finance`、`capex`、`end_cash` |
| indicator | `roe`、`eps`、`eps_deducted`、`bps`、`gross_margin`、`ocf_per_share`、`revenue_yoy`、`net_profit_yoy` |

关键设计：**`announce_date` 必须来自 LICO**，因为 DMSK 报表的 `NOTICE_DATE` 不是首次披露日，而是「最近一次重发」的日期（例如 FY2016 资产负债表被标成 2018-03-15）。若直接采信会把每个字段的披露日推迟 1–2 年，毁掉 PIT。

**路径 B：`f10.py`（RPT_F10_FINANCE_{G,B,I,S}{BALANCE,INCOME,CASHFLOW}）—— 全量字段**

- 覆盖四个公司族（G/B/I/S）的**完整字段字典**（~500 项），是「字段最全」的源。
- 每天跑：按 `UPDATE_DATE` 拉取窗口内变化，与湖内比对，仅写新增/变更值。
- `compare_legacy()` 在并行期对 30 个遗留字段做「F10 vs 旧路径」的一致性审计（same/different/f10_only）。

**字段影响：全部 `item_code`（balance 187 + income 94 + cashflow 211 + indicator 8）。**

### 4.2 备用源：通达信 `tdx_fin.py`（tdxfin 季度包）

- 免费、无 token，一次请求覆盖全市场（东财需按报表族分页）。
- 与东财比对：映射字段在 93–99.9% 的取值一致；字段 314 与首次披露日在 96–98% 证券上吻合。

**字段取舍（明确「宁缺毋滥」）：**

| 取舍 | 原因 |
|---|---|
| 不映射 `revenue`（营业总收入） | 通达信字段 74 是「营业收入」，不是营业总收入 |
| 不映射 `indicator` 比率 | 与东财一致率较低 |
| 丢弃零值 | 格式里 0 表示「无此值」，不是真实 0 |

**字段影响：三大报表的多数科目，但不含 `revenue`、全部 `indicator` 指标。**

### 4.3 补充源：同花顺官方 `ths_official.py`

- 专补一个**已测量的缺口**：`balance`/`cashflow` 在 2016–2024 年几乎为空（每年 0–37 只 vs income 的 4623–5558 只）。
- 与湖内可比字段一致率 98–100%。

**字段取舍：**

| 取舍 | 原因 |
|---|---|
| 不写 `fixed_assets`、`inventory` | 上游资产负债表无对应字段 |
| 不写 `end_cash` | 上游只有「现金等价物净增加额」，不是期末余额 |
| 披露日**借自**湖内同 `(symbol, report_period)` 的利润表 | 四张表同一份披露，共享同一披露日（96.35% 期间已一致）；借不到就跳过，不臆造 |

**字段影响：`balance` 与 `cashflow` 的多数科目（2016–2024 年），缺 `fixed_assets`/`inventory`/`end_cash`。**

### 4.4 修复源：巨潮资讯 `cninfo_originals.py`（原始公告 PDF）

- 用 `pypdf` **保守解析**原始公告，只提取中文名能**确定对应**的核心科目（`_SECTIONS` 里显式列出的 ~19 个字段）。
- 证据等级最高：`EVIDENCE_ORIGINAL_FILING = 3`（原始披露）。

**字段影响（仅以下确定字段）：**

| statement | 字段 |
|---|---|
| balance | `total_assets`、`total_liabilities`、`total_equity`、`monetary_funds`、`accounts_receivable`、`inventory`、`fixed_assets` |
| income | `revenue`、`operating_cost`、`operating_profit`、`total_profit`、`income_tax`、`net_profit`、`sale_expense`、`manage_expense`、`finance_expense` |
| cashflow | `net_cash_operate`、`net_cash_invest`、`net_cash_finance`、`end_cash` |

### 4.5 各源影响字段速查表

**覆盖矩阵（源 × 报表类型）**

| 源 | balance | income | cashflow | indicator |
|---|---|---|---|---|
| 东方财富 DMSK | 7 项 | 10 项 | 5 项 | 8 项（仅 LICO） |
| 东方财富 F10 | 全 187 | 全 94 | 全 211 | 不提供 |
| 通达信 tdxfin | 部分 | 部分（缺 revenue） | 部分 | 无 |
| 同花顺官方 | 部分（缺 fixed_assets/inventory） | 不写（仅借披露日） | 部分（缺 end_cash） | 无 |
| 巨潮公告 | 7 项 | 9 项 | 4 项 | 无 |

**明确缺失 / 不映射字段**

| 源 | 明确缺失或不映射 |
|---|---|
| 东方财富 DMSK | 仅写 30 遗留键，其余字段不写 |
| 东方财富 F10 | 8 个 indicator 比率（由 LICO 提供） |
| 通达信 tdxfin | `revenue`（营业总收入）、全部 `indicator`、零值（0 视为「无此值」） |
| 同花顺官方 | `fixed_assets`、`inventory`、`end_cash` |
| 巨潮公告 | 仅 `_SECTIONS` 中能确定对应的核心字段（balance 7 / income 9 / cashflow 4） |

---

## 5. 字段标准化机制

### 5.1 单一事实身份（FACT_KEYS）

`domain/financial_statements.py`：

```python
FACT_KEYS = ["symbol", "report_period", "statement_type", "item_code"]
```

一条「事实」由这四个维度唯一确定。所有源写入前都必须落到这套键上，因此**无论源字段怎么叫，落库后都统一成同一个事实身份**。

### 5.2 `announce_date` 进主键：重述=新增版本而非覆盖

```python
# eastmoney_legacy.py
_PK = ["symbol","report_period","statement_type","item_code","announce_date"]
```

同一事实被更正/重述时，是**新增一条带新 `announce_date` 的记录**，而不是覆盖旧值——原始披露与重述共存，PIT 查询按披露日取「当时公开的那版」。

### 5.3 版本成因与证据等级

| 字段 | 取值 | 含义 |
|---|---|---|
| `vintage_kind` | original / correction / restated_comparative / observed_change / reconstructed | 这条「版本」是怎么来的 |
| `evidence` (Int8) | 3 原始披露(cninfo) · 2 观测(每日跑,时间精确) · 1 厂商回填(重建) · 0 派生 | 截至 `announce_date` 这条记录有多可信 |

**PIT 读取规则**：`INEXACT_EVIDENCE = 1`（厂商回填）。严格 PIT 只接受 `evidence >= 2`；宽松(best_effort)才接受 evidence=1 的重建值。这样「值的来源是否可信」不再靠 source 名字去猜，而是直接读 `evidence`。

### 5.4 字段口径统一的关键：字典 + 映射测试

- 每个 writer 的「字段映射表」都要**对着字段字典做测试**（`financial_items.py` 文档：「every writer's item map is tested against it」），保证没有 writer 能写出字典之外的 `item_code`。
- `Item.f10[family]` 给出「该源/该族的原始字段名 → item_code」的反向映射，写库时据此翻译。

---

## 6. 跨源一致性保障

### 6.1 披露日统一（PIT 正确性的地基）

- 东财 DMSK 的 `NOTICE_DATE` 是「最近重发日」不是「首次披露日」→ 一律从 **LICO 业绩报表**解析真实首次披露日。
- 同花顺的 `report_date_ms` 同样不可信（会把披露日推迟约一年）→ **借湖内利润表**的披露日。
- 巨潮是原始公告，本身就是首次披露。

结果：四个源写入同一个 `(symbol, report_period)` 时，共享一致的披露日口径。

### 6.2 值的一致性：跨源审计与容差

- `f10.compare_legacy()`：F10 与旧 DMSK 路径在 30 个遗留字段上的 same/different/f10_only 统计，作为并行期审计。
- 通达信文档：与东财在 93–99.9% 取值一致；在 2024Q4 净利润分歧中，**同花顺 peer 12 次里 11 次站在东财一边**，且分歧证券带「更正公告」的比例是其它证券的 5 倍——即分歧多为「重述」，而非源错误。
- `evidence` 分级天然给出「冲突时信谁」：原始披露(3) > 每日观测(2) > 厂商回填(1)。

### 6.3 重建值显式降级

`reconstruct_disclosures()`：当某 fact 缺「原始披露日」版本时，用**首次观测值**补一条 `announce_date=原始日` 的版本，但显式标 `vintage_kind=reconstructed`、`evidence=1`、`source=eastmoney_backfill`——**诚实标注不可精确**，让严格 PIT 排除它，而不是假装它是原始披露。

---

## 7. 数据流：多源写入与 PIT 版本化

```mermaid
graph TD
    A(["源数据抓取"]) --> B{"哪个源?"}
    B -->|"东方财富 DMSK/F10"| C["东财字段"]
    B -->|"通达信"| D["tdxfin 字段"]
    B -->|"同花顺"| E["THS官方字段"]
    B -->|"巨潮资讯"| F["公告PDF解析字段"]
    C --> G["按字典映射到 item_code\n(不可映射的字段留空)"]
    D --> G
    E --> G
    F --> G
    G --> H["解析 announce_date\n(优先LICO首次披露日)"]
    H --> I["标注 vintage_kind\n+ evidence 等级"]
    I --> J{"与湖内既有\n同一 fact 比对"}
    J -->|"值一致"| K["跳过，不重复写"]
    J -->|"值不一致或新增"| L["写入新 vintage\n(FACT_KEYS + announce_date)"]
    L --> M(["Parquet 落盘"])
    K --> M

    classDef new fill:#D5F5E3,stroke:#27AE60,color:#1D6A38
```

---

## 8. 设计取舍与作者思路（从代码与注释推断）

1. **先有「契约」再谈「源」**：把 `item_code` 字典作为唯一事实来源，而不是让每个源各写各的字段名——这是多源不打架的根本。
2. **主源选东财，因为覆盖最全（四个公司族 + 全字段）**；但东财的披露日字段不可信，于是用 LICO 单独修正披露日——「值」和「日期」分开治理。
3. **备用选通达信，因为免费、无 token、全市场一次拉完**——但它是「当前值 + 首次披露日」的口径，且字段窄，于是只作备用/回填，且把非近期披露的行标成 `tdx_fin_backfill` 供严格 PIT 排除。
4. **补充选同花顺，是为了补一个具体的、已测量的历史缺口**（2016–2024 balance/cashflow 空窗），而非锦上添花。
5. **修复选巨潮，因为原始公告是「第一手证据」**，证据等级最高，用于审计与修复。
6. **字段取舍的底线是「宁缺毋滥」**：通达信字段 74 是「营业收入」就不映射「营业总收入」；同花顺没有 `fixed_assets` 对应字段就让它缺——**绝不猜测字段含义去凑数**。
7. **PIT 优先于覆盖**：宁可把重建值显式降级为 evidence=1（严格 PIT 不可见），也不把它伪装成精确值。

---

## 9. statements 模式（dmsk/f10）切换时序

配置项 `[financial_statement_items].statements` 决定「谁是权威源」：`"dmsk"`（默认）或 `"f10"`。切换入口是 `step_financial_statement_items`（`steps/fundamentals.py`），回填路径下它把 legacy 与 F10 两条结果合并落盘。

```mermaid
sequenceDiagram
    participant CFG as 配置
    participant STEP as step_financial_statement_items
    participant LEG as eastmoney_legacy (DMSK+LICO)
    participant F10 as f10 (F10 statements)
    participant LAKE as 存储

    CFG->>STEP: statements = "dmsk" 或 "f10"
    Note over STEP: f10_statements = (statements == "f10")

    alt statements = "dmsk"
        STEP->>LEG: _financial_statement_items(statements=true)
        LEG->>LAKE: 写 30 遗留键 + 8 indicator + 权威披露日
        STEP->>F10: _f10_backfill(authoritative=false)
        F10->>LAKE: 仅写「DMSK 未覆盖的其余字段」
    else statements = "f10"
        STEP->>LEG: _financial_statement_items(statements=false)
        LEG->>LAKE: 仅写 8 indicator（来自 LICO）
        STEP->>F10: _f10_backfill(authoritative=true)
        F10->>LAKE: 写全部字段（含 operating_cost/sale_expense 等）
    end

    STEP->>STEP: _merged(legacy_result, f10_result)
    STEP->>LAKE: 合并结果落盘
```

> 注：上图是**回填路径**。每日运行（非 backfill）只走 legacy 路径，F10 在调度里「并排」单独跑，不做 `_merged`。

**两种模式结果对比**

| 模式 | eastmoney_legacy 写什么 | F10 写什么 | 落库结果 |
|---|---|---|---|
| `dmsk`（默认） | 30 遗留键 + 8 indicator + 权威披露日 | 仅 DMSK 未覆盖的其余字段 | 30(legacy) + 其余(F10) |
| `f10` | 仅 8 indicator（来自 LICO） | 全部字段 | 全字段(F10) + 8 indicator |

**切换操作**：改 `statements = "f10"` 后需回填（`cne backfill financial_statement_items`，或 `--source eastmoney_f10` 只补 F10 三表、不含 indicator）。

---

## 10. 风险点与边界

| 风险/边界 | 说明 |
|---|---|
| `statements` 模式切换 | `dmsk` 下 DMSK 拥有 30 遗留键、F10 只补其余；`f10` 下 F10 拥有全部字段、legacy 只写指标。切模式需重跑回填 |
| 同源并发压力 | 东财需按报表族分页；多个 backfill 同时打同一源会叠加请求（进程内限流不跨进程） |
| 字段覆盖缺口 | `fixed_assets`/`inventory`/`end_cash` 在部分源/年份缺失，属「诚实留空」而非 bug |
| indicator 8 项依赖 LICO | 只有业绩报表路径跑过才有；F10 不提供这些比率 |
| 证据降级 | evidence=1 的重建值在严格 PIT 下不可见，历史回测要意识到这一口径 |

---

## 11. 设计自检清单

### 一致性 ✅
- [x] 字段键 `item_code` 与字段字典一致（本分析全部来自 `financial_items.py`）
- [x] 源分工与 `domain/datasets.py` 注册规格一致（primary/backup/supplementary/repair）
- [x] PIT 语义与 `domain/financial_statements.py` 的 `vintage_kind`/`evidence` 定义一致

### 完整性 ✅
- [x] 覆盖整体设计、各源作用、字段影响、标准化机制、跨源一致性、作者取舍
- [x] 四大源 + 两条东财路径均已说明
- [x] 异常/降级路径（重建值降级、字段留空、披露日借用）已说明

### 可行性 ✅
- [x] 所有结论均来自实际代码与文档字符串，无凭空假设
- [x] 图表（mermaid 架构图、数据流图、时序图）可离线/客户端渲染，无需 PlantUML server

### 待修正项
- [ ] 无
