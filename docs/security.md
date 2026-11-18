# Security: threat model

## Threats and defenses

| Threat                                   | Defense                                                                                                                                                                                                                                                           |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Someone reaches your network             | Machines listen on no port. The daemon only opens an outbound WSS connection to the relay.                                                                                                                                                                        |
| Someone impersonates a daemon            | Per-machine token (`hb_` + 32 random bytes), stored only as a SHA-256 hash, shown once, regenerable (the old daemon is disconnected). Connections with a wrong token are rejected before the WebSocket handshake. Every connection is logged in the activity log. |
| An agent moves between machines          | `machine_switch` is an ordinary tool call: you confirm it in the client (or an MCP gateway in front of it). It only reaches machines on your account, and every switch is logged. On every machine, payments and secrets stay under the guard.                    |
| Someone uses your browser over MCP       | OAuth 2.1 (Better Auth): dynamic client registration, mandatory PKCE S256, 15-minute tokens bound to the `/mcp` resource, explicit consent, a single account (passkey or owner key). Clients can be disconnected immediately.                                     |
| Someone watches or drives the live view  | The WebSocket opens only with a **one-time grant valid for 2 minutes** (hash kept in memory), separate from OAuth and cookies. The website requests it (passkey session), or the chat panel does through an app-only tool with the user's OAuth token.            |
| The model pays, buys or sends on its own | The **guard in the daemon** stops the action and holds it; only the human releases it (chat card or website). The model has no approval tool. The approved action is exactly the held one, run once, on the same page.                                            |
| The model sees passwords or card numbers | It cannot type them (blocked, it must ask for a handoff). When you type them, their values are **redacted** from snapshots and page text and **masked** in screenshots, including inside payment-provider iframes.                                                |
| Prompt injection from web pages          | Page text is framed as untrusted data in tool results and server instructions. The real defense is structural: an agent persuaded by a page still cannot pay, send or type secrets without you. Hosts can be blocked with `BLOCKED_HOSTS`.                        |
| A plugin or script misbehaves            | Scripts run in the runner's sandbox (no network, files or env) and reach the browser only one Playwright call at a time. The daemon checks each call: actions go through the guard (approvals as usual), reads are redacted, navigation stays on the declared hosts, recorded JSON responses carry no headers and never come from sign-in or token endpoints. There is no evaluate, request or cookie access. |
| The relay is compromised                 | The relay has no route into your network; it can only ask the daemon for browser actions, which the daemon's guard still filters and the relay does not control. The profile holds no saved passwords.                                                            |
| The profile is stolen                    | The profile contains session cookies, so treat it as a secret. It stays on the machine (user data folder or Docker volume), with no saved passwords or cards (profile preferences; in Docker also managed Chrome policies).                                       |
| The native daemon reads your files       | Chrome runs as your user and can read your files; downloads are cancelled. To isolate it, use a dedicated user or Docker (see [deploy](deploy.md#native-default)).                                                                                                |

## `APPROVALS_IN_CHAT`: when to set it to `false`

With `true` (the default) you can approve from the card in the chat panel. The panel gets its
grant by calling an **app-only** tool, which MCP Apps hosts hide from the model. A client that
ignores the `app` visibility, or an agent with a shell, could call that tool, open the viewer
WebSocket and approve on its own. If you use clients you do not trust on this point, set
`APPROVALS_IN_CHAT=false`: approvals then happen only on the relay website with a passkey, and the
chat panel shows a "Review on the relay site" button.

## Known limits

- The guard is heuristic (words, amounts, payment hosts, field types). It is tuned to ask too
  often rather than too rarely, and can be extended in the daemon's `.env` (`GUARD_CONFIRM_WORDS`,
  `GUARD_PAYMENT_HOSTS`, `BLOCKED_HOSTS`). A site with an "OK" button that pays without saying so
  is not recognized: for sites where you buy often, add words or hosts.
- Secret redaction recognizes passwords, standard card and one-time-code fields (by type,
  `autocomplete` or name), and everything inside known payment-provider iframes. A home-made card
  field with no hint in the markup is caught by neither the guard nor the redaction. That is why
  you always enter payment details yourself, in a handoff, and the agent only asks you to.
- The screencast is readable by the relay: TLS covers the hops to and from the relay, not the
  relay itself. Whoever controls the VPS can see the pages while you watch them.
