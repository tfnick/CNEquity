# 数据存储与湖目录约定（Database Guidelines）

> 本项目**没有 ORM**。数据层是 DuckLake 湖目录（SQLite）+ 不可变 Parquet 分区文件，读写用 Polars/DuckDB。
> 本文件描述真实的存储契约与写入路径；所有持久化代码都要遵守。

---

## 1. 技术栈结论

| 用途 | 技术 | 关键位置 |
|---|---|---|
| 湖目录（快照、修订、覆盖台账） | DuckLake，目录库 SQLite | `lake/catalog.sqlite`；`equitylake_core/catalog.py` |
| 数据文件 | Parquet，按主键排序、写后不改 | `storage/parquet.py` |
| 内存/处理 | Polars DataFrame | 全仓库 |
| SQL 查询 | DuckDB 视图 | `query/views.py`、`duckdb/` |
| 运行清单 | SQLite | `meta/manifest.db`；`orchestrator/manifest.py` |
| 只读 SQLite | 标准库 + 只读包装 | `sqlite_readonly.py` |

不要引入 SQLAlchemy、pandas 作为数据层（pandas 仅用于 Excel/PDF 解析，见 `pyproject.toml:87-95`）。

---

## 2. 湖目录布局

`[data].root` 决定的目录（`docs/zh/architecture/overview.md:35-45`、`storage/layout.py`）：

| 路径 | 内容 |
|---|---|
| `lake/catalog.sqlite` | 湖目录库：文件属于哪个快照、每个数据集的修订、覆盖台账 |
| `lake/data/main/<数据集>/<分区>/` | 已发布的 Parquet 文件 |
| `staging/` | 采集中的批次、发布前检出的分区 |
| `_quarantine/` | 被发布门/写入校验拦下的候选数据与隔离行 |
| `meta/` | `manifest.db`、质量报告、来源缓存、原始响应、快照、锁 |
| `duckdb/` | SQL 视图库 |
| `logs/`、`backups/` | 命令日志；元数据备份默认位置 |

**存储模型是“文件即分区”**：一个文件只属于一个分区，目录名就是分区值；文件按主键排序写出，写成后不再修改。发布只登记新文件、整文件删除被替换的旧文件；检出分区用硬链接。

---

## 3. 数据契约的唯一事实源

新增/修改数据集时，只改这三处，不要另立注册表：

1. **`cnequity/domain/datasets.py` 的 `DatasetSpec`**：主键、分区、层级、支持档位、历史模式、`fetch_semantics`、`partial_rows`、`data_version`。
2. **`cnequity/domain/schemas.py`**：`DATASET_SCHEMAS`（Polars dtype）与主键。
3. **`cnequity/steps/` 的步骤注册**：`@register_step`，`outputs`/`input_datasets` 必须与注册表一致。

`tests/unit/test_dataset_registry.py` 会检查注册表与 schema 同步；`register_step` 会拒绝未注册的数据集名（`orchestrator/registry.py:71-75`）。

---

## 4. 写入路径（必须遵守）

一次运行的数据从采集到可读（`docs/zh/architecture/overview.md:51-63`）：

1. **采集**：适配器返回 Polars DataFrame。
2. **暂存**：`StagingWriter.write_batch`（`storage/parquet.py:149`）
   - 先 `validate_dataframe`，再 `sanitize_dataset_rows`；
   - 原子写 `staging/<数据集>/run_id=<run_id>/part-<batch_id>.parquet`；
   - 写 `.sealed.json` 封条（sha256 + 行数），封条与字节不匹配会报错。
3. **检出与合并**：`LakeWrite`（`storage/lake_write.py:566`）把要改的分区检出到 `staging/_checkout/<run_id>`，与新行合并、按证据/`fetched_at`/来源优先级去重。
4. **写入校验**：主键为空、类型不符、非有限值、违反声明规则的行不写入；多数数据集整批拒绝，少数（`partial_rows`）按行隔离到 `_quarantine/`。
5. **发布门**（可选）：`[quality].publication_gate` 在目录副本上审计候选分区，默认 `off`。
6. **提交**：一个目录事务替换分区、写修订与覆盖答复。读者要么全见要么全不见。

