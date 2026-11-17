# Deploy

Due container: il **relay** sul VPS (pubblico, HTTPS) e il **demone** sul Raspberry Pi (nessuna
porta aperta). Il demone si collega al relay; l'ordine di avvio non conta.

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
   | `SERVICE_URL_RELAY_3000` | URL pubblico → diventa `ORIGIN` | Claude, il Pi |
   | `SERVICE_BASE64_64_AUTHSECRET` | `BETTER_AUTH_SECRET` | — |
   | `SERVICE_HEX_64_DAEMONTOKEN` | `DAEMON_TOKEN` | `.env` del Pi |
   | `SERVICE_PASSWORD_OWNERKEY` | `SETUP_TOKEN`, la **chiave owner** | `/setup`, recupero |

   Li leggi in **Environment Variables**. Puoi anche sovrascriverli impostando direttamente
   `ORIGIN`, `BETTER_AUTH_SECRET`, `DAEMON_TOKEN`, `SETUP_TOKEN`.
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

## 2. Demone sul Raspberry Pi 5

Requisiti: Raspberry Pi OS 64 bit (bookworm), Docker. Funziona anche su qualunque Linux amd64.

```bash
git clone <repo> homebrowser && cd homebrowser
cp deploy/daemon.env.example .env
#   RELAY_URL=https://browser.tuodominio.it
#   DAEMON_TOKEN=<SERVICE_HEX_64_DAEMONTOKEN dal relay>
docker compose -f compose.daemon.yml up -d --build
docker compose -f compose.daemon.yml logs -f      # "[link] connected to wss://…/daemon"
```

- La prima build scarica Google Chrome (~1,2 GB d'immagine con i font). Sul Pi 5 servono
  2 GB di RAM liberi per lavorare comodi (`DAEMON_MEMORY`, default 2g).
- Il profilo (cookie, login) è nel volume `browser-data`: sopravvive agli aggiornamenti. Per
  ripartire da zero: `docker compose -f compose.daemon.yml down -v`.
- Personalizzazioni nel `.env`: risoluzione (`SCREEN_WIDTH`/`HEIGHT`), lingua
  (`BROWSER_LOCALE`), fuso (`TZ`), pagina iniziale, `BLOCKED_HOSTS`, parole e host di
  pagamento extra per la guardia.
- Anche il Pi può essere gestito da Coolify (risorsa Docker Compose con `compose.daemon.yml`,
  nessun dominio): il demone non espone porte, quindi non serve nient'altro.
- Aggiornare: `git pull && docker compose -f compose.daemon.yml up -d --build`.

## 3. Collegare Claude

- **Claude (web, desktop, mobile)**: Impostazioni → Connettori → *Aggiungi connettore
  personalizzato* → nome `Homebrowser`, URL `https://<relay>/mcp` → **Connetti**: si apre il
  relay, accedi con la passkey e premi *Allow access*. La finestra di consenso mostra dove il
  client ritorna (claude.ai): verificalo.
- **Claude Code**: `claude mcp add --transport http homebrowser https://<relay>/mcp --scope user`,
  poi `/mcp` → Authenticate.
- In *Settings* del relay vedi i client collegati e puoi scollegarli (effetto immediato).

## 4. Verifica

Sul sito del relay, *Overview* mostra il browser **Online** e *Live* lo mostra in diretta. In
chat chiedi «apri il browser di casa» (`browser_live`): il pannello appare nella conversazione.

Test automatico (da un computer con Chrome, relay e demone attivi):

```bash
RELAY=https://<relay> SETUP_TOKEN=<chiave owner> node daemon/scripts/smoke.ts
```
