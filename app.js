// ============================================================
// Budget Familiare - localStorage + sync Firebase Realtime DB
// (stesso progetto agenda-f3298, nodo /budget separato)
// ============================================================

let storageKey, client;
const $ = id => document.getElementById(id);
const FB_PATH = '/budget';
const FB_URL = 'https://agenda-f3298-default-rtdb.europe-west1.firebasedatabase.app' + FB_PATH + '.json';
// Scritte dall'app. Le chiavi vecchie (caps, sinking, income, anchor) restano nel database
// ma l'app non le legge piu' e, col push a PATCH, non le tocca.
const SYNC_KEYS = ['movements', 'recurring'];
// Scritte solo da Claude (budget_dati.py): l'app le riceve e non le rimanda mai.
const READONLY_KEYS = ['settings', 'incomeItems', 'installments', 'taxPayments', 'scadenze', 'cassaforte'];

// --- Firebase Auth (login una volta per dispositivo, sessione persistente) ---
const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyAY9_Vj4qmoYtH335dKncpMIb9LSJwYMeg',
  authDomain: 'agenda-f3298.firebaseapp.com',
  databaseURL: 'https://agenda-f3298-default-rtdb.europe-west1.firebasedatabase.app',
  projectId: 'agenda-f3298',
  storageBucket: 'agenda-f3298.firebasestorage.app',
  messagingSenderId: '1064348670898',
  appId: '1:1064348670898:web:3c522b8d9db04dd348a2ab'
};

// Colori usati sia per i dot/barre sia per i badge a testo bianco: almeno 4.5:1 col bianco.
// group: 'variabile' (portafoglio, con budget), 'fissa' (portafoglio, ricorrenti),
// 'cassaforte' (pagate col portafoglio, rimborsate da Tinaba col bonifico di inizio mese).
// Uguale a CATEGORIE_APP in budget_dati.py: se cambia qui, cambia anche lì.
const CATEGORIES = [
  { id: 'spesa-casa', name: 'Spesa e casa', color: '#7c5a3a', group: 'variabile' },
  { id: 'spese-libere', name: 'Spese libere', color: '#be185d', group: 'variabile' },
  { id: 'benzina', name: 'Benzina', color: '#6d4c8a', group: 'variabile' },
  { id: 'abbonamenti', name: 'Abbonamenti', color: '#155e75', group: 'fissa' },
  { id: 'casa-gas', name: 'Bombola del gas', color: '#57534e', group: 'fissa' },
  { id: 'casa-pulizia', name: 'Signora delle pulizie', color: '#78716c', group: 'fissa' },
  { id: 'cura-personale', name: 'Cura personale', color: '#9d174d', group: 'fissa' },
  { id: 'lavoro', name: 'Lavoro', color: '#5b4a8a', group: 'fissa' },
  { id: 'salute', name: 'Salute', color: '#9f1239', group: 'cassaforte' },
  { id: 'auto', name: 'Auto', color: '#713f12', group: 'cassaforte' },
  { id: 'veterinario', name: 'Veterinario', color: '#6b21a8', group: 'cassaforte' },
  { id: 'regali-anno', name: 'Regali', color: '#a21caf', group: 'cassaforte' },
  { id: 'viaggi', name: 'Viaggi', color: '#0e7490', group: 'cassaforte' },
  { id: 'tasse', name: 'Tasse', color: '#44403c', group: 'cassaforte' },
  { id: 'rate', name: 'Rate', color: '#57534e', group: 'cassaforte' }
];
const GROUP_LABELS = { variabile: 'Portafoglio', fissa: 'Fisse del portafoglio', cassaforte: 'Cassaforte' };


const MIN_MONTH = new Date(2026, 4, 1); // maggio 2026 (mese 4 = maggio, 0-indexed)
const MAX_MONTH_OFFSET = 12;            // navigabile fino a 12 mesi nel futuro

// ============================================================
// STATE
// ============================================================
let currentMonth = startOfMonth(new Date());
let cachedMovements = [];
let cachedRecurring = [];

// ============================================================
// STORAGE (localStorage)
// ============================================================
// Un solo salvataggio atomico locale per dati e operazioni da inviare.
const snapshot=()=>storageKey ? JSON.parse(localStorage.getItem(storageKey)||'{}') : {};
const lsRead=(key,fallback)=>snapshot()[key]??fallback;
const loadMovements=()=>lsRead('movements',[]);
const loadRecurring=()=>lsRead('recurring',[]);
const saveMovements=rows=>saveList('movements',rows);
const saveRecurring=rows=>saveList('recurring',rows);
function saveList(key,rows){
  try{
    const s=snapshot();
    if(!s.settings || !client.auth().currentUser) return false;
    const original=new Map(s[key].map(row=>[row.id,JSON.stringify(row)]));
    const changed=rows.filter(row=>original.get(row.id)!==JSON.stringify(row));
    if(!changed.length)return true;
    // Un annullamento deve succedere alla cancellazione anche nello stesso millisecondo.
    for(const row of changed){
      const previous=original.get(row.id);
      if(previous)row._modTs=Math.max(Date.now(),Number(JSON.parse(previous)._modTs||0)+1);
    }
    s.pending??={};
    s.pending[key]=[...new Set([...(s.pending[key]||[]),...changed.map(r=>r.id)])];
    s[key]=rows;
    localStorage.setItem(storageKey,JSON.stringify(s));
  }catch{return false}
  statusSync('warn');schedulePush();return true;
}
let timer,busy=false,again=false,delay=1000;
function statusSync(state){
  const s=snapshot(), pending=Object.keys(s.pending||{}).length;
  const time=s.readAt?new Date(s.readAt).toLocaleString('it-IT',{...(localISO(new Date(s.readAt))!==todayISO()?{day:'numeric',month:'short'}:{}),hour:'2-digit',minute:'2-digit'}):'';
  const label=pending?'Invio in attesa · Riprova':state==='ok'?'Letto alle '+time:state==='syncing'?'Aggiornamento in corso':!navigator.onLine?'Offline · '+time:'Lettura non riuscita · Riprova';
  $('sync-indicator').className='sync-indicator sync-'+(pending?'warn':state);
  $('sync-text').textContent=label;
  $('sync-indicator').title=(s.readAt?'Ultima lettura '+new Date(s.readAt).toLocaleString('it-IT')+' · ':'')+'Aggiorna';
  $('loading').textContent=label;
}
function displaySnapshot(){
  $('loading').hidden=true;
  showApp();
  refreshAllCachesAndRender();
}
function schedulePush(ms=200){
  if(!storageKey)return;
  clearTimeout(timer);
  timer=setTimeout(()=>{if(busy){again=true;return}
    busy=true;
    const run=navigator.locks?navigator.locks.request(storageKey,synchronize):synchronize();
    run.finally(()=>{busy=false;if(again){again=false;schedulePush()}});
  },ms);
}
async function synchronize(){
  let controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),15000);
  try{
    const user=client.auth().currentUser;
    if(!user || storageKey!=='budget2:'+user.uid)return;
    if(!navigator.onLine)throw Error();
    statusSync('syncing');
    const url=FB_URL+'?auth='+encodeURIComponent(await user.getIdToken());
    const options={cache:'no-store',signal:controller.signal};
    const res=await fetch(url,options);
    if(!res.ok)throw Error();
    const data=await res.json(),old=snapshot();
    const next={pending:old.pending||{},readAt:Date.now(),_ts:data._ts};
    const patch={};
    for(const k of [...SYNC_KEYS,...READONLY_KEYS]){
      if(data[k]==null && READONLY_KEYS.includes(k) && k!=='settings')continue;
      const parsed=JSON.parse(data[k]);
      if(k==='settings' && (!parsed || typeof parsed!=='object' || Array.isArray(parsed)))throw Error();
      if(!['settings','cassaforte','installments'].includes(k)&& !Array.isArray(parsed))throw Error();
      next[k]=parsed;
      if(!SYNC_KEYS.includes(k)||!next.pending[k]?.length)continue;
      if(parsed.some(r=>!r?.id)||new Set(parsed.map(r=>r.id)).size!==parsed.length)throw Error();
      const changes=old[k].filter(row=>next.pending[k].includes(row.id));
      next[k]=mergeById(changes,parsed);
      patch[k]=JSON.stringify(next[k]);
    }
    if(client.auth().currentUser!==user) return;
    localStorage.setItem(storageKey,JSON.stringify(next));
    if($('app-container').classList.contains('hidden') || !old.settings || [...SYNC_KEYS,...READONLY_KEYS].some(k=>JSON.stringify(old[k])!==JSON.stringify(next[k]))) displaySnapshot();
    if(Object.keys(patch).length){
      patch._ts=Math.max(Date.now(),Number(data._ts||0)+1);
      const sent=await fetch(url,{...options,method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify(patch)});
      if(!sent.ok)throw Error();
      const latest=snapshot();
      for(const k of SYNC_KEYS){
        if(!patch[k])continue;
        if(JSON.stringify(latest[k])===patch[k])delete latest.pending[k];
        else again=true;
      }
      if(!storageKey||client.auth().currentUser!==user)return;
      localStorage.setItem(storageKey,JSON.stringify(latest));
      again=true;
    }
    delay=1000;statusSync('ok');
  }catch{
    statusSync(navigator.onLine?'error':'warn');
    schedulePush(delay);delay=Math.min(30000,delay*2);
  }finally{clearTimeout(timeout)}
}

// Unisce due liste di oggetti con campo `id`.
// Per stesso id: vince la voce con `_modTs` (timestamp di ultima modifica) piu' recente.
// Le voci presenti solo in una delle due liste vengono preservate.
// Le voci con `_deleted: true` sono tombstones: rappresentano cancellazioni
// e si propagano correttamente cosi' una cancellazione fatta su un device
// non viene annullata dal merge con un'altra copia che ancora aveva quella voce.
function mergeById(local, remote) {
  const byId = new Map();
  const considerAll = [...(local || []), ...(remote || [])];
  for (const it of considerAll) {
    if (!it || !it.id) continue;
    const existing = byId.get(it.id);
    if (!existing) { byId.set(it.id, it); continue; }
    const existingTs = existing._modTs || 0;
    const newTs = it._modTs || 0;
    if (newTs > existingTs) byId.set(it.id, it);
    else if (newTs === existingTs) {
      // Parita di timestamp: se uno e' tombstone vince la cancellazione (sicuro).
      if (it._deleted && !existing._deleted) byId.set(it.id, it);
    }
  }
  return Array.from(byId.values());
}

// Filtra le entry attive (esclude i tombstones): da usare nella UI e nei calcoli.
function activeOnly(arr) {
  return (arr || []).filter(it => it && !it._deleted);
}


// Esegue il render di tutte le viste. Separato cosi' da poterlo rimandare.
function doRenderAll() {
  if (!storageKey || !snapshot().settings) return; // app-container ancora hidden
  try { renderMonth(); } catch (e) { console.error(e); }
  try { renderMovements(); } catch (e) { console.error(e); }
  try { renderRecurring(); } catch (e) { console.error(e); }
  try { renderComeFunziona(); } catch (e) { console.error(e); }
}

// Se l'utente sta scrivendo in un campo (es. i tetti, salvati solo col bottone),
// un render distruttivo da sync remoto perderebbe il valore digitato e il focus.
// Rimandiamo il render al focusout (bug B8 dell'audit). I dati sono gia' in
// localStorage: il render rimandato e' solo cosmetico, non si perde nulla.
let pendingRender = false;
function safeRender() {
  const ae = document.activeElement;
  if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT')) { pendingRender = true; return; }
  doRenderAll();
}

// Rerender completo: usato quando il sync real-time porta dati nuovi.
function refreshAllCachesAndRender() {
  cachedRecurring = activeOnly(loadRecurring());
  cachedMovements = filterMovementsByMonth(currentMonth);
  safeRender();
}


let lastDay=todayISO();
function checkDate(){
  if(lastDay===todayISO()) return;
  if(monthKey(currentMonth)===lastDay.slice(0,7)) currentMonth=startOfMonth(new Date());
  lastDay=todayISO();
  if(storageKey && snapshot().settings) refreshAllCachesAndRender();
}
function bindUnloadFlush(){
  document.addEventListener('focusout',()=>{if(pendingRender){pendingRender=false;setTimeout(doRenderAll,120)}});
  document.addEventListener('visibilitychange',()=>{if(!document.hidden){checkDate();schedulePush()}});
  window.addEventListener('online',()=>schedulePush());
  window.addEventListener('offline',()=>statusSync('warn'));
  window.addEventListener('storage',e=>{if(storageKey && e.key===storageKey) refreshAllCachesAndRender()});
  setInterval(checkDate,30000);
  $('sync-indicator').onclick=()=>{schedulePush(0);BudgetCoda.sincronizza()};
}

function fmtEUR(n) {
  return (n || 0).toLocaleString('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' });
}
function startOfMonth(d) {
  const x = new Date(d);
  x.setDate(1);
  x.setHours(0, 0, 0, 0);
  return x;
}
function monthKey(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}
function monthLabel(d) {
  return d.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' });
}
function todayISO() {
  const now = new Date();
  return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
}
function dateFromISO(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}
function getCategory(id) { return CATEGORIES.find(c => c.id === id); }
function escapeHtml(s) {
  if (!s) return '';
  return String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}
function uuid() {
  return (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : ('id-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
}
// Avviso in basso. Resta almeno 5 secondi (di piu' se il testo e' lungo, al massimo 10).
// Con un'azione (annulla) mostra il pulsante accanto al testo.
let toastTimer = null;
function showToast(msg, isError, annulla) {
  const t = document.getElementById('toast');
  t.textContent = '';
  const testo = document.createElement('span');
  testo.textContent = msg;
  t.appendChild(testo);
  if (typeof annulla === 'function') {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-azione';
    b.textContent = 'Annulla';
    b.addEventListener('click', function () {
      t.classList.remove('toast-visible');
      annulla();
    }, { once: true });
    t.appendChild(b);
  }
  t.className = 'toast ' + (isError ? 'toast-error' : 'toast-ok') + (annulla ? ' toast-con-azione' : '') + ' toast-visible';
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('toast-visible'), Math.min(10000, 5000 + msg.length * 40));
}


function filterMovementsByMonth(month) {
  const start = +new Date(month);
  const end = +new Date(new Date(month).setMonth(month.getMonth() + 1));
  return activeOnly(loadMovements())
    .filter(m => { const t = +new Date(m.date); return t >= start && t < end; })
    .sort((a, b) => +new Date(b.date) - +new Date(a.date));
}

// ============================================================
// AGGIUNGI
// ============================================================
let editingMovementId = null;
function localISO(d) {
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
// Senza argomento apre il popup vuoto; con un movimento lo apre per correggerlo.
// Le 4 categorie più usate negli ultimi 120 giorni (spese registrate a mano), poi le variabili.
function categorieRapide() {
  const limite = Date.now() - 120 * 86400000;
  const conta = {};
  for (const m of activeOnly(loadMovements())) {
    if (m.isRecurring || m.recurringId || !getCategory(m.category)) continue;
    if (new Date(m.date).getTime() < limite) continue;
    conta[m.category] = (conta[m.category] || 0) + 1;
  }
  const ids = Object.keys(conta).sort((a, b) => conta[b] - conta[a]);
  for (const c of CATEGORIES) if (c.group === 'variabile' && !ids.includes(c.id)) ids.push(c.id);
  return ids.slice(0, 4);
}
function disegnaCategorieRapide() {
  const box = document.getElementById('add-cat-rapide');
  const scelta = document.getElementById('add-category').value;
  box.innerHTML = categorieRapide().map(id => {
    const c = getCategory(id);
    return '<button type="button" class="cat-pillola" data-cat="' + id + '" aria-pressed="' + (id === scelta) + '">' +
      '<span class="cat-dot" style="background:' + c.color + '"></span>' + escapeHtml(c.name) + '</button>';
  }).join('');
}
function segnaCategoriaRapida() {
  const scelta = document.getElementById('add-category').value;
  document.querySelectorAll('#add-cat-rapide .cat-pillola').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.cat === scelta)));
}

