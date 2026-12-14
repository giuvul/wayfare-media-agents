"""Scadenza dei grafici: i PNG più vecchi di `charts_ttl_hours` vengono eliminati, così non si accumulano su disco.

I grafici si cancellano anche quando si elimina la conversazione che li contiene; questa pulizia copre il resto
(conversazioni mai eliminate, come nella demo pubblica). Una conversazione più vecchia della scadenza mostra al
posto del grafico un avviso: codice e tabella restano nella cronologia.
"""

from __future__ import annotations

import logging
import threading
import time
from pathlib import Path

log = logging.getLogger("data_agent.charts")


def purge_expired(charts_dir: Path, max_age_s: float, now: float | None = None) -> int:
    """Elimina i PNG modificati più di `max_age_s` secondi fa. Restituisce quanti ne ha eliminati."""
    if not charts_dir.is_dir():
        return 0
    limit = (time.time() if now is None else now) - max_age_s
    removed = 0
    for path in charts_dir.glob("*.png"):
        try:
            if path.stat().st_mtime < limit:
                path.unlink()
                removed += 1
        except FileNotFoundError:  # eliminato nel frattempo (conversazione cancellata)
            continue
    return removed


def start_janitor(charts_dir: Path, ttl_hours: float, interval_s: float = 3600) -> threading.Event | None:
    """Avvia un thread che pulisce subito e poi ogni `interval_s`. Restituisce l'evento che lo ferma."""
    if ttl_hours <= 0:
        return None
    stop = threading.Event()

    def loop() -> None:
        while True:
            try:
                removed = purge_expired(charts_dir, ttl_hours * 3600)
                if removed:
                    log.info("grafici scaduti eliminati: %d (scadenza %s ore)", removed, ttl_hours)
            except OSError:
                log.exception("pulizia dei grafici scaduti non riuscita")
            if stop.wait(interval_s):
                return

    threading.Thread(target=loop, name="charts-janitor", daemon=True).start()
    return stop
