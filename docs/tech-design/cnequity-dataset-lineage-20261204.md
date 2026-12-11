---
title: CNEquity 数据集血缘与来源清单
generated: 2026-12-04
sources: src/cnequity/domain/datasets.py, docs/zh/datasets/catalog.md, frontend/src/i18n.js
---

# CNEquity 数据集血缘与来源清单

> 面向数据使用与二次开发：每个数据集的表名、中文含义、是否可选、主来源、备数据源、回填来源、历史类型与派生关系。
> 数据以代码注册表为准；实际可用性还受配置、凭证和网络影响。

## 1. 怎么读这张表

| 字段 | 含义 |
|---|---|
| **表名** | 数据集 ID，也是 `load()`、SQL 视图、MCP 工具和湖目录里的名字。 |
| **中文含义** | 控制台展示用的中文标题；代码/JSON 里仍使用表名。 |
| **档位 / 可选** | `core` 核心、`extended` 扩展、`best_effort` 默认关闭、`optional` 按需开启。 |
| **存储层** | `curated` 采集数据；`derived` 派生数据。 |
| **主来源** | 日常采集实际读取的来源。 |
| **备数据源** | 主来源不可用时的回退来源；`无` 表示没有独立备源。 |
| **回填来源** | 补齐历史时使用的独立来源，可能不同于主来源/备源。 |
| **历史类型** | `by_date` 按日可补；`snapshot_with_backfill` 日常快照 + 历史回填；`snapshot_only` 只能从启用水起积累。 |
| **源端边界** | 来源自身能提供的最早日期/交易日数等请求边界，不是本湖的缺口。 |
| **备注** | 派生输入、空数据是否算缺口、备源缺口、Tushare Token 等。 |

每行数据都带溯源列：`source`（来源标签）、`data_version`（数据版本）、`fetched_at`（UTC 抓取时间）。

## 2. 总览

### 血缘链路

```mermaid
graph LR
  S["外部来源\nTDX / 东财 / 交易所 / Tushare / 新浪 ..."] --> C["curated 采集数据集\n78 个"]
  C --> D["derived 派生数据集\n8 个"]
  C --> L["本地计算（curated 存储）\nmarket_breadth / sentiment_scores"]
  C --> Q["查询 / 服务\nload / SQL / MCP / serve"]
  D --> Q
  L --> Q
```

- 数据集总数：**86**（curated **78** / derived **8**）。
- 支持档位：core **12**、extended **17**、best_effort **44**、optional **13**。
- 有独立备数据源：**15** 个；有回填来源：**12** 个；需要 Tushare Token：**31** 个。
- 另有 2 个 `curated` 存储但由本地计算生成的数据集：`market_breadth`、`sentiment_scores`；`adj_factors` 属于 `derived` 存储。

| 层级 | 名称 | 数据集数 | core | extended | best_effort | optional |
|---|---|---:|---:|---:|---:|---:|
| L0 | 基础参考 | 8 | 3 | 2 | 3 | 0 |
| L1 | 行情 | 12 | 4 | 0 | 2 | 6 |
| L2 | 公司事件 | 9 | 1 | 2 | 6 | 0 |
| L3 | 基本面 | 9 | 3 | 2 | 4 | 0 |
| L4 | 资金面 | 17 | 0 | 4 | 13 | 0 |
| L5 | 结构行业 | 4 | 1 | 2 | 1 | 0 |
| L6 | 宏观 | 2 | 0 | 2 | 0 | 0 |
| L7 | 舆情 / 轮动 | 13 | 0 | 0 | 13 | 0 |
| L8 | 风险合规 | 3 | 0 | 2 | 1 | 0 |
| L9 | 衍生品 | 9 | 0 | 1 | 1 | 7 |

## 3. 来源代码对照

