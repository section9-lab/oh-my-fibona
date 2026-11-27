# 设计与取舍

这份文档记录两件事：

1. 上游两个项目实际是什么结构（有代码依据）。
2. `oh-my-fibona` 为什么是现在这个样子，哪些东西故意没拿。

---

## 一、上游事实核对

### 1. pi 的分层

本机安装的是 `@earendil-works/*` 1.5.0（npm 上最新 1.6.1），四层依赖关系可以直接从
`package.json` 读出来：

- `pi-coding-agent` 依赖：`pi-agent-core`、`pi-ai`、`pi-tui`、`pi-mcp`、`pi-codemode`。
- `pi-agent-core` 只依赖：`pi-ai`、`pi-schema`。
- 只有 `pi-coding-agent` 带可执行入口：`bin: { pi: dist/bundle/cli.js }`。
- 四个包都是 MIT。

但 `pi-coding-agent` 不是薄壳 UI：

- `dist` 约 21MB；`pi-agent-core` 只有 304KB。
- 它自己包含 `core/agent-session`、`session-manager`、`compaction`、`extensions`、`tools`、
  `settings-manager`、`model-registry`、`package-manager`。
- `modes/interactive/interactive-mode.js` 单文件 6037 行。

关键接缝在 `AgentSessionConfig`：

```ts
interface AgentSessionConfig {
  agent: Agent            // 来自 pi-agent-core
  sessionManager: SessionManager
  settingsManager: SettingsManager
  resourceLoader: ResourceLoader
  modelRuntime: ModelRuntime
  ...
}
```

也就是说：想复用 `pi-coding-agent` 的 TUI，就得实现 `pi-agent-core` 的 `Agent` 契约
（`subscribe` / `state` / `prompt` / `abort` / `waitForIdle`，事件见
`pi-agent-core/dist/types.d.ts:461` 的 `AgentEvent`）。Fibona 的语义与这套契约冲突：

- Fibona 的 `call_me` 在 cell **中途**唤醒模型；pi 的 turn 是模型发起工具调用。
- Fibona 的渲染单位是 cell；pi 的单位是 message / tool call。
- Fibona 的模型请求是整段返回（原版固定 `stream=False`，见 `core/agent.py:217`）；
  pi 的 TUI 期待 token 级流式。

### 2. Fibona 的循环

`core/agent.py:23-26` 的指令原文：

> “You replace the fixed agent loop (model → tool call → model, driven by the host) with code you
> write yourself… The agent loop no longer lives in the host: it lives in the program you write.”

所以 Fibona 不是“另一种 agent 实现”，而是**取消 host 的 loop**。host 只做三件事：

1. 执行 cell。
2. 记录 `history`。
3. cell 失败时，生成一个修复 cell 再唤醒模型（`core/agent.py:397-407`，连续 5 次失败终止）。

`call_me` 的输入输出是 OpenAI Responses API 的形状，并且固定
`store=False`（`core/agent.py:216`）——每轮重放完整上下文。

### 3. Fibona 的“会话”是什么

- Python 版：`IPythonEnv` 里的 `shell.user_ns`（`core/env.py:78-80`），加一个 `history` 列表。
- JS 版：`env.ts` 用**间接 eval**，cell 直接跑在宿主真实 `globalThis` 上。

这带来两个后果：

1. 多会话、多 agent 会互相污染；TUI 宿主自己的全局也会被 cell 改掉。
2. “记忆”只在进程内，进程结束就没了。仓库里的 `logs/*.jsonl` 和
   `~/.fibona/<session>/session.ipynb` 只写不读。

---

## 二、这个产品拿走了什么

### 拿走的

- **Fibona 的 cell 语义**：`call_me`、`set_next_cell`、`history`、修复 cell、`quit`。
- **Fibona 的默认 bootstrap**：`CONTEXT`（`task_state`、`var_docs`、`build_context`）+ `STOP` + `START`。
  它让 agent 自己维护“目标 / 已完成 / 待办 / 变量说明”，是 Prime 所说 harness 的一个土版。
- **pi-tui**：`TuiMainScreen`、`Container`、`Editor`、`Input`、`SelectList`、`Box`、`Text`、`Spacer`。
- **pi-ai**：`createModels` + `builtinProviders`、`streamSimple`、`getAvailable`、`CredentialStore`。

### 没拿的，以及为什么

**没拿 `pi-agent-core` 的 loop。**
它的 `Agent` 是“模型 → 工具调用 → 模型”。Fibona 的 cell 可以在中途叫模型，也可以一次都不叫。
强行套进去会丢掉 Fibona 的核心语义。

**没拿 `pi-coding-agent`。**
复用它的 TUI 等于接受 `AgentSession` 的全部假设（消息条目、compaction、工具注册表、扩展钩子）。
那是一个 1–2 个月的适配工程，不是 v0.1。

**没拿 Fibona JS 版的间接 eval。**
`env.ts` 的注释自己写了：`globalThis` 就是 session，所以每个 agent 需要一个 realm。
终端应用里不能这么干。

**没拿 OpenAI Responses 专用传输。**
原版直接调 `client.responses.create`，只能走 OpenAI 兼容端点。这里换成 pi-ai，
同一套 cell 可以在 Anthropic / OpenAI / Gemini / Bedrock / OpenRouter 上跑。

---

## 三、核心映射

