// Assistente Magia Privato — server
// Node.js + Express + SQLite (node:sqlite, integrato in Node >= 22).
// Tutto in italiano. Le credenziali reali non vanno MAI nel codice:
// la chiave LLM sta solo in variabile d'ambiente, i codici d'accesso
// sono salvati solo come hash nel database.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const { DatabaseSync } = require('node:sqlite');

// ---- Configurazione da variabili d'ambiente -------------------------------
const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SESSION_SECRET = process.env.SESSION_SECRET || 'cambia-questo-segreto-in-produzione';
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const OPENAI_BASE_URL = (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, '');
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-4o-mini';
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY || '';
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL || 'claude-sonnet-4-5';
const GOOGLE_API_KEY = process.env.GOOGLE_API_KEY || '';
const GOOGLE_MODEL = process.env.GOOGLE_MODEL || 'gemini-2.5-flash';

// Provider LLM configurati, in ordine di preferenza.
// LLM_PROVIDERS="anthropic,openai,google" cambia l'ordine; se non impostato,
// vengono usati nell'ordine openai, anthropic, google, solo quelli con chiave.
// Nessuna chiave sta nel codice: solo variabili d'ambiente.
const ALL_PROVIDERS = ['openai', 'anthropic', 'google'];
const PROVIDER_KEYS = { openai: OPENAI_API_KEY, anthropic: ANTHROPIC_API_KEY, google: GOOGLE_API_KEY };
const PROVIDER_MODELS = { openai: OPENAI_MODEL, anthropic: ANTHROPIC_MODEL, google: GOOGLE_MODEL };
const configuredProviders = (() => {
  const wanted = (process.env.LLM_PROVIDERS || '')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const ordered = wanted.length ? [...wanted, ...ALL_PROVIDERS] : ALL_PROVIDERS;
  const seen = new Set();
  return ordered.filter((p) => ALL_PROVIDERS.includes(p) && !seen.has(p) && seen.add(p) && PROVIDER_KEYS[p]);
})();
const llmConfigured = () => configuredProviders.length > 0;

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));

// ---- Database --------------------------------------------------------------
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  code_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  is_owner INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS guest_codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  created_by INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  title TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'idea',
  content TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  title TEXT NOT NULL DEFAULT 'Nuova sessione',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  sources TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);
`);

// ---- Utilità -----------------------------------------------------------------
const nowIso = () => new Date().toISOString();
const isEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '').trim());

function hashCode(code, salt) {
  return crypto.scryptSync(String(code), salt, 64).toString('hex');
}
function newSalt() { return crypto.randomBytes(16).toString('hex'); }
function newToken() { return crypto.randomBytes(32).toString('hex'); }

function signToken(token) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(token).digest('hex').slice(0, 16);
}
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function setSessionCookie(res, token) {
  const signed = `${token}.${signToken(token)}`;
  res.setHeader('Set-Cookie', `session=${signed}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${30 * 24 * 3600}`);
}
function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', 'session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
}
function authUser(req) {
  const raw = parseCookies(req).session || '';
  const [token, sig] = raw.split('.');
  if (!token || !sig || sig !== signToken(token)) return null;
  const row = db.prepare('SELECT * FROM sessions WHERE token = ?').get(token);
  if (!row || new Date(row.expires_at) < new Date()) return null;
  return db.prepare('SELECT id, email, is_owner, created_at FROM users WHERE id = ?').get(row.user_id) || null;
}
function requireAuth(req, res, next) {
  const user = authUser(req);
  if (!user) return res.status(401).json({ ok: false, error: 'Non sei entrato. Accedi con email e codice.' });
  req.user = user;
  next();
}
function requireOwner(req, res, next) {
  if (!req.user.is_owner) return res.status(403).json({ ok: false, error: 'Solo il proprietario può farlo.' });
  next();
}
function createSession(res, userId) {
  const token = newToken();
  const expires = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, expires);
  setSessionCookie(res, token);
  return token;
}

// ---- Ricerca web (senza chiavi, con priorità alle fonti italiane) ------------
function decodeEntities(s) {
  return String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/<[^>]+>/g, '');
}
async function searchWeb(query) {
  const q = encodeURIComponent(`${query} magia`);
  const urls = [
    `https://html.duckduckgo.com/html/?q=${q}&kl=it-it`,
    `https://lite.duckduckgo.com/lite/?q=${q}&kl=it-it`,
  ];
  const out = [];
  for (const url of urls) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 12000);
      const r = await fetch(url, {
        signal: ctrl.signal,
        headers: { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15', 'Accept-Language': 'it-IT,it;q=0.9' },
      });
      clearTimeout(t);
      if (!r.ok) continue;
      const html = await r.text();
      const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
      let m;
      while ((m = re.exec(html)) && out.length < 8) {
        let href = decodeEntities(m[1]);
        const ud = href.match(/uddg=([^&]+)/);
        if (ud) { try { href = decodeURIComponent(ud[1]); } catch { /* lascia href */ } }
        const title = decodeEntities(m[2]).trim();
        if (title && href.startsWith('http') && !out.some((x) => x.url === href)) {
          out.push({ title, url: href, snippet: '' });
        }
      }
      if (out.length) return out;
    } catch { /* prova il prossimo endpoint */ }
  }
  // Ripiego: Wikipedia in italiano (API libera, senza chiavi). Utile quando
  // DuckDuckGo blocca la richiesta automatica con una pagina di controllo.
  try {
    for (const term of [query, `${query} magia`]) {
      const r = await fetch(`https://it.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(term)}&limit=5&format=json`, {
        headers: { 'User-Agent': 'AssistenteMagia/1.0 (progetto privato)' },
      });
      if (!r.ok) continue;
      const data = await r.json();
      (data[1] || []).forEach((title, i) => {
        const url = (data[3] || [])[i];
        if (title && url && !out.some((x) => x.url === url)) out.push({ title, url, snippet: '' });
      });
      if (out.length) break;
    }
  } catch { /* la ricerca resta vuota */ }
  return out;
}