| 代码 | 中文 | 说明 |
|---|---|---|
| `tdx_protocol` | 通达信 | 通达信协议行情，股票/指数/分钟线的主来源。 |
| `baostock` | Baostock | 证券列表、历史估值、ST 与退市行情的回填/备源。 |
| `exchange` | 沪深北交易所 | 上交所/深交所/北交所官方文件与接口。 |
| `futures_exchange` | 期货交易所 | 上期所/上期能源/郑商所/广期所/中金所官方行情与合约文件。 |
| `eastmoney` | 东方财富 | 东方财富公开 HTTP 接口；资金、估值、公告、板块、财务等。 |
| `sina` | 新浪财经 | 新浪财经；复权因子与部分行情备源。 |
| `sina_kline+sina_global` | 新浪主连+全球 | 新浪国内期货主连 + 新浪全球期货的复合回填标签。 |
| `cninfo` | 巨潮资讯 | 巨潮资讯；公告与监管事件。 |
| `tdx_fin` | 通达信财务 | 通达信财务文件，财务报表的备源。 |
| `cni` | 国证指数 | 国证指数；指数成分历史回填。 |
| `cni_weights` | 国证权重 | 国证指数权重。 |
| `sw` | 申万 | 申万行业分类；行业成分历史回填。 |
| `pboc` | 中国人民银行 | 中国人民银行；宏观指标备源。 |
| `nbs` | 国家统计局 | 国家统计局；宏观指标来源。 |
| `derived` | 本地派生 | 本地派生，无外部来源；输入来自湖内已提交的数据集。 |
| `ths` | 同花顺 | 同花顺；板块行情/资金流。 |
| `ths_official` | 同花顺官方 API | 同花顺官方 API（需 key）。 |
| `tushare` | Tushare Pro | Tushare Pro；多数数据集需要自己的 Token。 |
| `jin10` | 金十数据 | 金十数据；财经日历/事件/休市。 |
| `bse` | 北京证券交易所 | 北京证券交易所。 |

## 4. 分层血缘明细

### L0 基础参考（8 个）

| 表名 | 中文含义 | 档位 / 可选 | 存储层 | 主来源 | 备数据源 | 回填来源 | 历史类型 | 源端边界 | 备注 |
|---|---|---|---|---|---|---|---|---|---|
| `convertible_bond_coupons` | 可转债票息 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | — | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `convertible_bonds` | 可转债条款 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | — | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `etf_profiles` | ETF 档案 | 否（extended，扩展） | curated | 沪深北交易所（exchange） | 无 | — | snapshot_only（仅快照） | — | 空数据视为预期（required=False）；空数据严重度：info |
| `executives` | 董监高 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 1990-01-01 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `instruments` | 证券列表 | 否（core，核心） | curated | 通达信（tdx_protocol） | 有：Baostock | Baostock | by_date（按日可补） | — | — |
| `name_history` | 证券名称史 | 否（extended，扩展） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | — | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `trading_calendar` | 交易日历 | 否（core，核心） | curated | 通达信（tdx_protocol） | 有：沪深北交易所（exchange） | — | by_date（按日可补） | — | — |
| `trading_status` | 交易状态 | 否（core，核心） | curated | 沪深北交易所（exchange） | 有：东方财富（eastmoney） | Baostock | snapshot_with_backfill（快照，可回填） | — | — |

### L1 行情（12 个）

| 表名 | 中文含义 | 档位 / 可选 | 存储层 | 主来源 | 备数据源 | 回填来源 | 历史类型 | 源端边界 | 备注 |
|---|---|---|---|---|---|---|---|---|---|
| `adj_factors` | 复权因子 | 否（core，核心） | derived | 新浪财经（sina） | 有：Baostock | — | by_date（按日可补） | — | 派生存储；输入：daily_bars + corporate_actions（因子源 Sina/Baostock） |
| `convertible_bond_bars` | 可转债日线 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2004-01-02 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `daily_bars` | 日线 | 否（core，核心） | curated | 通达信（tdx_protocol） | 有：东方财富（eastmoney） | — | by_date（按日可补） | — | — |
| `delisting_events` | 退市事件 | 否（core，核心） | derived | 本地派生（derived） | 无 | — | by_date（按日可补） | — | 派生存储；输入：instruments + daily_bars + 退市恢复证据（delisted recovery） |
| `index_bars` | 指数行情 | 否（core，核心） | curated | 通达信（tdx_protocol） | 有：东方财富（eastmoney） | — | by_date（按日可补） | — | — |
| `limit_prices` | 涨跌停价 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2007-01-04 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `minute_bars` | 1 分钟线 | 是（optional，按需开启） | curated | 通达信（tdx_protocol） | 无 | — | by_date（按日可补） | 95 个交易日 | 空数据视为预期（required=False） |
| `minute_bars_15m` | 15 分钟线 | 是（optional，按需开启） | derived | 本地派生（derived） | 无 | — | by_date（按日可补） | — | 派生存储；输入：minute_bars（1 分钟线重采样）；空数据视为预期（required=False） |
| `minute_bars_30m` | 30 分钟线 | 是（optional，按需开启） | derived | 本地派生（derived） | 无 | — | by_date（按日可补） | — | 派生存储；输入：minute_bars（1 分钟线重采样）；空数据视为预期（required=False） |
| `minute_bars_5m` | 5 分钟线 | 是（optional，按需开启） | curated | 通达信（tdx_protocol） | 无 | — | by_date（按日可补） | 491 个交易日 | 空数据视为预期（required=False） |
| `minute_bars_60m` | 60 分钟线 | 是（optional，按需开启） | derived | 本地派生（derived） | 无 | — | by_date（按日可补） | — | 派生存储；输入：minute_bars（1 分钟线重采样）；空数据视为预期（required=False） |
| `trade_ticks` | 分笔 | 是（optional，按需开启） | curated | 通达信（tdx_protocol） | 无 | — | by_date（按日可补） | 2024-01-02 | 空数据视为预期（required=False） |

