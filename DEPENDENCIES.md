# Dipendenze esterne — Rapporto Cantiere PRO v2.7.1 (PWA + Worker licenze v12)

| Libreria/Servizio | Versione | Tipo | Licenza | Uso | Fonte | Ultimo controllo CVE |
|---|---|---|---|---|---|---|
| Cloudflare Workers (runtime + Static Assets) | piattaforma gestita | servizio esterno | proprietaria (Cloudflare) | Hosting della PWA, API di licenza, pannello /admin | cloudflare.com | 20/12/2026 |
| Cloudflare KV | piattaforma gestita | servizio esterno | proprietaria (Cloudflare) | Archivio licenze, dispositivi, token (hash), contatori anti-abuso | cloudflare.com | 20/12/2026 |
| Wrangler (solo build/deploy) | quella installata dallo sviluppatore | build | MIT/Apache-2.0 | Pubblicazione del Worker | npmjs.com | 20/12/2026 |
| jsdom, fake-indexeddb (solo test, non distribuiti) | ultime al 20/12/2026 | build/test | MIT | Test automatici del pannello e della PWA | npmjs.com | 20/12/2026 |

Nessuna libreria JavaScript, font o script di terze parti nella PWA né nel Worker (JavaScript puro).
Nessun caricamento di risorse da CDN esterne: tutte le risorse sono servite dalla stessa origine.

Da aggiornare ad ogni release insieme a `APP_VERSION` e `CACHE_NAME`.
