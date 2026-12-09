# terminal-openai-dot

[English](README.md) | 简体中文

OpenAI Dot 云端主对话的轻量终端客户端（CLI 命令 `openai-dot`），复用本机官方 `codex app-server` 的 ChatGPT 登录态，脱离浏览器在终端内完成消息收发、Markdown 渲染与侧边栏工作区查看。

![Rex native split — offline demo with synthetic data](docs/screenshots/rex-native.png)

## 特性

- **直连云端主对话**：WebSocket 实时订阅与断线游标补拉，幂等发送并支持 `/sync` 状态核对，无需保持网页打开。
- **原生终端体验**：差量 ANSI 渲染、中文输入法光标锚定和原生选中复制。Rex 自动创建 2:1 的真实对话/工作区分屏，仅右窗格接收应用鼠标操作。
- **完整 Markdown 渲染**：支持多级标题、CJK 对齐表格、可点击 OSC 8 链接、任务清单、引用块与语法高亮代码块。
- **右侧 Dot 面板**：宽屏默认分屏展开，`Ctrl+B` 平滑滑入滑出，只读查看 Computers、Routines、Channels 与 Plugins。
- **清爽浮层交互**：`/settings`、`/help`、`/status`、`/threads` 以独立浮层显示，关闭后不污染对话历史。

## 安装

环境要求：macOS / Linux、**Node.js >= 22**，以及本机已安装的官方 **`codex` CLI**（用于 ChatGPT 授权）。

### 一键脚本安装与卸载（`curl`）

安装（检测到 Rex 时自动配置 `~/.config/rex/init.lua` 并重载）：

```sh
curl -fsSL https://raw.githubusercontent.com/HanryYu/terminal-openai-dot/main/install.sh | bash
```

或在本地仓库根目录直接执行：

```sh
./install.sh
```

卸载（自动清理 `~/.local/bin/openai-dot`、`~/.local/share/terminal-openai-dot`、恢复状态目录及 Rex 受管规则，不会误删本地开发克隆目录）：

```sh
curl -fsSL https://raw.githubusercontent.com/HanryYu/terminal-openai-dot/main/uninstall.sh | bash
```

### Homebrew 安装与卸载

安装：

```sh
git clone https://github.com/HanryYu/terminal-openai-dot.git
cd terminal-openai-dot
brew install --HEAD ./Formula/openai-dot.rb
openai-dot --setup-rex-resume
```

卸载：

```sh
openai-dot --remove-rex-resume
brew uninstall openai-dot
```

### 源码安装

```sh
git clone https://github.com/HanryYu/terminal-openai-dot.git
cd terminal-openai-dot
npm install
npm link
```

## 账号配置与绑定 Dot

`openai-dot` 通过本机官方 `codex app-server` 复用已有 ChatGPT 登录态。Access Token 仅驻留内存并在临近过期时自动刷新，不落盘、不依赖浏览器 Cookie。

### 登录授权

若本机尚未登录或会话失效，启动 `openai-dot` 后在输入框执行：

```text
/login          # 浏览器完成一次授权登录
/open           # 在 Dia 当前 Profile 打开登录链接或 Dot 页面
/login device   # 无图形界面环境使用设备码登录
```

收到登录完成提示后重启 `openai-dot` 即可。

### 绑定指定 Dot（可选）

默认自动连接主 Dot。如需固定某个 Dot，在项目根目录创建 `.dot-target.json`（已在 `.gitignore` 中忽略）：

```json
{
  "url": "https://chatgpt.com/dots/YOUR_FULL_DOT_ID"
}
```

也可启动时通过参数指定：

```sh
openai-dot --dot 'https://chatgpt.com/dots/YOUR_FULL_DOT_ID'
```

## 常用快捷键与命令