function openAddModal(mov) {
  $('note-alt').hidden=true;
  const modifica = !!(mov && mov.id);
  $('extras').open=modifica;
  editingMovementId = modifica ? mov.id : null;
  document.getElementById('add-title').textContent = modifica ? 'Correggi spesa' : 'Aggiungi spesa';
  document.getElementById('add-submit').textContent = modifica ? 'Salva modifiche' : 'Salva spesa';
  document.getElementById('open-split-btn').classList.toggle('hidden', modifica);
  document.getElementById('delete-add').classList.toggle('hidden', !modifica);
  document.getElementById('add-date').value = modifica ? localISO(new Date(mov.date)) : todayISO();
  if (modifica) {
    document.getElementById('add-amount').value = mov.amount;
    document.getElementById('add-category').value = mov.category || '';
    document.getElementById('add-note').value = mov.note || '';
    document.getElementById('add-method').value = ['contanti', 'carta', 'bonifico'].includes(mov.method) ? mov.method : '';
  }
  document.getElementById('coda-open-btn').classList.toggle('hidden', modifica);
  disegnaCategorieRapide();
  document.getElementById('add-modal').classList.remove('hidden');
  $('add-amount').focus({preventScroll:true});
}
function closeAddModal() {
  document.getElementById('add-modal').classList.add('hidden');
  document.getElementById('add-form').reset();
  editingMovementId = null;
  document.getElementById('add-title').textContent = 'Aggiungi spesa';
  document.getElementById('add-submit').textContent = 'Salva spesa';
  document.getElementById('open-split-btn').classList.remove('hidden');
  document.getElementById('coda-open-btn').classList.remove('hidden');
  document.getElementById('delete-add').classList.add('hidden');
  segnaCategoriaRapida();
}

// Cambia i movimenti, li salva e aggiorna le schermate. Serve anche ad annullare.
function cambiaMovimenti(cambia, erroreTesto) {
  const ok = saveMovements(cambia(loadMovements()));
  if (!ok) { showToast(erroreTesto || 'Modifica non salvata. Riprova.', true); return false; }
  cachedMovements = filterMovementsByMonth(currentMonth);
  renderMonth();
  renderMovements();
  return true;
}
function rimettiMovimento(prima) {
  cambiaMovimenti(movs => movs.map(m => m.id === prima.id ? Object.assign({}, prima, { _modTs: Date.now() }) : m));
  showToast('Fatto: è tornata come prima');
}
function togliMovimenti(ids) {
  return movs => movs.map(m => ids.includes(m.id) ? Object.assign({}, m, { _deleted: true, _modTs: Date.now() }) : m);
}

function bindAdd() {
  document.getElementById('top-add-btn').addEventListener('click', function () { openAddModal(); });
  document.getElementById('cancel-add').addEventListener('click', closeAddModal);
  // Una pillola sceglie la categoria; la tendina resta per tutte le altre.
  document.getElementById('add-cat-rapide').addEventListener('click', function (e) {
    const b = e.target.closest('.cat-pillola');
    if (!b) return;
    document.getElementById('add-category').value = b.dataset.cat;
    segnaCategoriaRapida();
  });
  document.getElementById('add-category').addEventListener('change', segnaCategoriaRapida);
  // «Lascia una nota o una foto»: coda.js apre «Da processare», poi questo popup si chiude.
  // Prima si apre e poi si chiude: cosi' il passo nella storia resta uno e il tasto indietro non esce dall'app.


  document.getElementById('add-form').addEventListener('submit', function (e) {
    e.preventDefault();
    const dateStr = document.getElementById('add-date').value;
    const amount = parseFloat(document.getElementById('add-amount').value);
    const category = document.getElementById('add-category').value;
    const note = document.getElementById('add-note').value.trim();
    const method = document.getElementById('add-method').value;
    if (!dateStr || !category) { showToast('Inserisci la data e scegli una categoria.', true); return; }
    if (!(amount > 0)) { showToast('Inserisci un importo maggiore di zero.', true); return; }
    let movs = loadMovements();
    const correzione = !!editingMovementId;
    const prima = correzione ? movs.find(m => m.id === editingMovementId) : null;
    let nuovoId = null;
    if(correzione && (!prima||prima._deleted)){showToast('Questa spesa è stata eliminata. Riapri i movimenti.',true);return}
    if (correzione) {
      // Correzione: cambia solo i campi del popup e tiene gli altri (fissa, rata, scadenza, origine).
      const id = editingMovementId;
      movs = movs.map(m => {
        if (m.id !== id) return m;
        const nuovo = { ...m, amount: amount, category: category, note: note, _modTs: Date.now() };
        if (localISO(new Date(m.date)) !== dateStr) nuovo.date = dateFromISO(dateStr).toISOString();
        if (method) nuovo.method = method; else delete nuovo.method;
        return nuovo;
      });
    } else {
      const nuova = {
        id: uuid(),
        date: dateFromISO(dateStr).toISOString(),
        amount: amount,
        category: category,
        note: note,
        isRecurring: false,
        _modTs: Date.now()
      };
      if (method) nuova.method = method;
      nuovoId = nuova.id;
      movs.push(nuova);
    }
    const ok = saveMovements(movs);
    if (!ok) {
      showToast('Spesa non salvata. Riprova.', true);
      return;
    }
    closeAddModal();
    cachedMovements = filterMovementsByMonth(currentMonth);
    renderMonth();
    renderMovements();
    if (correzione) showToast('Spesa corretta', false, prima ? () => rimettiMovimento(prima) : null);
    else showToast('Spesa registrata', false, () => { if (cambiaMovimenti(togliMovimenti([nuovoId]))) showToast('Spesa tolta'); });
  });

  // Elimina dentro «Correggi spesa», con Annulla nell'avviso al posto della conferma.
  document.getElementById('delete-add').addEventListener('click', function () {
    const id = editingMovementId;
    const prima = id && loadMovements().find(m => m.id === id);
    if (!prima) return;
    if (!cambiaMovimenti(togliMovimenti([id]), 'Spesa non eliminata. Riprova.')) return;
    closeAddModal();
    showToast('Spesa da ' + fmtEUR(prima.amount) + ' € eliminata', false, () => rimettiMovimento(prima));
  });
}

// ============================================================
// SPLIT
// ============================================================
function bindSplit() {
  const splitModal = document.getElementById('split-modal');
  const splitRowsContainer = document.getElementById('split-rows');
  const splitHeader = document.getElementById('split-header');

  document.getElementById('open-split-btn').addEventListener('click', function () {
    const date = document.getElementById('add-date').value || todayISO();
    const note = document.getElementById('add-note').value.trim();
    const initial=$('add-amount');
    if(!initial.validity.valid && (initial.value||initial.validity.badInput)){initial.reportValidity();return}
    if(!$('add-date').value){$('extras').open=true;$('add-date').reportValidity();return}
    $('split-error').textContent='';
    splitHeader.innerHTML = (initial.value?'<strong>Scontrino · '+euro(+initial.value)+'</strong>':'')+ '<div><strong>Data:</strong> ' + escapeHtml(fmtGiorno(date)) + '</div>' +
      '<div><strong>Nota:</strong> ' + (note ? escapeHtml(note) : '<em>nessuna</em>') + '</div>';
    splitRowsContainer.innerHTML = '';
    addSplitRow(); addSplitRow();
    updateSplitTotal();
    splitModal.classList.remove('hidden');
  });

  document.getElementById('cancel-split').addEventListener('click', function () {
    splitModal.classList.add('hidden');
  });

  document.getElementById('add-split-row').addEventListener('click', function () {
    if (splitRowsContainer.children.length >= 5) return;
    addSplitRow();
  });

  function addSplitRow() {
    const row = document.createElement('div');
    row.className = 'split-row';
    row.innerHTML = '<input type="number" step="0.01" min="0" placeholder="&euro;" aria-label="Importo in euro" class="split-amount" inputmode="decimal" />' +
      '<select aria-label="Categoria" class="split-category"><option value="">Categoria</option>' +
      CATEGORIES.map(c => '<option value="' + c.id + '">' + c.name + '</option>').join('') +
      '</select>' +
      '<button type="button" class="btn-small btn-danger split-remove" aria-label="Rimuovi riga"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3m-10 0 1 15h12l1-15M10 10v7m4-7v7"/></svg></button>';
    splitRowsContainer.appendChild(row);
    updateSplitTotal();
    row.querySelector('.split-amount').addEventListener('input', updateSplitTotal);
    row.querySelector('.split-remove').addEventListener('click', function () {
      if (splitRowsContainer.children.length > 1) { row.remove(); updateSplitTotal(); }
    });
  }

  function updateSplitTotal() {
    $('add-split-row').disabled=splitRowsContainer.children.length>=5;
    splitRowsContainer.querySelectorAll('.split-remove').forEach(b=>b.disabled=splitRowsContainer.children.length<=2);
    let tot = 0;
    splitRowsContainer.querySelectorAll('.split-amount').forEach(i => tot += parseFloat(i.value) || 0);
    document.getElementById('split-total-amount').textContent = fmtEUR(tot);
  }

  document.getElementById('save-split').addEventListener('click', function () {
    const dateStr = document.getElementById('add-date').value || todayISO();
    const note = document.getElementById('add-note').value.trim();
    const rows = Array.from(splitRowsContainer.querySelectorAll('.split-row'));
    const fail=(field,msg)=>{
      $('split-error').textContent=msg;
      field.focus();field.scrollIntoView({block:'center'});
      field.setAttribute('aria-describedby','split-error');
    };
    const data=[];
    for(const [i,row] of rows.entries()){
      const a=row.querySelector('input'), c=row.querySelector('select'), label='Riga '+(i+1)+' · ';
      if(!a.value&&!a.validity.badInput&&!c.value)continue;
      if(!a.validity.valid||!(+a.value>0))return fail(a,label+'Inserisci un importo positivo con al massimo due decimali.');
      if(!c.value)return fail(c,label+'Scegli la categoria per '+euro(+a.value)+'.');
      data.push({amount:+a.value,category:c.value});
    }
    const total=data.reduce((n,r)=>n+Math.round(r.amount*100),0);
    if(data.length<2)return fail(rows.at(-1).querySelector('input'),'Completa almeno due righe.');
    if($('add-amount').value&&Math.round(100*+$('add-amount').value)!==total)
      return fail(rows.at(-1).querySelector('input'),'Il totale delle righe deve essere '+euro(+$('add-amount').value)+'.');

    const splitGroupId = uuid();
    const movs = loadMovements();
    const nowTs = Date.now();
    const nuoviId = [];
    for (const row of data) {
      nuoviId.push(uuid());
      movs.push({
        id: nuoviId[nuoviId.length - 1],
        date: dateFromISO(dateStr).toISOString(),
        amount: row.amount,
        category: row.category,
        note,
        isRecurring: false,
        splitGroupId: splitGroupId,
        _modTs: nowTs
      });
      const metodoSplit = document.getElementById('add-method').value;
      if (metodoSplit) movs[movs.length - 1].method = metodoSplit;
    }
    const ok = saveMovements(movs);
    if (!ok) {
      showToast('Suddivisione non salvata. Riprova.', true);
      return;
    }
    splitModal.classList.add('hidden');
    closeAddModal();
    cachedMovements = filterMovementsByMonth(currentMonth);
    renderMonth();
    renderMovements();
    showToast('Salvati '+euro(total/100)+' in '+data.length+' righe', false, () => { if (cambiaMovimenti(togliMovimenti(nuoviId))) showToast('Suddivisione tolta'); });
  });
}

// ============================================================
// MESE
// ============================================================
function bindMonthNav() {
  document.getElementById('prev-month').addEventListener('click', function () {
    const candidate = new Date(currentMonth);
    candidate.setMonth(candidate.getMonth() - 1);
    if (candidate < MIN_MONTH) return;
    currentMonth = candidate;
    cachedMovements = filterMovementsByMonth(currentMonth);
    renderMonth(); renderMovements();
  });
  document.getElementById('next-month').addEventListener('click', function () {
    const candidate = new Date(currentMonth);
    candidate.setMonth(candidate.getMonth() + 1);
    const maxAllowed = new Date();
    maxAllowed.setMonth(maxAllowed.getMonth() + MAX_MONTH_OFFSET);
    if (candidate > maxAllowed) return;
    currentMonth = candidate;
    cachedMovements = filterMovementsByMonth(currentMonth);
    renderMonth(); renderMovements();
  });
}

function updateMonthNavState() {
  const prev = new Date(currentMonth);
  prev.setMonth(prev.getMonth() - 1);
  const prevBtn = document.getElementById('prev-month');
  if (prev < MIN_MONTH) {
    prevBtn.classList.add('disabled');
    prevBtn.setAttribute('aria-disabled', 'true');
  } else {
    prevBtn.classList.remove('disabled');
    prevBtn.removeAttribute('aria-disabled');
  }
  // Stesso trattamento per il bottone "mese successivo" al limite +12 mesi
  // (prima restava attivo ma muto, bug U10 dell'audit).
  const next = new Date(currentMonth);
  next.setMonth(next.getMonth() + 1);
  const maxAllowed = new Date();
  maxAllowed.setMonth(maxAllowed.getMonth() + MAX_MONTH_OFFSET);
  const nextBtn = document.getElementById('next-month');
  if (next > maxAllowed) {
    nextBtn.classList.add('disabled');
    nextBtn.setAttribute('aria-disabled', 'true');
  } else {
    nextBtn.classList.remove('disabled');
    nextBtn.removeAttribute('aria-disabled');
  }
}

// Aggiorna le viste legate al mese scelto (movimenti, diagnosi) e la schermata principale.
function renderMonth() {
  document.getElementById('month-label').textContent = monthLabel(currentMonth);
  const altroMese = monthKey(currentMonth) !== monthKey(new Date());
  document.querySelectorAll('.torna-mese').forEach(b => b.classList.toggle('hidden', !altroMese));
  updateMonthNavState();
  renderHome();
  renderDiagnosi();
}

