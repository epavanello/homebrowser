# Deployment

Two parts from the same repo: the **relay** on a VPS, and a **daemon** on each machine (native or
Docker, with no open port). Daemons connect to the relay, so the start order does not matter.

## 1. Relay on Coolify

1. Push the repo to GitHub (private is fine) and connect it to Coolify.
2. **Project → New resource → Public/Private repository**, branch `main`.
3. **Build pack: Docker Compose**, compose file `/compose.relay.yml`. Leave _Raw Compose
   Deployment_ **off**: the normal mode is needed for the magic variables and the automatic
   domain.
4. **Domains**: Coolify suggests a domain from the server's wildcard. To use your own, set it on
   the `relay` service with the port, for example `https://browser.example.com:3000`, and point a
   DNS record at the VPS.
5. **Deploy.** On the first deploy Coolify generates and keeps:

   | Variable                       | Becomes                      | Used for              |
   | ------------------------------ | ---------------------------- | --------------------- |
   | `SERVICE_URL_RELAY_3000`       | `ORIGIN`, the public URL     | MCP clients, daemons  |
   | `SERVICE_BASE64_64_AUTHSECRET` | `BETTER_AUTH_SECRET`         | sessions and tokens   |
   | `SERVICE_PASSWORD_OWNERKEY`    | `SETUP_TOKEN`, the owner key | `/setup` and recovery |
   | `SERVICE_PASSWORD_64_RUNNER`   | `RUNNER_SHARED_SECRET`       | relay ↔ script runner |

   Read them under **Environment Variables**. Coolify puts the port in the generated URL
   (`https://host:3000`); the relay strips it, or you can set `ORIGIN` explicitly
   (`https://browser.example.com`). Setting `ORIGIN`, `BETTER_AUTH_SECRET` or `SETUP_TOKEN`
   directly overrides the generated values. Daemon tokens are not here: they are per machine, on
   the relay's _Machines_ page.

6. Optional: `APPROVALS_IN_CHAT=false` (approve only on the website, see
   [security](security.md)), `APPROVAL_TTL_MINUTES` (default 10), `HUMAN_CONTROL_SECONDS`
   (default 8), `OWNER_EMAIL` (an identifier only; no email is sent).
7. Open `https://<relay>/setup`, paste the owner key, then **add a passkey** in _Settings_ (Face
   ID, Touch ID, Windows Hello). From then on you sign in with the passkey. The owner key remains
   for recovery, limited to 5 wrong attempts per 15 minutes per IP.

**Plugins** need the `runner` service of the same compose file: the script sandbox, built from
Toolkien's runner image at a pinned commit (Docker builds it from the git URL; no registry). It
listens only on an internal network that the relay reaches, with no route to the internet.
Optional: `SCRIPT_TIMEOUT_SECONDS` (default 120), `SCRIPT_MAX_CALLS` (default 1000, one per
Playwright call), `RUNNER_MAX_CONCURRENT` (default 4), `RUNNER_MEMORY` (default 1g). Without a
runner (`RUNNER_URL` unset, e.g. in development) the plugin tools are simply not offered.

The SQLite database lives in the `relay-data` volume; migrations run on every start. The container
is `read_only`, drops all capabilities, and is limited to 512 MB of memory. Traefik (Coolify's
proxy) forwards WebSockets without extra configuration. Health check: `/health`.

### Without Coolify

```bash
cp deploy/relay.env.example .env     # fill in ORIGIN and the secrets
docker compose -f compose.relay.yml up -d --build
```

Then put a TLS reverse proxy in front of `127.0.0.1:3480` (Caddy:
`reverse_proxy 127.0.0.1:3480`). It must forward WebSocket upgrades (Caddy does by default) and
set `X-Real-IP`.

## 2. Machines and daemons

