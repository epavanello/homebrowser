# Architettura e decisioni

Le scelte del brief erano proposte, non vincoli. Qui cosa ho tenuto, cosa ho cambiato e perché.

## 1. Canale relay ↔ Pi: WebSocket in uscita dal Pi (non Tailscale)

**Scelta**: il demone apre una WSS verso `wss://<relay>/daemon` con `Authorization: Bearer
<token della macchina>` e la tiene aperta (ping ogni 20 s, riconnessione con backoff). Il token
(`hb_…`, 32 byte casuali) è salvato solo come SHA-256 e dice al relay quale macchina è.

**Perché non Tailscale** (resta possibile, vedi sotto):

- Su Coolify un container con Tailscale richiede `NET_ADMIN`/`/dev/net/tun` o la modalità
  userspace con proxy SOCKS, una auth key da ruotare e ACL da mantenere: tre pezzi in più per
  ottenere una cosa che la WSS dà già (canale cifrato, iniziato da casa, nessuna porta aperta).
- Con la WSS il relay non ha **nessuna** rotta verso la tua rete: anche se il relay venisse
  compromesso, potrebbe solo parlare il protocollo del demone (che espone azioni di browser, non
  una rete). Con Tailscale il relay sarebbe un nodo della tua tailnet.
- Un solo segreto per macchina (`DAEMON_TOKEN`), creato nella UI e rigenerabile.
- Lo screencast passa comunque dal relay (che è dove arrivano i viewer): la latenza è la stessa.

**Quando preferire Tailscale**: se vuoi raggiungere il Pi anche per altro, o un giorno vuoi un
viewer che si collega diretto al Pi in LAN. Il protocollo è lo stesso: basterebbe far dialogare il
relay verso `ws://pi:porta` invece di accettare la connessione.

## 2. Browser: Google Chrome "vero" + patchright, headful su Xvfb

- **Google Chrome stable** (esiste per Linux arm64): impronta più comune possibile (codec, brand
  "Google Chrome", Widevine). Fallback automatico a Chromium dove Chrome non c'è.
- **patchright** (fork di Playwright che toglie i segnali di automazione: niente
  `Runtime.enable`, niente `navigator.webdriver`, valutazioni in mondi isolati). Lo uso con
  `launchPersistentContext` (profilo su volume) e `viewport: null` (la finestra *è* il viewport,
  nessuna emulazione incoerente), `--kiosk` su Xvfb.
- **Snapshot per l'agente**: `page.ariaSnapshot({ mode: 'ai' })` di Playwright 1.6x, con ref
  stabili (`e12`, `f1e3` negli iframe) risolti da `page.getByRef()`: è lo stesso formato del
  server MCP ufficiale di Playwright, quello su cui i modelli lavorano meglio.
- **Camoufox**: scartato come default perché è Firefox (protocollo Juggler, niente CDP ⇒ niente
  `Page.startScreencast` né `Input.dispatch*`), e la vista live è il cuore del progetto.
- **Lightpanda**: non incluso. Per "letture veloci" c'è già `browser_read` sullo stesso browser,
  che conserva cookie e IP; un secondo motore raddoppierebbe la superficie per un guadagno
  piccolo sul Pi. Facile da aggiungere come tool separato se servirà.
- **Policy gestite di Chrome** (`daemon/docker/chrome-policy.json`): niente salvataggio
  password e carte, niente sync, niente download. Nota: *non* si può disattivare DevTools
  (`DeveloperToolsAvailability`) perché blocca anche il canale CDP del demone — trovato in test.

## 3. Vista live: CDP screencast → WebSocket → canvas

- `Page.startScreencast` (JPEG, solo quando la pagina ridisegna) **solo mentre qualcuno guarda**.
- Controllo di flusso a due livelli: il demone fa `screencastFrameAck` solo quando il socket verso
  il relay si è svuotato (rete lenta ⇒ meno fps, non coda); il relay scarta i frame per il viewer
  che non tiene il passo (il frame successivo lo riallinea).
- Input: coordinate normalizzate 0..1 sul frame (il canvas fa letterbox con `object-fit:
  contain`), `Input.dispatchMouseEvent` con pressioni/rilasci/maschera `buttons` (trascinamenti,
  slider, "tieni premuto" dei captcha), rotella, `Input.dispatchKeyEvent` con `code` e
  `keyCode` reali, `Input.insertText` per incolla/IME/tastiera mobile (campo nascosto con
  sentinella, così anche Backspace di Android funziona).
- **Alternativa valutata — WebRTC (stile neko) su Xvfb**: video più fluido su animazioni
  continue, ma il Pi 5 non ha encoder H.264 hardware: VP8 software a 720p consuma CPU che serve al
  browser. Il screencast CDP costa quasi zero a pagina ferma. Se un giorno servisse, si può
  aggiungere come seconda modalità senza toccare il resto.

## 4. Approvazioni: la guardia nel demone, la decisione all'umano

- La guardia (`daemon/src/guard.ts`, testata) gira **nel demone**, dove ci sono i fatti della
  pagina (etichetta, tipo di campo, form, host del frame). Verdetti: `allow`, `confirm`, `block`.
