// Amorce du mode bookmarklet. Assemblée avec les sources de l'extension par bookmarklet/build.js dans
// dist/replay-bookmarklet.js, à l'intérieur d'une fonction qui définit REPLAY_SOURCES (css, body, panel, content).
//
// La page courante est remplacée par l'outil (à gauche) et une iframe (à droite) qui recharge la même adresse.
// L'outil est exactement celui de l'extension : ce fichier lui fournit l'API `browser` qu'il attend,
// construite autour de l'iframe (même origine que la page, donc entièrement accessible).

if (window.REPLAY_ENV) {
  alert('Replay est déjà chargé dans cette page.');
  return;
}

const START_URL = location.href;
const TAB_ID = 1;
const KEY = 'replay:';
const sleep = ms => new Promise(r => setTimeout(r, ms));

// crypto.randomUUID n'existe qu'en HTTPS ; un Moodle en HTTP doit aussi fonctionner.
if (!window.crypto.randomUUID) {
  window.crypto.randomUUID = () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c =>
    (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16));
}

// ---------------------------------------------------------------------------
// La page : outil à gauche, séparateur, iframe à droite
// ---------------------------------------------------------------------------

const SHELL_CSS = `
body.replay-bookmarklet { flex-direction: row; }
#bmShell { display: flex; flex: 1 1 auto; min-height: 0; height: 100%; width: 100%; }
#bmPanel { flex: 0 0 auto; width: 60%; min-width: 360px; display: flex; flex-direction: column; min-height: 0; }
#bmSplit { flex: 0 0 6px; cursor: col-resize; background: var(--line); }
#bmSplit:hover, #bmSplit.drag { background: var(--accent); }
#bmFrame { flex: 1 1 auto; min-width: 200px; border: 0; background: #fff; }
#bmShell.drag #bmFrame { pointer-events: none; }
`;

document.open();
document.write('<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>Replay</title>' +
  '<style>' + REPLAY_SOURCES.css + SHELL_CSS + '</style></head>' +
  '<body class="replay-bookmarklet"><div id="bmShell"><div id="bmPanel">' + REPLAY_SOURCES.body +
  '</div><div id="bmSplit" title="Glisser pour élargir ou réduire l\'outil"></div><iframe id="bmFrame"></iframe></div></body></html>');
document.close();

const frame = document.getElementById('bmFrame');
const panel = document.getElementById('bmPanel');

// Largeur de l'outil, réglable en glissant le séparateur.
try { const w = localStorage.getItem(KEY + 'bmWidth'); if (w) panel.style.width = w; } catch (e) { /* ignore */ }
document.getElementById('bmSplit').addEventListener('mousedown', e => {
  e.preventDefault();
  const shell = document.getElementById('bmShell');
  shell.classList.add('drag');
  const move = ev => { panel.style.width = Math.max(360, Math.min(ev.clientX, innerWidth - 200)) + 'px'; };
  const up = () => {
    shell.classList.remove('drag');
    removeEventListener('mousemove', move);
    removeEventListener('mouseup', up);
    try { localStorage.setItem(KEY + 'bmWidth', panel.style.width); } catch (err) { /* ignore */ }
  };
  addEventListener('mousemove', move);
  addEventListener('mouseup', up);
});

// ---------------------------------------------------------------------------
// Événements façon WebExtension
// ---------------------------------------------------------------------------

function ev() {
  const ls = new Set();
  return {
    addListener: f => ls.add(f),
    removeListener: f => ls.delete(f),
    hasListener: f => ls.has(f),
    fire: (...args) => {
      for (const f of [...ls]) {
        try { f(...args); } catch (e) { console.error('Replay :', e); }
      }
    }
  };
}

// Premier listener qui répond (valeur ou promesse) l'emporte, comme runtime.onMessage.
function dispatch(listeners, msg, sender) {
  for (const f of listeners) {
    let r;
    try { r = f(msg, sender); } catch (e) { console.error('Replay :', e); continue; }
    if (r !== undefined) return Promise.resolve(r);
  }
  return Promise.resolve(undefined);
}

// ---------------------------------------------------------------------------
// L'iframe : injection du script de page, suivi des chargements et des requêtes
// ---------------------------------------------------------------------------

let frames = new Map();          // fenêtre -> { listeners }
let loading = true;
let recording = false;
let reqSeq = 0;
const pendingReqs = new Map();   // id -> { url, t }
const panelListeners = [];
const webNavigation = {
  onBeforeNavigate: ev(), onCompleted: ev(), onErrorOccurred: ev(), onReferenceFragmentUpdated: ev()
};
const tabEvents = { onActivated: ev(), onUpdated: ev() };

function ignoredUrl(url) {
  let src = '';
  try { src = (JSON.parse(localStorage.getItem(KEY + 'settings') || '{}').ajaxIgnore) || ''; } catch (e) { /* ignore */ }
  return src.split('\n').map(s => s.trim()).filter(Boolean).some(s => {
    try { return new RegExp(s).test(url); } catch (e) { return false; }
  });
}