In the relay: **Machines → Add machine** and give it a name. The page shows the token (`hb_…`)
**once**, and the complete commands for a new machine with the token filled in: **Docker** (a
`docker run` of the published image, see [Docker](#docker)) and **native** (clone, install,
`daemon/.env`, `pnpm daemon:install`). The same page appears when you regenerate the token from
the machine's page (a daemon with the old token is disconnected), where you can also rename the
machine or delete it.

From a checkout, the daemon's configuration is `daemon/.env`, copied from `daemon/.env.example`:
`RELAY_URL`, `DAEMON_TOKEN` and `DAEMON_MODE`, which is `native` (default, lighter and faster) or
`docker` (more isolated). `pnpm daemon:install`, `daemon:status`, `daemon:logs` and
`daemon:uninstall` work in both modes.

To log in by hand the first time (or renew a session): `pnpm daemon:login` (native only). It
stops the service, opens the same Chrome on the same profile as a normal visible window (same
user, same folder), and restarts the service when you quit Chrome. On Linux it needs a desktop
display (run it on the machine, or over `ssh -X`).

### Native (default)

Requirements: Node 24+, pnpm, Google Chrome or Chromium, and Xvfb on Linux.

```bash
git clone <repo> homebrowser && cd homebrowser && pnpm install
cp daemon/.env.example daemon/.env   # paste the machine's RELAY_URL and DAEMON_TOKEN
sudo apt install xvfb                # Linux only
pnpm daemon:install                  # checks .env, browser and display, then starts the service
pnpm daemon:logs                     # "[link] connected to wss://…/daemon"
```

- **Linux**: the browser always runs full screen on a **private Xvfb**, even on a machine with a
  desktop, so it never shows on the screen and does not depend on the graphical session.
  `START_XVFB=false` shows it as a window on the desktop instead.
- **Linux service**: systemd **user** service `homebrowser-daemon`, with `Restart=always` and
  `MemoryHigh=2G`. To start it at boot without logging in: `sudo loginctl enable-linger $USER`.
- **macOS service**: LaunchAgent `app.homebrowser.daemon`, logging to
  `~/Library/Logs/homebrowser-daemon.log`. The browser is a normal window.
- **Profile** (cookies, logins): `~/.local/share/homebrowser/profile` on Linux,
  `~/Library/Application Support/homebrowser/profile` on macOS. No saved passwords or cards, no
  downloads. `pnpm daemon:uninstall` keeps it.
- **Update**: `git pull && pnpm install && pnpm daemon:install`. The installer restarts a running
  service, so the new code takes effect at once. Check it in the relay (see
  [Versions](#versions)).
- **More isolation**: create a dedicated user (`sudo adduser --disabled-password homebrowser`),
  clone the repo as that user, run `pnpm daemon:install` from there, and enable linger for that
  user. The browser then cannot see your files.

### Docker

Stronger isolation and managed Chrome policies, at the cost of a ~1.2 GB image. The image is
published for linux/amd64 and linux/arm64 as `ghcr.io/epavanello/homebrowser-daemon:latest`
(and `:sha-<commit>`), built from `main` on every push by `.github/workflows/daemon-image.yml`,
so its code version matches the relay deployed from the same commit. It is public: machines pull
it without signing in.

**Without the repository** (what the relay's token page shows for a new machine): only Docker.

```bash
mkdir -p ~/homebrowser && cd ~/homebrowser
printf 'RELAY_URL=https://<relay>\nDAEMON_TOKEN=hb_…\n' > daemon.env
docker run -d --name homebrowser-daemon --restart unless-stopped --env-file daemon.env \
  -v homebrowser-data:/data --shm-size 1g --memory 2g --pids-limit 1024 \
  --cap-drop ALL --security-opt no-new-privileges \
  ghcr.io/epavanello/homebrowser-daemon:latest
```

To update: `docker pull` the image, `docker rm -f homebrowser-daemon`, and the same
`docker run` again. The profile stays in the `homebrowser-data` volume.

**From a checkout**: set `DAEMON_MODE=docker` in `daemon/.env`, then

```bash
pnpm daemon:install   # runs: docker compose -f compose.daemon.yml --env-file daemon/.env up -d --pull always
```

which also updates the image each time. `DAEMON_BUILD=true` in `daemon/.env` builds the checkout
instead (`up -d --build`, slow on small machines); `DAEMON_IMAGE` picks another image or tag. The
profile lives in the `browser-data` volume. Remove a native service first (`pnpm daemon:uninstall`
with `DAEMON_MODE=native`): the installer refuses to run both.

### `.env` options (both modes)

| Variable                                     | Default                                 | Purpose                                                  |
| -------------------------------------------- | --------------------------------------- | -------------------------------------------------------- |
| `SCREEN_WIDTH`, `SCREEN_HEIGHT`              | `1280`, `800`                           | Browser window size                                      |
| `BROWSER_LOCALE`                             | the machine's locale (Docker: `en-US`)  | Browser language                                         |
| `TZ`                                         | the machine's time zone (Docker: `UTC`) | Time zone                                                |
| `HOME_URL`                                   | `about:blank`                           | Start page                                               |
| `BLOCKED_HOSTS`                              | none                                    | Hosts the agent may never open (subdomains included)     |
| `GUARD_CONFIRM_WORDS`, `GUARD_PAYMENT_HOSTS` | none                                    | Extra words and payment hosts that require your approval |
| `BROWSER_PATH`                               | Chrome, then Chromium in standard paths | A browser in a non-standard location                     |
| `START_XVFB`                                 | on (Linux only)                         | `false` shows the browser on the desktop display         |
| `FRAME_QUALITY`                              | `70`                                    | JPEG quality of the live view                            |

### Versions

The relay shows which code each side runs, so you can tell whether a daemon is behind after an
update: the relay's commit and date, and each online daemon's, with a comparison (`up to date`,
`older than the relay by 2d`, `newer than the relay`, `modified locally` for local edits,
`unknown` for daemons older than this feature). It is on the _Machines_ page, on each machine's
page and in the `machine_list` tool, never on public pages or `/health`:

```
Relay: 9e58494 (2026-11-22 17:30 UTC)
Active machine: Raspberry PI (raspberry-pi)

Machines:
- Raspberry PI (raspberry-pi): online, daemon 1a2b3c4 (2026-11-20 09:12 UTC), older than the relay by 2d, Chrome 153.0.8010.36 [active]
```

- **Native daemon**: `git` in its checkout at startup (`[daemon] code …` in `pnpm daemon:logs`).
- **Docker daemon and relay**: baked in at build time from the build context's `.git` (a
  `git clone`, as Coolify, the image workflow and `docker compose` use, has one); git is not in
  the final image.
  Without `.git`, from the `SOURCE_COMMIT` / `SOURCE_COMMIT_DATE` build args (environment
  variables of `docker compose`), else `unknown`. On Coolify, if the relay shows `unknown`,
  enable _Include Source Commit in Build_ in the resource's advanced settings so that it passes
  `SOURCE_COMMIT` (the commit only: daemons then compare by hash, without a date gap).

## 3. Connecting clients

- **Claude (web, desktop, mobile)**: Settings → Connectors → _Add custom connector_ → name
  `Homebrowser`, URL `https://<relay>/mcp` → **Connect**. The relay opens: sign in with your
  passkey, choose **which machine** the client starts on, and press _Allow access_. The consent
  page shows where the client returns to (claude.ai): check it.
- **Claude Code**:
  `claude mcp add --transport http homebrowser https://<relay>/mcp --scope user`, then `/mcp` →
  Authenticate.
- The relay's _Settings_ lists connected clients and the machine each one uses, and lets you
  disconnect them (effective immediately). To change machine from the chat, ask the agent to
  switch: it calls `machine_switch`, which you confirm like any other tool call.

### Inviting people

The relay is closed to sign-ups. As the owner (admin), open **Users → Invite**: you get a link
that creates one account, valid for 7 days, shown once. Send it to them yourself (no email is
sent). They choose a name, add a passkey, then add their own machines: the token page walks
them through installing the daemon (native or Docker) from scratch. Each account sees only its
own machines, plugins and activity. From _Users_ you can also give a member a one-time
**sign-in link** (they lost their passkey) or **remove** them (their data is deleted and their
daemons disconnected). Nothing changes until you invite someone: a relay with only its owner
works as before.

Whoever runs the relay can see what passes through it for every account (pages, screenshots,
the live view): invite people who trust you. See [architecture §9](architecture.md#9-identity-an-owner-and-people-they-invite).

## 4. Verify

- `https://<relay>/` shows the public landing page when signed out; signed in, it opens
  _Machines_.
- _Machines_ shows each machine as **Online**, and _Live_ shows its browser.
- In the chat, ask the agent to open the browser (`browser_live`): the panel appears in the
  conversation.

Automated test against a test relay, from a machine with Chrome (it starts its own daemon):

```bash
RELAY=http://localhost:5173 SETUP_TOKEN=<owner key> node daemon/scripts/smoke.ts
```

It signs in as the owner, creates two machines ("Home" and "Office"), starts a native daemon for
"Home", and authorizes like an MCP client (dynamic client registration + PKCE). It then calls
every tool, switches machines, and checks the guard, approvals from the website and from the
chat, a handoff with real input through the live view, and that a password typed by the owner
never reaches the agent. Set `HOST_DIR` to a build of `relay/scripts/app-host` to also test the
chat panel (MCP App).

## 5. Local development

Plugins in development need the script runner (Deno 2) from Toolkien's `runner/` folder:

```bash
cd ../toolkien/runner && deno task cache
RUNNER_SHARED_SECRET=<32+ chars> RUNNER_HOST=127.0.0.1 deno task start   # port 8787
```

then `RUNNER_URL=http://127.0.0.1:8787` and the same `RUNNER_SHARED_SECRET` in `relay/.env`. With
a runner, the smoke test also writes, saves and runs a plugin, and checks that a script clicking
"Pay" pauses for the owner and resumes after the approval.

Page view audit, for work on `daemon/src/view.ts`: opens pages in a local Chromium, takes the
agent's page view and writes an HTML report (screenshot with each ref labelled, the view beside
it, clickable elements without a ref, hidden refs, repeats, sizes) to a temporary directory or
`--out`, never into the repository:

```bash
node daemon/scripts/view-audit.ts [--out DIR] [--browser PATH] [--headed] URL… | urls.json
```
