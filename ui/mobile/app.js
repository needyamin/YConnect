/* YConnect phone PWA (Phase 6).
   Plain-HTTP LAN client: no crypto.subtle, no in-app camera, no service worker
   on LAN origins. Ed25519 (vendored TweetNaCl) + SHA-256 (vendored js-sha256)
   sign the WS handshake and hash upload chunks. Control runs over plain
   ws://<pc>:47802 (Trusted LAN mode); files move over HTTP on :47880. */
(function () {
  'use strict';

  var CHUNK = 4 * 1024 * 1024;
  var KNOWN_SCOPES = ['files', 'remote', 'power', 'screen_view', 'admin'];
  var POWER_LABEL = { lock: 'Lock', sleep: 'Sleep', restart: 'Restart', shutdown: 'Shut down' };
  var LS_SEED = 'yc.seed', LS_PC = 'yc.pc', LS_NAME = 'yc.phone_name';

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
  // nacl.util is not shipped in nacl-fast.min.js, so base64 lives here.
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
  function fmtAgo(unixSec) {
    var t = Number(unixSec) || 0;
    if (t <= 0) return 'just now';
    var diff = Math.max(0, Math.floor(Date.now() / 1000) - t);
    if (diff < 60) return 'just now';
    if (diff < 3600) return Math.floor(diff / 60) + ' min ago';
    if (diff < 86400) return Math.floor(diff / 3600) + ' h ago';
    var d = new Date(t * 1000);
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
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

  // ---------------------------------------------------------------- identity
  // v0.1 PWA key: the seed lives in localStorage and is only as safe as the
  // phone. The native shell will move it into the OS keystore.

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
      n = 'Phone-' + S.id.pubHex.slice(0, 4).toUpperCase();
      try { localStorage.setItem(LS_NAME, n); } catch (e) { }
    }
    return n;
  }

  function signHex(message) {
    var sig = nacl.sign.detached(utf8Bytes(message), S.id.secretKey);
    return bytesToHex(sig);
  }

  // ---------------------------------------------------------------- state

  var S = {
    id: null,
    pc: null,              // persisted pairing {host, port, pcPub, name, deviceId, token, scopes}
    pendingPair: null,     // {token, code, host, port, pub}
    pairSent: false,       // pair.begin is in flight (PC is holding the request)
    pairFailed: null,
    pairingOpen: null,
    authFailed: null,
    conn: 'booting',
    ws: null, wsGen: 0, wsOpen: false, wsScheme: 'ws',
    pending: new Map(), nextId: 1,
    backoff: 1000, reconnectTimer: null, pairTries: 0,
    info: null, ping: null, latency: null,
    files: [], active: [],
    queue: [],
    screen: 'home', filesTab: 'send',
    power: { ticket: null, action: null, deadline: 0, ttl: 10000, busy: false, last: '', lastTicket: null },
    wake: { busy: false, targetId: null, targetName: '', until: 0, timer: null, pollTimer: null, timedOut: false, last: '' },
    remote: { active: false, backend: '', since: 0, busy: false, mods: [], sent: 0, lastEnded: '', lastError: '' },
    sv: { state: 'idle', mode: 'view', busy: false, frames: 0, bytes: 0, fps: 0, frameTimes: [], lastFrameAt: 0, since: 0, width: 1280, height: 720, fpsCap: 4, imgUrl: null, error: '', stalled: false, timer: null, reqId: '' },
    sheetOpen: false,
    toastTimer: null, renderQueued: false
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
    if (S.pc && S.pc.host) return String(S.pc.host);
    return 'PC';
  }
  function hasScope(s) { return !!(S.pc && Array.isArray(S.pc.scopes) && S.pc.scopes.indexOf(s) >= 0); }
  function connWord() {
    switch (S.conn) {
      case 'online': return 'Online';
      case 'connecting': return 'Connecting';
      case 'auth': return 'Signing in';
      case 'pairing': return 'Pairing';
      case 'pair_error': return 'Pair failed';
      case 'offline': return 'Offline';
      case 'denied': return 'Revoked';
      case 'unpaired': return 'Not paired';
      default: return 'Starting';
    }
  }

  // ---------------------------------------------------------------- connection status + banner

  function setConn(status, _msg) {
    S.conn = status;
    var app = $('app'); if (app) app.dataset.conn = status;
    var lan = $('lanBadge'), cb = $('connBadge');
    if (lan && cb) {
      // The "Trusted LAN · unencrypted" badge is shown whenever the control
      // socket is an open ws:// connection. Never hidden while online over ws.
      var showLan = status === 'online' && S.wsScheme === 'ws';
      lan.hidden = !showLan;
      cb.hidden = showLan;
      if (!showLan) {
        var cls = 'badge badge-conn';
        if (status === 'online') cls += ' online';
        else if (status === 'offline') cls += ' offline';
        else if (status === 'denied' || status === 'pair_error') cls += ' bad';
        cb.className = cls;
        cb.textContent = connWord();
      }
    }
    renderBanner();
    renderHome();
    renderPower();
    renderRemote();
    renderPair();
    updateControls();
  }

  function renderBanner() {
    var b = $('banner'); if (!b) return;
    var kind = '', html = '';
    var lanOff = S.ping && S.ping.ok && S.ping.trusted_lan === false;
    if (lanOff && S.conn !== 'online') {
      kind = 'warn';
      html = '<svg class="ic"><use href="#i-alert"/></svg><div><b>Trusted LAN mode is off' + (S.ping.name ? ' on ' + esc(S.ping.name) : '') + '.</b> Open YConnect on the PC → Settings → Trusted LAN and turn it on, then reconnect. The phone controls the PC over ws:// on port ' + esc(String(S.ping.ws_port || 47802)) + ', which only listens while Trusted LAN is on.</div>';
    } else if (S.conn === 'denied') {
      kind = 'err';
      html = '<svg class="ic"><use href="#i-alert"/></svg><div><b>This phone is no longer paired.</b> ' + esc((S.authFailed && S.authFailed.hint) || 'The PC rejected the key.') + ' Forget the PC on the Pair screen and pair again.</div>';
    } else if (S.conn === 'offline' && S.pc) {
      kind = 'err';
      html = '<svg class="ic"><use href="#i-alert"/></svg><div><b>Can\'t reach ' + esc(pcName()) + ' at ' + esc(S.pc.host) + ':' + esc(String(S.pc.port)) + '.</b> Check you are on the same Wi-Fi and that Trusted LAN mode is on. Retrying automatically…</div>';
    } else if (S.conn === 'pair_error' && !S.pendingPair) {
      kind = 'err';
      html = '<svg class="ic"><use href="#i-alert"/></svg><div><b>Pairing failed.</b> Open the pairing window on the PC and try again.</div>';
    }
    if (!kind) { b.hidden = true; b.innerHTML = ''; return; }
    b.hidden = false;
    b.className = 'banner ' + kind;
    b.innerHTML = html;
  }

  // ---------------------------------------------------------------- screens

  function showScreen(name) {
    if (!S.pc && name !== 'pair') name = 'pair';
    // Leaving the Remote tab ends screen view immediately (never keep
    // streaming a PC screen in the background of another tab).
    if (S.screen === 'remote' && name !== 'remote' && (S.sv.state === 'active' || S.sv.state === 'pending')) {
      svStop(true);
    }
    S.screen = name;
    if (name === 'remote') renderRemote();
    $$('.screen').forEach(function (sec) { sec.hidden = sec.dataset.screen !== name; });
    $$('#tabbar button').forEach(function (btn) { btn.classList.toggle('on', btn.dataset.goto === name); });
    var nav = $('tabbar');
    var showNav = !!S.pc && name !== 'pair';
    nav.hidden = !showNav;
    $('app').classList.toggle('no-nav', !showNav);
    if (showNav) {
      // keep the tab highlighted on the matching screen
      $$('#tabbar button').forEach(function (btn) { btn.classList.toggle('on', btn.dataset.goto === name); });
    }
    window.scrollTo(0, 0);
  }

  function renderAll() { renderHome(); renderFiles(); renderPower(); renderRemote(); renderPair(); updateControls(); }

  function updateControls() {
    var online = S.conn === 'online';
    var canFiles = online && hasScope('files');
    var canPower = online && hasScope('power');
    var pick = $('pickBtn'); if (pick) pick.disabled = !canFiles;
    $$('[data-power]').forEach(function (b) { b.disabled = !canPower || S.power.busy || S.sheetOpen; });
  }

  // ---------------------------------------------------------------- home

  function renderHome() {
    if (!$('homePc')) return;
    var online = S.conn === 'online';
    $('topPc').textContent = S.pc ? (pcName() + (online ? '' : ' · ' + connWord().toLowerCase())) : 'Not paired';
    $('homeGreet').textContent = S.pc ? greetWord() : 'Welcome';
    $('homePc').textContent = S.pc ? pcName() : 'Not paired';
    var live = $('homeLive');
    var os = S.info && S.info.os ? osLabel(S.info.os) : '';
    if (online) {
      live.className = 'live';
      live.innerHTML = '<i></i> ONLINE' + (os ? ' · ' + esc(os.toUpperCase()) : '');
    } else {
      live.className = 'live off';
      live.innerHTML = '<i></i> ' + esc(connWord().toUpperCase());
    }
    $('stVer').textContent = S.info && S.info.version ? 'v' + S.info.version : '—';
    $('stOs').textContent = os || '—';
    $('stPing').textContent = S.latency !== null && S.latency !== undefined ? S.latency + ' ms' : '—';

    var ha = $('homeActive');
    var activeItem = null;
    for (var i = 0; i < S.queue.length; i++) {
      var q = S.queue[i];
      if (q.state === 'uploading' || q.state === 'offering') { activeItem = q; break; }
    }
    if (activeItem) {
      ha.innerHTML = queueCardHtml(activeItem, true);
    } else if (online && S.active && S.active.length) {
      var p = S.active[0];
      var total = Number(p.total) || 0, done = Number(p.done_bytes) || 0;
      var pct = total > 0 ? Math.min(100, Math.floor(done / total * 100)) : 0;
      var nf = (p.files && p.files.length) ? p.files.length : 0;
      var fname = (p.files && p.files[0]) ? (p.files[0].path || '') : '';
      ha.innerHTML = '<div class="xfer"><div class="xfer-head"><span class="xfer-ico blue"><svg class="ic"><use href="#i-upload"/></svg></span>' +
        '<div class="xfer-info"><b>' + esc(fname || (nf + ' files')) + '</b><small>Interrupted on the PC · ' + esc(String(p.state)) + ' · open Files to resume</small></div></div>' +
        '<div class="bar"><i style="width:' + pct + '%"></i></div>' +
        '<div class="bar-meta"><span>' + fmtBytes(done) + ' of ' + fmtBytes(total) + '</span><span>' + pct + '%</span></div></div>';
    } else {
      ha.innerHTML = '';
    }

    var hr = $('homeRecent');
    if (!S.pc) { hr.innerHTML = ''; }
    else {
      var recent = (S.files || []).slice(0, 2);
      if (!recent.length) {
        hr.innerHTML = '<div class="empty small"><b>No files on the PC yet</b><span>Open Files → Send to PC to upload your first file.</span></div>';
      } else {
        hr.innerHTML = recent.map(function (f) {
          return '<div class="recent-row"><span class="file-ico ok"><svg class="ic"><use href="#i-check"/></svg></span>' +
            '<div><b>' + esc(f.name) + '</b><small>On the PC · ' + fmtBytes(f.size) + ' · ' + fmtAgo(f.updated_at) + '</small></div>' +
            '<svg class="ic tick"><use href="#i-check"/></svg></div>';
        }).join('');
      }
    }
    renderRelayRow();
  }

  // ---------------------------------------------------------------- files + queue

  function applyFilesTab() {
    $$('[data-ftab]').forEach(function (b) {
      if (!b.closest('.seg')) return;
      var on = b.dataset.ftab === S.filesTab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $('paneSend').hidden = S.filesTab !== 'send';
    $('panePc').hidden = S.filesTab !== 'pc';
  }
  function setFilesTab(tab) {
    S.filesTab = tab === 'pc' ? 'pc' : 'send';
    applyFilesTab();
  }

  function renderFiles() {
    if (!$('queue')) return;
    renderQueue();
    renderPcFiles();
    applyFilesTab();
  }

  function currentRate(item) {
    var local = 0;
    if (item.rate && item.lastTick && (performance.now() - item.lastTick) < 3000) local = item.rate;
    return Math.max(local, Number(item.speed) || 0);
  }

  function queueCardHtml(item, compact) {
    var total = Number(item.total) || 0;
    var done = Math.min(Number(item.done) || 0, total || Number(item.done) || 0);
    var pct = total > 0 ? Math.min(100, Math.floor(done / total * 100)) : (item.state === 'done' ? 100 : 0);
    var n = item.files.length;
    var title = n === 1 ? item.files[0].name : (item.files[0].name + ' +' + (n - 1) + ' more');
    var rate = currentRate(item);
    var sub, stateText, barCls = '', ico = '<svg class="ic"><use href="#i-upload"/></svg>', icoCls = 'blue';
    if (item.state === 'done') {
      sub = 'Verified on the PC' + (item.resultPath ? ' · ' + item.resultPath : '');
      stateText = 'Done'; barCls = ' done'; ico = '<svg class="ic"><use href="#i-check"/></svg>'; icoCls = '';
    } else if (item.state === 'failed') {
      sub = 'Failed'; stateText = 'Failed'; barCls = ' err';
    } else if (item.state === 'cancelled') {
      sub = 'Cancelled'; stateText = 'Cancelled';
    } else if (item.state === 'offering') {
      sub = 'Asking the PC…'; stateText = 'Waiting';
    } else if (item.paused) {
      sub = 'Paused · ' + fmtBytes(done) + ' of ' + fmtBytes(total); stateText = 'Paused';
    } else {
      sub = fmtBytes(total) + ' · ' + pct + '%' + (rate > 0 ? ' · ' + fmtSpeed(rate) : '');
      if (rate > 0 && total > done) stateText = fmtEta((total - done) / rate) + ' left';
      else if (item.eta_s > 0) stateText = fmtEta(item.eta_s) + ' left';
      else stateText = pct + '%';
    }
    var actions = '';
    if (!compact) {
      var k = esc(item.key);
      if (item.state === 'uploading' && !item.paused) actions += '<button class="iconbtn sm" type="button" data-q="pause" data-key="' + k + '" aria-label="Pause upload"><svg class="ic"><use href="#i-pause"/></svg></button>';
      if (item.state === 'uploading' && item.paused) actions += '<button class="iconbtn sm" type="button" data-q="resume" data-key="' + k + '" aria-label="Resume upload"><svg class="ic"><use href="#i-play"/></svg></button>';
      if (item.state === 'uploading' || item.state === 'offering') actions += '<button class="iconbtn sm" type="button" data-q="cancel" data-key="' + k + '" aria-label="Cancel upload"><svg class="ic"><use href="#i-x"/></svg></button>';
      if (item.state === 'failed') actions += '<button class="iconbtn sm" type="button" data-q="retry" data-key="' + k + '" aria-label="Retry upload"><svg class="ic"><use href="#i-refresh"/></svg></button>';
      if (item.state === 'failed' || item.state === 'cancelled' || item.state === 'done') actions += '<button class="iconbtn sm" type="button" data-q="dismiss" data-key="' + k + '" aria-label="Remove from list"><svg class="ic"><use href="#i-x"/></svg></button>';
    }
    var err = (item.state === 'failed' && item.error) ? '<div class="xfer-err">' + esc(item.error) + '</div>' : '';
    return '<div class="xfer" data-key="' + esc(item.key) + '">' +
      '<div class="xfer-head"><span class="xfer-ico ' + icoCls + '">' + ico + '</span>' +
      '<div class="xfer-info"><b>' + esc(title) + '</b><small>' + esc(sub) + '</small></div>' +
      (actions ? '<div class="xfer-actions">' + actions + '</div>' : '') + '</div>' +
      '<div class="bar' + barCls + '"><i style="width:' + pct + '%"></i></div>' +
      '<div class="bar-meta"><span>' + fmtBytes(done) + ' of ' + fmtBytes(total) + '</span><span>' + esc(stateText) + '</span></div>' +
      err + '</div>';
  }

  function renderQueue() {
    var q = $('queue'); if (!q) return;
    q.innerHTML = S.queue.map(function (it) { return queueCardHtml(it, false); }).join('');
    $('queueEmpty').hidden = S.queue.length > 0;
  }

  function scheduleRender() {
    if (S.renderQueued) return;
    S.renderQueued = true;
    requestAnimationFrame(function () {
      S.renderQueued = false;
      renderQueue();
      renderHome();
    });
  }

  function renderPcFiles() {
    var box = $('pcFiles'); if (!box) return;
    if (!S.pc) {
      box.innerHTML = '<div class="empty"><b>Pair a PC first</b><span>Files you send appear here after they are verified on the PC.</span></div>';
      return;
    }
    var files = S.files || [];
    if (!files.length) {
      box.innerHTML = '<div class="empty"><b>Nothing on the PC yet</b><span>Files you upload from this phone show up here once the PC has verified and committed them, so you can download them back.</span></div>';
      return;
    }
    var token = S.pc.token || '';
    box.innerHTML = '<div class="filelist">' + files.map(function (f) {
      var href = '/api/download/' + encodeURIComponent(f.tid) + '/' + encodeURIComponent(f.idx) + '?token=' + encodeURIComponent(token);
      var dl = token ? '<a class="dlbtn" href="' + href + '" download="' + esc(f.name) + '"><svg class="ic"><use href="#i-download"/></svg>Download</a>' : '';
      return '<div class="filecard"><span class="file-ico ok"><svg class="ic"><use href="#i-file"/></svg></span>' +
        '<div><b>' + esc(f.name) + '</b><small>' + esc(f.path) + ' · ' + fmtBytes(f.size) + ' · ' + fmtAgo(f.updated_at) + '</small></div>' + dl + '</div>';
    }).join('') + '</div>';
  }

  // ---------------------------------------------------------------- power

  function renderPower() {
    if (!$('pwState')) return;
    var online = S.conn === 'online';
    $('pwName').textContent = (S.pc ? pcName() : 'PC').toUpperCase();
    $('pwState').textContent = online ? 'Online' : connWord();
    var meta = 'Not connected';
    if (online) meta = (S.info && S.info.os ? osLabel(S.info.os) : 'PC') + (S.info && S.info.version ? ' · YConnect ' + S.info.version : '');
    $('pwMeta').textContent = meta;
    var note = $('powerNote');
    if (online && !hasScope('power')) {
      note.textContent = 'This phone does not have the power scope. Grant power on the PC (or re-pair) to use these actions.';
    } else if (S.power.last) {
      note.textContent = S.power.last;
    } else {
      note.textContent = 'Power actions run on the PC after a 10-second cancelable window.';
    }
    renderWake();
  }

  // ---------------------------------------------------------------- wake from off

  var WAKE_WAIT_MS = 60000;

  function relayInfo() {
    var r = (S.info && S.info.relay) || null;
    if (r) return r;
    return { online: false, relay: null, own_mac: '', mac_known: false, peers_online: 0, targets: [], sleeping_targets: 0, reason: 'Not connected — wake needs a relay online.' };
  }
  function wakeTargets() {
    if (S.info && Array.isArray(S.info.wol_targets)) return S.info.wol_targets;
    var r = relayInfo();
    return Array.isArray(r.targets) ? r.targets : [];
  }
  function wakeIsWaiting() {
    return !!(S.wake.targetId && !S.wake.timedOut && Date.now() < S.wake.until);
  }
  function stopWakeTimers() {
    if (S.wake.timer) { clearInterval(S.wake.timer); S.wake.timer = null; }
    if (S.wake.pollTimer) { clearTimeout(S.wake.pollTimer); S.wake.pollTimer = null; }
  }
  function clearWakeWait() {
    stopWakeTimers();
    S.wake.targetId = null;
    S.wake.targetName = '';
    S.wake.until = 0;
    S.wake.timedOut = false;
  }
  function wakeWaitLine() {
    if (!S.wake.targetId) return '';
    if (S.wake.timedOut || Date.now() >= S.wake.until) {
      return 'No sign of ' + (S.wake.targetName || 'the PC') + ' after 60 seconds. Check that Wake-on-LAN (magic packet) is enabled in its BIOS/UEFI and network adapter, that it is wired by Ethernet, and that it is on the same network.';
    }
    var left = Math.max(0, Math.ceil((S.wake.until - Date.now()) / 1000));
    return 'Magic packet sent — waiting for ' + (S.wake.targetName || 'the PC') + ' to appear · ' + left + 's';
  }

  function renderWake() {
    if (!$('wakeWhy')) return;
    var online = S.conn === 'online';
    var r = relayInfo();
    var targets = wakeTargets();
    var asleep = targets.filter(function (t) { return t.online !== true; });
    var canPower = online && hasScope('power');
    var why = $('wakeWhy'), tag = $('wakeTag'), btn = $('wakeBtn'), box = $('wakeTargets'), st = $('wakeStatus');
    var waking = wakeIsWaiting();
    var ready = canPower && asleep.length > 0;
    var relayReady = online && hasScope('power') && r.online === true;
    var text;
    if (!online) {
      text = 'Not connected to the PC — the paired PC is the relay.';
    } else if (!hasScope('power')) {
      text = 'This phone does not have the power scope on the relay. Grant power on the PC to send wake packets.';
    } else if (asleep.length > 0) {
      text = 'Relay ' + pcName() + ' is online — READY to wake ' + asleep[0].name + ' from off.';
    } else if (r.online && r.relay) {
      text = 'Relay: ' + (r.relay.name || 'another YConnect PC') + ' can wake ' + pcName() + ' from off.';
    } else {
      text = r.reason || 'Needs another online YConnect PC on this network.';
    }
    why.textContent = text;
    if (tag) {
      var on = ready || relayReady;
      tag.textContent = on ? 'READY' : 'NO RELAY';
      tag.className = 'relay-tag' + (on ? '' : ' off');
    }
    if (box) {
      if (asleep.length > 1) {
        box.innerHTML = asleep.slice(1).map(function (t) {
          return '<div class="wake-target"><div><b>' + esc(t.name) + '</b><small>' + esc(t.mac) + '</small></div>' +
            '<button class="wake-alt" type="button" data-wake="' + esc(t.id) + '"' + (canPower && !waking && !S.wake.busy ? '' : ' disabled') + '>Wake</button></div>';
        }).join('');
      } else {
        box.innerHTML = '';
      }
    }
    if (btn) {
      if (waking) {
        btn.disabled = true;
        btn.removeAttribute('data-wake');
        btn.textContent = 'Waking ' + (S.wake.targetName || 'PC') + '…';
      } else if (ready) {
        btn.disabled = S.wake.busy;
        btn.textContent = 'Wake ' + asleep[0].name + ' from off';
        btn.setAttribute('data-wake', asleep[0].id);
      } else {
        btn.disabled = true;
        btn.removeAttribute('data-wake');
        if (!online) btn.textContent = 'Wake unavailable';
        else if (!hasScope('power')) btn.textContent = 'Power scope needed';
        else btn.textContent = 'No sleeping PC to wake';
      }
    }
    if (st) {
      if (S.wake.targetId) {
        var ended = S.wake.timedOut || Date.now() >= S.wake.until;
        st.hidden = false;
        st.className = 'wakestatus' + (ended ? ' warn' : '');
        st.innerHTML = (ended ? '<svg class="ic"><use href="#i-alert"/></svg>' : '<span class="wake-spin"></span>') + '<span id="wakeStatusText">' + esc(wakeWaitLine()) + '</span>';
      } else {
        st.hidden = true;
        st.innerHTML = '';
      }
    }
  }

  function renderRelayRow() {
    if (!$('homeRelay')) return;
    var why = $('homeRelayWhy'), tag = $('homeRelayTag');
    var online = S.conn === 'online';
    var r = relayInfo();
    if (!S.pc) {
      if (why) why.textContent = 'Pair a PC to see its wake relay status.';
      if (tag) { tag.textContent = 'OFFLINE'; tag.className = 'relay-tag off'; }
      return;
    }
    var ready = online && r.online === true;
    var text;
    if (!online) {
      text = 'Not connected — the relay is the paired PC.';
    } else if (ready && r.relay) {
      text = 'READY · ' + (r.relay.name || 'Another YConnect PC') + ' can wake ' + pcName() + ' from off.';
    } else {
      text = r.reason || 'Needs another online YConnect PC on this network.';
    }
    if (why) why.textContent = text;
    if (tag) {
      tag.textContent = ready ? 'READY' : 'OFFLINE';
      tag.className = 'relay-tag' + (ready ? '' : ' off');
    }
  }

  function startWakeTimers() {
    stopWakeTimers();
    S.wake.timer = setInterval(function () {
      if (!S.wake.targetId) { stopWakeTimers(); return; }
      if (S.wake.timedOut) { stopWakeTimers(); return; }
      if (Date.now() >= S.wake.until) {
        stopWakeTimers();
        S.wake.timedOut = true;
        renderWake();
        return;
      }
      var el = $('wakeStatusText');
      if (el) el.textContent = wakeWaitLine();
    }, 500);
    pollWake();
  }

  function pollWake() {
    if (!S.wake.targetId || S.wake.timedOut) return;
    if (Date.now() >= S.wake.until) {
      stopWakeTimers();
      S.wake.timedOut = true;
      renderWake();
      return;
    }
    if (S.conn !== 'online') {
      stopWakeTimers();
      S.wake.timedOut = true;
      renderWake();
      return;
    }
    rpc('system.info', {}).then(function (r) {
      if (!S.wake.targetId) return;
      if (r) S.info = r;
      var hit = null;
      wakeTargets().forEach(function (x) { if (x.id === S.wake.targetId) hit = x; });
      if (hit && hit.online === true) {
        var nm = hit.name || S.wake.targetName || 'The PC';
        clearWakeWait();
        S.wake.last = 'Last wake: ' + nm + ' is online';
        toast(nm + ' is online');
        renderPower();
        renderHome();
        return;
      }
      renderWake();
      S.wake.pollTimer = setTimeout(pollWake, 2500);
    }).catch(function () {
      if (!S.wake.targetId) return;
      S.wake.pollTimer = setTimeout(pollWake, 2500);
    });
  }

  function sendWake(targetId) {
    if (!targetId || S.wake.busy) return;
    if (S.conn !== 'online') { toast('Not connected to the PC'); return; }
    if (!hasScope('power')) { toast('This phone does not have the power scope'); return; }
    var t = null;
    wakeTargets().forEach(function (x) { if (x.id === targetId) t = x; });
    var name = t ? t.name : 'PC';
    S.wake.busy = true;
    renderWake();
    rpc('power.wol', { target_id: targetId }).then(function (r) {
      S.wake.busy = false;
      if (!r || r.ok === false) { toast((r && r.hint) || 'Wake failed'); renderWake(); return; }
      clearWakeWait();
      S.wake.targetId = r.target_id || targetId;
      S.wake.targetName = (r.name && r.name !== 'This PC') ? r.name : name;
      S.wake.until = Date.now() + WAKE_WAIT_MS;
      S.wake.timedOut = false;
      S.wake.last = 'Last wake: ' + S.wake.targetName + ' · magic packet sent';
      toast('Magic packet sent — waiting for ' + S.wake.targetName + ' to appear');
      startWakeTimers();
      renderPower();
      renderHome();
    }).catch(function (e) {
      S.wake.busy = false;
      toast(errText(e));
      renderWake();
    });
  }

  function sheetTitle(action) {
    var n = pcName();
    if (action === 'shutdown') return 'Shut down ' + n + '?';
    if (action === 'restart') return 'Restart ' + n + '?';
    if (action === 'sleep') return 'Put ' + n + ' to sleep?';
    if (action === 'lock') return 'Lock ' + n + '?';
    return 'Run ' + action + ' on ' + n + '?';
  }
  var sheetTimer = null;
  function openSheet() {
    S.sheetOpen = true;
    $('sheetBack').hidden = false;
    var sh = $('powerSheet');
    sh.classList.add('open');
    sh.setAttribute('aria-hidden', 'false');
    $('sheetConfirm').textContent = 'Do it now';
    paintSheet();
    if (!sheetTimer) sheetTimer = setInterval(paintSheet, 200);
    updateControls();
  }
  function closeSheet() {
    S.sheetOpen = false;
    var back = $('sheetBack'); if (back) back.hidden = true;
    var sh = $('powerSheet');
    if (sh) { sh.classList.remove('open'); sh.setAttribute('aria-hidden', 'true'); }
    if (sheetTimer) { clearInterval(sheetTimer); sheetTimer = null; }
    S.power.ticket = null;
    updateControls();
  }
  function paintSheet() {
    if (!S.sheetOpen) return;
    var left = Math.max(0, S.power.deadline - Date.now());
    var secs = Math.max(0, Math.ceil(left / 1000));
    var ttl = Math.max(1000, Number(S.power.ttl) || 10000);
    var pct = Math.max(0, Math.min(100, Math.round(left / ttl * 100)));
    $('sheetRing').style.setProperty('--ring', pct + '%');
    $('sheetSecs').textContent = String(secs);
    $('sheetTitle').textContent = sheetTitle(S.power.action);
  }

  function requestPower(action) {
    if (S.conn !== 'online') { toast('Not connected to the PC'); return; }
    if (!hasScope('power')) { toast('This phone does not have the power scope'); return; }
    if (S.power.busy || S.sheetOpen) return;
    S.power.busy = true;
    updateControls();
    rpc('power.request', { action: action }).then(function (r) {
      if (r && r.ok === false && r.need_confirm) {
        var n = Number(r.active_transfers) || 1;
        var verb = POWER_LABEL[action] || action;
        var yes = window.confirm(n + (n === 1 ? ' transfer is' : ' transfers are') + ' still running on the PC. ' + verb + ' anyway?');
        if (!yes) { S.power.busy = false; updateControls(); return null; }
        return rpc('power.request', { action: action, confirm_active: true });
      }
      return r;
    }).then(function (r) {
      S.power.busy = false;
      if (!r) { updateControls(); return; }
      if (r.ok === false) { toast(r.hint || 'Power request refused'); updateControls(); return; }
      S.power.ticket = r.ticket || r.id || null;
      S.power.action = r.action || action;
      S.power.ttl = Math.max(1000, Number(r.ttl_ms) || 10000);
      S.power.deadline = Date.now() + S.power.ttl;
      S.power.lastTicket = null;
      openSheet();
    }).catch(function (e) {
      S.power.busy = false;
      toast(errText(e));
      updateControls();
    });
  }

  function cancelPower() {
    var ticket = S.power.ticket;
    var label = POWER_LABEL[S.power.action] || 'Power action';
    closeSheet();
    rpc('power.cancel', { ticket: ticket }).then(function () {
      toast(label + ' cancelled');
    }).catch(function (e) {
      toast(errText(e));
    });
  }

  function confirmPower() {
    var ticket = S.power.ticket;
    var action = S.power.action;
    var label = POWER_LABEL[action] || 'Power action';
    $('sheetConfirm').disabled = true;
    rpc('power.confirm', { ticket: ticket }).then(function (r) {
      $('sheetConfirm').disabled = false;
      closeSheet();
      if (r && r.ok === false) { toast(r.hint || 'Nothing to confirm'); return; }
      S.power.last = 'Last action: ' + label.toLowerCase() + ' · confirmed now';
      if (r && r.simulated) toast(label + ' sent (simulation mode on the PC)');
      else if (r && r.executed === false) toast(label + ' not executed' + (r.detail ? ': ' + r.detail : ''));
      else toast(label + ' sent to the PC');
      renderPower();
    }).catch(function (e) {
      $('sheetConfirm').disabled = false;
      toast(errText(e));
    });
  }

  function onPowerTick(p) {
    if (!S.sheetOpen || !S.power.ticket || !p) return;
    if (p.ticket !== S.power.ticket) return;
    S.power.deadline = Date.now() + Math.max(0, Number(p.remaining_ms) || 0);
    paintSheet();
  }
  function onPowerDone(p) {
    if (!p) return;
    if (!S.power.ticket || p.ticket !== S.power.ticket) return;
    if (S.power.lastTicket === p.ticket) return;
    S.power.lastTicket = p.ticket;
    var label = POWER_LABEL[p.action] || 'Power action';
    closeSheet();
    if (p.cancelled) toast(label + ' cancelled');
    else if (p.simulated) toast(label + ' requested (simulation mode on the PC)');
    else if (p.executed) toast(label + ' sent to the PC');
    else toast(label + ' not executed' + (p.detail ? ': ' + p.detail : ''));
    S.power.last = 'Last action: ' + label.toLowerCase() + (p.cancelled ? ' · cancelled' : ' · just now');
    renderPower();
  }
  function onPowerCancelled(p) { if (p && S.power.ticket && p.ticket === S.power.ticket) onPowerDone(p); }

  // ---------------------------------------------------------------- screen view (Phase 9)

  function screenCaps() {
    var s = (S.info && S.info.screen) || null;
    if (s) return s;
    return { available: true, backend: '', width: 1280, height: 720, fps: 4, reason: '' };
  }
  function screenAvailable() {
    if (!S.info) return true;
    return screenCaps().available !== false;
  }
  function svWhy() {
    if (!S.pc) return 'Pair a PC first.';
    if (S.conn !== 'online') return 'Not connected to the PC — screen view needs a live connection.';
    if (!hasScope('screen_view')) return 'Screen view is off for this phone. On the PC open YConnect \u2192 Devices \u2192 Manage \u2192 turn on Screen view (it is never granted at pairing).';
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
  function svClearTimers() {
    if (S.sv.timer) { clearInterval(S.sv.timer); S.sv.timer = null; }
  }
  function svStartTimers() {
    svClearTimers();
    S.sv.timer = setInterval(svWatch, 400);
  }
  function svRevokeImg() {
    if (S.sv.imgUrl) { try { URL.revokeObjectURL(S.sv.imgUrl); } catch (e) { } S.sv.imgUrl = null; }
    var img = $('svImg');
    if (img) { try { img.removeAttribute('src'); } catch (e) { } }
  }
  function svReset(reason, extraHint) {
    var was = S.sv.state === 'active' || S.sv.state === 'pending';
    svClearTimers();
    svRevokeImg();
    S.sv.state = 'idle';
    S.sv.busy = false;
    S.sv.frames = 0;
    S.sv.bytes = 0;
    S.sv.fps = 0;
    S.sv.frameTimes = [];
    S.sv.lastFrameAt = 0;
    S.sv.reqId = '';
    S.sv.error = '';
    if (reason !== 'stalled') S.sv.stalled = false;
    if (was) {
      if (reason === 'offline') toast('Screen view stopped — connection lost');
      else if (reason === 'server') toast(extraHint || 'Screen view stopped');
      else if (reason === 'denied') toast(extraHint || 'Screen view was declined on the PC');
      else if (reason === 'user') toast('Screen view stopped');
    }
    renderScreenView();
  }
  function svActivate(p) {
    S.sv.state = 'active';
    S.sv.busy = false;
    S.sv.stalled = false;
    S.sv.error = '';
    S.sv.since = (p && p.since) || Date.now();
    S.sv.width = Number((p && p.width) || screenCaps().width) || 1280;
    S.sv.height = Number((p && p.height) || screenCaps().height) || 720;
    S.sv.fpsCap = Number((p && p.fps) || screenCaps().fps) || 4;
    S.sv.frames = 0;
    S.sv.bytes = 0;
    S.sv.fps = 0;
    S.sv.frameTimes = [];
    S.sv.lastFrameAt = Date.now();
    svStartTimers();
    renderScreenView();
  }
  function svStart() {
    if (S.sv.busy) return;
    if (S.sv.state === 'active' || S.sv.state === 'pending') return;
    var why = svWhy();
    if (why) { toast(why); renderScreenView(); return; }
    S.sv.busy = true;
    S.sv.stalled = false;
    S.sv.error = '';
    S.sv.state = 'starting';
    renderScreenView();
    rpc('screen.start', {}, 20000).then(function (r) {
      S.sv.busy = false;
      if (!r || r.ok === false) {
        S.sv.state = 'error';
        S.sv.error = (r && r.hint) || 'Could not start screen view';
        toast(S.sv.error);
        renderScreenView();
        return;
      }
      if (r.state === 'pending') {
        S.sv.state = 'pending';
        S.sv.reqId = String(r.id || '');
        renderScreenView();
        return;
      }
      if (r.state === 'active') {
        svActivate(r);
        toast('Screen view live — ' + pcName());
        return;
      }
      S.sv.state = 'error';
      S.sv.error = 'Unexpected answer from the PC';
      renderScreenView();
    }).catch(function (e) {
      S.sv.busy = false;
      S.sv.state = 'error';
      S.sv.error = errText(e);
      toast(S.sv.error);
      renderScreenView();
    });
  }
  function svStop(silent) {
    if (S.sv.state !== 'active' && S.sv.state !== 'pending') return;
    if (S.sv.busy) return;
    S.sv.busy = true;
    renderScreenView();
    rpc('screen.stop', {}, 6000).then(function () {
      svReset(silent ? 'silent' : 'user');
    }).catch(function () {
      svReset('offline');
    });
  }
  function onScreenState(p) {
    if (!p) return;
    if (p.state === 'active') {
      if (S.sv.state === 'pending' || S.sv.state === 'starting') {
        svActivate(p);
        toast('Screen view allowed — live');
      }
      return;
    }
    if (p.state === 'stopped') {
      if (S.sv.state === 'active' || S.sv.state === 'pending') {
        svReset(p.reason === 'user' ? 'silent' : 'server', p.hint || 'Screen view stopped');
      }
      return;
    }
    if (p.state === 'denied') {
      if (S.sv.state === 'pending' || S.sv.state === 'starting') {
        S.sv.state = 'denied';
        S.sv.busy = false;
        S.sv.reqId = '';
        S.sv.error = p.hint || 'The PC user declined screen view.';
        toast(S.sv.error);
        renderScreenView();
      }
    }
  }
  function onScreenFrame(blob) {
    if (S.sv.state !== 'active' || !blob) return;
    var url;
    try { url = URL.createObjectURL(blob); } catch (e) { return; }
    var img = $('svImg');
    if (img) img.src = url;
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
    var age = Date.now() - S.sv.lastFrameAt;
    if (age >= 5000 && !S.sv.stalled) {
      S.sv.stalled = true;
      svClearTimers();
      svRevokeImg();
      S.sv.state = 'idle';
      S.sv.busy = false;
      S.sv.frames = 0;
      S.sv.fps = 0;
      S.sv.lastFrameAt = 0;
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
    if (S.sv.state !== 'active') { st.hidden = true; return; }
    var age = Math.max(0, Date.now() - S.sv.lastFrameAt);
    var ageTxt = age < 1000 ? Math.round(age) + ' ms' : (age / 1000).toFixed(1) + ' s';
    st.hidden = false;
    st.textContent = S.sv.fps.toFixed(1) + ' fps \u00b7 ' + S.sv.width + '\u00d7' + S.sv.height + ' \u00b7 ' + S.sv.frames + ' frame' + (S.sv.frames === 1 ? '' : 's') + ' \u00b7 last frame ' + ageTxt + ' ago \u00b7 ' + fmtBytes(S.sv.bytes);
    if (tag) {
      if (S.sv.frames === 0) tag.textContent = 'WAITING FOR FIRST FRAME \u00b7 ' + S.sv.width + '\u00d7' + S.sv.height;
      else tag.textContent = 'LIVE \u00b7 ' + S.sv.width + '\u00d7' + S.sv.height + ' \u00b7 ' + S.sv.fps.toFixed(1) + ' fps';
    }
  }
  function setSvMode(mode) {
    if (mode !== 'view' && mode !== 'control') return;
    if (mode === 'control' && !S.remote.active) {
      toast('Start remote control first — Control needs an active remote session.');
      return;
    }
    S.sv.mode = mode;
    renderRemote();
  }
  function renderScreenView() {
    if (!$('svCard')) return;
    var chip = $('svChip'), sub = $('svSub'), stage = $('svStage'), msg = $('svMsg');
    var stats = $('svStats'), stalled = $('svStalled'), startBtn = $('svStartBtn'), stopBtn = $('svStopBtn');
    var card = $('svCard'), modeNote = $('svModeNote');
    var state = S.sv.state;
    var active = state === 'active';
    var pending = state === 'pending' || state === 'starting';
    var why = svWhy();
    var can = !why;
    if (card) card.classList.toggle('live', active);
    if (chip) {
      chip.textContent = svStateWord();
      var ccls = 'chip ';
      if (active) ccls += 'live';
      else if (state === 'error' || state === 'denied') ccls += 'warn';
      else ccls += 'muted';
      chip.className = ccls;
    }
    if (sub) {
      if (active) sub.textContent = 'Live from ' + pcName() + ' — ' + S.sv.width + '\u00d7' + S.sv.height + ' JPEG, up to ' + S.sv.fpsCap + ' fps';
      else if (state === 'pending') sub.textContent = 'Waiting for you to allow screen view on ' + pcName() + '\u2026';
      else if (state === 'starting') sub.textContent = 'Asking ' + pcName() + '\u2026';
      else if (state === 'denied') sub.textContent = 'Declined on the PC';
      else if (state === 'error') sub.textContent = 'Could not start screen view';
      else if (!can) sub.textContent = 'Unavailable';
      else sub.textContent = 'Off — nothing is captured until you tap Show PC screen';
    }
    if (stage) stage.hidden = !active;
    if (stalled) stalled.hidden = !S.sv.stalled;
    if (msg) {
      var mtext = '', mcls = '';
      if (active) { mtext = ''; }
      else if (pending) { mtext = state === 'pending' ? 'Allow it on the PC: a prompt appeared there. Nothing is captured until the PC user taps Allow.' : 'Contacting the PC\u2026'; }
      else if (state === 'denied' || state === 'error') { mtext = S.sv.error || 'Screen view could not start.'; mcls = 'err'; }
      else if (!can) { mtext = why; mcls = 'warn'; }
      else if (S.sv.stalled) { mtext = 'Tap Show PC screen to try again.'; }
      msg.hidden = !mtext;
      msg.className = 'sv-msg ' + mcls;
      msg.textContent = mtext;
    }
    if (stats) { if (!active) stats.hidden = true; else paintSvStats(); }
    if (startBtn) {
      startBtn.hidden = active || pending;
      startBtn.disabled = !!why || S.sv.busy;
      startBtn.innerHTML = '<svg class="ic"><use href="#i-eye"/></svg> ' + (state === 'denied' || state === 'error' || S.sv.stalled ? 'Try again' : 'Show PC screen');
    }
    if (stopBtn) {
      stopBtn.hidden = !(active || pending);
      stopBtn.disabled = S.sv.busy;
    }
    $$('#svMode button').forEach(function (b) {
      var on = b.dataset.svmode === S.sv.mode;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    if (modeNote) {
      if (S.sv.mode === 'control') modeNote.textContent = 'Control mode — the trackpad, keys and paste below drive ' + pcName() + '.';
      else modeNote.textContent = 'View only — switch to Control (needs an active remote session) to use the trackpad and keys.';
    }
  }

  // ---------------------------------------------------------------- remote control

  var PAD_SENS = 1.6;
  var padState = { pointers: new Map(), last: null, moved: false, downAt: 0, multi: false, scrollLast: null, queued: null, raf: 0, scrollAcc: 0 };

  function remoteCaps() {
    var r = (S.info && S.info.remote) || null;
    if (r) return r;
    return { available: true, backend: '', reason: '' };
  }
  function remoteAvailable() {
    if (!S.info) return true;
    return remoteCaps().available !== false;
  }
  function remoteCanDrive() {
    return S.conn === 'online' && hasScope('remote') && remoteAvailable() && S.remote.active && S.sv.mode === 'control';
  }
  function remoteWhy() {
    if (!S.pc) return 'Pair a PC first.';
    if (S.conn !== 'online') return 'Not connected to the PC — remote control needs a live connection.';
    if (!hasScope('remote')) return 'This phone does not have the remote scope. Grant remote on the PC (or re-pair).';
    if (!remoteAvailable()) return remoteCaps().reason || 'This PC does not support synthetic input.';
    return '';
  }
  function sendInput(kind, extra) {
    if (!remoteCanDrive()) return;
    var params = { kind: kind };
    if (extra) {
      for (var k in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, k)) params[k] = extra[k];
      }
    }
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
      else if (e.code === 'scope_denied') { remoteEnded('ended'); toast(e.hint || 'Remote scope is required'); }
    });
  }

  function remoteStart() {
    if (S.remote.busy) return;
    var why = remoteWhy();
    if (why) { toast(why); return; }
    S.remote.busy = true;
    renderRemote();
    rpc('remote.start', {}, 12000).then(function (r) {
      S.remote.busy = false;
      if (!r || r.ok === false) {
        S.remote.lastError = (r && r.hint) || 'Could not start remote control';
        toast(S.remote.lastError);
        renderRemote();
        return;
      }
      S.remote.active = true;
      S.remote.backend = r.backend || '';
      S.remote.since = r.since || Date.now();
      S.remote.mods = [];
      S.remote.lastEnded = '';
      S.remote.lastError = '';
      S.remote.sent = 0;
      S.sv.mode = 'control';
      toast('Remote session live — driving ' + pcName());
      renderRemote();
    }).catch(function (e) {
      S.remote.busy = false;
      toast(errText(e));
      renderRemote();
    });
  }

  function remoteStop() {
    if (S.remote.busy) return;
    S.remote.busy = true;
    renderRemote();
    rpc('remote.stop', {}, 6000).then(function () {
      S.remote.busy = false;
      remoteEnded('user');
    }).catch(function () {
      S.remote.busy = false;
      remoteEnded('offline');
    });
  }

  function remoteEnded(reason) {
    var was = S.remote.active || S.remote.busy;
    S.remote.active = false;
    S.remote.mods = [];
    S.remote.busy = false;
    S.sv.mode = 'view';
    cancelPadGesture();
    if (!was) { renderRemote(); return; }
    S.remote.lastEnded = reason || 'ended';
    var msg = 'Remote session ended';
    if (reason === 'helper_died') msg = 'Remote session ended — the PC input helper stopped unexpectedly.';
    else if (reason === 'desktop') msg = 'Remote session ended from the PC.';
    else if (reason === 'idle') msg = 'Remote session ended after 10 minutes without input.';
    else if (reason === 'revoked') msg = 'Remote session ended — this phone was revoked.';
    else if (reason === 'user') msg = 'Remote session stopped';
    else if (reason === 'offline') msg = 'Remote session ended — connection lost';
    toast(msg);
    renderRemote();
  }

  function remoteKey(vk) {
    if (!remoteCanDrive()) return;
    var mods = (S.remote.mods || []).slice();
    S.remote.mods = [];
    sendInput('key', { vk: vk, mods: mods });
    renderRemote();
  }

  function remoteToggleMod(name) {
    if (!remoteCanDrive()) return;
    var i = S.remote.mods.indexOf(name);
    if (i >= 0) S.remote.mods.splice(i, 1);
    else S.remote.mods.push(name);
    renderRemote();
  }

  function remotePaste() {
    if (!remoteCanDrive() || S.remote.busy) return;
    var ta = $('remoteText');
    var text = ta ? String(ta.value || '') : '';
    if (!text) { toast('Type the text to paste on the PC first'); return; }
    if (text.length > 50000) { toast('Text is too long (50000 characters max)'); return; }
    S.remote.busy = true;
    renderRemote();
    rpc('clipboard.paste', { text: text }, 8000).then(function (r) {
      S.remote.busy = false;
      if (!r || r.ok === false) {
        if (r && r.error === 'helper_died') { remoteEnded('helper_died'); return; }
        toast((r && r.hint) || 'Paste failed');
        renderRemote();
        return;
      }
      if (r.dropped) { toast('Rate limited — paste dropped'); renderRemote(); return; }
      toast('Pasted ' + text.length + ' character' + (text.length === 1 ? '' : 's') + ' on ' + pcName());
      renderRemote();
    }).catch(function (e) {
      S.remote.busy = false;
      if (e && e.code === 'conflict') remoteEnded('ended');
      else if (e && e.code === 'helper_died') remoteEnded('helper_died');
      else toast(errText(e));
      renderRemote();
    });
  }

  function renderRemote() {
    if (!$('remoteStatus')) return;
    renderScreenView();
    var online = S.conn === 'online';
    var available = remoteAvailable();
    var active = S.remote.active;
    var chip = $('remoteChip'), st = $('remoteStatus'), un = $('remoteUnavailable'), body = $('remoteBody');
    var startBtn = $('remoteStartBtn'), stopBtn = $('remoteStopBtn');
    var why = remoteWhy();
    if (!available) {
      un.hidden = false;
      $('remoteWhy').textContent = remoteCaps().reason || 'This PC does not support synthetic input.';
      body.hidden = true;
      st.hidden = true;
      chip.textContent = 'Unavailable';
      chip.className = 'chip muted';
      return;
    }
    un.hidden = true;
    body.hidden = false;
    if (active) {
      chip.textContent = 'LIVE';
      chip.className = 'chip live';
      st.hidden = false;
      st.className = 'remote-status on';
      st.innerHTML = '<span class="live"><i></i> LIVE</span><div><b>Controlling ' + esc(pcName()) + '</b><small>Trackpad, keys and paste go straight to the PC until you stop. Closing this tab also stops the session.</small></div>';
    } else {
      chip.textContent = 'Idle';
      chip.className = 'chip muted';
      st.hidden = false;
      st.className = 'remote-status' + (why ? ' off' : '');
      st.innerHTML = '<div><b>' + (why ? 'Remote control is off' : 'Ready') + '</b><small>' + esc(why || 'Tap Start remote control to move the PC cursor and type from this phone.') + '</small></div>';
    }
    if (startBtn) { startBtn.hidden = active; startBtn.disabled = !!why || S.remote.busy; }
    if (stopBtn) { stopBtn.hidden = !active; stopBtn.disabled = S.remote.busy; }
    var drive = remoteCanDrive();
    $$('[data-remote-key],[data-remote-click],[data-remote-mod]').forEach(function (b) { b.disabled = !drive; });
    var mods = S.remote.mods || [];
    $$('[data-remote-mod]').forEach(function (b) { b.classList.toggle('on', mods.indexOf(b.dataset.remoteMod) >= 0); });
    var ta = $('remoteText'), pb = $('remotePasteBtn');
    if (ta) ta.disabled = !drive;
    if (pb) pb.disabled = !drive || S.remote.busy;
    var pad = $('trackpad'), lab = $('tpLabel');
    if (pad) pad.classList.toggle('live', drive);
    if (lab) {
      if (drive) lab.textContent = 'LIVE · drag, tap, two-finger scroll';
      else if (!online) lab.textContent = 'Not connected to the PC';
      else if (active) lab.textContent = 'View only — switch to Control to use the trackpad';
      else lab.textContent = 'Start remote control to use the trackpad';
    }
  }

  function cancelPadGesture() {
    padState.pointers.clear();
    padState.last = null;
    padState.moved = false;
    padState.multi = false;
    padState.scrollLast = null;
    padState.queued = null;
    padState.scrollAcc = 0;
    if (padState.raf) { cancelAnimationFrame(padState.raf); padState.raf = 0; }
  }
  function padAverageY() {
    var sum = 0, n = 0;
    padState.pointers.forEach(function (p) { sum += p.y; n++; });
    return n ? sum / n : 0;
  }
  function flushPad() {
    padState.raf = 0;
    if (!remoteCanDrive()) { padState.queued = null; padState.scrollAcc = 0; return; }
    if (padState.queued) {
      var q = padState.queued;
      padState.queued = null;
      var dx = Math.round(q.dx), dy = Math.round(q.dy);
      if (dx !== 0 || dy !== 0) sendInput('move', { dx: dx, dy: dy });
    }
    if (padState.scrollAcc !== 0 && Math.abs(padState.scrollAcc) >= 8) {
      var notches = Math.round(padState.scrollAcc / 24);
      if (notches === 0) notches = padState.scrollAcc > 0 ? 1 : -1;
      padState.scrollAcc = 0;
      sendInput('scroll', { dy: Math.max(-30, Math.min(30, notches)) });
    }
  }
  function schedulePadFlush() {
    if (!padState.raf) padState.raf = requestAnimationFrame(flushPad);
  }

  function bindTrackpad() {
    var pad = $('trackpad');
    if (!pad) return;
    pad.addEventListener('pointerdown', function (e) {
      if (!remoteCanDrive()) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      e.preventDefault();
      try { pad.setPointerCapture(e.pointerId); } catch (err) { }
      padState.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (padState.pointers.size === 1) {
        padState.last = [e.clientX, e.clientY];
        padState.moved = false;
        padState.multi = false;
        padState.downAt = performance.now();
        padState.scrollAcc = 0;
      } else {
        padState.multi = true;
        padState.moved = true;
        padState.queued = null;
        padState.scrollLast = padAverageY();
      }
    });
    pad.addEventListener('pointermove', function (e) {
      if (!remoteCanDrive()) return;
      if (!padState.pointers.has(e.pointerId)) return;
      padState.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (padState.pointers.size >= 2) {
        var avg = padAverageY();
        if (padState.scrollLast !== null) {
          padState.scrollAcc += (avg - padState.scrollLast) * 0.9;
        }
        padState.scrollLast = avg;
        schedulePadFlush();
        return;
      }
      if (padState.multi || !padState.last) return;
      var dx = e.clientX - padState.last[0];
      var dy = e.clientY - padState.last[1];
      if (Math.abs(dx) + Math.abs(dy) > 1) padState.moved = true;
      padState.last = [e.clientX, e.clientY];
      var q = padState.queued || { dx: 0, dy: 0 };
      q.dx += dx * PAD_SENS;
      q.dy += dy * PAD_SENS;
      padState.queued = q;
      schedulePadFlush();
    });
    function padUp(e) {
      if (!padState.pointers.has(e.pointerId)) return;
      padState.pointers.delete(e.pointerId);
      try { pad.releasePointerCapture(e.pointerId); } catch (err) { }
      if (padState.pointers.size === 0) {
        var wasTap = !padState.multi && !padState.moved && (performance.now() - padState.downAt) < 350;
        padState.last = null;
        padState.multi = false;
        padState.moved = false;
        padState.scrollLast = null;
        if (wasTap && remoteCanDrive()) sendInput('click', { button: 'left' });
      } else if (padState.pointers.size === 1) {
        var rest = null;
        padState.pointers.forEach(function (p) { rest = p; });
        if (rest) padState.last = [rest.x, rest.y];
        padState.moved = true;
        padState.scrollLast = null;
      }
    }
    pad.addEventListener('pointerup', padUp);
    pad.addEventListener('pointercancel', padUp);
    pad.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  }

  // ---------------------------------------------------------------- pair screen

  function renderPair() {
    if (!$('pairCurrent')) return;
    var hasPc = !!S.pc;
    $('pairCurrent').hidden = !hasPc;
    $('pairAnotherWrap').hidden = !hasPc;
    $('pairOnboard').hidden = hasPc && !S.pendingPair;
    $('pairBack').style.visibility = hasPc ? 'visible' : 'hidden';
    $('pairChip').textContent = hasPc ? 'PAIRED' : 'PAIR';
    if (hasPc) {
      $('pcName').textContent = pcName();
      $('pcAddr').textContent = S.pc.host + ':' + S.pc.port + ' · ' + connWord().toLowerCase();
      $('pcFp').textContent = 'Ed25519 ' + fpGroups(S.pc.pcPub);
      var tag = $('pcStateTag');
      tag.textContent = S.conn === 'online' ? 'ONLINE' : 'OFFLINE';
      tag.style.background = S.conn === 'online' ? 'var(--lime)' : '#E2DED1';
      $('pcScopes').innerHTML = KNOWN_SCOPES.map(function (s) {
        var on = hasScope(s);
        return '<span class="scope-chip' + (on ? ' on' : '') + '">' + esc(s) + (on ? '' : ' · off') + '</span>';
      }).join('');
    }
    var st = $('pairStatus');
    if (S.pendingPair && !S.pairFailed) {
      st.hidden = false;
      st.className = 'pairstatus waiting';
      if (S.pairSent) {
        var extra = S.pairingOpen === false ? ' No pairing window looks open on the PC right now — press Pair device on the PC first.' : '';
        st.innerHTML = '<span class="spinner"></span><div><b>Waiting for approval on ' + esc(S.pendingPair.host) + '</b><small>Tap “Allow this device” in the YConnect window on the PC. The pairing window stays open for 3 minutes.' + extra + '</small></div>';
      } else {
        st.innerHTML = '<span class="spinner"></span><div><b>Connecting to ' + esc(S.pendingPair.host) + '…</b><small>Sending the pairing request to YConnect on the PC. Keep the pairing window open there.</small></div>';
      }
    } else if (S.pairFailed) {
      st.hidden = false;
      st.className = 'pairstatus error';
      st.innerHTML = '<svg class="ic"><use href="#i-alert"/></svg><div><b>Pairing failed</b><small>' + esc(S.pairFailed.hint) + '</small></div>';
    } else {
      st.hidden = true;
      st.innerHTML = '';
    }
  }

  function parseHash() {
    var raw = String(location.hash || '').replace(/^#/, '');
    if (!raw) return;
    var q;
    try { q = new URLSearchParams(raw); } catch (e) { return; }
    var token = q.get('pair');
    if (!token) return;
    var host = q.get('host') || location.hostname || '';
    var port = q.get('port') || (S.ping && S.ping.ws_port) || '47802';
    var code = String(q.get('code') || '').trim();
    var pub = String(q.get('pub') || '').trim().toLowerCase();
    S.pendingPair = { token: token, code: code, host: host, port: String(port), pub: pub };
    S.pairFailed = null;
    S.pairSent = false;
    S.pairTries = 0;
    // The token lives in the fragment; clear it so it is not left in the bar.
    try { history.replaceState(null, '', location.pathname + location.search); }
    catch (e) { try { location.hash = ''; } catch (e2) { } }
  }

  function submitManual(host, port, code) {
    host = String(host || '').trim();
    port = String(port || '').trim() || '47802';
    code = String(code || '').replace(/\D/g, '');
    if (!host) { toast('Enter the PC address (its IP on the Wi-Fi)'); return; }
    if (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535) { toast('Enter a valid WS port (usually 47802)'); return; }
    if (code.length !== 6) { toast('The pairing code is 6 digits'); return; }
    S.pendingPair = { token: '', code: code, host: host, port: port, pub: '' };
    S.pairFailed = null;
    S.pairSent = false;
    S.pairTries = 0;
    S.backoff = 1000;
    setConn('pairing');
    connect();
    renderPair();
  }

  function forgetPc() {
    if (!window.confirm('Forget ' + pcName() + ' on this phone? You will need a new pairing code to connect again.')) return;
    S.wsGen++;
    if (S.ws) { try { S.ws.onclose = null; S.ws.close(); } catch (e) { } S.ws = null; S.wsOpen = false; }
    failAllPending({ code: 'offline', hint: 'Forgotten' });
    S.pc = null; S.info = null; S.files = []; S.active = []; S.queue = [];
    S.authFailed = null; S.pairFailed = null; S.pendingPair = null; S.latency = null;
    savePc();
    // The PC pins the phone by public key, so forgetting the PC also rotates
    // the phone key: pairing again becomes a fresh device instead of hitting
    // "already paired" on the PC. Revoke the old device on the PC if needed.
    try { localStorage.removeItem(LS_SEED); } catch (e) { }
    S.id = loadOrCreatePhoneKey();
    closeSheet();
    setConn('unpaired');
    showScreen('pair');
    renderAll();
  }

  // ---------------------------------------------------------------- websocket client

  function clearReconnect() {
    if (S.reconnectTimer) { clearTimeout(S.reconnectTimer); S.reconnectTimer = null; }
  }
  function scheduleReconnect(delay) {
    clearReconnect();
    S.reconnectTimer = setTimeout(function () { S.reconnectTimer = null; connect(); }, Math.max(50, delay));
  }
  function failAllPending(err) {
    S.pending.forEach(function (p) { clearTimeout(p.timer); try { p.rej(err); } catch (e) { } });
    S.pending.clear();
  }

  function connect() {
    clearReconnect();
    var target = S.pendingPair || S.pc;
    if (!target) { setConn('unpaired'); return; }
    var host = String(target.host || '');
    var port = String(target.port || '47802');
    if (!host) { setConn('unpaired'); return; }
    S.wsScheme = 'ws';
    var url = S.wsScheme + '://' + host + ':' + port;
    var gen = ++S.wsGen;
    if (S.ws) { try { S.ws.onclose = null; S.ws.close(); } catch (e) { } S.ws = null; S.wsOpen = false; }
    S.pairSent = false;
    setConn(S.pendingPair ? 'pairing' : 'connecting');
    var sock;
    try { sock = new WebSocket(url); }
    catch (e) { onSocketClosed(gen); return; }
    S.ws = sock;
    sock.binaryType = 'blob';
    sock.onopen = function () { if (gen !== S.wsGen) return; S.wsOpen = true; };
    sock.onmessage = function (ev) { if (gen !== S.wsGen) return; onMessage(ev); };
    sock.onclose = function () { onSocketClosed(gen); };
    sock.onerror = function () { /* onclose always follows */ };
  }

  function onSocketClosed(gen) {
    if (gen !== S.wsGen) return;
    S.ws = null; S.wsOpen = false;
    failAllPending({ code: 'offline', hint: 'Connection closed' });
    if (S.remote.active || S.remote.busy) remoteEnded('offline');
    if (S.sv.state === 'active' || S.sv.state === 'pending' || S.sv.state === 'starting') svReset('offline');
    if (S.pendingPair) {
      if (S.pairFailed) { setConn('pair_error'); return; }
      S.pairSent = false;
      S.pairTries++;
      if (S.pairTries > 4) {
        S.pairFailed = { code: 'unreachable', hint: 'Could not reach ' + S.pendingPair.host + ':' + S.pendingPair.port + '. Check the address, that both devices are on the same Wi-Fi, and that Trusted LAN mode is on.' };
        setConn('pair_error');
        renderPair();
        return;
      }
      setConn('pairing');
      renderPair();
      scheduleReconnect(Math.min(4000, 600 * S.pairTries));
      return;
    }
    if (!S.pc) { setConn('unpaired'); return; }
    if (S.authFailed) { setConn('denied'); return; }
    setConn('offline');
    refreshPing();
    scheduleReconnect(S.backoff);
    S.backoff = Math.min(10000, Math.max(1000, S.backoff * 2));
  }

  // Re-reads /api/ping so the offline banner can tell "Trusted LAN is off"
  // apart from "PC unreachable / wrong network".
  function refreshPing() {
    if (typeof fetch !== 'function') return;
    fetch('/api/ping', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
      if (j && j.ok) { S.ping = j; renderBanner(); }
    }).catch(function () { });
  }

  function rpc(method, params, timeoutMs) {
    return new Promise(function (res, rej) {
      if (!S.ws || !S.wsOpen || S.ws.readyState !== 1) { rej({ code: 'offline', hint: 'Not connected to the PC' }); return; }
      var id = String(S.nextId++);
      var t = (typeof timeoutMs === 'number') ? timeoutMs : 20000;
      var timer = setTimeout(function () {
        if (S.pending.has(id)) { S.pending.delete(id); rej({ code: 'timeout', hint: 'The PC did not answer in time' }); }
      }, t);
      S.pending.set(id, { res: res, rej: rej, timer: timer });
      try { S.ws.send(JSON.stringify({ id: id, method: method, params: params || {} })); }
      catch (e) { clearTimeout(timer); S.pending.delete(id); rej({ code: 'offline', hint: 'Could not send to the PC' }); }
    });
  }

  function onMessage(ev) {
    if (typeof ev.data !== 'string') {
      // Binary WS frames are JPEG screen-view frames (Phase 9).
      onScreenFrame(ev.data);
      return;
    }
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
    S.pairingOpen = p.pairing_open === true;
    if (S.pendingPair) { doPair(nonce); return; }
    if (S.pc) { doAuth(nonce); return; }
    try { S.ws.close(); } catch (e) { }
  }

  function doAuth(nonce) {
    setConn('auth');
    var sig;
    try { sig = signHex(nonce); }
    catch (e) { S.authFailed = { code: 'internal', hint: 'Could not sign the challenge on this phone' }; setConn('denied'); return; }
    rpc('auth.response', { device: S.pc.deviceId, sig: sig }).then(function (r) {
      r = r || {};
      S.pc.token = String(r.http_token || S.pc.token || '');
      if (Array.isArray(r.scopes)) S.pc.scopes = r.scopes;
      S.authFailed = null;
      S.backoff = 1000;
      savePc();
      onOnline();
    }).catch(function (e) {
      if (e && (e.code === 'auth_failed' || e.code === 'token_expired')) {
        S.authFailed = e;
        setConn('denied');
      }
      // offline/timeout: the socket close handler schedules a reconnect
    });
  }

  // Forgets the current socket without calling close(): the PC closes the
  // pairing socket itself right after its final reply, and a client close()
  // racing that frame makes Chrome log "Close received after close".
  function dropSocket() {
    S.wsGen++;
    if (S.ws) {
      try { S.ws.onopen = null; S.ws.onmessage = null; S.ws.onclose = null; S.ws.onerror = null; } catch (e) { }
      S.ws = null; S.wsOpen = false;
    }
  }

  function pairFail(e) {
    S.pairFailed = { code: (e && e.code) || 'error', hint: errText(e) };
    S.pairSent = false;
    dropSocket();
    failAllPending({ code: 'offline', hint: 'Pairing failed' });
    setConn('pair_error');
    renderPair();
  }

  function doPair(nonce) {
    var pp = S.pendingPair;
    if (!pp) return;
    setConn('pairing');
    var sig;
    try { sig = signHex(nonce); }
    catch (e) { pairFail({ code: 'internal', hint: 'Could not sign the challenge on this phone' }); return; }
    S.pairSent = true;
    renderPair();
    // The PC holds pair.begin until the window expires (3 min) or the user
    // allows it, so the client timeout must outlast the window.
    rpc('pair.begin', {
      token: pp.token || '', code: pp.code, phone_pub: S.id.pubHex,
      name: phoneName(), platform: 'web', sig: sig
    }, 210000).then(function (r) {
      if (!S.pendingPair) return;
      if (!r || r.ok === false) { pairFail(r || { code: 'error', hint: 'Pairing failed' }); return; }
      var pcPub = String(r.pc_pub || '').toLowerCase();
      if (pp.pub && pcPub !== pp.pub) {
        pairFail({ code: 'identity_mismatch', hint: 'The PC key does not match the QR code. Pairing stopped.' });
        return;
      }
      var tok = String(r.token || pp.token || '');
      var transcript = 'yconnect-pair-v1|' + tok + '|' + pcPub + '|' + S.id.pubHex + '|' + pp.code;
      var ok = false;
      try {
        ok = nacl.sign.detached.verify(utf8Bytes(transcript), hexToBytes(String(r.transcript_sig || '')), hexToBytes(pcPub));
      } catch (e) { ok = false; }
      if (!ok) {
        pairFail({ code: 'bad_transcript', hint: 'The PC signature on the pairing transcript is invalid. Pairing stopped.' });
        return;
      }
      S.pc = {
        host: pp.host, port: String(pp.port), pcPub: pcPub, name: '',
        deviceId: String(r.device_id || ''), token: String(r.http_token || ''),
        scopes: Array.isArray(r.scopes) ? r.scopes : []
      };
      savePc();
      S.pendingPair = null; S.pairFailed = null; S.authFailed = null;
      S.backoff = 300; S.pairTries = 0;
      // The PC closes the pairing socket right after this reply; detach it and
      // sign in on a fresh socket.
      dropSocket();
      failAllPending({ code: 'offline', hint: 'Paired' });
      toast('Paired with ' + pcName() + '. Waiting for approval was done on the PC.');
      showScreen('home');
      renderAll();
      setTimeout(connect, 150);
    }).catch(function (e) {
      if (e && e.code === 'offline') return; // socket closed: onclose retries
      pairFail(e);
    });
  }

  // ---------------------------------------------------------------- online hydration

  function onOnline() {
    setConn('online');
    refreshPing();
    refreshInfo();
    refreshTransfers();
    measurePing();
  }

  function refreshInfo() {
    if (S.conn !== 'online') return Promise.resolve();
    return rpc('system.info', {}).then(function (r) {
      var changed = JSON.stringify(r || null) !== JSON.stringify(S.info || null);
      S.info = r || null;
      if (r && r.name && S.pc && S.pc.name !== r.name) { S.pc.name = String(r.name); savePc(); }
      if (r && Array.isArray(r.scopes)) { S.pc.scopes = r.scopes; savePc(); }
      if (changed) renderAll();
      else { renderWake(); renderRelayRow(); renderRemote(); }
    }).catch(function () { });
  }

  function refreshTransfers() {
    if (S.conn !== 'online') return Promise.resolve();
    if (!hasScope('files')) { S.files = []; S.active = []; renderFiles(); renderHome(); return Promise.resolve(); }
    return rpc('transfer.list', {}).then(function (r) {
      S.files = (r && Array.isArray(r.files)) ? r.files : [];
      S.active = (r && Array.isArray(r.active)) ? r.active : [];
      renderFiles();
      renderHome();
    }).catch(function () { });
  }

  function measurePing() {
    if (S.conn !== 'online') return;
    var t0 = performance.now();
    rpc('system.hello', {}).then(function () {
      S.latency = Math.max(1, Math.round(performance.now() - t0));
      renderHome();
    }).catch(function () { });
  }

  // ---------------------------------------------------------------- uploads

  function manifestMatches(plan, entries) {
    var pf = (plan && plan.files) || [];
    if (pf.length !== entries.length) return false;
    for (var i = 0; i < pf.length; i++) {
      if (Number(pf[i].idx) !== i) return false;
      if (Number(pf[i].size) !== Number(entries[i].size)) return false;
      var src = pf[i].source || pf[i].path || '';
      if (src !== entries[i].name) return false;
    }
    return true;
  }

  function recomputeItemDone(item) {
    var d = 0;
    for (var i = 0; i < item.files.length; i++) {
      var f = item.files[i];
      if (f.skipped) continue;
      d += f.done ? f.size : Math.min(Number(f.received) || 0, f.size);
    }
    item.done = d;
    return d;
  }

  async function waitWhilePaused(item) {
    while (item.paused && !item.cancelled && item.state === 'uploading') { await sleep(150); }
  }

  function noteProgress(item, delta) {
    var now = performance.now();
    if (!item.lastTick) { item.lastTick = now; item.lastBytes = item.done; }
    var dt = now - item.lastTick;
    if (dt >= 350) {
      var inst = Math.max(0, (item.done - item.lastBytes) * 1000 / dt);
      item.rate = item.rate ? item.rate * 0.6 + inst * 0.4 : inst;
      item.lastTick = now;
      item.lastBytes = item.done;
    }
    scheduleRender();
  }

  function parseApi(res) {
    return res.json().catch(function () { return null; }).then(function (data) {
      if (!res.ok || !data || data.ok === false) {
        var code = (data && data.error) || ('http_' + res.status);
        var hint = (data && data.hint) || ('The PC answered ' + res.status);
        if (res.status === 401) {
          hint = 'The phone session expired — reconnecting.';
          S.authFailed = null;
          setTimeout(connect, 60);
        }
        throw { code: code, hint: hint, status: res.status };
      }
      return data;
    });
  }

  function uploadChunk(tid, idx, buf, digestHex) {
    if (!S.pc || !S.pc.token) return Promise.reject({ code: 'unauthorized', hint: 'No HTTP token — reconnect the phone' });
    return fetch('/api/upload/' + encodeURIComponent(tid) + '/' + idx, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + S.pc.token,
        'Content-Type': 'application/octet-stream',
        'X-Chunk-Sha256': digestHex
      },
      body: buf,
      cache: 'no-store'
    }).then(parseApi, function (e) {
      throw { code: 'network', hint: 'Upload failed: ' + (e && e.message ? e.message : 'network error') };
    });
  }

  function completeFile(tid, idx, rootHex) {
    if (!S.pc || !S.pc.token) return Promise.reject({ code: 'unauthorized', hint: 'No HTTP token — reconnect the phone' });
    return fetch('/api/upload/' + encodeURIComponent(tid) + '/complete', {
      method: 'POST',
      headers: { 'Authorization': 'Bearer ' + S.pc.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ idx: idx, root: rootHex }),
      cache: 'no-store'
    }).then(parseApi, function (e) {
      throw { code: 'network', hint: 'Commit failed: ' + (e && e.message ? e.message : 'network error') };
    });
  }

  async function runUpload(item) {
    item.state = 'uploading';
    item.error = '';
    item.startedAt = Date.now();
    item.rate = 0; item.lastTick = 0; item.lastBytes = item.done;
    renderQueue(); renderHome();
    try {
      for (var i = 0; i < item.files.length; i++) {
        var f = item.files[i];
        if (item.cancelled) return;
        if (f.skipped || f.done) continue;
        item.currentIdx = f.idx;
        while (true) {
          await waitWhilePaused(item);
          if (item.cancelled || item.state !== 'uploading') return;
          if (f.received >= f.size) break;
          var start = f.received;
          var end = Math.min(start + CHUNK, f.size);
          var buf = await f.file.slice(start, end).arrayBuffer();
          var digest = sha256Hex(new Uint8Array(buf));
          var r;
          try {
            r = await uploadChunk(item.tid, f.idx, buf, digest);
          } catch (e) {
            if (e && e.code === 'paused') { item.paused = true; scheduleRender(); continue; }
            if (e && e.code === 'cancelled') { item.cancelled = true; item.state = 'cancelled'; renderQueue(); renderHome(); return; }
            if (e && (e.code === 'offset_mismatch' || e.code === 'conflict')) {
              // Re-sync from the PC's journal, then retry this chunk.
              var rr = await rpc('transfer.resume', { id: item.tid }).catch(function () { return null; });
              if (rr && Array.isArray(rr.files)) {
                rr.files.forEach(function (a) {
                  if (a.idx !== f.idx) return;
                  var rf = Number(a.resume_from) || 0;
                  if (rf !== f.received || rf === 0) {
                    f.received = rf;
                    f.digests = Array.isArray(a.digests) ? a.digests.slice() : [];
                  }
                });
                recomputeItemDone(item);
                continue;
              }
            }
            throw e;
          }
          var recv = Number(r.received);
          var prev = f.received;
          f.received = (isFinite(recv) && recv > prev) ? recv : end;
          f.digests.push(digest);
          recomputeItemDone(item);
          noteProgress(item, f.received - prev);
        }
        if (item.cancelled) return;
        var root = sha256Hex(f.digests.join(''));
        var cr;
        try {
          cr = await completeFile(item.tid, f.idx, root);
        } catch (e) {
          if (e && e.code === 'cancelled') { item.cancelled = true; item.state = 'cancelled'; renderQueue(); renderHome(); return; }
          throw e;
        }
        f.done = true;
        f.received = f.size;
        f.root = cr.root || root;
        f.finalPath = cr.path || f.finalPath || f.name;
        item.resultPath = f.finalPath;
        recomputeItemDone(item);
        renderQueue(); renderHome();
      }
      if (item.cancelled) return;
      item.state = 'done';
      item.done = item.total;
      item.rate = 0;
      item.finishedAt = Date.now();
      toast('Sent ' + item.files.length + ' file' + (item.files.length === 1 ? '' : 's') + ' to ' + pcName());
      renderQueue(); renderHome();
      refreshTransfers();
    } catch (e) {
      if (item.cancelled) return;
      item.state = 'failed';
      item.error = errText(e);
      item.rate = 0;
      renderQueue(); renderHome();
    }
  }

  function enqueueUpload(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    if (S.conn !== 'online') { toast('Not connected to the PC'); return; }
    if (!hasScope('files')) { toast('This phone does not have the files scope'); return; }
    var entries = files.map(function (f) {
      return { name: f.name, size: f.size, mtime: Math.floor((f.lastModified || Date.now()) / 1000) };
    });
    var resumeOf = null;
    for (var i = 0; i < (S.active || []).length; i++) {
      if (manifestMatches(S.active[i], entries)) { resumeOf = S.active[i].id; break; }
    }
    var tid = resumeOf || newTransferId();
    var item = {
      key: tid, tid: tid, resumeOf: resumeOf,
      files: files.map(function (f, idx) {
        return { idx: idx, file: f, name: f.name, size: f.size, received: 0, done: false, skipped: false, digests: [] };
      }),
      total: files.reduce(function (a, f) { return a + f.size; }, 0),
      done: 0, state: 'offering', paused: false, cancelled: false, error: '',
      speed: 0, eta_s: 0, rate: 0, lastTick: 0, lastBytes: 0, resultPath: '', currentIdx: 0
    };
    S.queue.unshift(item);
    renderQueue(); renderHome();
    var offer = {
      id: tid, policy: 'keep_both', chunk: CHUNK, total: item.total,
      files: entries.map(function (e) { return { path: e.name, size: e.size, mtime: e.mtime }; })
    };
    if (resumeOf) offer.resume_of = resumeOf;
    rpc('transfer.offer', offer).then(function (off) {
      if (!off || off.ok === false) throw new Error((off && off.hint) || 'The PC refused the offer');
      return rpc('transfer.accept', { id: tid });
    }).then(function (acc) {
      if (!acc || acc.ok === false) throw new Error((acc && acc.hint) || 'The PC refused the transfer');
      var byIdx = {};
      (acc.files || []).forEach(function (a) { byIdx[a.idx] = a; });
      (acc.skipped || []).forEach(function (s) {
        var f = item.files[s.idx];
        if (f) f.skipped = true;
      });
      item.files.forEach(function (f) {
        var a = byIdx[f.idx];
        if (!a) return;
        f.received = Math.min(f.size, Number(a.resume_from) || 0);
        f.done = a.done === true;
        f.digests = Array.isArray(a.digests) ? a.digests.slice() : [];
        f.finalPath = a.path || f.name;
      });
      item.total = item.files.reduce(function (a, f) { return a + (f.skipped ? 0 : f.size); }, 0);
      recomputeItemDone(item);
      if (item.files.every(function (f) { return f.skipped || f.done; })) {
        item.state = 'done';
        item.done = item.total;
        toast('Already on the PC');
        renderQueue(); renderHome();
        refreshTransfers();
        return null;
      }
      return runUpload(item);
    }).catch(function (e) {
      if (item.cancelled) return;
      item.state = 'failed';
      item.error = errText(e);
      renderQueue(); renderHome();
    });
  }

  function findQueueItem(key) {
    for (var i = 0; i < S.queue.length; i++) if (S.queue[i].key === key) return S.queue[i];
    return null;
  }

  function pauseUpload(item) {
    if (item.state !== 'uploading' || item.paused) return;
    item.paused = true;
    renderQueue(); renderHome();
    rpc('transfer.pause', { id: item.tid }).catch(function () { /* local pause still holds */ });
  }

  function resumeUpload(item) {
    if (item.state !== 'uploading' || !item.paused) return;
    rpc('transfer.resume', { id: item.tid }).then(function (r) {
      if (r && r.ok === false) { toast(r.hint || 'Could not resume'); return; }
      if (r && Array.isArray(r.files)) {
        r.files.forEach(function (a) {
          var f = item.files.filter(function (x) { return x.idx === a.idx; })[0];
          if (f && !f.done) {
            var rf = Number(a.resume_from) || 0;
            if (rf !== f.received) {
              f.received = rf;
              f.digests = Array.isArray(a.digests) ? a.digests.slice() : [];
            }
          }
        });
      }
      item.paused = false;
      recomputeItemDone(item);
      renderQueue(); renderHome();
    }).catch(function (e) {
      toast(errText(e));
    });
  }

  function cancelUpload(item) {
    if (item.state === 'failed' || item.state === 'cancelled' || item.state === 'done') return;
    item.cancelled = true;
    item.paused = false;
    item.state = 'cancelled';
    item.rate = 0;
    renderQueue(); renderHome();
    rpc('transfer.cancel', { id: item.tid, cleanup: true }).catch(function () { });
  }

  function retryUpload(item) {
    var files = item.files.map(function (f) { return f.file; });
    S.queue = S.queue.filter(function (x) { return x !== item; });
    enqueueUpload(files);
  }

  function dismissItem(item) {
    S.queue = S.queue.filter(function (x) { return x !== item; });
    renderQueue(); renderHome();
  }

  // ---------------------------------------------------------------- server events

  function onTransferProgress(p) {
    if (!p) return;
    var item = null;
    for (var i = 0; i < S.queue.length; i++) if (S.queue[i].tid === p.id) { item = S.queue[i]; break; }
    if (item) {
      if (typeof p.speed === 'number' && p.speed > 0) item.speed = p.speed;
      if (typeof p.eta_s === 'number') item.eta_s = p.eta_s;
      if (p.state === 'paused' && item.state === 'uploading' && !item.paused) item.paused = true;
      if (p.state === 'cancelled' && !item.cancelled && item.state !== 'done') {
        item.cancelled = true; item.state = 'cancelled'; item.rate = 0;
      }
      scheduleRender();
    }
    var act = null;
    for (var j = 0; j < (S.active || []).length; j++) if (S.active[j].id === p.id) { act = S.active[j]; break; }
    if (act) { act.done_bytes = p.done; act.total = p.total; act.state = p.state; }
    if (p.state === 'done' && !item) refreshTransfers();
  }

  function emit(method, params) {
    if (method === 'transfer.progress') { onTransferProgress(params); return; }
    if (method === 'power.tick') { onPowerTick(params); return; }
    if (method === 'power.done') { onPowerDone(params); return; }
    if (method === 'power.cancelled') { onPowerCancelled(params); return; }
    if (method === 'remote.ended') { remoteEnded((params && params.reason) || 'ended'); return; }
    if (method === 'screen.state') { onScreenState(params); return; }
  }

  // ---------------------------------------------------------------- toast + boot

  function toast(msg) {
    var el = $('toast'); if (!el) return;
    el.textContent = String(msg);
    el.hidden = false;
    clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(function () { el.hidden = true; }, 3000);
  }

  function registerSw() {
    // Service workers throw on plain-HTTP LAN origins; register only on
    // https or localhost, skip silently otherwise.
    if (!('serviceWorker' in navigator)) return;
    var h = location.hostname;
    if (location.protocol !== 'https:' && h !== 'localhost' && h !== '127.0.0.1') return;
    try { navigator.serviceWorker.register('/sw.js').catch(function () { }); } catch (e) { }
  }

  function applyPing() {
    if (!S.ping || !S.ping.ok) return;
    var port = String(S.ping.ws_port || 47802);
    ['inPort', 'inPort2'].forEach(function (id) { var el = $(id); if (el && (!el.value || el.value === '47802')) el.value = port; });
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      ['inHost', 'inHost2'].forEach(function (id) { var el = $(id); if (el && !el.value && location.hostname) el.value = location.hostname; });
    }
    renderBanner();
  }

  function boot() {
    S.id = loadOrCreatePhoneKey();
    loadPc();
    bindDom();
    showScreen(S.pc ? 'home' : 'pair');
    setConn('booting');
    var ready = Promise.resolve();
    if (typeof fetch === 'function') {
      ready = fetch('/api/ping', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (j) {
        if (j && j.ok) { S.ping = j; applyPing(); }
      }).catch(function () { });
    }
    ready.then(function () {
      parseHash();
      if (S.pendingPair) {
        showScreen('pair');
        setConn('pairing');
        connect();
      } else if (S.pc) {
        connect();
      } else {
        setConn('unpaired');
      }
      renderAll();
      registerSw();
    });
    window.addEventListener('hashchange', function () {
      parseHash();
      if (S.pendingPair) { showScreen('pair'); setConn('pairing'); connect(); }
    });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) return;
      if (S.conn === 'online') { refreshInfo(); refreshTransfers(); measurePing(); }
      else if (S.pc && !S.ws && !S.reconnectTimer && !S.authFailed) connect();
    });
    setInterval(function () { if (S.conn === 'online') measurePing(); }, 20000);
    // Relay status (peers coming and going) changes on the PC; poll it lightly
    // so the Home relay row and the wake card never show a stale state.
    setInterval(function () { if (S.conn === 'online') refreshInfo(); }, 4000);
  }

  // ---------------------------------------------------------------- DOM wiring

  function bindDom() {
    document.addEventListener('click', function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      var gotoEl = t.closest('[data-goto]');
      if (gotoEl) {
        var name = gotoEl.dataset.goto;
        if (gotoEl.dataset.ftab) setFilesTab(gotoEl.dataset.ftab);
        showScreen(name);
        return;
      }
      var ftab = t.closest('[data-ftab]');
      if (ftab && ftab.closest('.seg')) { setFilesTab(ftab.dataset.ftab); return; }
      var pw = t.closest('[data-power]');
      if (pw) { requestPower(pw.dataset.power); return; }
      var wk = t.closest('[data-wake]');
      if (wk) { sendWake(wk.dataset.wake); return; }
      if (t.closest('#remoteStartBtn')) { remoteStart(); return; }
      if (t.closest('#remoteStopBtn')) { remoteStop(); return; }
      if (t.closest('#remotePasteBtn')) { remotePaste(); return; }
      if (t.closest('#svStartBtn')) { svStart(); return; }
      if (t.closest('#svStopBtn')) { svStop(false); return; }
      var svm = t.closest('[data-svmode]');
      if (svm) { setSvMode(svm.dataset.svmode); return; }
      var rclick = t.closest('[data-remote-click]');
      if (rclick) { if (remoteCanDrive()) sendInput('click', { button: rclick.dataset.remoteClick }); return; }
      var rkey = t.closest('[data-remote-key]');
      if (rkey) { remoteKey(Number(rkey.dataset.remoteKey)); return; }
      var rmod = t.closest('[data-remote-mod]');
      if (rmod) { remoteToggleMod(rmod.dataset.remoteMod); return; }
      var qbtn = t.closest('[data-q]');
      if (qbtn) {
        var card = qbtn.closest('.xfer');
        var item = card ? findQueueItem(card.dataset.key) : null;
        if (!item) return;
        var act = qbtn.dataset.q;
        if (act === 'pause') pauseUpload(item);
        else if (act === 'resume') resumeUpload(item);
        else if (act === 'cancel') cancelUpload(item);
        else if (act === 'retry') retryUpload(item);
        else if (act === 'dismiss') dismissItem(item);
        return;
      }
      if (t.closest('#pickBtn')) { var fp = $('filePick'); if (fp && !$('pickBtn').disabled) fp.click(); return; }
      if (t.closest('#sheetCancel')) { cancelPower(); return; }
      if (t.closest('#sheetConfirm')) { confirmPower(); return; }
      if (t.closest('#btnForget')) { forgetPc(); return; }
      if (t.closest('#btnReconnect')) {
        S.authFailed = null; S.pairFailed = null; S.backoff = 1000;
        connect();
        return;
      }
    });

    bindTrackpad();
    var fp = $('filePick');
    if (fp) fp.addEventListener('change', function () {
      var files = Array.prototype.slice.call(fp.files || []);
      fp.value = '';
      enqueueUpload(files);
    });

    function wireForm(formId, hostId, portId, codeId) {
      var form = $(formId);
      if (!form) return;
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        submitManual($(hostId).value, $(portId).value, $(codeId).value);
      });
      var code = $(codeId);
      if (code) code.addEventListener('input', function () {
        var v = code.value.replace(/\D/g, '').slice(0, 6);
        if (v !== code.value) code.value = v;
      });
    }
    wireForm('manualForm', 'inHost', 'inPort', 'inCode');
    wireForm('manualForm2', 'inHost2', 'inPort2', 'inCode2');
    $('sheetBack').addEventListener('click', function () { cancelPower(); });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && S.sheetOpen) cancelPower();
    });
  }

  // Expose a tiny hook for automated checks (read-only state inspection).
  window.__yc = {
    state: function () {
      return {
        conn: S.conn, screen: S.screen, paired: !!S.pc, pcName: pcName(),
        pairSent: S.pairSent, pairingOpen: S.pairingOpen,
        wsScheme: S.wsScheme, latency: S.latency,
        queue: S.queue.map(function (q) { return { tid: q.tid, state: q.state, done: q.done, total: q.total, paused: q.paused, error: q.error }; }),
        files: S.files.length, sheetOpen: S.sheetOpen, powerAction: S.power.action,
        remote: { active: S.remote.active, mods: S.remote.mods.slice(), sent: S.remote.sent, backend: S.remote.backend, lastEnded: S.remote.lastEnded },
        sv: { state: S.sv.state, mode: S.sv.mode, frames: S.sv.frames, bytes: S.sv.bytes, fps: S.sv.fps, stalled: S.sv.stalled, lastFrameAt: S.sv.lastFrameAt, width: S.sv.width, height: S.sv.height, error: S.sv.error, hasImg: !!S.sv.imgUrl }
      };
    }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