// ============================================================
// SCHERMATA PRINCIPALE: numeri da calcoli.js
// ============================================================
function datiCalcolo() {
  return {
    movements: loadMovements(),
    recurring: loadRecurring(),
    incomeItems: lsRead('incomeItems', []),
    taxPayments: lsRead('taxPayments', []),
    scadenze: lsRead('scadenze', []),
    cassaforte: lsRead('cassaforte', null),
    settings: lsRead('settings', {}),
    categories: CATEGORIES
  };
}

function fmtGiorno(key) {
  if (!key) return '';
  const [y, m, d] = key.slice(0, 10).split('-').map(Number);
  return d + ' ' + MESI_LUNGHI[m - 1] + (y !== new Date().getFullYear() ? ' ' + y : '');
}
function euro(n) { return (n < 0 ? '-' : '') + fmtEUR(Math.abs(n)) + ' €'; }
function conSegno(n) {
  const v=round2(n);
  return v===0?'0 €':(v>0?'+':'−')+euro(Math.abs(v));
}
function saldoRiga(label,v){
  return rigaSoldi(label,conSegno(v),'quadro-margin '+(v<0?'quadro-bad':v>0?'quadro-good':''));
}

function rigaSoldi(etichetta, valore, classe) {
  return '<div class="quadro-row' + (classe ? ' ' + classe : '') + '"><span>' + escapeHtml(etichetta) + '</span><strong>' + escapeHtml(valore) + '</strong></div>';
}
function riquadro(titolo, corpo) {
  const path=titolo==='Cassaforte'?'M5 4h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2V6a2 2 0 012-2M16 12a4 4 0 11-8 0 4 4 0 018 0M3 9h2m-2 6h2':
    titolo==='Prossime scadenze'?'M12 3a9 9 0 100 18 9 9 0 000-18M12 7v5l3 2':
    titolo.startsWith('Patrimonio')?'M4 20V4m0 16h16M8 15l4-5 3 2 5-6':
    MESI_LUNGHI.includes(titolo.toLowerCase())?'M5 5h14a2 2 0 012 2v12a2 2 0 01-2 2H5a2 2 0 01-2-2V7a2 2 0 012-2M8 3v4m8-4v4M3 10h18M8 15h3':'';
  const icon=path?'<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>':'';
  return '<div class="quadro-box"><div class="quadro-title">'+icon + escapeHtml(titolo) + '</div>' + corpo + '</div>';
}
function righe(list) { return '<div class="quadro-rows">' + list.join('') + '</div>'; }


function htmlCassaforte(c) {
  if (!c) return '<p class="money-hint">Manda a Claude il saldo di Tinaba: l’app lo usa per calcolare la parte libera della cassaforte.</p>';
  // Prima il conto vero, poi il fondo che non si tocca, poi a cosa servono i soldi rimasti.
  const r = [rigaSoldi('Tinaba dichiarato · '+(fmtGiorno(c.dataSaldo)||'data da verificare'),euro(c.saldoDichiarato)),rigaSoldi('Bonifici successivi',conSegno(round2(c.saldoTinaba-c.saldoDichiarato)))];
  if (c.entrateDaSistemare) r.push(rigaSoldi('+ Entrate arrivate su Fineco', fmtEUR(c.entrateDaSistemare) + ' €'));
  if (c.speseDaSistemare) r.push(rigaSoldi('− Spese della cassaforte anticipate da Fineco', fmtEUR(c.speseDaSistemare) + ' €', 'neg'));
  r.push(rigaSoldi('Cassaforte calcolata',euro(c.saldo),'quadro-margin'));
  r.push(rigaSoldi('− Fondo emergenze (non si tocca)', fmtEUR(c.risparmio) + ' €', 'neg'));
  r.push(saldoRiga('Saldo dopo il fondo',round2(c.saldo - c.risparmio)));
  r.push(rigaSoldi('− Riserva per l’imposta', fmtEUR(Math.max(c.riservaImposta - c.riservaFinanziata, 0)) + ' €', 'neg'));
  r.push(rigaSoldi('− Scadenze dei prossimi 12 mesi', fmtEUR(c.scadenzeDestinate) + ' €', 'neg'));
  r.push(saldoRiga('Saldo dopo gli impegni',c.libero));
  let nota = '';
  const r0 = (lsRead('settings', {}).risparmio || {});
  if (r0.mensile) nota += ' Il fondo emergenze cresce di ' + tondo(r0.mensile) + ' € al mese.';
  return righe(r) + '<p class="money-hint">' + escapeHtml(nota) + '</p>';
}
function round2(n) { return Math.round(n * 100) / 100; }

// ============================================================
// PATRIMONIO: fotografie dei saldi (settings.patrimonio.storico), una per volta che Claude le registra
// ============================================================
const MESI_BREVI = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
function totalePatrimonio(f) { return (+f.fineco || 0) + (+f.contanti || 0) + (+f.busta || 0) + (+f.tinaba || 0) + (+f.azioni || 0); }

