# Assistente Magia Privato — progetto vero e deployabile

Compagnia di studio privata per prestigiatori, in italiano.

- **Assistente IA che parla solo di magia e prestidigitazione**, in italiano, con ricerca web opzionale solo per le domande scritte.
- **Più IA che lavorano insieme** (vedi sotto: collaborazione tra modelli).
- **Voce**: pulsante «Parla» grande, dettatura in italiano, risposta letta a voce in italiano, stati chiari («Ti ascolto» / «Sto pensando» / «Sto parlando»), risposte vocali brevi, riavvio pulito a ogni domanda.
- **Accesso con email + codice** (almeno 6 caratteri), sessione ricordata. Il primo account creato è il **proprietario**; solo il proprietario crea e revoca i **codici ospite**. Ogni email ha il suo **archivio privato** (idee, effetti, link, appunti).
- **Scopri**: ricerca web di risorse di magia con priorità alle fonti italiane, da salvare in archivio.
- **Donazioni** (facoltative, nessun pagamento dentro l'app): «Se vuoi donare qualcosa per sostenere questo progetto, manda un'email a pistacchiomagic@gmail.com».
- Grafica sobria con accento dorato, mobile-first.

## Stack

- **Node.js + Express** (unica dipendenza), **SQLite** integrato in Node (`node:sqlite`, niente dipendenze native).
- Niente framework esotici: `server.js` (backend + API), `public/` (frontend statico).
- I codici d'accesso sono salvati solo come hash (scrypt) nel database. Le chiavi LLM stanno solo in variabili d'ambiente, **mai nel codice**.

## Avvio in locale

Requisiti: **Node.js 24** (consigliato) o Node 22.

```bash
cd progetto-assistente-magia
npm install
cp .env.example .env
# Se vuoi le risposte dell'IA, metti almeno una chiave nel file .env
# (OPENAI_API_KEY, ANTHROPIC_API_KEY o GOOGLE_API_KEY).
# Senza chiave l'app avvisa chiaramente e tutto il resto funziona.
node server.js
```

Poi apri **http://localhost:3000**.

> Con Node 22 usa invece `npm run start:node22` (serve il flag `--experimental-sqlite`).

## Prova in locale (passi verificati)

1. Avvia il server come sopra.
2. Apri http://localhost:3000 — dovresti vedere la schermata di accesso.
3. Clicca **«Prima volta? Crea accesso»**, metti un'email di prova (es. `tu@esempio.it`) e un codice di almeno 6 caratteri (es. `prova123`), poi **«Crea il mio accesso»**. Questo primo account è il **proprietario**.
4. Entra nella scheda **🔑 Accesso**: crea un **codice ospite** per un'altra email di prova (es. `ospite@esempio.it`, codice `ospite123`).
5. Esci, poi rientra con l'email ospite e il suo codice: vedrai solo il suo archivio vuoto, separato dal tuo.
6. Nella scheda **💬 Assistente**, senza chiave IA, la domanda riceve il messaggio chiaro «nessun provider IA impostato»; con una chiave valida, arriva la risposta in italiano.
7. Nella scheda **🗂 Archivio**, salva una scheda di prova e ricarica la pagina: resta salvata.
8. Nella scheda **🧭 Scopri**, cerca ad esempio `forzatura numero`: arrivano risultati web (serve connessione).

## Variabili d'ambiente

| Variabile | Cosa fa | Obbligatoria |
|---|---|---|
| `PORT` | Porta del server (predefinito `3000`) | No |
| `DATA_DIR` | Cartella del database SQLite (predefinito `./data`) | No |
| `SESSION_SECRET` | Segreto per firmare i cookie di sessione — **cambialo in produzione** | Sì, in produzione |
| `OPENAI_API_KEY` | Chiave OpenAI (o provider compatibile) | Almeno una chiave IA |
| `OPENAI_BASE_URL` | Endpoint compatibile OpenAI (predefinito `https://api.openai.com/v1`) | No |
| `OPENAI_MODEL` | Modello OpenAI (predefinito `gpt-4o-mini`) | No |
| `ANTHROPIC_API_KEY` | Chiave Anthropic (Claude) | Almeno una chiave IA |
| `ANTHROPIC_MODEL` | Modello Claude (predefinito `claude-sonnet-4-5`) | No |
| `GOOGLE_API_KEY` | Chiave Google (Gemini) | Almeno una chiave IA |
| `GOOGLE_MODEL` | Modello Gemini (predefinito `gemini-2.5-flash`) | No |
| `LLM_PROVIDERS` | Ordine dei provider, es. `anthropic,openai,google` | No |
| `LLM_PIPELINE` | `true`/`false`: attiva la collaborazione tra modelli | No |
| `LLM_ROLE_RESEARCH` | Provider della fase Ricerca (`openai`, `anthropic`, `google`, `auto`) | No |
| `LLM_ROLE_WRITER` | Provider della fase Scrittura | No |
| `LLM_ROLE_VERIFIER` | Provider della fase Verifica | No |
| `LLM_MAX_REWRITE` | Riscritture massime dopo una verifica bocciata (0–2, predefinito `1`) | No |

Vedi `.env.example` per l'elenco completo.

## Più IA: come lavorano insieme

Le IA **non sono solo alternative**: collaborano in una pipeline di tre fasi, con **fallback automatico per fase**.

```
Domanda (scritta o vocale)
   │
   ▼
┌─────────────────────────────┐
│ FASE 1 — RICERCA            │  Provider: LLM_ROLE_RESEARCH
│ Raccoglie e riassume in     │  (solo se c'è ricerca web attiva)
│ italiano i punti utili dai  │  Se fallisce: si prosegue con i
│ risultati web.              │  risultati grezzi.
└──────────────┬──────────────┘
               ▼
┌─────────────────────────────┐
│ FASE 2 — SCRITTURA          │  Provider: LLM_ROLE_WRITER
│ Scrive la risposta finale   │  A voce: massimo 4 frasi brevi.
│ in italiano, solo di magia. │
└──────────────┬──────────────┘
               ▼
┌─────────────────────────────┐
│ FASE 3 — VERIFICA           │  Provider: LLM_ROLE_VERIFIER
│ Controlla che la risposta   │  Se boccia: la scrittura viene
│ parli solo di magia e che   │  rifatta con le correzioni
│ sia corretta (giudizio in   │  (al massimo LLM_MAX_REWRITE
│ JSON). Se la boccia ancora, │  volte). Se la verifica non
│ risposta di sicurezza.      │  risponde: si consegna la
└──────────────┬──────────────┘  risposta e lo si scrive nei log.
               ▼
         Risposta all'utente
```

- **Fallback per fase**: se il provider assegnato a una fase non risponde (errore di rete, errore del servizio, risposta vuota), la fase riprova in automatico con gli altri provider configurati, in ordine (`LLM_PROVIDERS`).
- **Un solo provider?** Fa tutte e tre le fasi lui: la collaborazione resta (ricerca → scrittura → verifica), cambia solo il modello che la esegue.
- **Pipeline spenta** (`LLM_PIPELINE=false`): una sola chiamata diretta al primo provider configurato.
- **Esempio di configurazione** (`.env`):
  ```env
  OPENAI_API_KEY=...
  ANTHROPIC_API_KEY=...
  GOOGLE_API_KEY=...
  LLM_ROLE_RESEARCH=google
  LLM_ROLE_WRITER=openai
  LLM_ROLE_VERIFIER=anthropic
  ```
  Così Google raccoglie, OpenAI scrive e Claude verifica. Se uno dei tre non risponde, la sua fase passa a un altro provider configurato.
- **Cosa succede se tutto fallisce**: l'utente riceve un messaggio chiaro in italiano («Nessun provider IA ha risposto…»), senza risposte inventate. Se fallisce solo la ricerca, si prosegue con i risultati grezzi; se fallisce solo la verifica, la risposta viene consegnata e il problema resta nei log del server.

### Come aggiungere un provider

1. In `server.js`, aggiungi il nome a `ALL_PROVIDERS`, la chiave a `PROVIDER_KEYS`, il modello a `PROVIDER_MODELS`.
2. Aggiungi un adattatore in `LLM_ADAPTERS` con la stessa firma degli altri: riceve `(messages, voice)` e restituisce il testo della risposta (lancia un errore se fallisce, così scatta il fallback).
3. Aggiungi le variabili in `.env.example` e in questa tabella del README.
4. Il nuovo provider diventa assegnabile a ogni fase con `LLM_ROLE_RESEARCH` / `WRITER` / `VERIFIER` e all'ordine con `LLM_PROVIDERS`.

Gli adattatori già pronti: **OpenAI-compatibile** (vale anche per Azure OpenAI, Ollama, Mistral, Groq e altri endpoint compatibili: basta cambiare `OPENAI_BASE_URL`), **Anthropic** (API Messages), **Google** (Gemini `generateContent`).

## Metterlo online

### Opzione consigliata: Render (gratis per iniziare)

1. Metti il progetto in un repository Git (GitHub/GitLab).
2. Su https://render.com crea un **Web Service** dal repository: il file `render.yaml` incluso configura già build (`npm install`), avvio (`node server.js`) e un **disco persistente** per il database SQLite (senza disco, i dati si perderebbero a ogni riavvio).
3. Nelle **Environment Variables** di Render imposta: `SESSION_SECRET` (stringa lunga casuale), almeno una chiave IA (`OPENAI_API_KEY` e/o `ANTHROPIC_API_KEY` e/o `GOOGLE_API_KEY`), e facoltativamente i modelli e i ruoli della pipeline.
4. Render ti dà un indirizzo `https://assistente-magia-privato.onrender.com`: aprilo da Safari o da qualsiasi browser.
5. **Dominio tuo (facoltativo)**: su Render → Settings → Custom Domain, aggiungi il dominio e segui le istruzioni DNS. Un dominio `.it` costa circa **10–15 €/anno**.

### Alternative

- **Railway** (https://railway.app): simile a Render, deploy da GitHub, aggiungi un volume persistente per la cartella `data` e le stesse variabili d'ambiente. Piano gratuito limitato, poi circa **5 $/mese**.
- **VPS** (es. Hetzner, DigitalOcean, da circa **4–6 €/mese**): installa Node 24, copia il progetto, `npm install`, crea il file `.env`, avvia con `systemd` o `pm2`, metti davanti un reverse proxy (Caddy o Nginx) con HTTPS gratuito (Let's Encrypt). Il `Dockerfile` incluso serve anche qui: `docker build -t assistente-magia .` e `docker run -p 3000:3000 -v ./data:/app/data --env-file .env assistente-magia`.
- **Vercel**: **sconsigliato** per questa app — è serverless e non ha un disco persistente per SQLite, quindi accessi e archivio non sopravvivrebbero. Se proprio vuoi Vercel, dovresti sostituire SQLite con un database esterno (es. Turso o Neon).

### Cosa serve per metterlo online (riepilogo)

| Cosa | Dettagli | Costo indicativo |
|---|---|---|
| Hosting | Render (gratis) / Railway / VPS | 0–6 €/mese |
| Dominio (facoltativo) | `.it` o `.com`, da collegare all'hosting | 10–15 €/anno |
| Chiave IA | Almeno una: OpenAI, Anthropic o Google (a consumo) | Dipende dall'uso; per uso personale, pochi €/mese |
| HTTPS | Incluso su Render/Railway; con Caddy/Nginx gratuito | 0 € |
| Database | SQLite nel disco persistente (incluso) | 0 € |

## Note di sicurezza

- Cambia sempre `SESSION_SECRET` in produzione e non committare mai il file `.env`.
- I codici d'accesso sono hash, ma scegli codici lunghi e non indovinabili per l'account proprietario.
- L'app è pensata per un piccolo club privato: non è un sistema di autenticazione enterprise.
- La ricerca web usa DuckDuckGo senza chiavi; se il servizio non risponde, la ricerca restituisce zero risultati e l'assistente lo dice.
