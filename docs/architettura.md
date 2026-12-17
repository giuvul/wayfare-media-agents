# Architettura e decisioni

Questo documento descrive come è fatto il sistema e perché. Per installazione e test vedi il
[README](../README.md); per lo scenario e la coerenza tra handbook e dataset [scenario.md](scenario.md); per il
modello delle minacce [sicurezza.md](sicurezza.md); per la storia delle modifiche il [CHANGELOG](../CHANGELOG.md).

## 1. Componenti

Tre servizi applicativi più un vector store, ciascuno con una responsabilità sola. Gli indirizzi tra servizi
arrivano da variabili d'ambiente, quindi ogni componente può girare sulla stessa macchina, in container
separati o su host diversi senza modifiche al codice.

| Servizio | Responsabilità | Non fa |
|---|---|---|
| Front end (`frontend/`) | Presentazione: chat in streaming, Knowledge Base, Impostazioni | Nessuna logica di dominio, nessun segreto |
| Back end (`backend/`) | Orchestrazione (sceglie lo strumento), RAG, persistenza, impostazioni, unico punto d'accesso per il browser | Non esegue codice generato dall'LLM |
| Data agent (`data_agent/`) | Tutto ciò che tocca il dataset: qualità, pulizia, analisi, grafici | Non è raggiungibile dal browser, non possiede la chiave OpenRouter, in Docker non ha accesso a internet |
| ChromaDB | Vettori e metadati dei passaggi della documentazione | Non calcola gli embedding (li calcola il back end) |

### Contratti tra i servizi

Ogni servizio parla con gli altri solo via HTTP, con JSON in ingresso e in uscita (tranne lo streaming della chat
e le immagini dei grafici). Gli indirizzi arrivano da variabili d'ambiente (`DATA_AGENT_URL`, `CHROMA_URL`,
`OPENROUTER_BASE_URL`, `LLM_PROXY_URL`).

**Front end → back end** (`/api`, unico ingresso per il browser; in Docker nginx inoltra `/api` al back end)

| Endpoint | Uso |
|---|---|
| `POST /api/chat` | Domanda; risposta in streaming SSE con eventi `status`, `tool_start`, `tool_end`, `token`, `final`, `error`. Una sola risposta alla volta per conversazione (409 altrimenti). Nella demo pubblica: header `X-Demo-Pass` se Turnstile è attivo (403 `verifica` senza), 429 `limite` o `budget` oltre i limiti del giorno |
| `GET /api/conversations`, `GET` e `DELETE /api/conversations/:id` | Cronologia. Nella demo pubblica l'elenco contiene solo le conversazioni indicate con `?ids=` (quelle create da quel browser) |
| `GET /api/demo`, `POST /api/demo/verify` | Stato della demo pubblica (attiva, chiave pubblica di Turnstile, domande rimaste); verifica del token Turnstile con Cloudflare, che restituisce il pass firmato per la chat |
| `GET /api/generations?ids=...` | Modello e costo effettivi di una risposta, letti da OpenRouter |
| `GET` e `PUT /api/settings`, `GET /api/models` | Chiave (solo mascherata in lettura), modello linguistico e catalogo |
| `/api/kb/...` | Documenti (lettura, modifica, creazione, eliminazione con reindicizzazione), dataset grezzo e pulito, dizionario, pulizia |
| `/api/embeddings/...` | Catalogo dei modelli di embedding, risorse della macchina, cambio modello |
| `GET /api/charts/:id` | Grafico PNG, inoltrato dal data agent |
| `GET /api/health` | Stato di knowledge base e data agent: 200 se tutto è pronto, 503 con `status: "degraded"` altrimenti |

**Back end → data agent** (rete interna, header `X-Internal-Token` su tutto tranne `/health`)

| Endpoint | Timeout lato back end | Uso |
|---|---|---|
| `POST /analyze` | tempo rimasto al turno + margine, al massimo 75 s | Corpo: `task` (3-4000 caratteri), `timeout_s` e `model` (quello delle Impostazioni). La chiave non viaggia mai verso il data agent. Risposta: `answer`, `code`, `charts`, `table`, `cleaning`, `completa`, `generazioni`, `error` |
| `GET /charts/{id}`, `DELETE /charts/{id}` | 10 s | Grafici di una risposta; eliminati con la conversazione, dopo `CHARTS_TTL_HOURS` o per i limiti di spazio |
| `GET /dataset`, `GET /cleaning`, `POST /cleaning/rebuild`, `GET` e `PUT /dictionary` | 15-30 s | Knowledge Base dei dati |
| `GET /health` | 3 s | `status`: `starting`, `cleaning`, `ready` o `error` |

Il data agent risponde 401 senza token valido, 503 se il dataset non è ancora pronto, 504 se l'analisi supera il
tempo, 409 se una pulizia è già in corso. Il back end traduce questi codici in messaggi per l'utente.