| Fibona (Python / JS) | oh-my-fibona |
| --- | --- |
| `Mind.wake(input, params)` → Responses API | `Mind.wake` → `models.streamSimple` |
| `tools: [set_next_cell]` | 同名 pi-ai `Tool` |
| `response.output_text` | 兼容对象：`output_text` / `output` / `usage` |
| `IPythonEnv.user_ns` / 间接 eval 的 `globalThis` | `SessionEnv.scope = Object.create(globalThis)` + `with (scope)` |
| `Memory.history` | `Memory.history`（同结构） |
| `Agent.run(bootstrap_cell)` | `Agent.run(bootstrapCell)`（同语义） |
| `logs/*.jsonl` | `.fibona/sessions/*.jsonl`（记录，不回放） |
| IPython 的 `input()` | TUI 的 `readInput`，由 editor 的提交解析 |
| `KeyboardInterrupt` / JS `signal` | `Agent.stop()`：中止请求 + 调 session 的 `stop()` |

### 会话隔离的实现

```ts
const scope = Object.create(globalThis)
Object.defineProperty(scope, 'globalThis', { value: scope })
// 执行时：
new AsyncFunction('__scope__', `with (__scope__) { return await (async () => { ${code} })() }`)
```

- 读取：沿原型链落到真实运行时（`fetch`、`process`、`URL`…）。
- 写入：留在 session 自己身上。
- `let`/`const`/`function` 仍然只活在 cell 内；赋值和 `globalThis.x` 跨 cell 保留。
- 这不是沙箱：cell 仍可 `Function('return globalThis')()` 逃出去。文档里写清楚了。

### 流式

Fibona 的 `call_me` 是整段返回。这里改成 `streamSimple`，把 `text_delta` / `thinking_delta`
送给 TUI 的状态行；但**不把模型回复直接渲染成聊天气泡**，因为 Fibona 的约定是
“用户只看到 cell 打印的东西”（`INSTRUCTIONS` 原文：the user sees only what you print）。
cell 恢复执行后自己 `print(r.output_text)`，所以不会重复。

---

## 四、Session 与跨会话积累

v0.1 的选择是：

- **记录**：`.fibona/sessions/<timestamp>-<id>.jsonl`，一行一个事件。
- **不回放**：回放 cell 会重复副作用；活对象（client、socket、handle）也序列化不了。
- **持久层放在项目里**：`.fibona/bootstrap.js` 在每次会话的第一个模型调用前执行。

这和 Prime 的 Continual Harness 是同一个思路的不同阶段：

- Prime 的 session JSONL = 记录。
- Prime 的 `create_skill` / `create_memory` / `/refine` = 积累，带触发、证据、回滚。
- 我们目前只做了“记录 + 一个可写代码的持久入口”。下一步才是“让 agent 自己挑什么写进去”。

### 后续路线（未实现）

1. `/persist`：任务结束时让模型提候选（skill / memory / note），人工确认后写入
   `.fibona/lib/*.js` 与 `.fibona/memory.jsonl`。
2. 技能索引：启动只加载 `.fibona/lib/index.md`，按需 `import`，不把全部历史塞进上下文。
3. 失败触发：同一错误出现两次才允许沉淀；新函数必须先通过一个 `__selfTest`。
4. 回滚：每次写入一条带 id 的记录，可撤销。
5. compaction、子代理、MCP：等前三步稳定后再接。

---

## 五、与原版的差异（已收窄）

早期版本为了产品体验改过几处核心行为，后来按“尽量和原版一致”收窄成下面这样。

还原成上游行为：

- `INSTRUCTIONS`、`CONTEXT`、`STOP`、`START` 逐字取自 `js/src/agent.ts` 和 `js/src/bootstrap.ts`
  （只改了 transport 相关两句：pi-ai 自己管理 thinking，`call_llm_api` 返回一个响应而不是事件流）
- 一个 cell 没有提交下一格 → 报错并进入修复 cell
- `set_next_cell` 在 cell 代码里被调用 → 和上游一样是 `ReferenceError`
- 修复提示 `Agent.REPAIR` 与上游一致
- 没有内置的 read / write / edit / bash / ls / sleep 工具

仍然不同的地方（host 适配，不是 loop 本身）：

- transport 用 pi-ai，而不是 OpenAI Responses SDK
- 每个会话用 `Object.create(globalThis)` + `with` 的 scope，而不是间接 eval 真实全局
- 增加了 `maxRepairs` 修复预算：上游的 `maxFailures` 只数“连续失败”，修复 cell 一旦成功就归零，
  所以“错误 → 修复（成功）→ 再错误”的循环可以无限继续；这个预算给 host 一个硬停点
- TUI 的 stop / events / 自动补全 / 更新检查属于产品层

## 六、验证记录

在本机（Node 26.13.1 / Bun 1.4.5）实际跑过：

- `bun test packages/core/test`：8 个用例通过，覆盖会话变量持久化、输出捕获、错误文本、
  cell 循环、修复 cell、未提交 cell、工具函数、Ctrl+C 后的等待流程。
- `node packages/cli/dist/cli.js models`：列出本机可用的 41 个模型（复用 pi 的 OAuth 凭据）。
- `node .../cli.js -p "Write 2+2=4 to result.txt"`：真实模型调用，文件生成正确。
- `bun .../cli.js -p "Write bun-works to result.txt"`：同上，Bun 下通过。
- 用 `pty` + `pyte` 打开 TUI：欢迎页、`/help`、`/model` 选择器、过滤输入、Esc 关闭、
  Ctrl+D 退出，终端模式恢复正常。

未验证的部分：真实长任务、Ctrl+C 中断真实流式请求、Windows 下的 shell 分支。
