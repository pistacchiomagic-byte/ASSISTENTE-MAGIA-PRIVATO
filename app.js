// Assistente Magia Privato — frontend
// Voce: Web Speech API in italiano (riconoscimento + lettura).
// A ogni domanda lo stato vocale si riavvia pulito: niente stati incastrati.
'use strict';

const $ = (id) => document.getElementById(id);
const api = async (path, options = {}) => {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...options });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Errore ${r.status}`);
  return data;
};

let me = null;
let conversationId = 0;
let ultimaRisposta = '';
let voceAttiva = true;
let modalita = 'entra'; // 'entra' | 'crea'

// ---------- Accesso ----------
function mostraApp() {
  $('schermata-accesso').classList.add('hidden');
  $('app').classList.remove('hidden');
  $('chi-sono').textContent = `${me.email}${me.is_owner ? ' · proprietario' : ''}`;
  $('accesso-info').textContent = me.is_owner
    ? 'Sei il proprietario: solo tu puoi creare e revocare i codici ospite.'
    : 'Hai un accesso ospite: solo il proprietario può creare codici.';
  $('pannello-proprietario').classList.toggle('hidden', !me.is_owner);
  caricaSessioni();
  caricaNote();
  if (me.is_owner) caricaCodici();
}
function mostraAccesso() {
  $('app').classList.add('hidden');
  $('schermata-accesso').classList.remove('hidden');
}

async function init() {
  try {
    const h = await api('/api/health');
    $('stato-ia').textContent = h.llmConfigured
      ? `IA attiva (${h.providers.join(' + ')})`
      : 'IA non configurata';
    $('stato-ia').classList.toggle('rossa', !h.llmConfigured);
    $('stato-ia').classList.toggle('verde', h.llmConfigured);
  } catch { $('stato-ia').textContent = 'Server non raggiungibile'; $('stato-ia').classList.add('rossa'); }
  try {
    const data = await api('/api/me');
    if (data.user) { me = data.user; mostraApp(); }
  } catch { /* resta la schermata di accesso */ }
}

$('tab-entra').onclick = () => {
  modalita = 'entra';
  $('tab-entra').classList.add('primary');
  $('tab-crea').classList.remove('primary');
  $('btn-accesso').textContent = 'Entra nello studio ♠';
  $('nota-accesso').textContent = '';
};
$('tab-crea').onclick = () => {
  modalita = 'crea';
  $('tab-crea').classList.add('primary');
  $('tab-entra').classList.remove('primary');
  $('btn-accesso').textContent = 'Crea il mio accesso ♠';
  $('nota-accesso').textContent = 'Il primo account creato è il proprietario. Se il proprietario ti ha dato un codice ospite, crea qui il tuo accesso con la tua email e quel codice.';
};

$('btn-accesso').onclick = async () => {
  const email = $('email').value.trim();
  const code = $('codice').value;
  $('errore-accesso').textContent = '';
  try {
    const data = await api('/api/auth', { method: 'POST', body: JSON.stringify({ email, code, mode: modalita }) });
    me = data.user;
    if (data.owner) $('nota-accesso').textContent = 'Sei il proprietario: solo tu potrai creare i codici ospite.';
    mostraApp();
  } catch (e) { $('errore-accesso').textContent = e.message; }
};

$('btn-esci').onclick = async () => {
  try { await api('/api/logout', { method: 'POST' }); } catch { /* esci comunque */ }
  me = null;
  mostraAccesso();
};

// ---------- Schede (tabs) ----------
document.querySelectorAll('.tabs button').forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.remove('active'));
    b.classList.add('active');
    for (const t of ['assistente', 'archivio', 'scopri', 'accesso']) {
      $(`tab-${t}`).classList.toggle('hidden', t !== b.dataset.tab);
    }
  };
});

// ---------- Voce ----------
const statoVoce = $('stato-voce');
const trascrizione = $('trascrizione');
const parlaBtn = $('parla-btn');
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let recognition = null;
let ascoltando = false;
let parlando = false;
let audioSbloccato = false;

function impostaStato(testo, classe) {
  statoVoce.textContent = testo;
  statoVoce.className = classe || '';
  statoVoce.id = 'stato-voce';
}
function scegliVoceItaliana() {
  const voci = window.speechSynthesis ? speechSynthesis.getVoices() : [];
  return voci.find((v) => v.lang && v.lang.toLowerCase().startsWith('it'))
    || voci.find((v) => v.lang && v.lang.toLowerCase().includes('it'))
    || null;
}
function sbloccaAudio() {
  // Lo sblocco va fatto dentro il tocco dell'utente, altrimenti iPhone lo scarta.
  if (audioSbloccato || !window.speechSynthesis) return;
  try {
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0;
    speechSynthesis.speak(u);
    audioSbloccato = true;
  } catch { /* riproverà al prossimo tocco */ }
}
function fermaTutto() {
  // Riavvio pulito: ferma microfono e lettura, azzera gli stati.
  try { if (recognition) recognition.stop(); } catch { /* già fermo */ }
  try { if (window.speechSynthesis) speechSynthesis.cancel(); } catch { /* niente da fermare */ }
  ascoltando = false;
  parlando = false;
  parlaBtn.disabled = false;
  parlaBtn.classList.remove('ascolto');
  parlaBtn.textContent = '🎤 Parla';
  impostaStato('Pronto: scrivi o tocca «Parla»');
}
function leggiTesto(testo, allaFine) {
  if (!voceAttiva || !window.speechSynthesis || !testo) { if (allaFine) allaFine(); return; }
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(testo);
  u.lang = 'it-IT';
  const voce = scegliVoceItaliana();
  if (voce) u.voice = voce;
  u.rate = 1.05;
  parlando = true;
  impostaStato('Sto parlando…', 'parlando');
  parlaBtn.textContent = '⏹ Ferma la voce';
  u.onend = () => { parlando = false; impostaStato('Pronto: scrivi o tocca «Parla»'); parlaBtn.textContent = '🎤 Parla'; if (allaFine) allaFine(); };
  u.onerror = () => { parlando = false; impostaStato('La voce è bloccata dal browser: non riesco a farmi sentire. Tocca «Prova voce» qui sotto e controlla che il volume sia alto e il telefono non in silenzioso.'); parlaBtn.textContent = '🎤 Parla'; if (allaFine) allaFine(); };
  speechSynthesis.speak(u);
}

parlaBtn.onclick = () => {
  if (parlando) { fermaTutto(); return; }
  if (ascoltando) { try { recognition.stop(); } catch { /* */ } return; }
  sbloccaAudio();
  if (!SR) {
    impostaStato('Questo browser non supporta la dettatura. Usa il microfono della tastiera per dettare, oppure scrivi.');
    return;
  }
  fermaTutto();
  recognition = new SR();
  recognition.lang = 'it-IT';
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;
  let finale = '';
  ascoltando = true;
  parlaBtn.classList.add('ascolto');
  parlaBtn.textContent = '⏹ Ferma';
  impostaStato('Ti ascolto — parla ora', 'ascolto');
  trascrizione.textContent = '';
  recognition.onresult = (e) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      if (e.results[i].isFinal) finale += e.results[i][0].transcript;
      else interim += e.results[i][0].transcript;
    }
    trascrizione.textContent = (finale + interim).trim();
  };
  recognition.onerror = (e) => {
    fermaTutto();
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
      impostaStato('Microfono bloccato: consenti il microfono per questo sito dalle impostazioni del browser, oppure detta con il microfono della tastiera.');
    } else if (e.error !== 'aborted') {
      impostaStato('Non ti ho sentito. Riprova toccando «Parla», oppure scrivi la domanda.');
    }
  };
  recognition.onend = () => {
    const testo = finale.trim();
    fermaTutto();
    if (testo) {
      trascrizione.textContent = '';
      inviaDomanda(testo, true);
    }
  };
  try { recognition.start(); } catch { fermaTutto(); impostaStato('Non riesco ad avviare il microfono. Riprova.'); }
};

$('btn-prova-voce').onclick = () => {
  sbloccaAudio();
  if (!window.speechSynthesis) { impostaStato('Questo browser non supporta la lettura vocale.'); return; }
  if (!scegliVoceItaliana() && speechSynthesis.getVoices().length === 0) {
    impostaStato('Nessuna voce italiana trovata sul telefono. Controlla le voci in Impostazioni → Accessibilità → Contenuto letto.');
  }
  leggiTesto('Ciao, sono l\u2019assistente di magia. Mi senti bene?');
};
$('btn-ascolta').onclick = () => { if (ultimaRisposta) leggiTesto(ultimaRisposta); };
$('btn-voce').onclick = () => {
  voceAttiva = !voceAttiva;
  $('btn-voce').textContent = voceAttiva ? '🔊 Risposta a voce: attiva' : '🔇 Risposta a voce: spenta';
  if (!voceAttiva) try { speechSynthesis.cancel(); } catch { /* */ }
};
if (window.speechSynthesis) speechSynthesis.onvoiceschanged = () => { /* ricarica le voci italiane */ };

// ---------- Chat ----------
function bolla(chi, testo, fonti) {
  const div = document.createElement('div');
  div.className = `bolla ${chi === 'Tu' ? 'tu' : 'assistente'}`;
  const chiEl = document.createElement('div');
  chiEl.className = 'chi';
  chiEl.textContent = chi;
  const p = document.createElement('p');
  p.textContent = testo;
  div.append(chiEl, p);
  if (fonti && fonti.length) {
    const f = document.createElement('div');
    f.className = 'fonti';
    f.textContent = 'Fonti: ';
    fonti.forEach((s, i) => {
      if (i) f.append(document.createTextNode(' · '));
      const a = document.createElement('a');
      a.href = s.url; a.target = '_blank'; a.rel = 'noopener';
      a.textContent = s.title;
      f.append(a);
    });
    div.append(f);
  }
  $('chat').append(div);
  div.scrollIntoView({ behavior: 'smooth', block: 'end' });
  return div;
}

async function inviaDomanda(testo, voce) {
  if (!testo) return;
  bolla('Tu', testo);
  impostaStato(voce ? 'Sto pensando…' : 'Sto pensando…', 'pensando');
  parlaBtn.disabled = true;
  try {
    const data = await api('/api/ask', {
      method: 'POST',
      body: JSON.stringify({ message: testo, voice: voce, webSearch: $('ricerca-web').checked, conversationId }),
    });
    conversationId = data.conversationId;
    ultimaRisposta = data.reply;
    bolla('Assistente', data.reply, data.sources);
    if (data.noKey) impostaStato('L\u2019IA non è configurata sul server: imposta una chiave e riavvia.');
    else if (voce) leggiTesto(data.reply);
    else impostaStato('Pronto: scrivi o tocca «Parla»');
    caricaSessioni();
  } catch (e) {
    bolla('Assistente', `Non sono riuscito a rispondere: ${e.message}`);
    impostaStato('Pronto: scrivi o tocca «Parla»');
  } finally {
    parlaBtn.disabled = false;
  }
}
$('btn-chiedi').onclick = () => {
  const t = $('domanda').value.trim();
  if (!t) return;
  $('domanda').value = '';
  inviaDomanda(t, false);
};
$('domanda').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btn-chiedi').click(); });

async function caricaSessioni() {
  try {
    const data = await api('/api/conversations');
    const sel = $('sessioni');
    sel.innerHTML = '';
    for (const c of data.conversations) {
      const o = document.createElement('option');
      o.value = c.id; o.textContent = c.title;
      sel.append(o);
    }
    if (conversationId) sel.value = String(conversationId);
    else if (data.conversations.length) { conversationId = data.conversations[0].id; sel.value = String(conversationId); }
  } catch { /* ignora */ }
}
$('sessioni').onchange = async (e) => {
  conversationId = Number(e.target.value);
  $('chat').innerHTML = '';
  try {
    const data = await api(`/api/conversations/${conversationId}/messages`);
    for (const m of data.messages) {
      bolla(m.role === 'user' ? 'Tu' : 'Assistente', m.content, m.sources);
      if (m.role === 'assistant') ultimaRisposta = m.content;
    }
  } catch { /* ignora */ }
};
$('btn-nuova').onclick = async () => {
  try {
    const data = await api('/api/conversations', { method: 'POST' });
    conversationId = data.id;
    $('chat').innerHTML = '';
    impostaStato('Pronto: scrivi o tocca «Parla»');
    caricaSessioni();
  } catch { /* ignora */ }
};

// ---------- Archivio ----------
async function caricaNote() {
  try {
    const data = await api('/api/notes');
    const box = $('lista-note');
    box.innerHTML = '';
    if (!data.notes.length) { box.innerHTML = '<p class="muted">Ancora nessuna scheda. Salva la prima idea qui sopra.</p>'; return; }
    for (const n of data.notes) {
      const d = document.createElement('div');
      d.className = 'scheda';
      const h = document.createElement('h4');
      h.textContent = n.title;
      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = `${n.type} · ${new Date(n.created_at).toLocaleDateString('it-IT')}`;
      const p = document.createElement('p');
      p.textContent = n.content;
      d.append(h, meta, p);
      if (n.url) {
        const a = document.createElement('a');
        a.href = n.url; a.target = '_blank'; a.rel = 'noopener';
        a.textContent = n.url;
        d.append(a);
      }
      const del = document.createElement('button');
      del.className = 'small danger';
      del.textContent = 'Elimina';
      del.onclick = async () => { await api(`/api/notes/${n.id}`, { method: 'DELETE' }); caricaNote(); };
      d.append(document.createElement('br'), del);
      box.append(d);
    }
  } catch { /* ignora */ }
}
$('btn-salva-nota').onclick = async () => {
  try {
    await api('/api/notes', {
      method: 'POST',
      body: JSON.stringify({
        title: $('nota-titolo').value.trim(),
        type: $('nota-tipo').value,
        content: $('nota-testo').value,
        url: $('nota-url').value.trim(),
      }),
    });
    $('nota-msg').textContent = 'Scheda salvata nel tuo archivio.';
    $('nota-msg').className = 'ok';
    $('nota-titolo').value = ''; $('nota-testo').value = ''; $('nota-url').value = '';
    caricaNote();
  } catch (e) { $('nota-msg').textContent = e.message; $('nota-msg').className = 'errore'; }
};

// ---------- Scopri ----------
$('btn-cerca').onclick = async () => {
  const q = $('cerca-q').value.trim();
  if (!q) return;
  $('cerca-msg').textContent = 'Cerco…';
  $('risultati').innerHTML = '';
  try {
    const data = await api(`/api/search?q=${encodeURIComponent(q)}`);
    $('cerca-msg').textContent = data.results.length ? `${data.results.length} risultati` : 'Nessun risultato. Prova altre parole.';
    for (const r of data.results) {
      const d = document.createElement('div');
      d.className = 'scheda';
      const a = document.createElement('a');
      a.href = r.url; a.target = '_blank'; a.rel = 'noopener';
      const h = document.createElement('h4');
      h.textContent = r.title;
      a.append(h);
      const salva = document.createElement('button');
      salva.className = 'small';
      salva.textContent = 'Salva in archivio';
      salva.onclick = async () => {
        await api('/api/notes', { method: 'POST', body: JSON.stringify({ title: r.title, type: 'link', content: '', url: r.url }) });
        salva.textContent = 'Salvato ✓';
        salva.disabled = true;
      };
      d.append(a, document.createElement('br'), salva);
      $('risultati').append(d);
    }
  } catch (e) { $('cerca-msg').textContent = e.message; }
};

// ---------- Codici ospite / cambio codice ----------
async function caricaCodici() {
  try {
    const data = await api('/api/guest-codes');
    const box = $('lista-codici');
    box.innerHTML = '';
    if (!data.codes.length) { box.innerHTML = '<p class="muted">Nessun codice ospite creato.</p>'; return; }
    for (const c of data.codes) {
      const d = document.createElement('div');
      d.className = 'scheda';
      const h = document.createElement('h4');
      h.textContent = c.email;
      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = `${c.revoked ? 'Revocato' : c.used ? 'Usato' : 'Attivo'} · creato il ${new Date(c.created_at).toLocaleDateString('it-IT')}`;
      d.append(h, meta);
      if (!c.revoked) {
        const rev = document.createElement('button');
        rev.className = 'small danger';
        rev.textContent = 'Revoca';
        rev.onclick = async () => { await api(`/api/guest-codes/${c.id}/revoke`, { method: 'POST' }); caricaCodici(); };
        d.append(rev);
      }
      box.append(d);
    }
  } catch { /* ignora */ }
}
$('btn-crea-ospite').onclick = async () => {
  try {
    await api('/api/guest-codes', {
      method: 'POST',
      body: JSON.stringify({ email: $('ospite-email').value.trim(), code: $('ospite-codice').value }),
    });
    $('ospite-msg').textContent = 'Codice ospite creato. Condividi email e codice con l\u2019ospite: entrerà con quelli.';
    $('ospite-msg').className = 'ok';
    $('ospite-email').value = ''; $('ospite-codice').value = '';
    caricaCodici();
  } catch (e) { $('ospite-msg').textContent = e.message; $('ospite-msg').className = 'errore'; }
};
$('btn-cambia-codice').onclick = async () => {
  try {
    await api('/api/change-code', {
      method: 'POST',
      body: JSON.stringify({ current: $('codice-attuale').value, next: $('codice-nuovo').value }),
    });
    $('cambia-msg').textContent = 'Codice cambiato.';
    $('cambia-msg').className = 'ok';
    $('codice-attuale').value = ''; $('codice-nuovo').value = '';
  } catch (e) { $('cambia-msg').textContent = e.message; $('cambia-msg').className = 'errore'; }
};

init();
