# Novita AI for Magpie

[English](README.md) · [获取 Novita API Key](https://novita.ai/settings/key-management) · [Magpie 插件文档](https://usemagpie.ai/docs/zh/plugins)

**一个 API Key，让 Claude Code、Codex、OpenCode 等编程工具接入前沿开源模型。**

[Novita AI](https://novita.ai/) 是面向开发者和智能体的 AI 原生云平台。在 Magpie 中接入 Novita AI 后，你可以切换 DeepSeek、Kimi、GLM、Qwen 等模型，比较 Token 价格并查看可用余额。

插件自动设置 `https://api.novita.ai/openai/v1`，从 Novita 获取模型和价格，无需编译或额外安装依赖。

## 安装与登录

在 Magpie「插件 → 发现 → 非官方插件 · GitHub」搜索 **Novita AI**，确认发布者是 **novitalabs** 后点击安装。也可以[打开插件详情](https://usemagpie.ai/p/github/novitalabs/magpie-novita)，或在终端执行以下命令。

```sh
magpie plugin add github:novitalabs/magpie-novita
magpie plugin login novita
magpie sync
```

1. 等终端提示出现后再输入 Key。也可以在 Magpie 里打开 Novita AI，点击「获取密钥」，将 Key 粘贴到登录框。
2. 如果在 Magpie 运行时用终端登录，请先点击窗口右上角「刷新模型列表」，等刷新完成后再发起首次调用。用 `magpie models claude` 或 `magpie models codex` 查看可选模型。为目标 Agent 选择 Novita 模型，重启该 Agent 让模型列表生效。

如果 macOS 提示找不到 `magpie`，可用 `/Applications/magpie.app/Contents/MacOS/magpie` 替代命令名。本地安装时，在插件目录执行 `magpie plugin add "$PWD"`，安装后请保留该目录。npm 发布后也可使用 `magpie plugin add npm:magpie-novita`。

## 选择模型与检查连接

- `magpie plugin` 显示完整模型数量。Magpie 默认只向 Agent 展示前 24 个，其他模型可在供应商设置里勾选。请保留原始 ID 中的斜杠，例如 `vendor/model` 在 Magpie 中写作 `novita/vendor/model`。
- 用原始 ID 执行 `magpie provider test novita <vendor/model>` 可发送一次小额计费请求。编程 Agent 建议选支持工具调用的模型。Magpie 将 Messages 和 Responses 转为 OpenAI 兼容的 Chat Completions，并处理流式返回。即使请求成功，Claude Code 也可能提示无法识别自定义模型名。
- `magpie quota novita` 查询[美元可用余额](https://docs.novita.ai/api-reference/basic-get-user-balance)。账单和推理的访问权限可能不同。余额只用于展示，能否继续调用由 Novita 判断。
- `magpie plugin logout novita` 可退出登录。若需卸载，在 `magpie plugin rm` 后填写 `magpie plugin` 显示的准确包名或绝对路径。

## 模型信息、隐私与故障排查

插件只列出启用中、支持文本输入输出和 Chat Completions 的模型。名称、上下文长度、最大输出长度、视觉输入、推理和工具调用能力均取自 [Novita 模型列表](https://docs.novita.ai/api-reference/model-apis-llm-list-models)。价格单位为美元／百万 Token。标有 **Tiered** 的模型展示接口返回的参考价，实际费用可能随用量、缓存时长、计价阶梯和折扣变化。没有报价不代表免费。

Magpie 将 Key 保存到本机插件登录文件 `plugin-auth.json`。插件使用 Key 向 `api.novita.ai` 查询模型和余额。使用模型时，Magpie 会把提示词、附件和工具结果转交 Novita，推理费用由 Novita 收取。插件不额外收集使用数据。

模型刷新失败时，Magpie 可保留上一次成功获取的列表。遇到 HTTP 401 或 403 请检查 Key 和权限，402 请检查账户账单，429 请稍后重试。执行 `magpie sync` 可重新获取模型。报告问题时请勿附带 Key 或登录文件。

## OpenCode 与测试

`index.mjs` 提供 Magpie 和 OpenCode 1 插件钩子，包根入口提供基于[社区实现](THIRD_PARTY_NOTICES.md)的 OpenCode 2 适配器。余额展示为 Magpie 专属功能。OpenCode 1 启动时会读取公开模型列表，这一步不发送密钥。本地安装可将插件目录的文件 URL 追加到原有插件列表，例如 `"plugin": ["file:///absolute/path/to/magpie-novita"]`。在 OpenCode 中登录 Novita，再运行 `opencode models novita` 验证。

在**源码仓库**使用 Node 22.12 或更高版本运行 `npm test` 即可执行离线测试。真实网关测试会产生推理费用。请在独立的本机 Magpie 网关登录插件，选择可见、支持工具调用且在 high 强度下流式返回推理内容的模型，将以下地址和模型 ID 换成测试值。

```sh
MAGPIE_ADDR=127.0.0.1:3499 MAGPIE_TEST_MODEL=novita/vendor/model npm run test:gateway
```
