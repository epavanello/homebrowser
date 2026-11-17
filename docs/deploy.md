# Deploy

Due pezzi dello stesso repo: il **relay** sul VPS (Coolify builda l'immagine da solo) e un
**demone** per ogni macchina (Pi di casa, Mac dell'ufficio…), nativo o in Docker, senza porte
aperte. I demoni si collegano al relay; l'ordine di avvio non conta.

## 1. Relay su Coolify (VPS)

1. Metti il repo su GitHub (privato va bene) e collegalo a Coolify.
2. **Project → New resource → Public/Private repository**, branch `main`.
3. **Build pack: Docker Compose**, compose file `/compose.relay.yml`. *Raw Compose Deployment*
   resta **OFF** (serve la modalità normale per le variabili magiche e il dominio automatico).
4. **Domains**: Coolify propone un dominio dal wildcard del server; per usare il tuo
   (`https://browser.tuodominio.it`) impostalo sul servizio `relay` con la porta:
   `https://browser.tuodominio.it:3000`. Crea il record DNS verso il VPS.
5. **Deploy.** Al primo deploy Coolify genera e conserva:
   | Variabile | Cosa | Ti serve per |
   | --- | --- | --- |
   | `SERVICE_URL_RELAY_3000` | URL pubblico → diventa `ORIGIN` | Claude, i demoni |
   | `SERVICE_BASE64_64_AUTHSECRET` | `BETTER_AUTH_SECRET` | — |
   | `SERVICE_PASSWORD_OWNERKEY` | `SETUP_TOKEN`, la **chiave owner** | `/setup`, recupero |

   Li leggi in **Environment Variables**. Coolify mette la porta nell'URL generato
   (`https://host:3000`): il relay la toglie da solo, ma puoi anche impostare `ORIGIN` esplicito
   (`https://browser.tuodominio.it`). Puoi anche sovrascriverli impostando direttamente
   `ORIGIN`, `BETTER_AUTH_SECRET`, `SETUP_TOKEN`. I token dei demoni non sono qui: sono per
   macchina, nella pagina *Machines* del relay.
6. Opzionali: `APPROVALS_IN_CHAT=false` (approvi solo sul sito, vedi
   [sicurezza](security.md)), `APPROVAL_TTL_MINUTES` (10), `HUMAN_CONTROL_SECONDS` (8),
   `OWNER_EMAIL` (solo un identificativo).
7. Apri `https://<relay>/setup`, incolla la chiave owner, poi in *Settings* **aggiungi una
   passkey** (Face ID / Touch ID / Windows Hello). Da quel momento accedi con la passkey; la
   chiave owner resta come recupero (5 tentativi sbagliati ogni 15 minuti per IP).

Il database (SQLite) vive nel volume `relay-data`; le migrazioni girano a ogni avvio. Il
container è `read_only`, senza capability, con 512 MB di memoria.

WebSocket: Traefik (proxy di Coolify) le inoltra senza configurazione. Health check: `/health`.

### Senza Coolify

```bash
cp deploy/relay.env.example .env     # compila ORIGIN e i segreti
docker compose -f compose.relay.yml up -d --build
```

e un reverse proxy con TLS verso `127.0.0.1:3480` (Caddy: `reverse_proxy 127.0.0.1:3480`), che
inoltri anche gli upgrade WebSocket (Caddy lo fa da solo) e imposti `X-Real-IP`.

## 2. Le macchine e i loro demoni

Nel relay: **Machines → Add machine**, un nome ("Raspberry Pi di casa"). Compaiono le due righe
per il `.env` del demone, con il token (`hb_…`) **mostrato una volta sola**. Dalla pagina della
macchina puoi rigenerarlo (il demone col token vecchio si scollega), rinominarla o eliminarla.

Il demone si configura in `daemon/.env` (vedi `daemon/.env.example`): `RELAY_URL`,
`DAEMON_TOKEN` e `DAEMON_MODE` — `native` (default, più leggero e veloce) o `docker` (più
isolato). `pnpm daemon:install`, `daemon:status`, `daemon:logs`, `daemon:uninstall` valgono per
entrambi.

### Nativo (default, consigliato su Pi e Mac)

Requisiti: Node 24+, pnpm, Google Chrome (o Chromium). Su Linux senza monitor: Xvfb.

```bash
git clone <repo> homebrowser && cd homebrowser && pnpm install
cp daemon/.env.example daemon/.env       # incolla RELAY_URL e DAEMON_TOKEN della macchina
sudo apt install xvfb                    # solo Linux senza display (un Pi senza monitor)
pnpm daemon:install                      # controlla .env, browser e display, poi avvia il servizio
pnpm daemon:logs                         # "[link] connected to wss://…/daemon"
```

- Su Linux il browser gira sempre su uno **Xvfb privato** a schermo intero, anche se la macchina
  ha un desktop (il Pi con monitor): così non compare sullo schermo e non dipende dalla sessione
  grafica. `START_XVFB=false` lo mostra invece come finestra sul desktop.
- Linux: servizio systemd **utente** `homebrowser-daemon` (come i servizi `claude-rc-*`), con
  `Restart=always`, `MemoryHigh=2G`. Per farlo partire al boot senza login:
  `sudo loginctl enable-linger $USER`.
- macOS: LaunchAgent `app.homebrowser.daemon`, log in `~/Library/Logs/homebrowser-daemon.log`.
  Il browser è una finestra normale (non c'è Xvfb).
- Il profilo (cookie, login) sta in `~/.local/share/homebrowser/profile` (Linux) o
  `~/Library/Application Support/homebrowser/profile` (Mac). Niente password, carte o download.
- Altri comandi: `pnpm daemon:status`, `pnpm daemon:uninstall` (il profilo resta).
- Aggiornare: `git pull && pnpm install && systemctl --user restart homebrowser-daemon`.
- Più isolamento: crea un utente dedicato (`sudo adduser --disabled-password homebrowser`),
  clona il repo come quell'utente e lancia `pnpm daemon:install` da lì, con linger attivo per
  quell'utente. Il browser non vedrà più i tuoi file.

### Docker

```bash
cp daemon/.env.example daemon/.env       # RELAY_URL, DAEMON_TOKEN e DAEMON_MODE=docker
pnpm daemon:install                      # = docker compose -f compose.daemon.yml --env-file daemon/.env up -d --build
```

Isolamento più forte e Chrome con le sue policy gestite, al prezzo di un'immagine da ~1,2 GB e di
una build lenta su un Pi. Profilo nel volume `browser-data`.

### Opzioni del `.env` (entrambi i modi)

Risoluzione (`SCREEN_WIDTH`/`HEIGHT`), lingua (`BROWSER_LOCALE`), pagina iniziale (`HOME_URL`),
`BLOCKED_HOSTS`, parole e host di pagamento extra per la guardia (`GUARD_CONFIRM_WORDS`,
`GUARD_PAYMENT_HOSTS`), `BROWSER_PATH` per un browser non standard.

## 3. Collegare Claude

- **Claude (web, desktop, mobile)**: Impostazioni → Connettori → *Aggiungi connettore
  personalizzato* → nome `Homebrowser`, URL `https://<relay>/mcp` → **Connetti**: si apre il
  relay, accedi con la passkey, scegli **su quale macchina** parte e premi *Allow access*. La finestra di consenso mostra dove il
  client ritorna (claude.ai): verificalo.
- **Claude Code**: `claude mcp add --transport http homebrowser https://<relay>/mcp --scope user`,
  poi `/mcp` → Authenticate.
- In *Settings* del relay vedi i client collegati, la macchina di ciascuno, e puoi scollegarli
  (effetto immediato). Dalla chat: «usa il Mac dell'ufficio» → `machine_switch` (approvi la tool
  call come le altre).

## 4. Verifica

Sul sito del relay, *Machines* mostra ogni macchina **Online** e *Live* la mostra in diretta. In
chat chiedi «apri il browser di casa» (`browser_live`): il pannello appare nella conversazione.

Test automatico (contro un relay di prova, da una macchina con Chrome; avvia lui il demone):

```bash
RELAY=http://localhost:5173 SETUP_TOKEN=<chiave owner> node daemon/scripts/smoke.ts
```
