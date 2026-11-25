# Homebrowser

A real browser on your own computers that AI agents drive over **MCP**. The agent browses with
your IP address and your logins; you step in only when needed (logins, captchas, payments) and
you approve every sensitive action yourself.

Two parts in one repo:

- the **relay**, a public web app on a VPS (for example with Coolify): MCP server, OAuth 2.1,
  passkeys, approvals, live view;
- a **daemon** on each of your machines, running native (the default) or in Docker. It dials out
  to the relay, so no inbound port is opened.

```
 Claude (web, desktop, mobile, Code) or any MCP client
        │  MCP (Streamable HTTP) + OAuth 2.1
        ▼
 ┌──────────────────── VPS ──────────────────────┐
 │  relay: SvelteKit + WebSocket hub             │  public, HTTPS
 │  · MCP server, OAuth, passkeys                │
 │  · approvals, handoffs, activity log          │
 │  · live view (website + MCP App panel)        │
 └───────────────▲───────────────────────────────┘
                 │  outbound WSS from each machine (token); no inbound port
 ┌───────────────┴──────── each machine ─────────┐
 │  daemon: Node 24 + patchright, native/Docker  │
 │  · Google Chrome, headful (Xvfb on Linux),    │
 │    persistent profile (cookies and logins)    │
 │  · guard for sensitive actions, secret        │
 │    redaction                                  │
 │  · CDP screencast + real input                │
 └───────────────────────────────────────────────┘
```

## Platforms

- **Native daemon**: Linux (arm64, amd64) and macOS. Needs Node 24+, pnpm, Google Chrome or
  Chromium, and Xvfb on Linux.
- **Docker daemon**: Linux arm64 and amd64.
- **Relay**: any host that runs Docker behind an HTTPS reverse proxy.

## Features

- **Several machines per account.** Each machine has its own daemon token, shown once. An MCP
  client starts on the machine chosen at OAuth consent; `machine_list` lists machines and
  `machine_switch` changes the active one.
