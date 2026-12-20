# 🏗️ Rapporto Cantiere PRO v2.7.1

PWA offline-first per la gestione di rapporti giornalieri di cantiere: cantieri multipli, operatori, attrezzature/veicoli, listino lavorazioni, DDT, foto, calcolo automatico dei costi, riepilogo mensile e sincronizzazione tra dispositivi via export/import JSON.

| | |
|---|---|
| **Versione** | 2.7.1 |
| **Autore** | Lazzaro Serva — [www.graficaesiti.it](http://www.graficaesiti.it/) |
| **Licenza** | Privato – Tutti i diritti riservati |
| **Stack** | HTML/CSS/JS vanilla, IndexedDB, Service Worker |

## Funzionalità principali (v2.7.1)

- Gestione cantieri multipli con selezione del cantiere "attivo"
- Anagrafiche riutilizzabili: operatori, attrezzature/veicoli, listino lavorazioni (con costo e compenso unitario)
- Rapporto giornaliero: meteo, temperatura, avanzamento lavori (%), descrizione, problemi/non conformità, milestone, operatori presenti (con ore), lavorazioni svolte, attrezzature in uso, DDT, visite, foto (ridimensionate automaticamente), note separate per DL/CSE/CSP
- **Ricerca full-text** (icona 🔎 in alto) tra tutti i rapporti di tutti i cantieri, con evidenziazione del termine trovato
- **Promemoria discreto "rapporto non ancora compilato oggi"** per il cantiere attivo (dalle 14:00 in poi)
- Calcolo automatico di costi (manodopera, lavorazioni, attrezzature), ricavi (compensi) e margine, giornaliero e mensile
- Storico rapporti filtrabile per mese
- Riepilogo mensile per cantiere (totali, margine, ore per operatore, giorni di pioggia)
- Stampa PDF (dialog di stampa del browser) del singolo rapporto e del giornale lavori mensile, entrambi con opzione per includere o escludere l'economia (costi/ricavi) dalla stampa
- Giornale dei Lavori mensile in formato giorno-per-giorno (data/meteo, annotazioni, operai e mezzi) con riquadri firma "L'Impresa"/"Il Direttore dei Lavori", simile al modello ufficiale di cantiere
- Creazione al volo di una nuova voce di listino direttamente dal form di compilazione rapporto, senza uscire dal rapporto in corso
- Export JSON: backup completo o solo cantiere attivo
- Import JSON con scelta della strategia sui conflitti (mantieni/sovrascrivi)
- Completamente offline (IndexedDB), Service Worker con banner di aggiornamento non invasivo
- Bottone "Cancella cache e aggiorna versione" per forzare il refresh tecnico senza perdere i dati
- Manuale d'uso integrato molto dettagliato, con indice cliccabile, guida operativa passo-passo pensata anche per chi usa l'app per la prima volta, e sezione Privacy/GDPR
- **Accesso protetto da chiave di attivazione, verificata server-side**: attivazione tramite un piccolo Worker Cloudflare (repository separato `rc-licenze-worker/`), che gestisce le licenze, il limite tentativi/blocco temporaneo e i dati dell'intestatario (ragione sociale, referente) — mai memorizzati nel codice della PWA. L'app resta offline dopo la prima attivazione, con rivalidazione periodica automatica quando c'è rete.
- **Contatore dispositivi per chiave** (di norma 3): Impostazioni → Licenza mostra «N su M»; l'amministratore può rimuovere un dispositivo o azzerarli tutti dal pannello `/admin`.
- **Scadenza offline**: verifica forzata all'avvio se la licenza è scaduta o l'ultimo controllo ha più di 7 giorni; senza rete tolleranza di 14 giorni oltre la scadenza.
- **Date di abilitazione mostrate dopo lo sblocco** e **avviso discreto** quando la licenza scade entro 30 giorni
- **Personalizzazione della licenza**: ragione sociale e nominativo del referente vengono mostrati in Impostazioni → Licenza e riportati automaticamente nell'intestazione dei documenti/PDF esportati.
- **Pannello di amministrazione licenze**: pagina `/admin` del Worker (protetta da password) per creare, modificare, revocare le licenze e assegnare i dati del cliente.

## Struttura repository

```
rapporto-cantiere/
├── index.html
├── style.css
├── app.js
├── manifest.json
├── service-worker.js
├── _headers

├── assets/
│   ├── icon-192.png / icon-512.png (any)
│   ├── icon-192-maskable.png / icon-512-maskable.png
│   ├── apple-touch-icon.png
│   ├── favicon.ico / favicon-16x16.png / favicon-32x32.png
│   └── icon-master.png (sorgente trasparente, per rigenerare il set)
├── LICENSE
├── AUTHORS
├── README.md
├── RINNOVO-LICENZE.md
├── DEPENDENCIES.md · RISK-ASSESSMENT.md · VULNERABILITY-LOG.md   (documenti CRA)
└── CHANGELOG
```

## Utilizzo

1. L'app è servita dal **Worker unico** `rc-licenze-worker` (cartella `public/` = copia di questa PWA): PWA, API di licenza e pannello `/admin` stanno sulla stessa origine. Non aprire `index.html` da file o da GitHub Pages: le chiamate di licenza usano percorsi relativi (`/api/...`).
2. Crea un cantiere e selezionalo come attivo.
3. Popola le anagrafiche (operatori, attrezzature, listino).
4. Registra i rapporti giornalieri: i costi si calcolano automaticamente.
5. Per sincronizzare su un altro dispositivo: Impostazioni → Esporta, poi sull'altro device Impostazioni → Importa.

## Licenza ad attivazione (server-side, Worker Cloudflare)

- Le licenze (chiavi, date di abilitazione, dati dell'intestatario) vivono
  nel Worker `rc-licenze-worker/` (repository/cartella separata), su
  Cloudflare KV — mai nel codice di questa PWA.
- **Attivazione**: la prima volta serve connessione internet: la chiave
  viene inviata al Worker, che risponde con un token di sessione e i dati
  dell'intestatario. Da lì in poi l'app funziona **offline** normalmente.
- **Rivalidazione automatica**: quando c'è rete, l'app ricontrolla la
  licenza in background (non blocca né interrompe il lavoro in corso). Se
  il Worker segnala che non è più valida (scaduta, revocata), lo mostra al
  successivo riavvio dell'app. Il pulsante "Verifica adesso" in
  Impostazioni → Licenza forza un controllo immediato.
- **Rinnovo/revoca**: si fanno dal pannello `/admin` del Worker (protetto
  da password), non serve più ripubblicare la PWA. Vedi
  `rc-licenze-worker/README-DEPLOY.md`.
- **Personalizzazione**: ragione sociale e referente, assegnati a ogni
  licenza dal pannello admin, compaiono in Impostazioni → Licenza e
  nell'intestazione dei documenti/PDF esportati. Trattamento dati
  descritto in `rc-licenze-worker/PRIVACY-LICENZE.md` (bozza da far
  rivedere da un consulente privacy prima dell'uso reale).
- Limite tentativi (5 errati → blocco 15 minuti) applicato lato server,
  non aggirabile da un dispositivo client.
- Impostazioni → Licenza → "Cambia chiave di attivazione" permette di
  reinserire una chiave diversa (richiede connessione).

## Contatore dispositivi (v2.7.1)

- Ogni chiave ha un numero massimo di dispositivi (default 3, da 1 a 20, modificabile dal pannello `/admin`).
- L'app genera un codice casuale per dispositivo (localStorage, chiave separata, mai incluso nei backup JSON).
- Stesso dispositivo = stesso posto: riattivare non ne consuma un altro. Limite raggiunto → messaggio «N su M», senza penalità sul blocco tentativi.
- Dal pannello: «Dispositivi» (elenco), «Rimuovi» (uno) e «Azzera dispositivi» (tutti); revoca, rigenera ed elimina azzerano comunque i dispositivi.

## Ordine di rilascio v2.7.1

1. Rilasciare il Worker v12 (`rc-licenze-worker`, con `public/` già allineata alla PWA 2.7.1) — i client 2.3–2.6 già installati continuano a funzionare (migrazione automatica dei token e contatore).
2. Verificare `https://<worker>/api/ping` → `{"ok":true,"v":"12"}`.
3. Commit di questa PWA nel repository GitHub.

## Documentazione CRA

`DEPENDENCIES.md`, `RISK-ASSESSMENT.md`, `VULNERABILITY-LOG.md` (aggiornati ad ogni release insieme a `APP_VERSION` e `CACHE_NAME`). Supporto sicurezza fino al 20/12/2031. Segnalazioni: sicurezza@graficaesiti.it.

## Note per gli sviluppi futuri (v2.8+)

- Export foto/DDT in ZIP separato (JSZip) invece di base64 inline nel JSON
- Firma digitale (canvas) su rapporto e DDT
- Registro scadenze documenti (DURC, POS, PSC, certificazioni)
- Notifiche PWA per scadenze e promemoria
- Auto-meteo via geolocalizzazione (API Open-Meteo)
- Dettatura vocale nel campo descrizione
