# Magpie 90-auto-compact

当 Magpie 实际选中的上游 API 来源匹配星驰、OmniAI、APIKey Casa、ChatflowsAI 四个站点之一时，在 Codex Responses 会话每个上下文窗口该站点累计达到 90 轮（工具调用与文字回答相加）后发送原生自动压缩信号。星驰地址为 `https://api.xingchiapi.com`，不带 `/v1`。压缩请求本身不计入轮次；压缩后从新上下文窗口重新计数。

插件按四个上游 API 来源识别，不依赖模型名称。默认启用，达到 90 轮时报告 `usage.total_tokens = 10000000`，作为 Codex 原生压缩信号。这个数值只是用量信号，不代表实际发送了 1000 万 tokens 的上下文或请求内容。Codex 会在下一个 turn 边界根据自身配置执行原生压缩。

## API 匹配方式

插件在 Magpie 的 `onProvider` 阶段读取 `ctx.provider.origin`，只匹配协议、主机和端口：`https://api.xingchiapi.com`、`https://sub.omniai.cc`、`https://apikey.casa`、`https://ai.chatflowsai.com`。同一 Codex 会话在不同站点的轮数分别记录。若 Magpie 的 provider 插件不提供 `origin`，插件会跳过该请求。

## 安装和配置

在 Magpie 插件页面添加 GitHub 仓库，或在 PowerShell 中运行：

```powershell
magpie plugin add github:linxiazhixi/90-auto-compact
```

GitHub 仓库名和 Magpie 插件名现均为 `90-auto-compact`。安装并确认新版工作后，请停用旧的 `magpie-xingchi-90-autocompact`，避免旧插件也发送压缩信号。旧版保存的 `/v1` 星驰地址仍能兼容，新版默认包含四个站点。

```json
{
  "enabled": true,
  "apiUrls": ["https://api.xingchiapi.com", "https://sub.omniai.cc", "https://apikey.casa", "https://ai.chatflowsai.com"],
  "agents": ["codex"],
  "protocols": ["responses"],
  "roundLimit": 90,
  "contextWindowTokens": 10000000,
  "panelPort": 3499
}
```

可选的 Magpie CLI 覆盖命令如下：

```powershell
magpie plugin options github:linxiazhixi/90-auto-compact '{"enabled":true,"apiUrls":["https://api.xingchiapi.com","https://sub.omniai.cc","https://apikey.casa","https://ai.chatflowsai.com"],"agents":["codex"],"protocols":["responses"],"roundLimit":90,"contextWindowTokens":10000000,"panelPort":3499}'
```

第 90 轮时，插件将完成回复的 `usage.total_tokens` 报告为 `10000000`；默认选项 `contextWindowTokens` 也设为 `10000000`。它们是两个独立字段：前者是客户端可见的用量信号，后者是启用信号的非零设置。请求正文、回复内容以及真实的 `input_tokens`、`output_tokens` 不变。为兼容旧配置，`contextWindowTokens: 0` 仍会关闭信号。Codex 会在下一个 turn 边界执行原生压缩。

如果旧的 `magpie-save-xingchi-100` 也已启用，请先关闭它，避免两套插件重复触发压缩。

## 轮次和验证

原生请求钩子读取当前 Codex 会话、上下文窗口的四站独立计数，响应中间件按最终实际回复的站点选择对应计数。成功的 API 响应中，每个工具调用加 1 轮，非空文字回答再加 1 轮：3 个工具 + 1 个文字回答 = 4 轮。无工具的普通文字回答为 1 轮。同一回答分成多条文字消息仍只加 1；显式标为 commentary 的进度提示不算最终文字回答。工具和文字无论在同一响应还是先工具后回答，都按相同规则相加。

失败、取消的 API 请求和空白回复不增加；重复完成通知不重复计数。工具条目明确标记 failed、cancelled、incomplete 或 error 时不计入。这里可确认的是 API 成功返回的工具调用；工具在 Codex 客户端执行，工具结果是任意内容，没有统一的执行成功标志，因此不保证识别所有客户端工具执行错误。

例如 A 已成功 50 次，切到 B 后，B 第一次普通文字回答后为 1；B 到 30 后切回 A，A 下一次普通文字回答后是 51。计数按站点隔离，同站切换 API Key 或模型不会另起计数。压缩后 Codex 推进上下文窗口 ID，新窗口各站从 1 开始。

0.4.0 使用新的准确计数账本。旧版按完整历史推算的数字无法证明由哪个站点产生，因此不会导入新账本；面板旧值在下一次相应站点成功响应后被新计数替换。升级前的请求不能仅凭聊天历史准确补录。缺少稳定会话和窗口标识的请求会跳过计数，避免猜测。

## API 会话轮次面板

刷新旁的「清理已删除会话」会清理已删除或无法在本机匹配的旧面板记录（包括一直等待匹配的记录），保留活动和归档会话。扫描或保存失败时保留原记录并提示。每行最右侧的「删除」只移除面板记录，不删除 Codex 会话，也不改变压缩计数。继续该会话并收到该站点的成功响应后，会按独立持久计数继续显示；面板删除不清零计数。若期间完成压缩，则显示新上下文窗口的计数。