// Requêtes XHR et fetch de la page testée (l'extension les voit par webRequest ; ici on les intercepte).
function instrument(win) {
  const proto = win.XMLHttpRequest && win.XMLHttpRequest.prototype;
  if (proto) {
    const open = proto.open, send = proto.send;
    proto.open = function (method, url) { this.__replayUrl = String(url); return open.apply(this, arguments); };
    proto.send = function () {
      const url = this.__replayUrl || '';
      if (!ignoredUrl(url)) {
        const id = ++reqSeq;
        pendingReqs.set(id, { url, t: Date.now() });
        this.addEventListener('loadend', () => pendingReqs.delete(id));
      }
      return send.apply(this, arguments);
    };
  }
  const fetch0 = win.fetch;
  if (fetch0) {
    win.fetch = function (input) {
      const url = typeof input === 'string' ? input : (input && input.url) || String(input);
      if (ignoredUrl(url)) return fetch0.apply(this, arguments);
      const id = ++reqSeq;
      pendingReqs.set(id, { url, t: Date.now() });
      return fetch0.apply(this, arguments).finally(() => pendingReqs.delete(id));
    };
  }
  const startNav = () => { loading = true; webNavigation.onBeforeNavigate.fire({ tabId: TAB_ID, frameId: 0 }); };
  win.addEventListener('beforeunload', startNav);
  win.addEventListener('pagehide', startNav);
  win.addEventListener('hashchange', () => webNavigation.onReferenceFragmentUpdated.fire({ tabId: TAB_ID, frameId: 0 }));
}

// Le script de page de l'extension (content/), avec une API `browser` qui parle directement à l'outil.
function inject(win, isTop) {
  try {
    if (!win || win.__replayInjected || !win.document || !win.document.documentElement) return;
  } catch (e) {
    return; // autre origine : inaccessible
  }
  win.__replayInjected = true;
  if (isTop) {
    win.__ftideTop = true;
    instrument(win);
  }
  const entry = { listeners: [] };
  frames.set(win, entry);
  win.browser = {
    runtime: {
      sendMessage: msg => {
        if (msg && msg.type === 'getRecordingState') return Promise.resolve({ recording });
        return dispatch(panelListeners, msg, { tab: { id: TAB_ID }, frameId: isTop ? 0 : 1 });
      },
      onMessage: { addListener: f => entry.listeners.push(f) }
    }
  };
  try {
    win.eval(REPLAY_SOURCES.content);
  } catch (e) {
    console.error('Replay : injection impossible dans', win.location.href, e);
  }
}

// Sous-cadres de même origine (TinyMCE, H5P…), créés parfois longtemps après le chargement.
function injectSubframes(win) {
  let list;
  try { list = win.document.querySelectorAll('iframe, frame'); } catch (e) { return; }
  for (const f of list) {
    let sub;
    try { sub = f.contentWindow; if (!sub || sub.document.readyState !== 'complete') continue; } catch (e) { continue; }
    inject(sub, false);
    injectSubframes(sub);
  }
}
setInterval(() => { if (!loading) injectSubframes(frame.contentWindow); }, 400);

frame.addEventListener('load', () => {
  frames = new Map();
  pendingReqs.clear();
  inject(frame.contentWindow, true);
  injectSubframes(frame.contentWindow);
  loading = false;
  webNavigation.onCompleted.fire({ tabId: TAB_ID, frameId: 0 });
  tabEvents.onUpdated.fire(TAB_ID, { status: 'complete', title: tabInfo().title });
});

function tabInfo() {
  let url = START_URL, title = '';
  try { url = frame.contentWindow.location.href; title = frame.contentDocument.title; } catch (e) { /* autre origine */ }
  return { id: TAB_ID, windowId: 1, url, title, active: true, status: loading ? 'loading' : 'complete' };
}

function sendToFrames(msg, opts) {
  if (loading) return Promise.reject(new Error('Page en cours de chargement'));
  const top = frame.contentWindow;
  const targets = opts && opts.frameId === 0
    ? (frames.has(top) ? [frames.get(top)] : [])
    : [...frames.values()];
  if (!targets.length) return Promise.reject(new Error('Page non disponible'));
  const all = targets.flatMap(t => t.listeners);
  return dispatch(all, msg, { id: 'replay' });
}

// L'équivalent du script d'arrière-plan de l'extension.
function background(msg) {
  switch (msg && msg.type) {
    case 'setRecording':
      recording = msg.tabId != null;
      for (const t of frames.values()) dispatch(t.listeners, { type: 'recordingState', recording }, {});
      return true;
    case 'getActivity': {
      const now = Date.now();
      const urls = [];
      for (const [id, r] of pendingReqs) {
        if (now - r.t > 120000) pendingReqs.delete(id); else urls.push(r.url);
      }
      return { loading, pending: urls.length, urls: urls.slice(0, 5) };
    }
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Captures : une page ne peut pas se photographier ; on passe par le partage d'écran, autorisé une fois.
// ---------------------------------------------------------------------------

let stream = null;
let video = null;

async function toggleCapture() {
  if (stream) {
    stream.getTracks().forEach(t => t.stop());
    stream = null;
    updateCaptureButton();
    return;
  }
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: { displaySurface: 'browser' }, preferCurrentTab: true, selfBrowserSurface: 'include', audio: false
    });
  } catch (e) {
    stream = null;
    alert('Captures non activées : ' + e.message);
    updateCaptureButton();
    return;
  }
  video = document.createElement('video');
  video.muted = true;
  video.srcObject = stream;
  await video.play();
  stream.getVideoTracks()[0].addEventListener('ended', () => { stream = null; updateCaptureButton(); });
  updateCaptureButton();
}