// larghezza: 600 nel riquadro largo, 320 nel dettaglio della Home, cosi' i testi restano leggibili anche in una colonna stretta.
function graficoPatrimonio(mesi, larghezza) {
  // Due linee: i soldi che hai (continua) e il totale con i crediti netti (tratteggiata).
  // Conta la variazione da un mese all'altro, quindi l'asse parte vicino al minimo.
  const W = larghezza || 600, H = 200, top = 34, base = 160, sx = 28, n = mesi.length;
  const vals = mesi.map(m => m.totale).concat(mesi.map(m => m.conCrediti));
  const minV = Math.min(...vals), maxV = Math.max(...vals);
  const pad = Math.max((maxV - minV) * 0.15, 100);
  const lo = minV - pad, hi = maxV + pad;
  const passo = n > 1 ? (W - 2 * sx) / (n - 1) : 0;
  const X = i => n > 1 ? sx + passo * i : W / 2;
  const Y = v => base - (v - lo) / (hi - lo) * (base - top);
  const linea = (chiave, classe) => n > 1 ? '<path class="' + classe + '" d="' + mesi.map((m, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(m[chiave]).toFixed(1)).join('') + '"/>' : '';
  const larg = n > 1 ? passo : W;
  const anchor = n === 1 ? 'middle' : 'end';
  const punti = mesi.map((m, i) => {
    const ultimo = i === n - 1;
    const diff = i ? m.totale - mesi[i - 1].totale : null;
    const testo = m.etichetta + ': hai ' + fmtEUR(m.totale) + ' €' + (diff === null ? '' : ' (' + conSegno(diff) + ' sul mese prima)') +
      '; con i crediti ' + fmtEUR(m.conCrediti) + ' €';
    const mostraMese = n <= 6 || i % 2 === (n - 1) % 2;
    return '<g role="button" class="pat-punto' + (ultimo ? ' pat-ultimo' : '') + '" tabindex="0" aria-label="' + escapeHtml(testo) + '">' +
      '<title>' + escapeHtml(testo) + '</title>' +
      '<rect x="' + (X(i) - larg / 2) + '" y="0" width="' + larg + '" height="' + H + '" fill="transparent"/>' +
      '<circle class="pat-c2" cx="' + X(i) + '" cy="' + Y(m.conCrediti) + '" r="4"/>' +
      '<circle cx="' + X(i) + '" cy="' + Y(m.totale) + '" r="' + (ultimo ? 6 : 4.5) + '"/>' +

      (mostraMese ? '<text class="pat-mese" x="' + X(i) + '" y="' + (base + 30) + '" text-anchor="middle">' + escapeHtml(m.breve) + '</text>' : '') +
      '</g>';
  }).join('');
  return '<svg class="pat-grafico" viewBox="0 0 ' + W + ' ' + (H + 10) + '" role="group" aria-label="Patrimonio mese per mese, con e senza crediti">' +
    '<line class="pat-asse" x1="0" x2="' + W + '" y1="' + (base + 12) + '" y2="' + (base + 12) + '"/>' +
    linea('conCrediti', 'pat-linea pat-linea2') + linea('totale', 'pat-linea') + punti + '</svg>' +
    '<output class="pat-read" aria-live="polite"></output><div class="pat-legenda"><span><i class="pat-l1"></i>Soldi che hai</span><span><i class="pat-l2"></i>Più chi ti deve soldi, netto</span></div>';
}

// I numeri del patrimonio, usati dal riassunto in Home e dal dettaglio.
function calcolaPatrimonio() {
  const dati = datiCalcolo();
  const st = (((dati.settings || {}).patrimonio || {}).storico || []).filter(f => f && f.data).slice().sort((a, b) => a.data.localeCompare(b.data));
  if (!st.length) return null;
  const f = st[st.length - 1];
  const tot = totalePatrimonio(f);
  const cr = BudgetCalcoli.crediti(dati, todayISO());
  const crNetto = cr.filter(c => !c.aParte).reduce((a, c) => a + c.netto, 0);
  const aParte = cr.filter(c => c.aParte && c.lordo > 0);
  // Liquidità: quello che puoi usare subito, senza fondo emergenze, azioni e crediti.
  const rs = (dati.settings || {}).risparmio || {};
  const [fy, fm] = f.data.slice(0, 7).split('-').map(Number);
  const mesiFondo = rs.dal ? Math.max(0, (fy - +rs.dal.slice(0, 4)) * 12 + (fm - +rs.dal.slice(5, 7)) + 1) : 0;
  const fondo = (+rs.base || 0) + (+rs.mensile || 0) * mesiFondo;
  const liquidita = (+f.fineco || 0) + (+f.contanti || 0) + Math.max((+f.tinaba || 0) - fondo, 0);
  // Un punto per mese: l'ultima fotografia di ogni mese, al massimo gli ultimi 12.
  const perMese = {};
  for (const x of st) perMese[x.data.slice(0, 7)] = x;
  const mesi = Object.keys(perMese).sort().slice(-12).map(k => {
    const [y, m] = k.split('-').map(Number);
    const foto = perMese[k];
    const t = totalePatrimonio(foto);
    const c = BudgetCalcoli.crediti(dati, foto.data).filter(x => !x.aParte).reduce((a, x) => a + x.netto, 0);
    return { k, totale: t, conCrediti: t + c, breve: MESI_BREVI[m - 1] + ' ' + String(y).slice(2), etichetta: MESI_BREVI[m - 1] + ' ' + y };
  });
  const diff = mesi.length >= 2 ? mesi[mesi.length - 1].totale - mesi[mesi.length - 2].totale : null;
  return { f, tot, cr, crNetto, aParte, liquidita, mesi, diff };
}

function htmlConfrontoPatrimonio(d) {
  if (d === null) return '';
  return '<p class="pat-confronto ' + (d >= 0 ? 'st-ok' : 'st-over') + '">' + conSegno(d) + ' rispetto al mese prima</p>';
}

// nudo: senza riquadro e senza la liquidità in testa, per il dettaglio della Home.
function htmlPatrimonio(nudo) {
  const P = calcolaPatrimonio();
  if (!P) return '';
  const { f, tot, cr, crNetto, aParte, liquidita, mesi } = P;
  const testa = '<div class="pat-liquidita"><span>Liquidità</span><strong>' + escapeHtml(fmtEUR(liquidita) + ' €') + '</strong>' +
    '<p>Fineco, contanti e Tinaba oltre il fondo, al ' + escapeHtml(giornoBreve(f.data)) + '.</p></div>';
  const r = [
    rigaSoldi('Conto Fineco', fmtEUR(+f.fineco || 0) + ' €'),
    rigaSoldi('Contanti', fmtEUR(+f.contanti || 0) + ' €'),
    rigaSoldi('Busta dei tuoi sfizi', fmtEUR(+f.busta || 0) + ' €'),
    rigaSoldi('Conto Tinaba (cassaforte e fondo emergenze)', fmtEUR(+f.tinaba || 0) + ' €'),
    rigaSoldi('Azioni Fineco', fmtEUR(+f.azioni || 0) + ' €'),
    rigaSoldi('= Soldi che hai', fmtEUR(tot) + ' €', 'quadro-margin')
  ];
  if (cr.length && !nudo) {
    r.push(rigaSoldi('+ Soldi che ti devono, netti', fmtEUR(crNetto) + ' €', 'riga-credito'));
    r.push(rigaSoldi('= Patrimonio con i crediti', fmtEUR(tot + crNetto) + ' €', 'quadro-margin quadro-totale'));
  }
  if (!nudo) for (const c of aParte) r.push(rigaSoldi('A parte, data incerta: ' + c.nome, fmtEUR(c.netto) + ' €', 'riga-aparte'));
  const nota = 'Conti, contanti e azioni: saldi del ' + giornoBreve(f.data) + '. Si aggiornano il primo del mese.';
  const grafico = (mesi.length >= 2 ? graficoPatrimonio(mesi, nudo ? 320 : 600) : '') + '<p class="money-hint">' + escapeHtml(nota) + '</p>';
  return nudo ? righe(r) + grafico : riquadro('Patrimonio', testa + righe(r) + htmlConfrontoPatrimonio(P.diff) + grafico);
}

// ============================================================
// CHI TI DEVE SOLDI: ogni credito con il suo conto (mesi maturati, extra, pagato, prossimo)
// ============================================================
const MESI_LUNGHI = ['gennaio', 'febbraio', 'marzo', 'aprile', 'maggio', 'giugno', 'luglio', 'agosto', 'settembre', 'ottobre', 'novembre', 'dicembre'];
function nomeMese(k, conAnno) { const [y, m] = k.split('-').map(Number); return MESI_LUNGHI[m - 1] + (conAnno ? ' ' + y : ''); }

function giornoBreve(k) { const [y, m, d] = k.split('-').map(Number); return d + ' ' + MESI_LUNGHI[m - 1]; }

function htmlCrediti(nudo) {
  const dati = datiCalcolo();
  const cr = BudgetCalcoli.crediti(dati, todayISO());
  if (!cr.length) return '';
  const blocchi = cr.map(c => {
    const lordi = c.lordo !== c.netto;
    const testa = c.lordo > 0
      ? '<strong>' + fmtEUR(c.lordo) + ' €' + (lordi ? ' lordi' : '') + '</strong>' + (lordi ? '<span>circa ' + fmtEUR(c.netto) + ' € netti</span>' : '')
      : '<strong>Niente</strong>';
    const r = [];
    if (c.mesi) {
      const periodo = c.mesi === 1 ? nomeMese(c.dal) : nomeMese(c.dal) + '–' + nomeMese(c.finoA);
      r.push(rigaSoldi(cap(periodo) + (c.mesi > 1 ? ' (' + c.mesi + ' × ' + fmtEUR(c.lordoMensile) + ')' : ''), fmtEUR(c.mesi * c.lordoMensile) + ' €'));
    }
    if (c.extra) r.push(rigaSoldi('+ ' + (c.extraNota || 'Altro'), fmtEUR(c.extra) + ' €'));
    for (const p of c.pagamenti) r.push(rigaSoldi('− Pagato' + (p.base ? (p.nota ? ' (' + p.nota + ')' : '') : ' il ' + fmtGiorno(p.data)), fmtEUR(p.lordo) + ' €', 'neg'));
    const note = [];
    if (c.prossimo) note.push(c.lordo > 0 ? 'Dal ' + giornoBreve(c.prossimo.data) + ' si aggiunge ' + nomeMese(c.prossimo.mese) + ': +' + tondo(c.prossimo.lordo) + ' €.' : tondo(c.prossimo.lordo) + ' € a ' + nomeMese(c.prossimo.data.slice(0, 7)) + ' per ' + nomeMese(c.prossimo.mese) + '.');
    else if (c.al) note.push('Ultima rata: ' + nomeMese(c.al, true) + '.');
    if (c.nota) note.push(c.nota);
    return '<div class="credito"><div class="credito-testa"><span class="credito-nome">' + escapeHtml(c.nome) + '</span><span class="credito-tot">' + testa + '</span></div>' +
      (c.lordo > 0 && r.length ? righe(r) : '') +
      (note.length ? '<p class="credito-nota">' + escapeHtml(note.join(' ')) + '</p>' : '') + '</div>';
  });
  const totL = cr.reduce((a, c) => a + c.lordo, 0), totN = cr.reduce((a, c) => a + c.netto, 0);
  const tot = '<div class="credito credito-totale"><div class="credito-testa"><span class="credito-nome">In tutto</span><span class="credito-tot"><strong>' +
    fmtEUR(totL) + ' € lordi</strong><span>circa ' + fmtEUR(totN) + ' € netti</span></span></div></div>';
  return nudo ? '<h3 class="dettaglio-titolo">Chi ti deve soldi</h3>' + blocchi.join('') + tot
    : riquadro('Chi ti deve soldi', blocchi.join('') + tot);
}
function tondo(n) { return fmtEUR(n).replace(/,00$/, ''); }
function cap(t) { return t.charAt(0).toUpperCase() + t.slice(1); }

// Importi in centesimi. Le ipotesi sono separate dai dati del budget.
function quadroVisivo(data,q,plan=[0,0,0]){
  const cents=x=>Math.round((Number(x)||0)*100);
  const sum=(rows,value)=>rows.reduce((total,row)=>total+value(row),0);
  const day=Number(q.oggi.slice(-2)), days=q.speseLibere.giorniRestanti, n=day+days-1;
  const alive=xs=>(xs||[]).filter(x=>x&&!x._deleted);
  const date=BudgetCalcoli.itemDay;
  const expenses=alive(data.movements).filter(m=>!m.prevista);
  const items=expenses.filter(m=>date(m.date).slice(0,7)===q.mese);
  const wallet=q.portafoglio, free=q.speseLibere;
  const cats=[...q.barre,{id:'spese-libere',name:'Spese libere',speso:free.spesoMese,budget:free.budget}]
    .map((v,i)=>({id:v.id,name:v.name,limit:cents(v.budget),used:cents(v.speso),plan:plan[i],
      left:cents(v.budget)-cents(v.speso)-plan[i]}));
  const history=Array.from({length:n},()=>[0,0,0]);
  for(const m of items){
    const i=cats.findIndex(c=>c.id===m.category);
    if(i>=0)history[Number(date(m.date).slice(-2))-1][i]+=cents(m.amount);
  }
  const daily=history.map(row=>sum(row,v=>v));
  const before=sum(daily.slice(0,day-1),v=>v), today=daily[day-1];
  const initial=cents(wallet.resto), planned=sum(plan,v=>v), left=initial-planned;
  const fixed=cents(wallet.fisseDaUscire), spent=cents(wallet.speso), budget=cents(wallet.mensile);
  const available=budget-fixed-spent+before+today;
  const future=sum(daily.slice(day),v=>v);
  const first=q.avvio?.slice(0,7)===q.mese?Number(q.avvio.slice(-2)):1;
  const closed=day-first;
  const hasTrend=days===1 || (closed>=7 && daily.slice(first-1,day-1).some(v=>v>0));
  const velocity=closed>0?sum(daily.slice(first-1,day-1),v=>v)/closed:0;
  // Le spese future già presenti consumano parte della proiezione variabile.
  const projected=hasTrend?Math.max(0,Math.round(velocity*(days-1))-future):null;
  const margin=hasTrend?left-projected:null;
  const snap=alive(data.settings?.patrimonio?.storico).filter(s=>s.data&&s.data<=q.oggi)
    .sort((a,b)=>a.data.localeCompare(b.data)).at(-1);
  let assets=null;
  if(snap){
    const raw=sum(['fineco','contanti','busta','tinaba','azioni'],k=>cents(snap[k]));
    // Lo script salva Fineco pre-bonifico e Tinaba post-bonifico. Correggi solo con riscontro su entrambi.
    const moves=alive(data.cassaforte?.giroconti);
    const same=moves.filter(g=>date(g.date)===snap.data && g.fineco!=null && g.contanti!=null);
    const g=same.length===1?same[0]:null;
    const cf=data.cassaforte;
    const bank=cf?cents(cf.saldo)+sum(moves.filter(t=>date(t.date)<=snap.data &&
      (date(t.date)>date(cf.data)||(date(t.date)===date(cf.data)&&t.ts>cf.ts))),t=>cents(t.amount)*(t.verso==='tinaba'?1:-1)):null;
    const reconcile=g&&date(cf.data)<=snap.data&&bank===cents(snap.tinaba)&&
      cents(g.fineco)===cents(snap.fineco)&&cents(g.contanti)===cents(snap.contanti);
    const adjustment=reconcile?cents(g.amount)*(g.verso==='fineco'?1:-1):0;
    const base=raw+adjustment;
    const later=d=>date(d)>snap.data&&date(d)<=q.oggi;
    const incoming=sum(alive(data.incomeItems).filter(v=>v.status==='arrivata'&&later(v.receivedDate)),
      v=>cents(BudgetCalcoli.nettoEntrata(v,data.settings).lordo));
    const outgoing=sum(expenses.filter(m=>later(m.date)),m=>cents(m.amount));
    const value=base+incoming-outgoing;
    const laterEntries=sum(items.filter(m=>date(m.date)>q.oggi),m=>cents(m.amount));
    const due=sum(q.scadenze.filter(s=>s.date&&s.date.slice(0,7)<=q.mese),s=>
      Math.max(0,cents(s.amount)-sum(expenses.filter(m=>s.id&&m.scadenzaId===s.id),m=>cents(m.amount))));
    const remaining=fixed+due+laterEntries+planned;
    assets={raw,adjustment,base,asOf:snap.data,incoming,outgoing,value,due,laterEntries,remaining,
      end:hasTrend?value-remaining-projected:null};
  }
  return {cats,history,daily,days,n,day,before,today,initial,planned,left,fixed,spent,budget,
    available,future,closed,projected,margin,assets,velocity,first};
}

const eur=c=>euro(c/100);
const shortEuro=c=>tondoE(c/100);
const pctBar=(n,d)=>d>0?Math.max(0,Math.min(100,n*100/d)):0;
const planKey=()=>storageKey+':prova';
let requestedPlan=location.hash.match(/^#prova=(\d{4}-\d{2}-\d{2}),(\d{1,5}),(\d{1,5})$/);
if(requestedPlan)history.replaceState(history.state,'',location.pathname+location.search);
function preparePlan(q){
  const stamp=[q.oggi,q.portafoglio.speso,q.speseLibere.resto,...q.barre.map(b=>b.speso)].join('|');
  let saved;
  try{saved=JSON.parse(sessionStorage.getItem(planKey()))}catch{}
  const fields=[...document.querySelectorAll('#scenario input')];
  let amounts=[0,0,0];
  if(requestedPlan?.[1]===q.oggi)amounts=[+requestedPlan[2],+requestedPlan[3],0];
  else if(saved?.stamp===stamp)amounts=saved.amounts;
  requestedPlan=null;
  fields.forEach((f,i)=>{f.value=amounts[i]||''});
  if(saved&&saved.stamp!==stamp&&saved.amounts.some(Boolean)){
    $('plan-reset').hidden=false;
    $('plan-reset').textContent='Dati aggiornati. Ho azzerato la prova per evitare doppi conteggi.';
  }
  $('scenario').dataset.stamp=stamp;
  $('scenario').hidden=q.primaDellAvvio;
  $('overview').hidden=q.primaDellAvvio;
  if(!q.primaDellAvvio)drawDashboard(q);
}
function budgetRing(m){
  const parts=[['Disponibili','#79fb86',Math.max(0,m.left)],['Già spesi','#ffa16a',m.spent],['Fisse da pagare','#ffe076',m.fixed]];
  if(m.planned)parts.push(['In prova','#fff7e2',m.planned]);
  const total=parts.reduce((n,r)=>n+Math.max(0,r[2]),0);
  let offset=0;
  const arcs=parts.map(([,color,value])=>{
    const len=pctBar(value,total),start=offset;
    offset+=len;
    return len?'<circle cx="55" cy="55" r="46" pathLength="100" stroke="'+color+'" stroke-dasharray="'+len+' 100" stroke-dashoffset="'+(-start)+'"/>':'';
  }).join('');
  const percent=m.budget>0&&m.left>=0?(m.left>0&&m.left*100<m.budget?'&lt;1':Math.floor(m.left*100/m.budget))+'%':null;
  const ring=percent&&m.spent>=0&&m.fixed>=0&&total===m.budget?
    '<div class="donut" aria-hidden="true"><svg viewBox="0 0 110 110" fill="none" stroke-width="14">'+arcs+'</svg><b>'+percent+'</b><small>restante</small></div>':'';
  return '<div class="distribution">'+ring+'<div><div class="legend"><b>Budget del mese</b><b>'+eur(m.budget)+'</b></div>'+
    parts.map(([label,color,value])=>'<div class="legend"><span><i style="background:'+color+'"></i>'+label+'</span>'+eur(value)+'</div>').join('')+'</div></div>';
}
function forecast(m,exact=false){
  if(m.margin===null)return 'Stima non disponibile';
  if(!m.margin)return '0 €';
  const amount=Math.abs(m.margin);
  const label=exact||amount<100?eur(amount):shortEuro(Math.round(amount/100)*100);
  return (m.margin>0?'+':'−')+label;
}
function drawDashboard(q){
  const fields=[...document.querySelectorAll('#scenario input')];
  const invalid=fields.some(f=>!f.validity.valid);
  const amounts=fields.map(f=>invalid?0:Number(f.value));
  try{sessionStorage.setItem(planKey(),JSON.stringify({stamp:$('scenario').dataset.stamp,amounts}))}catch{}
  $('plan-warning').textContent=invalid?'Inserisci importi positivi con al massimo due decimali. La simulazione è sospesa.':'';
  const m=quadroVisivo(datiCalcolo(),q,amounts.map(x=>Math.round(x*100)));
  if(m.planned)$('plan-reset').hidden=true;
  const sim=m.planned>0,days=m.days-(sim?1:0);
  const deficit=m.left<0;
  const over=m.cats.filter(c=>c.left<0);
  const free=m.cats[2];
  const freeToday=Math.min(free.left,Math.round(q.speseLibere.restaOggi*100)-free.plan);
  const individual=freeToday<0?'Oltre la quota di oggi · '+conSegno(freeToday/100):freeToday===0?'Quota di oggi esaurita':'Di cui '+eur(freeToday)+' per oggi';

  const daily=days>0?Math.round(m.left/days):null;
  const until='Fino al '+m.n+' '+nomeMese(q.mese);
  const title=deficit?'Budget superato di':sim?'Potremmo ancora spendere':'Possiamo ancora spendere';
  const status=deficit?'Fuori budget':!m.left?'Budget esaurito':
    over.length?'Oltre il limite · '+over.map(c=>c.name).join(', '):m.cats.some(c=>!c.left)?'Una categoria esaurita':'Entro il budget';
  $('wallet').classList.toggle('danger',deficit||over.length>0);
  $('wallet').classList.toggle('empty',!m.left||m.cats.some(c=>!c.left));
  $('wallet').innerHTML='<div class="dash-row"><b>'+(sim?'Simulazione · ':'')+until+'</b><span class="dash-tag">'+status+'</span></div>'+
    '<div class="balance"><div><span>'+title+'</span><strong>'+eur(Math.abs(m.left))+'</strong></div>'+
    (days&&!deficit?'<div><span>'+(sim?'Media da domani':'Media da oggi')+'</span><strong>'+eur(daily)+'<small> / giorno</small></strong></div>':'')+'</div>'+
    '<p class="daily-help">'+(days?(days===1?'1 giorno':days+' giorni')+(sim?' da domani':' da oggi')+' · ':'')+'Fisse già sottratte</p>'+
    (sim&&days?'<p>Se oggi non spendiamo altro</p>':'')+budgetRing(m)+
    '<button type="button" class="forecast-link'+(m.margin<0?' warn':m.margin>0?' positive':'')+'" aria-controls="outlook"><span>Stima a fine mese</span><b>'+forecast(m)+' ›</b></button>';
  $('wallet').querySelector('.forecast-link').onclick=()=>{
    $('outlook').focus({preventScroll:true});
    $('outlook').scrollIntoView({block:'start'});
  };
  $('plan-button').textContent=sim?'Modifica simulazione':'Simula una spesa';
  $('plan-clear').hidden=!sim;
  $('plan-total').textContent=sim?'Totale ipotizzato · '+eur(m.planned):'Nessuna spesa simulata';
  const names=['Spesa e casa','Benzina','Spese libere'];
  $('caps').innerHTML='<div class="dash-row"><h2>Quanto resta per categoria</h2>'+(sim?'<span>Con la simulazione</span>':'')+'</div>'+
    m.cats.map((c,i)=>{
      const ratio=pctBar(c.left,c.limit);
      const tone=c.left<0?'excess':!c.left?'empty':ratio<=20?'low':ratio<=40?'watch':'';
      const tag=c.left<0?'':!c.left?'Esaurito · ':tone==='low'?'Quasi finito · ':'';
      return '<div class="meter '+tone+'"><div class="dash-row"><b>'+names[i]+'</b><span class="'+(c.left<0?'st-over':'')+'"><strong>'+tag+(c.left<0?conSegno(c.left/100):eur(c.left))+'</strong> su '+shortEuro(c.limit)+'</span></div>'+
        '<div class="track" aria-hidden="true"><i style="width:'+ratio+'%"></i></div>'+
        (c.plan?'<small>'+shortEuro(c.used)+' spesi + '+shortEuro(c.plan)+' in prova</small>':'')+(i===2?'<small class="free-hint'+(freeToday<0?' exceeded':'')+'">'+individual+'</small>':'')+'</div>';
    }).join('')+
    (m.cats.reduce((s,c)=>s+c.left,0)>m.left?'<p class="notice">La somma delle categorie supera il budget totale. Vale il limite in alto.</p>':'');
  const a=m.assets,cf=q.cassaforte;
  const fund=cf&&cf.risparmio>0?Math.floor(pctBar(cf.saldo,cf.risparmio)):null;
  $('glance').innerHTML='<button data-jump="wealth"><span>Patrimonio stimato</span><strong>'+(a?eur(a.value):'—')+'</strong><small>Oggi · senza crediti ›</small></button>'+
    '<button data-jump="cassa"><span>Cassaforte</span><strong>'+(fund!==null?'Fondo al '+fund+'%':cf?euro(cf.saldo):'—')+'</strong><small>'+(fund!==null&&fund<100?'Mancano '+euro(round2(cf.risparmio-cf.saldo)):fund===100?'Fondo coperto':'Vedi dettagli')+' ›</small></button>';
  $('trial-free').textContent=free.plan?'Prova · '+eur(free.plan)+' di spese libere. La quota effettiva è indicata nel calcolo.':'';
  document.querySelector('.math summary').textContent='Spese libere oggi';
  const opens=[...document.querySelectorAll('#overview details[open][data-k]')].map(el=>el.dataset.k);
  $('outlook').innerHTML=outlookChart(m,sim);
  $('wealth').innerHTML=wealthCard(m,sim);
  document.querySelectorAll('#overview details[data-k]').forEach(el=>el.open=opens.includes(el.dataset.k));
}
function outlookChart(m,sim){
  const start=m.left+m.before+m.today+m.planned;
  let amount=start;
  const series=[start,...m.daily.slice(0,m.day).map((v,i)=>amount-=v+(i===m.day-1?m.planned:0))];
  const high=Math.max(0,...series,m.margin??0), low=Math.min(0,...series,m.margin??0);
  const x=d=>6+288*d/m.n, y=v=>10+100*(high-v)/Math.max(1,high-low);
  const pt=(d,v)=>x(d)+','+y(v);
  const path=series.map((v,i)=>pt(i,v)).join(' ');
  const endpoint=m.margin===null?m.left:m.margin;
  const color=endpoint<0?'#b23626':'#008434';
  const plot='<svg class="trend-plot" viewBox="0 0 300 138" aria-hidden="true">'+
    '<polygon points="6,'+y(0)+' '+path+' '+pt(m.day,0)+'" fill="#d9f9e1"/>'+
    '<path d="M6 '+y(0)+'H294" stroke="#b23626" stroke-width="1.5"/>'+
    '<path d="M'+x(m.day)+' 6V116" stroke="#968767" stroke-dasharray="3 3"/>'+
    '<polyline points="'+path+'" stroke="#008434" fill="none" stroke-width="3" stroke-linejoin="round"/>'+
    (m.margin===null?'':'<line x1="'+x(m.day)+'" y1="'+y(m.left)+'" x2="294" y2="'+y(endpoint)+'" stroke="'+color+'" stroke-width="3" stroke-dasharray="5 4"/><circle cx="294" cy="'+y(endpoint)+'" r="4" fill="'+color+'"/>')+
    '<circle cx="'+x(m.day)+'" cy="'+y(m.left)+'" r="4.5" stroke="white" fill="#008434"/>'+
    '<g fill="#665d50" font-size="12">'+(m.day>6?'<text x="5" y="133">Inizio</text>':'')+
    '<text text-anchor="middle" x="'+Math.max(24,Math.min(274,x(m.day)))+'" y="133">Oggi</text>'+
    (m.n-m.day>7?'<text text-anchor="end" x="295" y="133">Fine mese</text>':'')+'</g></svg>';
  return '<div class="dash-row"><h2>Andamento del budget</h2>'+(sim?'<span>Con la simulazione</span>':'')+'</div>'+
    '<div class="estimate '+(m.margin<0?'st-over':'')+'">'+forecast(m,true)+' a fine mese</div>'+
    '<div class="dash-row"><span>Residuo oggi</span><b>'+eur(m.left)+'</b></div>'+plot+
    '<div class="plot-key'+(endpoint<0?' negative':'')+'"><span>Residuo</span>'+(m.margin===null||m.days===1?'':'<span>Previsione</span>')+'<span>Limite 0 €</span></div>'+
    '<p class="brief">'+(m.margin===null?'Per la stima servono 7 giorni conclusi e almeno una spesa variabile.':m.days===1?'Oggi si chiude il mese.':'Se oggi non spendiamo altro e da domani manteniamo la media di '+eur(Math.round(m.velocity))+' al giorno.')+'</p>'+
    dettaglio('trend','Vedi i giorni e il calcolo',
      '<p class="brief">La linea parte dal budget al netto di spese fisse e altri importi già impegnati. '+(sim?'La prova è inclusa nel punto di oggi. ':'')+'La stima usa la media dei giorni conclusi, inclusi quelli senza spese. Una spesa grande può alterarla. Le fisse sono già coperte dal calcolo del portafoglio.</p>'+
      righe([rigaSoldi('Disponibile iniziale',eur(start)),rigaSoldi('Residuo'+(sim?' dopo la prova':''),eur(m.left)),...(m.projected===null?[]:[rigaSoldi('Altre spese variabili stimate',eur(m.projected))]),
        ...m.daily.map((v,i)=>i<m.day||v?rigaSoldi('Giorno '+(i+1)+(i===m.day-1?' · oggi':''),eur(v)):'')]));
}
function wealthCard(m,sim){
  const a=m.assets;
  if(!a)return '<h2>Patrimonio</h2><p class="brief">Per iniziare, comunica i saldi in chat.</p>';
  const labels=[fmtGiorno(a.asOf)+(a.adjustment?' · riallineato':''),'Oggi',...(a.end===null?[]:['Fine mese'])],vals=[a.base,a.value,...(a.end===null?[]:[a.end])];
  const max=Math.max(1,...vals.map(Math.abs));
  const graph=vals.map((v,i)=>'<div class="asset-row"><div class="dash-row"><span>'+labels[i]+'</span><b>'+eur(v)+'</b></div><div class="track"><i class="'+(i===2?'trial':'')+'" style="width:'+pctBar(Math.abs(v),max)+'%;'+(v<0?'background:#a62227':'')+'"></i></div></div>').join('');
  return '<h2>Patrimonio · stima</h2><p class="brief">Conti, contanti, busta e azioni. Crediti esclusi.</p>'+graph+
    (a.end===null?'<p class="brief">Proiezione in attesa di più dati.</p>':'<p class="brief">Fine mese '+(sim?'con gli acquisti simulati e ':'con ')+'il ritmo stimato. Entrate attese escluse.</p>')+
    dettaglio('estimate','Da dove arriva la stima',
      '<p class="brief">Parto dai saldi del '+fmtGiorno(a.asOf)+', considerati di fine giornata. Uso i movimenti registrati dal giorno seguente. I bonifici interni non cambiano il totale. Il valore delle azioni resta quello dichiarato.</p>'+
      righe([rigaSoldi('Saldi dichiarati',eur(a.raw)),...(a.adjustment?[rigaSoldi('Allineamento del bonifico già incluso solo in Tinaba',eur(a.adjustment))]:[]),rigaSoldi('Incassi successivi',eur(a.incoming)),rigaSoldi('Spese successive',eur(-a.outgoing)),rigaSoldi('Oggi',eur(a.value),'quadro-margin'),
        rigaSoldi('Fisse da pagare',eur(-m.fixed)),rigaSoldi('Scadenze datate entro fine mese, inclusi arretrati',eur(-a.due)),rigaSoldi('Movimenti futuri del mese',eur(-a.laterEntries)),
        ...(m.planned?[rigaSoldi('In prova',eur(-m.planned))]:[]),...(m.projected===null?[]:[rigaSoldi('Altre spese variabili',eur(-m.projected)),rigaSoldi('Fine mese',eur(a.end),'quadro-margin')])])+
      '<p class="brief">Esclusi gli impegni senza data e le uscite future non previste. Le scadenze già finanziate vanno ancora pagate. Sottraggo solo la parte senza pagamenti collegati. Le stime dipendono dalla completezza dei movimenti.</p>');
}
function bindPlan(){
  const form=$('plan-fields'),button=$('plan-button');
  const toggle=open=>{form.hidden=!open;button.setAttribute('aria-expanded',String(open))};
  button.onclick=()=>{$('plan-reset').hidden=true;toggle(form.hidden);if(!form.hidden)form.querySelector('input').focus()};
  $('plan-done').onclick=()=>{toggle(false);$('wallet').scrollIntoView({block:'start'})};
  $('plan-clear').onclick=()=>{form.reset();toggle(false);refresh()};
  function refresh(){drawDashboard(BudgetCalcoli.quadro(datiCalcolo(),new Date()))}
  form.oninput=refresh;
  form.onsubmit=e=>{e.preventDefault();$('plan-done').click()};
  window.addEventListener('hashchange',()=>{
    const match=location.hash.match(/^#prova=(\d{4}-\d{2}-\d{2}),(\d{1,5}),(\d{1,5})$/);
    if(!match)return;
    requestedPlan=match;
    history.replaceState(history.state,'',location.pathname+location.search);
    if(storageKey&&snapshot().settings){mostraScheda('month-screen');renderHome()}
  });
  $('glance').onclick=e=>{
    const jump=e.target.closest('button')?.dataset.jump;
    if(!jump)return;
    const dest=jump==='wealth'?$('wealth'):document.querySelector('[data-k=cassa]');
    if(jump==='wealth'){
      $('asset-detail').open=true;
      $('asset-detail').querySelector('summary').focus({preventScroll:true});
    }
    if(!dest)return;
    if(dest.tagName==='DETAILS')dest.open=true;
    (jump==='wealth'?$('asset-detail'):dest).scrollIntoView({block:'start'});
  };
}

function renderHome() {
  const home = document.getElementById('home-content');
  if (!home || !storageKey || !snapshot().settings) return;
  const q = BudgetCalcoli.quadro(datiCalcolo(), new Date());
  const sl = q.speseLibere;
  const heroCard = document.querySelector('.hero-card');
  const heroLabel = document.getElementById('hero-label');
  const heroEl = document.getElementById('hero-residuo');
  const heroSub = document.getElementById('hero-sub');
  const heroPace = document.getElementById('hero-pace');

  if (q.primaDellAvvio) {
    heroLabel.textContent = 'Spese libere: ogni mese';
    heroEl.textContent = fmtEUR(sl.budget) + ' €';
    heroEl.classList.remove('hero-negative');
    heroCard.classList.remove('hero-card-negative', 'hero-giallo', 'hero-arancio');
    document.getElementById('hero-stato').classList.add('hidden');
    heroSub.textContent = 'Dal ' + giornoBreve(q.avvio) + ' qui vedi quanto puoi spendere ogni giorno.';
    heroPace.classList.add('hidden');
  } else {
    const mese=nomeMese(q.mese), oltre=sl.resto<0, giorno=sl.restaOggi<0;
    const stato=oltre?'rosso':sl.resto===0?'giallo':giorno?'arancio':sl.restaOggi<=sl.quotaOggi*.25?'giallo':'verde';
    heroLabel.textContent=oltre?'Spese libere · Oltre il budget di '+mese:
      sl.resto===0?'Spese libere · Residuo di '+mese:giorno?'Spese libere · Oltre la quota di oggi':'Solo spese libere · Oggi';
    heroEl.textContent=euro(Math.abs(sl.resto<=0?sl.resto:sl.restaOggi));
    const parole={verde:'In linea per oggi',giallo:sl.resto===0?'Budget mensile esaurito':sl.restaOggi===0?'Quota di oggi esaurita':'Quasi al limite di oggi',arancio:'La quota dei prossimi giorni si riduce',rosso:'Nessuna disponibilità per oggi'};

    heroEl.classList.toggle('hero-negative', stato === 'rosso');
    heroCard.classList.toggle('hero-card-negative', stato === 'rosso');
    heroCard.classList.toggle('hero-giallo', stato === 'giallo');
    heroCard.classList.toggle('hero-arancio', stato === 'arancio');
    const pill = document.getElementById('hero-stato');
    pill.textContent = parole[stato];
    pill.classList.remove('hidden');
    const gg = sl.giorniRestanti === 1 ? '1 giorno' : sl.giorniRestanti + ' giorni';
    heroSub.textContent = sl.resto >= 0
      ? 'Restano ' + fmtEUR(sl.resto) + ' € di spese libere fino a fine mese (' + gg + ').'
      : 'Hai superato le spese libere del mese di ' + fmtEUR(-sl.resto) + ' €.';
    const pace = [];
    if (sl.spesoOggi > 0) pace.push('<span>Oggi hai speso ' + fmtEUR(sl.spesoOggi) + ' € su ' + fmtEUR(sl.quotaOggi) + ' €</span>');
    if (sl.chiusuraIeri) pace.push('<span>Rispetto alla quota di ieri</span><span class="pace-value">' + conSegno(sl.chiusuraIeri.saldo) + '</span>');
    if(sl.restaOggi<0&&sl.resto<=0)pace.unshift('<span>Quota di oggi · '+conSegno(sl.restaOggi)+'</span>');
    heroPace.innerHTML = pace.join('<span class="pace-meta">·</span>');
    heroPace.classList.toggle('hidden', pace.length === 0);
  }
  heroSub.classList.remove('hidden');
  $('hero-agg').textContent = q.ultimoMovimento ? 'Ultima spesa · '+fmtGiorno(q.ultimoMovimento)+' ›':'Nessuna spesa registrata';
  $('hero-agg').disabled=!q.ultimoMovimento;
  $('hero-agg').onclick=()=>{
    currentMonth=startOfMonth(dateFromISO(q.ultimoMovimento));
    $('movements-sort').value='date';
    resetFilters();refreshAllCachesAndRender();window.fromLatest=true;mostraScheda('movements-screen');window.fromLatest=false;
    const latest=cachedMovements.find(m=>!m.isRecurring && localISO(new Date(m.date))===q.ultimoMovimento);
    Array.from(document.querySelectorAll('.movement-item')).find(el=>el.dataset.id===latest?.id)?.focus();
  };
  if(schedaAttiva==='month-screen')$('header-title').textContent='Oggi · '+giornoCorto(q.oggi);

  preparePlan(q);
  if(!$('overview').contains(heroCard)&&!q.primaDellAvvio)$('caps').after(heroCard);
  if(q.primaDellAvvio)$('overview').after(heroCard);
  const box = {};
  if (!q.primaDellAvvio) box.mese = htmlQuestoMese(q);
  box.scad = htmlScadenzeVicine(q.scadenze);
  box.cassa = htmlCassaforteBreve(q.cassaforte);
  box.soldi = htmlSoldiBreve();
  const tre = window.matchMedia('(min-width: 1180px)').matches;
  const due = window.matchMedia('(min-width: 768px)').matches;
  const gruppi = tre ? [['scad'], ['cassa'], ['soldi']]
    : due ? [['scad'], ['cassa', 'soldi']]
    : [['scad', 'cassa', 'soldi']];
  const colonne = gruppi.map(g => g.map(k => box[k] || '').join('')).filter(Boolean)
    .map(c => '<div class="home-col">' + c + '</div>').join('');
  // Il ridisegno (sincronizzazione, nuova spesa) lascia aperti i dettagli che erano aperti.
  const aperti = new Set(Array.from(home.querySelectorAll('details[open]')).map(d => d.dataset.k));
  home.innerHTML = (box.mese||'')+'<div class="home-grid home-col-' + gruppi.length + '">' + colonne + '</div>';
  const graph=home.querySelector('.pat-grafico');
  if(graph){
    for(const node of graph.querySelectorAll('.pat-punto')){
      const update=()=>{graph.nextElementSibling.textContent=node.getAttribute('aria-label');
        graph.querySelectorAll('.pat-punto').forEach(p=>p.setAttribute('aria-pressed',String(p===node)))};
      node.onclick=node.onfocus=update;
      node.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();update()}};
    }
    graph.querySelector('.pat-ultimo').onclick();
  }
  home.querySelectorAll('details').forEach(d => { if (aperti.has(d.dataset.k)) d.open = true; });
}

function tondoE(n) { return tondo(round2(n)) + ' €'; }
function giornoCorto(k) { const [, m, d] = k.split('-').map(Number); return d + ' ' + MESI_BREVI[m - 1]; }
function dettaglio(k, testo, corpo) {
  return '<details class="dettaglio" data-k="' + k + '"><summary>' + escapeHtml(testo) + '</summary><div class="dettaglio-corpo">' + corpo + '</div></details>';
}

function htmlQuestoMese(q) {
  const p=q.portafoglio, nome=nomeMese(q.mese);
  const conto = righe([
    rigaSoldi('Portafoglio del mese', fmtEUR(p.mensile) + ' €'),
    rigaSoldi('− Già speso', fmtEUR(p.speso) + ' €', 'neg'),
    rigaSoldi('− Fisse da pagare', fmtEUR(p.fisseDaUscire) + ' €', 'neg'),
    rigaSoldi('= Resta per spesa, benzina e spese libere', euro(p.resto), 'quadro-margin ' + (p.resto >= 0 ? 'quadro-good' : 'quadro-bad'))
  ]) + '<button type="button" class="btn-link" data-vai="diagnosi-screen">Vedi le spese di '+nome.toLowerCase()+'</button>';
  return dettaglio('mese','Come si calcola il budget di '+nome,conto);
}

function htmlScadenzeVicine(tutte){
  const limit=dateFromISO(todayISO());limit.setDate(limit.getDate()+30);
  const rank=s=>s.scaduta?0:!s.date?2:s.date<=localISO(limit)?1:3;
  const ordered=[...tutte].sort((a,b)=>rank(a)-rank(b)||String(a.date).localeCompare(String(b.date)));
  const count=Math.min(3,ordered.filter(s=>rank(s)<3).length);
  const row=s=>{
    const label=!s.date?'Data da verificare':fmtGiorno(s.date)+' · '+(s.scaduta?'Scaduta':s.date===todayISO()?'Oggi':rank(s)===1?'In arrivo':'In programma');
    return '<div class="quadro-row"><span><small class="'+(s.scaduta?'st-over':'')+'">'+escapeHtml(label)+(s.finanziata?' · Già su Fineco':s.daRiserva?' · Riserva imposta':'')+'</small>'+escapeHtml(s.name)+'</span><strong>'+euro(s.amount)+'</strong></div>';
  };
  return '<div id="due">'+riquadro('Prossime scadenze',(count?righe(ordered.slice(0,count).map(row)):'<p class="money-hint">Nessuna scadenza nei prossimi 30 giorni.</p>')+
    (ordered.length>count?dettaglio('scad','Altre scadenze ('+(ordered.length-count)+')',righe(ordered.slice(count).map(row))):''))+'</div>';
}


function htmlCassaforteBreve(c) {
  if (!c) return riquadro('Cassaforte', htmlCassaforte(c));
  const fuori = round2(c.saldo - c.risparmio);
  const impegni = Math.max(c.riservaImposta - c.riservaFinanziata, 0) + c.scadenzeDestinate;
  const mancaImpegni = round2(Math.max(impegni - Math.max(fuori, 0), 0));
  const pct=c.risparmio>0?Math.max(0,Math.min(100,Math.floor(c.saldo/c.risparmio*100))):100;
  const summary='<p class="giudizio '+(fuori<0?'st-giallo':'st-ok')+'">'+(fuori<0?'Fondo emergenze al '+pct+'%':'Fondo emergenze coperto')+'</p>'+
    '<p class="brief">'+(fuori<0?'Mancano <strong>'+euro(-fuori)+'</strong> al fondo. ':'')+
    (mancaImpegni>0?'Da coprire per imposta e scadenze <strong>'+euro(mancaImpegni)+'</strong>.':'Imposta e scadenze coperte.')+'</p>';
  const plan=righe([saldoRiga('Saldo dopo gli impegni',c.libero)])+
    '<p class="brief">Il piano comprende fondo, imposta e scadenze con date diverse. Le entrate attese sono escluse fino all’incasso.</p>'+
    '<a class="btn-link" href="#due">Controlla le scadenze</a><button type="button" class="btn-link" data-vai="diagnosi-screen" data-income>Vedi le entrate attese</button>';

  const medie = (lsRead('settings', {}).medie) || {};
  const righeMedie = Object.keys(medie).map(id => rigaSoldi(((getCategory(id) || {}).name || id) + ' (media)', fmtEUR(medie[id]) + ' € al mese'));
  const corpoMedie = righeMedie.length ? '<h3 class="dettaglio-titolo">Spese medie pagate dalla cassaforte</h3>' + righe(righeMedie) +
    '<p class="money-hint">Servono solo per orientarsi: si pagano quando capitano.</p>' : '';
  return riquadro('Cassaforte',summary+dettaglio('cassa','Piano dei prossimi 12 mesi',plan+
    dettaglio('tinaba','Dal conto alla cassaforte',htmlCassaforte(c))+corpoMedie));
}
function htmlSoldiBreve(){
  const p=calcolaPatrimonio(),cr=htmlCrediti(true);
  return (p?riquadro('Patrimonio al '+fmtGiorno(p.f.data),righe([rigaSoldi('Senza crediti',euro(p.tot))])+
    (p.diff===null?'':saldoRiga('Rispetto a '+p.mesi.at(-2).etichetta,p.diff))+
    dettaglio('soldi','Saldi e andamento',rigaSoldi('Liquidità a quella data',euro(p.liquidita))+htmlPatrimonio(true))):'')+
    (cr?riquadro('Crediti',dettaglio('crediti','Chi ti deve soldi',cr)):'');
}

// ============================================================
// COME FUNZIONA: budget, fisse, scadenze e regola del bonifico, in sola lettura
// ============================================================
function renderComeFunziona() {
  const box = document.getElementById('come-content');
  if (!box) return;
  const dati = datiCalcolo();
  const q = BudgetCalcoli.quadro(dati, new Date());
  const settings = dati.settings || {};
  const fisse = activeOnly(dati.recurring).filter(r => r.active !== false);
  const totFisse = fisse.reduce((a, r) => a + (Number(r.amount) || 0), 0);
  // Regole: solo parole. I numeri di oggi stanno in Home, le medie nel dettaglio della Cassaforte.
  const voci = q.barre.slice(0, 1).concat([{ id: 'spese-libere', budget: q.speseLibere.budget }], q.barre.slice(1))
    .map(b => fmtEUR(b.budget) + ' € per ' + (((getCategory(b.id) || {}).name || b.id).toLowerCase()));
  voci.push(fmtEUR(totFisse) + ' € di spese fisse');
  const arrotondato = Math.abs(q.barre.reduce((a, b) => a + b.budget, 0) + q.speseLibere.budget + totFisse - q.portafoglio.mensile) >= 0.01;
  const testoPortafoglio = '<p class="money-hint">Ogni mese il portafoglio è di ' + fmtEUR(q.portafoglio.mensile) + ' €' + (arrotondato ? ' (arrotondato)' : '') + ': ' +
    voci.slice(0, -1).join(', ') + ' e ' + voci[voci.length - 1] + '. Quello che resta per spesa, benzina e spese libere lo trovi in Oggi, nel riepilogo del mese.</p>' +
    '<p class="money-hint">Questi numeri li aggiorna Claude: per cambiarli, scrivigli in chat.</p>';

  const risparmio = settings.risparmio || {};
  const pct = Number(settings.taxPctDefault ?? 12);
  const testoCassaforte = '<p class="money-hint">La cassaforte tiene da parte il ' + pct +
    '% dell’importo lordo di ogni fattura per l’imposta, i soldi delle scadenze dei prossimi 12 mesi' +
    (risparmio.base || risparmio.mensile ? ' e il fondo emergenze, che non si tocca: ' + fmtEUR(risparmio.base || 0) + ' € più ' + fmtEUR(risparmio.mensile || 0) + ' € al mese' + (risparmio.dal ? ' da ' + monthLabel(dateFromISO(risparmio.dal + '-01')) : '') : '') +
    '. Salute, auto, veterinario e regali si pagano dalla cassaforte quando capitano: le medie le trovi in Oggi, nel dettaglio della Cassaforte.</p>';

  box.innerHTML=riquadro('Il primo del mese','<p class="brief">Invia in chat il saldo Fineco e i contanti, esclusa la busta personale. Per aggiornare il patrimonio aggiungi il valore delle azioni e della busta.</p><p class="brief">Claude calcola un solo bonifico tra Fineco e Tinaba per riportare il portafoglio a '+euro(q.portafoglio.mensile)+' e finanziare le scadenze e l’imposta del mese.</p>')+
    riquadro('Come funziona',dettaglio('port','Portafoglio',testoPortafoglio)+
    dettaglio('fix','Fisse','Un pagamento resta previsto fino alla registrazione. Se lo salti vale solo per quel mese.')+
    dettaglio('safe','Cassaforte',testoCassaforte)+dettaglio('cr','Crediti','Le entrate attese entrano nei saldi solo quando le incassi.'))+
    '<button id="logout-btn" class="btn-link">Esci da Budget 2</button>';
  bindLogout();
}

function renderDiagnosi() {
  const c = document.getElementById('diagnosi-content');
  if (!c) return;
  const d = BudgetCalcoli.diagnosi(datiCalcolo(), monthKey(currentMonth));
  document.getElementById('diagnosi-month').textContent = monthLabel(currentMonth);
  const sezione = (titolo, r) => r.length ? riquadro(titolo, righe(r)) : '';
  const avviso = d.giorniConSpese < 7
    ? '<p class="money-hint diagnosi-avviso">Spese registrate in ' + d.giorniConSpese + (d.giorniConSpese === 1 ? ' giorno' : ' giorni') + ': i totali sono ancora parziali.</p>'
    : '';
  const totali=[
    rigaSoldi('Dal portafoglio',euro(d.portafoglio.speso)),
    rigaSoldi('di cui variabili',euro(d.variabili),'indent'),
    rigaSoldi('di cui fisse',euro(d.fisse),'indent'),
    rigaSoldi('Dalla cassaforte',euro(d.cassaforte))
  ];

  let cassa='';
  if(d.cassa){
    const k=d.cassa,f=k.fineMese;
    const r=[rigaSoldi('Entrate regolari',euro(k.entrate))]
      .concat(k.voci.map(v=>rigaSoldi(v.name,euro(v.amount),'indent')))
      .concat([rigaSoldi('Speso in tutto','−'+euro(k.speso)),saldoRiga(f?'Cassa oggi':'Cassa del mese',k.saldo)]);
    if(f) r.push(rigaSoldi('Fisse ancora da pagare','−'+euro(f.fisseDaUscire)),rigaSoldi('Budget rimasto: spesa e casa, spese libere, benzina','−'+euro(f.budgetRestante)),saldoRiga('A fine mese, se paghi le fisse e usi tutto il budget rimasto',f.saldo));
    cassa=riquadro('Cassa netta',righe(r)+'<p class="money-hint">Entrate di un mese normale, già nette di INPS e imposta; le royalties sono la media mensile, anche se arrivano ogni 3-4 mesi. Le spese sono tutte, fisse e cassaforte comprese'+(k.esclusi?', tranne '+euro(k.esclusi)+' di INPS e imposta, già tolti dalle entrate':'')+'.</p>');
  }
  const categorie=d.categorie.filter(x=>x.budget>0).map(x=>
    saldoRiga(x.name,round2(x.budget-x.speso))+
    '<p class="limit-note">'+euro(x.speso)+' spesi su '+euro(x.budget)+'</p>');
  const metodi = d.perMetodo.map(x => rigaSoldi(x.metodo.charAt(0).toUpperCase() + x.metodo.slice(1), fmtEUR(x.importo) + ' €'));

  const breakdown=d.categorie.filter(v=>v.speso>0).map(v=>{
    const col=getCategory(v.id)?.color||'#087632';
    const share=pctBar(v.speso,d.totale);
    const percent=share>0&&share<1?'<1':share<100&&share>99?'>99':Math.round(share);
    return '<div class="cost">'+rigaSoldi(v.name+(d.totale>0?' · '+percent+'%':''),euro(v.speso))+
      '<div class="track"><i style="background:'+col+';width:'+share+'%"></i></div></div>';
  }).join('');
  const avvio=lsRead('settings',{}).avvio;
  const before=avvio && d.mese<avvio.slice(0,7);
  const due=BudgetCalcoli.quadro(datiCalcolo(),new Date()).entrateAttese;
  const now=d.mese===monthKey(new Date());
  const expected=now?[...due.inRitardo,...due.inArrivo]:d.entrateAttese;
  c.innerHTML=(before?riquadro('Prima dell’avvio','Il budget parte da '+nomeMese(avvio,true)+'.'):
    riquadro('Speso in tutto · '+euro(d.totale),righe(totali)+avviso)+cassa+(breakdown?riquadro('Quota del totale speso',breakdown+(categorie.length?dettaglio('limiti','Quanto resta per categoria',righe(categorie)):'')):sezione('Quanto resta per categoria',categorie)))+
    sezione('Entrate incassate',d.entrateArrivate.map(v=>rigaSoldi(fmtGiorno(v.day)+' · '+v.name,euro(v.lordo))))+
    '<div id="expected">'+riquadro((now?'Tutte le entrate attese':'Entrate attese del mese')+' · escluse dai saldi',expected.length?righe(expected.map(v=>{
      const date=v.expectedDate||v.day,late=date && date<todayISO();
      return rigaSoldi((late?'In ritardo · ':'')+(fmtGiorno(date)||'Data da verificare')+' · '+v.name,euro(v.lordo),late?'riga-negativa':'')
    })):'Nessuna entrata attesa.')+'</div>'+(before?'':sezione('Per metodo di pagamento',metodi));
}

function bindDiagnosi() {
  document.getElementById('diagnosi-prev').addEventListener('click', () => document.getElementById('prev-month').click());
  document.getElementById('diagnosi-next').addEventListener('click', () => document.getElementById('next-month').click());
}

// ============================================================
// MOVIMENTI
// ============================================================
function resetFilters(){
  $('movements-category-filter').value='';
  $('show-recurring-toggle').checked=true;
  renderMovements();
}
function renderMovements() {
  const catFilter = document.getElementById('movements-category-filter').value;
  const showRecurring = document.getElementById('show-recurring-toggle').checked;
  let list = cachedMovements.slice();
  if (catFilter) list = list.filter(m => m.category === catFilter);
  if (!showRecurring) list = list.filter(m => !m.isRecurring);
  const sortEl = document.getElementById('movements-sort');
  const sortBy = sortEl ? sortEl.value : 'date';
  if (sortBy === 'amount') list.sort((a, b) => (b.amount || 0) - (a.amount || 0));
  else list.sort((a, b) => +new Date(b.date) - +new Date(a.date));
  const c = document.getElementById('movements-list');
  const category=getCategory(catFilter)?.name;
  $('filters-label').textContent=category||'Filtri';
  const recorded=list.filter(m=>!m.prevista);
  const sum=recorded.reduce((n,m)=>n+Math.round(Number(m.amount||0)*100),0);
  $('visible-total').innerHTML=list.length?'<span>Spese visibili · '+recorded.length+'</span><b>'+eur(sum)+'</b>'+
    (recorded.length<list.length?'<small>Previsioni escluse dal totale</small>':''):'';
  $('visible-total').hidden=!list.length;
  if(!list.length){
    c.innerHTML='<p class="empty-msg">Nessun movimento'+(category?' per '+escapeHtml(category):'')+' a '+monthLabel(currentMonth)+'.</p>'+(category||cachedMovements.length?'<button class="btn-link" id="reset">Mostra tutte</button>':'');
    if($('reset'))$('reset').onclick=resetFilters;
    return;
  }
  c.innerHTML = list.map(m => {
    const cat = getCategory(m.category);
    const d = new Date(m.date);
    const dateStr = d.getDate() + ' ' + MESI_BREVI[d.getMonth()];
    return '<div class="movement-item" data-id="' + escapeHtml(m.id) + '" role="button" tabindex="0" aria-label="Correggi '+dateStr+' · '+escapeHtml(cat?.name||'Spesa')+' · ' + fmtEUR(m.amount) + ' €">' +
      '<div class="movement-date">' + dateStr + '</div>' +
      '<div class="movement-body">' +
      '<div class="movement-top">' +
      '<span class="cat-badge" style="background:' + (cat ? cat.color : '#888') + '">' + escapeHtml(cat ? cat.name : '?') + '</span>' +
      (m.prevista?'<span class="badge-recurring">prevista</span>':m.isRecurring ? '<span class="badge-recurring">automatica</span>' : '') +
      (m.recurringId && !m.isRecurring ? '<span class="badge-recurring">fissa</span>' : '') +
      (m.method ? '<span class="badge-split">' + escapeHtml(m.method) + '</span>' : '') +
      (m.splitGroupId ? '<span class="badge-split">Scontrino diviso</span>' : '') +
      '</div>' +
      (m.note ? '<div class="movement-note">' + escapeHtml(m.note) + '</div>' : '') +
      '</div>' +
      '<div class="movement-amount">' + fmtEUR(m.amount) + ' €</div>' +
      '</div>';
  }).join('');
}

function bindMovements() {
  document.getElementById('movements-category-filter').addEventListener('change', renderMovements);
  document.getElementById('show-recurring-toggle').addEventListener('change', renderMovements);
  var sortElBind = document.getElementById('movements-sort');
  if (sortElBind) sortElBind.addEventListener('change', renderMovements);
  document.getElementById('movements-list').addEventListener('keydown', function (e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('movement-item')) { e.preventDefault(); e.target.click(); }
  });
  // Toccare la riga apre «Correggi spesa», dove c'e' anche «Elimina spesa».
  // L'eliminazione e' un tombstone (togliMovimenti), cosi' si propaga agli altri dispositivi.
  document.getElementById('movements-list').addEventListener('click', function (e) {
    const riga = e.target.closest('.movement-item');
    const mov = riga && cachedMovements.find(m => m.id === riga.dataset.id);
    if (mov) openAddModal(mov);
  });
}

