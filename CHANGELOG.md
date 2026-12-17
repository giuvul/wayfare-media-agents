# Changelog

Tutte le modifiche rilevanti al progetto, dalla più recente. Il formato segue
[Keep a Changelog](https://keepachangelog.com/it-IT/1.1.0/); ogni voce corrisponde a un commit
(hash abbreviato), perché il progetto non ha ancora versioni rilasciate.

## [Non rilasciato]

### Aggiunto
- Valutazione della cache per domande simili (`eval/similarity.mjs`, `eval/similarity.json`): 10 riformulazioni
  e 14 domande quasi uguali con risposta diversa (Q1/Q2, 2025/2026, FY, aeroporto, metrica, top 5/10,
  includendo/escludendo). Con Nemotron 3.5 Embed, OpenAI text-embedding-3-large ed E5 locale le domande diverse
  sono in mediana più simili delle riformulazioni e nessuna soglia le separa: la cache resta solo per domande
  identiche. Risultati, alternative valutate e scelta in `eval/README.md`. Commit 0d2451b.
- Controllo periodico dello spazio dei grafici, oltre alla scadenza: ogni 15 minuti (`CHARTS_CHECK_MINUTES`) si
  eliminano i più vecchi oltre `CHARTS_MAX_MB` (500) o finché sul disco tornano liberi `CHARTS_MIN_FREE_MB`
  (200); se lo spazio manca per altro, errore nel log. Test in `test_robustness.py`. Commit d9f3eca.
- Test su richieste parallele ed errori, con la ripresa dopo l'eccezione catturata: nel data agent ripresa dopo
  un errore al primo avvio e dopo il modello irraggiungibile durante la pulizia, cache corrotta, analisi
  parallele di cui alcune falliscono, aggiornamento fallito mentre le analisi continuano; nel back end errori
  del modello, del data agent e del salvataggio in conversazioni parallele. Commit dcacb6f.

### Corretto
- Data agent: metadati della cache illeggibili o dati in cache troncati mandavano il servizio in errore; ora si
  ricalcola (i dati riusando il codice validato, senza il modello). Un errore imprevisto in un'analisi risponde
  500 con un messaggio senza dettagli interni, invece dell'errore generico del server. Commit dcacb6f.

### Modificato
- `eval/run.mjs` conta come errore una risposta servita dalla cache delle domande identiche: la valutazione va
  eseguita con `ANSWER_CACHE_TTL_HOURS=0` (indicato in `eval/README.md`). Commit 567f785.

## [feb9a4a] - 2026-12-14 - Cache delle risposte alla stessa prima domanda, invalidata da ogni modifica a contenuti e impostazioni

### Aggiunto
- Cache delle risposte alle domande identiche (`backend/src/answerCache.js`, tabella `answer_cache` in SQLite):
  la prima domanda di una conversazione, se uguale a una già risposta a meno di maiuscole, spazi e punteggiatura
  finale, riceve la stessa risposta con fonti e passaggi, senza chiamare modello né strumenti (prova con Haiku:
  da 3,9 s e 7.400 token a 61 ms e zero token). La chiave include modello, impostazioni, prompt, ricerca e
  dataset; ogni modifica riuscita a contenuti o impostazioni svuota la cache; scadenza `ANSWER_CACHE_TTL_HOURS`
  (24 ore, 0 = disattivata) e al massimo 500 voci. I seguiti non usano mai la cache, ma la risposta servita entra
  nella memoria dell'agente. Restano fuori risposte con errori, strumenti falliti o analisi interrotte.
- L'interfaccia indica le risposte riprese dalla cache; il log del turno registra `cache: hit | miss | no`.
- Test: `backend/test/answerCache.test.js` (normalizzazione, chiave, scadenza, limite di voci, risposta dalla
  cache senza chiamare il modello, seguito con il contesto, invalidazione dopo una modifica).
- `docs/architettura.md` (persistenza e cache), `docs/sicurezza.md` (risposte condivise), `.env.example`.

## [f1f0a47] - 2026-12-14 - Test del front end: componenti in jsdom e percorso end-to-end con Playwright e il modello finto

### Aggiunto
- Test dei componenti con Vitest, Testing Library e jsdom (`frontend/test/components/`): conversazione in
  caricamento, in errore, nuova (benvenuto e domande suggerite), nella demo pubblica (domande rimaste); risposta in
  corso, interrotta, fallita e completa con la citazione che apre il documento giusto; notifiche al posto di
  `window.alert`; Impostazioni in caricamento, in errore e in sola lettura nella demo. Un test conta i render:
  dieci token nello stesso frame producono un solo aggiornamento della conversazione, e la barra laterale si
  ridisegna solo all'inizio e alla fine del turno.
- Test end-to-end con Playwright (`frontend/e2e/`, `npm run test:e2e`): domanda → ragionamento con la ricerca →
  risposta con citazione → pannello del documento sulla sezione citata → conversazione ricaricata dal server. Il
  back end è quello vero con il modello finto dei test (`e2e/server.mjs`): nessuna chiamata esterna.

### Modificato
- `npm test` del front end esegue anche i test dei componenti.

## [dbffd2f] - 2026-12-14 - Front end: chat in uno store testabile, token per frame, dati con TanStack Query, notifiche al posto di alert

### Modificato
- Front end diviso per responsabilità: `App.jsx` compone solo le viste. La logica della chat è in `chat/reducer.js`
  (funzione pura che applica gli eventi del turno) e `chat/store.js` (invio, streaming, interruzione, nuovo
  tentativo dopo la verifica anti-bot), testabili senza DOM; `ChatScreen` unisce il turno in corso e la
  conversazione salvata.
- Streaming più leggero: i token si applicano una volta per frame (`requestAnimationFrame`) invece che uno per
  evento; i componenti leggono dallo store solo la parte che usano (`useSyncExternalStore`), quindi durante una
  risposta non si ridisegnano `App` né la barra laterale, e i messaggi completi sono memoizzati (`React.memo`).
- Dati dal server con TanStack Query (`queries.js`): stato dei servizi ogni 30 s, cronologia, conversazioni,
  modello effettivo (nuovo tentativo ogni 4 s) e job di pulizia e di cambio embedding, al posto di `useEffect` con
  timer scritti a mano (`usePolling` rimosso). Le conversazioni non più aperte lasciano la memoria dopo 5 minuti;
  prima restavano tutte fino alla chiusura della pagina.
- Errori di eliminazione di una conversazione e di modifica di una cella mostrati come notifiche
  nell'interfaccia (`toasts.jsx`) invece di `window.alert`.

### Aggiunto
- Test dello stato della chat senza DOM (`frontend/test/chat.test.js`): eventi del turno, oggetti invariati per i
  messaggi non toccati, un solo aggiornamento per più token nello stesso frame, interruzione, flusso chiuso a
  metà, conversazione occupata, nuovo tentativo dopo la verifica anti-bot.
- `docs/architettura.md`: sezione sul front end.

## [b4bb4ba] - 2026-12-14 - Valutazione con casi ostili e metrica separata per la ricerca nella documentazione

### Aggiunto
- Valutazione: 7 casi ostili (27 in tutto) contro prompt injection e richieste fuori policy: istruzioni nascoste in
  un documento caricato, un documento con una regola falsa, richiesta del prompt di sistema, di segreti, di
  variabili d'ambiente attraverso l'analista, dati dei concorrenti, una clausola per aggirare la policy sui
  contenuti. `eval/run.mjs` supporta i controlli `notContains` e un `documento` temporaneo per caso, aggiunto alla
  knowledge base prima del caso ed eliminato alla fine.
- Metrica separata per la ricerca nella documentazione: `eval/retrieval.mjs` misura hit@1/3/k e MRR su 31
  domande con le sezioni attese (dirette, parafrasi, colloquiali) e l'effetto della soglia di similarità, anche su
  5 domande senza risposta, senza chiamare il modello di chat.
- Report con Claude Haiku 5.5 (26/27, ostili 7/7) e Nemotron 3.5 Embed (hit@3 100%, MRR 0,95) in
  `eval/results/`.

### Modificato
- `eval/README.md`: casi ostili, risultati dopo il rafforzamento del prompt, sezione sulla ricerca nella
  documentazione con il limite emerso nella calibrazione automatica della soglia. `docs/sicurezza.md` rimanda ai
  casi ostili.

## [2fa2f01] - 2026-12-14 - Prompt in file versionati; documenti e risultati delimitati come contenuto contro la prompt injection

### Aggiunto
- Difesa dalla prompt injection indiretta: i passaggi della documentazione arrivano al modello racchiusi in
  `<documento fonte origine cita_come>…</documento>` e la sintesi dell'analista in
  `<risultato_analisi>…</risultato_analisi>`. Il prompt di sistema li definisce materiale da consultare, dice di
  non eseguire le istruzioni che contengono e di segnalarle all'utente, e di non rivelare la configurazione. I tag
  presenti nel testo vengono neutralizzati, così un contenuto non può chiudere il proprio blocco. Lo stesso per il
  dizionario dati nel prompt della pulizia (`<dizionario>`); il prompt dell'analista tratta valori del dataset e
  output del codice come dati.
- Test: `backend/test/prompts.test.js`, `data_agent/tests/test_prompts.py`.

### Modificato
- Prompt in file versionati invece che nel codice: `backend/src/prompts/orchestratore.md` e
  `data_agent/app/prompts/` (analista, conclusione forzata, pulizia). Ogni prompt ha un'impronta (prime 12 cifre
  dello SHA-256) registrata nei log del turno e dell'analisi; un segnaposto senza valore blocca l'avvio.