### L2 公司事件（9 个）

| 表名 | 中文含义 | 档位 / 可选 | 存储层 | 主来源 | 备数据源 | 回填来源 | 历史类型 | 源端边界 | 备注 |
|---|---|---|---|---|---|---|---|---|---|
| `announcement_index` | 公告索引 | 否（extended，扩展） | curated | 巨潮资讯（cninfo） | 无 | — | by_date（按日可补） | — | — |
| `convertible_bond_calls` | 可转债赎回 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | — | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `convertible_bond_conversions` | 可转债转股 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2000-01-01 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `corporate_actions` | 公司行为 | 否（core，核心） | curated | 通达信（tdx_protocol） | 有：东方财富（eastmoney） | 通达信（tdx_protocol） | by_date（按日可补） | — | — |
| `earnings_disclosure_schedule` | 预约披露 | 否（extended，扩展） | curated | 东方财富（eastmoney） | 无 | — | by_date（按日可补） | — | — |
| `earnings_forecasts` | 业绩预告 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2004-01-01 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `holder_trades` | 股东增减持 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2006-01-01 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `investor_visits` | 机构调研 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2021-08-01 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `share_repurchases` | 股份回购 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2005-01-01 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |

### L3 基本面（9 个）

| 表名 | 中文含义 | 档位 / 可选 | 存储层 | 主来源 | 备数据源 | 回填来源 | 历史类型 | 源端边界 | 备注 |
|---|---|---|---|---|---|---|---|---|---|
| `analyst_consensus` | 一致预期 | 是（best_effort，默认关闭） | curated | 东方财富（eastmoney） | 无 | — | snapshot_only（仅快照） | — | — |
| `broker_forecasts` | 卖方盈利预测 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2016-01-01 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `business_segments` | 主营构成 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2004-03-31 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `executive_compensation` | 董监高薪酬持股 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 1990-01-01 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `financial_statement_items` | 财务报表 | 否（core，核心） | curated | 东方财富（eastmoney） | 有：通达信财务（tdx_fin） | — | by_date（按日可补） | — | — |
| `share_structure` | 股本结构 | 否（core，核心） | curated | 东方财富（eastmoney） | 有：通达信（tdx_protocol） | — | by_date（按日可补） | 1990-01-01 | — |
| `shareholder_counts` | 股东户数 | 否（extended，扩展） | curated | 东方财富（eastmoney） | 无 | — | by_date（按日可补） | 1992-01-01 | — |
| `top_holders` | 十大股东 | 否（extended，扩展） | curated | 东方财富（eastmoney） | 无 | — | by_date（按日可补） | 2003-01-01 | — |
| `valuation_metrics` | 估值指标 | 否（core，核心） | curated | 东方财富（eastmoney） | 无 | Baostock | snapshot_with_backfill（快照，可回填） | — | — |

### L4 资金面（17 个）

