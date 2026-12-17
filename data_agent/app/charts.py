"""Pulizia dei grafici: scadenza nel tempo e limiti di spazio su disco, controllati periodicamente.

I grafici si cancellano anche quando si elimina la conversazione che li contiene; questa pulizia copre il resto
(conversazioni mai eliminate, come nella demo pubblica). Tre regole, controllate all'avvio e poi ogni
`charts_check_minutes`:

1. scadenza: i PNG più vecchi di `charts_ttl_hours` vengono eliminati;
2. spazio occupato: se i grafici superano `charts_max_mb`, si eliminano i più vecchi finché si torna sotto;
3. spazio libero: se sul disco restano meno di `charts_min_free_mb`, si eliminano i più vecchi finché se ne libera
   abbastanza (o finché non restano grafici: a quel punto lo spazio lo occupa altro, e il log lo segnala).

Una conversazione con un grafico eliminato mostra al suo posto un avviso: codice e tabella restano nella cronologia.
"""

from __future__ import annotations

import contextlib
import logging
import shutil
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

log = logging.getLogger("data_agent.charts")

MB = 1024 * 1024


@dataclass
class DiskReport:
    removed: int  # grafici eliminati per spazio (oltre a quelli scaduti)
    charts: int  # grafici rimasti
    charts_bytes: int  # spazio che occupano
    free_bytes: int  # spazio libero sul disco dopo la pulizia
    low_space: bool  # spazio libero ancora sotto la soglia anche senza più grafici da eliminare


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


def _charts_by_age(charts_dir: Path) -> list[tuple[Path, int]]:
    """PNG con la loro dimensione, dal più vecchio al più recente."""
    found = []
    for path in charts_dir.glob("*.png"):
        try:
            st = path.stat()
        except FileNotFoundError:
            continue
        found.append((st.st_mtime, path, st.st_size))
    return [(path, size) for _, path, size in sorted(found)]


def enforce_disk_limits(charts_dir: Path, max_bytes: int, min_free_bytes: int,
                        disk_free: Callable[[Path], int] = lambda p: shutil.disk_usage(p).free) -> DiskReport:
    """Elimina i grafici più vecchi finché occupano al massimo `max_bytes` e sul disco restano `min_free_bytes`.

    `max_bytes` o `min_free_bytes` a 0 disattivano la rispettiva regola. `disk_free` è sostituibile nei test.
    """
    if not charts_dir.is_dir():
        return DiskReport(0, 0, 0, 0, False)
    charts = _charts_by_age(charts_dir)
    total = sum(size for _, size in charts)
    free = disk_free(charts_dir)
    removed = 0
    while charts and ((max_bytes and total > max_bytes) or (min_free_bytes and free < min_free_bytes)):
        path, size = charts.pop(0)
        with contextlib.suppress(FileNotFoundError):  # eliminato nel frattempo: lo spazio è libero comunque
            path.unlink()
        total -= size
        free += size
        removed += 1
    if removed:
        free = disk_free(charts_dir)  # valore reale, non la stima
    return DiskReport(removed, len(charts), total, free, bool(min_free_bytes and free < min_free_bytes))


def check(charts_dir: Path, ttl_hours: float, max_mb: float, min_free_mb: float) -> DiskReport:
    """Un giro di controllo: scadenza, poi limiti di spazio. Registra nel log ciò che ha fatto."""
    expired = purge_expired(charts_dir, ttl_hours * 3600) if ttl_hours > 0 else 0
    if expired:
        log.info("grafici scaduti eliminati: %d (scadenza %s ore)", expired, ttl_hours)
    report = enforce_disk_limits(charts_dir, int(max_mb * MB), int(min_free_mb * MB))
    if report.removed:
        log.warning("grafici eliminati per spazio: %d (restano %d, %.1f MB; liberi sul disco %.0f MB)",
                    report.removed, report.charts, report.charts_bytes / MB, report.free_bytes / MB)
    if report.low_space:
        log.error("spazio su disco sotto la soglia (%.0f MB liberi, minimo %s MB) anche senza grafici da eliminare",
                  report.free_bytes / MB, min_free_mb)
    return report


def start_janitor(charts_dir: Path, ttl_hours: float, max_mb: float = 0, min_free_mb: float = 0,
                  interval_s: float = 900) -> threading.Event | None:
    """Avvia un thread che controlla subito e poi ogni `interval_s`. Restituisce l'evento che lo ferma.

    Con tutte le regole disattivate (valori a 0) non parte nessun thread.
    """
    if ttl_hours <= 0 and max_mb <= 0 and min_free_mb <= 0:
        return None
    stop = threading.Event()

    def loop() -> None:
        while True:
            try:
                check(charts_dir, ttl_hours, max_mb, min_free_mb)
            except OSError:
                log.exception("pulizia dei grafici non riuscita")  # si riprova al giro successivo
            if stop.wait(interval_s):
                return

    threading.Thread(target=loop, name="charts-janitor", daemon=True).start()
    return stop
