/* YConnect Responsive Browser Workspace
   - Windows File Explorer-style live view of the PC's default Downloads folder
   - Drag-and-drop file & folder transfers (4 MiB SHA-256 chunks, resume-capable)
   - Real-time remote screen access & control (direct mouse/touch, drag, double-click,
     scroll, keyboard capture, trackpad mode, fullscreen)
   - Power guard & Wake-on-LAN relay
   - Plain-HTTP LAN safe: vendored TweetNaCl (Ed25519) + js-sha256, zero CDNs. */
(function () {
  'use strict';

  var CHUNK = 4 * 1024 * 1024;
  var KNOWN_SCOPES = ['files', 'remote', 'power', 'screen_view', 'admin'];
  var POWER_LABEL = { lock: 'Lock', sleep: 'Sleep', restart: 'Restart', shutdown: 'Shut down' };
  var LS_SEED = 'yc.seed', LS_PC = 'yc.pc', LS_NAME = 'yc.phone_name', LS_EXPVIEW = 'yc.expview';

  // ---------------------------------------------------------------- helpers

  function $(id) { return document.getElementById(id); }
  function $$(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }
  function esc(s) {
    return String(s === null || s === undefined ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function bytesToHex(u8) {
    var out = '';
    for (var i = 0; i < u8.length; i++) {
      var h = u8[i].toString(16);
      out += h.length === 1 ? '0' + h : h;
    }
    return out;
  }
  function hexToBytes(hex) {
    var s = String(hex || '').replace(/[^0-9a-fA-F]/g, '');
    if (s.length % 2 !== 0) throw new Error('odd hex');
    var out = new Uint8Array(s.length / 2);
    for (var i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
    return out;
  }
  function utf8Bytes(str) {
    if (window.TextEncoder) return new TextEncoder().encode(str);
    var s = unescape(encodeURIComponent(str)), out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function b64enc(u8) {
    var s = '';
    for (var i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return btoa(s);
  }
  function b64dec(str) {
    var s = atob(String(str || ''));
    var out = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  function randHex(nBytes) {
    var b = new Uint8Array(nBytes);
    crypto.getRandomValues(b);
    return bytesToHex(b);
  }
  function sha256Hex(data) { return sha256(data); }
  function newTransferId() { return 'tr_' + randHex(16); }

  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(n < 10240 ? 1 : 0) + ' KB';
    if (n < 1073741824) return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  }
  function fmtSpeed(bps) { bps = Number(bps) || 0; return bps > 0 ? fmtBytes(bps) + '/s' : ''; }
  function fmtEta(s) {
    s = Math.max(0, Math.round(Number(s) || 0));
    if (s < 60) return s + 's';
    if (s < 3600) return Math.floor(s / 60) + 'm ' + (s % 60) + 's';
    return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm';
  }
  function fmtDate(unixSec) {
    var t = Number(unixSec) || 0;
    if (t <= 0) return '—';
    var d = new Date(t * 1000);
    var pad = function (v) { return (v < 10 ? '0' : '') + v; };
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function fmtAgo(unixSec) {
    var t = Number(unixSec) || 0;
    if (t <= 0) return 'just now';
    var diff = Math.max(0, Math.floor(Date.now() / 1000) - t);
    if (diff < 60) return 'just now';
    if (diff < 3600) return Math.floor(diff / 60) + ' min ago';
    if (diff < 86400) return Math.floor(diff / 3600) + ' h ago';
    return fmtDate(t).slice(0, 10);
  }
  function fpGroups(pubHex) {
    var h = String(pubHex || '').toUpperCase();
    var pairs = h.match(/../g) || [];
    if (pairs.length < 4) return h;
    return pairs.slice(0, 2).join(':') + ':…:' + pairs.slice(-2).join(':');
  }
  function greetWord() {
    var h = new Date().getHours();
    if (h < 12) return 'Good morning';
    if (h < 18) return 'Good afternoon';
    return 'Good evening';
  }
  function osLabel(os) {
    var s = String(os || '').toLowerCase();
    if (s === 'windows') return 'Windows';
    if (s === 'macos' || s === 'darwin') return 'macOS';
    if (s === 'linux') return 'Linux';
    return s ? s.charAt(0).toUpperCase() + s.slice(1) : '';
  }
  function errText(e) {
    if (!e) return 'Unknown error';
    if (typeof e === 'string') return e;
    return e.hint || e.message || e.code || 'Request failed';
  }
  function isDesktop() { return window.innerWidth >= 900; }
  function baseOf(rel) {
    var s = String(rel || '').replace(/\\/g, '/');
    var i = s.lastIndexOf('/');
    return i >= 0 ? s.slice(i + 1) : s;
  }
  function extOf(name) {
    var s = String(name || '');
    var i = s.lastIndexOf('.');
    return i > 0 ? s.slice(i + 1).toLowerCase() : '';
  }
  function fileKind(entry) {
    if (entry && entry.is_dir) return { cls: 'folder', icon: 'i-folder', label: 'File folder' };
    var ext = extOf(entry && entry.name);
    if (/^(png|jpe?g|gif|webp|bmp|svg|ico|heic|avif)$/.test(ext)) return { cls: 'image', icon: 'i-image', label: ext.toUpperCase() + ' image' };
    if (/^(mp4|mkv|webm|mov|avi|wmv|m4v)$/.test(ext)) return { cls: 'video', icon: 'i-video', label: ext.toUpperCase() + ' video' };
    if (/^(mp3|wav|flac|ogg|m4a|aac|opus)$/.test(ext)) return { cls: 'audio', icon: 'i-music', label: ext.toUpperCase() + ' audio' };
    if (/^(zip|rar|7z|tar|gz|bz2|xz|iso)$/.test(ext)) return { cls: 'archive', icon: 'i-archive', label: ext.toUpperCase() + ' archive' };
    if (/^(js|ts|jsx|tsx|py|matrix|rs|go|c|cpp|h|java|cs|php|rb|sh|ps1|bat|json|toml|yaml|yml|xml|html|css|sql)$/.test(ext)) return { cls: 'code', icon: 'i-code', label: ext.toUpperCase() + ' file' };
    if (/^(pdf|docx?|xlsx?|pptx?|txt|md|csv|rtf|log)$/.test(ext)) return { cls: 'doc', icon: 'i-doc', label: ext.toUpperCase() + ' doc' };
    return { cls: 'file', icon: 'i-file', label: ext ? ext.toUpperCase() + ' file' : 'File' };
  }
  function isPreviewableImage(name) { return /^(png|jpe?g|gif|webp|bmp)$/i.test(extOf(name)); }
  function isPreviewableText(name) { return /^(txt|md|log|csv|json)$/i.test(extOf(name)); }

  function sanitizeRel(p) {
    var s = String(p || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    if (!s) return '';
    return s.split('/').filter(function (part) { return part && part !== '.' && part !== '..'; }).join('/');
  }

  // ---------------------------------------------------------------- identity

  function loadOrCreatePhoneKey() {
    var seed = null;
    try {
      var saved = localStorage.getItem(LS_SEED);
      if (saved) { var d = b64dec(saved); if (d.length === 32) seed = d; }
    } catch (e) { seed = null; }
    if (!seed) {
      seed = new Uint8Array(32);
      crypto.getRandomValues(seed);
      try { localStorage.setItem(LS_SEED, b64enc(seed)); } catch (e) { }
    }
    var kp = nacl.sign.keyPair.fromSeed(seed);
    return { seed: seed, pubHex: bytesToHex(kp.publicKey), secretKey: kp.secretKey };
  }

  function phoneName() {
    var n = '';
    try { n = localStorage.getItem(LS_NAME) || ''; } catch (e) { n = ''; }
    if (!n) {
      var isMob = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
      n = (isMob ? 'Mobile-' : 'Browser-') + S.id.pubHex.slice(0, 4).toUpperCase();
      try { localStorage.setItem(LS_NAME, n); } catch (e) { }
    }
    return n;
  }

  function signHex(message) {
    var sig = nacl.sign.detached(utf8Bytes(message), S.id.secretKey);
    return bytesToHex(sig);
  }

  // ---------------------------------------------------------------- state

  var savedView = 'details';
  try {
    var lv = localStorage.getItem(LS_EXPVIEW);
    if (lv === 'details' || lv === 'grid' || lv === 'split') savedView = lv;
  } catch (e) { }

  var S = {
    id: null,
    pc: null,
    pendingPair: null,
    startLinkHash: null,
    pairConnecting: false,
    pairSent: false,
    pairFailed: null,
    pairingOpen: null,
    authFailed: null,
    conn: 'booting',
    ws: null, wsGen: 0, wsOpen: false, wsScheme: 'ws', wsConnectTimer: null,
    pending: new Map(), nextId: 1,
    backoff: 1000, reconnectTimer: null, pairTries: 0,
    info: null, ping: null, latency: null,
    secure: { probing: false, trusted: false, failed: false, helperTried: false, helperShown: false, helperUrl: '' },
    files: [], active: [],
    queue: [],
    screen: 'home',
    filesTab: 'explorer',
    exp: {
      rootName: 'Downloads',
      path: '',
      history: [''],
      histIdx: 0,
      entries: [],
      loading: false,
      error: '',
      truncated: false,
      search: '',
      sortKey: 'name',
      sortDir: 'asc',
      view: savedView,
      previewOpen: false,
      selected: new Set(),
      focused: null,
      ctxEntry: null
    },
    power: { ticket: null, action: null, deadline: 0, ttl: 10000, busy: false, last: '', lastTicket: null },
    wake: { busy: false, targetId: null, targetName: '', until: 0, timer: null, pollTimer: null, timedOut: false, last: '' },
    remote: { active: false, backend: '', since: 0, busy: false, mods: [], sent: 0, lastEnded: '', lastError: '', inputMode: isDesktop() ? 'direct' : 'direct' },
    sv: { state: 'idle', mode: 'view', busy: false, frames: 0, bytes: 0, fps: 0, frameTimes: [], lastFrameAt: 0, since: 0, width: 1280, height: 720, fpsCap: 4, imgUrl: null, error: '', stalled: false, timer: null, reqId: '', fsMode: false,
      auOn: true, auAvail: false, auReason: '', auRate: 48000, auCh: 2, auChunks: 0, auBytes: 0, auCtx: null, auGain: null, auNext: 0, auLast: 0 },
    sheetOpen: false,
    toastTimer: null,
    renderQueued: false,
    dragDepth: 0
  };

  function savePc() {
    try {
      if (S.pc) localStorage.setItem(LS_PC, JSON.stringify(S.pc));
      else localStorage.removeItem(LS_PC);
    } catch (e) { }
  }
  function loadPc() {
    try {
      var raw = localStorage.getItem(LS_PC);
      if (!raw) return;
      var p = JSON.parse(raw);
      if (p && p.host && p.deviceId && p.pcPub) S.pc = p;
    } catch (e) { S.pc = null; }
  }
  function pcName() {
    if (S.info && S.info.name) return String(S.info.name);
    if (S.pc && S.pc.name) return String(S.pc.name);
    if (S.ping && S.ping.name) return String(S.ping.name);
    return 'PC';
  }
  function destLabel() {
    return (S.info && S.info.dest_name) || S.exp.rootName || (S.ping && S.ping.dest_name) || 'Downloads';
  }
  function hasScope(s) { return !!(S.pc && Array.isArray(S.pc.scopes) && S.pc.scopes.indexOf(s) >= 0); }
  function connWord() {
    if (!S.pc && !S.pendingPair) return 'Not paired';
    if (S.conn === 'online') return 'Online';
    if (S.conn === 'pairing') return 'Pairing…';
    if (S.conn === 'auth') return 'Signing in…';
    if (S.conn === 'connecting') return 'Connecting…';
    if (S.conn === 'denied') return 'Revoked';
    return 'Offline';
  }

  function setConn(status) {
    S.conn = status;
    var app = $('app');
    if (app) app.dataset.conn = status;
    var badge = $('connBadge');
    if (badge) badge.textContent = connWord();
    var topPc = $('topPc');
    if (topPc) topPc.textContent = S.pc ? pcName() : 'Not paired';
    var lan = $('lanBadge');
    if (lan) {
      lan.hidden = !(S.wsScheme === 'ws' && (S.pc || S.pendingPair));
      lan.title = 'Trusted LAN · unencrypted';
    }
    var sbPc = $('sbPcName'), sbSub = $('sbPcSub');
    if (sbPc) sbPc.textContent = S.pc ? pcName() : 'Not paired';
    if (sbSub) sbSub.textContent = S.pc ? (connWord() + ' · ' + S.pc.host) : 'Click to pair a PC';
    var stConn = $('stConnInfo');
    if (stConn) stConn.textContent = connWord() + (S.latency !== null && status === 'online' ? ' · ' + S.latency + ' ms' : '');
    renderBanner();
    updateControls();
  }

  // ---------------------------------------------------------------- one-link secure setup
  // The single pairing link is plain HTTP so it opens on any device. When the
  // PC serves a CA-signed HTTPS twin (https.p12), the page probes it:
  //   - certificate already trusted on this device -> jump straight to https://
  //     (the page then connects over wss://, no warning, no clicks);
  //   - not trusted yet on a Windows PC -> auto-download YConnect-Connect.cmd,
  //     which installs the local CA and reopens this same link over HTTPS.
  function httpsReady() {
    return !!(S.ping && S.ping.https_on && S.ping.https_trusted);
  }
  function helperAvailable() {
    return httpsReady() && !!S.ping.ca_url;
  }
  function httpsOrigin() {
    var host = location.hostname || (S.ping && S.ping.https_host) || '';
    var port = parseInt(S.ping && S.ping.https_port, 10) || 47881;
    return 'https://' + host + ':' + port + '/';
  }
  function secureLinkWithHash() {
    var hash = S.startLinkHash || (location.hash && location.hash.indexOf('pair=') >= 0 ? location.hash : '');
    return httpsOrigin() + (hash || '');
  }
  function isWindowsDesktop() {
    var ua = navigator.userAgent || '';
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return false;
    return /Windows/i.test(ua);
  }
  function probeHttpsTrust() {
    return new Promise(function (resolve) {
      if (!httpsReady()) { resolve(false); return; }
      var done = false;
      var img = new Image();
      var finish = function (ok) {
        if (done) return;
        done = true; clearTimeout(timer);
        img.onload = null; img.onerror = null;
        resolve(ok);
      };
      var timer = setTimeout(function () { finish(false); }, 1800);
      img.onload = function () { finish(true); };
      img.onerror = function () { finish(false); };
      img.src = httpsOrigin() + 'favicon.ico?probe=' + Date.now();
    });
  }
  function helperUrl() {
    return '/yconnect-connect.cmd?h=' + encodeURIComponent(S.startLinkHash || location.hash || '');
  }
  // The HTTPS page loaded (this browser accepted it for the page) but the
  // wss:// socket was rejected — for example a certificate exception that only
  // covers the page port, or a browser with its own certificate store. The
  // fallback link carries nf=1 in its fragment (http and https origins do not
  // share storage) so the plain-HTTP page does not bounce straight back to
  // https://, and instead offers the certificate installer.
  function httpsFailedHere() {
    if (location.protocol === 'https:') return false;
    return /[#&]nf=1(&|$)/.test(S.startLinkHash || '');
  }
  function httpOriginWithHash() {
    var host = location.hostname || (S.ping && S.ping.https_host) || '';
    var port = parseInt(S.ping && S.ping.ui_port, 10) || 47880;
    var hash = S.startLinkHash || '';
    if (hash && !/[#&]nf=1(&|$)/.test(hash)) hash += '&nf=1';
    return 'http://' + host + ':' + port + '/' + hash;
  }
  function triggerHelperDownload() {
    var url = helperUrl();
    S.secure.helperUrl = url;
    S.secure.helperShown = true;
    try {
      var a = document.createElement('a');
      a.href = url;
      a.download = 'YConnect-Connect.cmd';
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { try { document.body.removeChild(a); } catch (e) { } }, 400);
    } catch (e) { }
    renderBanner();
  }
  function autoDownloadHelper() {
    if (S.secure.helperTried) return;
    if (!isWindowsDesktop() || !helperAvailable()) return;
    S.secure.helperTried = true;
    var key = S.startLinkHash || '';
    try {
      // Same link reloaded in this tab: keep the banner, don't download twice.
      if (sessionStorage.getItem('yc_helper_dl') === key) { S.secure.helperShown = true; return; }
      sessionStorage.setItem('yc_helper_dl', key);
    } catch (e) { }
    triggerHelperDownload();
    toast('Downloaded YConnect-Connect.cmd — open it to install the certificate');
  }
  function maybeAutoSecure() {
    if (location.protocol === 'https:' || !httpsReady()) return;
    // Already tried https:// for this link and the secure socket was rejected:
    // stay on http:// and guide the certificate install instead of looping.
    if (httpsFailedHere()) {
      S.secure.trusted = false;
      S.secure.failed = true;
      if (S.pendingPair && S.startLinkHash) autoDownloadHelper();
      if (S.pendingPair && !S.pairFailed) {
        S.pairFailed = {
          code: 'offline',
          hint: pairFailHint({ scheme: 'wss', host: location.hostname, port: parseInt(S.ping.wss_port, 10) || 47800 })
        };
        renderPair();
      }
      renderBanner();
      return;
    }
    if (S.secure.probing) return;
    S.secure.probing = true;
    probeHttpsTrust().then(function (ok) {
      S.secure.probing = false;
      if (location.protocol === 'https:') return;
      if (ok) {
        S.secure.trusted = true;
        location.replace(secureLinkWithHash());
        return;
      }
      S.secure.trusted = false;
      // Pairing link on a Windows PC: fetch the one-click installer right away
      // so the certificate is trusted before the browser needs wss://.
      if (S.pendingPair && S.startLinkHash) autoDownloadHelper();
      renderBanner();
    });
  }

  function renderBanner() {
    var b = $('banner');
    if (!b) return;
    if (S.authFailed) {
      b.hidden = false; b.className = 'banner err';
      b.innerHTML = '<span>' + esc(errText(S.authFailed)) + '</span><button type="button" id="bnPair">Re-pair</button>';
      $('bnPair').onclick = function () { showScreen('pair'); };
      return;
    }
    var onHttps = location.protocol === 'https:';
    var ready = !onHttps && httpsReady();
    if (!onHttps && S.ping && S.ping.trusted_lan === false && !S.wsOpen && !ready) {
      b.hidden = false; b.className = 'banner';
      b.innerHTML = '<span>Trusted LAN mode is OFF on the PC (plain WS port 47802 closed). Enable it in YConnect Settings to connect over the browser.</span>';
      return;
    }
    // Plain-http page but the PC serves a browser-trusted HTTPS twin: offer it,
    // because https pages use wss:// (no ws:// stalls, no mixed-content blocks).
    if (ready && (!S.wsOpen || S.pairFailed)) {
      var hu = secureLinkWithHash();
      var ca = S.ping.ca_url || '';
      // Windows PCs: one-click installer that trusts the local CA and reopens
      // this exact link over HTTPS, where wss:// pairs automatically.
      if (isWindowsDesktop() && helperAvailable() && (S.secure.helperShown || S.secure.failed || !!S.pendingPair || !!S.pairFailed || !S.pc)) {
        var msg = S.secure.failed
          ? 'This browser rejected YConnect\'s certificate for the secure socket. Open <b>YConnect-Connect.cmd</b> once — it installs the certificate on this PC and reopens this link over HTTPS.'
          : S.secure.helperShown
            ? 'The installer <b>YConnect-Connect.cmd</b> was downloaded. Open it once — it installs the certificate on this PC and reopens this link over HTTPS.'
            : 'Secure WebSocket (wss://) needs the PC\'s certificate on this PC. Download the one-click installer, open it once, and this link continues over HTTPS automatically.';
        b.hidden = false; b.className = 'banner';
        b.innerHTML = '<span>' + msg + '</span>' +
          '<span class="banner-actions">' +
          '<button type="button" id="bnInstallCert">' + ((S.secure.helperShown || S.secure.failed) ? 'Download again' : 'Install certificate') + '</button>' +
          '<button type="button" id="bnSecureOpen">Open secure link</button>' +
          '</span>';
        var ic = $('bnInstallCert');
        if (ic) ic.onclick = function () { S.secure.helperTried = true; triggerHelperDownload(); };
        var so = $('bnSecureOpen');
        if (so) so.onclick = function () { location.href = hu; };
        return;
      }
      var caHtml = ca ? '<a href="' + esc(ca) + '" style="font-weight:600;text-decoration:underline;color:inherit">Install certificate</a> <span>·</span> ' : '';
      b.hidden = false; b.className = 'banner';
      b.innerHTML = '<span>A secure HTTPS version of this page is available (no browser warning once the certificate is installed).</span>' +
        caHtml + '<a href="' + esc(hu) + '" style="font-weight:600;text-decoration:underline;color:inherit">Open secure link</a>';
      return;
    }
    b.hidden = true;
  }

  // ---------------------------------------------------------------- navigation & layout

  function closeDrawer() {
    var sb = $('sidebar'), bk = $('drawerBack');
    if (sb) sb.classList.remove('open');
    if (bk) bk.hidden = true;
  }
  function openDrawer() {
    var sb = $('sidebar'), bk = $('drawerBack');
    if (sb) sb.classList.add('open');
    if (bk) bk.hidden = false;
  }

  function parkScreenCard(toSplit) {
    var card = $('svCard');
    var spMount = $('spMount');
    var remoteScr = $('scr-remote');
    var dock = $('remoteBody');
    if (!card || !spMount || !remoteScr) return;
    if (toSplit) {
      if (card.parentElement !== spMount) spMount.appendChild(card);
    } else {
      if (card.parentElement !== remoteScr) remoteScr.insertBefore(card, dock || null);
    }
  }

  function showScreen(name) {
    if (!name) name = 'home';
    if (!S.pc && name !== 'pair') name = 'pair';
    S.screen = name;
    closeDrawer();
    hideCtxMenu();
    $$('.screen').forEach(function (el) { el.hidden = el.dataset.screen !== name; });
    $$('.tabbar button').forEach(function (el) { el.classList.toggle('on', el.dataset.goto === name); });
    $$('.wtab').forEach(function (el) { el.classList.toggle('on', el.dataset.goto === name); });
    updateSidebarActive();
    var tb = $('tabbar');
    if (tb) tb.hidden = !S.pc;

    if (name === 'files') {
      applyExpView();
      if (S.filesTab === 'explorer' && S.conn === 'online' && !S.exp.loading) loadDir(S.exp.path);
    } else {
      parkScreenCard(false);
    }
    if (name === 'remote') {
      renderRemote();
      renderScreenView();
    }
    if (name === 'home') renderHome();
    if (name === 'power') renderPower();
    if (name === 'pair') renderPair();
  }

  function updateSidebarActive() {
    $$('.sb-item').forEach(function (b) { b.classList.remove('on'); });
    if (S.screen === 'files') {
      if (S.filesTab === 'pc') { if ($('sbRecent')) $('sbRecent').classList.add('on'); }
      else if (S.filesTab === 'send') { if ($('sbQueue')) $('sbQueue').classList.add('on'); }
      else { if ($('sbDownloads')) $('sbDownloads').classList.add('on'); }
    } else if (S.screen === 'remote') {
      if ($('sbRemote')) $('sbRemote').classList.add('on');
    } else if (S.screen === 'power') {
      if ($('sbPower')) $('sbPower').classList.add('on');
    } else if (S.screen === 'home') {
      if ($('sbHome')) $('sbHome').classList.add('on');
    } else if (S.screen === 'pair') {
      if ($('sbPair')) $('sbPair').classList.add('on');
    }
  }

  function setFilesTab(tab) {
    if (tab !== 'explorer' && tab !== 'pc' && tab !== 'send') tab = 'explorer';
    S.filesTab = tab;
    $$('.mobile-ftabs button').forEach(function (b) {
      var on = b.dataset.ftab === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if ($('paneExplorer')) $('paneExplorer').hidden = tab !== 'explorer';
    if ($('paneSend')) $('paneSend').hidden = tab !== 'send';
    if ($('panePc')) $('panePc').hidden = tab !== 'pc';
    if ($('expNavBar')) $('expNavBar').hidden = tab !== 'explorer';
    updateSidebarActive();
    if (tab === 'explorer' && S.conn === 'online') loadDir(S.exp.path);
    if (tab === 'pc') refreshTransfers();
    renderFiles();
  }

  function applyExpView() {
    var v = S.exp.view;
    if (!isDesktop() && v === 'split') v = 'details';
    $$('.vt-btn').forEach(function (b) { b.classList.toggle('on', b.dataset.expview === v); });
    var det = $('expDetailsWrap'), grid = $('expGrid'), split = $('expSplitScreen'), pv = $('expPreview');
    if (det) det.hidden = (v === 'grid');
    if (grid) grid.hidden = (v !== 'grid');
    if (v === 'split' && isDesktop() && S.screen === 'files') {
      if (pv) pv.hidden = true;
      if (split) split.hidden = false;
      parkScreenCard(true);
    } else {
      if (split) split.hidden = true;
      if (S.screen === 'files') parkScreenCard(false);
      if (pv) pv.hidden = !S.exp.previewOpen;
    }
    var pvBtn = $('previewToggleBtn');
    if (pvBtn) {
      pvBtn.classList.toggle('active', S.exp.previewOpen && v !== 'split');
      pvBtn.setAttribute('aria-pressed', (S.exp.previewOpen && v !== 'split') ? 'true' : 'false');
    }
  }

  function setExpView(v) {
    if (v !== 'details' && v !== 'grid' && v !== 'split') return;
    S.exp.view = v;
    try { localStorage.setItem(LS_EXPVIEW, v); } catch (e) { }
    applyExpView();
    renderExplorer();
  }

  function renderAll() {
    var dest = destLabel();
    if ($('sbDestLabel')) $('sbDestLabel').textContent = dest;
    if ($('tabFilesLabel')) $('tabFilesLabel').textContent = dest;
    if ($('stDestName')) $('stDestName').textContent = dest;
    if ($('stDest')) $('stDest').textContent = dest;
    if ($('sendDestText')) $('sendDestText').textContent = pcName() + ' \u203a ' + dest + (S.exp.path ? ' \u203a ' + S.exp.path : '');
    if ($('sendTargetBtn')) $('sendTargetBtn').textContent = S.exp.path ? ('Folder: ' + baseOf(S.exp.path)) : dest;
    renderHome();
    renderFiles();
    renderExplorer();
    renderPower();
    renderRemote();
    renderScreenView();
    renderPair();
    updateControls();
  }

  function updateControls() {
    var online = S.conn === 'online';
    var canFiles = online && hasScope('files');
    if ($('pickBtn')) $('pickBtn').disabled = !canFiles;
    if ($('pickFolderBtn')) $('pickFolderBtn').disabled = !canFiles;
    if ($('newFolderBtn')) $('newFolderBtn').disabled = !canFiles;
    if ($('expRefreshBtn')) $('expRefreshBtn').disabled = !canFiles;
    if ($('dropZoneBtn')) $('dropZoneBtn').disabled = !canFiles;
    if ($('dlSelectedBtn')) $('dlSelectedBtn').disabled = !canFiles || S.exp.selected.size === 0;
  }

  // ---------------------------------------------------------------- download helper
  // Always hits server with Content-Disposition: attachment so desktop & mobile
  // browsers save the file straight to the device's default Downloads folder.

  function fileUrl(rel, inline) {
    if (!S.pc || !S.pc.token) return '';
    return '/api/file?path=' + encodeURIComponent(rel) + '&token=' + encodeURIComponent(S.pc.token) + (inline ? '&inline=1' : '');
  }
  function triggerBrowserDownload(url, suggestedName) {
    if (!url) { toast('Not connected — reconnect to download'); return; }
    var a = document.createElement('a');
    a.href = url;
    if (suggestedName) a.download = suggestedName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { if (a.parentNode) a.parentNode.removeChild(a); }, 400);
  }
  function downloadRel(rel) {
    var url = fileUrl(rel, false);
    triggerBrowserDownload(url, baseOf(rel));
    toast('Downloading ' + baseOf(rel) + ' to Downloads');
  }
  function downloadSelected() {
    var paths = [];
    S.exp.selected.forEach(function (p) {
      var e = findEntryByPath(p);
      if (e && !e.is_dir) paths.push(e.path);
    });
    if (!paths.length) { toast('Select one or more files to download'); return; }
    paths.forEach(function (rel, i) {
      setTimeout(function () { triggerBrowserDownload(fileUrl(rel, false), baseOf(rel)); }, i * 260);
    });
    toast('Downloading ' + paths.length + ' file' + (paths.length === 1 ? '' : 's') + ' to Downloads');
  }

  // ---------------------------------------------------------------- Explorer (fs.list / fs.mkdir / preview)

  function findEntryByPath(p) {
    for (var i = 0; i < S.exp.entries.length; i++) {
      if (S.exp.entries[i].path === p) return S.exp.entries[i];
    }
    return null;
  }

  function loadDir(rel) {
    rel = sanitizeRel(rel);
    if (S.conn !== 'online' || !hasScope('files')) {
      S.exp.error = S.conn !== 'online' ? 'Connect to your PC to browse ' + destLabel() + '.' : 'Grant the files scope on the PC to browse folders.';
      renderExplorer();
      return;
    }
    S.exp.loading = true;
    S.exp.error = '';
    rpc('fs.list', { path: rel }).then(function (r) {
      S.exp.loading = false;
      if (!r || r.ok === false) {
        S.exp.error = (r && r.hint) || 'Could not list folder';
        renderExplorer();
        return;
      }
      S.exp.path = sanitizeRel(r.path || '');
      if (r.root_name) S.exp.rootName = String(r.root_name);
      S.exp.entries = Array.isArray(r.entries) ? r.entries : [];
      S.exp.truncated = r.truncated === true;
      S.exp.selected.clear();
      renderExplorer();
      updateControls();
    }).catch(function (e) {
      S.exp.loading = false;
      S.exp.error = errText(e);
      renderExplorer();
    });
  }

  function navigateTo(rel, skipHistory) {
    rel = sanitizeRel(rel);
    if (!skipHistory) {
      var cur = S.exp.history[S.exp.histIdx];
      if (cur !== rel) {
        S.exp.history = S.exp.history.slice(0, S.exp.histIdx + 1);
        S.exp.history.push(rel);
        S.exp.histIdx = S.exp.history.length - 1;
      }
    }
    S.exp.search = '';
    if ($('expSearch')) $('expSearch').value = '';
    if ($('expSearchClear')) $('expSearchClear').hidden = true;
    loadDir(rel);
  }

  function filteredSortedEntries() {
    var q = String(S.exp.search || '').trim().toLowerCase();
    var list = S.exp.entries.filter(function (e) {
      return !q || String(e.name || '').toLowerCase().indexOf(q) >= 0;
    });
    var key = S.exp.sortKey || 'name';
    var dir = S.exp.sortDir === 'desc' ? -1 : 1;
    list.sort(function (a, b) {
      // Folders always first like Windows File Explorer
      if (!!a.is_dir !== !!b.is_dir) return a.is_dir ? -1 : 1;
      var av, bv;
      if (key === 'size') { av = Number(a.size) || 0; bv = Number(b.size) || 0; return (av - bv) * dir; }
      if (key === 'mtime') { av = Number(a.mtime) || 0; bv = Number(b.mtime) || 0; return (av - bv) * dir; }
      if (key === 'type') { av = fileKind(a).label.toLowerCase(); bv = fileKind(b).label.toLowerCase(); }
      else { av = String(a.name || '').toLowerCase(); bv = String(b.name || '').toLowerCase(); }
      if (av < bv) return -1 * dir;
      if (av > bv) return 1 * dir;
      return 0;
    });
    return list;
  }

  function renderAddressBar() {
    var bar = $('addressBar');
    if (!bar) return;
    var rootLbl = destLabel();
    var parts = S.exp.path ? S.exp.path.split('/') : [];
    var html = '<button type="button" class="crumb' + (!parts.length ? ' cur' : '') + '" data-crumb=""><svg class="ic tint-blue"><use href="#i-download"/></svg>' + esc(pcName()) + ' \u203a ' + esc(rootLbl) + '</button>';
    var acc = '';
    parts.forEach(function (part, idx) {
      acc = acc ? acc + '/' + part : part;
      html += '<span class="crumb-sep">\u203a</span><button type="button" class="crumb' + (idx === parts.length - 1 ? ' cur' : '') + '" data-crumb="' + esc(acc) + '">' + esc(part) + '</button>';
    });
    bar.innerHTML = html;
    if ($('navBack')) $('navBack').disabled = S.exp.histIdx <= 0;
    if ($('navFwd')) $('navFwd').disabled = S.exp.histIdx >= S.exp.history.length - 1;
    if ($('navUp')) $('navUp').disabled = !S.exp.path;
  }

  function renderExplorer() {
    renderAddressBar();
    var list = filteredSortedEntries();
    var errEl = $('expError');
    if (errEl) {
      errEl.hidden = !S.exp.error;
      errEl.textContent = S.exp.error || '';
    }
    var emptyEl = $('expEmptyDrop');
    var rowsEl = $('expRows');
    var gridEl = $('expGrid');
    var detWrap = $('expDetailsWrap');

    var hasItems = list.length > 0;
    if (emptyEl) {
      emptyEl.hidden = hasItems || !!S.exp.error;
      if ($('expEmptyTitle')) $('expEmptyTitle').textContent = S.exp.search ? 'No matching files' : (S.exp.loading ? 'Loading folder\u2026' : 'This folder is empty');
      if ($('expEmptySub')) $('expEmptySub').textContent = S.exp.search ? 'Try clearing the search filter.' : ('Drag and drop files or folders here, or click Upload to save them straight into ' + destLabel() + (S.exp.path ? '/' + S.exp.path : '') + ' on ' + pcName() + '.');
    }

    if (rowsEl) {
      rowsEl.innerHTML = list.map(function (e) {
        var k = fileKind(e);
        var sel = S.exp.selected.has(e.path);
        var sizeTxt = e.is_dir ? '—' : fmtBytes(e.size);
        var dateTxt = fmtDate(e.mtime);
        return '<tr class="exp-row' + (sel ? ' sel' : '') + '" data-path="' + esc(e.path) + '" data-dir="' + (e.is_dir ? '1' : '0') + '">' +
          '<td class="col-chk"><input type="checkbox" class="row-chk"' + (sel ? ' checked' : '') + ' aria-label="Select ' + esc(e.name) + '"></td>' +
          '<td class="col-name"><div class="name-cell"><span class="fico ' + k.cls + '"><svg class="ic"><use href="#' + k.icon + '"/></svg></span><div class="name-wrap"><b>' + esc(e.name) + '</b><small>' + (e.is_dir ? 'Folder' : esc(sizeTxt)) + ' \u00b7 ' + esc(dateTxt) + '</small></div></div></td>' +
          '<td class="col-date hide-sm">' + esc(dateTxt) + '</td>' +
          '<td class="col-type hide-md">' + esc(k.label) + '</td>' +
          '<td class="col-size">' + esc(sizeTxt) + '</td>' +
          '<td class="col-act"><div class="row-acts">' +
            (e.is_dir ? '' : '<button type="button" class="act-btn act-dl" data-dl="' + esc(e.path) + '" title="Download to Downloads"><svg class="ic"><use href="#i-download"/></svg></button>') +
            '<button type="button" class="act-btn act-more" data-more="' + esc(e.path) + '" title="More actions"><svg class="ic"><use href="#i-more"/></svg></button>' +
          '</div></td>' +
        '</tr>';
      }).join('');
    }

    if (gridEl) {
      gridEl.innerHTML = list.map(function (e) {
        var k = fileKind(e);
        var sel = S.exp.selected.has(e.path);
        var meta = e.is_dir ? 'Folder' : fmtBytes(e.size);
        return '<div class="gtile' + (sel ? ' sel' : '') + '" data-path="' + esc(e.path) + '" data-dir="' + (e.is_dir ? '1' : '0') + '">' +
          '<input type="checkbox" class="g-chk"' + (sel ? ' checked' : '') + ' aria-label="Select ' + esc(e.name) + '">' +
          (e.is_dir ? '' : '<button type="button" class="g-dl" data-dl="' + esc(e.path) + '" title="Download"><svg class="ic"><use href="#i-download"/></svg></button>') +
          '<span class="fico lg ' + k.cls + '"><svg class="ic"><use href="#' + k.icon + '"/></svg></span>' +
          '<span class="g-name">' + esc(e.name) + '</span>' +
          '<span class="g-meta">' + esc(meta) + '</span>' +
        '</div>';
      }).join('');
    }

    if (detWrap && S.exp.view !== 'grid') detWrap.hidden = !hasItems && !!S.exp.error;
    if ($('expChkAll')) $('expChkAll').checked = list.length > 0 && list.every(function (e) { return S.exp.selected.has(e.path); });

    // Status bar
    if ($('stItems')) $('stItems').textContent = list.length + ' item' + (list.length === 1 ? '' : 's') + (S.exp.truncated ? ' (first 1,000)' : '');
    var selCount = S.exp.selected.size;
    var selBytes = 0;
    S.exp.selected.forEach(function (p) { var e = findEntryByPath(p); if (e && !e.is_dir) selBytes += Number(e.size) || 0; });
    if ($('stSel')) {
      $('stSel').hidden = selCount === 0;
      $('stSel').textContent = selCount + ' selected' + (selBytes > 0 ? ' (' + fmtBytes(selBytes) + ')' : '');
    }
    if ($('stSelSep')) $('stSelSep').hidden = selCount === 0;
    if ($('dlSelectedBtn')) $('dlSelectedBtn').disabled = !(S.conn === 'online' && hasScope('files') && selCount > 0);
    if ($('expSort')) $('expSort').value = S.exp.sortKey + '-' + S.exp.sortDir;
  }

  function openPreview(entry) {
    if (!entry) return;
    S.exp.focused = entry;
    S.exp.previewOpen = true;
    applyExpView();
    var body = $('pvBody');
    if (!body) return;
    var k = fileKind(entry);
    var head = '<div style="display:flex;align-items:center;gap:10px">' +
      '<span class="fico lg ' + k.cls + '"><svg class="ic"><use href="#' + k.icon + '"/></svg></span>' +
      '<div style="min-width:0"><div class="pv-title">' + esc(entry.name) + '</div><div style="font-size:11.5px;color:var(--ink-2)">' + esc(k.label) + '</div></div>' +
    '</div>';
    var meta = '<div class="pv-kv">' +
      '<span>Location</span><b>' + esc(destLabel() + (S.exp.path ? '/' + S.exp.path : '')) + '</b>' +
      '<span>Size</span><b>' + (entry.is_dir ? 'Folder' : esc(fmtBytes(entry.size))) + '</b>' +
      '<span>Modified</span><b>' + esc(fmtDate(entry.mtime)) + '</b>' +
    '</div>';
    var act = entry.is_dir
      ? '<button type="button" class="btn primary sm" id="pvOpenDirBtn"><svg class="ic"><use href="#i-folder"/></svg> Open folder</button>'
      : '<button type="button" class="btn primary sm" id="pvDlBtn"><svg class="ic"><use href="#i-download"/></svg> Download to Downloads</button>';

    if (!entry.is_dir && isPreviewableImage(entry.name)) {
      body.innerHTML = head + '<div class="pv-media"><img src="' + esc(fileUrl(entry.path, true)) + '" alt="' + esc(entry.name) + '"></div>' + act + meta;
    } else if (!entry.is_dir && isPreviewableText(entry.name)) {
      if (Number(entry.size) === 0) {
        body.innerHTML = head + '<div class="pv-text">(Empty file)</div>' + act + meta;
      } else {
        body.innerHTML = head + '<div class="pv-text" id="pvTextBox">Loading preview\u2026</div>' + act + meta;
        fetch(fileUrl(entry.path, true), { headers: { Range: 'bytes=0-32767' } }).then(function (r) {
          return r.ok ? r.text() : Promise.reject();
        }).then(function (txt) {
          var box = $('pvTextBox');
          if (box) box.textContent = txt.slice(0, 32768);
        }).catch(function () {
          var box = $('pvTextBox');
          if (box) box.textContent = 'Preview unavailable. Download the file to view it.';
        });
      }
    } else {
      body.innerHTML = head + act + meta;
    }
    if ($('pvDlBtn')) $('pvDlBtn').onclick = function () { downloadRel(entry.path); };
    if ($('pvOpenDirBtn')) $('pvOpenDirBtn').onclick = function () { navigateTo(entry.path); };
  }

  function showCtxMenu(entry, x, y) {
    S.exp.ctxEntry = entry;
    var menu = $('ctxMenu');
    if (!menu) return;
    if ($('ctxOpenLbl')) $('ctxOpenLbl').textContent = entry.is_dir ? 'Open folder' : 'Open / Preview';
    if ($('ctxDlBtn')) $('ctxDlBtn').hidden = !!entry.is_dir;
    menu.hidden = false;
    var mw = 210, mh = 160;
    menu.style.left = Math.max(8, Math.min(x, window.innerWidth - mw - 8)) + 'px';
    menu.style.top = Math.max(8, Math.min(y, window.innerHeight - mh - 8)) + 'px';
  }
  function hideCtxMenu() {
    var m = $('ctxMenu');
    if (m) m.hidden = true;
    S.exp.ctxEntry = null;
  }

  function openMkdirModal() {
    if (S.conn !== 'online' || !hasScope('files')) { toast('Connect to your PC first'); return; }
    $('mkdirBack').hidden = false;
    $('mkdirModal').hidden = false;
    $('mkdirInput').value = '';
    setTimeout(function () { $('mkdirInput').focus(); }, 30);
  }
  function closeMkdirModal() {
    $('mkdirBack').hidden = true;
    $('mkdirModal').hidden = true;
  }
  function doMkdir(name) {
    name = String(name || '').trim().replace(/[\\/:*?"<>|]/g, '');
    if (!name) return;
    var target = S.exp.path ? (S.exp.path + '/' + name) : name;
    rpc('fs.mkdir', { path: target }).then(function (r) {
      if (!r || r.ok === false) { toast((r && r.hint) || 'Could not create folder'); return; }
      closeMkdirModal();
      toast('Created folder ' + name);
      loadDir(S.exp.path);
    }).catch(function (e) { toast(errText(e)); });
  }

  // ---------------------------------------------------------------- Home, Files Queue & Recent

  function renderHome() {
    if (!$('homePc')) return;
    $('homeGreet').textContent = greetWord();
    $('homePc').textContent = S.pc ? pcName() : 'No PC paired';
    var live = $('homeLive');
    var on = S.conn === 'online';
    live.classList.toggle('on', on);
    live.innerHTML = '<i></i> ' + (on ? 'ONLINE' : connWord().toUpperCase());
    $('stVer').textContent = (S.info && S.info.version) || '—';
    $('stOs').textContent = (S.info && osLabel(S.info.os)) || '—';
    $('stPing').textContent = on && S.latency !== null ? S.latency + ' ms' : '—';
    if ($('stDest')) $('stDest').textContent = destLabel();

    var active = S.queue.filter(function (i) { return i.state === 'uploading' || i.state === 'offering' || i.state === 'paused'; });
    if ($('homeActive')) {
      $('homeActive').innerHTML = active.length
        ? '<div class="sec-head"><span>Active transfers</span><button type="button" data-goto="files" data-ftab="send">Manage</button></div>' +
          active.slice(0, 2).map(function (i) { return queueCardHtml(i, true); }).join('')
        : '';
    }
    var rec = $('homeRecent');
    if (rec) {
      var list = (S.files || []).slice(0, 4);
      rec.innerHTML = list.length ? list.map(fileCardHtml).join('') : '<div class="empty small"><b>No recent shared files</b><span>Open Explorer or drag files anywhere to share with your PC.</span></div>';
    }
    renderRelayRow();
  }

  function fileCardHtml(f) {
    var k = fileKind({ name: f.name, is_dir: false });
    var url = (S.pc && S.pc.token) ? ('/api/download/' + encodeURIComponent(f.tid) + '/' + f.idx + '?token=' + encodeURIComponent(S.pc.token)) : '';
    return '<div class="fcard"><div class="fcard-row">' +
      '<span class="fico ' + k.cls + '"><svg class="ic"><use href="#' + k.icon + '"/></svg></span>' +
      '<div><b>' + esc(f.name) + '</b><small>' + esc(fmtBytes(f.size)) + ' \u00b7 ' + esc(fmtAgo(f.updated_at)) + '</small></div>' +
      (url ? '<a class="btn ghost sm" href="' + esc(url) + '" download="' + esc(f.name) + '"><svg class="ic"><use href="#i-download"/></svg> Download</a>' : '') +
    '</div></div>';
  }

  function currentRate(item) {
    if (item.state !== 'uploading') return 0;
    return item.rate || item.speed || 0;
  }

  function queueCardHtml(item, compact) {
    var pct = item.total > 0 ? Math.min(100, Math.round((item.done / item.total) * 100)) : (item.state === 'done' ? 100 : 0);
    var label = item.files.length === 1 ? item.files[0].name : (item.files.length + ' files');
    var meta = '';
    if (item.state === 'offering') meta = 'Preparing\u2026';
    else if (item.state === 'uploading') {
      var rate = currentRate(item);
      meta = pct + '% \u00b7 ' + fmtBytes(item.done) + ' / ' + fmtBytes(item.total) + (rate > 0 ? ' \u00b7 ' + fmtSpeed(rate) + ' \u00b7 ' + fmtEta((item.total - item.done) / rate) + ' left' : '');
    } else if (item.state === 'paused') meta = 'Paused \u00b7 ' + pct + '%';
    else if (item.state === 'done') meta = 'Saved to ' + destLabel() + ' \u00b7 ' + fmtBytes(item.total);
    else if (item.state === 'cancelled') meta = 'Cancelled';
    else meta = 'Failed: ' + (item.error || 'error');

    var acts = '';
    if (!compact) {
      if (item.state === 'uploading') acts += '<button class="qbtn" data-qact="pause" data-key="' + esc(item.key) + '">Pause</button>';
      if (item.state === 'paused') acts += '<button class="qbtn primary" data-qact="resume" data-key="' + esc(item.key) + '">Resume</button>';
      if (item.state === 'failed') acts += '<button class="qbtn primary" data-qact="retry" data-key="' + esc(item.key) + '">Retry</button>';
      if (item.state === 'uploading' || item.state === 'paused' || item.state === 'offering') acts += '<button class="qbtn danger" data-qact="cancel" data-key="' + esc(item.key) + '">Cancel</button>';
      if (item.state === 'done' || item.state === 'cancelled' || item.state === 'failed') acts += '<button class="qbtn" data-qact="dismiss" data-key="' + esc(item.key) + '">Dismiss</button>';
    }
    var barCls = 'qbar' + (item.state === 'done' ? ' done' : (item.state === 'failed' ? ' err' : ''));
    return '<div class="qcard' + (compact ? ' compact' : '') + '">' +
      '<div class="qtop"><div class="qmeta"><b>' + esc(label) + '</b><small>' + esc(meta) + '</small></div>' + (acts ? '<div class="qacts">' + acts + '</div>' : '') + '</div>' +
      '<div class="' + barCls + '"><i style="width:' + pct + '%"></i></div>' +
    '</div>';
  }

  function renderQueue() {
    var q = $('queue'), qe = $('queueEmpty'), dock = $('expQueueDock'), mini = $('expQueueMini');
    var activeCount = S.queue.filter(function (i) { return i.state === 'uploading' || i.state === 'offering' || i.state === 'paused'; }).length;
    if ($('sbQueueCount')) { $('sbQueueCount').textContent = String(S.queue.length); $('sbQueueCount').hidden = S.queue.length === 0; }
    if ($('ftabQCount')) $('ftabQCount').textContent = activeCount ? '(' + activeCount + ')' : '';
    if (q) q.innerHTML = S.queue.map(function (i) { return queueCardHtml(i, false); }).join('');
    if (qe) qe.hidden = S.queue.length > 0;
    if (dock && mini) {
      var showDock = S.queue.length > 0 && S.filesTab === 'explorer';
      dock.hidden = !showDock;
      if (showDock) {
        if ($('qdTitle')) $('qdTitle').textContent = activeCount ? ('Uploading ' + activeCount + ' transfer' + (activeCount === 1 ? '' : 's')) : 'Recent uploads';
        mini.innerHTML = S.queue.slice(0, 3).map(function (i) { return queueCardHtml(i, false); }).join('');
      }
    }
  }

  function renderFiles() {
    renderQueue();
    var rec = $('pcFiles');
    if (rec) {
      rec.innerHTML = (S.files || []).length
        ? S.files.map(fileCardHtml).join('')
        : '<div class="empty small"><b>No shared files yet</b><span>Files you upload to ' + esc(pcName()) + ' appear here and in the Explorer view.</span></div>';
    }
    if ($('sbRecentCount')) { $('sbRecentCount').textContent = String((S.files || []).length); $('sbRecentCount').hidden = !(S.files || []).length; }
  }

  function scheduleRender() {
    if (S.renderQueued) return;
    S.renderQueued = true;
    requestAnimationFrame(function () { S.renderQueued = false; renderQueue(); renderHome(); });
  }

  // ---------------------------------------------------------------- Power & Wake

  function renderRelayRow() {
    var r = (S.info && S.info.relay) || null;
    var ok = !!(r && r.online);
    if ($('homeRelayTag')) {
      $('homeRelayTag').textContent = ok ? 'READY' : 'OFFLINE';
      $('homeRelayTag').className = 'relay-tag' + (ok ? '' : ' off');
    }
    if ($('homeRelayWhy')) $('homeRelayWhy').textContent = ok ? (r.targets && r.targets.length ? r.targets.length + ' wake target(s) available' : 'Online on LAN') : ((r && r.reason) || 'Not connected — wake needs a relay online.');
    if ($('wakeTag')) { $('wakeTag').textContent = ok ? 'READY' : 'NO RELAY'; $('wakeTag').className = 'relay-tag' + (ok ? '' : ' off'); }
    if ($('wakeWhy')) $('wakeWhy').textContent = ok ? 'Send a Wake-on-LAN packet through an online PC.' : ((r && r.reason) || 'No relay online.');
    if ($('wakeBtn')) {
      var hasTargets = !!(ok && r.targets && r.targets.length);
      $('wakeBtn').disabled = !hasTargets || S.wake.busy;
      $('wakeBtn').textContent = hasTargets ? ('Wake ' + (r.targets[0].name || 'PC')) : 'Wake unavailable';
    }
  }

  function renderPower() {
    if ($('pwName')) $('pwName').textContent = pcName();
    if ($('pwState')) $('pwState').textContent = S.conn === 'online' ? 'Online' : connWord();
    if ($('pwMeta')) $('pwMeta').textContent = S.power.last || (S.conn === 'online' ? 'Ready for guarded power actions' : 'Not connected');
    var can = S.conn === 'online' && hasScope('power');
    $$('[data-power]').forEach(function (b) { b.disabled = !can; });
    renderRelayRow();
  }

  function requestPower(action) {
    if (S.conn !== 'online') { toast('Not connected to the PC'); return; }
    if (!hasScope('power')) { toast('Grant the power scope on the PC first'); return; }
    if (S.power.busy) return;
    S.power.busy = true;
    rpc('power.request', { action: action }).then(function (r) {
      S.power.busy = false;
      if (!r || r.ok === false) { toast((r && r.hint) || 'Power request refused'); return; }
      var label = POWER_LABEL[action] || 'Power action';
      // Superadmin devices run immediately: no countdown sheet or prompt.
      if (r.pending === false || r.immediate === true) {
        S.power.ticket = '';
        S.power.lastTicket = '';
        toast(label + (r.executed ? ' sent to the PC' : (r.simulated ? ' simulated' : ' requested')));
        S.power.last = 'Last action: ' + label.toLowerCase() + ' \u00b7 just now';
        renderPower();
        return;
      }
      S.power.ticket = r.ticket || r.id;
      S.power.action = action;
      S.power.ttl = (Number(r.seconds_left || r.seconds) || 10) * 1000;
      S.power.deadline = Date.now() + S.power.ttl;
      openSheet();
    }).catch(function (e) { S.power.busy = false; toast(errText(e)); });
  }
  function openSheet() {
    S.sheetOpen = true;
    $('sheetBack').hidden = false;
    $('powerSheet').classList.add('open');
    $('powerSheet').setAttribute('aria-hidden', 'false');
    paintSheet();
  }
  function closeSheet() {
    S.sheetOpen = false;
    $('sheetBack').hidden = true;
    $('powerSheet').classList.remove('open');
    $('powerSheet').setAttribute('aria-hidden', 'true');
  }
  function paintSheet() {
    var secs = Math.max(0, Math.ceil((S.power.deadline - Date.now()) / 1000));
    $('sheetTitle').textContent = (POWER_LABEL[S.power.action] || 'Power action') + '?';
    $('sheetSecs').textContent = String(secs);
  }
  function cancelPower() {
    if (!S.power.ticket) { closeSheet(); return; }
    rpc('power.cancel', { ticket: S.power.ticket, id: S.power.ticket }).then(function () { closeSheet(); }).catch(function (e) { toast(errText(e)); });
  }
  function confirmPower() {
    if (!S.power.ticket) return;
    rpc('power.confirm', { ticket: S.power.ticket, id: S.power.ticket }).catch(function (e) { toast(errText(e)); });
  }
  function onPowerTick(p) {
    if (!S.sheetOpen || !S.power.ticket || !p || p.ticket !== S.power.ticket) return;
    S.power.deadline = Date.now() + Math.max(0, Number(p.remaining_ms) || 0);
    paintSheet();
  }
  function onPowerDone(p) {
    if (!p || !S.power.ticket || p.ticket !== S.power.ticket || S.power.lastTicket === p.ticket) return;
    S.power.lastTicket = p.ticket;
    var label = POWER_LABEL[p.action] || 'Power action';
    closeSheet();
    toast(label + (p.cancelled ? ' cancelled' : (p.executed ? ' sent to the PC' : ' requested')));
    S.power.last = 'Last action: ' + label.toLowerCase() + (p.cancelled ? ' \u00b7 cancelled' : ' \u00b7 just now');
    renderPower();
  }
  function doWol() {
    var r = (S.info && S.info.relay) || null;
    if (!r || !r.online || !r.targets || !r.targets.length) return;
    S.wake.busy = true;
    renderRelayRow();
    rpc('power.wol', { target_id: r.targets[0].id }).then(function (res) {
      S.wake.busy = false;
      toast(res && res.ok ? 'Wake packet sent!' : ((res && res.hint) || 'Wake failed'));
      renderRelayRow();
    }).catch(function (e) { S.wake.busy = false; toast(errText(e)); renderRelayRow(); });
  }

  // ---------------------------------------------------------------- Screen View (Live JPEG)

  function screenCaps() {
    return (S.info && S.info.screen) || { available: true, backend: '', width: 1280, height: 720, fps: 4, reason: '' };
  }
  function screenAvailable() { return !S.info || screenCaps().available !== false; }
  function svWhy() {
    if (!S.pc) return 'Pair a PC first.';
    if (S.conn !== 'online') return 'Not connected to the PC.';
    if (!hasScope('screen_view')) return 'Screen view is off for this device. On the PC open YConnect \u2192 Devices \u2192 Manage \u2192 turn on Screen view.';
    if (!screenAvailable()) return screenCaps().reason || 'Screen view is not available on this PC.';
    return '';
  }
  function svStateWord() {
    var st = S.sv.state;
    if (st === 'active') return 'LIVE';
    if (st === 'pending' || st === 'starting') return 'Waiting';
    if (st === 'denied') return 'Denied';
    if (st === 'error') return 'Error';
    return 'Off';
  }
  function svClearTimers() { if (S.sv.timer) { clearInterval(S.sv.timer); S.sv.timer = null; } }
  function svStartTimers() { svClearTimers(); S.sv.timer = setInterval(svWatch, 400); }
  function auEnsureCtx() {
    if (S.sv.auCtx) return S.sv.auCtx;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) { S.sv.auReason = 'Web Audio is not available in this browser.'; return null; }
    try {
      var ctx = new AC();
      var gain = ctx.createGain();
      gain.gain.value = S.sv.auOn ? 1 : 0;
      gain.connect(ctx.destination);
      S.sv.auCtx = ctx; S.sv.auGain = gain; S.sv.auNext = 0;
    } catch (e) { S.sv.auReason = 'Could not start audio playback.'; S.sv.auCtx = null; }
    return S.sv.auCtx;
  }
  function auResume() {
    var ctx = auEnsureCtx();
    if (ctx && ctx.state === 'suspended' && ctx.resume) { try { ctx.resume().catch(function () { }); } catch (e) { } }
  }
  function auSuspend() {
    var ctx = S.sv.auCtx;
    if (ctx && ctx.state === 'running' && ctx.suspend) { try { ctx.suspend().catch(function () { }); } catch (e) { } }
  }
  // Binary audio chunks from the PC: 4-byte "YCAU" magic + s16le PCM at auRate / auCh.
  function onAudioChunk(buf) {
    if (S.sv.state !== 'active' || !S.sv.auOn) return;
    var ctx = auEnsureCtx(); if (!ctx) return;
    if (ctx.state === 'suspended' && ctx.resume) { try { ctx.resume().catch(function () { }); } catch (e) { } }
    var len = buf.byteLength - 4;
    var pcm = new Int16Array(buf, 4, Math.floor(len / 2));
    var ch = S.sv.auCh || 2, rate = S.sv.auRate || 48000;
    if (ch < 1 || ch > 2) ch = 2;
    if (rate < 8000) rate = 48000;
    var frames = Math.floor(pcm.length / ch);
    if (frames < 1) return;
    try {
      var ab = ctx.createBuffer(ch, frames, rate);
      for (var c = 0; c < ch; c++) {
        var f = new Float32Array(frames);
        for (var i = 0; i < frames; i++) f[i] = pcm[i * ch + c] / 32768;
        if (ab.copyToChannel) ab.copyToChannel(f, c); else ab.getChannelData(c).set(f);
      }
      var src = ctx.createBufferSource();
      src.buffer = ab;
      src.connect(S.sv.auGain);
      var now = ctx.currentTime;
      var startAt = Math.max(now + 0.04, S.sv.auNext || 0);
      if (startAt - now > 0.8) startAt = now + 0.04; // far ahead: resync to keep latency low
      src.start(startAt);
      S.sv.auNext = startAt + frames / rate;
      S.sv.auChunks++; S.sv.auBytes += len; S.sv.auLast = Date.now();
    } catch (e) { }
    paintSvStats();
  }
  function toggleSvAudio() {
    S.sv.auOn = !S.sv.auOn;
    if (S.sv.auGain) S.sv.auGain.gain.value = S.sv.auOn ? 1 : 0;
    S.sv.auNext = 0;
    if (S.sv.auOn) auResume(); else auSuspend();
    renderScreenView();
  }
  function svRevokeImg() {
    if (S.sv.imgUrl) { try { URL.revokeObjectURL(S.sv.imgUrl); } catch (e) { } S.sv.imgUrl = null; }
    var img = $('svImg');
    if (img) { try { img.removeAttribute('src'); } catch (e) { } img.hidden = true; }
  }
  function svReset(reason, extraHint) {
    var was = S.sv.state === 'active' || S.sv.state === 'pending';
    svClearTimers();
    svRevokeImg();
    S.sv.state = 'idle'; S.sv.busy = false; S.sv.frames = 0; S.sv.bytes = 0; S.sv.fps = 0;
    S.sv.frameTimes = []; S.sv.lastFrameAt = 0; S.sv.reqId = ''; S.sv.error = '';
    S.sv.auAvail = false; S.sv.auChunks = 0; S.sv.auBytes = 0; S.sv.auNext = 0; S.sv.auLast = 0;
    auSuspend();
    hideCursorRing();
    if (reason !== 'stalled') S.sv.stalled = false;
    if (was) {
      if (reason === 'offline') toast('Screen view stopped — connection lost');
      else if (reason === 'server') toast(extraHint || 'Screen view stopped');
      else if (reason === 'denied') toast(extraHint || 'Screen view declined on the PC');
      else if (reason === 'user') toast('Screen view stopped');
    }
    renderScreenView();
  }
  function svActivate(p) {
    S.sv.state = 'active'; S.sv.busy = false; S.sv.stalled = false; S.sv.error = '';
    S.sv.since = (p && p.since) || Date.now();
    S.sv.width = Number((p && p.width) || screenCaps().width) || 1280;
    S.sv.height = Number((p && p.height) || screenCaps().height) || 720;
    S.sv.fpsCap = Number((p && p.fps) || screenCaps().fps) || 4;
    S.sv.frames = 0; S.sv.bytes = 0; S.sv.fps = 0; S.sv.frameTimes = []; S.sv.lastFrameAt = Date.now();
    if (p && p.audio !== undefined) { S.sv.auAvail = p.audio === true; S.sv.auReason = p.audio_reason || ''; }
    if (p && p.audio_rate) S.sv.auRate = Number(p.audio_rate) || 48000;
    if (p && p.audio_channels) S.sv.auCh = Number(p.audio_channels) || 2;
    S.sv.auChunks = 0; S.sv.auBytes = 0; S.sv.auNext = 0; S.sv.auLast = 0;
    if (S.sv.auAvail) auResume();
    svStartTimers();
    renderScreenView();
  }
  function svStart() {
    if (S.sv.busy || S.sv.state === 'active' || S.sv.state === 'pending') return;
    var why = svWhy();
    if (why) { toast(why); renderScreenView(); return; }
    auResume(); // unlock Web Audio inside the user gesture
    S.sv.busy = true; S.sv.stalled = false; S.sv.error = ''; S.sv.state = 'starting';
    renderScreenView();
    rpc('screen.start', {}, 20000).then(function (r) {
      S.sv.busy = false;
      if (!r || r.ok === false) { S.sv.state = 'error'; S.sv.error = (r && r.hint) || 'Could not start screen view'; toast(S.sv.error); renderScreenView(); return; }
      if (r.state === 'pending') { S.sv.state = 'pending'; S.sv.reqId = String(r.id || ''); renderScreenView(); return; }
      if (r.state === 'active') { svActivate(r); toast('Screen view live — ' + pcName()); return; }
      S.sv.state = 'error'; S.sv.error = 'Unexpected answer from the PC'; renderScreenView();
    }).catch(function (e) { S.sv.busy = false; S.sv.state = 'error'; S.sv.error = errText(e); toast(S.sv.error); renderScreenView(); });
  }
  function svStop(silent) {
    if (S.sv.state !== 'active' && S.sv.state !== 'pending') return;
    if (S.sv.busy) return;
    S.sv.busy = true; renderScreenView();
    rpc('screen.stop', {}, 6000).then(function () { svReset(silent ? 'silent' : 'user'); }).catch(function () { svReset('offline'); });
  }
  function onScreenState(p) {
    if (!p) return;
    if (p.state === 'active' && (S.sv.state === 'pending' || S.sv.state === 'starting')) { svActivate(p); toast('Screen view allowed — live'); return; }
    if (p.state === 'stopped' && (S.sv.state === 'active' || S.sv.state === 'pending')) { svReset(p.reason === 'user' ? 'silent' : 'server', p.hint || 'Screen view stopped'); return; }
    if (p.state === 'denied' && (S.sv.state === 'pending' || S.sv.state === 'starting')) {
      S.sv.state = 'denied'; S.sv.busy = false; S.sv.reqId = '';
      S.sv.error = p.hint || 'The PC user declined screen view.'; toast(S.sv.error); renderScreenView();
    }
  }
  function onScreenFrame(data) {
    if (S.sv.state !== 'active' || !data) return;
    var blob = data;
    try {
      if (typeof Blob !== 'undefined' && !(data instanceof Blob)) blob = new Blob([data], { type: 'image/jpeg' });
    } catch (e) { return; }
    var url;
    try { url = URL.createObjectURL(blob); } catch (e) { return; }
    var img = $('svImg');
    if (img) { img.hidden = false; img.src = url; }
    if (S.sv.imgUrl) { try { URL.revokeObjectURL(S.sv.imgUrl); } catch (e) { } }
    S.sv.imgUrl = url;
    var now = Date.now();
    S.sv.frames++;
    S.sv.bytes += (typeof blob.size === 'number' ? blob.size : 0);
    S.sv.lastFrameAt = now;
    S.sv.frameTimes.push(now);
    while (S.sv.frameTimes.length > 1 && now - S.sv.frameTimes[0] > 2500) S.sv.frameTimes.shift();
    if (S.sv.frameTimes.length > 1) {
      var span = now - S.sv.frameTimes[0];
      S.sv.fps = span > 0 ? Math.round((S.sv.frameTimes.length - 1) * 10000 / span) / 10 : 0;
    }
    paintSvStats();
  }
  function svWatch() {
    if (S.sv.state !== 'active') return;
    if (Date.now() - S.sv.lastFrameAt >= 5000 && !S.sv.stalled) {
      S.sv.stalled = true; svClearTimers(); svRevokeImg();
      S.sv.state = 'idle'; S.sv.busy = false; S.sv.frames = 0; S.sv.fps = 0; S.sv.lastFrameAt = 0;
      toast('Screen stream stalled — stopping capture on the PC');
      rpc('screen.stop', {}, 6000).catch(function () { });
      renderScreenView();
      return;
    }
    paintSvStats();
  }
  function paintSvStats() {
    var st = $('svStats'), tag = $('svTag');
    if (!st) return;
    if (S.sv.state !== 'active') { st.hidden = true; if (tag) tag.hidden = true; return; }
    var age = Math.max(0, Date.now() - S.sv.lastFrameAt);
    var ageTxt = age < 1000 ? Math.round(age) + ' ms' : (age / 1000).toFixed(1) + ' s';
    st.hidden = false;
    var auTxt = '';
    if (S.sv.auAvail) auTxt = S.sv.auOn ? (' \u00b7 \u266a ' + (S.sv.auChunks > 0 ? 'audio' : 'audio\u2026')) : ' \u00b7 muted';
    else if (S.sv.auReason) auTxt = ' \u00b7 no audio';
    st.textContent = S.sv.fps.toFixed(1) + ' fps \u00b7 ' + S.sv.width + '\u00d7' + S.sv.height + ' \u00b7 ' + S.sv.frames + 'f \u00b7 ' + ageTxt + auTxt;
    if (tag) {
      tag.hidden = false;
      var soundTag = (S.sv.auAvail && S.sv.auOn) ? ' \u00b7 sound' : '';
      tag.textContent = S.sv.frames === 0 ? ('WAITING \u00b7 ' + S.sv.width + '\u00d7' + S.sv.height) : ('LIVE \u00b7 ' + S.sv.width + '\u00d7' + S.sv.height + ' \u00b7 ' + S.sv.fps.toFixed(1) + ' fps' + soundTag);
    }
  }
  function toggleStageFullscreen() {
    var stage = $('svStage');
    if (!stage) return;
    if (document.fullscreenElement === stage) {
      document.exitFullscreen().catch(function () { });
      return;
    }
    if (S.sv.fsMode) {
      S.sv.fsMode = false;
      stage.classList.remove('fs-mode');
      return;
    }
    if (stage.requestFullscreen) {
      stage.requestFullscreen().catch(function () {
        S.sv.fsMode = true;
        stage.classList.add('fs-mode');
      });
    } else {
      S.sv.fsMode = true;
      stage.classList.add('fs-mode');
    }
  }
  function toggleAppFullscreen() {
    if (document.fullscreenElement) { document.exitFullscreen().catch(function () { }); return; }
    if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(function () { });
  }

  function setSvMode(mode) {
    if (mode !== 'view' && mode !== 'control') return;
    if (mode === 'control' && !S.remote.active) {
      if (S.conn === 'online' && hasScope('remote') && remoteAvailable()) {
        // Convenient one-tap: start control automatically!
        remoteStart(true);
        return;
      }
      toast('Start remote control first.');
      return;
    }
    S.sv.mode = mode;
    renderRemote();
    renderScreenView();
  }

  function renderScreenView() {
    var active = S.sv.state === 'active';
    var pending = S.sv.state === 'pending' || S.sv.state === 'starting';
    var why = svWhy();
    var can = !why;
    if ($('tabLiveDot')) $('tabLiveDot').hidden = !active;
    if ($('spLiveDot')) $('spLiveDot').hidden = !active;
    if ($('sbLiveBadge')) $('sbLiveBadge').hidden = !active;
    var chip = $('svChip');
    if (chip) {
      chip.textContent = svStateWord();
      chip.className = 'chip ' + (active ? 'live' : (S.sv.state === 'error' || S.sv.state === 'denied' ? 'warn' : 'muted'));
    }
    if ($('svPlaceholder')) $('svPlaceholder').hidden = active;
    if ($('svImg')) $('svImg').hidden = !active;
    if ($('svTag')) $('svTag').hidden = !active;
    if ($('svSub')) {
      if (active) $('svSub').textContent = 'Live from ' + pcName();
      else if (S.sv.state === 'pending') $('svSub').textContent = 'Waiting for permission on ' + pcName() + '\u2026';
      else if (S.sv.state === 'starting') $('svSub').textContent = 'Connecting to ' + pcName() + '\u2026';
      else if (S.sv.state === 'denied') $('svSub').textContent = 'Declined on the PC';
      else if (S.sv.state === 'error') $('svSub').textContent = 'Could not start screen view';
      else if (!can) $('svSub').textContent = 'Screen view unavailable';
      else $('svSub').textContent = 'Off — click Show screen to start live view';
    }
    if ($('svStalled')) $('svStalled').hidden = !S.sv.stalled;
    var msg = $('svMsg');
    if (msg) {
      var mtext = '', mcls = '';
      if (pending) mtext = S.sv.state === 'pending' ? 'Allow it on the PC: a permission prompt appeared there.' : 'Contacting the PC\u2026';
      else if (S.sv.state === 'denied' || S.sv.state === 'error') { mtext = S.sv.error || 'Screen view could not start.'; mcls = 'err'; }
      else if (!can) { mtext = why; mcls = 'warn'; }
      msg.hidden = !mtext; msg.className = 'sv-msg ' + mcls; msg.textContent = mtext;
    }
    if ($('svStartBtn')) { $('svStartBtn').hidden = active || pending; $('svStartBtn').disabled = !can || S.sv.busy; }
    if ($('svStopBtn')) { $('svStopBtn').hidden = !(active || pending); $('svStopBtn').disabled = S.sv.busy; }
    var ab = $('svAudioBtn');
    if (ab) {
      ab.hidden = !active;
      ab.disabled = !active || !S.sv.auAvail;
      var aicon = ab.querySelector('use');
      if (aicon) aicon.setAttribute('href', S.sv.auOn ? '#i-volume' : '#i-volume-off');
      var albl = ab.querySelector('span');
      if (albl) albl.textContent = !S.sv.auAvail ? 'No audio' : (S.sv.auOn ? 'Sound on' : 'Sound off');
      ab.title = !S.sv.auAvail ? (S.sv.auReason || 'System audio is not available on this PC') : (S.sv.auOn ? 'Mute the PC\u2019s system audio' : 'Unmute the PC\u2019s system audio');
    }
    if ($('svStage')) $('svStage').classList.toggle('controlling', remoteCanDrive() && S.remote.inputMode === 'direct');
    if (!(active && remoteCanDrive() && S.remote.inputMode === 'direct')) hideCursorRing();
    paintSvStats();
  }

  // ---------------------------------------------------------------- Remote Control (Direct Mouse/Touch + Keyboard + Trackpad)

  var padState = { pointers: new Map(), last: null, moved: false, downAt: 0, multi: false, scrollLast: null, queued: null, raf: 0, scrollAcc: 0 };
  var directState = { dragging: false, lastMoveMs: 0, lastScrollMs: 0, scrollAcc: 0, pointers: new Map(), lastTapAt: 0, scrollLastY: null };

  function remoteCaps() { return (S.info && S.info.remote) || { available: true, backend: '', reason: '' }; }
  function remoteAvailable() { return !S.info || remoteCaps().available !== false; }
  function remoteCanDrive() { return S.conn === 'online' && hasScope('remote') && remoteAvailable() && S.remote.active && S.sv.mode === 'control'; }
  function remoteWhy() {
    if (!S.pc) return 'Pair a PC first.';
    if (S.conn !== 'online') return 'Not connected to the PC.';
    if (!hasScope('remote')) return 'Remote scope not granted on the PC.';
    if (!remoteAvailable()) return remoteCaps().reason || 'Remote control unavailable.';
    return '';
  }

  function sendInput(kind, extra) {
    if (!remoteCanDrive()) return;
    var params = { kind: kind };
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) params[k] = extra[k];
    S.remote.sent++;
    rpc('input.event', params, 4000).then(function (r) {
      if (!r || r.ok !== false) return;
      if (r.error === 'conflict') remoteEnded('ended');
      else if (r.error === 'helper_died') remoteEnded('helper_died');
    }).catch(function (e) {
      if (!e) return;
      if (e.code === 'offline') remoteEnded('offline');
      else if (e.code === 'conflict') remoteEnded('ended');
      else if (e.code === 'helper_died') remoteEnded('helper_died');
    });
  }

  function remoteStart(switchMode) {
    if (S.remote.busy || S.remote.active) return;
    var why = remoteWhy();
    if (why) { toast(why); return; }
    S.remote.busy = true; renderRemote();
    rpc('remote.start', {}, 10000).then(function (r) {
      S.remote.busy = false;
      if (!r || r.ok === false) { S.remote.lastError = (r && r.hint) || 'Could not start remote control'; toast(S.remote.lastError); renderRemote(); return; }
      S.remote.active = true; S.remote.backend = r.backend || ''; S.remote.since = Date.now(); S.remote.mods = [];
      S.remote.lastError = ''; S.remote.lastEnded = '';
      if (switchMode !== false) S.sv.mode = 'control';
      toast('Remote control active — click or type directly on screen');
      renderRemote(); renderScreenView();
    }).catch(function (e) { S.remote.busy = false; S.remote.lastError = errText(e); toast(S.remote.lastError); renderRemote(); });
  }

  function remoteStop() {
    if (!S.remote.active || S.remote.busy) return;
    S.remote.busy = true; renderRemote();
    rpc('remote.stop', {}, 6000).then(function () { remoteEnded('user'); }).catch(function () { remoteEnded('offline'); });
  }

  function remoteEnded(reason, hint) {
    var was = S.remote.active;
    S.remote.active = false; S.remote.busy = false; S.remote.mods = [];
    S.sv.mode = 'view';
    if (was) {
      S.remote.lastEnded = reason === 'user' ? '' : (hint || ('Stopped (' + reason + ')'));
      if (reason !== 'user') toast(S.remote.lastEnded);
      else toast('Remote control stopped');
    }
    renderRemote(); renderScreenView();
  }

  function renderRemote() {
    var why = remoteWhy();
    var can = !why;
    var drive = remoteCanDrive();
    if ($('remoteUnavailable')) $('remoteUnavailable').hidden = remoteAvailable();
    if ($('remoteWhy')) $('remoteWhy').textContent = remoteCaps().reason || '';
    var rc = $('remoteChip');
    if (rc) {
      rc.textContent = S.remote.active ? (drive ? 'Controlling' : 'Ready (view only)') : 'Control idle';
      rc.className = 'chip ' + (drive ? 'live' : (S.remote.active ? 'warn' : 'muted'));
    }
    if ($('remoteStartBtn')) { $('remoteStartBtn').hidden = S.remote.active; $('remoteStartBtn').disabled = !can || S.remote.busy; }
    if ($('remoteStopBtn')) { $('remoteStopBtn').hidden = !S.remote.active; $('remoteStopBtn').disabled = S.remote.busy; }
    if ($('remoteStatus')) {
      var msg = S.remote.lastError || S.remote.lastEnded || '';
      $('remoteStatus').hidden = !msg;
      $('remoteStatus').textContent = msg;
    }
    $$('#svMode button').forEach(function (b) {
      var on = b.dataset.svmode === S.sv.mode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    $$('#inputStyleSeg button').forEach(function (b) { b.classList.toggle('on', b.dataset.inpmode === S.remote.inputMode); });
    if ($('trackpadWrap')) $('trackpadWrap').hidden = S.remote.inputMode !== 'trackpad';
    if ($('trackpad')) $('trackpad').classList.toggle('active', drive);
    if ($('tpLabel')) $('tpLabel').textContent = drive ? 'Drag to move \u00b7 tap to click \u00b7 2-finger scroll' : (S.remote.active ? 'Switch to Control mode' : 'Start remote control to use the trackpad');
    if ($('svModeNote')) {
      $('svModeNote').textContent = drive
        ? (S.remote.inputMode === 'direct' ? 'Direct control active — click, drag, scroll, or focus the screen to type with your keyboard.' : 'Trackpad control active — drag to move, tap to click, two fingers to scroll.')
        : 'View only — click Control (or Start control) to click, drag, scroll and type on the PC.';
    }
    $$('[data-remote-click],[data-remote-dblclick],[data-remote-key],[data-remote-mod],[data-remote-combo]').forEach(function (b) { b.disabled = !drive; });
    $$('[data-remote-mod]').forEach(function (b) { b.classList.toggle('on', S.remote.mods.indexOf(b.dataset.remoteMod) >= 0); });
    if ($('remoteText')) $('remoteText').disabled = !drive;
    if ($('remotePasteBtn')) $('remotePasteBtn').disabled = !drive;
    if ($('svStage')) $('svStage').classList.toggle('controlling', drive && S.remote.inputMode === 'direct');
  }

  // Computes normalized (0..1) coordinates inside the rendered <img> box (accounting for object-fit: contain).
  function normCoordsFromEvent(ev) {
    var img = $('svImg');
    if (!img || img.hidden) return null;
    var r = img.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    var nw = img.naturalWidth || S.sv.width || 16;
    var nh = img.naturalHeight || S.sv.height || 9;
    var natRatio = nw / nh;
    var boxRatio = r.width / r.height;
    var rw, rh, ox, oy;
    if (boxRatio > natRatio) {
      rh = r.height; rw = rh * natRatio; ox = r.left + (r.width - rw) / 2; oy = r.top;
    } else {
      rw = r.width; rh = rw / natRatio; ox = r.left; oy = r.top + (r.height - rh) / 2;
    }
    var x = (ev.clientX - ox) / rw;
    var y = (ev.clientY - oy) / rh;
    return {
      x: Math.max(0, Math.min(1, x)),
      y: Math.max(0, Math.min(1, y)),
      clientX: ev.clientX,
      clientY: ev.clientY,
      inside: x >= 0 && x <= 1 && y >= 0 && y <= 1
    };
  }

  // Cursor feedback on the phone. The PC cursor is also composited into every
  // captured frame, but at 4 fps that lags; this marker follows the finger or
  // mouse instantly while direct control is active (held = stays at the last
  // position, pulse = a click/tap).
  function showCursorRing(clientX, clientY, pulse) {
    var stage = $('svStage'), ring = $('cursorRing');
    if (!stage || !ring) return;
    var sr = stage.getBoundingClientRect();
    ring.hidden = false;
    ring.style.left = (clientX - sr.left) + 'px';
    ring.style.top = (clientY - sr.top) + 'px';
    ring.classList.add('held');
    if (pulse === false) { ring.classList.remove('pulse'); return; }
    ring.classList.remove('pulse');
    void ring.offsetWidth;
    ring.classList.add('pulse');
  }
  function showCursorPulse(clientX, clientY) { showCursorRing(clientX, clientY, true); }
  function hideCursorRing() {
    var ring = $('cursorRing');
    if (ring) { ring.hidden = true; ring.classList.remove('pulse'); ring.classList.remove('held'); }
  }

  function buttonName(b) { return b === 2 ? 'right' : (b === 1 ? 'middle' : 'left'); }

  function bindDirectScreenControl() {
    var stage = $('svStage');
    if (!stage) return;

    stage.addEventListener('contextmenu', function (ev) {
      if (remoteCanDrive() && S.remote.inputMode === 'direct') ev.preventDefault();
    });

    stage.addEventListener('pointerdown', function (ev) {
      if (!remoteCanDrive() || S.remote.inputMode !== 'direct' || S.sv.state !== 'active') return;
      if (ev.target && ev.target.closest && ev.target.closest('.fs-hud')) return;
      stage.focus({ preventScroll: true });
      directState.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (directState.pointers.size >= 2) {
        directState.dragging = false;
        directState.scrollLastY = ev.clientY;
        return;
      }
      var c = normCoordsFromEvent(ev);
      if (!c) return;
      showCursorPulse(c.clientX, c.clientY);
      try { stage.setPointerCapture(ev.pointerId); } catch (e) { }
      sendInput('move_abs', { x: c.x, y: c.y });
      if (ev.pointerType === 'mouse') {
        directState.dragging = true;
        sendInput('down', { button: buttonName(ev.button) });
      } else {
        directState.dragging = false;
        directState.downAt = Date.now();
        directState.downPt = { x: ev.clientX, y: ev.clientY };
        directState.moved = false;
      }
    });

    stage.addEventListener('pointermove', function (ev) {
      if (!remoteCanDrive() || S.remote.inputMode !== 'direct' || S.sv.state !== 'active') return;
      if (directState.pointers.size >= 2 && ev.pointerType === 'touch') {
        var dy = (directState.scrollLastY !== null ? directState.scrollLastY - ev.clientY : 0);
        directState.scrollLastY = ev.clientY;
        directState.scrollAcc += dy / 22;
        var notches = directState.scrollAcc > 0 ? Math.floor(directState.scrollAcc) : Math.ceil(directState.scrollAcc);
        if (notches !== 0) { directState.scrollAcc -= notches; sendInput('scroll', { dy: -notches }); }
        return;
      }
      if (ev.pointerType === 'touch' && !directState.pointers.has(ev.pointerId)) return;
      if (ev.pointerType === 'touch' && directState.downPt) {
        if (Math.hypot(ev.clientX - directState.downPt.x, ev.clientY - directState.downPt.y) > 8) directState.moved = true;
      }
      showCursorRing(ev.clientX, ev.clientY, false);
      var now = Date.now();
      if (now - directState.lastMoveMs < 24) return;
      var c = normCoordsFromEvent(ev);
      if (!c) return;
      directState.lastMoveMs = now;
      sendInput('move_abs', { x: c.x, y: c.y });
    });

    function onUp(ev) {
      if (!directState.pointers.has(ev.pointerId)) return;
      directState.pointers.delete(ev.pointerId);
      if (directState.pointers.size === 0) directState.scrollLastY = null;
      if (!remoteCanDrive() || S.remote.inputMode !== 'direct') return;
      if (ev.pointerType === 'mouse' && directState.dragging) {
        directState.dragging = false;
        sendInput('up', { button: buttonName(ev.button) });
      } else if (ev.pointerType === 'touch' && !directState.moved) {
        var now = Date.now();
        if (now - directState.lastTapAt < 320) {
          directState.lastTapAt = 0;
          sendInput('dblclick', { button: 'left' });
        } else {
          directState.lastTapAt = now;
          sendInput('click', { button: 'left' });
        }
      }
    }
    stage.addEventListener('pointerup', onUp);
    stage.addEventListener('pointercancel', onUp);

    stage.addEventListener('dblclick', function (ev) {
      if (!remoteCanDrive() || S.remote.inputMode !== 'direct' || S.sv.state !== 'active') return;
      if (ev.target && ev.target.closest && ev.target.closest('.fs-hud')) return;
      var c = normCoordsFromEvent(ev);
      if (!c) return;
      sendInput('move_abs', { x: c.x, y: c.y });
      sendInput('dblclick', { button: 'left' });
    });

    stage.addEventListener('wheel', function (ev) {
      if (!remoteCanDrive() || S.remote.inputMode !== 'direct' || S.sv.state !== 'active') return;
      ev.preventDefault();
      var step = ev.deltaY < 0 ? 2 : -2;
      var now = Date.now();
      if (now - directState.lastScrollMs < 40) return;
      directState.lastScrollMs = now;
      sendInput('scroll', { dy: step });
    }, { passive: false });

    // Real desktop keyboard forwarding while stage is focused
    stage.addEventListener('keydown', function (ev) {
      if (!remoteCanDrive() || S.sv.state !== 'active') return;
      if (ev.key === 'Control' || ev.key === 'Shift' || ev.key === 'Alt' || ev.key === 'Meta') return;
      var vk = evToVk(ev);
      if (!vk) return;
      ev.preventDefault();
      ev.stopPropagation();
      var mods = [];
      if (ev.ctrlKey) mods.push('ctrl');
      if (ev.altKey) mods.push('alt');
      if (ev.shiftKey) mods.push('shift');
      if (ev.metaKey) mods.push('win');
      sendInput('key', { vk: vk, mods: mods });
    });
  }

  function evToVk(ev) {
    var k = ev.key;
    if (k === 'Enter') return 13;
    if (k === 'Escape') return 27;
    if (k === 'Tab') return 9;
    if (k === 'Backspace') return 8;
    if (k === 'Delete') return 46;
    if (k === ' ') return 32;
    if (k === 'ArrowLeft') return 37;
    if (k === 'ArrowUp') return 38;
    if (k === 'ArrowRight') return 39;
    if (k === 'ArrowDown') return 40;
    if (k === 'Home') return 36;
    if (k === 'End') return 35;
    if (k === 'PageUp') return 33;
    if (k === 'PageDown') return 34;
    if (k === 'Insert') return 45;
    if (/^F([1-9]|1[0-2])$/.test(k)) return 111 + parseInt(k.slice(1), 10);
    if (ev.keyCode >= 48 && ev.keyCode <= 90) return ev.keyCode;
    if (ev.keyCode >= 186 && ev.keyCode <= 222) return ev.keyCode;
    return 0;
  }

  function bindTrackpad() {
    var pad = $('trackpad');
    if (!pad) return;
    function flushMove() {
      padState.raf = 0;
      if (!padState.queued) return;
      var q = padState.queued; padState.queued = null;
      if (q.dx || q.dy) sendInput('move', { dx: q.dx, dy: q.dy });
    }
    pad.addEventListener('pointerdown', function (ev) {
      if (!remoteCanDrive()) return;
      ev.preventDefault();
      try { pad.setPointerCapture(ev.pointerId); } catch (e) { }
      padState.pointers.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
      if (padState.pointers.size >= 2) { padState.multi = true; padState.scrollLast = ev.clientY; return; }
      padState.multi = false; padState.moved = false; padState.downAt = Date.now();
      padState.last = { x: ev.clientX, y: ev.clientY };
    });
    pad.addEventListener('pointermove', function (ev) {
      if (!remoteCanDrive() || !padState.pointers.has(ev.pointerId)) return;
      ev.preventDefault();
      if (padState.multi) {
        var sdy = padState.scrollLast !== null ? padState.scrollLast - ev.clientY : 0;
        padState.scrollLast = ev.clientY;
        padState.scrollAcc += sdy / 18;
        var n = padState.scrollAcc > 0 ? Math.floor(padState.scrollAcc) : Math.ceil(padState.scrollAcc);
        if (n !== 0) { padState.scrollAcc -= n; sendInput('scroll', { dy: -n }); }
        return;
      }
      if (!padState.last) return;
      var dx = Math.round((ev.clientX - padState.last.x) * 1.6);
      var dy = Math.round((ev.clientY - padState.last.y) * 1.6);
      padState.last = { x: ev.clientX, y: ev.clientY };
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) padState.moved = true;
      if (!dx && !dy) return;
      padState.queued = padState.queued ? { dx: padState.queued.dx + dx, dy: padState.queued.dy + dy } : { dx: dx, dy: dy };
      if (!padState.raf) padState.raf = requestAnimationFrame(flushMove);
    });
    function end(ev) {
      if (!padState.pointers.has(ev.pointerId)) return;
      padState.pointers.delete(ev.pointerId);
      if (padState.pointers.size === 0) {
        if (!padState.multi && !padState.moved && Date.now() - padState.downAt < 300) sendInput('click', { button: 'left' });
        padState.multi = false; padState.last = null; padState.scrollLast = null;
      }
    }
    pad.addEventListener('pointerup', end);
    pad.addEventListener('pointercancel', end);
  }

  function pasteOnPc() {
    var inp = $('remoteText');
    if (!inp || !remoteCanDrive()) return;
    var text = inp.value;
    if (!text) return;
    rpc('clipboard.paste', { text: text }, 6000).then(function (r) {
      if (!r || r.ok === false) { toast((r && r.hint) || 'Paste failed'); return; }
      inp.value = '';
      toast('Pasted on PC');
    }).catch(function (e) { toast(errText(e)); });
  }

  // ---------------------------------------------------------------- Pairing & WebSocket

  function renderPair() {
    var paired = !!S.pc;
    if ($('pairCurrent')) $('pairCurrent').hidden = !paired;
    if ($('pairOnboard')) $('pairOnboard').hidden = paired;
    if ($('pairAnotherWrap')) $('pairAnotherWrap').hidden = !paired;
    if ($('pairBack')) $('pairBack').hidden = !paired;
    if ($('pairChip')) $('pairChip').textContent = paired ? 'PAIRED' : 'PAIR';
    if (paired) {
      if ($('pcName')) $('pcName').textContent = pcName();
      if ($('pcAddr')) $('pcAddr').textContent = S.pc.host + ':' + S.pc.port;
      if ($('pcFp')) $('pcFp').textContent = 'Key ' + fpGroups(S.pc.pcPub);
      if ($('pcStateTag')) $('pcStateTag').textContent = S.conn === 'online' ? 'ONLINE' : connWord().toUpperCase();
      if ($('pcScopes')) {
        $('pcScopes').innerHTML = KNOWN_SCOPES.map(function (s) {
          var on = hasScope(s);
          return '<span class="scope-chip' + (on ? '' : ' off') + '">' + esc(s.replace('_', ' ')) + '</span>';
        }).join('');
      }
    }
    var ps = $('pairStatus');
    if (ps) {
      if (S.pairSent) {
        ps.hidden = false; ps.className = 'pairstatus';
        ps.textContent = 'Waiting for approval on the PC\u2026 click Allow this device there.';
      } else if (S.pairConnecting && S.pendingPair) {
        ps.hidden = false; ps.className = 'pairstatus';
        ps.textContent = 'Connecting to ' + (S.pendingPair.scheme === 'wss' ? 'wss' : 'ws') + '://' + S.pendingPair.host + ':' + (S.pendingPair.port || 47802) + '\u2026';
      } else if (S.pairFailed) {
        ps.hidden = false; ps.className = 'pairstatus err';
        ps.textContent = errText(S.pairFailed);
      } else if (!paired && S.ping && S.ping.pairing_open === false) {
        ps.hidden = false; ps.className = 'pairstatus';
        ps.textContent = 'Pairing window is currently closed on ' + pcName() + '. Click “Pair a device” on the PC first.';
      } else {
        ps.hidden = true;
      }
    }
    var busyPair = !!(S.pairSent || S.pairConnecting);
    ['btnPair', 'btnPair2'].forEach(function (bid) {
      var bp = $(bid);
      if (!bp) return;
      bp.disabled = busyPair;
      bp.innerHTML = busyPair
        ? '<svg class="ic"><use href="#i-clock"/></svg> ' + (S.pairSent ? 'Waiting for PC approval\u2026' : 'Connecting\u2026')
        : '<svg class="ic"><use href="#i-key"/></svg> Pair with code';
    });
    renderBanner();
  }

  function clearWsConnectTimer() {
    if (S.wsConnectTimer) { clearTimeout(S.wsConnectTimer); S.wsConnectTimer = null; }
  }
  function clearReconnect() { if (S.reconnectTimer) { clearTimeout(S.reconnectTimer); S.reconnectTimer = null; } }
  function scheduleReconnect(delay) {
    clearReconnect();
    if (!S.pc) return;
    S.reconnectTimer = setTimeout(connect, delay);
  }
  function failAllPending(err) {
    S.pending.forEach(function (p) { clearTimeout(p.timer); p.rej(err); });
    S.pending.clear();
  }
  // Explains a failed pairing socket in terms the user can act on. The page
  // itself was served by the PC over HTTP, so when /api/ping says the PC is
  // there, the remaining cause is the WS port: Trusted LAN off, firewall rules
  // missing, or a Public network profile (which blocks the private-only rule).
  function pairFailHint(target, reason) {
    if (reason) return reason;
    var host = (target && target.host) || '';
    var port = (target && target.port) || 47802;
    if (target && target.scheme === 'wss' && location.protocol === 'https:') {
      return 'Could not open wss://' + host + ':' + port + '. This browser loaded the HTTPS page but rejected YConnect\'s certificate for the secure socket. Install ' + location.origin + '/yconnect-ca.cer on this device, or open the pairing link over http://' + host + ':' + (parseInt(S.ping && S.ping.ui_port, 10) || 47880) + '/ so it can set the certificate up for you.';
    }
    if (target && target.scheme === 'wss') {
      if (httpsReady() && isWindowsDesktop()) {
        return 'Could not open wss://' + host + ':' + port + ' — this PC does not trust YConnect\'s certificate yet. Open the downloaded YConnect-Connect.cmd (or click Install certificate in the banner above); it installs the certificate and reopens this link over HTTPS automatically.';
      }
      var caUrl = (S.ping && S.ping.ca_url) ? location.origin + S.ping.ca_url : 'the YConnect certificate';
      return 'Could not open wss://' + host + ':' + port + ' — this browser does not trust YConnect\'s certificate yet. Install ' + caUrl + ' on this device, then open this link again.';
    }
    if (S.ping && S.ping.trusted_lan === false) {
      return 'Trusted LAN mode is OFF on the PC, so plain WebSocket port ' + port + ' is closed. On the PC open YConnect → Settings → Trusted LAN mode, turn it on, then try again.';
    }
    return 'Could not reach ws://' + host + ':' + port + '. This page loaded from the PC, so the network path works — port ' + port + ' is being blocked. On the PC open YConnect → Settings → Connection health → Fix connection (adds the Windows Firewall rules and sets the network profile to Private), then try again.';
  }
  // Some browsers (Chrome and Firefox on Windows have been seen doing this)
  // finish the plain ws:// handshake but never deliver a single frame, so the
  // socket stays "open" and silent. Retry once over the PC's TLS gateway
  // (wss://…:47800) before giving up: TLS WebSocket frames arrive normally.
  function tryWssFallback(tgt) {
    if (!tgt || tgt.scheme === 'wss' || tgt._wssTried) return false;
    var wp = parseInt(S.ping && S.ping.wss_port, 10) || 47800;
    if (S.ping && S.ping.wss_up === false) return false;
    // Plain ws:// stalled and the browser has to fall back to wss://: on a
    // Windows PC without the certificate this is where the one-click installer
    // is needed, so fetch it now (no-op on other devices / when already tried).
    if (S.pendingPair && S.startLinkHash) autoDownloadHelper();
    S.pendingPair = {
      host: tgt.host, port: wp, code: tgt.code || '', token: tgt.token || '',
      pub: tgt.pub || '', fromLink: tgt.fromLink, scheme: 'wss', _wssTried: true
    };
    S.pairConnecting = false; S.pairSent = false; S.pairFailed = null;
    connect();
    return true;
  }
  function pairSilentHint(tgt) {
    var host = (tgt && tgt.host) || '';
    var port = (tgt && tgt.port) || 47802;
    if (tgt && tgt.scheme === 'wss') {
      return 'Connected to wss://' + host + ':' + port + ', but did not receive a pairing challenge. If the browser warned about the PC\'s certificate, open https://' + host + ':' + port + ' once, click Advanced → Proceed, then try again — or open this link in Microsoft Edge.';
    }
    return 'Connected to ws://' + host + ':' + port + ', but the browser never received any data from the PC. Chrome and Firefox on Windows can stall plain ws:// connections like this. Open this same link in Microsoft Edge instead, or pair from your phone.';
  }
  function failPairConnect(target, reason, socketFailed) {
    clearWsConnectTimer();
    // https:// page whose wss:// socket never opened: the browser accepted the
    // page (or the user clicked through a warning) but rejects the certificate
    // for the secure socket. Go back to the plain-HTTP link with the same
    // pairing fragment, flagged so it stays there and offers the certificate
    // installer instead of bouncing to https:// again.
    if (socketFailed && location.protocol === 'https:' && target && target.scheme === 'wss' && S.startLinkHash) {
      dropSocket();
      location.replace(httpOriginWithHash());
      return;
    }
    var host = (target && target.host) || '';
    var port = (target && target.port) || 47802;
    S.pairConnecting = false;
    S.pairSent = false;
    S.pendingPair = null;
    S.pairFailed = {
      code: 'offline',
      hint: pairFailHint(target, reason)
    };
    setConn('offline');
    renderPair();
    toast('Cannot reach PC on port ' + port);
    // Refresh the HTTP probe so the banner reflects the PC's current state.
    fetch('/api/ping').then(function (r) { return r.json(); }).then(function (j) {
      S.ping = j;
      renderBanner();
      if (S.pairFailed) renderPair();
    }).catch(function () { });
  }
  function connect() {
    clearReconnect();
    clearWsConnectTimer();
    dropSocket();
    var target = S.pendingPair || S.pc;
    if (!target || !target.host) { setConn('offline'); return; }
    var port = target.port || 47802;
    var isPair = !!S.pendingPair;
    // An https:// page may only open wss:// (anything else is blocked as mixed
    // content), and the certificate is valid for the name the page was loaded
    // from, so always dial that host on the TLS gateway port.
    var securePage = location.protocol === 'https:';
    var dialHost = target.host;
    if (securePage) {
      dialHost = location.hostname || target.host;
      // Pairing links carry the plain ws port; on https the control socket is
      // always the TLS gateway (wss_port from /api/ping, else 47800).
      port = parseInt(S.ping && S.ping.wss_port, 10) || 47800;
      if (isPair) { target.scheme = 'wss'; target.host = dialHost; target.port = port; }
      else {
        // Keep the saved device target on the TLS gateway too, so a reload on
        // the https origin reconnects over wss:// without waiting for /api/ping.
        var changedTarget = (target.scheme !== 'wss' || target.host !== dialHost || target.port !== port);
        target.scheme = 'wss'; target.host = dialHost; target.port = port;
        if (changedTarget) savePc();
      }
    }
    if (isPair) {
      S.pairConnecting = true;
      S.pairFailed = null;
      S.pairSent = false;
    }
    setConn(isPair ? 'pairing' : 'connecting');
    if (isPair) renderPair();
    var gen = ++S.wsGen;
    var scheme = (securePage || target.scheme === 'wss') ? 'wss' : 'ws';
    var url = scheme + '://' + dialHost + ':' + port;
    S.wsScheme = scheme;
    var ws;
    try { ws = new WebSocket(url); } catch (e) {
      if (isPair) { failPairConnect(target, 'WebSocket failed to open (' + errText(e) + ').'); return; }
      setConn('offline'); scheduleReconnect(S.backoff); return;
    }
    ws.binaryType = 'arraybuffer';
    S.ws = ws;
    if (isPair) {
      S.wsConnectTimer = setTimeout(function () {
        if (gen !== S.wsGen || S.wsOpen) return;
        dropSocket();
        failPairConnect(target, 'Timed out connecting to ' + scheme + '://' + dialHost + ':' + port + '. Windows Firewall may be blocking port ' + port + ', or the PC network profile is set to Public.', true);
      }, 6000);
    }
    ws.onopen = function () {
      if (gen !== S.wsGen) return;
      S.wsOpen = true;
      if (isPair) {
        clearWsConnectTimer();
        // Wait briefly for hello.challenge so a stalled WS never hangs silently.
        S.wsConnectTimer = setTimeout(function () {
          if (gen !== S.wsGen || S.pairSent) return;
          var tgt = S.pendingPair;
          dropSocket();
          if (tryWssFallback(tgt)) return;
          failPairConnect(tgt, pairSilentHint(tgt));
        }, 2500);
      }
    };
    ws.onmessage = function (ev) { if (gen === S.wsGen) onMessage(ev); };
    ws.onclose = function () { if (gen === S.wsGen) onSocketClosed(gen); };
    ws.onerror = function () {
      if (gen !== S.wsGen) return;
      if (S.pendingPair && !S.wsOpen) {
        var tgt = S.pendingPair;
        dropSocket();
        failPairConnect(tgt, undefined, true);
      }
    };
  }
  function dropSocket() {
    clearWsConnectTimer();
    S.wsGen++;
    if (S.ws) {
      try { S.ws.onopen = null; S.ws.onmessage = null; S.ws.onclose = null; S.ws.onerror = null; } catch (e) { }
      try { S.ws.close(); } catch (e) { }
      S.ws = null; S.wsOpen = false;
    }
  }
  function onSocketClosed(gen) {
    if (gen !== S.wsGen) return;
    clearWsConnectTimer();
    S.ws = null; S.wsOpen = false;
    failAllPending({ code: 'offline', hint: 'Connection closed' });
    svReset('offline');
    remoteEnded('offline');
    if (S.pendingPair) {
      var wasSent = S.pairSent;
      var tgt = S.pendingPair;
      failPairConnect(tgt, wasSent ? 'PC closed the pairing connection before approval (window may have expired or been cancelled).' : undefined, !wasSent);
      return;
    }
    if (S.pc && !S.authFailed) {
      setConn('offline');
      var d = S.backoff;
      S.backoff = Math.min(10000, S.backoff * 2);
      scheduleReconnect(d);
    } else setConn('offline');
  }
  function rpc(method, params, timeoutMs) {
    return new Promise(function (res, rej) {
      if (!S.ws || !S.wsOpen) { rej({ code: 'offline', hint: 'Not connected' }); return; }
      var id = String(S.nextId++);
      var timer = setTimeout(function () {
        if (S.pending.has(id)) { S.pending.delete(id); rej({ code: 'timeout', hint: method + ' timed out' }); }
      }, timeoutMs || 12000);
      S.pending.set(id, { res: res, rej: rej, timer: timer });
      try { S.ws.send(JSON.stringify({ id: id, method: method, params: params || {} })); }
      catch (e) { clearTimeout(timer); S.pending.delete(id); rej({ code: 'offline', hint: 'Send failed' }); }
    });
  }
  // Binary WS messages are either a JPEG frame (starts 0xFF 0xD8) or a system
  // audio chunk prefixed with the 4-byte "YCAU" magic.
  function onBinary(data) {
    if (!data) return;
    if (typeof data === 'string') return;
    if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) {
      if (data.byteLength >= 4) {
        var h = new Uint8Array(data, 0, 4);
        if (h[0] === 0x59 && h[1] === 0x43 && h[2] === 0x41 && h[3] === 0x55) { onAudioChunk(data); return; }
      }
      onScreenFrame(data);
      return;
    }
    // Blob (older browsers / tests): audio chunks arrive as ArrayBuffer only.
    onScreenFrame(data);
  }
  function onMessage(ev) {
    if (typeof ev.data !== 'string') { onBinary(ev.data); return; }
    var m;
    try { m = JSON.parse(ev.data); } catch (e) { return; }
    if (!m || typeof m !== 'object') return;
    if (m.method === 'hello.challenge') { onChallenge(m.params || {}); return; }
    if (m.id !== undefined && m.id !== null && S.pending.has(String(m.id))) {
      var p = S.pending.get(String(m.id));
      S.pending.delete(String(m.id));
      clearTimeout(p.timer);
      if (m.error) p.rej({ code: m.error.code || 'error', hint: m.error.hint || 'Request failed' });
      else p.res(m.result === undefined ? null : m.result);
      return;
    }
    if (m.method) emit(m.method, m.params || {});
  }
  function onChallenge(p) {
    var nonce = String(p.nonce || '');
    if (!nonce) return;
    clearWsConnectTimer();
    S.pairingOpen = p.pairing_open === true;
    if (S.pendingPair) {
      if (p.pairing_open === false) {
        var tgt = S.pendingPair;
        dropSocket();
        failPairConnect(tgt, 'No pairing window is open on the PC. Click “Pair a device” on the PC first, then try again.');
        return;
      }
      doPair(nonce);
      return;
    }
    if (S.pc) { doAuth(nonce); return; }
    dropSocket();
  }
  function doAuth(nonce) {
    setConn('auth');
    var sig;
    try { sig = signHex(nonce); }
    catch (e) { S.authFailed = { code: 'internal', hint: 'Signing failed' }; setConn('denied'); return; }
    rpc('auth.response', { device: S.pc.deviceId, sig: sig }).then(function (r) {
      r = r || {};
      S.pc.token = String(r.http_token || S.pc.token || '');
      if (Array.isArray(r.scopes)) S.pc.scopes = r.scopes;
      S.authFailed = null; S.backoff = 1000; savePc();
      onOnline();
    }).catch(function (e) {
      if (e && (e.code === 'auth_failed' || e.code === 'token_expired')) { S.authFailed = e; setConn('denied'); }
    });
  }
  function doPair(nonce) {
    var pp = S.pendingPair;
    if (!pp) return;
    S.pairConnecting = false;
    var sig = signHex(nonce);
    S.pairSent = true; S.pairFailed = null; renderPair();
    rpc('pair.begin', {
      token: pp.token || '', code: pp.code || '',
      phone_pub: S.id.pubHex, name: phoneName(), platform: 'browser', sig: sig
    }, 185000).then(function (r) {
      S.pairSent = false; S.pendingPair = null;
      if (!r || !r.pc_pub || !r.device_id) throw new Error('Invalid pairing reply');
      var pcPub = String(r.pc_pub).toLowerCase();
      if (pp.pub && String(pp.pub).toLowerCase() !== pcPub) {
        throw new Error('PC key mismatch — aborting pairing');
      }
      var tok = String(r.token || pp.token || '');
      var transcript = 'yconnect-pair-v1|' + tok + '|' + pcPub + '|' + S.id.pubHex.toLowerCase() + '|' + String(pp.code || '');
      var verified = false;
      try {
        verified = nacl.sign.detached.verify(utf8Bytes(transcript), hexToBytes(r.transcript_sig), hexToBytes(pcPub));
      } catch (e) { verified = false; }
      if (!verified) throw new Error('Pairing transcript signature invalid');
      S.pc = { host: pp.host, port: pp.port || 47802, scheme: pp.scheme === 'wss' ? 'wss' : 'ws', pcPub: pcPub, name: pcName(), deviceId: r.device_id, token: r.http_token || '', scopes: r.scopes || ['files'] };
      S.authFailed = null; S.secure.failed = false; savePc();
      toast('Paired with ' + pcName());
      connect();
      showScreen('files');
      setFilesTab('explorer');
    }).catch(function (e) {
      S.pairConnecting = false; S.pairSent = false; S.pairFailed = e; S.pendingPair = null;
      dropSocket();
      setConn(S.pc ? 'offline' : 'offline');
      renderPair();
      toast(errText(e));
    });
  }
  function forgetPc() {
    clearReconnect(); dropSocket();
    S.pc = null; S.info = null; S.files = []; S.active = []; S.exp.entries = []; S.exp.path = '';
    savePc(); setConn('offline'); showScreen('pair');
  }

  function onOnline() {
    setConn('online');
    refreshInfo();
    refreshTransfers();
    measurePing();
    if (S.screen === 'pair') { showScreen('files'); setFilesTab('explorer'); }
    else if (S.screen === 'files' && S.filesTab === 'explorer') loadDir(S.exp.path);
    renderAll();
  }
  function refreshInfo() {
    rpc('system.info', {}).then(function (r) {
      if (!r) return;
      S.info = r;
      if (r.name && S.pc) { S.pc.name = r.name; savePc(); }
      if (Array.isArray(r.scopes) && S.pc) { S.pc.scopes = r.scopes; savePc(); }
      if (r.dest_name) S.exp.rootName = String(r.dest_name);
      renderAll();
    }).catch(function () { });
  }
  function refreshTransfers() {
    rpc('transfer.list', {}).then(function (r) {
      if (!r) return;
      S.files = Array.isArray(r.files) ? r.files : [];
      S.active = Array.isArray(r.active) ? r.active : [];
      renderFiles(); renderHome();
    }).catch(function () { });
  }
  function measurePing() {
    var t0 = performance.now();
    rpc('system.hello', {}).then(function () {
      S.latency = Math.max(1, Math.round(performance.now() - t0));
      setConn(S.conn);
    }).catch(function () { });
  }

  // ---------------------------------------------------------------- Chunked Drag-and-Drop Uploads (supports folders + target subfolder!)

  function manifestMatches(plan, entries) {
    if (!plan || !Array.isArray(plan.files) || plan.files.length !== entries.length) return false;
    for (var i = 0; i < entries.length; i++) {
      var a = plan.files[i], b = entries[i];
      if (!a || (a.source || a.path) !== b.path || Number(a.size) !== Number(b.size)) return false;
    }
    return true;
  }
  function recomputeItemDone(item) {
    item.done = item.files.reduce(function (a, f) { return a + (f.skipped ? 0 : (f.done ? f.size : f.received)); }, 0);
  }
  async function waitWhilePaused(item) {
    while (item.paused && !item.cancelled) await sleep(200);
  }
  function noteProgress(item, delta) {
    var now = Date.now();
    if (!item.lastTick) { item.lastTick = now; item.lastBytes = item.done - delta; }
    var span = (now - item.lastTick) / 1000;
    if (span >= 0.4) {
      item.rate = (item.done - item.lastBytes) / span;
      item.lastTick = now; item.lastBytes = item.done;
    }
    scheduleRender();
  }
  function parseApi(res) {
    return res.text().then(function (txt) {
      var j = null;
      try { j = txt ? JSON.parse(txt) : {}; } catch (e) { j = { ok: false, error: 'bad_json', hint: txt }; }
      if (!res.ok || (j && j.ok === false)) {
        var err = new Error((j && j.hint) || res.statusText || 'Upload failed');
        err.code = (j && j.error) || String(res.status);
        err.hint = err.message;
        throw err;
      }
      return j;
    });
  }
  function uploadChunk(tid, idx, buf, digestHex) {
    return fetch('/api/upload/' + encodeURIComponent(tid) + '/' + idx, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + S.pc.token, 'X-Chunk-Sha256': digestHex, 'Content-Type': 'application/octet-stream' },
      body: buf
    }).then(parseApi);
  }
  function completeFile(tid, idx, rootHex) {
    return fetch('/api/upload/' + encodeURIComponent(tid) + '/complete', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + S.pc.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ idx: idx, root: rootHex })
    }).then(parseApi);
  }

  async function runUpload(item) {
    if (item.running) return;
    item.running = true;
    item.state = 'uploading'; item.error = ''; item.startedAt = Date.now();
    item.rate = 0; item.lastTick = 0; item.lastBytes = item.done;
    renderQueue(); renderHome();
    try {
      for (var i = 0; i < item.files.length; i++) {
        var f = item.files[i];
        if (item.cancelled) { item.running = false; return; }
        if (f.skipped || f.done) continue;
        item.currentIdx = f.idx;
        while (true) {
          await waitWhilePaused(item);
          if (item.cancelled || item.state !== 'uploading') { item.running = false; return; }
          if (f.received >= f.size) break;
          var start = f.received;
          var end = Math.min(start + CHUNK, f.size);
          var buf = await f.file.slice(start, end).arrayBuffer();
          var digest = sha256Hex(new Uint8Array(buf));
          var r;
          try { r = await uploadChunk(item.tid, f.idx, buf, digest); }
          catch (e) {
            if (e && e.code === 'paused') { item.paused = true; scheduleRender(); continue; }
            if (e && e.code === 'cancelled') { item.cancelled = true; item.state = 'cancelled'; item.running = false; renderQueue(); renderHome(); return; }
            throw e;
          }
          var recv = Number(r.received);
          var prev = f.received;
          f.received = (isFinite(recv) && recv > prev) ? recv : end;
          f.digests.push(digest);
          recomputeItemDone(item);
          noteProgress(item, f.received - prev);
        }
        if (item.cancelled) { item.running = false; return; }
        var root = sha256Hex(f.digests.join(''));
        var cr = await completeFile(item.tid, f.idx, root);
        f.done = true; f.received = f.size; f.root = cr.root || root; f.finalPath = cr.path || f.path;
        recomputeItemDone(item);
        renderQueue(); renderHome();
      }
      if (item.cancelled) { item.running = false; return; }
      item.running = false;
      item.state = 'done'; item.done = item.total; item.rate = 0;
      toast('Saved ' + item.files.length + ' file' + (item.files.length === 1 ? '' : 's') + ' to ' + pcName() + ' ' + destLabel());
      renderQueue(); renderHome();
      refreshTransfers();
      if (S.screen === 'files' && S.filesTab === 'explorer') loadDir(S.exp.path);
    } catch (e) {
      item.running = false;
      if (item.cancelled) return;
      item.state = 'failed'; item.error = errText(e); item.rate = 0;
      renderQueue(); renderHome();
    }
  }

  function startOfferForItem(item) {
    item.state = 'offering'; item.error = ''; item.cancelled = false; item.paused = false;
    renderQueue(); renderHome();
    var offer = {
      id: item.tid, policy: 'keep_both', chunk: CHUNK, total: item.total,
      files: item.files.map(function (f) { return { path: f.path, size: f.size, mtime: f.mtime }; })
    };
    if (item.resumeOf) offer.resume_of = item.resumeOf;
    return rpc('transfer.offer', offer).then(function (off) {
      if (!off || off.ok === false) throw new Error((off && off.hint) || 'Transfer refused');
      return rpc('transfer.accept', { id: item.tid });
    }).then(function (acc) {
      if (!acc || acc.ok === false) throw new Error((acc && acc.hint) || 'Transfer refused');
      item.accepted = true;
      var byIdx = {};
      (acc.files || []).forEach(function (a) { byIdx[a.idx] = a; });
      (acc.skipped || []).forEach(function (s) { if (item.files[s.idx]) item.files[s.idx].skipped = true; });
      item.files.forEach(function (f) {
        var a = byIdx[f.idx];
        if (!a) return;
        f.received = Math.min(f.size, Number(a.resume_from) || 0);
        f.done = a.done === true;
        f.digests = Array.isArray(a.digests) ? a.digests.slice() : [];
        f.finalPath = a.path || f.path;
      });
      item.total = item.files.reduce(function (a, f) { return a + (f.skipped ? 0 : f.size); }, 0);
      recomputeItemDone(item);
      if (item.files.every(function (f) { return f.skipped || f.done; })) {
        item.state = 'done'; item.done = item.total; toast('Already on the PC'); renderQueue(); renderHome(); return null;
      }
      return runUpload(item);
    }).catch(function (e) {
      if (item.cancelled) return;
      item.state = 'failed'; item.error = errText(e); renderQueue(); renderHome();
    });
  }

  // entries: array of {file: File, relPath: string}
  function enqueueUploadEntries(rawEntries, targetDir) {
    if (!rawEntries || !rawEntries.length) return;
    if (S.conn !== 'online') { toast('Not connected to the PC'); return; }
    if (!hasScope('files')) { toast('Grant the files scope on the PC'); return; }
    var prefix = sanitizeRel(targetDir !== undefined ? targetDir : S.exp.path);
    var entries = rawEntries.map(function (it) {
      var rel = sanitizeRel(it.relPath || it.file.webkitRelativePath || it.file.name);
      if (prefix) rel = prefix + '/' + rel;
      return { file: it.file, path: rel, name: it.file.name, size: it.file.size, mtime: Math.floor((it.file.lastModified || Date.now()) / 1000) };
    });
    var resumeOf = null;
    for (var i = 0; i < (S.active || []).length; i++) {
      if (manifestMatches(S.active[i], entries)) { resumeOf = S.active[i].id; break; }
    }
    var tid = resumeOf || newTransferId();
    var item = {
      key: tid, tid: tid, resumeOf: resumeOf, accepted: false, running: false,
      files: entries.map(function (e, idx) {
        return { idx: idx, file: e.file, name: e.name, path: e.path, size: e.size, mtime: e.mtime, received: 0, done: false, skipped: false, digests: [] };
      }),
      total: entries.reduce(function (a, e) { return a + e.size; }, 0),
      done: 0, state: 'offering', paused: false, cancelled: false, error: '',
      rate: 0, lastTick: 0, lastBytes: 0, currentIdx: 0
    };
    S.queue.unshift(item);
    startOfferForItem(item);
  }

  function enqueueUpload(fileList, targetDir) {
    var files = Array.prototype.slice.call(fileList || []);
    enqueueUploadEntries(files.map(function (f) { return { file: f, relPath: f.webkitRelativePath || f.name }; }), targetDir);
  }

  // Recursive DataTransfer drop reader (preserves folder hierarchies!)
  function readDroppedItems(dataTransfer) {
    var items = dataTransfer.items;
    if (!items || !items.length || !items[0].webkitGetAsEntry) {
      var files = Array.prototype.slice.call(dataTransfer.files || []);
      return Promise.resolve(files.map(function (f) { return { file: f, relPath: f.name }; }));
    }
    var out = [];
    function walk(entry, prefix) {
      return new Promise(function (resolve) {
        if (!entry) return resolve();
        if (entry.isFile) {
          entry.file(function (file) {
            out.push({ file: file, relPath: prefix ? prefix + '/' + file.name : file.name });
            resolve();
          }, function () { resolve(); });
        } else if (entry.isDirectory) {
          var reader = entry.createReader();
          var dirPrefix = prefix ? prefix + '/' + entry.name : entry.name;
          var readAll = function () {
            reader.readEntries(function (batch) {
              if (!batch || !batch.length) return resolve();
              Promise.all(batch.map(function (b) { return walk(b, dirPrefix); })).then(readAll);
            }, function () { resolve(); });
          };
          readAll();
        } else resolve();
      });
    }
    var roots = [];
    for (var i = 0; i < items.length; i++) {
      var ent = items[i].webkitGetAsEntry();
      if (ent) roots.push(walk(ent, ''));
    }
    return Promise.all(roots).then(function () { return out; });
  }

  function findQueueItem(key) {
    for (var i = 0; i < S.queue.length; i++) if (S.queue[i].key === key) return S.queue[i];
    return null;
  }
  function pauseUpload(item) { item.paused = true; item.state = 'paused'; rpc('transfer.pause', { id: item.tid }).catch(function () { }); renderQueue(); renderHome(); }
  function resumeUpload(item) {
    item.paused = false; item.state = 'uploading';
    rpc('transfer.resume', { id: item.tid }).then(function () {
      if (!item.running) runUpload(item);
    }).catch(function (e) { item.state = 'failed'; item.error = errText(e); renderQueue(); });
  }
  function cancelUpload(item) { item.cancelled = true; item.state = 'cancelled'; rpc('transfer.cancel', { id: item.tid }).catch(function () { }); renderQueue(); renderHome(); }
  function retryUpload(item) {
    item.cancelled = false; item.paused = false; item.error = '';
    if (!item.accepted) startOfferForItem(item);
    else if (!item.running) runUpload(item);
  }
  function dismissItem(item) { S.queue = S.queue.filter(function (x) { return x.key !== item.key; }); renderQueue(); renderHome(); }

  function onTransferProgress(p) {
    if (!p || !p.id) return;
    var item = findQueueItem(p.id);
    if (!item || item.state === 'done') return;
    if (p.speed) item.speed = Number(p.speed) || 0;
    scheduleRender();
  }

  function emit(method, params) {
    if (method === 'transfer.progress') onTransferProgress(params);
    else if (method === 'power.tick') onPowerTick(params);
    else if (method === 'power.done') onPowerDone(params);
    else if (method === 'remote.ended') remoteEnded(params.reason || 'ended', params.hint);
    else if (method === 'screen.state') onScreenState(params);
  }

  function toast(msg) {
    var t = $('toast');
    if (!t) return;
    t.textContent = String(msg || '');
    t.hidden = false;
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(function () { t.hidden = true; }, 3200);
  }

  // ---------------------------------------------------------------- DOM bindings & Drag/Drop

  function bindGlobalDragDrop() {
    var dropFolderTarget = null;
    function clearRowTargets() { $$('.drop-target').forEach(function (el) { el.classList.remove('drop-target'); }); }
    function hasFiles(ev) { return ev.dataTransfer && Array.prototype.indexOf.call(ev.dataTransfer.types || [], 'Files') >= 0; }

    window.addEventListener('dragenter', function (ev) {
      if (!hasFiles(ev)) return;
      ev.preventDefault();
      S.dragDepth++;
      if ($('globalDrop') && S.screen !== 'remote') {
        $('globalDrop').hidden = false;
        var tgt = dropFolderTarget || S.exp.path;
        $('gdTitle').textContent = 'Drop files or folders to upload';
        $('gdSub').textContent = 'Saving to ' + pcName() + ' \u203a ' + destLabel() + (tgt ? ' \u203a ' + tgt : '');
      }
      if (S.screen === 'remote' && $('svDropBadge')) {
        $('svDropBadge').hidden = false;
        $('svStage').classList.add('drop-active');
      }
    });

    window.addEventListener('dragover', function (ev) {
      if (!hasFiles(ev)) return;
      ev.preventDefault();
      clearRowTargets();
      var row = ev.target && ev.target.closest && ev.target.closest('[data-dir="1"]');
      if (row) {
        row.classList.add('drop-target');
        dropFolderTarget = row.dataset.path;
        if ($('gdSub')) $('gdSub').textContent = 'Saving into subfolder: ' + destLabel() + ' \u203a ' + dropFolderTarget;
      } else {
        dropFolderTarget = null;
        if ($('gdSub')) $('gdSub').textContent = 'Saving to ' + pcName() + ' \u203a ' + destLabel() + (S.exp.path ? ' \u203a ' + S.exp.path : '');
      }
    });

    window.addEventListener('dragleave', function (ev) {
      if (!hasFiles(ev)) return;
      S.dragDepth = Math.max(0, S.dragDepth - 1);
      if (S.dragDepth === 0) {
        clearRowTargets();
        if ($('globalDrop')) $('globalDrop').hidden = true;
        if ($('svDropBadge')) $('svDropBadge').hidden = true;
        if ($('svStage')) $('svStage').classList.remove('drop-active');
      }
    });

    window.addEventListener('drop', function (ev) {
      if (!hasFiles(ev)) return;
      ev.preventDefault();
      var dest = dropFolderTarget !== null ? dropFolderTarget : S.exp.path;
      dropFolderTarget = null; S.dragDepth = 0;
      clearRowTargets();
      if ($('globalDrop')) $('globalDrop').hidden = true;
      if ($('svDropBadge')) $('svDropBadge').hidden = true;
      if ($('svStage')) $('svStage').classList.remove('drop-active');
      if (!S.pc || S.conn !== 'online') { toast('Connect to your PC before dropping files'); return; }
      readDroppedItems(ev.dataTransfer).then(function (entries) {
        if (entries.length) enqueueUploadEntries(entries, dest);
      });
    });
  }

  function bindDom() {
    document.addEventListener('click', function (ev) {
      if ($('ctxMenu') && !$('ctxMenu').hidden && !ev.target.closest('#ctxMenu')) hideCtxMenu();

      var goto = ev.target.closest('[data-goto]');
      if (goto) {
        if (goto.dataset.ftab) setFilesTab(goto.dataset.ftab);
        showScreen(goto.dataset.goto);
        return;
      }
      var ftab = ev.target.closest('[data-ftab]');
      if (ftab && !ftab.dataset.goto) { setFilesTab(ftab.dataset.ftab); return; }
      var crumb = ev.target.closest('[data-crumb]');
      if (crumb) { navigateTo(crumb.dataset.crumb); return; }
      var dlBtn = ev.target.closest('[data-dl]');
      if (dlBtn) { ev.stopPropagation(); downloadRel(dlBtn.dataset.dl); return; }
      var moreBtn = ev.target.closest('[data-more]');
      if (moreBtn) {
        ev.stopPropagation();
        var ent = findEntryByPath(moreBtn.dataset.more);
        var r = moreBtn.getBoundingClientRect();
        if (ent) showCtxMenu(ent, r.right - 205, r.bottom + 4);
        return;
      }
      var pbtn = ev.target.closest('[data-power]');
      if (pbtn) { requestPower(pbtn.dataset.power); return; }
      var qact = ev.target.closest('[data-qact]');
      if (qact) {
        var it = findQueueItem(qact.dataset.key);
        if (!it) return;
        var act = qact.dataset.qact;
        if (act === 'pause') pauseUpload(it);
        else if (act === 'resume') resumeUpload(it);
        else if (act === 'cancel') cancelUpload(it);
        else if (act === 'retry') retryUpload(it);
        else if (act === 'dismiss') dismissItem(it);
        return;
      }
      var vt = ev.target.closest('[data-expview]');
      if (vt) { setExpView(vt.dataset.expview); return; }
      var svMode = ev.target.closest('[data-svmode]');
      if (svMode) { setSvMode(svMode.dataset.svmode); return; }
      var inpMode = ev.target.closest('[data-inpmode]');
      if (inpMode) { S.remote.inputMode = inpMode.dataset.inpmode; renderRemote(); return; }

      var rClick = ev.target.closest('[data-remote-click]');
      if (rClick) { sendInput('click', { button: rClick.dataset.remoteClick }); return; }
      var rDbl = ev.target.closest('[data-remote-dblclick]');
      if (rDbl) { sendInput('dblclick', { button: rDbl.dataset.remoteDblclick }); return; }
      var rKey = ev.target.closest('[data-remote-key]');
      if (rKey) {
        sendInput('key', { vk: Number(rKey.dataset.remoteKey), mods: S.remote.mods.slice() });
        S.remote.mods = []; renderRemote(); return;
      }
      var rMod = ev.target.closest('[data-remote-mod]');
      if (rMod) {
        var m = rMod.dataset.remoteMod;
        var i = S.remote.mods.indexOf(m);
        if (i >= 0) S.remote.mods.splice(i, 1); else S.remote.mods.push(m);
        renderRemote(); return;
      }
      var rCombo = ev.target.closest('[data-remote-combo]');
      if (rCombo) {
        var parts = rCombo.dataset.remoteCombo.split('+');
        var vk = Number(parts.pop());
        sendInput('key', { vk: vk, mods: parts });
        return;
      }
    });

    // Explorer row/tile click, double-click, checkbox & context menu
    function onExpItemEvent(ev, isDbl) {
      if (ev.target.closest('[data-dl],[data-more]')) return;
      var itemEl = ev.target.closest('.exp-row, .gtile');
      if (!itemEl) return;
      var path = itemEl.dataset.path;
      var entry = findEntryByPath(path);
      if (!entry) return;
      if (ev.target.classList.contains('row-chk') || ev.target.classList.contains('g-chk')) {
        if (ev.target.checked) S.exp.selected.add(path); else S.exp.selected.delete(path);
        renderExplorer();
        return;
      }
      if (isDbl) {
        if (entry.is_dir) navigateTo(entry.path);
        else openPreview(entry);
        return;
      }
      if (ev.ctrlKey || ev.metaKey) {
        if (S.exp.selected.has(path)) S.exp.selected.delete(path); else S.exp.selected.add(path);
        renderExplorer();
        return;
      }
      S.exp.selected.clear();
      S.exp.selected.add(path);
      renderExplorer();
      if (!isDesktop()) {
        if (entry.is_dir) navigateTo(entry.path);
        else openPreview(entry);
      } else if (S.exp.previewOpen) {
        openPreview(entry);
      }
    }
    if ($('expMain')) {
      $('expMain').addEventListener('click', function (ev) { onExpItemEvent(ev, false); });
      $('expMain').addEventListener('dblclick', function (ev) { onExpItemEvent(ev, true); });
      $('expMain').addEventListener('contextmenu', function (ev) {
        var itemEl = ev.target.closest('.exp-row, .gtile');
        if (!itemEl) return;
        ev.preventDefault();
        var ent = findEntryByPath(itemEl.dataset.path);
        if (ent) showCtxMenu(ent, ev.clientX, ev.clientY);
      });
    }
    if ($('ctxMenu')) {
      $('ctxMenu').addEventListener('click', function (ev) {
        var b = ev.target.closest('[data-ctx]');
        var e = S.exp.ctxEntry;
        hideCtxMenu();
        if (!b || !e) return;
        if (b.dataset.ctx === 'open') { if (e.is_dir) navigateTo(e.path); else openPreview(e); }
        else if (b.dataset.ctx === 'download') downloadRel(e.path);
        else if (b.dataset.ctx === 'copy') {
          if (navigator.clipboard) navigator.clipboard.writeText(e.name).then(function () { toast('Copied name'); }).catch(function () { });
          else toast(e.name);
        } else if (b.dataset.ctx === 'details') openPreview(e);
      });
    }
    $$('.exp-table thead th[data-sort]').forEach(function (th) {
      th.addEventListener('click', function () {
        var k = th.dataset.sort;
        if (S.exp.sortKey === k) S.exp.sortDir = S.exp.sortDir === 'asc' ? 'desc' : 'asc';
        else { S.exp.sortKey = k; S.exp.sortDir = 'asc'; }
        renderExplorer();
      });
    });

    if ($('expChkAll')) $('expChkAll').onchange = function (ev) {
      var list = filteredSortedEntries();
      if (ev.target.checked) list.forEach(function (e) { S.exp.selected.add(e.path); });
      else S.exp.selected.clear();
      renderExplorer();
    };
    if ($('expSort')) $('expSort').onchange = function (ev) {
      var p = ev.target.value.split('-');
      S.exp.sortKey = p[0]; S.exp.sortDir = p[1] || 'asc';
      renderExplorer();
    };
    if ($('expSearch')) $('expSearch').oninput = function (ev) {
      S.exp.search = ev.target.value;
      if ($('expSearchClear')) $('expSearchClear').hidden = !S.exp.search;
      renderExplorer();
    };
    if ($('expSearchClear')) $('expSearchClear').onclick = function () {
      S.exp.search = ''; $('expSearch').value = ''; $('expSearchClear').hidden = true; renderExplorer();
    };

    if ($('navBack')) $('navBack').onclick = function () { if (S.exp.histIdx > 0) { S.exp.histIdx--; loadDir(S.exp.history[S.exp.histIdx]); } };
    if ($('navFwd')) $('navFwd').onclick = function () { if (S.exp.histIdx < S.exp.history.length - 1) { S.exp.histIdx++; loadDir(S.exp.history[S.exp.histIdx]); } };
    if ($('navUp')) $('navUp').onclick = function () {
      if (!S.exp.path) return;
      var parts = S.exp.path.split('/'); parts.pop();
      navigateTo(parts.join('/'));
    };

    if ($('pickBtn')) $('pickBtn').onclick = function () { $('filePick').click(); };
    if ($('dropZoneBtn')) $('dropZoneBtn').onclick = function () { $('filePick').click(); };
    if ($('expEmptyUpload')) $('expEmptyUpload').onclick = function () { $('filePick').click(); };
    if ($('pickFolderBtn')) $('pickFolderBtn').onclick = function () { $('folderPick').click(); };
    if ($('filePick')) $('filePick').onchange = function (ev) { enqueueUpload(ev.target.files, S.exp.path); ev.target.value = ''; };
    if ($('folderPick')) $('folderPick').onchange = function (ev) { enqueueUpload(ev.target.files, S.exp.path); ev.target.value = ''; };
    if ($('newFolderBtn')) $('newFolderBtn').onclick = openMkdirModal;
    if ($('dlSelectedBtn')) $('dlSelectedBtn').onclick = downloadSelected;
    if ($('expRefreshBtn')) $('expRefreshBtn').onclick = function () { loadDir(S.exp.path); refreshTransfers(); };
    if ($('previewToggleBtn')) $('previewToggleBtn').onclick = function () {
      S.exp.previewOpen = !S.exp.previewOpen;
      if (S.exp.view === 'split') S.exp.view = 'details';
      applyExpView();
    };
    if ($('pvCloseBtn')) $('pvCloseBtn').onclick = function () { S.exp.previewOpen = false; applyExpView(); };
    if ($('spPopBtn')) $('spPopBtn').onclick = function () { showScreen('remote'); };

    if ($('mkdirClose')) $('mkdirClose').onclick = closeMkdirModal;
    if ($('mkdirCancel')) $('mkdirCancel').onclick = closeMkdirModal;
    if ($('mkdirBack')) $('mkdirBack').onclick = closeMkdirModal;
    if ($('mkdirForm')) $('mkdirForm').onsubmit = function (ev) { ev.preventDefault(); doMkdir($('mkdirInput').value); };

    if ($('menuBtn')) $('menuBtn').onclick = openDrawer;
    if ($('drawerBack')) $('drawerBack').onclick = closeDrawer;
    if ($('appFsBtn')) $('appFsBtn').onclick = toggleAppFullscreen;

    if ($('svStartBtn')) $('svStartBtn').onclick = svStart;
    if ($('svStopBtn')) $('svStopBtn').onclick = function () { svStop(false); };
    if ($('svAudioBtn')) $('svAudioBtn').onclick = toggleSvAudio;
    if ($('remoteStartBtn')) $('remoteStartBtn').onclick = function () { remoteStart(true); };
    if ($('remoteStopBtn')) $('remoteStopBtn').onclick = remoteStop;
    if ($('remotePasteBtn')) $('remotePasteBtn').onclick = pasteOnPc;
    if ($('remoteText')) $('remoteText').addEventListener('keydown', function (ev) { if (ev.key === 'Enter') { ev.preventDefault(); pasteOnPc(); } });
    if ($('svFsBtn')) $('svFsBtn').onclick = toggleStageFullscreen;
    if ($('hudFsExitBtn')) $('hudFsExitBtn').onclick = toggleStageFullscreen;
    if ($('hudKbdBtn')) $('hudKbdBtn').onclick = function () { var t = $('remoteText'); if (t && !t.disabled) t.focus(); else if ($('svStage')) $('svStage').focus(); };
    if ($('hudKeysBtn')) $('hudKeysBtn').onclick = function () { var kp = $('keysPanel'); if (kp) kp.hidden = !kp.hidden; };

    if ($('sheetCancel')) $('sheetCancel').onclick = cancelPower;
    if ($('sheetConfirm')) $('sheetConfirm').onclick = confirmPower;
    if ($('sheetBack')) $('sheetBack').onclick = cancelPower;
    if ($('wakeBtn')) $('wakeBtn').onclick = doWol;
    if ($('btnReconnect')) $('btnReconnect').onclick = function () { S.authFailed = null; S.backoff = 1000; connect(); };
    if ($('btnForget')) $('btnForget').onclick = forgetPc;

    function wireForm(formId, hostId, portId, codeId) {
      var f = $(formId);
      if (!f) return;
      f.onsubmit = function (ev) {
        ev.preventDefault();
        var host = ($(hostId).value || '').trim();
        var port = parseInt($(portId).value, 10) || 47802;
        var code = ($(codeId).value || '').replace(/\D/g, '');
        if (!host) {
          S.pairFailed = { code: 'bad_request', hint: 'Enter the PC IP address (for example ' + (location.hostname || '192.168.1.20') + ').' };
          renderPair();
          toast('Enter the PC address');
          return;
        }
        if (code.length !== 6) {
          S.pairFailed = { code: 'bad_request', hint: 'Enter the exact 6-digit pairing code shown on the PC.' };
          renderPair();
          toast('Enter the 6-digit code');
          return;
        }
        S.pendingPair = { host: host, port: port, code: code, token: '', scheme: port === 47800 ? 'wss' : 'ws' };
        S.pairFailed = null;
        connect();
      };
    }
    wireForm('manualForm', 'inHost', 'inPort', 'inCode');
    wireForm('manualForm2', 'inHost2', 'inPort2', 'inCode2');

    window.addEventListener('resize', function () { applyExpView(); });
    bindDirectScreenControl();
    bindTrackpad();
    bindGlobalDragDrop();
  }

  function readPairHash() {
    var h = location.hash || '';
    if (h.indexOf('pair=') < 0) return null;
    var q = {};
    h.replace(/^#/, '').split('&').forEach(function (kv) {
      var i = kv.indexOf('=');
      if (i > 0) q[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1));
    });
    if (!q.pair && !q.code) return null;
    S.startLinkHash = h;
    try { history.replaceState(null, '', location.pathname + location.search); } catch (e) { }
    // The page is served by the PC itself (http://<pc-ip>:47880/ or
    // https://<pc-ip>:47881/), so the browser's own hostname is the address
    // that definitely reached it. The host= query value can be stale (virtual
    // adapter or an old DHCP lease).
    var secure = location.protocol === 'https:';
    var linkPort = parseInt(q.port, 10) || 47802;
    if (secure) linkPort = parseInt(q.port, 10) || 47800;
    return {
      token: q.pair || '',
      code: q.code || '',
      host: location.hostname || q.host || '',
      port: linkPort,
      pub: q.pub || '',
      scheme: secure ? 'wss' : (linkPort === 47800 ? 'wss' : 'ws'),
      fromLink: true
    };
  }

  // Starts pairing from a #pair=… link. Called on first load AND on
  // hashchange: pasting a pairing link into a tab that already has YConnect
  // open is a same-document navigation (no reload), so without this the old
  // screen — including a stale "can't connect" error — would just stay put.
  function applyPairHash() {
    var pairLink = readPairHash();
    if (!pairLink) return false;
    S.pendingPair = pairLink;
    S.pairFailed = null;
    S.pairSent = false;
    S.pairConnecting = false;
    if ($('inHost')) $('inHost').value = pairLink.host || location.hostname;
    if ($('inPort')) $('inPort').value = String(pairLink.port || 47802);
    if ($('inCode') && pairLink.code) $('inCode').value = String(pairLink.code);
    showScreen('pair');
    // On an https page the link's port is the plain ws port, so wait for
    // /api/ping (boot) to learn the TLS gateway port before dialling wss://.
    // After an https attempt that could not open wss://, this plain-HTTP page
    // waits for maybeAutoSecure() to show the certificate installer instead of
    // dialling again.
    if ((location.protocol === 'https:' && !S.ping) || httpsFailedHere()) { renderPair(); }
    else { connect(); }
    // A new link pasted into an already-open tab gets the same secure upgrade.
    if (location.protocol !== 'https:' && S.ping) { S.secure.helperTried = false; maybeAutoSecure(); }
    return true;
  }

  function registerSw() {
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
      navigator.serviceWorker.register('/sw.js').catch(function () { });
    }
  }

  function boot() {
    S.id = loadOrCreatePhoneKey();
    loadPc();
    bindDom();
    registerSw();
    window.addEventListener('hashchange', function () { applyPairHash(); });
    var hadPairLink = applyPairHash();

    fetch('/api/ping').then(function (r) { return r.json(); }).then(function (j) {
      S.ping = j;
      if (j && j.dest_name) S.exp.rootName = String(j.dest_name);
      if ($('inHost') && !($('inHost').value)) $('inHost').value = location.hostname;
      var defaultPort = (location.protocol === 'https:') ? (j && j.wss_port ? j.wss_port : 47800) : (j && j.ws_port ? j.ws_port : 47802);
      if ($('inPort') && !($('inPort').value)) $('inPort').value = String(defaultPort);
      // Opened from a pairing link: the PC's own HTTP probe knows the port it
      // is actually listening on and the hostname the browser reached it by.
      if (S.pendingPair && S.pendingPair.fromLink && j) {
        var changed = false;
        var ph = location.hostname || '';
        if (ph && S.pendingPair.host !== ph) { S.pendingPair.host = ph; changed = true; }
        var secureLink = location.protocol === 'https:';
        var pws = parseInt(secureLink ? j.wss_port : j.ws_port, 10) || 0;
        if (pws && pws !== S.pendingPair.port) { S.pendingPair.port = pws; changed = true; }
        if (secureLink && S.pendingPair.scheme !== 'wss') { S.pendingPair.scheme = 'wss'; changed = true; }
        if ($('inHost')) $('inHost').value = S.pendingPair.host;
        if ($('inPort')) $('inPort').value = String(S.pendingPair.port);
        if ((changed || !S.wsOpen) && !S.pairSent && !S.pairConnecting && !httpsFailedHere()) { connect(); }
      }
      renderAll();
      // One link, automatic setup: jump to https:// when this device already
      // trusts the PC's certificate, or fetch the Windows certificate installer.
      maybeAutoSecure();
    }).catch(function () { });

    if (hadPairLink) { /* applyPairHash already opened the pair screen and connected */ }
    else if (S.pc) { showScreen(isDesktop() ? 'files' : 'home'); setFilesTab('explorer'); connect(); }
    else { showScreen('pair'); setConn('offline'); }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