**禁止绕过 StagingWriter/LakeWrite 直接写 `curated/` 或 `derived/`**。测试用 `tests/catalog_seed.py` + `settle` fixture 模拟，生产代码不这么做。

---

## 5. 分区与主键

- 分区键由 `DatasetSpec.partition_col` / `partition_granularity` 决定（日/月/季/年；`None` 表示合并式单文件，如 `instruments`）。
- 主键由 `domain/schemas.py` 声明；文件按主键排序写出。
- 分区粒度按“每天行数”选，不按习惯；Parquet footer 有成本（`domain/datasets.py:130` 附近注释）。
- PIT 数据集保留多个版本，不做单行去重覆盖（`domain/pit.py`）。

---

## 6. 修订、快照与保留

- 每次发布产生一个 revision（编号 + id），记录在湖目录；读取可固定 revision 复现。
- **湖目录的每次提交是一个快照**；快照号就是整个湖的版本。
- 保留策略：每个数据集保留最近 `keep_generations` 个修订中、`keep_days` 天内当过当前修订的；`cne storage hold` 登记的修订在保留期内保留。
- 已发布数据**不原地修改**；修正发布成新修订。
- 被清理的修订仍有记录，但再读会明确失败，不会悄悄改读更新的修订。

---

## 7. 覆盖台账

- 数据集时间被切成格子；“应有”由切法、交易日历、证券范围推出；“已有”从已发布行现算。
- “问过且为空 / 部分回答”无法从行里读出，必须写覆盖台账 `_attempts`，并与数据在同一快照提交。
- 为空的回答过了确认期才算数；部分回答仍算欠着。
- 建湖、日更、回补、修复共用同一个规划器；`cne backfill` 默认跳过已覆盖或已确认空白的日子。

---

## 8. 迁移与维护

- 迁移代码在 `storage/migrations.py`；运行时版本记录在 `meta/lake.json`。
- 用户侧流程：`cne upgrade` 先预览，确认后 `--apply`；不要手改湖目录。
- 外部工具不要直接读 `lake/data`；用 `cne storage export` 导出独立 Parquet。
- 维护锁/写锁由操作系统持有，进程退出即释放；**不要靠删锁文件恢复运行**。

---

## 9. 查询

- `load()` 承担研究语义（复权、历史股票池、PIT、严格证据校验）；`scan()` 与 SQL 读原始字段。
- SQL 视图由 `query/views.py` 维护；视图库在 `duckdb/`。
- 查询层只读，不得导入采集步骤（架构测试）。
- 惰性扫描用 `read_scope()` 保护，避免保留清理删掉正在读的文件。

---

## 10. 命名约定

| 对象 | 约定 |
|---|---|
| 数据集/表 | snake_case |
| 分区目录 | Hive 风格 `分区列=值` |
| 溯源列 | `source`、`data_version`、`fetched_at`（`domain/schemas.py` 的 `PROVENANCE`） |
| 修订/快照 | 由存储层生成，不手写编号 |
| 合成数据 | `source="mock"`，审计会拒绝；只有显式 `tdx_allow_mock` 才产生 |

---

## 11. 禁止事项与常见错误

**禁止**

- 直接读写 `lake/data`、`curated/`、`derived/` 下的文件。
- 绕过 `validate_dataframe` / `StagingWriter` / `LakeWrite` 写数据。
- 用空表、默认值或当前状态冒充已核实的历史。
- 在发布后原地修改行；修正必须发新修订。
- 在核心层（`equitylake_core`）写数据集名或厂商名。
- 忘记把“问过且为空”写入覆盖台账。

**常见错误**

- 新数据集只加 `DatasetSpec`，忘记 `schemas.py` 或步骤注册。
- 直接 `pl.write_parquet` 到 curated 目录。
- 先在内存里合并再覆盖分区，而不是走检出/合并/发布。
- 把 `fetched_at` 当成业务时间；它是抓取时间（UTC）。
- 在 macOS/Windows 上依赖 POSIX 锁语义；锁由进程持有，文件存在不代表仍持锁。