// ============================================================
// RICORRENTI
// ============================================================
function bindRecurring() {
  document.getElementById('recurring-form').addEventListener('submit', function (e) {
    e.preventDefault();
    const name = document.getElementById('rec-name').value.trim();
    const amount = parseFloat(document.getElementById('rec-amount').value);
    const category = document.getElementById('rec-category').value;
    const day = parseInt(document.getElementById('rec-day').value);
    if (!name || !category || !day) { showToast('Inserisci il nome e il giorno e scegli una categoria.', true); return; }
    if (!(amount > 0)) { showToast('Inserisci un importo maggiore di zero.', true); return; }
    const recs = loadRecurring();
    const item = { id: uuid(), name: name, amount: amount, category: category, dayOfMonth: day, active: true, lastGeneratedMonth: null, _modTs: Date.now() };
    recs.push(item);
    const ok = saveRecurring(recs);
    if (!ok) { showToast('Spesa fissa non salvata.', true); return; }
    cachedRecurring = activeOnly(recs);
    e.target.reset();
    renderRecurring();
    showToast('Spesa fissa aggiunta');
  });

  const lista = document.getElementById('recurring-list');
  const apri = function (e) {
    const item = e.target.closest('.recurring-item');
    if (item && item.dataset.id) openEditRecurring(item.dataset.id);
  };
  lista.addEventListener('click', apri);
  lista.addEventListener('keydown', function (e) {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.closest('.recurring-item')) { e.preventDefault(); apri(e); }
  });
}