// ---- Assistente IA (solo magia, solo italiano) -------------------------------
const SYSTEM_PROMPT = `Sei l'assistente di studio privato di un prestigiatore professionista.
Parli solo di magia e prestidigitazione: effetti, tecniche, presentazioni, storia della magia,
costruzione di routine, psicologia dello spettatore, gestione del pubblico, attrezzatura da prestigiatore.
Rispondi sempre in italiano, con tono da collega esperto, concreto e rispettoso dei segreti dell'arte:
non svelare mai un metodo a chi non è un prestigiatore, ma qui parli con un prestigiatore, quindi puoi
discutere metodi e varianti in dettaglio.
Se la domanda non riguarda la magia o la prestidigitazione, dillo gentilmente in italiano e riporta
la conversazione alla magia, senza rispondere all'altro argomento.
Non inventare link o fonti: se usi risultati di ricerca forniti nel messaggio, citali solo se presenti.`;

// ---- Provider LLM ------------------------------------------------------------
// Ogni provider è un adattatore con la stessa firma: (messages, voice) -> testo.
// Per aggiungerne uno nuovo: aggiungi il nome a ALL_PROVIDERS, la chiave a
// PROVIDER_KEYS, il modello a PROVIDER_MODELS e un adattatore qui sotto,
// poi documentalo nel README. Nessuna chiave va mai nel codice.
function fetchWithTimeout(url, options, ms = 60000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  return fetch(url, { ...options, signal: ctrl.signal }).finally(() => clearTimeout(t));
}