| 快捷键 / 命令 | 说明 |
| :--- | :--- |
| `Enter` / `Alt+Enter` | 发送消息 / 输入框换行 |
| `Ctrl+B` | 平滑展开或收起右侧 Dot 面板 |
| `Ctrl+P` / `Tab` | 切换分屏焦点 / 切换侧边栏标签 |
| 拖选 + 终端复制快捷键 | 对话区原生选中复制 |
| `PgUp` / `PgDn` / `End` | 滚动 / 回到最新消息 |
| `F1`–`F4`、方向键、`Enter`、`r` | Rex 右窗格切换标签、选择、详情、刷新 |
| `/settings` | 实时切换主题、输入框形状、图标集与面板显示 |
| `/help` | 查看完整快捷键与命令列表 |
| `/main`、`/threads`、`/resume <ID>` | 切换主对话与云端任务线程 |
| `/details`、`/allow`、`/deny` | 查看并响应待处理审批 |
| `/status`、`/models`、`/sync`、`/open` | 账号状态、模型列表、发送核对、在 Dia 打开网页 |
| `/notify on`、`/notify off`、`/notify test` | 开启、关闭或测试新回复提醒 |
| `Esc` / `Ctrl+C` | 关闭浮层 / 退出客户端 |

## 断线恢复、提醒与复制

辅助云连接断线后自动退避重连，重新取得当前凭据、完成初始化并恢复当前线程；心跳用于发现无响应的连接。主 Dot 的 HTTP 收发和房间订阅保持独立，辅助连接重连不会禁用文字对话，恢复后再补拉遗漏消息。中途断开的请求不会自动重发；主对话发送结果未知时，使用 `/sync` 核对。

后台收到新回复时，默认发送终端响铃和原生提醒信号；初始历史、翻看旧页、回复修订和重连重复事件不重复提醒。支持焦点报告的终端在当前窗口阅读时保持安静；不支持焦点报告时仍会发出提醒。实际声音与通知展示由终端设置决定。Rex 使用 [程序状态协议](https://www.superlogical.com/rex/docs/build/program-status)，其他终端发送 [OSC 9 提醒](https://iterm2.com/3.5/documentation-escape-codes.html)。`/notify test` 仅测试提醒，不会向 Dot 发送消息。

对话区始终不捕获鼠标，可直接拖选并按终端自己的复制快捷键，例如 macOS 的 `Cmd+C`。`Ctrl+C` 仍用于退出客户端。旧的鼠标配置和 `DOT_TUI_MOUSE` 不会重新开启对话区捕获。

在 Rex 启动时会验证当前窗格，并创建原生分屏：左侧对话占 2/3，右侧工作区占 1/3。右侧独立进程默认同时支持键盘和鼠标点击、滚轮。对话区按 `Ctrl+P` 或 `Tab` 聚焦右侧；右侧用 `Tab`/`Shift+Tab`、左右键或 `F1`–`F4` 切换标签，上下键选择，`Enter` 展开/收起详情，`r` 刷新。`Esc` 或 `Ctrl+P` 返回对话；在对话区按 `Ctrl+B` 开关右窗格，在右侧按 `q` 或 `Ctrl+C` 只关闭右窗格。退出对话会清理它自己创建的右窗格。

主对话窗格与右侧原生工作区窗格均已接入 [Rex Program Resume 协议（OSC 7577）](https://www.superlogical.com/rex/docs/build/program-resume)：当 Rex 服务器重启或重载时，两侧窗格都会自动恢复，主窗格会自动重新接管原右侧面板（不重复分屏），并保留当前线程与侧边栏标签。运行 `./install.sh` 检测到 Rex 时会自动写入 `~/.config/rex/init.lua` 并重载配置（如需跳过可设置 `OPENAI_DOT_SKIP_REX_CONFIG=1`）；通过 Homebrew 或源码安装时可直接执行 `openai-dot --setup-rex-resume` 自动配置（或用 `openai-dot --rex-resume-rule` 查看规则）。

其他终端使用键盘操作内嵌工作区；在 Rex 中也可通过 `--no-rex-panel` 选用此模式。全局鼠标切换已移除，只有独立 Rex 右窗格启用鼠标报告。

## 边界与参考

- 当前聚焦纯文本对话与只读工作区查看；文件上传、音视频消息与主 Dot 模型设置仍在浏览器中完成。
- 架构说明：[DESIGN.md](DESIGN.md) · 接口调研：[docs/protocol.md](docs/protocol.md)
