# CNEquity 锁设计与并发模型

## 结论（TL;DR）

- **不同数据集**的 `cne backfill` 可以并行，**同一数据集必须串行**。
- 全湖唯一的写锁 `write.lock` **只在「每次写入批次」短暂持有**，不是整个任务期间持有，因此并发写不会互相阻塞全程。
- 不同数据源之间最省心（各自限流、互不感知）。

## 锁清单

| 锁 | 定义位置 | 作用域 | 持有时长 | 语义 |
|---|---|---|---|---|
| `write.lock`（湖写锁） | `equitylake_core/lock.py:204`，封装于 `cnequity/file_lock.py:427` `lake_mutation_lock()` | **全湖唯一** | **每次读-改-写操作期间短暂持有** | 串行化真正的落盘 / catalog 变更，不覆盖整个任务 |
| `{dataset}.lock`（数据集状态锁） | `cnequity/storage/state.py:57` `_dataset_lock()` | **按数据集** | 单次状态事务期间 | 保护单数据集的元数据/检查点，不同数据集互不相干 |
| run 锁 `run_lock(run_id)` | `cnequity/orchestrator/run_lock.py:153` | **按 run_id**（每次 backfill 独立） | 整个 run 期间 | 防止同一 run 被并发重试；不同 run_id 不冲突 |
| 调度锁 `scheduler_lock` | `cnequity/orchestrator/scheduler_lock.py:236` | 按调度名（daily/events 等） | 调度组运行期间 | 只用于定时任务，与手动 `cne backfill` 无关 |
| 进程内限流 `source_concurrency` | `cnequity/sources/throttle.py` | **进程内、按数据源** | 逐请求 | 单进程内对每个源的并发上限；跨进程互不协调 |

## 三个关键锁

### 1. 湖写锁 `write.lock`

- 路径：`<data>/lake/write.lock`。
- 由 `lake_mutation_lock()` 持有；`file_lock.py:413` 注释明确：**「每个可写 catalog 连接都持有它，本地的每次读-改-写（compact、retention、repairs、ledger records）也都持有它」**。
- 调用点都是**单次写操作**，而非整个任务，例如：
  - `storage/lake_write.py:712`（发布一批 parquet）
  - `storage/catalog_bridge.py:854`（catalog 提交）
  - `storage/lifecycle/*`（compact / purge / retention）
- 因此两个并发 backfill 只会在**真正写盘的那一瞬间排队**，其余时间并行。

### 2. 数据集状态锁 `{dataset}.lock`

- `storage/state.py` 为每个数据集维护独立的状态文件与锁：`exclusive_lock(self.root / f"{dataset}.lock")`。
- 保护单数据集的检查点/水位/元数据。**不同数据集使用不同锁，天然并行。**

### 3. run 锁 `run_lock(run_id)`

- 锁文件：`<meta>/locks/{run_id}.lock`。
- 每次 backfill 有独立 run_id，因此两个不同 backfill 不会互抢 run 锁。
- 固定名 run 锁仅用于全局任务：`daily_ingestion`、`events_ingestion`、`init_job`（`run_lock.py:26-41`）。其中注释明确：**「backfill 不阻塞 daily job」**。

## 并发规则矩阵

| 场景 | 可并行 | 说明 |
|---|---|---|
| 不同数据集 + 不同数据源 | ✅ | 最省心。数据集锁不同、源限流不同、写锁仅瞬时排队 |
| 不同数据集 + 同一数据源 | ✅（注意） | 数据集锁不冲突，但会叠加对同一源的请求压力（跨进程限流不协调） |
| 同一数据集（两次 backfill） | ❌ | 争同一 `{dataset}.lock`、写同一批文件，第二个会排队或失败；应分 `--start/--end` 顺序跑 |
| backfill vs daily/events | ✅ | backfill 不持有 daily/events 锁 |
| init vs daily/events | ❌ | init 会拒绝与 daily/events 重叠（`run_lock.py:51` `INIT_EXCLUDES`） |

## 示例

```bash
cne backfill earnings_disclosure_schedule   # 东方财富
cne backfill announcement_index             # cninfo
```

- 数据集不同 → 各自写各自的 parquet + catalog 条目；
- 数据源不同 → 各自打各自接口，不抢限流；
- 写锁只在落盘瞬间短暂排队。

**可以放心同时开两个终端跑。**

## 注意事项

1. **同一数据集必须串行**：用 `--start/--end` 或 `--symbols` 拆分顺序跑，勿并发。
2. **同一源的并发要克制**：跨进程限流不互相感知，两个都打同一源可能触发该源的限流/封禁。
3. **写锁排队**：全湖写锁在落盘瞬间会让并发写短暂排队；双方都很重时会有轻微排队，但不会出错。