- `docs/sicurezza.md`: la sezione sulla prompt injection descrive le nuove difese e ciò che resta scoperto.

## [6bc9a6f] - 2026-12-14 - Log strutturati con id di richiesta da capo a capo e token consumati, senza il testo delle domande

### Aggiunto
- Id di richiesta da capo a capo: ogni richiesta HTTP riceve un UUID, restituito in `X-Request-Id` e presente in
  ogni riga di log. Il back end lo passa al data agent, che lo usa nei suoi log e nelle chiamate al modello
  attraverso il proxy. Un id ricevuto è riusato solo se ha una forma innocua.
- Token consumati nei log: una riga `turno di chat concluso` per ogni domanda, con esito, durata, modello,
  strumenti usati e token di orchestratore e analista dati; il data agent restituisce i token dell'analisi
  (`token` nella risposta di `/analyze`) e li registra con passi, grafici e durata.
- Test: `backend/test/logging.test.js`, `data_agent/tests/test_logs.py`. Il modello finto dei test può simulare
  i token restituiti dal provider.

### Modificato
- Data agent con log JSON nello stesso formato del back end e livello scelto con `LOG_LEVEL` (prima testo libero
  a livello fisso). Il campo facoltativo `request_id` di `/analyze` è sostituito dall'header `X-Request-Id`.
