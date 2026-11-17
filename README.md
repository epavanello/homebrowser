# Homebrowser

Un browser **vero, a casa tua** (Raspberry Pi 5), che il tuo agente AI usa via **MCP**: Claude
naviga, cerca treni e voli, legge i prezzi reali con il tuo IP e i tuoi login; tu intervieni
solo quando serve (login, captcha, pagamenti) e **confermi tu** ogni azione sensibile.

```
 Claude (web, desktop, mobile, Code)
        │  MCP (Streamable HTTP) + OAuth 2.1 (Better Auth)
        ▼
 ┌──────────────── VPS (Coolify) ────────────────┐
 │  relay  — SvelteKit + hub WebSocket           │  ← pubblico, HTTPS
 │  · server MCP, OAuth, passkey                 │
 │  · approvazioni, handoff, log attività        │
 │  · vista live (sito + pannello MCP App)       │
 └───────────────▲───────────────────────────────┘
                 │  WSS in USCITA dal Pi (token)   ← a casa non si apre nessuna porta
 ┌───────────────┴──── Raspberry Pi 5 ───────────┐
 │  daemon — Node 24 + patchright                │
 │  · Google Chrome headful su Xvfb, profilo     │
 │    persistente (cookie e login restano)       │
 │  · guardia azioni sensibili, redazione segreti│
 │  · screencast CDP + input reale               │
 └───────────────────────────────────────────────┘
```

## Cosa fa

- **L'agente lavora da solo** con 13 tool: `browser_navigate`, `browser_snapshot` (albero
  accessibile con ref `[ref=e12]`), `browser_click` / `type` / `select` / `press` / `scroll` /
  `wait`, `browser_read` (testo), `browser_screenshot`, `browser_tabs`, `browser_handoff`,
  `browser_approval`, `browser_live`. Ogni azione restituisce la pagina aggiornata.
- **La guardia decide, non il modello** (`daemon/src/guard.ts`): click su "Paga", "Acquista",
  "Prenota", "Conferma ordine", importi in €… e qualunque cosa dentro i domini/iframe dei
  provider di pagamento vengono **parcheggiati nel demone** finché non approvi. Password, numeri
  di carta e codici OTP l'agente **non può proprio digitarli**: deve chiederti un handoff.
- **Approvi dove ti è comodo**: nella card dentro la chat (MCP App) o sul sito del relay
  (passkey). Approvare esegue *esattamente* l'azione parcheggiata, una volta; il demone la rifiuta
  se nel frattempo la pagina è cambiata.
- **Vista live fluida e "vera"**: screencast CDP (JPEG solo quando la pagina cambia, con
  controllo di flusso) su canvas; mouse (pressioni, trascinamenti, doppio click), rotella,
  tastiera completa, incolla, touch (tap = click, swipe = scroll, pressione lunga = tasto destro)
  e tastiera del telefono. Gli eventi arrivano a Chrome come input utente fidato. Mentre usi la
  vista live l'agente si ferma.
- **I segreti non tornano al modello**: i valori di password/carte/OTP vengono redatti dagli
  snapshot e dal testo, e mascherati negli screenshot (gli snapshot accessibili di Chrome
  includerebbero il valore dei campi password).
- **Il profilo è tuo**: un volume Docker sul Pi con cookie e sessioni; policy di Chrome
  gestite: niente password o carte salvate, niente sync, niente download.

## Avvio rapido

1. **Relay su Coolify** (VPS): nuova risorsa *Docker Compose* da questo repo, file
   `compose.relay.yml`. Coolify genera dominio HTTPS e segreti. → [docs/deploy.md](docs/deploy.md)
2. Apri `https://<relay>/setup`, incolla la **chiave owner** (`SETUP_TOKEN`, la trovi tra le
   variabili d'ambiente in Coolify) e aggiungi una **passkey**.
3. **Demone sul Pi**: `cp deploy/daemon.env.example .env`, metti `RELAY_URL` e
   `DAEMON_TOKEN` (dal relay), poi `docker compose -f compose.daemon.yml up -d --build`.
4. **Claude**: Impostazioni → Connettori → *Aggiungi connettore personalizzato* →
   `https://<relay>/mcp` → Connetti (login con passkey). Claude Code:
   `claude mcp add --transport http homebrowser https://<relay>/mcp`.
5. Chiedi: *«Sul browser di casa cerca il Frecciarossa più economico Roma→Milano domattina»*.

## Repo

| Cartella   | Cosa                                                                 |
| ---------- | -------------------------------------------------------------------- |
| `relay/`   | SvelteKit 3 + Svelte 5, Better Auth (MCP OAuth, passkey), Drizzle/libSQL, Tailwind 4 + shadcn-svelte, `server.js` con l'hub WebSocket, pannello MCP App (`src/app/`) |
| `daemon/`  | Node 24 (TypeScript nativo), patchright, Chrome su Xvfb; guardia, redazione segreti, screencast |
| `protocol/`| Tipi del protocollo relay↔demone e codifica dei frame (condiviso)    |
| `docs/`    | [Architettura e decisioni](docs/architecture.md), [deploy](docs/deploy.md), [sicurezza](docs/security.md) |

Stack e convenzioni sono quelli di **toolkien** (OAuth MCP di Better Auth, endpoint MCP
stateless con l'SDK v2, componenti `#lib/components/app`, remote functions, compose "hardened")
e di **autorush** (Playwright su Pi con profilo persistente).

## Sviluppo

```bash
pnpm install
cp relay/.env.example relay/.env            # riempi i segreti
pnpm --filter relay db:migrate
pnpm dev:relay                               # http://localhost:5173
# demone (serve Chrome/Chromium e, senza display, Xvfb):
cp daemon/.env.example daemon/.env           # RELAY_URL=http://localhost:5173
pnpm dev:daemon
```

Controlli: `pnpm check`, `pnpm lint`, `pnpm test`. Test end-to-end (relay + demone avviati):
`node daemon/scripts/smoke.ts` (vedi l'intestazione del file) — esegue setup owner, OAuth come
Claude (DCR + PKCE), tutti i tool, la guardia, approvazioni dal sito e dalla chat (host MCP
Apps di test in `relay/scripts/app-host`), handoff con input reale dalla vista live, e verifica
che una password digitata dall'utente non arrivi mai all'agente.