- **14 browser tools**: `browser_navigate`, `browser_snapshot` (the page view: only what is
  rendered on screen, as short markdown with refs like `[button "Search" e12]`), `browser_click`,
  `browser_type`, `browser_select`, `browser_press`, `browser_scroll`, `browser_wait`,
  `browser_read` (the next screens of a long page, or a search through it), `browser_screenshot`,
  `browser_inspect` (an element's attributes and checked Playwright locators, to write plugins),
  `browser_tabs`, `browser_handoff`, `browser_approval`, `browser_live`. Every action returns the
  updated view. Tabs left idle for 30 minutes are closed (at most 8 open).
- **Plugins**: saved scripts that do a whole task on a site (read a feed, search, extract a list)
  and return JSON, instead of the model reading pages step by step. Agents write them with the
  Playwright API they already know (`page.getByRole(…).click()`,
  `page.waitForResponse('**/api/*').json()`), try them with `script_run`, save them with
  `plugin_save` (JSON Schema input and output), find and run them with `plugin_search` /
  `plugin_run`. Scripts run in a sandbox next to the relay; the daemon runs each call through
  the guard and the redaction, in a tab of its own, only on the declared hosts. You review,
  activate, edit and delete versions under _Plugins_. A plugin can also declare a **view**
  (standard blocks bound to its output, checked against the output schema), and `plugin_show`
  then shows the result as cards in the chat (MCP App); `plugin_present` shows, once, the
  results the agent gathered and filtered over several runs. See
  [architecture §10](docs/architecture.md#10-plugins-scripts-in-a-sandbox-operations-in-the-daemon).
- **The guard decides, not the model** (`daemon/src/guard.ts`). Clicks that pay, buy, book or
  place an order, buttons with an amount, and anything inside payment-provider domains or iframes
  are held in the daemon until you approve. The agent cannot type passwords, card numbers or
  one-time codes at all; it must ask you for a handoff.
- **Approve where it suits you**: in the card inside the chat (MCP App) or on the relay website
  (passkey). Approval runs exactly the held action, once, and the daemon refuses it if the page
  has changed meanwhile.
- **Live view** over CDP screencast: mouse (drag, double click), wheel, full keyboard, paste,
  touch (tap, swipe, long press) and the phone keyboard. Input reaches Chrome as trusted user
  input, and the agent pauses while you use it. A touch-friendly toolbar adds the keyboard,
  paste, view zoom (also by pinching), "Fit the page to my screen", full screen, the page zoom of
  the machine's browser and the keys phones lack (Esc, Tab, Enter, arrows). Fit and page zoom
  last while someone watches and come back after a reconnect.
- **Agent view** (a toggle in the live view's toolbar, relay site only): the page view the agent
  gets for the tab, in its exact text, with its size (characters, estimated tokens, chunk), and
  the last view the daemon actually sent the agent. Refs act through the agent's own path (click,
  type, choose, toggle; the guard applies, approvals right there), reading controls (next chunk,
  find) keep their own position, hovering a ref outlines it on the live view, and Inspect finds
  the line of what you tap (or says the agent cannot act on it).
- **Secrets never reach the model**: password, card and one-time-code values are never shown in
  page views, redacted from all page text and masked in screenshots.
- **The profile stays on your machine**, with Chrome set to save no passwords or cards, no sync
  and no downloads.
- **Public landing page** at `/` for signed-out visitors, with `robots.txt`, `sitemap.xml` and
  `llms.txt`; app, auth and API pages are not indexed.

## Quick start

1. **Deploy the relay** from this repo with `compose.relay.yml` (Coolify generates the HTTPS
   domain and the secrets). See [docs/deploy.md](docs/deploy.md).
2. Open `https://<relay>/setup`, paste the **owner key** (`SETUP_TOKEN`) and add a **passkey**.
3. In the relay, **Machines → Add machine**, then copy the `.env` lines with the token (shown
   once).
4. On the machine:

   ```bash
   git clone <repo> homebrowser && cd homebrowser && pnpm install
   cp daemon/.env.example daemon/.env   # paste the lines from step 3
   pnpm daemon:install
   ```

   With `DAEMON_MODE=native` (default) this installs a systemd user service on Linux or a
   LaunchAgent on macOS. With `DAEMON_MODE=docker` it starts `compose.daemon.yml`. To update
   later: `git pull && pnpm install && pnpm daemon:install` (it restarts the daemon); _Machines_
   and `machine_list` show whether each daemon runs the same commit as the relay.

5. **Connect a client**: in Claude, Settings → Connectors → Add custom connector →
   `https://<relay>/mcp`. In Claude Code:
   `claude mcp add --transport http homebrowser https://<relay>/mcp`.
6. Ask: _"Open my browser and find the cheapest flight from Paris to Rome next Friday."_

## Repository

| Folder      | Contents                                                                                                       |
| ----------- | -------------------------------------------------------------------------------------------------------------- |
| `relay/`    | SvelteKit, Better Auth (MCP OAuth, passkeys), Drizzle/libSQL, WebSocket hub (`server.js`), MCP App panel       |
| `daemon/`   | Node 24, patchright, Chrome; guard, secret redaction, screencast; `scripts/service.ts` installs the service    |
| `protocol/` | Shared relay–daemon wire types and frame encoding                                                              |
| `docs/`     | [Architecture and decisions](docs/architecture.md), [deployment](docs/deploy.md), [security](docs/security.md) |

## Development

```bash
pnpm install
cp relay/.env.example relay/.env      # fill in the secrets
pnpm --filter relay db:migrate
pnpm dev:relay                        # http://localhost:5173
cp daemon/.env.example daemon/.env    # RELAY_URL=http://localhost:5173 + a machine token
pnpm dev:daemon                       # needs Chrome or Chromium, and Xvfb on Linux
```

Checks: `pnpm check`, `pnpm lint`, `pnpm test`.

End-to-end smoke test, against a running relay:

```bash
RELAY=http://localhost:5173 SETUP_TOKEN=<owner key> node daemon/scripts/smoke.ts
```

It signs in as the owner, creates two machines ("Home" and "Office"), starts a native daemon for
"Home", and authorizes like an MCP client (dynamic client registration + PKCE). It then calls
every tool, switches machines, and checks the guard, approvals from the website and from the
chat, a handoff with real input through the live view, and that a password typed by the owner
never reaches the agent. Set `HOST_DIR` to a build of `relay/scripts/app-host` to also test the
chat panel (MCP App).

Page view audit, for work on `daemon/src/view.ts`: opens pages in a local Chromium, takes the
agent's page view and writes an HTML report (screenshot with each ref labelled, the view beside
it, clickable elements without a ref, hidden refs, repeats, sizes, a table about each ref) to a
temporary directory or `--out`, never into the repository:

```bash
node daemon/scripts/view-audit.ts [--out DIR] [--browser PATH] [--headed] URL… | urls.json
```

Plugins in development need the script runner (Deno 2) from Toolkien's `runner/` folder:

```bash
cd ../toolkien/runner && deno task cache
RUNNER_SHARED_SECRET=<32+ chars> RUNNER_HOST=127.0.0.1 deno task start   # port 8787
```

then `RUNNER_URL=http://127.0.0.1:8787` and the same `RUNNER_SHARED_SECRET` in `relay/.env`. With
a runner, the smoke test also writes, saves and runs a plugin, and checks that a script clicking
"Pay" pauses for the owner and resumes after the approval.