function updateCaptureButton() {
  const b = document.getElementById('bmCapture');
  if (!b) return;
  b.textContent = stream ? '● Captures activées' : 'Activer les captures';
  b.title = stream
    ? 'Les commandes screenshot enregistrent l\'écran partagé. Cliquer pour arrêter le partage.'
    : 'Autoriser le partage d\'écran, pour que les commandes screenshot puissent enregistrer une image';
  b.classList.toggle('primary', !!stream);
}

async function capture() {
  if (!stream || !video || !video.videoWidth) return null;
  await sleep(50);
  const c = document.createElement('canvas');
  c.width = video.videoWidth;
  c.height = video.videoHeight;
  c.getContext('2d').drawImage(video, 0, 0);
  return c.toDataURL('image/png');
}

// ---------------------------------------------------------------------------
// L'API `browser` attendue par l'outil
// ---------------------------------------------------------------------------

let downloadSeq = 0;
const downloadsChanged = ev();

window.browser = {
  storage: {
    local: {
      get: async keys => {
        const out = {};
        for (const k of [].concat(keys)) {
          const v = localStorage.getItem(KEY + k);
          if (v != null) { try { out[k] = JSON.parse(v); } catch (e) { /* valeur illisible ignorée */ } }
        }
        return out;
      },
      set: async obj => { for (const [k, v] of Object.entries(obj)) localStorage.setItem(KEY + k, JSON.stringify(v)); },
      remove: async keys => { for (const k of [].concat(keys)) localStorage.removeItem(KEY + k); }
    },
    onChanged: ev()
  },
  runtime: {
    getURL: p => p,
    sendMessage: async msg => background(msg),
    onMessage: { addListener: f => panelListeners.push(f), removeListener: () => {} }
  },
  tabs: {
    query: async () => [tabInfo()],
    get: async () => tabInfo(),
    sendMessage: (tabId, msg, opts) => sendToFrames(msg, opts),
    update: async (tabId, props) => {
      loading = true;
      webNavigation.onBeforeNavigate.fire({ tabId: TAB_ID, frameId: 0 });
      try { frame.contentWindow.location.assign(props.url); } catch (e) { frame.src = props.url; }
      return tabInfo();
    },
    captureTab: async () => { throw new Error('Capture d\'onglet indisponible en mode bookmarklet'); },
    onActivated: tabEvents.onActivated,
    onUpdated: tabEvents.onUpdated
  },
  windows: {
    WINDOW_ID_NONE: -1,
    getCurrent: async () => ({ id: 2 }),
    get: async id => ({ id, type: 'normal' }),
    getAll: async () => [{ id: 1, focused: true, type: 'normal' }],
    getLastFocused: async () => ({ id: 1, type: 'normal' }),
    create: async () => { throw new Error('Fenêtres indisponibles en mode bookmarklet'); },
    update: async () => ({}),
    remove: async () => {},
    onFocusChanged: ev(),
    onRemoved: ev()
  },
  webNavigation,
  downloads: {
    // Pas de sous-dossiers possibles : « Replay/Projet/2026-12-11/001 - … .png » devient un nom à plat.
    download: async ({ url, filename }) => {
      const a = document.createElement('a');
      a.href = url;
      a.download = String(filename || 'replay').split('/').filter(Boolean).join(' - ');
      document.body.appendChild(a);
      a.click();
      a.remove();
      const id = ++downloadSeq;
      setTimeout(() => downloadsChanged.fire({ id, state: { current: 'complete' } }), 1000);
      return id;
    },
    erase: async () => [],
    onChanged: downloadsChanged
  }
};

window.REPLAY_ENV = { kind: 'bookmarklet', capture };

// Boutons propres au bookmarklet, dans la barre du haut de l'outil.
{
  const settingsBtn = document.getElementById('btnSettings');
  const cap = document.createElement('button');
  cap.id = 'bmCapture';
  cap.onclick = toggleCapture;
  const quit = document.createElement('button');
  quit.textContent = 'Quitter Replay';
  quit.title = 'Revenir à la page testée, sans l\'outil';
  quit.onclick = () => { location.href = tabInfo().url; };
  settingsBtn.before(cap);
  settingsBtn.after(quit);
  updateCaptureButton();
}

frame.src = START_URL;

// Le code de l'outil, identique à celui de l'extension (ide/*.js).
(0, eval)(REPLAY_SOURCES.panel);
