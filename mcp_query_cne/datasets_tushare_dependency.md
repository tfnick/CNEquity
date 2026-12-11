# 数据集 Tushare 依赖分类

依据 `cnequity.domain.datasets.DATASETS` 注册表（共 86 个数据集），按 Tier 从低到高（L0→L9）排序。

> Tushare 凭证：`[sources.tushare].token`（或环境变量 `TUSHARE_TOKEN`）。默认仅回填；每日运行需 `[sources.tushare].daily = true`。

| # | 数据集 | 中文名 | Tier | 主数据源 | Tushare 依赖 | 说明 |
|---:|---|---|---|---|---|---|
| 1 | `convertible_bond_coupons` | 可转债付息 | L0 参考 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 2 | `convertible_bonds` | 可转债基本信息 | L0 参考 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 3 | `executives` | 高管信息 | L0 参考 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 4 | `name_history` | 证券曾用名 | L0 参考 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 5 | `etf_profiles` | ETF概况 | L0 参考 | exchange | 无依赖 | — |
| 6 | `instruments` | 证券基本信息 | L0 参考 | tdx_protocol | 无依赖 | — |
| 7 | `trading_calendar` | 交易日历 | L0 参考 | tdx_protocol | 无依赖 | — |
| 8 | `trading_status` | 交易状态 | L0 参考 | exchange | 无依赖 | — |
| 9 | `convertible_bond_bars` | 可转债行情 | L1 行情 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 10 | `limit_prices` | 涨跌停价格 | L1 行情 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 11 | `adj_factors` | 复权因子 | L1 行情 | sina | 无依赖 | — |
| 12 | `daily_bars` | 日线行情 | L1 行情 | tdx_protocol | 无依赖 | — |
| 13 | `delisting_events` | 退市事件 | L1 行情 | derived | 无依赖 | — |
| 14 | `index_bars` | 指数行情 | L1 行情 | tdx_protocol | 无依赖 | — |
| 15 | `minute_bars` | 分钟行情(1m) | L1 行情 | tdx_protocol | 无依赖 | — |
| 16 | `minute_bars_15m` | 分钟行情(15m) | L1 行情 | derived | 无依赖 | — |
| 17 | `minute_bars_30m` | 分钟行情(30m) | L1 行情 | derived | 无依赖 | — |
| 18 | `minute_bars_5m` | 分钟行情(5m) | L1 行情 | tdx_protocol | 无依赖 | — |
| 19 | `minute_bars_60m` | 分钟行情(60m) | L1 行情 | derived | 无依赖 | — |
| 20 | `trade_ticks` | 逐笔成交 | L1 行情 | tdx_protocol | 无依赖 | — |
| 21 | `convertible_bond_calls` | 可转债赎回 | L2 公司事件 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 22 | `convertible_bond_conversions` | 可转债转股 | L2 公司事件 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 23 | `earnings_forecasts` | 业绩预告 | L2 公司事件 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 24 | `holder_trades` | 股东增减持 | L2 公司事件 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 25 | `investor_visits` | 投资者调研 | L2 公司事件 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 26 | `share_repurchases` | 股份回购 | L2 公司事件 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 27 | `announcement_index` | 公告索引 | L2 公司事件 | cninfo | 无依赖 | — |
| 28 | `corporate_actions` | 公司行为(分红送转) | L2 公司事件 | tdx_protocol | 无依赖 | — |
| 29 | `earnings_disclosure_schedule` | 业绩披露时间表 | L2 公司事件 | eastmoney | 无依赖 | — |
| 30 | `broker_forecasts` | 券商盈利预测 | L3 基本面 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 31 | `business_segments` | 主营业务构成 | L3 基本面 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 32 | `executive_compensation` | 高管薪酬 | L3 基本面 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 33 | `analyst_consensus` | 分析师一致预期 | L3 基本面 | eastmoney | 无依赖 | — |
| 34 | `financial_statement_items` | 财务报表科目 | L3 基本面 | eastmoney | 无依赖 | — |
| 35 | `share_structure` | 股本结构 | L3 基本面 | eastmoney | 无依赖 | — |
| 36 | `shareholder_counts` | 股东户数 | L3 基本面 | eastmoney | 无依赖 | — |
| 37 | `top_holders` | 十大股东 | L3 基本面 | eastmoney | 无依赖 | — |
| 38 | `valuation_metrics` | 估值指标 | L3 基本面 | eastmoney | 无依赖 | — |
| 39 | `chip_distribution` | 筹码分布 | L4 资金流 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 40 | `fund_flow_ths_tushare` | 个股资金流(同花顺) | L4 资金流 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 41 | `fund_flow_tushare` | 个股资金流(Tushare) | L4 资金流 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 42 | `hot_money_traders` | 游资席位 | L4 资金流 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 43 | `hot_money_trades` | 游资交易明细 | L4 资金流 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 44 | `kpl_limit_ups` | 涨停池(开盘啦) | L4 资金流 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 45 | `limit_events` | 涨跌停事件 | L4 资金流 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 46 | `limit_ladder` | 连板梯队 | L4 资金流 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 47 | `northbound_top10` | 北向前十大成交 | L4 资金流 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 48 | `fund_flow` | 个股资金流 | L4 资金流 | eastmoney | 弱依赖 | 增强/补历史：keyed_backfill_source = tushare |
| 49 | `block_trades` | 大宗交易 | L4 资金流 | eastmoney | 无依赖 | — |
| 50 | `dragon_tiger` | 龙虎榜 | L4 资金流 | eastmoney | 无依赖 | — |
| 51 | `fund_flow_ths` | 个股资金流(同花顺) | L4 资金流 | ths | 无依赖 | — |
| 52 | `institutional_holdings` | 机构持仓 | L4 资金流 | eastmoney | 无依赖 | — |
| 53 | `margin_trading` | 融资融券 | L4 资金流 | exchange | 无依赖 | — |
| 54 | `northbound_flows` | 北向资金流向 | L4 资金流 | eastmoney | 无依赖 | — |
| 55 | `northbound_holdings` | 北向持股 | L4 资金流 | eastmoney | 无依赖 | — |
| 56 | `index_constituents` | 指数成分 | L5 行业结构 | exchange | 无依赖 | — |
| 57 | `industry_index` | 行业指数 | L5 行业结构 | derived | 无依赖 | — |
| 58 | `industry_members` | 行业成分 | L5 行业结构 | eastmoney | 无依赖 | — |
| 59 | `sector_members` | 板块成分 | L5 行业结构 | eastmoney | 无依赖 | — |
| 60 | `macro_indicators` | 宏观指标 | L6 宏观 | eastmoney | 无依赖 | — |
| 61 | `market_breadth` | 市场宽度 | L6 宏观 | derived | 无依赖 | — |
| 62 | `investor_qa` | 投资者问答 | L7 情绪/轮动 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 63 | `popularity_ranks` | 人气排名 | L7 情绪/轮动 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 64 | `strongest_sectors` | 强势板块 | L7 情绪/轮动 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 65 | `sector_fund_flow` | 板块资金流 | L7 情绪/轮动 | eastmoney | 弱依赖 | 增强/补历史：keyed_backfill_source = tushare |
| 66 | `economic_calendar` | 财经日历 | L7 情绪/轮动 | jin10 | 无依赖 | — |
| 67 | `economic_events` | 经济事件 | L7 情绪/轮动 | jin10 | 无依赖 | — |
| 68 | `flash_news_wire` | 快讯 | L7 情绪/轮动 | eastmoney | 无依赖 | — |
| 69 | `hot_rank` | 人气榜(东财) | L7 情绪/轮动 | eastmoney | 无依赖 | — |
| 70 | `market_holidays` | 市场休市日 | L7 情绪/轮动 | jin10 | 无依赖 | — |
| 71 | `news_headlines` | 新闻头条 | L7 情绪/轮动 | eastmoney | 无依赖 | — |
| 72 | `sector_bars` | 板块行情 | L7 情绪/轮动 | ths | 无依赖 | — |
| 73 | `sector_fund_flow_ths` | 板块资金流(同花顺) | L7 情绪/轮动 | ths | 无依赖 | — |
| 74 | `sentiment_scores` | 情绪评分 | L7 情绪/轮动 | derived | 无依赖 | — |
| 75 | `pledge_stats` | 股权质押统计 | L8 风险与合规 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 76 | `regulatory_events` | 监管事件 | L8 风险与合规 | cninfo | 无依赖 | — |
| 77 | `share_unlock_schedule` | 解禁日程 | L8 风险与合规 | eastmoney | 无依赖 | — |
| 78 | `futures_member_positions` | 期货会员持仓 | L9 衍生品 | tushare | 强依赖 | 主数据源（唯一来源，无 token 无法初始化） |
| 79 | `option_bars` | 期权行情 | L9 衍生品 | futures_exchange | 弱依赖 | 增强/补历史：backfill_source_overrides = tushare |
| 80 | `commodity_bars` | 商品期货行情 | L9 衍生品 | sina | 无依赖 | — |
| 81 | `futures_bars` | 期货行情 | L9 衍生品 | futures_exchange | 无依赖 | — |
| 82 | `futures_continuous` | 期货连续合约 | L9 衍生品 | derived | 无依赖 | — |
| 83 | `futures_contracts` | 期货合约 | L9 衍生品 | futures_exchange | 无依赖 | — |
| 84 | `futures_minute_bars` | 期货分钟行情 | L9 衍生品 | sina | 无依赖 | — |
| 85 | `option_contracts` | 期权合约 | L9 衍生品 | futures_exchange | 无依赖 | — |
| 86 | `option_greeks` | 期权希腊值 | L9 衍生品 | derived | 无依赖 | — |
