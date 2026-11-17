# Homebrowser

Un browser **vero, sulle tue macchine** (il Raspberry Pi 5 di casa, il Mac dell'ufficio…), che il
tuo agente AI usa via **MCP**: Claude naviga, cerca treni e voli, legge i prezzi reali con il tuo
IP e i tuoi login; tu intervieni solo quando serve (login, captcha, pagamenti) e **confermi tu**
ogni azione sensibile.

**Monorepo, due pezzi**: il **relay** lo deployi su Coolify (che builda l'immagine da solo), il
**demone** lo fai girare su ogni macchina, **nativo** (servizio systemd/launchd, il default) o in
Docker: lo scegli con `DAEMON_MODE` nel suo `.env`. Più macchine per utente, come i workspace
di toolkien: ogni client MCP lavora su una macchina e la cambia con il tool `machine_switch`.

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
 ┌───────────────┴─── ogni macchina (Pi, Mac) ───┐
 │  daemon — Node 24 + patchright, nativo o Docker│
 │  · Google Chrome headful su Xvfb, profilo     │
 │    persistente (cookie e login restano)       │
 │  · guardia azioni sensibili, redazione segreti│
 │  · screencast CDP + input reale               │
 └───────────────────────────────────────────────┘
```

## Cosa fa

- **Più macchine** (*Machines* nel relay): ognuna ha il suo token per il demone, mostrato una
  volta sola. Il client MCP parte sulla macchina scelta nel consenso OAuth; `machine_list` le
  mostra, `machine_switch` cambia quella attiva. La conferma è quella della tool call nel client
  (o in toolkien, se colleghi lì questo server): nessuna approvazione in più.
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
  e tastiera del telefono (si apre da sola toccando un campo di testo). Gli eventi arrivano a
  Chrome come input utente fidato. Mentre usi la vista live l'agente si ferma.
- **Sul telefono**: pinch-zoom e trascinamento con due dita (solo sulla tua vista), *Adatta al
  mio schermo* (la pagina si impagina in verticale per il tuo display, finché guardi), *Schermo
  intero* (nel pannello di Claude lo chiede all'app; sul sito riempie lo schermo; aggiungendo il
  sito alla schermata Home si apre come app senza barre di Safari).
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
3. Nel relay, **Machines → Add machine** ("Raspberry Pi di casa"): copia le righe `.env` col
   token (mostrato una volta).
4. **Demone sulla macchina**: `git clone … && pnpm install`, `cp daemon/.env.example
   daemon/.env`, incolla le righe, poi `pnpm daemon:install`. Con `DAEMON_MODE=native` (default)
   installa un servizio systemd utente (Linux/Pi) o un LaunchAgent (Mac); su un Pi senza monitor
   serve `sudo apt install xvfb`. Con `DAEMON_MODE=docker` lancia `compose.daemon.yml`.
5. **Claude**: Impostazioni → Connettori → *Aggiungi connettore personalizzato* →
   `https://<relay>/mcp` → Connetti (login con passkey, scegli la macchina). Claude Code:
   `claude mcp add --transport http homebrowser https://<relay>/mcp`.
6. Chiedi: *«Sul browser di casa cerca il Frecciarossa più economico Roma→Milano domattina»*.

## Repo

| Cartella   | Cosa                                                                 |
| ---------- | -------------------------------------------------------------------- |
| `relay/`   | SvelteKit 3 + Svelte 5, Better Auth (MCP OAuth, passkey), Drizzle/libSQL, Tailwind 4 + shadcn-svelte, `server.js` con l'hub WebSocket, pannello MCP App (`src/app/`) |
| `daemon/`  | Node 24 (TypeScript nativo), patchright, Chrome (Xvfb dove non c'è un display); guardia, redazione segreti, screencast; `scripts/service.ts` installa il servizio nativo |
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
cp daemon/.env.example daemon/.env           # RELAY_URL=http://localhost:5173 + token di una macchina
pnpm dev:daemon
```

Controlli: `pnpm check`, `pnpm lint`, `pnpm test`. Test end-to-end (relay + demone avviati):
`node daemon/scripts/smoke.ts` (vedi l'intestazione del file) — esegue setup owner, crea due
macchine e avvia un demone nativo, OAuth come Claude (DCR + PKCE), tutti i tool, il cambio di
macchina (`machine_list`, `machine_switch`), la guardia, approvazioni dal sito e dalla chat (host MCP
Apps di test in `relay/scripts/app-host`), handoff con input reale dalla vista live, e verifica
che una password digitata dall'utente non arrivi mai all'agente.