**Data agent → back end** (proxy LLM su `/internal/llm`, fuori da `/api`: nginx non lo pubblica)

| Endpoint | Uso |
|---|---|
| `POST /internal/llm/chat/completions` | Chiamate al modello dell'analista e della pulizia. Il data agent si autentica con il token interno come `Authorization: Bearer`; il back end lo sostituisce con la chiave in uso (Impostazioni o `.env`) e inoltra a OpenRouter. Stato e corpo della risposta tornano invariati, compresi gli errori 401, 402 e 429 |
| `GET /internal/llm/models` | Catalogo pubblico dei modelli (per sapere quali accettano la temperatura), in cache per un'ora |
| `GET /internal/llm/health` | Senza token: il data agent lo usa all'avvio per aspettare il back end prima della prima pulizia |

Il proxy accetta solo questi tre endpoint (gli altri di OpenRouter, come la gestione delle chiavi, non sono
raggiungibili), ha un rate limit di 120 richieste al minuto e interrompe la chiamata a valle se il data agent
smette di aspettare.

**Verso l'esterno**: solo il back end chiama servizi esterni: OpenRouter (chat, embedding, verifica della chiave,
cataloghi, `/generation`, e le chiamate del data agent attraverso il proxy) e, al primo uso di un modello di
embedding locale, Hugging Face. Il data agent non esce dalla rete interna.

## 2. Il percorso di una domanda

```mermaid
sequenceDiagram
  participant U as Front end
  participant B as Back end (orchestratore)
  participant L as LLM (OpenRouter)
  participant R as Retriever + Chroma
  participant D as Data agent
  U->>B: POST /api/chat (SSE)
  B->>L: domanda + cronologia + strumenti
  L-->>B: chiamata cerca_documentazione {motivo, query}
  B-->>U: tool_start (il motivo va nel pannello del ragionamento)
  B->>R: embedding della query, top-k, soglia
  R-->>B: passaggi con sezione e documento
  B-->>U: tool_end (fonti)
  L-->>B: chiamata analizza_dati {motivo, task con la regola per esteso}
  B->>D: POST /analyze (token interno, timeout)
  D->>B: chiamate al modello via /internal/llm (token interno)
  B->>L: stessa richiesta, con la chiave del back end
  L-->>B: risposta
  B-->>D: risposta (codice, poi sintesi)
  D-->>B: sintesi, grafici, tabella, codice, report di pulizia
  B-->>U: tool_end (analisi)
  L-->>B: risposta finale con citazioni [§x.y]
  B-->>U: token... poi final
  B->>B: salva domanda, risposta e passaggi (SQLite)
```

### Orchestratore (`backend/src/agent.js`)

- Agente ReAct con `createAgent` di LangChain.js v1 e due strumenti: `cerca_documentazione` e `analizza_dati`.
  È il modello a decidere quale usare, guidato da regole esplicite nel prompt di sistema: regole → documentazione,
  numeri → analista, regola applicata ai dati → prima la regola con le sue **esclusioni**, poi l'analisi con la
  regola scritta per esteso. Il compito per l'analista deve essere autosufficiente, perché l'analista non ha
  memoria della conversazione.