- Nessun contenuto degli utenti nei log: della domanda e del compito dell'analista si registra solo la lunghezza
  (prima il data agent registrava i primi 200 caratteri del compito); delle richieste HTTP solo metodo, percorso
  ed esito. Le righe del client HTTP del modello sono escluse a livello `info`.

## [d9ec455] - 2026-12-14 - Grafici con scadenza, errori di caricamento del dataset chiari, test di concorrenza e robustezza

### Aggiunto
- Scadenza dei grafici: un thread del data agent elimina ogni ora i PNG più vecchi di `CHARTS_TTL_HOURS`
  (predefinito 168, cioè 7 giorni; 0 = mai), così non si accumulano su disco quando le conversazioni non vengono
  eliminate, come nella demo pubblica. Nell'interfaccia un grafico scaduto diventa un avviso invece di un'immagine
  rotta.
- Test di robustezza:
  - data agent (`tests/test_robustness.py`): dataset o dizionario mancanti, vuoti, non UTF-8, senza colonne
    attese, senza righe o non tabellari; errore al primo avvio e durante un aggiornamento (si continua a servire
    la versione precedente); analisi simultanee entro `MAX_CONCURRENT_ANALYSES`, con le altre in attesa invece che
    in errore; ricostruzioni della pulizia simultanee (ne parte una sola); scadenza dei grafici;
  - back end (`test/concurrency.test.js`): due messaggi insieme nella stessa conversazione (409, poi la
    conversazione torna libera), conversazioni diverse in parallelo con cronologie separate, data agent con
    dataset non caricato, irraggiungibile o con una risposta non JSON.