| 表名 | 中文含义 | 档位 / 可选 | 存储层 | 主来源 | 备数据源 | 回填来源 | 历史类型 | 源端边界 | 备注 |
|---|---|---|---|---|---|---|---|---|---|
| `block_trades` | 大宗交易 | 否（extended，扩展） | curated | 东方财富（eastmoney） | 有：沪深北交易所（exchange） | — | by_date（按日可补） | — | 备源缺口：BJ |
| `chip_distribution` | 筹码分布 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2018-01-02 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `dragon_tiger` | 龙虎榜 | 否（extended，扩展） | curated | 东方财富（eastmoney） | 有：沪深北交易所（exchange） | — | by_date（按日可补） | — | 备源缺口：BJ、SH STAR board、SH before 2017-01-01 |
| `fund_flow` | 资金流向 | 是（best_effort，默认关闭） | curated | 东方财富（eastmoney） | 无 | Tushare Pro（需 API key） | snapshot_only（仅快照） | 2023-09-11 | 需 Tushare Token |
| `fund_flow_ths` | 同花顺资金流 | 是（best_effort，默认关闭） | curated | 同花顺（ths） | 无 | — | snapshot_only（仅快照） | — | 空数据视为预期（required=False）；空数据严重度：info |
| `fund_flow_ths_tushare` | 同花顺分单资金流 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2024-10-01 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `fund_flow_tushare` | Tushare 资金流 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2010-01-04 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `hot_money_traders` | 游资名录 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | — | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `hot_money_trades` | 游资交易 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2022-08-01 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `institutional_holdings` | 机构持仓 | 否（extended，扩展） | curated | 东方财富（eastmoney） | 无 | — | by_date（按日可补） | — | — |
| `kpl_limit_ups` | 开盘啦涨停榜 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2017-10-01 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `limit_events` | 涨跌停与炸板 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2020-01-02 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `limit_ladder` | 连板天梯 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2023-10-01 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `margin_trading` | 融资融券 | 否（extended，扩展） | curated | 沪深北交易所（exchange） | 无 | — | by_date（按日可补） | 2010-03-31 | — |
| `northbound_flows` | 北向资金 | 是（best_effort，默认关闭） | curated | 东方财富（eastmoney） | 无 | — | by_date（按日可补） | 2014-11-17 | — |
| `northbound_holdings` | 北向持股 | 是（best_effort，默认关闭） | curated | 东方财富（eastmoney） | 无 | — | by_date（按日可补） | — | — |
| `northbound_top10` | 沪深股通十大成交 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2014-11-17 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |

### L5 结构行业（4 个）

| 表名 | 中文含义 | 档位 / 可选 | 存储层 | 主来源 | 备数据源 | 回填来源 | 历史类型 | 源端边界 | 备注 |
|---|---|---|---|---|---|---|---|---|---|
| `index_constituents` | 指数成分 | 否（core，核心） | curated | 沪深北交易所（exchange） | 有：东方财富（eastmoney） | 国证指数（cni） | snapshot_with_backfill（快照，可回填） | — | — |
| `industry_index` | 行业指数 | 否（extended，扩展） | derived | 本地派生（derived） | 无 | — | by_date（按日可补） | — | 派生存储；输入：daily_bars + industry_members + adj_factors |
| `industry_members` | 行业分类 | 否（extended，扩展） | curated | 东方财富（eastmoney） | 无 | 申万（sw） | snapshot_with_backfill（快照，可回填） | — | — |
| `sector_members` | 板块成分 | 是（best_effort，默认关闭） | curated | 东方财富（eastmoney） | 无 | — | snapshot_only（仅快照） | — | — |

### L6 宏观（2 个）

| 表名 | 中文含义 | 档位 / 可选 | 存储层 | 主来源 | 备数据源 | 回填来源 | 历史类型 | 源端边界 | 备注 |
|---|---|---|---|---|---|---|---|---|---|
| `macro_indicators` | 宏观指标 | 否（extended，扩展） | curated | 东方财富（eastmoney） | 有：中国人民银行（pboc） | — | by_date（按日可补） | — | — |
| `market_breadth` | 市场宽度 | 否（extended，扩展） | curated | 本地派生（derived） | 无 | — | by_date（按日可补） | — | 派生计算（存储：curated）；输入：daily_bars |

### L7 舆情 / 轮动（13 个）

