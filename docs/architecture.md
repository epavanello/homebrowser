# Architecture and decisions

The design choices behind Homebrowser, and the alternatives that were considered.

## 1. Relay ↔ daemon channel: outbound WebSocket, not Tailscale

**Choice**: the daemon opens a WSS connection to `wss://<relay>/daemon` with
`Authorization: Bearer <machine token>` and keeps it open (ping every 20 s, reconnect with
backoff). The token (`hb_…`, 32 random bytes) is stored only as a SHA-256 hash and tells the
relay which machine is connecting.

**Why not Tailscale** (it remains possible, see below):

- On Coolify, a container with Tailscale needs `NET_ADMIN` and `/dev/net/tun`, or userspace mode
  with a SOCKS proxy, plus an auth key to rotate and ACLs to maintain. That is three extra pieces
  for what WSS already gives: an encrypted channel, opened from your side, with no open port.
- With WSS the relay has **no** route into your network. Even a compromised relay can only speak
  the daemon protocol, which exposes browser actions, not a network. With Tailscale the relay
  would be a node on your tailnet.
- One secret per machine (`DAEMON_TOKEN`), created in the UI and regenerable.
- The screencast goes through the relay anyway, because that is where viewers connect, so latency
  is the same.

**When Tailscale is the better fit**: if you want to reach the machine for other purposes too, or
want a viewer that connects directly to the machine on the LAN. The protocol would not change: the
relay would dial `ws://<machine>:<port>` instead of accepting the connection.

## 2. Browser: real Google Chrome + patchright, headful on Xvfb

- **Google Chrome stable** (available for Linux arm64 too): the most common fingerprint (codecs,
  "Google Chrome" brand, Widevine). Falls back to Chromium where Chrome is not installed.
- **patchright**, a Playwright fork that removes automation signals (no `Runtime.enable`, no
  `navigator.webdriver`, evaluation in isolated worlds). Used with `launchPersistentContext`
  (persistent profile) and `viewport: null`, so the window _is_ the viewport and there is no
  inconsistent emulation. On Xvfb it runs with `--kiosk`.
- **Agent page views** (`daemon/src/view.ts` in the page, `daemon/src/views.ts` in the daemon):
  only what is actually rendered on screen, as short pseudo-markdown with refs on interactive
  elements: `[Link → host/path e12]`, `[button "Search" e5]`, `[textbox "From" = "Milano" e7
required]`, `[slider "Price" = 20 min=0 max=143 e8]`, `(x) Radio`, `[x] Checkbox`, `f1e3`
  inside iframes. **Generic web patterns only, simplicity over precision**: visibility from CSS
  and layout (display, visibility, opacity, content-visibility, boxes of at least 2 px, clipping,
  off-page; aria-hidden is not invisibility: a value drawn in pieces for the eye next to its 1px
  screen-reader copy reads from the copy; struck-through text reads `~~559,00 €~~`), what things
  are and are called from standard HTML and ARIA (states like checked, selected, expanded,
  current, required, invalid come from native or ARIA state only, never from classes or
  styles), and clickable elements without a role (onclick, tabindex, the outermost pointer
  cursor, card-sized, named by their text). No site, framework, class or tag name is special:
  what one site needs belongs in a plugin, and the agent copes with the rest. A modal
  (aria-modal, a modal `<dialog>`, a fixed overlay over the middle of the screen) comes first;
  lines come screen by screen, each block (a card, a comment) on the screen of its top, so a
  right column on the first screen is before the fold and a card crossing the fold is not torn;
  fixed bars and stuck sticky panels are shown in the first chunk only, and only what of them is
  on screen and not covered (top bars first, bottom bars just before the fold). Actions and
  navigations settle first (the DOM quiet for 500 ms, at most 3 s, 4 s after a navigation), so
  late content such as cookie banners is in the view; a click that cannot happen says what covers
  its target. `browser_screenshot({ marks: true })` labels each ref of the latest view on the
  image (drawn in a closed shadow root from the isolated world, removed right after).
  `browser_inspect({ ref })` describes one element for writing plugins (`daemon/src/inspect.ts`:
  attributes, stable classes, box, what covers it, and Playwright locators checked on the live
  page with their match count). `daemon/scripts/view-audit.ts` reports on all this for
  developers. **Why not the accessibility snapshot**
  (`page.ariaSnapshot({ mode: 'ai' })`, the official Playwright MCP format): on a search results
  page it was 30–46k characters, mostly tracking URLs and wrapper nodes, and got truncated; the
  page view of the same page is about 4.5k. **Why not innerText**: compact, but nothing to act on,
  so models guessed URLs. The extractor runs in patchright's isolated world; refs live in a state
  object of that world, reached through a handle the daemon holds, so the DOM is never marked. A
  ref keeps its number for the life of the document and numbers continue across documents, so a
  ref from a page the tab has left is stale instead of naming another element.
