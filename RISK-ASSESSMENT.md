# Valutazione dei rischi — Rapporto Cantiere PRO v2.7.1

- **Superficie di attacco:** la PWA opera offline sul dispositivo dell'utente; non espone porte di rete lato client. Esposti in rete: il Worker (Cloudflare) con le API `/api/activate`, `/api/revalidate` e il pannello `/admin` protetto da password.
- **Dati trattati:** dati di cantiere (cantieri, rapporti, anagrafiche, foto) solo sul dispositivo (IndexedDB), mai inviati. Al server arrivano solo: chiave di attivazione (solo all'attivazione, salvata come hash SHA-256), codice casuale del dispositivo, token di sessione (salvato come hash). Il server conserva ragione sociale, referente, date di validità, numero massimo di dispositivi, elenco dispositivi (codice, data attivazione, ultima verifica) e, per pochi minuti, l'IP per il blocco tentativi.
- **Componenti esterni critici:** vedi `DEPENDENCIES.md` (solo servizi Cloudflare; nessuna libreria di terze parti).
- **Autenticazione:** utenti finali = chiave di attivazione (hash, limite 5 tentativi errati → blocco 15 minuti per IP) + token per dispositivo, un solo token per dispositivo, limite dispositivi per chiave. Amministratore = password unica (confronto a tempo costante, limite 5 tentativi → blocco 15 minuti per IP, segreti di firma ≥ 16 caratteri obbligatori) con token di sessione firmato HMAC, scadenza 12 ore, tenuto solo in memoria.
- **Minacce considerate e mitigazioni:**
  - forza bruta su chiavi e password → blocco per IP lato server;
  - furto di KV/backup → chiavi e token solo come hash;
  - XSS nel pannello admin e nell'app → CSP a nonce (pannello), `esc()` su ogni inserimento, immagini solo `data:image/*`, niente `innerHTML` nel pannello;
  - cache obsoleta del pannello admin/API → esclusioni nel Service Worker, `Cache-Control: no-store` e `X-Robots-Tag` su /api e /admin;
  - input malformati/abusivi → limite dimensione body, validazione di date, lunghezze e tipi;
  - perdita di dati dell'utente → backup JSON manuali, i dati non dipendono dal server;
  - orologio del dispositivo riportato indietro per eludere la scadenza → rilevamento e verifica forzata online.
- **Rischio residuo noto:** la licenza è un controllo commerciale, non un sistema DRM: con i dati già sul dispositivo e senza rete l'app resta usabile fino a 14 giorni dopo la scadenza (tolleranza voluta).
- **Motivazione classificazione:** prodotto non «importante» (Allegato III) né «critico» (Allegato IV) del CRA: applicazione gestionale offline senza funzioni di sicurezza, rete, identità o infrastruttura critica.
- **Finalità prevista e uso ragionevolmente prevedibile (art. 13(3)):** compilazione e consultazione di rapporti giornalieri di cantiere da parte di imprese edili, su smartphone/PC personali o aziendali, anche in assenza di rete.
- **Beni da proteggere:** riservatezza dei dati di cantiere sul dispositivo; integrità e disponibilità del servizio licenze; riservatezza di chiavi e token.
- **Ultimo aggiornamento:** 20/12/2026
