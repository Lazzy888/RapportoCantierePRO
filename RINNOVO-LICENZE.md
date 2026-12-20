# 🔑 Rinnovo / revoca delle licenze — dov'è ora questa procedura

A partire dalla v2.0, le licenze sono gestite dal **Worker Cloudflare**
(`rc-licenze-worker/`), non più da un file dentro questa PWA.

- Per rinnovare, revocare, creare una licenza o assegnare i dati di un
  cliente (ragione sociale, referente): pannello **`/admin`** del Worker
  (protetto da password) — nessuna modifica di codice o ripubblicazione
  della PWA necessaria.
- Per la guida completa di deploy e configurazione del Worker: vedi
  `rc-licenze-worker/README-DEPLOY.md`.
- Per l'informativa privacy sui dati associati alle licenze: vedi
  `rc-licenze-worker/PRIVACY-LICENZE.md` (bozza — da far rivedere da un
  consulente privacy prima dell'uso reale).

- **Dispositivi** (v2.7.1): dal pannello `/admin`, pulsante «📱 Dispositivi» per vedere quelli attivi, «Rimuovi» per liberarne uno, «♻️ Azzera dispositivi» per liberarli tutti (il cliente reinserisce la chiave). Il massimo per chiave si imposta nel campo «Dispositivi» (1–20, default 3).
- Un rinnovo (nuova data di fine) non richiede di reinserire la chiave: all'apertura online l'app si riabilita da sola.

> Le versioni precedenti (v1.3/v1.4, mai distribuite) usavano chiavi con
> hash SHA-256 fissi nel codice della PWA (`licenses.js`) e richiedevano
> di ripubblicare l'app per ogni rinnovo. Quell'approccio è stato
> sostituito da questo sistema server-side prima del rilascio.

---

*Rapporto Cantiere PRO — Copyright (c) 2026 Lazzaro Serva - Centola — www.graficaesiti.it*