面板按 session 分行，显示站点、名称、ID、最近成功响应的 `轮数 / 90`、压缩信号状态和响应时间。顶部可按四个站点筛选并查看各自会话数。同一会话经不同站点请求时分别记录。支持按名称或 ID 搜索，每 2 秒刷新。

面板只采集本机 Codex 成功完成、且 API 匹配的请求。安装前的请求无法补录。提前压缩后，下一次相应站点的请求成功返回时更新为新窗口的累计轮数。状态「已发出压缩信号」只表示信号已发送，不能据此认定客户端压缩已完成。

删除同步只读检查 `$CODEX_HOME`（默认 `~/.codex`）的 `state_*.sqlite` 会话表、`sessions/` 和 `archived_sessions/` 下的 rollout 文件，以及 Magpie 数据目录的 `trash/sessions/codex/` 回收站清单。在 Codex 数据库移除会话，或在 Magpie 删除会话后，对应行会在面板下一次同步时移除。仅归档会话会保留显示。数据库暂时锁定、读取失败时会提示同步失败并保留原有记录，不把故障误判为删除。其他机器或 WSL 独立目录中的会话需要对应环境中的插件实例。

这里的“90 轮”是每站的工具调用数与文字回答数之和。第 90 次成功响应若还包含工具调用，就等调用链的最终回复再发送信号，届时可能为 91 或更多。信号仍固定为 `usage.total_tokens = 10000000`。

可先运行本地测试：

```powershell
npm test
npm run test:panel
npm run pack:check
```

验证覆盖 A=50 → B=1…30 → A=51、四站 89/90 边界、工具链结束后信号、失败取消排除、重复通知、并发提交、宿主恢复、窗口重置及面板删除后继续计数。隔离宿主只连接本地模拟 API，不消耗真实站点额度。详见 [验证记录](docs/VERIFICATION.md)。

## 选项

| 选项 | 默认值 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 安装后默认启用，设为 `false` 可停用 |
| `apiUrls` | 四个内置站点 | 用于匹配上游 API origin；路径不参与匹配 |
| `agents` | `["codex"]` | 默认只匹配 Codex |
| `protocols` | `["responses"]` | 默认只匹配 Responses |
| `roundLimit` | `90` | 每个压缩后上下文窗口的响应轮次阈值 |
| `contextWindowTokens` | `10000000` | 设为 `0` 会关闭信号；信号值独立固定为 10000000 |
| `compactionRatio` | 旧配置 | 仅为兼容保留，不再改变 10000000 的固定信号值 |
| `compactionPrompt` | Codex 默认压缩提示 | 识别并排除已发出的原生压缩请求 |
| `panelPort` | `3499` | 本机面板服务端口，端口冲突时可调整 |

原生钩子读取四站独立计数，并通过私有标记传给响应中间件；标记在请求发往上游前移除。响应中间件依据实际站点和成功回复判断。面板回调仅持久化 API 站点 ID、session ID、名称、rollout 路径、轮数、阈值、信号状态和时间，保存在 Magpie 数据目录的 `xingchi-api-95/progress.json`，最多保留 512 条。独立账本位于 Magpie 数据目录的 `90-auto-compact/channel-counts.sqlite`，保存会话 ID、窗口 ID、站点 ID、成功计数和去重令牌。SQLite 事务支持多宿主和并发提交，删除面板记录不删除账本。两者都不保存消息正文或 API Key。只读会话目录和数据库用于核对名称及删除状态。页面服务仅监听本机回环地址，并要求临时令牌读取会话列表。

任一站点达到 90 轮时把发给 Codex 的 `usage.total_tokens` 报告为 10000000，并把原值保存在 `usage.x_magpie_context_guard.actual_total_tokens`，输入和输出 token 字段保持上游值。不会实际附加 1000 万 tokens 的上下文。达到阈值的回复若还有工具调用，会推迟到最终回复再发信号。匹配请求还包含 `usage.x_magpie_xingchi_progress` 和站点 ID，供宿主回调读取面板数据。

## GitHub 发布与安装

GitHub 仓库名与 Magpie 插件名均为 `90-auto-compact`。安装和更新命令见 [GitHub 发布指南](docs/PUBLISHING.zh-CN.md)。

代码改编自 [Moonofweisheng/magpie-save-xingchi-100](https://github.com/Moonofweisheng/magpie-save-xingchi-100)，保留 MIT 许可证。中间件结构依据 [Magpie 官方插件文档](https://usemagpie.ai/docs/zh/plugins)，使用 `onProvider`、`onEvent` 和 `onResponse`。宿主中间件使用同步纯 JavaScript，每个请求有自己的 `ctx.state`。

旧的 `magpie-xingchi-90-autocompact` 不会自动合并到改名后的仓库。安装并验证 `90-auto-compact` 后，停用旧插件以避免对同一响应发送重复信号。

0.4.1 保留 0.4.0 已存的计数，从升级后的响应开始按工具数与文字回答相加。旧版已经合并计数的多工具响应无法自动补算；不会读取全部聊天历史把其他站点混入。
