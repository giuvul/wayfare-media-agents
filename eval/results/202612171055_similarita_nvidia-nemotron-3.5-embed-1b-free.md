# Cache per domande simili: nvidia/nemotron-3.5-embed-1b:free

10 riformulazioni (stessa risposta) e 14 domande quasi uguali con risposta diversa.

| | min | mediana | max |
|---|---|---|---|
| Riformulazioni | 0.571 | 0.838 | 0.935 |
| Domande diverse | 0.639 | 0.829 | 0.938 |

Le due famiglie NON sono separabili. Con la soglia più bassa che non sbaglia mai (0.938) si riconoscono 0 riformulazioni su 10 (0%); con quella che le riconosce tutte (0.571) si servirebbero 14 risposte sbagliate su 14 (100%).

| Similarità | Tipo | Differenza | Domanda A | Domanda B |
|---|---|---|---|---|
| 0.938 | diversa | negazione | Spesa totale includendo il settore Lusso | Spesa totale escludendo il settore Lusso |
| 0.935 | parafrasi |  | Qual è il CPM medio per formato? | Dammi il CPM medio di ogni formato |
| 0.932 | parafrasi |  | Qual è il tasso di scansione QR dei Digital Totem? | Tasso di scansioni QR sui Digital Totem |
| 0.899 | parafrasi |  | Quali sono i 5 inserzionisti che spendono di più? | Top 5 inserzionisti per spesa |
| 0.898 | diversa | numero | Top 5 inserzionisti per spesa | Top 10 inserzionisti per spesa |
| 0.896 | diversa | ordine | I 5 inserzionisti che spendono di più | I 5 inserzionisti che spendono di meno |
| 0.870 | parafrasi |  | Qual è la penale per la cancellazione di una campagna? | Quanto si paga se si cancella una campagna? |
| 0.869 | parafrasi |  | Mostrami il trend mensile delle impression nel 2025 | Andamento mese per mese delle impression erogate nel 2025 |
| 0.849 | diversa | trimestre | CPM medio nel Q1 2026 | CPM medio nel Q2 2026 |
| 0.838 | diversa | metrica | Impression pianificate per formato nel 2025 | Impression erogate per formato nel 2025 |
| 0.834 | diversa | soglia | Campagne con più di 100.000 impression | Campagne con meno di 100.000 impression |
| 0.834 | diversa | anno | Impression erogate a Fiumicino nel 2025 | Impression erogate a Fiumicino nel 2026 |
| 0.824 | diversa | mese | Impression erogate a marzo 2026 | Impression erogate ad aprile 2026 |
| 0.807 | parafrasi |  | Quali formati sono disponibili nelle lounge? | Che formati ci sono nelle lounge degli aeroporti? |
| 0.793 | diversa | metrica | CPM di listino medio per formato | CPM contrattuale medio per formato |
| 0.771 | diversa | anno fiscale | Spesa totale nel FY2025 | Spesa totale nel FY2026 |
| 0.770 | parafrasi |  | Come cambia il dwell medio tra i formati? | Dwell medio per formato |
| 0.749 | parafrasi |  | Qual è la spesa totale per settore? | Quanto hanno speso in totale gli inserzionisti di ogni settore? |
| 0.723 | diversa | aeroporto | Spesa totale a Malpensa nel 2025 | Spesa totale a Fiumicino nel 2025 |
| 0.682 | diversa | segmento | Conversioni del segmento Business nel 2025 | Conversioni del segmento Leisure nel 2025 |
| 0.663 | diversa | aeroporto (codice) | CPM medio a MXP | CPM medio a LIN |
| 0.639 | diversa | formato | Tasso di scansione QR dei Digital Totem | Tasso di scansione QR dei Gate Screen |
| 0.621 | parafrasi |  | Quante impression ha erogato Fiumicino nel 2025? | Impression erogate a FCO nel 2025 |
| 0.571 | parafrasi |  | Quante campagne sono state attive a Malpensa? | Numero di campagne attive su MXP |
