# 错误处理约定

> 本项目的错误不是“抛或吞”的二选一：它决定一次运行是 `success` / `degraded` / `failed`，
> 以及已发布数据是否仍然可用。错误类型、`reason_code`、步骤返回结构构成一套契约。

---

## 1. 核心原则

1. **明确边界**：只有已知的、可归因的失败才降级；未知异常一律当成真实失败。
2. **已发布数据不被破坏**：任何一步失败都不能损坏已提交快照；重跑从断点继续。
3. **数据仍可用就继续发布**：非关键阶段失败不阻断首建；结果标 `degraded` 并留下欠账。
4. **错误要有类型和原因**：靠异常类型/`reason_code` 分类，不靠错误消息文本。
5. **不吞 `KeyboardInterrupt` / `SystemExit`**：中断必须向上传播并关闭运行账本。

---

## 2. 异常类型与 `reason_code`

编排层定义了几类语义异常（`orchestrator/outcomes.py:187-220`）：

| 异常 | 含义 | `reason_code` |
|---|---|---|
| `SourceUnavailableError` | 所有允许的来源都没产出可用结果 | `source_unavailable` |
| `SourcePayloadError` | 来源响应违反请求的形状/范围 | `source_payload_invalid` |
| `CapabilityLimitError` | 来源能力无法覆盖请求范围 | `capability_limit` |
| `InputUnavailableError` | 计算缺少可信输入 | 由 `error_kind` 归类 |
| `InputChangedError` | 计算期间输入被重新发布 | `execution_error` |
| `WorkerExecutionError` | 跨进程保留 worker 的类型化失败 | 自带 |

其他领域异常通常在类上声明 `reason_code`，例如：

```python
class EastMoneyDatacenterError(RuntimeError):
    """datacenter 分页在部分或零结果后失败。"""
    reason_code = "source_payload_invalid"
```

`SOURCE_LIMIT_REASONS = {"source_transient", "source_unavailable", "capability_limit", "source_payload_invalid"}`（`outcomes.py:106`）表示“来源受限”，引擎据此决定是降级而不是直接判死。

---

## 3. `error_kind()` 的判定顺序

`orchestrator/outcomes.py:231` 先看显式类型和 `reason_code`，再看第三方异常：

- `KeyboardInterrupt` / `SystemExit` → `interrupted`
- 显式类型 → 对应原因
- 异常自带的 `reason_code`（在允许集合内）→ 直接采用
- `httpx.RequestError` / `HTTPStatusError`、`TimeoutError`、`ConnectionError`、`socket.gaierror` → `source_transient`
- 其余未知异常 → 保持真实失败，不要猜成“来源问题”

新增可降级的失败时，**先加类型或 `reason_code`，不要靠字符串匹配**。

---

## 4. 步骤返回契约（`StepResult`）

步骤函数返回一个 dict（`orchestrator/outcomes.py:166`），引擎读取这些键：

| 键 | 含义 |
|---|---|
| `status` | `success` / `warning` / `failed` / `skipped` / `blocked` / `degraded` |
| `reason_code` | 失败/跳过的机器可读原因 |
| `rows_read` / `rows_written` | 行数 |
| `dataset` | 物理数据集（当回执键与数据集不同） |
| `coverage_status` | `complete` / `partial` / `unknown` / `not_applicable` |
| `usable_result` | 结果是否可用 |
| `batch_settled` | 有工作落地但结果带警告 |
| `metrics` | 请求数、重试数等诊断 |
| `context_updates` | 传给后续步骤的上下文（如 `audit_findings`） |

部分失败用 `PARTIAL_FAILURE_KEYS`（`failed`、`failed_symbols`、`failed_days`……）表达；`COMPLETION_FLAGS`（`complete`、`coverage_complete`）显式为 `False` 表示未完成。`tests/unit/test_step_result_contract.py` 保证这个列表完整——新增键要先登记。

---

## 5. 分级失败语义（建湖/日更）

- **阻断阶段**失败会停止后续阶段；**非阻断阶段/步骤**失败仍继续，让湖可发布：
  - `NON_BLOCKING_INIT_PHASES = {"phase2a_corporate_actions", "phase3_index_and_status"}`（`orchestrator/init_phases.py:51`）
  - `NON_BLOCKING_INIT_STEPS = {"derive_adj_factors", "derive_industry_index", "audit", "trading_status_derive"}`（`:57`）
- 运行可能 `failed`，但只要欠账都是非阻断项，`lake_usable` 仍为真（`engine.py:1904-1916`），CLI 会提示“日线可查，重跑只补欠账”。
- 退出码：`success` / `degraded` / 跳过均为 0；真正失败非 0。

不要在步骤里自行决定“整体失败”；把范围/原因放进返回值，让引擎统一判定。

---

## 6. 重试策略

- 只重试**瞬时**失败：连接重置、超时、5xx 等。
- 不重试**载荷/契约**错误：schema 不符、响应范围错误、主键非法。
- 传输层重试集中在 source 适配器/`Fetcher`；步骤层不要重复写一套。
- 重试要有上限；注意 `Policy.attempts`、`tdx` 的 `ATTEMPTS` 与批次重试预算的区别。

---

## 7. 审计发现（findings）

- 质量发现统一用 `domain/findings.py:34` 的 `finding(...)` 构造：`dataset`、`check`、`severity`、`message` 必填。
- `severity` 只能是 `error` / `warning` / `info`；越界会抛 `FindingError`。
- 审计边界用 `checked_findings` 再校验；缺 `message` 会记录并回退为 check 名，避免日报因措辞失败。
- 跨来源差异只报告，不改写数据行。

---

## 8. CLI 错误

- 参数/用法错误：`click.UsageError`。
- 可预期失败：`click.ClickException`（带可操作提示）。
- 需要非零退出：`raise SystemExit(code)`；运行状态到退出码用 `_run_status_exit_code`。
- 不要把内部异常类型直接打印给用户；给出下一步命令（`cne sources probe`、`cne init` 等）。

---

## 9. 常用写法

```python
from cnequity.orchestrator.outcomes import SourceUnavailableError

try:
    frame = fetch_from_vendor(...)
except _TRANSIENT as exc:          # 只捕获已知瞬时错误
    raise SourceUnavailableError(str(exc)) from exc
```

```python
# 步骤里“部分成功”如实返回，不要伪造空结果
return {
    "rows_read": n,
    "rows_written": n,
    "status": "warning",
    "coverage_status": "partial",
    "reason_code": "source_scope_incomplete",
    "context_updates": {"audit_findings": findings},
}
```

```python
# 中断必须传播
except (KeyboardInterrupt, SystemExit):
    manifest.interrupt_run(run_id, error_message="interrupted by operator")
    raise
```

---

## 10. 禁止事项与常见错误

**禁止**

- `except Exception: pass` 或捕获后只返回空 DataFrame。
- 用错误消息文本判断失败类型。
- 把 `KeyboardInterrupt` / `SystemExit` 包进通用 `except`。
- 来源失败时返回空表并标 `success`。
- 用未登记的 `reason_code` 字符串；先加常量/类型。
- 在 query/quality 层为了“容错”导入步骤或发起采集。

**常见错误**

- 部分失败没有登记 `failed_*` 键，运行显示 `success` 但数据不完整。
- 把 `coverage_status` 写成 `complete` 却没覆盖全窗口。
- 在非阻断阶段抛出未分类异常，导致整次建湖停止。
- 重试载荷错误（schema/范围），浪费配额并掩盖真正的契约 bug。
- 审计 finding 用裸 dict，缺 `message`，日报出现空行。