// Salta (o rimette) il pagamento di questo mese; con «Annulla» torna com'era.
function saltaFissa(id) {
  const mese = todayISO().slice(0, 7);
  const nome = MESI_LUNGHI[+mese.slice(5) - 1];
  const imposta = function (salta) {
    const tutte = loadRecurring();
    const r = tutte.find(x => x.id === id);
    if (!r) return null;
    const altri = (r.saltaMesi || []).filter(x => x !== mese);
    r.saltaMesi = salta ? altri.concat(mese) : altri;
    r._modTs = Date.now();
    if(!saveRecurring(tutte)){showToast('Modifica non salvata. Riprova.',true);return null}
    cachedRecurring = activeOnly(tutte);
    renderRecurring();
    renderMonth();
    return r;
  };
  const rec = loadRecurring().find(x => x.id === id);
  if (!rec) return;
  const giaSaltata = (rec.saltaMesi || []).includes(mese);
  if(!imposta(!giaSaltata)) return;
  showToast(giaSaltata ? rec.name + ' di nuovo prevista a ' + nome : rec.name + ' saltata a ' + nome + ', torna il mese prossimo', false, () => imposta(giaSaltata));
}
// Disattiva o riattiva una fissa; con «Annulla» torna com'era.
function attivaFissa(id) {
  const cambia = function () {
    const tutte = loadRecurring();
    const r = tutte.find(x => x.id === id);
    if (!r) return null;
    r.active = r.active === false;
    r._modTs = Date.now();
    if(!saveRecurring(tutte)){showToast('Modifica non salvata. Riprova.',true);return null}
    cachedRecurring = activeOnly(tutte);
    renderRecurring();
    renderMonth();
    renderComeFunziona();
    return r;
  };
  const r = cambia();
  if (r) showToast(r.name + (r.active ? ' di nuovo attiva' : ' disattivata'), false, cambia);
}