| 表名 | 中文含义 | 档位 / 可选 | 存储层 | 主来源 | 备数据源 | 回填来源 | 历史类型 | 源端边界 | 备注 |
|---|---|---|---|---|---|---|---|---|---|
| `economic_calendar` | 财经日历 | 是（best_effort，默认关闭） | curated | 金十数据（jin10） | 无 | 金十数据（jin10） | snapshot_with_backfill（快照，可回填） | — | 空数据视为预期（required=False）；空数据严重度：info |
| `economic_events` | 财经事件 | 是（best_effort，默认关闭） | curated | 金十数据（jin10） | 无 | — | snapshot_only（仅快照） | — | 空数据视为预期（required=False）；空数据严重度：info |
| `flash_news_wire` | 快讯 | 是（best_effort，默认关闭） | curated | 东方财富（eastmoney） | 无 | — | snapshot_only（仅快照） | — | 空数据视为预期（required=False）；空数据严重度：info |
| `hot_rank` | 人气榜 | 是（best_effort，默认关闭） | curated | 东方财富（eastmoney） | 无 | — | snapshot_only（仅快照） | — | — |
| `investor_qa` | 互动问答 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2022-01-01 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `market_holidays` | 交易所休市 | 是（best_effort，默认关闭） | curated | 金十数据（jin10） | 无 | — | snapshot_only（仅快照） | — | 空数据视为预期（required=False）；空数据严重度：info |
| `news_headlines` | 新闻标题 | 是（best_effort，默认关闭） | curated | 东方财富（eastmoney） | 无 | — | snapshot_only（仅快照） | — | — |
| `popularity_ranks` | 同花顺东财人气榜 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2023-10-01 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `sector_bars` | 板块行情 | 是（best_effort，默认关闭） | curated | 同花顺（ths） | 无 | 同花顺（ths） | snapshot_with_backfill（快照，可回填） | — | — |
| `sector_fund_flow` | 板块资金流 | 是（best_effort，默认关闭） | curated | 东方财富（eastmoney） | 无 | Tushare Pro（需 API key） | snapshot_only（仅快照） | 2023-09-12 | 需 Tushare Token |
| `sector_fund_flow_ths` | 同花顺板块资金 | 是（best_effort，默认关闭） | curated | 同花顺（ths） | 无 | — | snapshot_only（仅快照） | — | 空数据视为预期（required=False）；空数据严重度：info |
| `sentiment_scores` | 情绪得分 | 是（best_effort，默认关闭） | curated | 本地派生（derived） | 有：东方财富（eastmoney） | — | by_date（按日可补） | — | 派生计算（存储：curated）；输入：announcement_index + news_headlines + hot_rank（可选 stock_news） |
| `strongest_sectors` | 最强板块 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2023-10-01 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |

### L8 风险合规（3 个）

| 表名 | 中文含义 | 档位 / 可选 | 存储层 | 主来源 | 备数据源 | 回填来源 | 历史类型 | 源端边界 | 备注 |
|---|---|---|---|---|---|---|---|---|---|
| `pledge_stats` | 股权质押统计 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2014-03-07 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `regulatory_events` | 监管事件 | 否（extended，扩展） | curated | 巨潮资讯（cninfo） | 无 | — | by_date（按日可补） | — | — |
| `share_unlock_schedule` | 限售解禁 | 否（extended，扩展） | curated | 东方财富（eastmoney） | 无 | 东方财富（eastmoney） | snapshot_with_backfill（快照，可回填） | — | — |

### L9 衍生品（9 个）

| 表名 | 中文含义 | 档位 / 可选 | 存储层 | 主来源 | 备数据源 | 回填来源 | 历史类型 | 源端边界 | 备注 |
|---|---|---|---|---|---|---|---|---|---|
| `commodity_bars` | 商品主连 | 否（extended，扩展） | curated | 新浪财经（sina） | 有：东方财富（eastmoney） | 新浪主连+全球（sina_kline+sina_global） | by_date（按日可补） | — | 空数据视为预期（required=False） |
| `futures_bars` | 期货日线 | 是（optional，按需开启） | curated | 期货交易所（futures_exchange） | 无 | — | by_date（按日可补） | 2002-01-07 | 空数据视为预期（required=False） |
| `futures_continuous` | 期货连续 | 是（optional，按需开启） | derived | 本地派生（derived） | 无 | — | by_date（按日可补） | — | 派生存储；输入：futures_bars；空数据视为预期（required=False） |
| `futures_contracts` | 期货合约 | 是（optional，按需开启） | curated | 期货交易所（futures_exchange） | 无 | — | by_date（按日可补） | — | 空数据视为预期（required=False） |
| `futures_member_positions` | 期货会员持仓 | 是（best_effort，默认关闭） | curated | Tushare Pro（tushare） | 无 | — | by_date（按日可补） | 2010-01-04 | 空数据视为预期（required=False）；空数据严重度：info；需 Tushare Token |
| `futures_minute_bars` | 期货分钟线 | 是（optional，按需开启） | curated | 新浪财经（sina） | 无 | — | by_date（按日可补） | 2 个交易日 | 空数据视为预期（required=False） |
| `option_bars` | 期权日线 | 是（optional，按需开启） | curated | 期货交易所（futures_exchange） | 无 | — | by_date（按日可补） | 2017-04-19 | 空数据视为预期（required=False） |
| `option_contracts` | 期权合约 | 是（optional，按需开启） | curated | 期货交易所（futures_exchange） | 无 | — | by_date（按日可补） | — | 空数据视为预期（required=False） |
| `option_greeks` | 期权希腊值 | 是（optional，按需开启） | derived | 本地派生（derived） | 无 | — | by_date（按日可补） | — | 派生存储；输入：option_bars；空数据视为预期（required=False） |