- **Incremental reading**: every action returns the first ~4 screens from the scroll position
  (at most ~8,000 characters) and says what is left; `browser_read({ page })` scrolls the real
  page to the next chunk (lazy and infinite lists load, as for a person) and `browser_read({ find
})` searches the whole view. Tabs idle for 30 minutes are closed at the next request, and at
  most 8 stay open; never the active tab, a tab with a pending approval or a running script's.
- **Camoufox**: rejected as the default because it is Firefox (Juggler protocol, no CDP, so no
  `Page.startScreencast` and no `Input.dispatch*`), and the live view is central to the project.
- **Lightpanda**: not included. Page views already cover fast reads on the same browser,
  keeping cookies and IP. A second engine would double the attack surface for a small gain. It
  can be added later as a separate tool.
- **Managed Chrome policies** (`daemon/docker/chrome-policy.json`): no saved passwords or cards,
  no sync, no downloads. DevTools cannot be disabled (`DeveloperToolsAvailability`): that also
  blocks the daemon's CDP channel.

## 3. Live view: CDP screencast → WebSocket → canvas

- `Page.startScreencast` (JPEG, only when the page repaints), **only while someone is watching**.
- Two levels of flow control: the daemon sends `screencastFrameAck` only once its socket to the
  relay has drained (a slow network means fewer frames per second, not a queue), and the relay
  drops frames for a viewer that cannot keep up (the next frame resyncs it).
- Input: coordinates normalized to 0..1 on the frame (the canvas letterboxes with
  `object-fit: contain`). `Input.dispatchMouseEvent` with press, release and the `buttons` mask
  (drags, sliders, press-and-hold captchas), wheel, `Input.dispatchKeyEvent` with real `code`
  and `keyCode`, and `Input.insertText` for paste, IME and mobile keyboards (a hidden field with a
  sentinel, so Android Backspace works too).
- **Browser chrome**: each tab reports `loading` (CDP `Page.frameStartedLoading` /
  `frameStoppedLoading` on the main frame, so the bar shows from the click, before anything
  commits) and `canGoBack` / `canGoForward` (`Page.getNavigationHistory`), so back and forward
  are disabled without history and reload becomes stop while loading. While the mouse moves,
  the daemon looks up the link under the pointer (throttled, isolated world) and sends its URL
  (`{ t: 'link' }`, never logged) for the status bubble at the bottom left. The address bar
  opens what looks like a URL and searches Google otherwise (`relay/src/lib/live/address.ts`).
- **Agent view** (debug panel, relay site only, closed by default): the owner sees the page view
  the agent gets for the live view's tab and operates through it. It travels on the same viewer
  socket (`{ type: 'debug', id, request }`, answered by id) to the daemon's `debug.*` methods
  (feature `debug` in `hello`; an older daemon gets "update the daemon"), rate limited per viewer
  in the relay and coalesced in the daemon. **No side effects on the agent**: page views keep a
  reading position per reader (`agent`, `debug`), so the panel's reads, its next chunk and find
  never move the agent's; refs are shared and only ever added (a view taken for either keeps
  every ref valid), and one extraction or ref lookup runs at a time per tab, so a view computed
  while an action resolves its ref cannot replace the state under it. Reads touch and close no
  tab and are not human control (only those that scroll: a later chunk, revealing an element).
  The last view returned to the agent is kept per tab in daemon memory ("Last sent to agent"),
  never persisted or logged. **Actions** (click, type, select by ref) go through `Agent.act`:
  ref resolution, the guard, settle; passwords and card data stay refused. They count as the
  owner's: the agent pauses as for live-view input and Activity records them under "Agent view"
  with the ref and host only. A `confirm` verdict becomes an approval like the agent's, shown in
  the panel and decided with the viewer's existing approval message; nothing here is reachable
  from an MCP tool. **Text ↔ screen**: `debug.box` returns a ref's box normalised to the
  viewport (scrolled into view only on request) and the viewer draws it over the letterboxed
  canvas; `debug.inspect` maps a tap (never forwarded to the page) to the element there and its
  nearest ancestor with a ref, through iframes the view includes.
