# Transport and authentication

This is an independent, experimental client for Dot. It uses compatibility
endpoints observed in the web client and the official local Codex app-server;
these are not a stable public Dot API.

## Authentication

The client starts its own `codex app-server` process. It never attaches to the
ChatGPT desktop process. Account routing must resolve to HTTPS `chatgpt.com`.
The existing managed ChatGPT login supplies access credentials in memory; the
TUI does not export browser cookies or persist credentials in project files.

For a token with a known expiry, refresh is delegated to the official
`account/read` managed-auth flow near expiry. Concurrent requests share the
same credential acquisition. Initial sign-in uses the app-server browser or
device-code flow; restart the TUI when sign-in completes.

## Main conversation

The complete Dot identifier is preserved, including any opaque suffix. Dot
discovery binds the main thread and messaging room to that target. Message
history is read from the room service with cursor pagination.

Room `role: user` messages can come from either the person or the Dot service
account. Sender classification verifies the current user and the room's Dot
member instead of treating that field as a human/assistant distinction.
Assistant groups expose visible final/commentary text only. Hidden content,
analysis and tool parameters are not rendered as conversation text.

Text sends use the authenticated room endpoint directly, without browser
automation. Each send uses one request ID and the same idempotency key. A
successful response is checked against the sender, text and server message ID.
An uncertain outcome locks the sender until a read-only history reconciliation;
mutations are never automatically replayed.

Room notifications use an independently authenticated, host-validated WebSocket.
Cursor catch-up and periodic history reconciliation recover missed messages.
The auxiliary hosted app-server socket reconnects separately, reinitializes and
restores the active thread without changing its settings.

## Terminal and Rex

The chat terminal never captures the mouse. In Rex, the official `rex` CLI
validates the parent pane and creates a dedicated workspace process on the
right. A native layout API sets the chat/workspace ratio to 2:1. Only the
workspace pane opts into mouse reporting. Closing the parent cleans up the pane
it created; other panes are left alone.

Outside Rex, the workspace uses the embedded keyboard interface. New-message
alerts exclude initial history, older pages and repeated message IDs. They use
terminal focus reporting, a bell, and the terminal's notification/status protocol.

## Validation

```sh
npm ci
npm run typecheck
npm test
python3 scripts/check-tui-lifecycle.py
```

The test suite covers sender identity, hidden-content filtering, duplicate
events, cursor catch-up, reconnect initialization, uncertain sends, terminal
restoration and pane ownership. The PTY lifecycle check uses offline demo data
and disables native Rex splitting.

`scripts/check-cloud-reconnect.ts` is an optional read-only check against the
configured Dot. It terminates only its own hosted socket and verifies recovery;
it does not send a message. Local investigation outputs and account-specific
configuration remain ignored by Git.