let editingRecurringId = null;
function openEditRecurring(id) {
  const rec = cachedRecurring.find(r => r.id === id);
  if (!rec) return;
  editingRecurringId = id;
  const linked=filterMovementsByMonth(startOfMonth(new Date())).filter(m=>!m.isRecurring&&m.recurringId===id);
  $('payments').innerHTML=linked.length?righe(linked.map(m=>rigaSoldi('Registrata · '+fmtGiorno(localISO(new Date(m.date))),euro(m.amount)))):'Nessun pagamento registrato questo mese.';
  $('only-month').textContent='Solo '+nomeMese(todayISO());
  document.getElementById('edit-rec-name').value = rec.name;
  document.getElementById('edit-rec-amount').value = rec.amount;
  document.getElementById('edit-rec-category').value = rec.category;
  document.getElementById('edit-rec-day').value = rec.dayOfMonth;
  const mese = todayISO().slice(0, 7);
  const nome = MESI_LUNGHI[+mese.slice(5) - 1];
  const attiva = rec.active !== false;
  const salta = document.getElementById('salta-edit-rec');
  salta.textContent = (rec.saltaMesi || []).includes(mese) ? 'Rimetti il pagamento di ' + nome : 'Salta il pagamento di ' + nome;
  salta.classList.toggle('hidden', !attiva||!!linked.length);
  $('only-month').hidden=!attiva||!!linked.length;
  document.getElementById('toggle-edit-rec').textContent = attiva ? 'Disattiva questa spesa fissa' : 'Riattiva questa spesa fissa';
  document.getElementById('edit-recurring-modal').classList.remove('hidden');
}
function closeEditRecurring() {
  editingRecurringId = null;
  document.getElementById('edit-recurring-modal').classList.add('hidden');
}
function bindEditRecurring() {
  document.getElementById('edit-rec-form').addEventListener('submit', function (e) {
    e.preventDefault();
    if (!editingRecurringId) return;
    const recs = loadRecurring();
    const rec = recs.find(r => r.id === editingRecurringId);
    if (!rec) return;
    const prima = { name: rec.name, amount: rec.amount, category: rec.category, dayOfMonth: rec.dayOfMonth };
    const idModificata = rec.id;
    const newAmount = parseFloat(document.getElementById('edit-rec-amount').value);
    const newDay = parseInt(document.getElementById('edit-rec-day').value);
    rec.name = document.getElementById('edit-rec-name').value.trim() || rec.name;
    rec.amount = isNaN(newAmount) ? rec.amount : newAmount;
    rec.category = document.getElementById('edit-rec-category').value || rec.category;
    rec.dayOfMonth = isNaN(newDay) ? rec.dayOfMonth : newDay;
    rec._modTs = Date.now();
    const ok = saveRecurring(recs);
    if (!ok) { showToast('Modifica non salvata.', true); return; }
    cachedRecurring = activeOnly(recs);
    closeEditRecurring();
    renderRecurring();
    renderMonth();
    showToast(rec.name + ' aggiornata', false, function () {
      const tutte = loadRecurring();
      const r = tutte.find(x => x.id === idModificata);
      if (!r) return;
      Object.assign(r, prima, { _modTs: Date.now() });
      if(!saveRecurring(tutte)){showToast('Modifica non salvata. Riprova.',true);return null}
      cachedRecurring = activeOnly(tutte);
      renderRecurring();
      renderMonth();
    });
  });
  document.getElementById('cancel-edit-rec').addEventListener('click', closeEditRecurring);
  document.getElementById('salta-edit-rec').addEventListener('click', function () {
    const id = editingRecurringId;
    if (!id) return;
    closeEditRecurring();
    saltaFissa(id);
  });
  document.getElementById('toggle-edit-rec').addEventListener('click', function () {
    const id = editingRecurringId;
    if (!id) return;
    closeEditRecurring();
    attivaFissa(id);
  });
  document.getElementById('delete-edit-rec').addEventListener('click', function () {
    if (!editingRecurringId) return;
    const rec = cachedRecurring.find(r => r.id === editingRecurringId);
    if (!rec) return;
    // Si elimina subito (tombstone, per propagare la cancellazione); «Annulla» la rimette.
    const id = editingRecurringId;
    const segna = function (eliminata) {
      const all = loadRecurring().map(r => r.id === id ? { ...r, _deleted: eliminata, _modTs: Date.now() } : r);
      const ok = saveRecurring(all);
      if (ok) { cachedRecurring = activeOnly(all); renderRecurring(); renderMonth(); }
      return ok;
    };
    closeEditRecurring();
    if (!segna(true)) { showToast('Spesa fissa non eliminata.', true); return; }
    showToast(rec.name + ' eliminata. I movimenti già registrati restano.', false, () => segna(false));
  });
}

function renderRecurring() {
  const list = document.getElementById('recurring-list');
  if (cachedRecurring.length === 0) {
    $('fisse-intro').textContent='';
    list.innerHTML = '<p class="empty-msg">Nessuna spesa fissa.</p>';
    return;
  }
  // Stato di questo mese: pagata, da pagare, saltata, disattivata (stesso calcolo della Home).
  const q = BudgetCalcoli.quadro(datiCalcolo(), new Date());
  const pagate = new Map(q.portafoglio.fisseUscite.map(f => [f.id,f]));
  const previste = new Map(q.portafoglio.fisseDaUscireLista.map(f=>[f.id,f]));
  const meseOra = q.mese;
  const nomeOra = MESI_LUNGHI[+meseOra.slice(5) - 1];
  const paid=q.portafoglio.fisseUscite.reduce((n,f)=>n+Math.round(f.amount*100),0);
  $('fisse-intro').innerHTML=q.primaDellAvvio?'Prima dell’avvio del budget':
    '<b>'+cap(nomeOra)+'</b><span class="fixed-totals"><span>Pagate<strong>'+eur(paid)+'</strong></span><span>Da pagare<strong>'+euro(q.portafoglio.fisseDaUscire)+'</strong></span></span>';
  if(!q.primaDellAvvio&&[...previste.values()].some(f=>f.day<q.oggi))
    $('fisse-intro').innerHTML+='<small>Da verificare · data passata senza pagamento registrato. Importo incluso in “Da pagare”.</small>';
  const rank=r=>r.active===false?4:r.dal&&meseOra<r.dal?3:pagate.has(r.id)?1:r.saltaMesi?.includes(meseOra)?2:0;
  const shownAmount=r=>pagate.get(r.id)?.amount??r.amount;
  const sorted=cachedRecurring.slice().sort((a,b)=>$('fixed-order').value==='cost'?shownAmount(b)-shownAmount(a):rank(a)-rank(b)||a.dayOfMonth-b.dayOfMonth);

  list.innerHTML = sorted.map(rec => {
    const cat = getCategory(rec.category);
    const attiva = rec.active !== false;
    let stato, classe;
    if (!attiva) { stato = 'disattivata'; classe = 'stato-spento'; }
    else if (rec.dal && meseOra < rec.dal) { stato = 'da ' + nomeMese(rec.dal); classe = 'stato-spento'; }
    else if (q.primaDellAvvio) { stato = ''; classe = ''; }
    else if (pagate.has(rec.id)) { stato = 'pagata'; classe = 'stato-ok'; }
    else if ((rec.saltaMesi || []).includes(meseOra)) { stato = 'saltata a ' + nomeOra; classe = 'stato-giallo'; }
    else if(previste.get(rec.id)?.day<q.oggi){stato='da verificare';classe='stato-giallo'}
    else { stato = 'da pagare'; classe = 'stato-attesa'; }
    const actual=pagate.get(rec.id),due=previste.get(rec.id);
    const price=actual?euro(actual.amount):'Previsti '+euro(rec.amount);
    const difference=actual&&round2(actual.amount-actual.previsto)!==0?'Previsti '+euro(actual.previsto):'';
    const when=due?'Prevista il '+fmtGiorno(due.day):'Giorno '+rec.dayOfMonth;
    const etichetta = [rec.name,stato,price,difference,when].filter(Boolean).join(', ')+'. Tocca per le azioni.';
    return '<div class="recurring-item' + (attiva ? '' : ' inactive') + '" data-id="' + escapeHtml(rec.id) + '" role="button" tabindex="0" aria-label="' + escapeHtml(etichetta) + '">' +
      '<div class="recurring-info">' +
      '<div class="recurring-name">' + escapeHtml(rec.name) + '</div>' +
      '<div class="recurring-meta">' +
      '<span>' + escapeHtml(when) + '</span>' +
      (cat && cat.name !== rec.name ? '<span>' + escapeHtml(cat.name) + '</span>' : '') +
      '</div>' +
      '</div>' +
      '<div class="recurring-dx">' +
      '<div class="recurring-amount">' + price + '</div>' +
      (difference?'<small class="expected-cost">'+difference+'</small>':'')+
      (stato ? '<span class="stato-fissa ' + classe + '">' + escapeHtml(stato) + '</span>' : '') +
      '</div>' +
      '</div>';
  }).join('');
}