const LLM_ADAPTERS = {
  // OpenAI e qualsiasi endpoint compatibile (OpenAI, Azure OpenAI, Ollama, Mistral, Groq, ecc.)
  async openai(messages, voice) {
    const r = await fetchWithTimeout(`${OPENAI_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OPENAI_API_KEY}` },
      body: JSON.stringify({ model: OPENAI_MODEL, messages, temperature: voice ? 0.6 : 0.7 }),
    });
    if (!r.ok) throw new Error(`OpenAI: errore ${r.status}`);
    const data = await r.json();
    const reply = data?.choices?.[0]?.message?.content?.trim();
    if (!reply) throw new Error('OpenAI: risposta vuota');
    return reply;
  },
  // Anthropic (Claude) — API Messages
  async anthropic(messages, voice) {
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n');
    const convo = messages.filter((m) => m.role !== 'system');
    const r = await fetchWithTimeout('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({ model: ANTHROPIC_MODEL, max_tokens: 1024, system, messages: convo }),
    });
    if (!r.ok) throw new Error(`Anthropic: errore ${r.status}`);
    const data = await r.json();
    const reply = (data?.content || []).map((c) => c.text || '').join('').trim();
    if (!reply) throw new Error('Anthropic: risposta vuota');
    return reply;
  },
  // Google Gemini — API generateContent
  async google(messages, voice) {
    const text = messages.map((m) => `${m.role === 'user' ? 'Utente' : m.role === 'assistant' ? 'Assistente' : 'Istruzioni'}: ${m.content}`).join('\n\n');
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GOOGLE_MODEL)}:generateContent?key=${encodeURIComponent(GOOGLE_API_KEY)}`;
    const r = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts: [{ text }] }] }),
    });
    if (!r.ok) throw new Error(`Google: errore ${r.status}`);
    const data = await r.json();
    const reply = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || '').join('').trim();
    if (!reply) throw new Error('Google: risposta vuota');
    return reply;
  },
};

// ---- Collaborazione tra modelli (pipeline) ---------------------------------
// Le IA lavorano INSIEME, non sono solo alternative:
//   FASE 1 — RICERCA: raccoglie e riassume in italiano i punti utili
//            (dai risultati web, se la ricerca è attiva; altrimenti dal testo).
//   FASE 2 — SCRITTURA: scrive la risposta in italiano, solo di magia.
//   FASE 3 — VERIFICA: controlla che la risposta parli solo di magia e
//            che sia corretta e coerente; se la boccia, la scrittura viene
//            rifatta una volta con le correzioni indicate (LLM_MAX_REWRITE).
// Ogni fase ha un provider assegnato (LLM_ROLE_RESEARCH / WRITER / VERIFIER:
// openai, anthropic, google oppure auto). Se il provider di una fase non
// risponde, la fase passa in automatico a un altro provider configurato.
// Se è configurato un solo provider, fa tutte e tre le fasi lui.
const PIPELINE_ON = process.env.LLM_PIPELINE !== 'false';
const MAX_REWRITE = Math.max(0, Math.min(2, Number(process.env.LLM_MAX_REWRITE || 1)));

function roleProvider(role) {
  const wanted = String(process.env[`LLM_ROLE_${role}`] || 'auto').trim().toLowerCase();
  if (wanted !== 'auto' && configuredProviders.includes(wanted)) return wanted;
  return configuredProviders[0] || null;
}

// Chiama un provider; se fallisce, prova gli altri configurati in ordine.
async function callWithFallback(preferred, messages, voice) {
  const order = [];
  if (preferred) order.push(preferred);
  for (const p of configuredProviders) if (!order.includes(p)) order.push(p);
  const errors = [];
  for (const name of order) {
    try {
      const text = await LLM_ADAPTERS[name](messages, voice);
      return { ok: true, text, provider: name };
    } catch (e) {
      errors.push(`${name}: ${e.message}`);
      console.warn(`[pipeline] provider ${name} non ha risposto: ${e.message}`);
    }
  }
  return { ok: false, error: errors.join('; ') };
}

const RESEARCH_PROMPT = `Sei la fase RICERCA di un assistente di magia. Ricevi una domanda e, se presenti, risultati web.
Il tuo unico lavoro: raccogliere i punti utili e riassumerli in italiano in un breve elenco puntato,
solo se riguardano magia e prestidigitazione. Non scrivere la risposta finale, non aggiungere opinioni,
non inventare fatti. Se i risultati non riguardano la magia, scrivi solo: NESSUN DATO UTILE.`;

const WRITER_PROMPT = `Sei la fase SCRITTURA di un assistente di studio per prestigiatori.
Scrivi la risposta finale in italiano, con tono da collega esperto, concreto e rispettoso dei segreti dell'arte.
Usa solo gli appunti di ricerca forniti e la conversazione: non inventare link, fonti o fatti.
Se gli appunti dicono NESSUN DATO UTILE, rispondi solo con quello che sai in generale, senza inventare.`;

const VERIFIER_PROMPT = `Sei la fase VERIFICA di un assistente di magia. Controlla la risposta proposta.
Deve parlare SOLO di magia e prestidigitazione, essere corretta, coerente con la domanda e in italiano.
Rispondi SOLO con un oggetto JSON, senza altro testo:
{"ok": true} se va bene.
{"ok": false, "problemi": ["breve descrizione di ogni problema"]} se c'è anche un solo problema
(argomento fuori dalla magia, errore evidente, incoerenza, risposta non in italiano).
Non riscrivere la risposta, limitati al giudizio.`;

async function askLLM(history, userText, { voice, sources = [] }) {
  if (!llmConfigured()) return { ok: false, noKey: true };
  const used = { research: null, writer: null, verifier: null };
  const shortHistory = history.slice(-10);

  // Se la pipeline è spenta, una sola chiamata diretta (vecchio comportamento).
  if (!PIPELINE_ON) {
    const messages = [{ role: 'system', content: SYSTEM_PROMPT }];
    for (const h of shortHistory) messages.push({ role: h.role, content: h.content });
    messages.push({ role: 'user', content: userText });
    if (voice) messages.push({ role: 'system', content: 'Risposta vocale: massimo 4 frasi brevi, dirette, senza elenchi lunghi e senza link. Solo italiano.' });
    const out = await callWithFallback(configuredProviders[0], messages, voice);
    if (!out.ok) return { ok: false, error: `Nessun provider IA ha risposto (${out.error}). Controlla le chiavi e la connessione.` };
    used.writer = out.provider;
    return { ok: true, reply: out.text, providersUsed: used, pipeline: false };
  }

  // FASE 1 — RICERCA (solo se ci sono risultati web da raccogliere)
  let notes = '';
  if (sources.length) {
    const researchMessages = [
      { role: 'system', content: RESEARCH_PROMPT },
      { role: 'user', content: `Domanda: ${userText}\n\nRisultati web:\n${sources.map((s, i) => `${i + 1}. ${s.title} — ${s.url}`).join('\n')}` },
    ];
    const r = await callWithFallback(roleProvider('RESEARCH'), researchMessages, false);
    if (r.ok) { notes = r.text; used.research = r.provider; }
    else console.warn(`[pipeline] fase RICERCA fallita, proseguo con i risultati grezzi: ${r.error}`);
  }

  // FASE 2 — SCRITTURA (con eventuale riscrittura dopo la verifica)
  const voiceNote = voice ? 'Risposta vocale: massimo 4 frasi brevi, dirette, senza elenchi lunghi e senza link.' : '';
  const buildWriterMessages = (feedback) => {
    const msgs = [{ role: 'system', content: `${SYSTEM_PROMPT}\n\n${WRITER_PROMPT}\n${voiceNote}`.trim() }];
    for (const h of shortHistory) msgs.push({ role: h.role, content: h.content });
    let user = userText;
    if (notes) user += `\n\n[Appunti di ricerca da usare:]\n${notes}`;
    else if (sources.length) user += `\n\n[Risultati web:]\n${sources.map((s, i) => `${i + 1}. ${s.title} — ${s.url}`).join('\n')}`;
    if (feedback) user += `\n\n[La verifica ha bocciato la bozza precedente per questi motivi, correggili: ${feedback}]`;
    msgs.push({ role: 'user', content: user });
    return msgs;
  };

  let reply = '';
  let attempts = 0;
  let feedback = '';
  // eslint-disable-next-line no-constant-condition
  while (true) {
    attempts += 1;
    const w = await callWithFallback(roleProvider('WRITER'), buildWriterMessages(feedback), voice);
    if (!w.ok) return { ok: false, pipeline: true, error: `Nessun provider IA ha risposto nella fase di scrittura (${w.error}). Controlla le chiavi e la connessione.` };
    reply = w.text;
    used.writer = w.provider;
    if (voice) {
      const sentences = reply.split(/(?<=[.!?])\s+/).filter(Boolean);
      if (sentences.length > 4) reply = sentences.slice(0, 4).join(' ');
    }

    // FASE 3 — VERIFICA
    const v = await callWithFallback(roleProvider('VERIFIER'), [
      { role: 'system', content: VERIFIER_PROMPT },
      { role: 'user', content: `Domanda: ${userText}\n\nRisposta proposta:\n${reply}` },
    ], false);
    if (!v.ok) {
      // Se la verifica non risponde, non blocchiamo l'utente: consegniamo
      // la risposta e lo segnaliamo nei log (fail-open documentato nel README).
      console.warn(`[pipeline] fase VERIFICA non disponibile, consegno la risposta senza verifica: ${v.error}`);
      break;
    }
    used.verifier = v.provider;
    let verdict = null;
    try { verdict = JSON.parse(v.text.replace(/```json|```/g, '').trim()); } catch { verdict = null; }
    if (!verdict || verdict.ok) break;
    feedback = (verdict.problemi || ['Risposta non conforme']).join('; ');
    if (attempts > MAX_REWRITE) {
      // Dopo i tentativi, risposta di sicurezza: mai consegnare testo fuori tema.
      reply = 'Su questo posso aiutarti solo se riguarda la magia o la prestidigitazione: dimmi pure l\u2019effetto, la tecnica o la routine su cui stai lavorando e ne parliamo.';
      break;
    }
    console.warn(`[pipeline] verifica bocciata, riscrivo: ${feedback}`);
  }

  return { ok: true, reply, providersUsed: used, pipeline: true };
}

// ---- App ---------------------------------------------------------------------
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    llmConfigured: llmConfigured(),
    providers: configuredProviders,
    primaryProvider: configuredProviders[0] || null,
    models: Object.fromEntries(configuredProviders.map((p) => [p, PROVIDER_MODELS[p]])),
  });
});

app.get('/api/me', (req, res) => {
  const user = authUser(req);
  if (!user) return res.json({ ok: true, user: null });
  res.json({ ok: true, user });
});

// Accesso: crea il primo account (proprietario) oppure usa un codice ospite.
app.post('/api/auth', (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const code = String(req.body.code || '');
  const mode = req.body.mode === 'crea' ? 'crea' : 'entra';
  if (!isEmail(email)) return res.status(400).json({ ok: false, error: 'Metti un indirizzo email valido.' });
  if (code.length < 6) return res.status(400).json({ ok: false, error: 'Il codice deve avere almeno 6 caratteri.' });

  const existing = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (mode === 'entra') {
    if (!existing) return res.status(400).json({ ok: false, error: 'Nessun accesso con questa email. Usa «Prima volta? Crea accesso».' });
    if (hashCode(code, existing.salt) !== existing.code_hash) {
      return res.status(400).json({ ok: false, error: 'Codice sbagliato. Riprova.' });
    }
    createSession(res, existing.id);
    return res.json({ ok: true, user: { id: existing.id, email: existing.email, is_owner: Boolean(existing.is_owner) } });
  }

  // mode crea
  if (existing) return res.status(400).json({ ok: false, error: 'Questa email ha già un accesso. Usa «Entra».' });
  const totalUsers = db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  let isOwner = 0;
  if (totalUsers === 0) {
    isOwner = 1; // il primo account è il proprietario
  } else {
    const gc = db.prepare('SELECT * FROM guest_codes WHERE email = ? AND revoked = 0 AND used = 0 ORDER BY id DESC').get(email);
    if (!gc || hashCode(code, gc.salt) !== gc.code_hash) {
      return res.status(403).json({ ok: false, error: 'Per creare un accesso serve un codice ospite creato dal proprietario per questa email.' });
    }
    db.prepare('UPDATE guest_codes SET used = 1 WHERE id = ?').run(gc.id);
  }
  const salt = newSalt();
  const info = db.prepare('INSERT INTO users (email, code_hash, salt, is_owner, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(email, hashCode(code, salt), salt, isOwner, nowIso());
  createSession(res, Number(info.lastInsertRowid));
  res.json({ ok: true, user: { id: Number(info.lastInsertRowid), email, is_owner: Boolean(isOwner) }, owner: Boolean(isOwner) });
});

app.post('/api/logout', (req, res) => {
  const raw = parseCookies(req).session || '';
  const [token] = raw.split('.');
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  clearSessionCookie(res);
  res.json({ ok: true });
});

app.post('/api/change-code', requireAuth, (req, res) => {
  const current = String(req.body.current || '');
  const next = String(req.body.next || '');
  if (next.length < 6) return res.status(400).json({ ok: false, error: 'Il nuovo codice deve avere almeno 6 caratteri.' });
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
  if (hashCode(current, user.salt) !== user.code_hash) {
    return res.status(400).json({ ok: false, error: 'Il codice attuale non è corretto.' });
  }
  const salt = newSalt();
  db.prepare('UPDATE users SET code_hash = ?, salt = ? WHERE id = ?').run(hashCode(next, salt), salt, req.user.id);
  res.json({ ok: true });
});

// Codici ospite (solo proprietario)
app.get('/api/guest-codes', requireAuth, requireOwner, (req, res) => {
  const rows = db.prepare('SELECT id, email, revoked, used, created_at FROM guest_codes ORDER BY id DESC').all();
  res.json({ ok: true, codes: rows });
});
app.post('/api/guest-codes', requireAuth, requireOwner, (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const code = String(req.body.code || '');
  if (!isEmail(email)) return res.status(400).json({ ok: false, error: 'Metti un indirizzo email valido.' });
  if (code.length < 6) return res.status(400).json({ ok: false, error: 'Il codice ospite deve avere almeno 6 caratteri.' });
  const salt = newSalt();
  const info = db.prepare('INSERT INTO guest_codes (email, code_hash, salt, created_by, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(email, hashCode(code, salt), salt, req.user.id, nowIso());
  res.json({ ok: true, id: Number(info.lastInsertRowid) });
});
app.post('/api/guest-codes/:id/revoke', requireAuth, requireOwner, (req, res) => {
  db.prepare('UPDATE guest_codes SET revoked = 1 WHERE id = ?').run(req.params.id);
  // Chiude anche le sessioni di quell'ospite
  const u = db.prepare('SELECT id FROM users WHERE email = (SELECT email FROM guest_codes WHERE id = ?)').get(req.params.id);
  if (u) db.prepare('DELETE FROM sessions WHERE user_id = ?').run(u.id);
  res.json({ ok: true });
});

// Archivio personale (ogni email vede solo il suo)
app.get('/api/notes', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT * FROM notes WHERE user_id = ? ORDER BY updated_at DESC').all(req.user.id);
  res.json({ ok: true, notes: rows });
});
app.post('/api/notes', requireAuth, (req, res) => {
  const { title, type, content, url } = req.body;
  if (!String(title || '').trim()) return res.status(400).json({ ok: false, error: 'Metti un titolo alla scheda.' });
  const t = nowIso();
  const info = db.prepare('INSERT INTO notes (user_id, title, type, content, url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(req.user.id, String(title).trim(), ['idea', 'effetto', 'link', 'appunto'].includes(type) ? type : 'idea', String(content || ''), String(url || ''), t, t);
  res.json({ ok: true, id: Number(info.lastInsertRowid) });
});
app.put('/api/notes/:id', requireAuth, (req, res) => {
  const { title, type, content, url } = req.body;
  const r = db.prepare('UPDATE notes SET title = ?, type = ?, content = ?, url = ?, updated_at = ? WHERE id = ? AND user_id = ?')
    .run(String(title || '').trim(), type || 'idea', String(content || ''), String(url || ''), nowIso(), req.params.id, req.user.id);
  if (!r.changes) return res.status(404).json({ ok: false, error: 'Scheda non trovata.' });
  res.json({ ok: true });
});
app.delete('/api/notes/:id', requireAuth, (req, res) => {
  db.prepare('DELETE FROM notes WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  res.json({ ok: true });
});

// Ricerca web di risorse di magia
app.get('/api/search', requireAuth, async (req, res) => {
  const q = String(req.query.q || '').trim();
  if (q.length < 2) return res.status(400).json({ ok: false, error: 'Scrivi almeno 2 caratteri da cercare.' });
  const results = await searchWeb(q);
  res.json({ ok: true, results });
});

// Conversazioni
app.get('/api/conversations', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT * FROM conversations WHERE user_id = ? ORDER BY id DESC').all(req.user.id);
  res.json({ ok: true, conversations: rows });
});
app.post('/api/conversations', requireAuth, (req, res) => {
  const info = db.prepare('INSERT INTO conversations (user_id, title, created_at) VALUES (?, ?, ?)')
    .run(req.user.id, 'Nuova sessione', nowIso());
  res.json({ ok: true, id: Number(info.lastInsertRowid) });
});
app.get('/api/conversations/:id/messages', requireAuth, (req, res) => {
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!conv) return res.status(404).json({ ok: false, error: 'Sessione non trovata.' });
  const rows = db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id ASC').all(req.params.id);
  res.json({ ok: true, messages: rows.map((m) => ({ ...m, sources: JSON.parse(m.sources || '[]') })) });
});
app.delete('/api/conversations/:id', requireAuth, (req, res) => {
  const conv = db.prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!conv) return res.status(404).json({ ok: false, error: 'Sessione non trovata.' });
  db.prepare('DELETE FROM messages WHERE conversation_id = ?').run(req.params.id);
  db.prepare('DELETE FROM conversations WHERE id = ?').run(req.params.id);
  res.json({ ok: true });
});

// Domanda all'assistente
app.post('/api/ask', requireAuth, async (req, res) => {
  const message = String(req.body.message || '').trim();
  const voice = Boolean(req.body.voice);
  const webSearch = Boolean(req.body.webSearch) && !voice; // a voce mai ricerca web
  let conversationId = Number(req.body.conversationId || 0);
  if (!message) return res.status(400).json({ ok: false, error: 'Scrivi o detta una domanda.' });
  if (message.length > 2000) return res.status(400).json({ ok: false, error: 'Domanda troppo lunga.' });

  if (!conversationId) {
    const info = db.prepare('INSERT INTO conversations (user_id, title, created_at) VALUES (?, ?, ?)')
      .run(req.user.id, message.slice(0, 60), nowIso());
    conversationId = Number(info.lastInsertRowid);
  } else {
    const conv = db.prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?').get(conversationId, req.user.id);
    if (!conv) return res.status(404).json({ ok: false, error: 'Sessione non trovata.' });
  }
  db.prepare('INSERT INTO messages (conversation_id, role, content, created_at) VALUES (?, ?, ?, ?)')
    .run(conversationId, 'user', message, nowIso());

  let sources = [];
  let userText = message;
  if (webSearch) {
    sources = await searchWeb(message);
    if (sources.length) {
      userText += '\n\n[Risultati web trovati, usali solo se pertinenti e citali con titolo e link:]\n'
        + sources.map((s, i) => `${i + 1}. ${s.title} — ${s.url}`).join('\n');
    }
  }

  const history = db.prepare('SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY id DESC LIMIT 10')
    .all(conversationId).reverse().filter((m) => m.role !== 'user' || m.content !== message);

  let reply;
  let noKey = false;
  let out = null;
  if (!llmConfigured()) {
    noKey = true;
    reply = voice
      ? 'Nessun provider di intelligenza artificiale è impostato sul server, quindi non posso rispondere. Chiedi al proprietario di impostare una chiave (OPENAI_API_KEY, ANTHROPIC_API_KEY o GOOGLE_API_KEY).'
      : 'Nessun provider di intelligenza artificiale è impostato sul server (manca la chiave: OPENAI_API_KEY, ANTHROPIC_API_KEY o GOOGLE_API_KEY), quindi non posso rispondere. Tutto il resto dell\u2019app — accesso, archivio e ricerca web — continua a funzionare. Imposta una chiave nel file .env e riavvia il server.';
  } else {
    out = await askLLM(history, userText, { voice, sources });
    if (!out.ok) {
      reply = out.error || 'Non sono riuscito a rispondere. Riprova.';
    } else {
      reply = out.reply;
    }
    if (voice) {
      // Risposte vocali sempre brevi: al massimo 4 frasi.
      const sentences = reply.split(/(?<=[.!?])\s+/).filter(Boolean);
      if (sentences.length > 4) reply = sentences.slice(0, 4).join(' ');
    }
  }

  db.prepare('INSERT INTO messages (conversation_id, role, content, sources, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(conversationId, 'assistant', reply, JSON.stringify(sources), nowIso());
  res.json({ ok: true, conversationId, reply, sources, noKey, pipeline: Boolean(out && out.pipeline), providersUsed: (out && out.providersUsed) || null });
});

app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => {
  console.log(`Assistente Magia Privato in ascolto su http://localhost:${PORT}`);
  if (llmConfigured()) {
    console.log(`IA attiva — provider in ordine: ${configuredProviders.map((p) => `${p} (${PROVIDER_MODELS[p]})`).join(', ')} (fallback automatico)`);
  } else {
    console.log('ATTENZIONE: nessun provider IA configurato (OPENAI_API_KEY, ANTHROPIC_API_KEY o GOOGLE_API_KEY) — l\u2019assistente lo dirà chiaramente, il resto funziona.');
  }
});