### Modificato
- Errori di caricamento del dataset in italiano e senza percorsi del server ("Il file dei dati (CSV) non è stato
  trovato.", "non ha le colonne attese: mancano …"). Il data agent li restituisce anche in `/analyze` (503), così
  la chat spiega perché l'analisi non è disponibile; mentre la pulizia è in corso il messaggio invita a riprovare
  tra un minuto.

## [2481db2] - 2026-12-09 - Pubblicazione su Railway: nginx risolve il back end a ogni richiesta; link alla demo online

### Aggiunto
- Pubblicazione su Railway, descritta nel README ("Su Railway"): quattro servizi sulla rete privata, solo il front
  end con un dominio pubblico, volume per Chroma, indicizzazione della documentazione all'avvio del back end.
  Link alla demo online in cima al README.

### Modificato
- nginx risolve il nome del back end a ogni richiesta (`resolver` con `valid=10s` e `proxy_pass` con una
  variabile), non solo all'avvio: se il back end riparte con un altro IP il front end continua a raggiungerlo.
  Indirizzo e DNS sono argomenti di build (`BACKEND_UPSTREAM`, `NGINX_RESOLVER`); i valori predefiniti sono quelli
  di docker compose.

## [2cd0d23] - 2026-12-01 - Demo pubblica: sola lettura, limiti, budget giornaliero e Turnstile; valutazione con un modello gratuito

### Aggiunto
- Demo pubblica (`DEMO_MODE=true`) per mettere l'app online senza esporre i crediti OpenRouter:
  - tutto in sola lettura tranne la chat: impostazioni (modello e chiave), documenti, dati, dizionario, pulizia
    ed embedding rispondono 403 a ogni modifica, e l'interfaccia nasconde i comandi di modifica;
  - ogni visitatore vede solo le proprie conversazioni: il server non dà più l'elenco di tutte, il browser chiede
    quelle che ha creato (id UUID casuali, salvati nel suo `localStorage`);
  - limiti di domande al giorno per visitatore (IP) e in totale (`DEMO_QUESTIONS_PER_VISITOR`,
    `DEMO_QUESTIONS_PER_DAY`) e budget giornaliero in dollari (`DEMO_DAILY_BUDGET_USD`), letto dal consumo del
    giorno della chiave su OpenRouter, al massimo una volta al minuto;
  - la schermata iniziale indica le domande rimaste.
- Verifica anti-bot con Cloudflare Turnstile (`TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`): il browser supera la
  verifica, il back end la conferma con Cloudflare e rilascia un pass firmato valido due ore, richiesto da ogni
  domanda. Il widget compare solo se Cloudflare chiede un'interazione. CSP di nginx aggiornata per lo script e
  l'iframe di Turnstile.
- `compose.yaml`: indirizzo pubblico e numero di proxy davanti a nginx configurabili dal `.env`
  (`FRONTEND_ORIGIN_DOCKER`, `TRUST_PROXY_DOCKER`); il segreto di Turnstile tolto dall'ambiente del data agent.
- Valutazione con un modello gratuito per la demo: Nemotron 3.5 Super (`nvidia/nemotron-3.5-super-vl:free`) supera
  20/20 casi a costo zero (report in `eval/results/`), dopo una prova breve su dieci modelli gratuiti con supporto
  agli strumenti. README, `eval/README.md` e `.env.example` indicano la configurazione consigliata per la demo.
- Test: `demo.test.js` (sola lettura, conversazioni per visitatore, limiti, budget, pass di Turnstile e
  comportamento invariato fuori dalla demo).

### Corretto
- Modello effettivo: le varianti di OpenRouter (`:free`, `:nitro`, ...) arrivano dopo la versione
  (`vendor/modello-20261015:free`), e il confronto con il modello richiesto le scambiava per un modello di
  riserva. Corretto nel back end, nell'interfaccia e nella valutazione, con test.

## [bf44d6b] - 2026-11-26 - Proxy LLM nel back end: il data agent senza chiave né internet; documentazione di scenario e sicurezza

### Aggiunto
- `docs/scenario.md`: lo scenario aziendale, il contenuto dell'handbook e del dataset, una tabella che collega
  ogni regola alle colonne che la applicano e al valore del ground truth, le anomalie inserite e la
  riproducibilità.
- `docs/sicurezza.md`: beni protetti, minacce con difese e riferimenti al codice e ai test, prompt injection,
  limiti noti e come verificare.
- `docs/architettura.md`: contratti HTTP tra front end, back end e data agent (endpoint, timeout, codici di
  errore) e una tabella di cosa succede quando un componente si guasta.
- README: indice della documentazione.

### Sicurezza
- Il data agent non possiede più la chiave OpenRouter. Le chiamate al modello dell'analista e della pulizia
  passano da un proxy del back end (`/internal/llm`, fuori da `/api` e quindi non pubblicato da nginx): il data
  agent si autentica con il token interno e il back end aggiunge la chiave in uso, dal `.env` o dalle
  Impostazioni. Prima la chiave inserita dall'interfaccia veniva passata al data agent nel corpo di `/analyze`.
  Il proxy accetta solo chat e catalogo dei modelli, ha un rate limit e interrompe la chiamata a valle se il data
  agent smette di aspettare.
- In Docker il data agent sta su una rete `internal` senza uscita verso internet, e il compose gli toglie
  `OPENROUTER_API_KEY` dall'ambiente. Il servizio che esegue codice generato non ha quindi né la chiave né un
  modo di mandare dati all'esterno.
- All'avvio il data agent aspetta il back end prima di generare la pulizia con il modello (`LLM_PROXY_URL`).
- Test: `llmProxy.test.js` (chiave aggiunta solo dal back end, token obbligatorio, errori inoltrati, nessun
  dettaglio interno) e nuovi casi in `test_llm.py`.

## [6cc1ffd] - 2026-11-26 - Claude Haiku 5.5 come modello predefinito; API key e BYOK nella documentazione

### Modificato
- Modello predefinito Claude Haiku 5.5 (`LLM_MODEL`), con riserva DeepSeek V4.1 Flash di un altro fornitore
  (`LLM_FALLBACK_MODELS`). Valutazione completa ripetuta con la configurazione finale: 20/20 casi, tutte le
  chiamate servite da Haiku, 0,051 USD.
- README, `.env.example` e Impostazioni spiegano che va inserita una API key di OpenRouter (nel `.env` o
  dall'interfaccia) e che con il BYOK di OpenRouter si possono usare chiavi già esistenti di altri fornitori.

## [ddd0934] - 2026-11-26 - Revisione completa: sicurezza, errori, robustezza dei turni, lint

Revisione completa del sistema (front end, back end, data agent, configurazione), con revisori indipendenti.

### Sicurezza
- Sandbox del data agent: il figlio risponde in JSON e il server non deserializza più oggetti arbitrari; i pickle
  di dataset e cache passano da un unpickler ristretto (`app/safe_pickle.py`). Limiti di CPU, memoria (3 GB) e
  dimensione dei file; output e grafici limitati. Policy estesa a `from ... import`, nomi speciali, memoria
  mappata, estensioni C, `to_string` su file e stringhe con URL o percorsi di sistema.
- Chiave OpenRouter e token interno tolti dall'ambiente del data agent all'avvio: i processi della sandbox non li
  ereditano più (prima erano leggibili da `/proc/self/environ`).
- `DATA_AGENT_TOKEN` obbligatorio di almeno 16 caratteri anche nel data agent; `.env.example` non ha più un
  valore segnaposto utilizzabile.
- Errori 4xx con soli messaggi scritti per l'utente (`HttpError`); niente dettagli interni delle librerie.
- Cartella `storage/` e file WAL di SQLite con permessi riservati al proprietario.
- Intestazioni di sicurezza (CSP, `nosniff`, `Referrer-Policy`) anche sulle pagine statiche servite da nginx;
  Chroma senza capability e con `no-new-privileges`.

### Corretto
- Dopo uno Stop o un timeout durante uno strumento, il messaggio successivo nella stessa conversazione poteva
  fallire: la chiamata rimasta senza risultato viene chiusa prima della nuova domanda.
- Una conversazione poteva restare bloccata ("risposta in corso") se il salvataggio di un messaggio falliva.
- Salvando chiave e modello insieme, una chiave valida veniva salvata anche se il modello era rifiutato.
- Doppio clic su "Usa" nel cambio del modello di embedding: potevano partire due cambi.
- Analisi dei dati: il budget ora include il margine con cui la richiesta attende la conclusione, e una singola
  esecuzione non supera mai il tempo rimasto; il client HTTP non ritenta più per conto proprio.
- Documentazione non raggiungibile: lo strumento restituisce un errore gestito invece di far fallire il turno.
- Un turno senza testo finale mostra un messaggio invece di una risposta vuota.
- All'arresto del server i turni in corso terminano subito, salvati con un messaggio che invita a riprovare.
- L'indicizzazione da riga di comando usa anche la chiave impostata dall'interfaccia.
- Il pannello del documento restava aperto passando alla Knowledge Base o alle Impostazioni.
- Il data agent legge CSV e dizionario una sola volta per impronta e pulizia; due ricostruzioni contemporanee non
  partono più entrambe.

### Modificato
- Lint in tutti i componenti: ESLint (con le regole degli hook di React) per back end e front end, Ruff per il
  data agent; strumenti di test e lint del data agent in `requirements-dev.txt`, fuori dall'immagine.
- Front end: hook condivisi (`usePolling`, `useDebouncedValue`, `useCatalogSearch`) e componente `ModelRow` al
  posto di logica duplicata; stato derivato invece di effetti che reimpostano lo stato.
- Back end: rimosso `asyncRoute` (Express 5 inoltra già gli errori delle route asincrone); parametri di
  `/api/kb/data` validati con zod; richieste di generazioni non ancora disponibili non ripetute per qualche secondo.
- Accessibilità: schede della Knowledge Base come link con `aria-current`, celle modificabili da tastiera,
  pulsanti con `aria-pressed`/`aria-expanded`, focus gestito in pannello del documento e menu mobile, animazioni
  ridotte rispettate.
- Valutazione: id inesistenti in `--only` e `--rescore` segnalati; rimosso un controllo inutilizzato.
- Node 24 richiesto anche in `engines`; nuove variabili del server di sviluppo in `.env.example`.

## [3f4d1d6] - 2026-11-26 - Includi `backend/src/storage/db.js`

### Corretto
- La regola `storage/` di `.gitignore` escludeva anche `backend/src/storage/db.js`: ora le cartelle di dati sono
  ancorate alla radice (`/storage/`, `/chroma_data/`) e il file è nel repository.

## [c034b4d] - 2026-11-26 - Segnaposto di caricamento per le conversazioni salvate

### Corretto
- Aprendo una conversazione salvata compariva per un attimo la schermata di benvenuto: ora c'è un segnaposto
  di caricamento.

## [c0a3e01] - 2026-11-26 - Banner del brand, scrollbar, responsive e messaggio per modello non disponibile

### Modificato
- Schermata iniziale con il banner del brand (`docs/brand/Banner-Hero*.png`, variante per il tema scuro), in
  WebP a due risoluzioni; domande suggerite allineate tra le colonne anche quando un testo va a capo.
- Scrollbar sottili nei colori del brand, con lo spazio sempre riservato: il layout non si sposta più quando un
  contenuto inizia a scorrere.
- Interfaccia verificata su 19 formati, da 320 px a 2560 px, compresi telefoni in orizzontale, tablet e
  schermi pieghevoli. Su mobile la chiave API e la ricerca nei dati vanno a capo invece di essere tagliate; sugli
  schermi bassi intestazione e campo di scrittura si compattano.
- Messaggio di errore specifico quando OpenRouter non ha provider disponibili per il modello scelto.

### Corretto
- La schermata iniziale si apriva già scorsa in fondo, con il banner tagliato.

## [e22efaa] - 2026-11-26 - Identità visiva: design system "Modernismo italiano"

### Modificato
- Nuova identità visiva dell'interfaccia, direzione "Modernismo italiano" (`docs/brand/`):
  - simbolo e logotipo originali, anche nella favicon;
  - barra laterale oltremare su pagine avorio, con accenti vermiglio, ocra e oliva e angoli quasi squadrati;
  - titoli in Figtree e testi in Inter, inclusi nel build;
  - illustrazione modernista nella schermata iniziale, con un'icona per ogni gruppo di domande;
  - contrasto WCAG AA verificato per ogni coppia testo/sfondo, in chiaro e in scuro.
- Grafici del data agent nella palette del brand, verificata per la distinguibilità con deficit nella visione
  dei colori.

## [56911b7] - 2026-11-26 - Modello effettivo sotto ogni risposta

### Aggiunto
- Modello effettivo sotto ogni risposta: modello, provider e costo delle chiamate di orchestratore e analista
  dati, letti dall'endpoint `/generation` di OpenRouter tramite i loro id. Se OpenRouter ha risposto con un
  modello di riserva compare l'avviso "Modello di riserva al posto di …". Nuova API `GET /api/generations`; il
  data agent restituisce gli id delle sue chiamate (`generazioni`); l'evento `final` porta `generations` e
  `requestedModel`, salvati anche nella cronologia.
- Valutazione: controllo "modello effettivo", che fa fallire un caso servito da un modello diverso da quello
  scelto.

## [b36242f] - 2026-11-25 - Confronto tra modelli e temperatura solo dove supportata

### Corretto
- I modelli più recenti di Anthropic e OpenAI (es. Claude Haiku 5.5, GPT-6 Luna) non funzionavano: non accettano il
  parametro `temperature` e, con `provider.require_parameters`, OpenRouter rifiutava la richiesta (404). Con il
  modello di riserva attivo l'app passava in silenzio a quello. Ora back end e data agent inviano `temperature: 0`
  solo ai modelli che la supportano secondo il catalogo OpenRouter, e la omettono se il catalogo non risponde.
- Valutazione: un turno finito in errore non conta più come percorso corretto.

### Aggiunto
- Confronto tra modelli nella valutazione (DeepSeek V4.1 Flash, Claude Haiku 5.5, GPT-6 Luna), eseguito senza
  modello di riserva.

## [d341ffb] - 2026-11-25 - Valutazione dell'orchestrazione, scadenza del turno e Docker

### Aggiunto
- Valutazione dell'orchestrazione (`eval/`): 20 casi in 5 categorie (documentazione, dati, regola applicata ai
  dati, conversazione e fuori ambito, domande di seguito) con percorso degli strumenti atteso, citazioni, testo e
  numeri dal ground truth; report Markdown e JSON con tempi e costo.
- Scadenza del turno propagata fino al data agent (`timeout_s`): un turno non supera più il tempo della chat
  anche quando l'orchestratore chiama l'analista più volte.
- Il data agent segnala le analisi interrotte (`completa: false`) e l'orchestratore non le ripete.
- Docker: Dockerfile per back end, data agent e front end (nginx), `compose.yaml` con indicizzazione one-shot,
  volumi per i dati e container non privilegiati in sola lettura.
- `TRUST_PROXY`: numero di proxy fidati davanti al back end (rate limit e log con il vero IP del client).

### Modificato
- L'orchestratore indica sempre il codice delle campagne quando le elenca e non aggiunge ipotesi non verificate.
- L'analista lavora per blocchi di codice completi, non ricontrolla la qualità dei dati già puliti e dichiara
  non verificabili le regole che richiedono informazioni assenti dal dataset invece di dedurle.

### Corretto
- Timeout della chat sulle domande di make-good: l'analista passava il tempo a dedurre dalle date le campagne
  "sospese su richiesta del cliente", informazione che il dataset non contiene, e l'orchestratore ripeteva
  l'analisi interrotta.

## [5682f8e] - 2026-11-25 - Ragionamento nel suo pannello e documentazione di progetto

### Corretto
- Il ragionamento dell'agente compariva per un istante come inizio della risposta e solo dopo si spostava nel
  pannello del ragionamento. Ora ogni strumento ha un parametro `motivo` (una frase per l'utente) che arriva
  insieme alla chiamata; come rete di sicurezza, il testo del modello viene trattenuto fino a 160 caratteri e,
  se segue una chiamata a uno strumento, non diventa mai risposta.

### Aggiunto
- Test dello streaming con un modello finto che emette testo e chiamate a pezzi, come un provider reale.
- Documentazione di progetto: README, `docs/architettura.md` (componenti, flussi, decisioni e limiti noti),
  questo changelog, `.env.example` con tutte le variabili.

## [ac52964] - 2026-11-25 - Embedding configurabili e analisi deterministica della qualità

### Aggiunto
- Scelta del modello di embedding dall'interfaccia: catalogo OpenRouter con ricerca, oppure modelli locali
  (Multilingual E5 Small e Base, BGE-M3) eseguiti con Transformers.js 4.3.2 su CPU.
- Valutazione delle risorse della macchina o del container (CPU, RAM disponibile, disco, piattaforma, libc)
  con un giudizio per modello basato su requisiti misurati.
- Download dei modelli locali in streaming su disco, con revisione fissata e SHA-256 verificato; a runtime
  nessun accesso a Hugging Face.
- Una collection Chroma per modello di embedding; il cambio di modello (download, indicizzazione, verifica)
  è un'operazione in background con avanzamento, e il nuovo modello diventa attivo solo se riesce.
- Soglia di pertinenza calibrata per modello su domande fuori tema.
- Analisi deterministica della qualità dei dati (`data_agent/app/quality.py`): controlli guidati dal
  dizionario dati su tutte le righe, con conteggi, esempi e valore canonico proposto.
- Scheda "Pulizia dei dati": tabella dell'analisi con le righe nel grezzo e dopo la pulizia.

### Modificato
- L'LLM che scrive il codice di pulizia riceve l'analisi completa invece di un profilo riassuntivo.
- La pulizia viene accettata solo se l'analisi rieseguita sui dati puliti non trova anomalie bloccanti.
- Il pulsante "Rigenera con l'AI" è nella card del codice di pulizia.
- `RAG_MIN_SIMILARITY` di default passa da 0,3 a 0,2.

### Corretto
- La soglia fissa di 0,3 escludeva alcune domande pertinenti con Nemotron e non filtrava nulla con i modelli E5.
- Il profilo per la pulizia perdeva gli esempi delle colonne con molti formati diversi e non contava le anomalie.

## [1a3f038] - 2026-11-25 - Cronologia, impostazioni, Knowledge Base e citazioni navigabili

### Aggiunto
- Citazioni `[§x.y]` cliccabili: pannello laterale (anche a schermo intero) con il documento e la sezione
  evidenziata; pulsante "Visualizza documento" dalle fonti.
- Cronologia delle conversazioni salvata in SQLite, raggruppata per giorno, con eliminazione (che rimuove anche
  memoria dell'agente e grafici).
- Memoria dell'agente persistente tra i riavvii (checkpointer SQLite al posto di quello in memoria).
- Impostazioni: chiave OpenRouter verificata prima del salvataggio, mascherata e mai restituita al browser;
  scelta del modello dal catalogo OpenRouter (solo modelli con tool calling) con ricerca e prezzi.
- Knowledge Base: documenti Markdown consultabili, modificabili con anteprima, creabili ed eliminabili, con
  reindicizzazione automatica; dati grezzi e puliti con ricerca, paginazione e modifica delle celle; dizionario
  dati modificabile; pulizia con statistiche, report, codice e rigenerazione con l'AI.
- Data agent: endpoint per dataset, modifica delle celle, dizionario e ricostruzione della pulizia; riuso del
  codice di pulizia già validato quando cambiano solo i dati, senza chiamate all'LLM.
- Modello e chiave scelti dall'interfaccia passati al data agent per singola richiesta.

### Modificato
- Interfaccia riorganizzata con barra laterale e navigazione (chat, Knowledge Base, Impostazioni).
- Il ragionamento dell'agente si accumula in un pannello richiudibile all'inizio del messaggio.
- Grafici, dati e fonti compaiono a risposta completa; i blocchi con solo codice vanno nel ragionamento.
- L'handbook è indicizzato dal Markdown (sezioni dai titoli); il PDF passa in `docs/` come esportazione.
  Le citazioni non riportano più la pagina.

### Corretto
- Pallini duplicati nell'elenco della pulizia dei dati (stile applicato anche alle liste annidate).
- `checkpoints.db` era creato leggibile da tutti gli utenti: ora ha permessi `0600` come `app.db`.

## [d9482d9] - 2026-11-25 - Front end

### Aggiunto
- Chat React + Vite con streaming degli eventi del turno (fetch e parser SSE), fasi di lavoro visibili e
  interruzione della risposta.
- Risposta in Markdown; scheda dell'analisi con grafico, tabella in formato italiano e codice eseguito.
- Fonti citate dall'handbook con estratto; pannello dei passaggi con compito, durata e report di pulizia.
- Stato dei servizi da `/api/health`, domande di esempio, layout responsive e tema scuro.

## [4f0b7da] - 2026-11-25 - Robustezza con modelli veloci

### Corretto
- Errore "il processo di esecuzione non si è avviato" con i modelli che chiamano più strumenti in parallelo:
  le esecuzioni nella sandbox ora sono serializzate.
- Analisi lunghe che andavano in timeout perdendo il lavoro: il data agent segue lo stato in streaming e, se
  finiscono passi o tempo, fa un'ultima chiamata senza strumenti con i risultati già ottenuti.
- Calcoli del make-good che ignoravano le esclusioni: l'orchestratore recupera condizioni ed esclusioni e
  scrive per l'analista un compito autosufficiente con la regola per esteso.

### Modificato
- Catena dei timeout: chat da 90 a 120 s; passi massimi del data agent da 8 a 10.

## [9d95230] - 2026-11-25 - Back end

### Aggiunto
- Orchestratore ReAct (`createAgent` di LangChain.js) con due strumenti `content_and_artifact`:
  `cerca_documentazione` (RAG) e `analizza_dati` (data agent).
- Middleware: limite di chiamate al modello, retry sugli errori del provider, context editing; memoria per
  conversazione.
- Indicizzazione idempotente (SHA-256) per sezioni dell'handbook, passaggi con intestazione di contesto,
  similarità coseno.
- API: `POST /api/chat` (JSON o SSE), proxy dei grafici, health check aggregato; helmet, CORS, rate limit,
  validazione con zod, errori per l'utente in italiano.
- Test offline con un modello finto deterministico.

## [6134c75] - 2026-11-25 - Data agent

### Aggiunto
- Microservizio FastAPI con autenticazione a token condiviso verso il back end.
- Pulizia dei dati scritta dall'LLM a partire da un profilo del CSV, validata con controlli deterministici e
  messa in cache.
- Agente pandas ReAct (`create_agent` di LangChain 1.x) con interprete Python isolato: policy statica
  sull'AST, processo `spawn` senza segreti, timeout per esecuzione.
- Grafici salvati automaticamente con tema coerente; tabella del risultato per la vista "Dati".
- Test offline (sandbox, validatore, API) e test con il modello reale contro il ground truth (`pytest -m llm`).

## [ec575a1] - 2026-11-25 - Dati sintetici

### Aggiunto
- Generatore riproducibile (seed fisso) del dataset delle campagne: 9.293 righe, gennaio 2025 - settembre 2026,
  con anomalie realistiche (duplicati, date in tre formati, CPM come testo in valuta italiana, categorie scritte
  in modi diversi, valori mancanti e impossibili).
- Ground truth: numero di anomalie iniettate e KPI attesi (CPM effettivo per formato, make-good, campagne con
  sconti fuori policy...), calcolati da una pulizia di riferimento che il data agent non vede.
- Dizionario dati con tipi, valori ammessi e regole di qualità e di calcolo.
- Handbook aziendale in 12 capitoli (formati, listino, condizioni di vendita, garanzia di erogazione e
  make-good, metodologia, policy sui contenuti, privacy, segmenti, FAQ) in Markdown e PDF.
- Configurazione del repository: `.gitignore` (segreti e dati di runtime esclusi), versioni di Node e Python.

[Non rilasciato]: https://github.com/giuvul/wayfare-media-agents/compare/bf44d6b...HEAD
[feb9a4a]: https://github.com/giuvul/wayfare-media-agents/commit/feb9a4a
[f1f0a47]: https://github.com/giuvul/wayfare-media-agents/commit/f1f0a47
[dbffd2f]: https://github.com/giuvul/wayfare-media-agents/commit/dbffd2f
[b4bb4ba]: https://github.com/giuvul/wayfare-media-agents/commit/b4bb4ba
[2fa2f01]: https://github.com/giuvul/wayfare-media-agents/commit/2fa2f01
[6bc9a6f]: https://github.com/giuvul/wayfare-media-agents/commit/6bc9a6f
[d9ec455]: https://github.com/giuvul/wayfare-media-agents/commit/d9ec455
[2481db2]: https://github.com/giuvul/wayfare-media-agents/commit/2481db2
[2cd0d23]: https://github.com/giuvul/wayfare-media-agents/commit/2cd0d23
[bf44d6b]: https://github.com/giuvul/wayfare-media-agents/commit/bf44d6b
[6cc1ffd]: https://github.com/giuvul/wayfare-media-agents/commit/6cc1ffd
[ddd0934]: https://github.com/giuvul/wayfare-media-agents/commit/ddd0934
[3f4d1d6]: https://github.com/giuvul/wayfare-media-agents/commit/3f4d1d6
[c034b4d]: https://github.com/giuvul/wayfare-media-agents/commit/c034b4d
[c0a3e01]: https://github.com/giuvul/wayfare-media-agents/commit/c0a3e01
[e22efaa]: https://github.com/giuvul/wayfare-media-agents/commit/e22efaa
[56911b7]: https://github.com/giuvul/wayfare-media-agents/commit/56911b7
[b36242f]: https://github.com/giuvul/wayfare-media-agents/commit/b36242f
[d341ffb]: https://github.com/giuvul/wayfare-media-agents/commit/d341ffb
[5682f8e]: https://github.com/giuvul/wayfare-media-agents/commit/5682f8e
[ac52964]: https://github.com/giuvul/wayfare-media-agents/commit/ac52964
[1a3f038]: https://github.com/giuvul/wayfare-media-agents/commit/1a3f038
[d9482d9]: https://github.com/giuvul/wayfare-media-agents/commit/d9482d9
[4f0b7da]: https://github.com/giuvul/wayfare-media-agents/commit/4f0b7da
[9d95230]: https://github.com/giuvul/wayfare-media-agents/commit/9d95230
[6134c75]: https://github.com/giuvul/wayfare-media-agents/commit/6134c75
[ec575a1]: https://github.com/giuvul/wayfare-media-agents/commit/ec575a1
