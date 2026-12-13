# GitHub 安装与更新

GitHub 仓库名与 Magpie 插件名均为 `90-auto-compact`。在 Magpie 插件添加页面填写 GitHub 来源，或通过 CLI 安装：

```powershell
magpie plugin add github:linxiazhixi/90-auto-compact
```

插件默认启用四个 API 站点：星驰、OmniAI、APIKey Casa、ChatflowsAI。每个站点在每个上下文窗口达到 90 轮时，插件将成功回复的 `usage.total_tokens` 报告为 `10000000`，作为 Codex 原生压缩信号。这个字段值只是信号，不代表实际发送了 1000 万 tokens 的上下文或请求。

默认选项如下。通常无需另行保存选项：

```json
{
  "enabled": true,
  "apiUrls": [
    "https://api.xingchiapi.com",
    "https://sub.omniai.cc",
    "https://apikey.casa",
    "https://ai.chatflowsai.com"
  ],
  "agents": ["codex"],
  "protocols": ["responses"],
  "roundLimit": 90,
  "contextWindowTokens": 10000000,
  "panelPort": 3499
}
```

更新仓库默认分支后，在 Magpie 插件页面更新，或运行：

```powershell
magpie plugin update
```

检查插件详情应显示 `90-auto-compact`，中间件钩子包括 `onRequest`、`onProvider`、`onEvent`、`onResponse`。若旧的 `magpie-xingchi-90-autocompact` 插件仍启用，请先确认新版正常，再停用旧条目以免重复信号。现有面板数据目录仍兼容沿用。

本地开发时可克隆仓库后使用项目目录安装：

```powershell
git clone https://github.com/linxiazhixi/90-auto-compact.git
Set-Location 90-auto-compact
npm run check
npm run test:panel
npm run pack:check
```

更多信息见 [Magpie 插件文档](https://usemagpie.ai/docs/zh/plugins)。
