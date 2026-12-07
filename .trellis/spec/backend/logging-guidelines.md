# 日志与用户输出约定

> 本项目有两条输出通道，不能混用：
> **日志**（给运维/排障，英文、可解析）与 **面向人的文案**（走 i18n，可翻译）。
> 选错通道会让日志无法解析，或让用户看到未翻译的英文碎片。

---

## 1. 日志库与模块 logger

- 使用标准库 `logging`，每个模块一个 logger：

```python
import logging
logger = logging.getLogger(__name__)
```

- 不在库代码里调用 `logging.basicConfig`；配置由 CLI 入口统一完成（`cli/_shared.py` 的 `_progress_logging`）。
- 日志文件写到湖的 `logs/`（`attach_log_file`）。

---

## 2. 级别怎么用

| 级别 | 用途 | 例子 |
|---|---|---|
| `debug` | 协议细节、分页、逐批状态；默认不可见 | TDX 帧、HTTP 参数、缓存命中 |
| `info` | 生命周期：运行开始/阶段开始、进度、完成 | `Run %s: %s for %s`、阶段名 |
| `warning` | 数据仍可用但退化了：部分失败、来源降级、回退 | `Init phase %s did not complete (...)` |
| `error` | 阶段/步骤失败、阻断后续 | `Init phase %s failed; stopping remaining phases` |
| `exception` | 未预期异常，需要堆栈 | 在异常边界使用 |

- 进度用 `progress.py`：`stage_progress`（阶段内第几步）、`sweep_progress`（批量扫描）、`step_scope`（当前步骤）、`wait_scope`（等待原因）、`detail_scope`（细化在飞请求）。
- 心跳由 `start_heartbeat` 负责；不要自己写“仍在运行”的循环日志。

---

## 3. 消息与 i18n 规则

`i18n.py:1-15` 的原则：

- **源文本是英文**，中文在 gettext 目录 `locale/zh_CN/LC_MESSAGES/cnequity.mo`；未翻译回退英文。
- 语言每进程只选一次：`CNE_LANG` → 系统 locale → 英文。
- **只有给人看的文字**走 `_()` / `N_()`：
  - `N_("...")`：标记为可翻译，但**延迟翻译**（用于日志/常量，真正显示时再翻译）。
  - `_("...")`：立即翻译（CLI 输出、异常消息）。
  - `ngettext` / `pgettext`：复数/上下文。
- **不翻译**：JSON、状态标记（`HEALTHY`）、退出码、持久化元数据、日志文件内容——因为程序会解析它们。
- 日志里用 `logger.info(N_("..."))` 标记可翻译源文本；日志文件本身保持一种语言。

```python
from cnequity.i18n import N_, _
logger.info(N_("Resuming init run %s"), run_id)
click.echo(_("Directory layout created at {data_root}").format(data_root=cfg.data_root))
```

---

## 4. 格式化

- 用 `logger.info("... %s", value)` 的惰性格式化，**不要** f-string 拼日志（未到级别也会求值，且不利于结构化解析）。
- 需要的人可读文案才用 `_().format(...)`。

```python
# 好
logger.warning("promoted %s running batch(es) to stale after wave %s", count, wave.name)
# 避免
logger.warning(f"promoted {count} running batch(es) to stale after wave {wave.name}")
```

---

## 5. 不要记录敏感信息

- 不记录 token、API key、代理 URL 中的用户名密码、请求头里的凭证。
- 配置对象里敏感字段已用 `repr=False`（如 `tushare_token`、`eastmoney_proxy`）。
- 原始响应归档前用 `storage/raw_archive.py` 的 `sanitize_url` / `sanitize_request_params` 清洗。
- 不记录完整用户文件路径中的敏感段（如需要，按需截断）。

---

## 6. CLI 输出 vs 库日志

- 库代码（`datasets/`、`steps/`、`storage/`、`derive/`）只写日志，**不 `print`**。
- CLI（`cli/*_cmds.py`）用 `click.echo` 面向用户；错误用 `click.ClickException` / `UsageError`。
- `--json` 模式输出机器可读 JSON，状态/键名保持稳定，不经过翻译。
- 大结果保存到文件（如 `save_init_result`），终端只给摘要。

---

## 7. 常见错误

- 在日志里直接 `print` 或 `click.echo`（库层不应有）。
- 用 f-string 拼日志。
- 把可翻译文案写进 JSON 字段或持久化元数据。
- 只标记 `N_()` 却不把新消息加入 `.po` / 重新编译 `.mo`（`scripts/dev/i18n_catalog.py update && compile`，测试 `test_i18n_catalog.py` 会失败）。
- 日志里打出 token、代理凭证或完整请求头。
- 自己写轮询/心跳日志，导致和统一心跳重复或干扰。
- 用 `error` 记录“仍可用”的降级（应 `warning`），或反之把真正失败降成 `info`。

---

## 8. 关键代码位置

- `cnequity/i18n.py`：语言选择、`_`/`N_`/`ngettext`。
- `cnequity/progress.py`：`stage_progress`、`sweep_progress`、`step_scope`、`wait_scope`、`detail_scope`、心跳。
- `cnequity/terminal_log.py`：终端日志格式。
- `cnequity/storage/raw_archive.py`：敏感信息清洗。
- `scripts/dev/i18n_catalog.py`：翻译目录的 update / compile / check。