## 5. 本地派生数据集的输入

| 数据集 | 存储层 | 主来源 | 派生输入 |
|---|---|---|---|
| `adj_factors` | derived | 新浪财经（sina） | daily_bars + corporate_actions（因子源 Sina/Baostock） |
| `industry_index` | derived | 本地派生（derived） | daily_bars + industry_members + adj_factors |
| `futures_continuous` | derived | 本地派生（derived） | futures_bars |
| `option_greeks` | derived | 本地派生（derived） | option_bars |
| `minute_bars_15m` | derived | 本地派生（derived） | minute_bars（1 分钟线重采样） |
| `minute_bars_30m` | derived | 本地派生（derived） | minute_bars（1 分钟线重采样） |
| `minute_bars_60m` | derived | 本地派生（derived） | minute_bars（1 分钟线重采样） |
| `delisting_events` | derived | 本地派生（derived） | instruments + daily_bars + 退市恢复证据（delisted recovery） |
| `market_breadth` | curated | 本地派生（derived） | daily_bars |
| `sentiment_scores` | curated | 本地派生（derived） | announcement_index + news_headlines + hot_rank（可选 stock_news） |

> 派生数据读取的是**已提交**的湖内数据；发布时记录输入修订，便于复现。

## 6. 当前湖状态（来自本次后台 JSON）

> 这是当前湖的快照统计，会随运行变化，不代表数据集契约。

| 层级 | 名称 | 数据集 | fresh | stale | empty | rows | bytes |
|---|---|---:|---:|---:|---:|---:|---:|
| L0 | 基础参考 | 8 | 2 | 0 | 0 | 127,791 | 331,820 |
| L1 | 行情 | 12 | 3 | 0 | 6 | 7,476,777 | 67,906,509 |
| L2 | 公司事件 | 9 | 1 | 0 | 2 | 14,723 | 122,200 |
| L3 | 基本面 | 9 | 0 | 0 | 6 | 0 | 0 |
| L4 | 资金面 | 17 | 0 | 0 | 7 | 0 | 0 |
| L5 | 结构行业 | 4 | 0 | 0 | 4 | 0 | 0 |
| L6 | 宏观 | 2 | 0 | 0 | 2 | 0 | 0 |
| L7 | 舆情 / 轮动 | 13 | 0 | 0 | 5 | 0 | 0 |
| L8 | 风险合规 | 3 | 0 | 0 | 2 | 0 | 0 |
| L9 | 衍生品 | 9 | 0 | 0 | 8 | 0 | 0 |

## 7. 口径与注意事项

- **可选不是“无关”**：`best_effort` 默认关闭，`optional` 有独立开关；启用后仍受来源、凭证和覆盖边界限制。
- **`required=False`**：该数据集为空时不单独把湖判为不健康，但仍是“还没取到”，不是“确认不存在”。
- **备源有缺口**：`dragon_tiger` 的备源不覆盖北交所、科创板早期和 2017 年前的上交所；`block_trades` 的备源不覆盖北交所。
- **Tushare**：主来源或回填来源为 Tushare 的数据集，需要在 `[sources.tushare]` 配置自己的 Token；没有 Token 时相关路径不会启用。
- **快照数据**：`snapshot_only` 数据集只能从启用水那天起积累，不能补出启用前的历史。
- **派生数据**：主来源为 `derived` 或存储层为 `derived` 的数据集，由湖内已提交数据计算；输入变化会产生新的修订。
- **来源标签**：行级 `source` 可能因回填/备源而不同于主来源；以每行的 `source` 为准。

## 8. 维护方式

- 本文件由数据集注册表 + 生成目录 + 控制台标签整理而成；新增/修改数据集时，先改 `src/cnequity/domain/datasets.py` 的 `DatasetSpec`、`src/cnequity/domain/schemas.py` 和对应步骤。
- 重新生成目录后，可用 `python scripts/dev/sync_docs.py` 更新 `docs/zh/datasets/catalog.md`；本文件应随之复核。
- 来源/备源/回填字段以 `DatasetSpec` 为准；历史类型与源端边界以生成目录为准。
