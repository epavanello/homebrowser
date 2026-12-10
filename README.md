# Homebrowser

**A real browser on your own computers, for your AI agent.**

Claude, or any MCP client, drives Google Chrome on your machines, with your logins, your cookies
and your IP address. Sites see you, not a datacenter. The agent works on its own; you step in
only for logins, captchas and payments, from a live view on your phone or desktop.

> _"Find the cheapest flight from Paris to Rome next Friday."_
> _"Summarize my X notifications and draft replies to the questions."_
> _"Compare this product's price on Amazon Italy, Germany and France."_

Self-hosted and open source (AGPL-3.0).

## Why

- **Your real browser.** A persistent Chrome profile on your own machine, driven through
  [patchright](https://github.com/Kaliiiiiiiiii-Vinyzu/patchright) (Playwright with the automation
  leaks patched), so sites treat it like you, not like a bot.
- **Pages the model can read.** The agent gets what is on screen as short markdown with refs to
  act on (`[button "Search" e12]`), not raw HTML or a huge accessibility tree.
- **You stay in control.** A guard on your machine, not the model, holds anything that pays,
  buys, books, publishes, sends or deletes until you approve it, in the chat or on your relay.
  Passwords, cards and one-time codes never reach the model.
- **Plugins.** A whole task on a site (read a feed, search, post) in one call, returning JSON
  and drawn as cards in the chat. Community plugins for X, Reddit, Google and more ship with every
  relay; your agent writes new ones for you with the Playwright API.
- **Several machines.** Home, office, a server: one account, a daemon on each, switch when you
  ask. Linux and macOS, native or in Docker.
- **Share it with friends.** Your relay stays closed to sign-ups, but you can invite people by
  link: each gets their own passkey, machines and plugins.
- **Nothing exposed at home.** Each daemon dials out to your relay; no open port, no VPN.

## How it works

```
 Claude (web, desktop, mobile, Code) or any MCP client
        │  MCP + OAuth 2.1
        ▼
 relay  (your server, public HTTPS)
        MCP server · passkey sign-in · approvals · live view · plugin sandbox
        ▲
        │  outbound WebSocket from each machine
        │
 daemon (each of your computers)
        Chrome + persistent profile · guard · secret redaction · screencast
```

- **relay/**: SvelteKit app you deploy once (Docker Compose, e.g. on Coolify).
- **daemon/**: Node 24 service on each machine that runs Chrome.
- **protocol/**: wire types shared by both. **plugins/**: the community plugins.

Details: [architecture](docs/architecture.md), [security](docs/security.md),
[deployment](docs/deploy.md), [writing plugins](plugins/README.md).

## Quick start

1. **Deploy the relay** with `compose.relay.yml` ([docs/deploy.md](docs/deploy.md)).
2. Open `https://<relay>/setup`, paste the owner key (`SETUP_TOKEN`) and add a **passkey**.
3. **Machines → Add machine**. The page shows the machine's token (once) and the commands to
   copy, with the token filled in, for both ways of running the daemon.
4. On the machine, pick one:
   - **Docker** (Linux): only Docker needed. One `docker run` of the published image
     `ghcr.io/epavanello/homebrowser-daemon` (amd64 and arm64); nothing to clone or build.
   - **Native** (Linux, macOS; lighter): needs Node 24+, pnpm and Chrome, plus Xvfb on Linux.

     ```bash
     git clone https://github.com/epavanello/homebrowser && cd homebrowser && pnpm install
     cp daemon/.env.example daemon/.env   # paste the lines from step 3
     pnpm daemon:install                  # systemd/launchd service
     ```

     `pnpm daemon:login` opens the daemon's Chrome in a window so you can sign in to your
     sites. To update: `git pull && pnpm install && pnpm daemon:install`.

5. **Connect your agent**: in Claude, Settings → Connectors → Add custom connector →
   `https://<relay>/mcp`; in Claude Code:

   ```bash
   claude mcp add --transport http homebrowser https://<relay>/mcp
   ```

## Development

```bash
pnpm install
cp relay/.env.example relay/.env        # fill in the secrets
pnpm --filter relay db:migrate
pnpm dev:relay                          # http://localhost:5173
cp daemon/.env.example daemon/.env      # RELAY_URL=http://localhost:5173 + a machine token
pnpm dev:daemon
```

Checks: `pnpm check`, `pnpm lint`, `pnpm test`. End-to-end: `daemon/scripts/smoke.ts` against a
running relay. Plugins need the script runner ([docs/deploy.md](docs/deploy.md#5-local-development)); without it
the plugin tools are not offered.