- `confirm`: l'azione viene **parcheggiata nel demone** con un `pendingId` casuale; il relay
  riceve solo la revisione (riassunto, motivi, screenshot con il target evidenziato). Solo
  `confirm(pendingId)` la esegue, una volta, e solo se l'URL è ancora quello. Il relay non può
  alterarla e il modello non ha nessun tool per approvare.
- Canali di approvazione: card nella chat (MCP App) e sito del relay (passkey). Con
  `APPROVALS_IN_CHAT=false` si approva solo sul sito (vedi [sicurezza](security.md) per il
  perché si potrebbe volerlo).
- Scelta di design: la guardia *chiede di più* piuttosto che di meno. Un "conferma" in più costa
  un tap; un acquisto non voluto costa soldi. Parole e host extra configurabili dal `.env` del Pi.

## 5. UI in Claude: MCP Apps

- Risorsa `ui://homebrowser/live.html` (`text/html;profile=mcp-app`), un unico HTML generato da
  `relay/vite.app.config.ts` con lo stesso componente Svelte della pagina `/live`.
- Tool con UI: `browser_live`, `browser_handoff`, `browser_approval`. Le azioni normali **non**
  hanno UI, altrimenti ogni click aprirebbe un iframe in chat.
- Il pannello ottiene il token monouso chiamando il tool **app-only** `live_session`
  (`_meta.ui.visibility: ["app"]`): il token non passa mai nel testo che il modello legge. CSP
  dichiarata (`connectDomains`) per la WSS verso il relay.
- Fallback per client senza MCP Apps: ogni risultato indica `https://<relay>/live` o
  `/approvals/<id>` (servono login + passkey, quindi il link nel testo non dà accesso a nessuno).

## 6. Più macchine, come i workspace di toolkien

- Tabella `machine` per utente (nome, slug, hash del token) e `mcp_active_machine`
  (utente, client OAuth) → macchina: è `mcp_active_workspace` di toolkien.
- Il consenso OAuth chiede su quale macchina parte il client. `machine_list` mostra le macchine
  con lo stato; `machine_switch` cambia quella attiva. **La conferma è la tool call stessa**: il
  client (o toolkien, se colleghi lì questo server come connettore) chiede all'utente prima di
  eseguirla; qui non c'è una seconda approvazione né elicitation. Ogni cambio finisce nel log.
- Ogni risultato dei tool inizia con `Machine: <nome> (<slug>)`: l'agente sa sempre quale browser
  sta guidando. Approvazioni, handoff, vista live e "controllo umano" sono per macchina.
- Approvazioni di pagamenti/acquisti restano indipendenti dal client: le decide la guardia del
  demone e le confermi tu (card in chat o sito), anche se il client approva tutto in automatico.

## 7. Demone nativo o Docker (`DAEMON_MODE`)

`daemon/.env` → `DAEMON_MODE=native` (default) o `docker`; `pnpm daemon:install` fa la cosa
giusta. Stesso `.env` per entrambi.

- **Nativo (consigliato su Pi e Mac)**: `pnpm daemon:install` scrive un servizio systemd utente
  (Linux) o un LaunchAgent (macOS) che lancia `node src/main.ts` con `daemon/.env`. Usa il
  Chrome già installato, niente immagine da 1,2 GB, avvio in pochi secondi. Su Linux senza
  display parte un Xvfb privato (`:99` o il primo libero); con un display (Mac, desktop) è una
  finestra normale.
- **Rischio**: il browser gira con il tuo utente e può leggere i tuoi file. Le protezioni del
  profilo (niente password/carte salvate, niente download) sono applicate al **profilo dedicato**
  (`~/.local/share/homebrowser/profile`), non come policy di sistema, che toccherebbero anche il
  tuo Chrome personale. Per più isolamento: un utente dedicato (`docs/deploy.md`) o Docker.
- **Docker**: isolamento più forte, immagine con Chrome e font, policy di Chrome gestite.

## 8. Due pezzi, ergonomia

- `compose.relay.yml` per Coolify: variabili magiche `SERVICE_FQDN_*`/`SERVICE_URL_*` per dominio e
  HTTPS, `SERVICE_PASSWORD_*`/`SERVICE_BASE64_*` per i segreti (generati da Coolify), volume per
  il DB SQLite. Funziona anche con `docker compose` liscio e `.env`.
- Il demone: `pnpm daemon:install` (nativo) oppure `compose.daemon.yml` (Docker: nessuna porta,
  volume per il profilo, `shm_size: 1gb`).
- Database: SQLite (libSQL) su volume, non Turso: un solo utente, nessun servizio esterno. Le
  migrazioni girano all'avvio. `DATABASE_URL=libsql://…` resta possibile.

## 9. Identità: un solo proprietario

- Better Auth come in toolkien (plugin `mcp()` = server OAuth 2.1 per i connettori: DCR, PKCE
  S256, token legati alla risorsa `/mcp`, refresh rotanti con rilevamento riuso), ma **un solo
  account**: creato da `/setup` con la chiave owner (`SETUP_TOKEN`), poi passkey. La chiave owner
  resta come recupero. Nessuna email da configurare.
- I client MCP collegati si vedono e si scollegano in *Settings*; lo scollegamento vale subito
  (controllo del grant a ogni richiesta, non alla scadenza del token).
