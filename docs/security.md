# Sicurezza: modello delle minacce

## Cosa protegge cosa

| Rischio | Difesa |
| --- | --- |
| Qualcuno raggiunge casa tua | Il Pi non ascolta su nessuna porta. Il demone apre solo una WSS in uscita verso il relay. |
| Qualcuno si spaccia per un demone | Token per macchina (`hb_` + 32 byte casuali), salvato solo come SHA-256, mostrato una volta, rigenerabile (il demone vecchio si scollega). Upgrade rifiutato prima dell'handshake. Ogni connessione finisce nel log attività. |
| Un agente passa da una macchina all'altra | `machine_switch` è una tool call come le altre: la approvi nel client (o in toolkien). Agisce solo sulle macchine del tuo account; ogni cambio è nel log. Su qualunque macchina, pagamenti e segreti restano sotto la guardia. |
| Qualcuno usa il tuo browser via MCP | OAuth 2.1 (Better Auth): DCR, PKCE S256 obbligatorio, token di 15 min legati alla risorsa `/mcp`, consenso esplicito, un solo account (passkey o chiave owner). Client scollegabili subito. |
| Qualcuno guarda/usa la vista live | WebSocket aperta solo con un **grant monouso di 2 minuti** (hash in memoria), separato da OAuth e dai cookie: lo chiede il sito (sessione passkey) o il pannello in chat (tool app-only con il token OAuth dell'utente). |
| Il modello paga/compra/invia da solo | La **guardia nel demone** ferma l'azione e la parcheggia; solo l'umano la sblocca (card in chat o sito). Nessun tool di approvazione per il modello. L'azione approvata è quella esatta, una volta, sulla stessa pagina. |
| Il modello vede password e carte | Non può digitarle (bloccato → handoff). Quando le digiti tu, i valori sono **redatti** da snapshot e testo e **mascherati** negli screenshot, anche negli iframe dei provider di pagamento. |
| Prompt injection dalle pagine | Il testo delle pagine è incorniciato come dati non fidati nei risultati dei tool e nelle istruzioni del server; ma la difesa vera è strutturale: anche un agente "convinto" da una pagina non può pagare, inviare o digitare segreti senza di te. Host bloccabili (`BLOCKED_HOSTS`). |
| Il relay viene compromesso | Il relay non ha rotte verso la tua rete; può solo chiedere al demone azioni di browser (di nuovo filtrate dalla guardia nel demone, che il relay non controlla). Profilo senza password salvate. |
| Furto del profilo | Il profilo contiene cookie di sessione: è un segreto. Sta sulla macchina (volume Docker o cartella dati dell'utente); niente password né carte salvate (preferenze del profilo; in Docker anche policy gestite di Chrome). |
| Demone nativo | Chrome gira con il tuo utente e può leggere i tuoi file; i download sono annullati. Per isolarlo: utente dedicato o Docker (`docs/deploy.md`). |

## `APPROVALS_IN_CHAT`: quando metterlo a `false`

Con `true` (default) puoi approvare dalla card nel pannello in chat. Il pannello ottiene il suo
grant chiamando un tool **app-only**: gli host MCP Apps non lo mostrano al modello. Un client che
ignorasse la visibilità `app` (o un agente con una shell, come Claude Code) potrebbe chiamare quel
tool e aprire la WebSocket del viewer, approvando da solo. Se usi client di cui non ti fidi su
questo punto, metti `APPROVALS_IN_CHAT=false`: le approvazioni si fanno solo sul sito del relay,
con passkey, e il pannello in chat mostra il pulsante "Review on the relay site".

## Limiti noti

- La guardia è euristica (parole, importi, host di pagamento, tipi di campo). È tarata per
  chiedere troppo piuttosto che troppo poco e si estende dal `.env` del Pi
  (`GUARD_CONFIRM_WORDS`, `GUARD_PAYMENT_HOSTS`, `BLOCKED_HOSTS`). Un sito con un pulsante "OK"
  che paga senza dirlo non viene riconosciuto: per i siti dove compri spesso, aggiungi parole o
  host.
- La redazione dei segreti riconosce password, campi carta/OTP standard (per tipo, `autocomplete`,
  nome) e tutto ciò che sta negli iframe dei provider di pagamento noti. Un campo carta "fatto in
  casa" senza alcun indizio nel markup non viene riconosciuto né dalla guardia né dalla
  redazione: per questo i dati di pagamento li inserisci sempre tu, in handoff, e l'agente si
  limita a chiedertelo.
- Lo screencast passa dal relay in chiaro *per il relay* (è TLS fino al relay e dal relay al tuo
  browser): chi controlla il VPS vede le pagine mentre le guardi.
