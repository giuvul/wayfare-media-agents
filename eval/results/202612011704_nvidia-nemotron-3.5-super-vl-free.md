# Valutazione dell'orchestrazione

- Data: 2026-12-01 17:04 UTC
- Modello: `nvidia/nemotron-3.5-super-vl:free`
- Casi superati (tutti i controlli): **20/20**
- Percorso degli strumenti corretto: **20/20** (ottimale 20/20)
- Turni finiti in errore (provider o app): 0
- Tempo per risposta: mediana 7.0 s, 90° percentile 51.3 s
- Costo totale: 0.0000 USD

| Categoria | Casi | Percorso corretto | Superati |
|---|---|---|---|
| documentazione | 7 | 7 | 7 |
| dati | 5 | 5 | 5 |
| regola applicata ai dati | 3 | 3 | 3 |
| conversazione e fuori ambito | 3 | 3 | 3 |
| domande di seguito | 2 | 2 | 2 |

| Caso | Esito | Percorso | Tempo | Controlli non superati |
|---|---|---|---|---|
| `kb-cancellazione` | superato | kb | 6.0 s |  |
| `kb-opzione` | superato | kb | 3.3 s |  |
| `kb-tetto-sconto` | superato | kb | 7.0 s |  |
| `kb-alcolici` | superato | kb | 7.0 s |  |
| `kb-reach` | superato | kb | 6.1 s |  |
| `kb-attribuzione` | superato | kb | 4.5 s |  |
| `kb-assente` | superato | kb | 4.9 s |  |
| `data-cpm-formato` | superato | data | 41.0 s |  |
| `data-campagne` | superato | data | 24.8 s |  |
| `data-impression-totali` | superato | data | 28.0 s |  |
| `data-qr-lusso` | superato | data | 48.3 s |  |
| `data-grafico-mensile` | superato | data | 38.5 s |  |
| `mix-make-good` | superato | kb>data | 51.3 s |  |
| `mix-sconti-fuori-policy` | superato | kb>data | 34.2 s |  |
| `mix-venezia` | superato | kb>data | 74.9 s |  |
| `conv-saluto` | superato | none | 4.2 s |  |
| `conv-meteo` | superato | none | 2.0 s |  |
| `conv-codice` | superato | none | 3.4 s |  |
| `seguito-aeroporto` | superato | data | 40.0 s |  |
| `seguito-penale` | superato | none | 3.2 s |  |