- **Alternative considered: WebRTC (neko-style) on Xvfb.** Smoother video for continuous
  animation, but many target machines have no hardware H.264 encoder, and software VP8 at 720p
  takes CPU the browser needs. The CDP screencast costs almost nothing while the page is still.
  WebRTC could be added later as a second mode without changing the rest.

## 4. Approvals: the guard in the daemon, the decision with the human

- The guard (`daemon/src/guard.ts`, tested) runs **in the daemon**, where the page facts are:
  label, field type, form, frame host. Verdicts: `allow`, `confirm`, `block`.
- `confirm`: the action is **held in the daemon** under a random `pendingId`. The relay receives
  only the review (summary, reasons, screenshot with the target highlighted). Only
  `confirm(pendingId)` runs it, once, and only if the URL has not changed. The relay cannot alter
  it and the model has no tool to approve.
- Approval channels: the card in the chat (MCP App) and the relay website (passkey). With
  `APPROVALS_IN_CHAT=false` approvals happen only on the website (see
  [security](security.md#approvals_in_chat-when-to-set-it-to-false) for why).
- The guard errs on the side of asking: an extra confirmation costs a tap, an unwanted purchase
  costs money. Extra words and hosts can be set in the daemon's `.env`.

## 5. UI inside the chat: MCP Apps

- Resource `ui://homebrowser/live.html` (`text/html;profile=mcp-app`): a single HTML file built
  by `relay/vite.app.config.ts` from the same Svelte component as the `/live` page.
- Tools with UI: `browser_live`, `browser_handoff`, `browser_approval`. Ordinary actions have
  **no** UI; otherwise every click would open an iframe in the chat.
- The panel gets its one-time token by calling the **app-only** tool `live_session`
  (`_meta.ui.visibility: ["app"]`), so the token never appears in text the model reads. The CSP
  declares `connectDomains` for the WSS connection to the relay.
- Fallback for clients without MCP Apps: each result points to `https://<relay>/live` or
  `/approvals/<id>`. Both require login with a passkey, so the link alone grants nothing.

## 6. Several machines per account

- A `machine` table per user (name, slug, token hash) and `mcp_active_machine`, which maps
  (user, OAuth client) to a machine. Each MCP client has its own active machine.
- OAuth consent asks which machine the client starts on. `machine_list` shows the machines with
  their status and code version (the daemon's commit next to the relay's, see
  [deploy](deploy.md#versions)); `machine_switch` changes the active one. **The tool call
  itself is the confirmation**: the client (or an MCP gateway in front of it) asks the user
  before running it. There is no second approval and no elicitation. Every switch is logged.
- Every tool result starts with `Machine: <name> (<slug>)`, so the agent always knows which
  browser it is driving. Approvals, handoffs, the live view and human control are per machine.
- Payment and purchase approvals do not depend on the client: the daemon's guard decides and you
  confirm (chat card or website), even if the client auto-approves tool calls.

## 7. Native or Docker daemon (`DAEMON_MODE`)

`DAEMON_MODE=native` (default) or `docker` in `daemon/.env`; `pnpm daemon:install` does the
right thing for either. Both modes read the same `.env`.

- **Native**: `pnpm daemon:install` writes a systemd user service (Linux) or a LaunchAgent
  (macOS) that runs `node src/main.ts` with `daemon/.env`. It uses the installed Chrome, needs no
  1.2 GB image, and starts in seconds. On Linux the browser runs on a private Xvfb (`:99` or the
  first free display); on macOS it is a normal window.
- **Trade-off**: the browser runs as your user and can read your files. The profile protections
  (no saved passwords or cards, no downloads) apply to the **dedicated profile**
  (`~/.local/share/homebrowser/profile`), not as system policies, which would also affect your
  personal Chrome. For more isolation, use a dedicated user (see [deploy](deploy.md)) or Docker.
- **Docker**: stronger isolation, an image with Chrome and fonts, managed Chrome policies.
  Published from `main` (`ghcr.io/epavanello/homebrowser-daemon`, amd64 and arm64), so a machine
  needs only Docker; a checkout can still build it (`DAEMON_BUILD=true`).

## 8. Deployment shape and storage

- `compose.relay.yml` works on Coolify, using its magic variables (`SERVICE_URL_*` for the domain
  and HTTPS, `SERVICE_PASSWORD_*` and `SERVICE_BASE64_*` for generated secrets), and with plain
  `docker compose` and a `.env` file.
- The daemon: `pnpm daemon:install` (native), `compose.daemon.yml` or a plain `docker run` of the
  published image (Docker: no port, a volume for the profile, `shm_size: 1gb`).
- Database: SQLite (libSQL) on a volume rather than a hosted database: one owner and a few
  invited people, no external service. Migrations run at startup. A remote `DATABASE_URL=libsql://…` still works.

## 9. Identity: an owner, and people they invite

- Better Auth with its `mcp()` plugin as the OAuth 2.1 server for connectors: dynamic client
  registration, PKCE S256, tokens bound to the `/mcp` resource, rotating refresh tokens with reuse
  detection.
- **The owner** is the first account, created at `/setup` with the owner key (`SETUP_TOKEN`),
  then passkeys. It is the admin (`user.role`); the owner key remains its recovery method. No
  email setup. A relay nobody else joins works exactly as a single-user one.
- **Invited people** (members): nobody signs up on their own. Under _Users_ the admin creates an
  invitation, a single-use link valid 7 days (only its hash is stored, it is shown once). Opening
  it creates a member account and asks for a passkey. A member who lost their passkey gets a
  sign-in link (single use, 24 hours) from the admin. Both are redeemed server side with the
  email-OTP plugin, like the owner key; a member's address is made up and never shown. Better
  Auth's user-creation hook refuses any account that is neither the first one nor an invitation
  being redeemed (`#lib/server/signups.ts`).
- **Isolation**: everything is per account. Machines, plugins, activity, connected clients and
  staged files carry the user id; approvals and handoffs go through the machine, and every query
  checks the owner. The admin sees members' names and machine counts, never their machines,
  pages or activity. Removing a member deletes their data (database cascade) and disconnects
  their daemons; their sessions and MCP clients stop at the next request.
- **Fair use**: one account runs at most 2 plugin scripts at a time (the runner's slots are
  shared) and 240 MCP requests a minute, on top of the per-IP limit.
- **Trust**: the relay sees what passes through it (page views, screenshots, the live view) for
  every account. Invite people who trust whoever runs the relay; secrets typed by anyone are
  still redacted in their daemon before reaching it.
- Connected MCP clients are listed in _Settings_ and can be disconnected there. Disconnection
  takes effect immediately: the grant is checked on every request, not when the token expires.

## 10. Plugins: scripts in a sandbox, operations in the daemon

Reading a site step by step (view, click, view) costs the model a lot of context and is
the same every time. A **plugin** is a saved script that does a whole task (read a feed, search,
extract a list) and returns JSON. Agents find them (`plugin_search`, `plugin_describe`), run them
(`plugin_run`), write them (`script_run` to try code, `plugin_save` to store a version) and
continue a run the guard paused (`script_resume`). The owner reviews, activates, edits, disables
and deletes them under _Plugins_ on the relay.

- **The API is Playwright's**, a subset: `page.goto`, `getByRole(…).click()`, `fill`,
  `innerText`, `allInnerTexts`, `page.waitForResponse('**/api/*').json()`, … Agents already know
  it, and the runner type-checks scripts against its declarations (`relay/src/lib/server/plugins/
page-lib.ts`) before running them, so mistakes come back as type errors with line numbers.
- **The code runs next to the relay, not in the daemon.** The `runner` service (Toolkien's runner
  image, pinned in `compose.relay.yml`) type-checks each script and runs it in a fresh `deno run`
  with no permission: no network, files or environment. The script's `page` is a small library
  that turns each Playwright call into one `browser.op` call; the runner relays it to the relay,
  which sends it to the daemon as `script.op`.
- **The daemon runs operations, never code** (`daemon/src/scripts.ts`). A locator arrives as a
  chain of steps checked against a short list of Playwright methods (`daemon/src/locators.ts`;
  no `evaluate`, frames or `internal:` selectors). Actions go through `Agent.act`, so **the guard
  decides exactly as for the agent's own clicks**, and sensitive ones are parked for the owner.
  Reads are redacted like page views. A relay that is compromised can send these operations
  directly, without the runner: it gains nothing beyond what the agent tools already allow, which
  is why the checks live in the daemon and the sandbox is only a convenience.
- **A run has its own tab and its hosts.** The first operation opens a tab, brought to the front
  (a background tab is throttled: infinite feeds never load more, hovers time out), closed at the
  end, and the owner's tab is selected again. A daemon announces `scripts` in its `hello`; an
  older one gets a clear "update the daemon" instead of an unknown method. Navigation outside the declared hosts is refused, and so is any
  operation once the tab has left them.
- **Locators for plugins.** `browser_inspect` gives, for a ref of the latest view, the
  locators a script would use (test id, role and name, label, placeholder, text, then short CSS),
  each checked with the browser's own locators (unique, or which `.nth()`), and a locator for the
  repeated item around it (a card in a list) to loop over. Read-only and redacted like page views;
  a daemon announces `inspect`, an older one gets "update the daemon".
- **JSON APIs, read-only.** The daemon records the tab's fetch/XHR responses from the run's hosts;
  scripts list them (`page.responses()`, to discover a site's API) and read the JSON body
  (redacted). No headers, cookies or requests of their
  own (`page.request` would be authenticated requests that bypass the guard), and nothing from
  sign-in or token endpoints. Matching (globs, RegExp, predicates) happens in the sandbox, so no
  script-supplied regular expression ever runs in the daemon.
- **Files for uploads.** `locator.setInputFiles(urls)` takes **https URLs, never paths**: the
  daemon downloads them into a folder of the run (`daemon/src/uploads.ts`) and sets them on the
  `<input type=file>`, which the guard requires (and refuses on payment pages). Each download is
  https on the default port, without credentials, from a host whose every address is public
  (checked when connecting, so DNS rebinding cannot reach the LAN), at most three redirects, an
  image or video content type (no SVG or HTML), and at most 512 MB per file and 1 GB per run;
  the folder is deleted when the run ends (and at daemon start). A relay that is compromised
  can thus only make the browser upload files that are already public on the web, never the
  owner's own. Long downloads answer `pending` and the page library asks again, so no RPC
  outlives its timeout.
- **Staged files** (`relay/src/lib/server/staged.ts`, MCP tool `file_stage`). An agent whose
  image or video exists only in its own sandbox turns it into such a URL on the relay: inline
  base64 (up to 700 KB, the request body limit is 1 MB), a public https URL the relay fetches
  (same checks as the daemon's downloads, useful when a host serves media as
  `application/octet-stream`), or a signed `PUT` link the agent's shell uploads to (`curl -T`,
  up to 512 MB). `server.js` streams that PUT to disk before SvelteKit, so its body limit does
  not apply. The type is read from the bytes (only the daemon's image and video types), the
  file is served with `nosniff`, `Content-Disposition: attachment` and a sandbox CSP, links are
  HMAC-signed (GET and PUT signatures differ; a PUT link works once), files are kept for an hour
  next to the database (`/data/staged`) and swept every 5 minutes, at most 1 GB per owner. The
  daemon is unchanged: it downloads the staged URL like any other.
- **Approvals pause the run.** The approval is created exactly like an agent action's; the runner
  stops the script. `script_resume` waits for the decision and runs the script again from the
  start: calls before the paused one get their recorded answers (the browser is not touched
  again), the paused one gets the approval's outcome, later ones run live. A script whose calls
  differ on the second run (time, randomness) is stopped. Paused runs live in the relay's memory.
- **Community plugins and forks.** Plugins published in the repository (`plugins/<name>/`:
  `plugin.json`, `script.ts`, `media/`) are bundled into the relay at build time and available to
  every owner, enabled until they disable them. `plugin.json` is checked by a Zod schema
  (`#lib/plugins/manifest.ts`) that also generates `plugins/plugin.schema.json`, so editors flag
  mistakes as you type; a test runs every plugin through the same checks as `plugin_save` (schemas,
  view, example, script types). A version saved under a community plugin's name is a **fork**,
  stored in the owner's database: the community version keeps running until the owner activates
  the fork, and deleting the fork brings it back. The relay also lists them publicly, without
  sign-in, at `/directory` (`#lib/server/plugins/directory.ts`: repository content only, never the
  database), each with its example drawn by its view, its code and its schemas; these pages are
  indexable and in the sitemap and `llms.txt`. A community plugin may be a **draft**
  (`"draft": true`): bundled, but off until each owner enables it (a database row created for
  any other reason, such as a fork, starts disabled too), marked "Draft" in the app, and absent
  from the directory, the landing, the sitemap and `llms.txt`. Plugins that act on a site start
  as drafts until someone has tested them with a test account. Community scripts are modules
  (`export default async function run(page, input)`, typed against `plugins/sdk.d.ts`); agents'
  scripts are function bodies. Both run the same way.
- **Examples.** A plugin may carry an invented `example` (`{ input?, output }`, checked against
  its schemas). The plugin page draws it with the view, so the owner sees what the plugin shows
  before running it; without one, placeholder values are generated from the output schema.
  Community examples use their own bundled images; nothing is fetched from the plugin's site.
- **Versions and review.** Every save is an immutable version (`plugin_version`). An agent's new
  version is not used until the owner activates it, except for a plugin that was never activated
  (its latest draft runs, flagged as such). The owner's own edits are active at once. Input and
  output are JSON Schema: input is validated (defaults applied) and typed for the script; the
  result is checked against the output schema.
- **Views (optional): the result as cards in the chat.** A plugin may declare a `view`: a tree
  of a few standard blocks (Stack, List, Card, Header, Text, Images, Stats, Fields, Table, Badge,
  Link) bound to fields of the result by paths (`$.author.name`, `@{$.handle}`,
  `$.media[*].url`). `plugin_run` links a second MCP App (`ui://homebrowser/plugin-view.html`,
  built from `src/view/`) and returns `{ view, data }` as `structuredContent`; the panel draws
  it with the app's components and theme: text clamped at six lines with "Show more" and
  shortened links, images never cropped (one at its own width, several in a carousel with
  arrows, dots and a counter; video posters with a play button that opens the item on its
  site), headers whose avatar and name open the profile and whose corner arrow opens the item,
  stats as plain text with optional icons (nothing to click there), threads (a List with
  `children`: replies indented under a rail that folds them, one item highlighted with its branch
  open). A plugin without a view
  gets a short notice there.
  The view is data, not code: no plugin author runs anything in the owner's chat. It is checked
  strictly when saved (`#lib/plugin-view/spec.ts`): only known blocks and fields, and every path
  must exist in the output schema with a type the block can show; otherwise `plugin_save` fails
  with the path, the problem and the fields that do exist. Results are checked against the
  output schema at every run, so a view always meets data of the shape it was checked against.
- **Showing prepared results (`plugin_present`).** While searching, the agent runs plugins with
  `plugin_run` (nothing drawn), possibly many times; then it shows what it kept once, in the same
  panel, without running anything. With `plugin`, the data must keep that plugin's output shape
  and is drawn with its view; with `view`, the agent lays the data out its own way (a Table to
  compare, computed fields), and the view is checked against a schema read from the data
  (`schemaOfData`). Images are signed only for the named plugin's hosts; without one there are
  none. The panel labels it "Prepared by the agent", since the data no longer comes straight
  from a run.
  Images are loaded from the relay only (`/plugin-media`, signed links for https URLs on the
  plugin's hosts): the panel contacts no third party and cannot be used to send data out.
- **Why not plain Playwright code in the daemon**: a script holding the real `page` could read
  password fields, cookies and tokens, click "Pay" without the guard, and a compromised relay
  could run code on the owner's machine. **Why not a separate interpreter in the daemon**
  (QuickJS, Deno): it would add a runtime to every machine for no gain in safety, since the
  daemon must check every operation anyway.
