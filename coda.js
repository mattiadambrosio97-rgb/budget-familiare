// Coda «Da processare»: note, foto e audio lasciati nell'app quando Claude non è raggiungibile.
// Audio e foto stanno in /budget-inbox/audio e /budget-inbox/foto, separati dalle voci.
// Offline restano in IndexedDB sul telefono; con la rete salgono su /budget-inbox.
// Sta fuori da /budget, così le foto non appesantiscono la sincronizzazione.
// Claude le legge con budget_dati.py (coda-scarica) e le toglie dopo averle registrate.
const BudgetCoda = (function () {
  const DB_NAME = 'budget-coda';
  const STORE = 'voci';
  const BASE = 'https://agenda-f3298-default-rtdb.europe-west1.firebasedatabase.app/budget-inbox';
  const LATO_MAX = 1200;
  const PESO_MAX = 300 * 1024;
  let fotoScelta = null;
  let remote = [];
  let inCorso=false, repeat=false;

  function apriDb() {
    return new Promise((resolve, reject) => {
      if(!storageKey)return reject(Error());
      const req = indexedDB.open(DB_NAME+":"+storageKey, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function operazione(modo, azione) {
    const db = await apriDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, modo);
      const req = azione(tx.objectStore(STORE));
      tx.oncomplete = () => { db.close(); resolve(req.result); };
      tx.onerror = () => { db.close(); reject(tx.error); };
    });
  }

  const leggiLocali = () => operazione('readonly', s => s.getAll());
  const salvaLocale = voce => operazione('readwrite', s => s.put(voce));
  const togliLocale = id => operazione('readwrite', s => s.delete(id));

  async function tokenParam() {
    if (typeof firebase === 'undefined' || !firebase.auth || !client.auth().currentUser) return null;
    if(!navigator.onLine)return null;
    return '?auth=' + await client.auth().currentUser.getIdToken();
  }

  async function richiesta(percorso, token, metodo, corpo) {
    if(!storageKey||!client.auth().currentUser)throw Error();
    const r = await fetch(BASE + percorso + '.json' + token, {
      method: metodo || 'GET',cache:'no-store',signal:AbortSignal.timeout(20000),
      headers: { 'Content-Type': 'application/json' },
      body: corpo === undefined ? undefined : JSON.stringify(corpo)
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return r.json();
  }

  // Riduce la foto: nel database deve stare in poche centinaia di KB.
  async function comprimi(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((resolve, reject) => {
        const i = new Image();
        i.onload = () => resolve(i);
        i.onerror = reject;
        i.src = url;
      });
      const scala = Math.min(1, LATO_MAX / Math.max(img.width, img.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.width * scala);
      canvas.height = Math.round(img.height * scala);
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
      let qualita = 0.75;
      let dati = canvas.toDataURL('image/jpeg', qualita);
      while (dati.length * 0.75 > PESO_MAX && qualita > 0.35) {
        qualita -= 0.1;
        dati = canvas.toDataURL('image/jpeg', qualita);
      }
      return dati;
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  // Un solo PATCH atomico per allegati e voce. Ritentiamo sempre con lo stesso ID.
  async function sincronizza() {
    if (!storageKey) return;
    if(inCorso){repeat=true;return}
    inCorso = true;
    try {
      const token = await tokenParam();
      if(!token)$('retry-inbox').hidden=false;
      if (token) {
        for (const voce of await leggiLocali()) {
          const patch={};
          if(voce.photo)patch['foto/'+voce.id]=voce.photo;
          if(voce.audio)patch['audio/'+voce.id]=voce.audio;
          patch['voci/'+voce.id]={
            id:voce.id,createdAt:voce.createdAt,text:voce.text||'',hasPhoto:!!voce.photo,
            hasAudio:!!voce.audio,audioSec:voce.audioSec||0
          };
          await richiesta('',token,'PATCH',patch);

          await togliLocale(voce.id);
        }
        remote = Object.values(await richiesta('/voci', token) || {});
        $('retry-inbox').hidden=true;
      }
    } catch (e) {
      $('retry-inbox').hidden=false;
    } finally {
      inCorso=false;
      if(repeat){repeat=false;setTimeout(sincronizza,250)}
      await aggiornaVista();
    }
  }

  async function aggiornaVista() {
    let locali = [];
    try { locali = await leggiLocali(); } catch (e) {}
    const voci = locali.map(v => ({ id: v.id, createdAt: v.createdAt, text: v.text, hasPhoto: !!v.photo, hasAudio: !!v.audio, audioSec: v.audioSec, locale: true }))
      .concat(remote.filter(r => !locali.some(l => l.id === r.id)))
      .sort((a, b) => b.createdAt - a.createdAt);
    const banner = document.getElementById('coda-banner');
    if (banner) {
      banner.textContent = voci.length === 1 ? '1 voce da registrare' : voci.length + ' voci da registrare';
      banner.setAttribute('aria-label', banner.textContent + ', non ancora nei calcoli: apri «Da processare»');
      banner.classList.toggle('hidden', voci.length === 0);
    }
    const lista = document.getElementById('coda-list');
    if (!lista) return;
    lista.innerHTML = voci.length ? voci.map(v =>
      '<div class="coda-item"><div class="coda-testo">' +
      '<div>' + (escapeHtml(v.text) || (v.hasAudio ? '<em>Audio di ' + durata(v.audioSec) + '</em>' : '<em>Solo foto</em>')) + '</div>' +
      '<div class="coda-meta">In coda · ancora da registrare · ' + new Date(v.createdAt).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' }) +
      (v.hasPhoto ? ' · con foto' : '') + (v.hasAudio && v.text ? ' · con audio' : '') + (v.locale ? ' · sul telefono, in attesa di connessione' : '') + '</div></div>' +
      '<button type="button" class="btn-small btn-danger" data-coda-id="' + escapeHtml(v.id) + '" aria-label="Elimina">&times;</button></div>'
    ).join('') : '<p class="empty-msg">Niente da processare.</p>';
  }

  function durata(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  }

  function nuovoId() {
    return 'c' + Date.now() + Math.random().toString(36).slice(2, 8);
  }

  // Registrazione audio: un tocco avvia, un tocco ferma e mette in coda.
  // Massimo 60 secondi; a 32 kbit/s l'audio pesa circa 240 KB.
  const AUDIO_MAX_SEC = 60;
  let registratore = null;
  let pezzi = [];
  let inizio = 0;
  let timer = null;
  let scarta = false;

  function statoAudio(registra, testo) {
    const btn = document.getElementById('audio-btn');
    btn.classList.toggle('registra', registra);
    document.getElementById('audio-testo').textContent = testo;
    const annulla = document.getElementById('audio-annulla');
    if (annulla) annulla.classList.toggle('hidden', !registra);
  }

  function formatoAudio() {
    const formati = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/webm', 'audio/ogg;codecs=opus'];
    if (typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported) return '';
    return formati.find(f => MediaRecorder.isTypeSupported(f)) || '';
  }

  const leggiComeDataUrl = blob => new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

  async function avviaAudio() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      $('note-alt').hidden=false;
      showToast('Questo telefono non permette di registrare audio dall\'app.', true);
      return;
    }
    let flusso;
    try {
      flusso = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      $('note-alt').hidden=false;
      showToast('Serve il permesso per il microfono.', true);
      return;
    }
    try{
    const formato = formatoAudio();
    const opzioni = { audioBitsPerSecond: 32000 };
    if (formato) opzioni.mimeType = formato;
    try {
      registratore = new MediaRecorder(flusso, opzioni);
    } catch (e) {
      registratore = new MediaRecorder(flusso);
    }
    pezzi = [];
    scarta = false;
    registratore.ondataavailable = e => { if (e.data && e.data.size) pezzi.push(e.data); };
    registratore.onstop = () => salvaAudio(flusso);
    registratore.start();
    }catch(error){registratore=null;flusso.getTracks().forEach(t=>t.stop());throw error}
    inizio = Date.now();
    const massimo = durata(AUDIO_MAX_SEC);
    statoAudio(true, 'Ferma e salva · 0:00 di ' + massimo);
    timer = setInterval(() => {
      const sec = (Date.now() - inizio) / 1000;
      statoAudio(true, 'Ferma e salva · ' + durata(Math.min(sec, AUDIO_MAX_SEC)) + ' di ' + massimo);
      if (sec >= AUDIO_MAX_SEC) fermaAudio();
    }, 250);
  }

  function fermaAudio() {
    if (timer) { clearInterval(timer); timer = null; }
    if (registratore && registratore.state !== 'inactive') registratore.stop();
  }

  async function salvaAudio(flusso) {
    flusso.getTracks().forEach(t => t.stop());
    const sec = (Date.now() - inizio) / 1000;
    const tipo = (registratore && registratore.mimeType) || (pezzi[0] && pezzi[0].type) || 'audio/webm';
    registratore = null;
    statoAudio(false, 'Detta');
    if (scarta) { scarta = false; pezzi = []; showToast('Registrazione annullata'); return; }
    if (sec < 1 || !pezzi.length) { showToast('Audio troppo corto. Riprova.', true); return; }
    try {
      const audio = await leggiComeDataUrl(new Blob(pezzi, { type: tipo }));
      await salvaLocale({ id: nuovoId(), createdAt: Date.now(), text: '', audio: audio, audioSec: Math.round(sec) });
    } catch (e) {
      showToast('Audio non salvato. Riprova.', true);
      return;
    } finally {
      pezzi = [];
    }
    showToast('Audio in coda: lo registra Claude');
    await aggiornaVista();
    sincronizza();
  }

  function chiudi() {
    document.getElementById('coda-modal').classList.add('hidden');
    document.getElementById('coda-form').reset();
    document.getElementById('coda-foto-nome').textContent = '';
    fotoScelta = null;
  }

  async function elimina(id) {
    if(inCorso){showToast('Invio in corso. Riprova tra poco.',true);return}
    if (!confirm('Vuoi eliminare questa voce?')) return;
    try {
      await togliLocale(id);
      if (remote.some(v => v.id === id)) {
        const token = await tokenParam();
        if (!token) { showToast('Serve una connessione per eliminarla.', true); return; }
        await richiesta('', token, 'PATCH', { ['voci/' + id]: null, ['foto/' + id]: null, ['audio/' + id]: null });
        remote = remote.filter(v => v.id !== id);
      }
      await aggiornaVista();
    } catch (e) {
      showToast('Voce non eliminata. Riprova.', true);
    }
  }

  function bind() {
    const apri = () => {
      if(!$('add-modal').classList.contains('hidden'))closeAddModal();
      $('note-alt').hidden=true;
      $('toast').classList.remove('toast-visible');
      document.getElementById('coda-modal').classList.remove('hidden');
      aggiornaVista();
    };
    document.getElementById('coda-open-btn').addEventListener('click', apri);
    document.getElementById('coda-banner').addEventListener('click', apri);
    document.getElementById('coda-close').addEventListener('click', chiudi);
    document.getElementById('audio-btn').addEventListener('click', function () {
      $('note-alt').hidden=true;
      if (registratore) fermaAudio();
      else {
        this.disabled=true;
        avviaAudio().catch(()=>{showToast('Audio non disponibile.',true);$('note-alt').hidden=false}).finally(()=>this.disabled=false);
      }
    });
    document.getElementById('audio-annulla').addEventListener('click', function () {
      if (!registratore) return;
      scarta = true;
      fermaAudio();
    });
    document.getElementById('coda-foto').addEventListener('change', async function (e) {
      const file = e.target.files[0];
      fotoScelta = null;
      document.getElementById('coda-foto-nome').textContent = '';
      if (!file) return;
      const submit=$('coda-form').querySelector('button');
      submit.disabled=true;
      try {
        const photo=await comprimi(file);
        if(e.target.files[0]!==file)return;
        fotoScelta=photo;
        document.getElementById('coda-foto-nome').textContent = 'Foto pronta';
      } catch (err) {
        showToast('La foto non è leggibile.', true);
      }finally{submit.disabled=false}
    });
    document.getElementById('coda-form').addEventListener('submit', async function (e) {
      e.preventDefault();
      const text = document.getElementById('coda-testo').value.trim();
      if (!text && !fotoScelta) { showToast('Scrivi una nota o aggiungi una foto.', true); return; }
      const submit=e.target.querySelector('button');
      if(submit.disabled)return;
      submit.disabled=true;
      try {
        await salvaLocale({ id: nuovoId(), createdAt: Date.now(), text: text, photo: fotoScelta });
      } catch (err) {
        showToast('Voce non salvata. Riprova.', true);
        return;
      }finally{submit.disabled=false}
      document.getElementById('coda-form').reset();
      document.getElementById('coda-foto-nome').textContent = '';
      fotoScelta = null;
      $('coda-list').scrollIntoView({block:'nearest'});
      await aggiornaVista();
      sincronizza();
    });
    document.getElementById('coda-list').addEventListener('click', function (e) {
      const btn = e.target.closest('[data-coda-id]');
      if (btn) elimina(btn.dataset.codaId);
    });
    window.addEventListener('online', sincronizza);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') sincronizza();
    });
    aggiornaVista();
  }

  return { bind, sincronizza, chiudi };
})();
