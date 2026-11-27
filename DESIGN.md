# terminal-openai-dot

The primary loop is reading a reply, writing the next message, and checking older conversation history. Preserve the verified main Dot transport, sender mapping, authorization and delivery safeguards.

## Direction

Follow the structure and visual preferences of the local OMP TUI configuration (`~/.omp/agent/config.yml`):

- **Theme**: `titanium` dark palette (`#00b4ff` electric blue accent, `#d4c090` titanium gold, `#e8ecf4` bright aluminum, `#9ca3b0` dim aluminum, `#3b424d` subtle gray rules, `#ffb347` warning amber, `#ff4757` alert red) plus `light` theme, with `colorBlindMode: true` by default (never relying on green-vs-red alone) and full `NO_COLOR` compliance.
- **Composer shape**: `claude` by default — full-width horizontal rules above and below the `❯ ` prompt, a right-docked status chip on the top rule (`top-rule-chip`), and a transparent bottom status line (`statusLine.transparent: true`). Alternative OMP shapes (`band`, `box`, `rule`, `borderless`) are switchable live via `/composer`.
- **Symbol preset**: `nerd` by default (powerline-thin separators and single-cell BMP Nerd Font status glyphs), with `unicode` and `ascii` presets via `/symbols` (and automatic `ascii` fallback on `TERM=dumb`).
- **Focused stream**: `hideThinkingBlock: true` and `hideToolActivity: true` by default (toggleable with `/thinking` / `Ctrl+T` and `/tools` / `Ctrl+O`), while errors and approvals are always visible.
- **Live feedback**: Animated Braille spinner and real streamed generation rate (`composer.tokenRate: true`) during active turns, plus OSC 9;4 terminal progress reporting (`terminal.showProgress: true`) cleared cleanly on ready and exit.

## Rendering & Input Engine

Following `omp` (`pi-tui`) and `codex cli` (`ratatui`), the live TUI runs on a dedicated differential ANSI engine in `src/tui/` instead of a React/Yoga layout loop:

- **Hardware cursor & OS IME anchoring**: Every frame computes the exact 1-based `(row, col)` inside the composer and positions the real terminal cursor (`CUP` + `\x1b[?25h`) at the end of the synchronized update so macOS Chinese/CJK IME preedit and candidate popups always anchor directly inside the input box from frame 1.
- **Differential line rendering + DEC 2026**: `ScreenRenderer` compares frames line-by-line and emits only modified rows wrapped in `\x1b[?2026h`…`\x1b[?2026l`, batched at 60fps (`16ms` coalescing) for tear-free, low-latency scrolling and streaming.
- **Modern terminal input**: `TerminalDriver` and `InputDecoder` enable Bracketed Paste (`\x1b[?2004h`), Kitty Keyboard Protocol (`\x1b[>1u`), and SGR 1006 mouse decoding only in the independent Rex workspace process, restoring every terminal mode cleanly on exit. The chat process never enables mouse reporting.

## Layout and density

- In Rex, verify `REX_BLOCK` through the official CLI and create a native right pane. The chat pane takes 2/3 and never captures the mouse; the workspace takes 1/3 and opts into keyboard and mouse input in its own process. The parent owns and cleans up only the pane it creates. `Ctrl+P` focuses the workspace; `Esc`/`Ctrl+P` returns; `Ctrl+B` toggles it. Do not render an additional workspace inside the chat pane.
- Outside Rex, or with `--no-rex-panel`, use the embedded layout below with keyboard interaction and native text selection. There is no global mouse capture preference.

- At 180×50 and wide terminals (`>= 104` columns), the main conversation stays within 100 columns on the left while a 32–44 column Titanium side panel docks on the right (`panel: auto`).
- At 80×24 and 60×24, the side panel stays hidden by default so chat prose and the composer keep full width; pressing `Ctrl+B` or running `/panel on` opens it as a clean full-width drawer (`Esc` or `Ctrl+B` returns to chat).
- The side panel displays read-only live Dot metadata across four `Tab`-switchable tabs (`All`, `Routines`, `Devices`, `Plugins`): Dot profile & last check-in, connected computers, active/paused automations, Slack/Phone channels, and installed plugins.
- Below the usable minimum (20 columns or required rows), show an explicit size requirement.

Each Dot message has its own author header and one trailing gap, including consecutive replies. This preserves the boundary between separate updates; streaming revisions retain the same message ID and header. Other adjacent rows may still share an author label. User messages carry a subtle left accent rail (`▎ `) with neutral prose; Dot replies render CJK-safe Markdown (headings, bold, lists, inline code, blockquotes, fenced code blocks, horizontal rules) using Titanium tokens.

## States

Connecting, ready, working, sending, sign-in required, disconnected, view only, and unconfirmed send remain distinguishable via both symbol and color tone on the composer top-rule chip and border.

Approvals render as an amber left-railed callout pinned above the composer, retaining the requested action, context, `/details` review requirement, and `/allow` / `/deny` / `/answer <JSON>` controls. Secret input masking and unknown-request safety remain intact.

## Runtime settings

TUI preferences persist to `.dot-tui.json` (gitignored) and can be inspected or adjusted live in both live and `--demo` modes:

- `/settings` — inspect current TUI configuration
- `/panel [on|off|auto|refresh|overview|routines|devices|plugins]` — toggle or inspect Dot's side panel (`Ctrl+B` / `Tab`)
- `/theme [titanium|light]` — switch color theme
- `/composer [claude|band|box|rule|borderless]` — switch composer geometry
- `/symbols [nerd|unicode|ascii]` — switch glyph preset
- `/statusline`, `/colorblind`, `/thinking`, `/tools`, `/rate` — toggle display options