// ============================================================
// NAV
// ============================================================
const screenTitles = {
  'month-screen': 'Oggi',
  'movements-screen': 'Movimenti',
  'recurring-screen': 'Spese fisse',
  'budget-screen': 'Regole',
  'diagnosi-screen': 'Il mese'
};

// Storia del browser: la Home e' la base; un'altra scheda aggiunge un passo, un popup aperto un altro.
// Cosi' il tasto o il gesto indietro chiude il popup e poi torna alla Home, invece di uscire dall'app.
let schedaAttiva = 'month-screen';
let popIgnorati = 0;
function tornaIndietroInSilenzio() {
  popIgnorati++;
  setTimeout(() => { popIgnorati = 0; }, 1000);
  history.back();
}
function mostraScheda(target, daIndietro) {
  if (!document.getElementById(target)) return;
  $('note-alt').hidden=true;
  const prima = schedaAttiva;
  if(['movements-screen','diagnosi-screen'].includes(target)&& !['movements-screen','diagnosi-screen'].includes(prima) && !window.fromLatest){
    currentMonth=startOfMonth(new Date());refreshAllCachesAndRender();
  }
  if (!daIndietro && target !== prima) {
    if (prima === 'month-screen') history.pushState({ scheda: target }, '');
    else if (target === 'month-screen') tornaIndietroInSilenzio();
    else history.replaceState({ scheda: target }, '');
  }
  schedaAttiva = target;
  document.querySelectorAll('.app-screen').forEach(s => s.classList.toggle('active', s.id === target));
  document.querySelectorAll('.nav-btn').forEach(b => {
    const attivo = b.dataset.screen === target;
    b.classList.toggle('active', attivo);
    if (attivo) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  document.getElementById('header-title').textContent = target==='month-screen'?'Oggi · '+giornoCorto(todayISO()):screenTitles[target] || '';
  document.body.dataset.scheda = target;
  // Ogni scheda si apre dall'alto, non alla posizione di scorrimento della scheda di prima.
  window.scrollTo(0, 0);
}
function bindNav() {
  document.body.dataset.scheda = schedaAttiva;
  ['(min-width: 768px)', '(min-width: 1180px)'].forEach(m => {
    const mq = window.matchMedia(m);
    const cambia = () => { try { renderHome(); } catch (e) {} };
    if (mq.addEventListener) mq.addEventListener('change', cambia); else if (mq.addListener) mq.addListener(cambia);
  });
  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', function () { mostraScheda(btn.dataset.screen); });
  });
  // Collegamenti interni, come «Vedi tutte le scadenze»
  document.addEventListener('click', function (e) {
    const link = e.target.closest('[data-vai]');
    if(link){
      currentMonth=startOfMonth(new Date());refreshAllCachesAndRender();mostraScheda(link.dataset.vai);
      if(link.hasAttribute('data-income')) $('expected').scrollIntoView();
    }
  });
  // «Torna a questo mese» in Movimenti e Diagnosi
  document.querySelectorAll('.torna-mese').forEach(b => b.addEventListener('click', function () {
    currentMonth = startOfMonth(new Date());
    cachedMovements = filterMovementsByMonth(currentMonth);
    renderMonth(); renderMovements();
  }));
}

function populateCategoryDropdowns() {
  // Le categorie raggruppate: portafoglio, fisse, cassaforte.
  const options = Object.keys(GROUP_LABELS).map(g =>
    '<optgroup label="' + GROUP_LABELS[g] + '">' +
    CATEGORIES.filter(c => c.group === g).map(c => '<option value="' + c.id + '">' + c.name + '</option>').join('') +
    '</optgroup>').join('');
  ['add-category', 'rec-category', 'edit-rec-category'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.innerHTML = '<option value="">Seleziona...</option>' + options;
  });
  document.getElementById('movements-category-filter').innerHTML =
    '<option value="">Tutte le categorie</option>' + options;
}

// ============================================================
// BOOT
// ============================================================
function showApp() {
  document.getElementById('app-container').classList.remove('hidden');
}

function bindLogout(){
  $('logout-btn').onclick=async()=>{
    if(confirm("Uscire da Budget 2? Le operazioni locali in attesa ripartiranno al prossimo accesso con questo account.")){
      try{await client.auth().signOut()}catch{showToast("Uscita non riuscita. Riprova.",true)}
    }
  };
}

// Ogni popup si chiude con la X, con Esc, toccando fuori e col tasto o gesto indietro.
// L'ordine conta: «Dividi scontrino» si apre sopra «Aggiungi spesa», quindi viene dopo.
const MODAL_CHIUSURE = [
  ['coda-modal', function () { BudgetCoda.chiudi(); }],
  ['add-modal', function () { closeAddModal(); }],
  ['edit-recurring-modal', function () { closeEditRecurring(); }],
  ['split-modal', function () { document.getElementById('split-modal').classList.add('hidden'); }]
];
function popupAperti() {
  return MODAL_CHIUSURE.filter(([id]) => { const el = document.getElementById(id); return el && !el.classList.contains('hidden'); });
}
function chiudiPopupInCima() {
  const aperti = popupAperti();
  if (!aperti.length) return false;
  aperti[aperti.length - 1][1]();
  return true;
}
let passoPopup = false;
let chiusuraDaIndietro = false;
let focusPrimaDelPopup = null;
function bindModalBackdrops() {
  for (const [modalId, closeFn] of MODAL_CHIUSURE) {
    const el = document.getElementById(modalId);
    if (!el) continue;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    const titolo = el.querySelector('h2');
    if (titolo) { if (!titolo.id) titolo.id = modalId + '-titolo'; el.setAttribute('aria-labelledby', titolo.id); }
    el.addEventListener('click', function (e) {
      if (e.target === el || e.target.closest('.modal-x')) closeFn();
    });
  }
  // Un solo passo nella storia per i popup aperti, tolto quando si chiudono tutti.
  const osserva = new MutationObserver(function () {
    const lista = popupAperti();
    const aperti = lista.length;
    document.body.classList.toggle('modal-aperto', aperti > 0);
    // Il Tab resta nel popup in cima: il resto della pagina (e il popup sotto) diventa inerte. L'avviso con «Annulla» resta raggiungibile.
    const cima = aperti ? document.getElementById(lista[aperti - 1][0]) : null;
    document.querySelectorAll('#app-container > *').forEach(el => { if (el.id !== 'toast') el.inert = !!cima && el !== cima; });
    if(cima && !cima.contains(document.activeElement))requestAnimationFrame(()=>{
      if(!cima.classList.contains('hidden')&&!cima.contains(document.activeElement))cima.querySelector('input,textarea,select')?.focus({preventScroll:true});
    });
    if (aperti > 0 && !passoPopup) {
      passoPopup = true;
      chiusuraDaIndietro = false;
      if (!focusPrimaDelPopup) focusPrimaDelPopup = document.activeElement;
      history.pushState({ popup: true, scheda: schedaAttiva }, '');
    } else if (aperti === 0 && passoPopup) {
      passoPopup = false;
      if (!chiusuraDaIndietro) tornaIndietroInSilenzio();
      chiusuraDaIndietro = false;
      if (focusPrimaDelPopup && document.contains(focusPrimaDelPopup)) focusPrimaDelPopup.focus({ preventScroll: true });
      focusPrimaDelPopup = null;
    }
  });
  for (const [modalId] of MODAL_CHIUSURE) {
    const el = document.getElementById(modalId);
    if (el) osserva.observe(el, { attributes: true, attributeFilter: ['class'] });
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && popupAperti().length) { e.preventDefault(); chiudiPopupInCima(); }
  });
  window.addEventListener('popstate', function () {
    if (popIgnorati > 0) { popIgnorati--; return; }
    if (passoPopup) {
      // Il passo del popup e' gia' stato tolto dal browser: si chiude il popup in cima.
      passoPopup = false;
      chiusuraDaIndietro = true;
      chiudiPopupInCima();
      // Se resta un popup sotto («Aggiungi spesa» sotto «Dividi scontrino»), l'osservatore rimette il passo.
      return;
    }
    if (schedaAttiva !== 'month-screen') mostraScheda('month-screen', true);
  });
  // Dopo un ricaricamento la storia puo' avere passi vecchi: si riparte dalla Home.
  if (history.state) history.replaceState(null, '');
  // Con la tastiera aperta i popup stanno nella parte di schermo ancora visibile,
  // cosi' «Salva» non finisce sotto la tastiera (iPhone, Android, tablet).
  const vv = window.visualViewport;
  if (vv) {
    const adatta = function () {
      const r = document.documentElement.style;
      r.setProperty('--alto-visibile', Math.round(vv.height) + 'px');
      r.setProperty('--cima-visibile', Math.round(vv.offsetTop) + 'px');
    };
    vv.addEventListener('resize', adatta);
    vv.addEventListener('scroll', adatta);
    adatta();
  }
}

// ============================================================
// FIREBASE AUTH GATE
// ============================================================
function showFbLogin() {
  document.getElementById('fb-login-screen').classList.remove('hidden');
  document.getElementById('app-container').classList.add('hidden');
}

function bindFbLogin() {
  const form = document.getElementById('fb-login-form');
  if (!form) return;
  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    const email = document.getElementById('fb-email').value.trim();
    const pass = document.getElementById('fb-password').value;
    const rememberEl = document.getElementById('fb-remember');
    const remember = rememberEl ? rememberEl.checked : true;
    const errEl = document.getElementById('fb-login-error');
    errEl.textContent = 'Accesso in corso...';
    try {
      // Persistence va settata PRIMA del signIn. LOCAL = resta loggato anche
      // dopo chiusura tab/app. SESSION = sparisce alla chiusura.
      const persistenceMode = remember
        ? firebase.auth.Auth.Persistence.LOCAL
        : firebase.auth.Auth.Persistence.SESSION;
      await client.auth().setPersistence(persistenceMode);
      await client.auth().signInWithEmailAndPassword(email, pass);
      errEl.textContent = '';
      // onAuthStateChanged gestisce il passaggio diretto all'app.
    } catch (err) {
      errEl.textContent = err.code==='auth/network-request-failed'?'Connessione assente. Riprova.':'Accesso non riuscito. Verifica email e password.';
    }
  });
}

function initFirebaseAuth(onReady){
  if (!window.firebase?.auth || !firebase.database){
    $('loading').textContent='Accesso non disponibile. Riconnettiti e ricarica.';
    $('loading').onclick=()=>location.reload();
    return;
  }
  client=firebase.initializeApp(FIREBASE_CONFIG,'budget-v2');
  client.auth().onAuthStateChanged(user=>{
    if(storageKey && (!user || storageKey!=='budget2:'+user.uid)){
      $('app-container').classList.add('hidden');
      storageKey=null;location.reload();return;
    }
    if(!user){$('loading').hidden=true;showFbLogin();return}
    if(!storageKey){try{onReady(user)}catch{$('loading').hidden=false;$('loading').textContent='Archivio locale non disponibile. Riprova.';$('loading').onclick=()=>location.reload()}}
  });
}
function afterFbAuth(user){
  storageKey='budget2:'+user.uid;
  $('fb-login-screen').classList.add('hidden');
  $('fb-password').value='';
  $('loading').hidden=false;
  $('loading').onclick=()=>schedulePush(0);
  BudgetCoda.bind();
  BudgetCoda.sincronizza();
  if(snapshot().settings){displaySnapshot();statusSync('syncing')}else $('loading').textContent='Lettura del budget…';
  schedulePush(0);
  client.database().ref('/budget/_ts').on('value',snap=>{
    if(snap.val()!==snapshot()._ts) schedulePush();
  },()=>statusSync('error'));
  setInterval(()=>{if(!document.hidden){schedulePush();BudgetCoda.sincronizza()}},90000);
}

function bindUpdateBanner() {
  const btn = document.getElementById('update-reload-btn');
  if (!btn) return;
  btn.addEventListener('click', function () {
    // Flush prima del reload: non perdiamo modifiche locali in coda.
    if(popupAperti().length || $('audio-btn').classList.contains('registra')){showToast('Termina prima l’operazione in corso.',true);return}
    btn.disabled = true;
    btn.textContent = 'Aggiorno...';
    // Manda SKIP_WAITING AL SW IN WAITING (non al controller vecchio, che
    // ignorerebbe il messaggio: era la causa radice del banner che ricompariva).
    // L'attivazione del nuovo SW scatena 'controllerchange' -> reload (in index.html).
    const waiting = window.__swWaiting;
    if (waiting) {
      try { waiting.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
    } else if (navigator.serviceWorker && navigator.serviceWorker.controller) {
      // Fallback raro (riferimento perso): chiede al controller di promuovere.
      try { navigator.serviceWorker.controller.postMessage({ type: 'SKIP_WAITING' }); } catch (e) {}
    }
    // Rete di sicurezza: se controllerchange non arriva entro 3s, ricarica comunque.
    // Non un reload immediato (lascerebbe il SW vecchio al comando e il banner tornerebbe).
    setTimeout(() => { try { window.location.reload(); } catch (e) {} }, 3000);
  });
}

function showUpdateBanner() {
  const b = document.getElementById('update-banner');
  if (b) b.classList.remove('hidden');
}

function boot() {
  populateCategoryDropdowns();
  bindPlan();
  bindAdd();
  bindSplit();
  $('split-rows').oninput=()=>$('split-error').textContent='';
  $('extra-audio').onclick=()=>{closeAddModal();$('audio-btn').click()};
  $('note-alt').onclick=()=>{$('note-alt').hidden=true;$('coda-open-btn').click()};
  $('retry-inbox').onclick=()=>BudgetCoda.sincronizza();

  bindMonthNav();
  bindMovements();
  bindRecurring();
  $('fixed-order').onchange=renderRecurring;
  bindEditRecurring();
  bindModalBackdrops();
  bindNav();
  bindUnloadFlush();
  bindFbLogin();
  bindUpdateBanner();
  bindDiagnosi();
  initFirebaseAuth(afterFbAuth);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot);
} else {
  boot();
}
