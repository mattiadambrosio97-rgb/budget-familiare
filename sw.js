// Cache della sola interfaccia in IndexedDB. La V1 svuota CacheStorage all'attivazione.
const CACHE_NAME='budget2-shell-50';
const root=self.registration.scope;
const files=['index.html','app.js','calcoli.js','coda.js','styles.css','manifest.json','icon.svg','icon-180.png','icon-192.png','icon-512.png','icon-maskable-512.png'].map(f=>root+f);
const sdk=['app','auth','database'].map(name=>'https://www.gstatic.com/firebasejs/10.12.2/firebase-'+name+'-compat.js');
function openStore(){
  return new Promise((ok,fail)=>{
    const req=indexedDB.open('budget2-interface',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('files');
    req.onsuccess=()=>ok(req.result);
    req.onerror=()=>fail(req.error);
  });
}
async function install(){
  const entries=await Promise.all([...files,...sdk].map(async url=>{
    const r=await fetch(url,{cache:'reload',credentials:'omit'});
    if(!r.ok||r.redirected)throw Error('Asset non disponibile');
    return [CACHE_NAME+url,await r.blob()];
  }));
  const db=await openStore();
  await new Promise((ok,fail)=>{
    const tx=db.transaction('files','readwrite');
    for(const [key,data] of entries)tx.objectStore('files').put(data,key);
    tx.oncomplete=ok;tx.onabort=()=>fail(tx.error);
  });
  db.close();
}
async function activate(){
  const db=await openStore();
  await new Promise((ok,fail)=>{
    const tx=db.transaction('files','readwrite'),s=tx.objectStore('files');
    const req=s.getAllKeys();
    req.onsuccess=()=>req.result.filter(k=>!k.startsWith(CACHE_NAME)).forEach(k=>s.delete(k));
    tx.oncomplete=ok;tx.onabort=()=>fail(tx.error);
  });
  db.close();await self.clients.claim();
}
self.addEventListener('install',e=>e.waitUntil(install()));
self.addEventListener('activate',e=>e.waitUntil(activate()));
self.addEventListener('message',e=>{if(e.data?.type==='SKIP_WAITING')e.waitUntil(self.skipWaiting())});
async function asset(url,request){
  try{
    const db=await openStore();
    const blob=await new Promise((ok,fail)=>{
      const req=db.transaction('files').objectStore('files').get(CACHE_NAME+url);
      req.onsuccess=()=>ok(req.result);req.onerror=()=>fail(req.error);
    });
    db.close();
    if(blob)return new Response(blob,{headers:{'Content-Type':blob.type,'X-Content-Type-Options':'nosniff'}});
  }catch{}
  return fetch(request);
}
self.addEventListener('fetch',e=>{
  if(e.request.method!=='GET')return;
  const u=new URL(e.request.url);
  const url=u.origin+u.pathname===root?files[0]:u.href;
  if(files.includes(url)||sdk.includes(url))e.respondWith(asset(url,e.request));
});