- Il prompt di sistema sta in `backend/src/prompts/orchestratore.md` (quelli del data agent in
  `data_agent/app/prompts/`): si modifica come testo, senza toccare il codice, e la sua impronta (SHA-256 abbreviato)
  compare nei log di ogni turno. I risultati degli strumenti arrivano al modello delimitati come contenuto
  (`<documento>`, `<risultato_analisi>`), non come istruzioni: vedi [sicurezza.md](sicurezza.md#4-prompt-injection).
- Gli strumenti restituiscono `content_and_artifact`: il testo va al modello, i dati strutturati (fonti,
  grafici, tabelle) vanno all'interfaccia senza passare dal modello.
- Middleware: limite di chiamate al modello per turno (niente loop), retry sugli errori transitori del provider,
  context editing (nelle conversazioni lunghe i vecchi output degli strumenti vengono sostituiti da un segnaposto).
- Memoria per conversazione con un checkpointer SQLite (`thread_id` = id della conversazione).
- **Ragionamento visibile**: ogni strumento ha un parametro `motivo`, una frase per l'utente. Il ragionamento
  viaggia quindi con la chiamata allo strumento e l'interfaccia lo colloca subito nel pannello del ragionamento.
  Come rete di sicurezza, il testo libero del modello viene trattenuto fino a 160 caratteri: se nel frattempo
  arriva una chiamata a uno strumento era un ragionamento e non compare mai come inizio della risposta.

Eventi SSE verso il front end: `status`, `tool_start`, `tool_end`, `token`, `final`, `error`.

**Modello effettivo** (`backend/src/generations.js`). Con i modelli di riserva attivi (`LLM_FALLBACK_MODELS`)
OpenRouter può rispondere con un modello diverso da quello scelto, e la risposta in streaming non lo segnala in
modo affidabile. Ogni chiamata al modello ha però un id di generazione (`gen-...`): il turno raccoglie quelli
dell'orchestratore (id dei messaggi del modello) e quelli dell'analista (restituiti dal data agent in
`generazioni`) e li manda nell'evento `final`, insieme al modello scelto (`requestedModel`). Il front end li
passa a `GET /api/generations`, che interroga l'endpoint gratuito `/generation` di OpenRouter con la chiave del
server e restituisce modello, provider e costo. I dati compaiono su OpenRouter qualche secondo dopo la risposta
(prima: 404), quindi il front end riprova ogni 4 s per circa un minuto; la risposta non aspetta questo controllo.

### Front end (`frontend/src/`)

React senza logica di dominio; lo stato è diviso per provenienza:

- **Chat** (`chat/reducer.js`, `chat/store.js`): il turno in corso vive in uno store esterno a React. Il reducer
  è una funzione pura (stato, azione) che applica gli eventi SSE al messaggio dell'assistente, ed è testato senza
  DOM. Lo store invia il messaggio, gestisce interruzione, errori e il nuovo tentativo dopo la verifica anti-bot,
  e raccoglie i token applicandoli una volta per frame (`requestAnimationFrame`) invece che uno per evento. I
  componenti leggono solo la parte di stato che usano (`useSyncExternalStore`): durante lo streaming si ridisegna
  la conversazione aperta, non `App` né la barra laterale, e i messaggi già completi sono memoizzati
  (`React.memo`). A turno concluso la conversazione passa alla cache del server e lascia lo store.
- **Dati dal server** (`queries.js`, TanStack Query): stato dei servizi ogni 30 s, cronologia, conversazioni
  salvate, modello effettivo (nuovo tentativo ogni 4 s), job di pulizia e cambio di embedding (polling finché sono
  in corso). La cache libera le conversazioni non più aperte dopo 5 minuti, quindi la memoria non cresce con le
  conversazioni visitate.
- **Notifiche** (`toasts.jsx`): gli errori di un'azione (eliminare una conversazione, modificare una cella)
  compaiono nell'interfaccia, non in un `window.alert` che blocca la pagina.

## 3. Documentazione e RAG (`backend/src/rag/`, `backend/src/embeddings/`)

**Indicizzazione.** La fonte canonica è il Markdown in `data/kb/` (modificabile dall'interfaccia); i PDF sono
comunque supportati. Il documento viene diviso nelle sue sezioni seguendo i titoli (numerazione esplicita, come
`## 4.3 Cancellazione`, o automatica), poi in passaggi da 900 caratteri con sovrapposizione di 150 che non
attraversano mai il confine di una sezione. Ogni passaggio porta un'intestazione di contesto
("Handbook › 4.3 Cancellazione") che entra anche nell'embedding, e nei metadati documento, sezione e titolo.
L'indicizzazione è idempotente: un documento invariato (stesso SHA-256) non viene ricalcolato. Le scritture
passano da una coda, una alla volta.

**Ricerca.** Embedding della domanda, top-k (5) per similarità coseno, scarto dei passaggi sotto la soglia di
pertinenza. Il modello riceve i passaggi con l'indicazione di come citarli (`[§4.3]`); l'interfaccia trasforma
le citazioni in pulsanti che aprono il documento sulla sezione.

**Modelli di embedding.** Scelti dall'interfaccia: un modello del catalogo OpenRouter, oppure un modello locale
eseguito con Transformers.js su CPU (E5 Small, E5 Base, BGE-M3), così documenti e domande non escono dal server
per indicizzazione e ricerca.

- Ogni modello ha la sua collection: vettori di modelli diversi non sono confrontabili.
- Il cambio è un'operazione in background (download, caricamento, indicizzazione, verifica) e il nuovo modello
  diventa attivo solo se riesce; altrimenti resta il precedente.
- **Soglia calibrata per modello.** Ogni modello ha una scala di similarità diversa (misurato: E5 restituisce
  valori tra 0,7 e 0,9 per qualsiasi testo, Nemotron tra 0 e 0,6). Al cambio il sistema pone 8 domande
  chiaramente fuori tema e fissa la soglia al 75° percentile delle loro similarità migliori.
- Per i modelli locali il sistema valuta la macchina (CPU, RAM disponibile, disco, piattaforma, limiti del
  container) contro requisiti misurati, e scarica i file in streaming con revisione fissata e SHA-256 verificato.

## 4. Data agent (`data_agent/`)

### Preparazione del dataset

```mermaid
flowchart TD
  A[CSV grezzo + dizionario dati] --> Q[Analisi della qualità<br/>deterministica, tutte le righe]
  Q --> C{Dati e dizionario<br/>invariati?}
  C -- sì --> K[Cache]
  C -- solo i dati --> R[Riesegue il codice già validato]
  C -- no --> G[L'LLM scrive pulisci&#40;df&#41;<br/>da dizionario + analisi]
  R --> V{Controlli superati?}
  G --> S[Esecuzione in sandbox] --> V
  V -- sì --> OK[Dataset pulito in cache<br/>scrittura atomica]
  V -- no, codice riusato --> G
  V -- no, codice nuovo --> E[Errori all'LLM, nuovo tentativo<br/>max 3]
  E --> S
```

1. **Analisi della qualità** (`quality.py`, nessuna AI). Tipi, valori canonici, sinonimi e intervalli plausibili
   vengono letti dal dizionario dati. Ogni anomalia è riportata con numero di righe, esempi (`id_riga` e valore)
   e valore canonico proposto. Sul dataset sintetico ritrova esattamente le 13 anomalie iniettate dal
   generatore (verificato da un test sul ground truth).
2. **Codice di pulizia scritto dall'LLM**, a partire da dizionario e analisi, eseguito nella sandbox.
3. **Doppia verifica.** Controlli di business (`validate`: numero di righe, righe non valide, tipi, plausibilità
   dei CPM...) e la stessa analisi della qualità rieseguita sui dati puliti: le anomalie "bloccanti" devono
   essere zero, anche se presenti in una sola riga. In caso contrario gli errori tornano all'LLM.
4. **Riuso.** Se cambiano solo i dati, si riesegue il codice già validato senza chiamare l'LLM; se non supera più
   i controlli (es. un tipo di anomalia nuovo) si rigenera. Durante l'aggiornamento le analisi continuano sui
   dati precedenti.

### Analisi

Agente ReAct (`create_agent` di LangChain 1.x) con un interprete Python sul DataFrame pulito. Riproduce il
pattern del pandas agent di `langchain-experimental`, pacchetto dismesso a maggio 2026. Se finiscono i passi o
il tempo, un'ultima chiamata senza strumenti produce la risposta con i risultati già ottenuti, invece di perdere
il lavoro. I grafici sono salvati automaticamente come PNG; l'ultima tabella prodotta diventa la vista "Dati".

### Sandbox (`sandbox.py`)

Difesa a più livelli:

- **policy statica sull'AST**: import da una lista chiusa (anche `from ... import`), niente funzioni di lettura o
  scrittura di file, rete, memoria mappata o estensioni C, nessun nome o metodo speciale (`__...__`), nessuna
  stringa che punti a URL o percorsi di sistema;
- **nessuna chiave nel servizio**: il data agent non possiede la chiave OpenRouter, chiama il modello attraverso
  il proxy del back end (sezione 1). In Docker sta su una rete senza uscita verso internet, quindi anche un codice
  che aggirasse la policy non potrebbe mandare dati all'esterno;
- **processo figlio** avviato con `spawn`: non eredita la memoria del server. Il token interno (e la chiave, se
  per errore fosse nell'ambiente) viene tolto dall'ambiente del server all'avvio (`scrub_secret_env`), quindi il
  figlio non lo trova nemmeno in `/proc/self/environ`;
- **limiti del sistema operativo** applicati al figlio dopo il caricamento dei dati: CPU, memoria (3 GB) e
  dimensione dei file scritti (20 MB); output testuale e numero di grafici (4) limitati;
- **canale di ritorno in JSON**: il server non deserializza oggetti arbitrari dal figlio. Gli unici pickle
  (DataFrame del dataset e risultati della pulizia) passano da un unpickler ristretto (`safe_pickle.py`) che
  ammette solo le classi di pandas e NumPy necessarie;
- timeout per esecuzione, mai oltre il tempo rimasto all'analisi; esecuzioni serializzate (alcuni modelli chiamano
  più strumenti in parallelo).

La policy è difesa in profondità; il confine di sicurezza è il processo.

## 5. Persistenza

| Dato | Dove | Note |
|---|---|---|
| Conversazioni, messaggi, impostazioni | `storage/app.db` (SQLite, WAL) | Permessi `0600`: può contenere la chiave impostata dall'interfaccia |
| Memoria dell'agente | `storage/checkpoints.db` | Checkpointer LangGraph, permessi `0600` |
| Modelli di embedding locali | `storage/models/` | Scaricati dall'interfaccia |
| Vettori | ChromaDB | Una collection per modello di embedding |
| Dataset pulito, codice e report | `data_agent/cache/` | Rigenerabile; scritture atomiche |
| Grafici | `data_agent/charts/` | Eliminati con la conversazione, dopo 7 giorni (`CHARTS_TTL_HOURS`) o, dal più vecchio, quando superano 500 MB (`CHARTS_MAX_MB`) o sul disco restano meno di 200 MB liberi (`CHARTS_MIN_FREE_MB`); controllo ogni 15 minuti (`charts.py`) |
| Risposte alla stessa prima domanda | `storage/app.db`, tabella `answer_cache` | 24 ore (`ANSWER_CACHE_TTL_HOURS`), al massimo 500 voci; vedi sotto |

### Cache delle risposte (`backend/src/answerCache.js`)

Le domande frequenti si ripetono uguali ("qual è il listino CPM?", le domande suggerite nella schermata iniziale),
e ogni ripetizione costava un turno completo: ricerca, eventuale analisi, chiamate al modello. La prima domanda di
una conversazione, se identica a una già risposta (a meno di maiuscole, spazi e punteggiatura finale), riceve la
stessa risposta con fonti e passaggi, in qualche decina di millisecondi e senza token. Prova su Claude Haiku 5.5:
da 3,9 s e 7.400 token a 61 ms e zero token.

- **Solo la prima domanda**: un seguito ("e per Malpensa?") dipende dalla cronologia, quindi non è mai
  "la stessa domanda". La risposta servita dalla cache entra comunque nella memoria dell'agente
  (`recordExchange`), così i seguiti hanno il contesto.
- **Chiave**: hash di domanda normalizzata, modello scelto e versione delle impostazioni, modelli di riserva,
  impronta del prompt, modello di embedding e soglia, statistiche e origine del dataset pulito (lette dal data
  agent). Se il data agent è in aggiornamento o non risponde, la cache non si usa.
- **Invalidazione**: ogni modifica riuscita a documenti, dati, dizionario, impostazioni o modello di embedding
  svuota la cache (middleware in `app.js`), oltre alla scadenza.
- **Cosa non entra**: risposte con errori, strumenti falliti o analisi interrotte per limite di passi o tempo.
- Il log del turno riporta `cache: hit | miss | no`; la risposta ha `cached: true` e l'interfaccia lo dice.
- **Perché non anche per le domande simili**: valutato e misurato in [`eval/README.md`](../eval/README.md#cache-per-domande-simili-valutata-e-non-adottata).
  Con tre modelli di embedding, domande con risposta diversa ("Q1"/"Q2", "2025"/"2026", "top 5"/"top 10")
  sono più simili tra loro delle riformulazioni della stessa domanda: nessuna soglia le separa, e una risposta
  sbagliata servita dalla cache costa più di un turno ricalcolato.

## 6. Tempi: catena dei timeout e scadenza del turno

Ogni livello aspetta più a lungo di quello che chiama, così l'errore nasce dove avviene il problema e
risale con un messaggio comprensibile:

front end 150 s > chat nel back end 120 s > chiamata al data agent 75 s > analisi 60 s (+ risposta finale
forzata) > singola esecuzione nella sandbox 15 s.

I limiti fissi non bastano quando un turno chiama l'analista più volte: due analisi da 60 s superano i 120 s
della chat e il lavoro va perso. Per questo la **scadenza del turno viene propagata** (deadline propagation):

1. la chat fissa la scadenza del turno e la passa all'agente (`configurable.deadline`);
2. lo strumento `analizza_dati` concede all'analista il tempo che resta, meno 20 s di riserva per la risposta
   finale dell'orchestratore e 15 s di margine per la chiusura dell'analisi, e al massimo 60 s; se restano meno di 20 s non avvia l'analisi e chiede al modello
   di rispondere con i risultati già ottenuti;
3. il data agent riceve il budget (`timeout_s`) e smette di esplorare con una riserva (15 s, al massimo un quarto
   del budget) per concludere il passo in corso e scrivere la risposta con i risultati parziali;
4. un'analisi interrotta torna con `completa: false` e l'orchestratore riceve l'indicazione di non ripeterla.

Un turno quindi termina sempre entro la sua scadenza, con una risposta completa o con risultati parziali
dichiarati come tali. I tentativi verso il modello sono gestiti da un solo livello (`modelRetryMiddleware`
dell'agente, il client HTTP non ritenta), così i tempi restano prevedibili.

Se un turno viene interrotto (Stop, scadenza, riavvio del server) mentre uno strumento lavora, la memoria
dell'agente resta con una chiamata senza risultato, che i provider rifiutano. Il turno successivo la chiude con
un risultato d'errore prima della nuova domanda (`unansweredToolCalls` in `agent.js`).

### Errori

Il back end distingue due casi. Gli errori 4xx mostrano solo messaggi scritti per l'utente (`HttpError` e le
classi che la estendono, o i dettagli in italiano del data agent), mai i testi interni delle librerie; gli errori
5xx vengono registrati nel log e tradotti da `userFacingError` in un messaggio generico. Gli strumenti
dell'agente non lanciano eccezioni: restituiscono un risultato `ERRORE: ...` che il modello spiega all'utente,
con `ok: false` nell'artefatto per l'interfaccia.

### Log

Back end e data agent scrivono log JSON, una riga per evento, con lo stesso formato (`time`, `level`,
`service`, `msg`, più i campi dell'evento); il livello si sceglie con `LOG_LEVEL` per entrambi.

- **Id di richiesta.** Ogni richiesta HTTP riceve un id (UUID), restituito nell'header `X-Request-Id`. Il back end lo
  passa al data agent, che lo mette nei suoi log e nelle chiamate al modello attraverso il proxy: una domanda si
  segue dal browser fino a OpenRouter cercando un solo id. Un id ricevuto viene riusato solo se ha una forma
  innocua (lettere, cifre, `.-_`, da 8 a 64 caratteri).
- **Una riga per turno** (`turno di chat concluso`): esito, durata, modello, strumenti usati con il loro esito e
  token consumati, separati tra orchestratore e analista dati. Il data agent registra a sua volta inizio e fine di
  ogni analisi, con passi, grafici, durata e token.
- **Niente contenuti.** Della domanda e del compito passato all'analista si registra solo la lunghezza; delle
  richieste HTTP solo metodo, percorso ed esito, senza header né corpo.

### Cosa succede quando qualcosa si guasta

| Guasto | Cosa vede l'utente | Come lo gestisce il sistema |
|---|---|---|
| Data agent spento o non raggiungibile | Le domande sulle regole funzionano; per i dati l'assistente spiega che l'analisi non è disponibile | Lo strumento `analizza_dati` restituisce `ERRORE: ...` invece di lanciare un'eccezione; `/api/health` risponde 503 |
| Data agent ancora in preparazione del dataset | Come sopra, con lo stato della pulizia nella Knowledge Base | `/analyze` risponde 503 finché lo stato non è `ready` |
| Chroma spento | Le domande sui dati funzionano; per le regole l'assistente dice che non può consultare la documentazione | Lo strumento `cerca_documentazione` restituisce un errore gestito; in Docker il back end parte solo dopo Chroma e l'indicizzazione |
| Modello principale saturo o non disponibile | Risponde il modello di riserva, con un avviso sotto la risposta | Fallback di OpenRouter (`LLM_FALLBACK_MODELS`) e retry sugli errori transitori |
| Chiave non valida o credito esaurito | Messaggio che indica di controllare la chiave o ricaricare il credito | `userFacingError` riconosce 401, 402 e 429; per il data agent il proxy inoltra gli stessi codici |
| Back end non ancora avviato quando il data agent prepara i dati | Nessun effetto: il dataset è pronto poco dopo il back end | Prima di generare la pulizia con il modello il data agent aspetta il proxy (`/internal/llm/health`, fino a 10 minuti); se il dataset è in cache non serve il modello |
| Analisi troppo lunga | Risposta con i risultati parziali, dichiarati come tali | Scadenza del turno propagata (vedi sopra); `completa: false` |
| Stop o chiusura della pagina a metà risposta | La conversazione resta utilizzabile | Il turno viene interrotto e la chiamata allo strumento rimasta aperta viene chiusa al turno dopo |
| Riavvio del back end durante una risposta | La risposta in corso resta salvata come interrotta | Spegnimento ordinato: i turni in corso vengono interrotti e salvati, poi il database viene chiuso |
| Modello non raggiungibile durante la prima pulizia del dataset | La Knowledge Base mostra l'errore; un nuovo aggiornamento lo risolve | L'eccezione è catturata: stato `error` senza nulla di bloccato, e la ricostruzione successiva riparte da capo senza riavviare il servizio (`test_robustness.py`) |
| Cache del dataset pulito corrotta (scrittura interrotta, disco pieno) | Nessun effetto, a parte qualche secondo in più all'avvio | Metadati illeggibili valgono come cache assente; dati illeggibili si ricalcolano riusando il codice di pulizia già validato, senza chiamare il modello |
| Errore imprevisto in un'analisi | Per quella domanda l'assistente spiega che l'analisi non è riuscita; le altre in corso proseguono | `/analyze` risponde 500 con un messaggio senza dettagli interni e libera il posto nel limite di concorrenza; lo stack va nel log |
| Errore in una conversazione mentre altre sono in corso | Solo quella conversazione riceve l'errore, e resta usabile | Il turno fallito viene salvato come errore e la conversazione liberata, anche se l'errore avviene nel salvataggio (`concurrency.test.js`) |
| Disco quasi pieno | Le conversazioni più vecchie mostrano un avviso al posto del grafico | Ogni 15 minuti il data agent elimina i grafici più vecchi oltre `CHARTS_MAX_MB` o sotto `CHARTS_MIN_FREE_MB` liberi; se lo spazio manca per altro, lo segnala nel log come errore |

## 7. Deployment

`compose.yaml` avvia cinque servizi: `chroma`, `data-agent`, `ingest` (indicizza la documentazione e termina),
`backend` e `frontend` (nginx con la build statica, che inoltra `/api` al back end senza buffering per lo
streaming). L'ordine è garantito dalle dipendenze: Chroma pronto → indicizzazione completata → back end pronto →
front end.

- Solo il front end è pubblicato, su `127.0.0.1`; gli altri servizi sono raggiungibili solo sulla rete interna.
- Il data agent sta solo sulla rete `isolata` (`internal: true`, nessuna uscita verso internet), condivisa con il
  back end; il back end è anche sulla rete normale per raggiungere OpenRouter. Il compose sovrascrive
  `OPENROUTER_API_KEY` con un valore vuoto per il data agent, così la chiave del `.env` non arriva nel container.
- Utenti non privilegiati, filesystem in sola lettura, nessuna capability, `no-new-privileges`. Si scrive solo
  nei volumi: `storage` (SQLite e modelli locali), `kb`, `dataset`, `analysis-cache`, `charts`, `chroma`.
  Eccezione: l'immagine ufficiale di Chroma gira come root con filesystem scrivibile; ha comunque nessuna
  capability e `no-new-privileges`, e non è raggiungibile dall'esterno.
- nginx aggiunge alle pagine statiche le intestazioni di sicurezza (`Content-Security-Policy` con
  `frame-ancestors 'none'`, `X-Content-Type-Options`, `Referrer-Policy`); le risposte `/api` hanno quelle di helmet.
  I volumi di documentazione e dataset vengono popolati dall'immagine al primo avvio, poi le modifiche fatte
  dall'interfaccia sopravvivono a rebuild e aggiornamenti.
- Immagini Debian (glibc) per back end e data agent, perché il runtime ONNX degli embedding locali non supporta
  musl; i binari ONNX per macOS e Windows vengono rimossi dall'immagine.
- Le variabili che dipendono dal container (indirizzi, porte, percorsi) sono fissate nel compose e prevalgono sul
  `.env`, che contiene solo chiave, modelli e token.
- `TRUST_PROXY=1`: dietro nginx il back end legge l'IP del client da `X-Forwarded-For` per il rate limit. Con un
  altro proxy davanti a nginx (per esempio Cloudflare Tunnel) va aumentato con `TRUST_PROXY_DOCKER`.

### Online: demo pubblica (`backend/src/demo.js`)

Per pubblicare l'app senza autenticazione, `DEMO_MODE=true` la rende una demo da consultare:

- **Sola lettura.** Un middleware su `/api` lascia passare solo la chat, la verifica anti-bot e l'eliminazione di
  una conversazione; ogni altra scrittura risponde 403 con codice `demo`. L'interfaccia nasconde i comandi di
  modifica, ma il controllo vero è nel back end.
- **Conversazioni per visitatore.** Il browser salva nel `localStorage` gli id delle conversazioni che crea e
  chiede solo quelle. Gli id sono UUID casuali: conoscerne uno equivale a esserne il proprietario.
- **Limiti e budget.** Domande al giorno per IP e in totale, contate in memoria e azzerate a mezzanotte UTC.
  Prima di ogni domanda si legge da OpenRouter quanto ha speso la chiave oggi (`usage_daily`, al massimo una
  volta al minuto): oltre `DEMO_DAILY_BUDGET_USD` la chat si ferma fino al giorno dopo.
- **Turnstile.** Con le chiavi di Cloudflare Turnstile, il browser ottiene un token (il widget compare solo se
  serve un'interazione), il back end lo verifica con Cloudflare e rilascia un pass firmato con HMAC, valido due
  ore. Il segreto della firma è generato all'avvio: dopo un riavvio il frontend ripete la verifica da solo.
- **Tetto sul conto.** I contatori ripartono a ogni riavvio: il limite che non si può aggirare è quello di
  credito della chiave su OpenRouter. Per la demo va usata una chiave dedicata con un limite basso.
- **Su Railway.** Stessi servizi, sulla rete privata di Railway invece che sulle reti di compose; nginx risolve il
  back end a ogni richiesta perché a ogni deploy cambia IP. Il data agent non può stare su una rete senza internet:
  resta la sandbox. Configurazione nel README ("Su Railway").

## 8. Decisioni

| Decisione | Motivazione |
|---|---|
| LLM via OpenRouter, API compatibile OpenAI | Vendor-agnostic: modello e provider si cambiano da configurazione o dall'interfaccia. Modelli economici in sviluppo, modelli migliori in produzione |
| Orchestratore in Node.js, analista in Python | Requisito del progetto, ed è la divisione naturale: I/O e streaming in Node, analisi dati nell'ecosistema pandas |
| `createAgent` di LangChain v1 con middleware | Pattern ReAct standard con limiti, retry e gestione del contesto dichiarativi, invece di un ciclo scritto a mano |
| Strumenti con `content_and_artifact` | Il modello riceve solo il testo che gli serve; grafici e tabelle arrivano all'interfaccia senza consumare token |
| Ragionamento come parametro `motivo` degli strumenti | Il testo libero del modello non si distingue dalla risposta finché non arriva la chiamata allo strumento: con un parametro dedicato il ragionamento è riconoscibile subito |
| Pulizia scritta dall'LLM ma verificata deterministicamente | L'AI generalizza a dati nuovi; i controlli garantiscono che il risultato sia corretto e ripetibile (stessi dati, stessi numeri) |
| Analisi della qualità guidata dal dizionario | Le regole stanno in un solo posto, modificabile da chi conosce il business; l'analisi non dipende da ciò che l'LLM nota |
| Markdown come fonte della documentazione | Modificabile dall'interfaccia, versionabile, sezioni precise per le citazioni; il PDF è un'esportazione |
| Una collection per modello di embedding | Cambiare modello non distrugge l'indice precedente: il cambio è reversibile e il ritorno è quasi istantaneo |
| Embedding locali con Transformers.js nel back end | Nessun servizio aggiuntivo; ONNX quantizzato su CPU; catalogo curato perché ogni famiglia richiede pooling e prefissi propri |
| SQLite per cronologia e impostazioni | Persistenza server-side senza un database da gestire; adatto a un uso interno |
| Design system come token CSS, font inclusi nel build | Un solo foglio di stile con variabili per tema chiaro e scuro (palette in `docs/brand/`); font OFL dai pacchetti `@fontsource-variable`, così l'app non dipende da servizi esterni |
| SSE consumato con `fetch` | `EventSource` non supporta POST; `fetch` permette corpo JSON, interruzione e timeout |
| Grafici PNG (matplotlib/seaborn) | Requisito del progetto; la vista "Dati" affianca la tabella con i numeri |
| JavaScript, non TypeScript | Scelta del progetto; i confini sono tipizzati a runtime con zod (back end) e pydantic (data agent) |
| Scadenza del turno propagata agli strumenti | I timeout fissi per livello non impediscono a più chiamate in sequenza di superare il tempo del turno; con la scadenza ogni livello sa quanto tempo gli resta |
| Temperatura 0 solo dove il modello la accetta | Rende ripetibili numeri e codice dell'analista; i modelli più recenti di Anthropic e OpenAI non la accettano e, con `require_parameters`, OpenRouter rifiuterebbe la richiesta. Il supporto si legge dal catalogo OpenRouter |
| Il data agent chiama il modello attraverso un proxy del back end | Il servizio che esegue codice generato non possiede credenziali e non esce su internet; la chiave sta in un solo processo, che è anche l'unico a parlare con l'esterno. Costo: una chiamata HTTP interna in più, trascurabile rispetto ai tempi del modello |
| Modello effettivo letto da OpenRouter dopo la risposta | Il modello che ha risposto si conosce con certezza solo dall'endpoint `/generation`; interrogarlo dopo la risposta non rallenta la chat, e la chiave resta sul server |
| Demo pubblica con limiti invece di un login | Chi valuta il progetto (docenti, recruiter) lo apre da un link senza registrarsi. La spesa resta limitata da più livelli indipendenti: limite di credito della chiave, budget giornaliero, domande per visitatore, Turnstile contro i bot |
| Valutazione end-to-end separata dai test | I test unitari usano un modello finto e sono gratuiti e deterministici; la qualità dell'orchestrazione si misura solo con il modello vero, su casi con risultato atteso |

## 9. Limiti noti

- Nessuna autenticazione degli utenti: uso locale o su rete interna, oppure online come demo pubblica in sola
  lettura (`DEMO_MODE`).
- Il processo della sandbox gira con lo stesso utente del data agent e ne condivide la rete: la policy blocca
  file e rete dal codice generato, ma non è un isolamento a livello di sistema (che richiederebbe un container per
  esecuzione o seccomp). In Docker il filesystem è comunque in sola lettura fuori dai volumi, la rete del data
  agent non esce su internet e nel servizio non c'è la chiave OpenRouter. Resta raggiungibile il token interno,
  che però vale solo sulla rete interna.
- Il modello effettivo si legge con la chiave attuale: per le risposte generate con una chiave poi sostituita
  l'indicatore resta "non disponibile".
- Con i modelli economici le domande che applicano regole articolate ai dati (es. make-good con esclusioni) a
  volte non si concludono nel tempo disponibile: la risposta lo dichiara e riporta i risultati parziali, senza
  inventare numeri (vedi la [valutazione](../eval/README.md)).
- I modelli di embedding locali sono un po' meno precisi di Nemotron sul primo risultato, ma recuperano quasi
  sempre la sezione giusta tra i primi passaggi passati all'agente.
- Con un modello di embedding locale i passaggi recuperati fanno comunque parte del prompt inviato al modello
  linguistico su OpenRouter: non esce la documentazione intera, ma quei passaggi sì.
