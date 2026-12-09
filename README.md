# terminal-openai-dot

English | [简体中文](README.zh-CN.md)

A lightweight terminal client (`openai-dot`) for OpenAI Dot cloud conversations. It reuses your local `codex app-server` ChatGPT login so you can chat, read rendered Markdown, and view your Dot workspace panel directly in the terminal without a browser.

![Rex native split — offline demo with synthetic data](docs/screenshots/rex-native.png)

## Highlights

- **Direct Cloud Chat**: connects to your Dot main conversation over WebSocket with automatic cursor catch-up, idempotent sends, and `/sync` verification.
- **Native-Feel TUI**: differential ANSI rendering with IME cursor anchoring and native text selection. Rex opens real 2:1 chat/workspace panes; mouse input stays in the workspace pane.
- **Full Markdown**: renders headings, aligned GFM tables (CJK-aware), clickable OSC 8 links, checklists, blockquotes, and syntax-highlighted code blocks.
- **Dot Workspace Panel**: opens in split view on wide terminals and slides open/closed with `Ctrl+B` to inspect Computers, Routines, Channels, and Plugins.
- **Clean Overlays**: `/settings`, `/help`, `/status`, and `/threads` open as dismissible floating panels instead of cluttering chat history.

## Install

Requires macOS or Linux, **Node.js >= 22**, and the official **`codex` CLI** for ChatGPT authentication.

### Install Script (`curl`)

```sh
curl -fsSL https://raw.githubusercontent.com/HanryYu/terminal-openai-dot/main/install.sh | bash
```

Or run directly from a local clone:

```sh
./install.sh
```

Uninstall (removes `~/.local/bin/openai-dot`, `~/.local/share/terminal-openai-dot`, resume state, and the managed Rex rule):

```sh
curl -fsSL https://raw.githubusercontent.com/HanryYu/terminal-openai-dot/main/uninstall.sh | bash
```

### Homebrew

```sh
git clone https://github.com/HanryYu/terminal-openai-dot.git
cd terminal-openai-dot
brew install --HEAD ./Formula/openai-dot.rb
openai-dot --setup-rex-resume
```

Uninstall with Homebrew:

```sh
openai-dot --remove-rex-resume
brew uninstall openai-dot
```

### From Source

```sh
git clone https://github.com/HanryYu/terminal-openai-dot.git
cd terminal-openai-dot
npm install
npm link
```

## Account & Dot Setup

`openai-dot` reuses your existing local `codex` CLI ChatGPT login through `codex app-server`. Access tokens stay strictly in memory and refresh automatically before expiration without touching browser cookies or storing credentials on disk.

### Sign In

If you are not signed in yet, launch `openai-dot` and run:

```text
/login          # Browser sign-in
/open           # Open the login link or bound Dot in Dia
/login device   # Device-code sign-in for headless machines
```

Restart `openai-dot` after sign-in completes.

### Bind a Target Dot (Optional)

By default, `openai-dot` opens your primary Dot automatically. To pin a specific Dot, create `.dot-target.json` in the project directory (ignored by git):

```json
{
  "url": "https://chatgpt.com/dots/YOUR_FULL_DOT_ID"
}
```

Or pass it on launch:

```sh
openai-dot --dot 'https://chatgpt.com/dots/YOUR_FULL_DOT_ID'
```

## Shortcuts & Commands

| Shortcut / Command | Action |
| :--- | :--- |
| `Enter` / `Alt+Enter` | Send message / insert newline |
| `Ctrl+B` | Toggle right Dot workspace panel |
| `Ctrl+P` / `Tab` | Switch pane focus / cycle panel tabs |
| Drag + terminal copy shortcut | Native text selection and copy in chat |
| `PgUp` / `PgDn` / `End` | Scroll / jump to latest |
| `F1`–`F4`, arrows, `Enter`, `r` | Rex workspace tabs, selection, details, refresh |
| `/settings` | Interactive theme, composer shape, symbols, and panel settings |
| `/help` | Full shortcut and command reference |
| `/main`, `/threads`, `/resume <id>` | Switch between main Dot chat and cloud threads |
| `/details`, `/allow`, `/deny` | Inspect and answer pending approvals |
| `/status`, `/models`, `/sync`, `/open` | Account status, model list, send sync, open in Dia |
| `/notify on`, `/notify off`, `/notify test` | Enable, disable, or test new reply alerts |
| `Esc` / `Ctrl+C` | Close overlay / exit client |

## Connection Recovery, Alerts & Copy

The hosted connection reconnects with capped backoff, obtains current credentials, and restores the current thread after initialization. Heartbeats detect silent disconnects. Main Dot messaging uses separate HTTP and room-event connections and stays available when the auxiliary hosted socket reconnects. Requests interrupted by a disconnect are never automatically resent; `/sync` verifies an unconfirmed main-conversation send.

New visible replies trigger a terminal bell and a native terminal alert in the background. Initial history, older pages, revisions and replayed events do not repeat alerts. Focus reporting suppresses alerts while you are reading; terminals without focus reports still receive alerts. Notification presentation and sound depend on terminal settings. Rex uses its [program status protocol](https://www.superlogical.com/rex/docs/build/program-status); other terminals receive [OSC 9 notifications](https://iterm2.com/3.5/documentation-escape-codes.html). `/notify test` tests the signal without sending a Dot message.

Chat never captures mouse input: drag to select and use your terminal's normal copy shortcut, such as `Cmd+C` on macOS. `Ctrl+C` still exits the client. Previous mouse settings and `DOT_TUI_MOUSE` do not enable capture in chat.

In Rex, startup validates the current pane and opens a native split: chat on the left takes 2/3, workspace on the right takes 1/3. The workspace runs in its own process and supports both keyboard and mouse input. `Ctrl+P` or `Tab` in chat focuses the workspace; there, `Tab`/`Shift+Tab`, arrows or `F1`–`F4` switch tabs, `↑`/`↓` select items, `Enter` toggles details, and `r` refreshes. `Esc` or `Ctrl+P` returns to chat. `Ctrl+B` in chat toggles the right pane; `q` or `Ctrl+C` inside the workspace closes only that pane. Exiting chat closes only the workspace pane it created.

Both the chat pane and the native right workspace pane report [Rex Program Resume (OSC 7577)](https://www.superlogical.com/rex/docs/build/program-resume) so a Rex server restart automatically restores both panes, reattaches panel ownership without duplicating splits, and keeps your active thread and panel tab. `./install.sh` automatically configures `~/.config/rex/init.lua` and reloads Rex when Rex is installed (set `OPENAI_DOT_SKIP_REX_CONFIG=1` to skip); for Homebrew or manual installs, run `openai-dot --setup-rex-resume` (or inspect the rule with `openai-dot --rex-resume-rule`).

Other terminals use the embedded workspace with keyboard interaction. `--no-rex-panel` selects that mode in Rex too. The global mouse toggle has been removed; only the independent Rex workspace enables mouse reporting.

## Scope & Docs

- Focused on text conversations and read-only workspace inspection. File uploads, media messages, and main Dot model settings stay in the browser.
- Architecture notes: [DESIGN.md](DESIGN.md) · Protocol notes: [docs/protocol.md](docs/protocol.md)
