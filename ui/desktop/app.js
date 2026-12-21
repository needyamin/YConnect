/* YConnect desktop dashboard.
   Talks to the Spid3r GUI bridge only (window.spid3r):
     invoke: app.state, pair.open/allow/cancel, device.list/revoke/scopes,
             transfer.offer/pause/resume/cancel, fs.pick_folder/pick_files,
             power.request/cancel/confirm, power.wol, remote.stop,
             screen.stop, screen.consent,
             settings.get/set, activity.list, drives.list,
             firewall.status/apply/remove, autostart.status, app.quit,
             app.open_url
     events: app.state, state.changed, pair.pending, pair.closed, device.seen/gone,
             transfer.progress/done/error, power.tick/done, remote.session,
             screen.state, screen.request,
             audit.appended, files.dropped, toast
   The server is authoritative for expiry, scope checks and power countdowns;
   timers here are display only. */
(function () {
  'use strict';

  var bridge = window.spid3r || null;
  var $ = function (id) { return document.getElementById(id); };

  var SCOPES = [
    { id: 'files', title: 'Files', desc: 'Send, receive, browse shared folders', icon: 'i-folder' },
    { id: 'remote', title: 'Remote control', desc: 'Trackpad, keyboard, clipboard, media', icon: 'i-mouse' },
    { id: 'power', title: 'Power', desc: 'Lock, sleep, restart, shut down', icon: 'i-power' }
  ];
  // screen_view is never offered at pairing: it is off by default and can only
  // be granted later from a device's Manage panel on this PC.
  var SCREEN_SCOPE = { id: 'screen_view', title: 'Screen view', desc: 'See this PC\u2019s screen on the phone \u2014 asks you here first, every session', icon: 'i-eye' };
  var DEVICE_SCOPES = SCOPES.concat([SCREEN_SCOPE]);
  // Per-device role offered in Devices -> Scopes & key. A superadmin device
  // holds every scope and skips the screen-view consent prompt and the power
  // confirmation countdown; ordinary devices keep every prompt.
  var SUPERADMIN_OPTION = { id: 'superadmin', title: 'Superadmin', desc: 'Full access to every action \u2014 skips permission prompts (screen view, control, power)', icon: 'i-shield' };
  var POWER_LABEL = { lock: 'Lock', sleep: 'Sleep', restart: 'Restart', shutdown: 'Shut down' };
  var POWER_VERB = { lock: 'Locking', sleep: 'Sleeping', restart: 'Restarting', shutdown: 'Shutting down' };
  var POWER_DESC = {
    lock: 'The screen will lock. Nothing is closed.',
    sleep: 'This PC will sleep. Running transfers pause.',
    restart: 'This PC will restart. Save your work.',
    shutdown: 'This PC will shut down. Save your work.'
  };
  var KNOWN_ERRORS = ['bad_request', 'not_found', 'conflict', 'token_expired', 'rate_limited', 'internal', 'not_supported', 'cert_missing', 'port_in_use', 'symlink', 'too_many', 'io_error', 'invalid_path', 'scope_denied', 'need_confirm', 'not_installed', 'autostart_failed', 'firewall_failed'];

  var VIEWS = {
    overview: { title: 'Network overview', icon: 'i-grid', label: 'Overview' },
    devices: { title: 'Devices', icon: 'i-monitor', label: 'Devices' },
    transfers: { title: 'Transfers', icon: 'i-send', label: 'Transfers' },
    remote: { title: 'Remote control', icon: 'i-mouse', label: 'Remote' },
    power: { title: 'Power', icon: 'i-power', label: 'Power' },
    activity: { title: 'Activity', icon: 'i-activity', label: 'Activity' },
    settings: { title: 'Settings', icon: 'i-settings', label: 'Settings' }
  };

  var S = {
    ready: false,
    bridgeMissing: false,
    state: null,
    view: 'overview',
    modal: null,
    pair: { win: null, pending: null, selected: { files: true, remote: true, power: true }, ttlMs: 180000, expiresLocal: 0, busy: false, expired: false, closed: false, error: '', success: '' },
    picker: { paths: [], target: null, dest: '', customDest: null, policy: 'keep_both', busy: false, error: '' },
    power: { pending: null, busy: false, needConfirm: false, action: null, error: '', dismissedId: null },
    wake: { busy: false, targetId: null, targetName: '', sentAt: 0, until: 0, timer: null, pollTimer: null, timedOut: false, error: '', last: null },
    remoteStopBusy: false,
    screenStopBusy: false,
    screenConsent: { req: null, busy: false, error: '', deadlineLocal: 0 },
    device: { id: null, scopes: [], superadmin: false, busy: false, error: '' },
    confirm: { title: '', body: '', okLabel: 'Confirm', danger: false, onOk: null },
    settingsDraft: null,
    settingsDirty: false,
    settingsError: '',
    firewall: { busy: false, ok: false, msg: '', commands: [] },
    net: { busy: false, ok: false, msg: '' },
    toasts: [],
    toastSeq: 1,
    refreshTimer: null
  };

  /* ---------- helpers ---------- */

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function ic(name, cls) {
    return '<svg class="ic' + (cls ? ' ' + cls : '') + '" aria-hidden="true"><use href="#' + name + '"/></svg>';
  }
  function invoke(name, args) {
    if (!bridge || typeof bridge.invoke !== 'function') { return Promise.reject(new Error('The Spidr bridge is not available')); }
    return bridge.invoke(name, args === undefined ? {} : args);
  }
  // Opens an http(s) link in the user's default browser through the node
  // (app.open_url), falling back to window.open when the bridge is absent.
  function openExternal(url) {
    if (!/^https?:\/\//i.test(String(url || ''))) { return; }
    invoke('app.open_url', { url: url }).catch(function () {
      try { window.open(url, '_blank', 'noopener,noreferrer'); } catch (e) { }
    });
  }
  function friendlyError(raw) {
    var m = String(raw == null ? 'Request failed' : (raw.message ? raw.message : raw));
    var i = m.indexOf(': ');
    if (i > 0) {
      var code = m.slice(0, i);
      if (KNOWN_ERRORS.indexOf(code) >= 0) { return m.slice(i + 2); }
    }
    return m;
  }
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) { return Math.round(n) + ' B'; }
    var u = ['KB', 'MB', 'GB', 'TB'];
    var i = -1, v = n;
    do { v = v / 1024; i++; } while (v >= 1024 && i < u.length - 1);
    return (v >= 100 ? v.toFixed(0) : v.toFixed(1)) + ' ' + u[i];
  }
  function fmtSpeed(bps) {
    var n = Number(bps) || 0;
    if (n <= 0) { return '0 B/s'; }
    return fmtBytes(n) + '/s';
  }
  function fmtEta(sec) {
    var s = Number(sec) || 0;
    if (s <= 0) { return '—'; }
    if (s < 60) { return s + 's'; }
    if (s < 3600) { return Math.floor(s / 60) + 'm ' + String(s % 60).padStart(2, '0') + 's'; }
    return Math.floor(s / 3600) + 'h ' + String(Math.floor((s % 3600) / 60)).padStart(2, '0') + 'm';
  }
  function timeAgo(sec) {
    if (!sec) { return '—'; }
    var d = Math.max(0, Math.floor(Date.now() / 1000) - Number(sec));
    if (d < 60) { return 'just now'; }
    if (d < 3600) { return Math.floor(d / 60) + ' min ago'; }
    if (d < 86400) { return Math.floor(d / 3600) + ' h ago'; }
    return Math.floor(d / 86400) + ' d ago';
  }
  function fmtClock(sec) {
    var d = new Date(Number(sec) * 1000);
    if (isNaN(d.getTime())) { return '—'; }
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
  function fmtDate(sec) {
    var d = new Date(Number(sec) * 1000);
    if (isNaN(d.getTime())) { return '—'; }
    return d.toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
  }
  function baseName(p) {
    var s = String(p || '').replace(/[\\/]+$/, '');
    var i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    return i >= 0 ? s.slice(i + 1) : s;
  }
  function dirName(p) {
    var s = String(p || '').replace(/[\\/]+$/, '');
    var i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
    if (i <= 0) { return s; }
    return s.slice(0, i);
  }
  function platformLabel(p) {
    var m = { android: 'Android', ios: 'iOS', windows: 'Windows', macos: 'macOS', darwin: 'macOS', linux: 'Linux', web: 'Web' };
    var k = String(p || '').toLowerCase();
    return m[k] || (k ? k.charAt(0).toUpperCase() + k.slice(1) : 'Device');
  }
  function platformIcon(p) {
    var k = String(p || '').toLowerCase();
    if (k === 'android' || k === 'ios' || k === 'web' || k.indexOf('phone') >= 0) { return 'i-phone'; }
    return 'i-laptop';
  }
  function osLabel(o) {
    var m = { windows: 'Windows', macos: 'macOS', darwin: 'macOS', linux: 'Linux' };
    return m[String(o || '').toLowerCase()] || (o || 'Unknown OS');
  }
  function pctOf(done, total) {
    var t = Number(total) || 0, d = Number(done) || 0;
    if (t <= 0) { return 0; }
    return Math.max(0, Math.min(100, Math.round((d / t) * 100)));
  }
  function actionLabel(action) {
    var labels = { 'pair.open': 'Pairing window opened', 'pair.allow': 'Device paired', 'pair.cancel': 'Pairing cancelled', 'auth.ok': 'Device connected', 'device.revoke': 'Device revoked', 'device.scopes': 'Scopes changed', 'settings.set': 'Setting changed', 'transfer.offer': 'Transfer offered', 'transfer.accept': 'Transfer started', 'transfer.pause': 'Transfer paused', 'transfer.resume': 'Transfer resumed', 'transfer.cancel': 'Transfer cancelled', 'transfer.done': 'Transfer finished', 'power.request': 'Power requested', 'power.cancel': 'Power cancelled', 'power.lock': 'Lock', 'power.sleep': 'Sleep', 'power.restart': 'Restart', 'power.shutdown': 'Shut down', 'power.wol': 'Wake-on-LAN', 'screen.start': 'Screen view started', 'screen.stop': 'Screen view stopped', 'screen.consent': 'Screen view consent', 'screen.session': 'Screen view session', 'screen.worker_died': 'Screen capture worker stopped' };
    var a = String(action || '');
    if (a.indexOf('power.') === 0) { return 'Power · ' + a.slice(6); }
    return labels[a] || a;
  }
  function actorLabel(a) {
    var s = String(a || '');
    if (s === 'desktop') { return 'This PC'; }
    if (s.indexOf('dev_') === 0) { return s; }
    return s || '—';
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : (many || one + 's')); }

  /* ---------- toasts ---------- */

  function toast(text, type) {
    var id = S.toastSeq++;
    S.toasts.push({ id: id, text: String(text), type: type || 'info' });
    if (S.toasts.length > 4) { S.toasts.shift(); }
    renderToasts();
    setTimeout(function () {
      S.toasts = S.toasts.filter(function (t) { return t.id !== id; });
      renderToasts();
    }, 4600);
  }
  function renderToasts() {
    var host = $('toasts');
    if (!host) { return; }
    host.innerHTML = S.toasts.map(function (t) {
      var icon = t.type === 'ok' ? 'i-check' : (t.type === 'err' ? 'i-alert' : 'i-bolt');
      return '<div class="toast ' + t.type + '" role="status">' + ic(icon) + '<span>' + esc(t.text) + '</span></div>';
    }).join('');
  }

  /* ---------- state refresh ---------- */

  function refresh() {
    if (S.refreshTimer) { clearTimeout(S.refreshTimer); }
    S.refreshTimer = setTimeout(function () {
      S.refreshTimer = null;
      invoke('app.state').then(applyState).catch(function () { });
    }, 90);
  }

  function applyState(s) {
    if (!s || typeof s !== 'object') { return; }
    S.state = s;
    S.ready = true;
    if (S.view === 'settings' && !S.settingsDirty) { S.settingsDraft = null; }

    // Adopt a power countdown that is already running (e.g. window reopened).
    if (s.power && s.power.id) {
      if (!S.power.pending && S.modal !== 'power' && S.power.dismissedId !== s.power.id) {
        S.power.pending = { id: s.power.id, action: s.power.action, ttl: 10000, deadlineLocal: Date.now() + (Number(s.power.remaining_ms) || 0) };
        S.power.needConfirm = false;
        S.power.action = s.power.action;
        S.modal = 'power';
      } else if (S.power.pending && S.power.pending.id === s.power.id) {
        S.power.pending.deadlineLocal = Date.now() + (Number(s.power.remaining_ms) || 0);
      }
    } else if (S.power.pending) {
      S.power.pending = null;
      if (S.modal === 'power') { S.modal = null; }
    }
    // Adopt a screen-view consent request that is still pending (window
    // reopened, or the event arrived before the state refresh).
    if (s.screen && Array.isArray(s.screen.pending) && s.screen.pending.length > 0) {
      if (S.modal !== 'screen' && !S.screenConsent.req) {
        var pr = s.screen.pending[0];
        S.screenConsent.req = {
          id: pr.id, device: pr.device || 'A phone', device_id: pr.device_id || '',
          deadlineLocal: Number(pr.expires_at) || (Date.now() + 60000)
        };
        S.screenConsent.busy = false;
        S.screenConsent.error = '';
        S.modal = 'screen';
      }
    } else if (S.modal === 'screen' && S.screenConsent.req && !S.screenConsent.busy) {
      // Request vanished on the PC (expired / cancelled): close the prompt.
      S.screenConsent.req = null;
      S.modal = null;
    }
    // Adopt a pairing window / pending request that is still open on the node
    // (page reloaded, or the dialog was dismissed while the window kept going).
    // Never let a stale snapshot clear a request the local window still holds.
    if (s.pairing_open === true) {
      var pExp = Number(s.pairing_expires_at) || 0;
      if (!S.pair.win) {
        S.pair.win = { code: s.pairing_code || '', url: s.pairing_url || '', ip: s.ip || '', ui_port: s.ui_port || 0, expires_at: pExp, adopted: true };
        S.pair.ttlMs = Math.max(1000, pExp ? (pExp - Date.now()) : (S.pair.ttlMs || 180000));
        S.pair.expiresLocal = pExp || (Date.now() + S.pair.ttlMs);
        S.pair.closed = false;
        S.pair.expired = false;
      } else if (pExp > S.pair.expiresLocal) {
        S.pair.expiresLocal = pExp;
        S.pair.closed = false;
        S.pair.expired = false;
      }
      if (s.pairing_pending && typeof s.pairing_pending === 'object' && s.pairing_pending.id) {
        if (!S.pair.pending || S.pair.pending.id !== s.pairing_pending.id) {
          S.pair.pending = s.pairing_pending;
        }
        if (!S.modal) { S.modal = 'pair'; }
      }
    } else if (S.pair.pending && !S.pair.busy && !pairIsOpen()) {
      S.pair.pending = null;
    }
    renderChrome();
    renderView();
    renderModal();
  }

  /* ---------- chrome (sidebar, topbar, banners) ---------- */

  function navBadges() {
    var st = S.state;
    var badges = {};
    if (st) {
      if (st.device_count > 0) { badges.devices = { text: String(st.device_count), dim: false }; }
      if (st.running_count > 0) { badges.transfers = { text: String(st.running_count), dim: false }; }
    }
    return badges;
  }

  function renderNav() {
    var host = $('nav');
    if (!host) { return; }
    var badges = navBadges();
    var html = '<span class="nav-label">Node</span>';
    Object.keys(VIEWS).forEach(function (id) {
      var v = VIEWS[id];
      var on = S.view === id;
      var right = '';
      if (badges[id]) { right = '<span class="nav-badge">' + esc(badges[id].text) + '</span>'; }
      else if (v.soon) { right = '<span class="nav-soon">' + esc(v.soon) + '</span>'; }
      html += '<button class="nav-item' + (on ? ' on' : '') + '" type="button" data-action="nav" data-nav="' + id + '"' + (on ? ' aria-current="page"' : '') + '>' + ic(v.icon) + '<span>' + esc(v.label) + '</span>' + right + '</button>';
    });
    host.innerHTML = html;
  }

  function viewSubtitle() {
    var st = S.state;
    if (!st) { return S.bridgeMissing ? 'No node connection' : 'Loading this PC…'; }
    if (st.preview) { return 'Preview mode — no live node data'; }
    switch (S.view) {
      case 'overview':
        return plural(st.device_count || 0, 'device') + ' · ' + (st.online_count || 0) + ' online · ' + plural(st.running_count || 0, 'transfer') + ' running';
      case 'devices':
        return (st.device_count || 0) === 0 ? 'No devices paired yet' : plural(st.device_count, 'device') + ' paired · ' + (st.online_count || 0) + ' online';
      case 'transfers':
        return (st.running_count || 0) > 0 ? plural(st.running_count, 'transfer') + ' running' : 'No transfers running';
      case 'remote':
        if (st.remote && st.remote.active) { return (st.remote.device || 'A phone') + ' is controlling this PC right now'; }
        if (st.remote && st.remote.available === false) { return 'Not available on this PC'; }
        return 'Trackpad, keyboard and clipboard paste from a paired phone';
      case 'power':
        return 'Lock, sleep, restart, or shut down this PC with a cancelable countdown';
      case 'activity':
        return 'Everything the node has done, newest first';
      case 'settings':
        return 'Name, shared folders, Trusted LAN, startup';
      default:
        return '';
    }
  }

  function renderChrome() {
    var st = S.state;
    var v = VIEWS[S.view];
    renderNav();
    $('viewTitle').textContent = v.title;
    $('viewSub').textContent = viewSubtitle();
    var name = st ? (st.name || st.hostname || 'This PC') : 'This PC';
    $('nodeName').textContent = name;
    document.title = 'YConnect · ' + name;
    if (st) {
      $('nodeAddr').textContent = st.preview ? 'Preview mode' : (st.ip + ' · WSS ' + st.ws_port);
      $('fp').textContent = st.fp ? 'Ed25519 ' + st.fp : '—';
      $('nodeChip').classList.toggle('offline', !!st.preview);
      $('certBanner').hidden = !(st.gateway && st.gateway.cert_missing);
      $('previewBanner').hidden = !st.preview;
      $('lanChip').hidden = st.trusted_lan !== 'on';
    } else {
      $('nodeAddr').textContent = S.bridgeMissing ? 'No bridge' : 'Connecting…';
      $('nodeChip').classList.add('offline');
    }
    $('bridgeBanner').hidden = !S.bridgeMissing;
    var rb = $('remoteBanner');
    if (rb) {
      var rem = (st && st.remote) || null;
      var live = !!(rem && rem.active === true);
      rb.hidden = !live;
      if (live) {
        $('remoteBannerText').textContent = (rem.device || 'A phone') + ' is controlling this PC';
        var stopBtn = $('remoteStopBtn');
        if (stopBtn) { stopBtn.disabled = !!S.remoteStopBusy; }
      }
    }
    var sb = $('screenBanner');
    if (sb) {
      var scr = (st && st.screen) || null;
      var viewing = !!(scr && scr.active === true);
      sb.hidden = !viewing;
      if (viewing) {
        var who = scr.device || 'A phone';
        var extra = (Number(scr.viewers) || 1) > 1 ? ' (+' + ((Number(scr.viewers) || 1) - 1) + ' more)' : '';
        $('screenBannerText').textContent = 'Screen is being viewed by ' + who + extra + (scr.audio ? ' \u2014 screen and system audio' : '');
        var sbtn = $('screenStopBtn');
        if (sbtn) { sbtn.disabled = !!S.screenStopBusy; }
      }
      sb.classList.toggle('stacked', viewing && rb && !rb.hidden);
    }
    var pb = $('pairBanner');
    if (pb) {
      var pp = S.pair.pending;
      var showPb = !!pp && S.modal !== 'pair';
      pb.hidden = !showPb;
      if (showPb) {
        var ptxt = $('pairBannerText');
        if (ptxt) { ptxt.textContent = 'Allow ' + (pp.name || 'a device') + ' to pair with this PC?'; }
        var above = (rb && !rb.hidden ? 1 : 0) + (sb && !sb.hidden ? 1 : 0);
        pb.classList.toggle('stacked', above === 1);
        pb.classList.toggle('stacked2', above >= 2);
      } else {
        pb.classList.remove('stacked', 'stacked2');
      }
    }
  }

  /* ---------- shared fragments ---------- */

  function emptyState(icon, title, text, btn) {
    return '<div class="empty">' + ic(icon) + '<b>' + esc(title) + '</b>' + esc(text) + (btn ? '<div>' + btn + '</div>' : '') + '</div>';
  }

  function deviceRow(d) {
    var mob = platformIcon(d.platform) === 'i-phone';
    var status = d.online ? 'online' : 'offline';
    var scopes = (d.superadmin ? '<span class="chip-xs sa">superadmin</span>' : '') + (d.scopes || []).map(function (s) { return '<span class="chip-xs on">' + esc(s) + '</span>'; }).join('');
    if (!scopes) { scopes = '<span class="chip-xs">no scopes</span>'; }
    return '<div class="dev">' +
      '<span class="dev-ico' + (mob ? ' mob' : '') + '">' + ic(platformIcon(d.platform)) + '</span>' +
      '<div class="dev-info"><b>' + esc(d.name) + '</b>' +
      '<small>' + status + ' · paired ' + esc(timeAgo(d.paired_at)) + (d.addr ? ' · ' + esc(d.addr) : '') + '</small>' +
      '<div class="scope-row">' + scopes + '</div></div>' +
      '<div class="dev-actions">' +
      '<button class="mini-btn wide" type="button" data-action="device-open" data-id="' + esc(d.id) + '" aria-label="Manage ' + esc(d.name) + '">' + ic('i-settings') + ' Manage</button>' +
      '</div></div>';
  }

  function xferNums(t) {
    var st = t.state;
    if (st === 'active') {
      if (t.phase === 'verifying') { return 'Verifying · ' + fmtBytes(t.total); }
      if (t.phase === 'offered' || t.phase === 'accepted' || t.phase === 'pending') { return fmtBytes(t.total) + ' · starting…'; }
      return fmtBytes(t.done) + ' / ' + fmtBytes(t.total) + ' · ' + fmtSpeed(t.speed) + ' · ETA ' + fmtEta(t.eta_s);
    }
    if (st === 'paused') { return fmtBytes(t.done) + ' / ' + fmtBytes(t.total) + ' · paused'; }
    if (st === 'done') { return fmtBytes(t.total) + ' · done'; }
    if (st === 'failed') { return fmtBytes(t.done) + ' / ' + fmtBytes(t.total) + ' · failed'; }
    return fmtBytes(t.done) + ' / ' + fmtBytes(t.total) + ' · cancelled';
  }

  function xferRow(t, compact) {
    var st = t.state;
    var pct = pctOf(t.done, t.total);
    if (st === 'done') { pct = 100; }
    var recv = t.direction === 'recv';
    var icon = recv ? 'i-phone' : (t.files > 1 ? 'i-folder' : 'i-file');
    var icoCls = recv ? ' blue' : (st === 'failed' ? ' coral' : (st === 'cancelled' ? ' grey' : ''));
    var src = (t.sources && t.sources.length) ? dirName(t.sources[0]) : (recv ? (t.peer_name || 'Device') : 'This PC');
    var dest = t.dest_root || '';
    var route = (st === 'done' ? 'Saved to ' : '') + esc(src) + ' → ' + esc(dest);
    if (t.error) { route = 'Failed: ' + esc(t.error) + ' · ' + route; }
    var side = '<span class="state-pill ' + esc(st) + '">' + esc(st) + '</span>';
    if (t.can_pause) {
      side += '<button class="mini-btn" type="button" data-action="xfer-pause" data-id="' + esc(t.id) + '" aria-label="Pause ' + esc(t.name) + '" title="Pause">' + ic('i-pause') + '</button>';
    }
    if (t.can_resume) {
      side += '<button class="mini-btn" type="button" data-action="xfer-resume" data-id="' + esc(t.id) + '" aria-label="Resume ' + esc(t.name) + '" title="Resume">' + ic('i-play') + '</button>';
    }
    if (t.can_cancel) {
      side += '<button class="mini-btn" type="button" data-action="xfer-cancel" data-id="' + esc(t.id) + '" aria-label="Cancel ' + esc(t.name) + '" title="Cancel">' + ic('i-x') + '</button>';
    }
    if (st === 'done' && compact) {
      side += '<span class="mini-btn" style="cursor:default" aria-hidden="true">' + ic('i-check') + '</span>';
    }
    var meta = plural(t.files || 0, 'file') + (t.policy ? ' · ' + esc(t.policy.replace('_', ' ')) : '');
    return '<div class="xfer" data-xfer="' + esc(t.id) + '">' +
      '<span class="xfer-ico' + icoCls + '">' + ic(icon) + '</span>' +
      '<div class="xfer-main">' +
      '<div class="xfer-line"><b>' + esc(t.name) + '</b><span class="xfer-nums">' + esc(xferNums(t)) + '</span></div>' +
      '<div class="xfer-route" title="' + esc(meta) + '">' + route + '</div>' +
      '<div class="xfer-bar ' + esc(st) + '"><i style="width:' + pct + '%"></i></div>' +
      '</div>' +
      '<div class="xfer-side">' + side + '</div>' +
      '</div>';
  }

  /* ---------- views ---------- */

  function viewOverview() {
    var st = S.state;
    if (!st) { return skeletonView(); }
    var drives = (st.drives && st.drives.drives) || [];
    var freeDrive = null;
    for (var i = 0; i < drives.length; i++) {
      if (drives[i].kind === 'drive' && Number(drives[i].total) > 0) { freeDrive = drives[i]; break; }
    }
    var heroStats = '' +
      '<div><b>' + (st.online_count || 0) + ' / ' + (st.device_count || 0) + '</b><span>Devices online</span></div>' +
      '<div><b>' + (st.running_count || 0) + '</b><span>' + (st.running_count === 1 ? 'Transfer running' : 'Transfers running') + '</span></div>' +
      '<div><b>' + (freeDrive ? esc(fmtBytes(freeDrive.free)) : '—') + '</b><span>' + (freeDrive ? 'Free on ' + esc(freeDrive.name) : 'Free space') + '</span></div>';

    var hero = '<section class="hero" aria-label="This PC">' +
      '<div class="hero-top"><div>' +
      '<span class="hero-kicker">This PC</span>' +
      '<h3>' + esc(st.name) + ' <span class="hero-on' + (st.preview ? ' off' : '') + '"><i></i>' + (st.preview ? 'Preview' : 'Online') + '</span></h3>' +
      '<p class="hero-meta">' + esc(osLabel(st.os)) + ' · ' + esc(st.ip) + ' · v' + esc(st.version) + '</p>' +
      '</div><span class="hero-ico">' + ic('i-monitor') + '</span></div>' +
      '<div class="hero-stats">' + heroStats + '</div>' +
      '<div class="hero-actions">' +
      '<button class="dbtn lime" type="button" data-action="send-files"' + (st.preview ? ' disabled' : '') + '>' + ic('i-send') + ' Send files</button>' +
      '<button class="dbtn ghost" type="button" data-action="pair-open-modal">' + ic('i-qr') + ' Pair device</button>' +
      '<button class="dbtn danger push" type="button" data-action="power-open" data-power="shutdown" aria-label="Power options" title="Power options">' + ic('i-power') + '</button>' +
      '</div></section>';

    var devHtml = '';
    var devs = st.devices || [];
    if (devs.length === 0) {
      devHtml = emptyState('i-monitor', 'No devices paired yet', 'Open a pairing window, scan the QR with a phone camera, then allow it here.', '<button class="btn primary sm" type="button" data-action="pair-open-modal">' + ic('i-qr') + ' Pair a device</button>');
    } else {
      devHtml = devs.slice(0, 4).map(deviceRow).join('');
    }
    var devicesCard = '<section class="card" aria-label="Nearby devices">' +
      '<div class="card-head"><h4>Nearby devices</h4>' +
      '<button class="pill-btn" type="button" data-action="pair-open-modal">' + ic('i-plus') + ' Pair</button></div>' +
      devHtml + '</section>';

    var xfers = st.transfers || [];
    var totalSpeed = 0;
    for (var j = 0; j < xfers.length; j++) { if (xfers[j].state === 'active') { totalSpeed += Number(xfers[j].speed) || 0; } }
    var xferMeta = (st.running_count || 0) > 0 ? (st.running_count + ' running · ' + fmtSpeed(totalSpeed)) : 'Idle';
    var xferHtml;
    if (xfers.length === 0) {
      xferHtml = emptyState('i-send', 'Nothing has moved yet', 'Drop files or folders anywhere in this window, or use Send files.', '<button class="btn dark sm" type="button" data-action="send-files">' + ic('i-send') + ' Send files</button>');
    } else {
      xferHtml = xfers.slice(0, 4).map(function (t) { return xferRow(t, true); }).join('');
    }
    var xferHeadRight = '<span class="meta">' + esc(xferMeta) + '</span>';
    if (xfers.length > 4) {
      xferHeadRight += ' <button class="link-btn" type="button" data-action="nav" data-nav="transfers">View all</button>';
    }
    var xferCard = '<section class="card" aria-label="Active transfers">' +
      '<div class="card-head"><h4>Active transfers</h4><div>' + xferHeadRight + '</div></div>' +
      xferHtml + '</section>';

    var drvHtml = '';
    if (drives.length === 0) {
      drvHtml = emptyState('i-drive', 'No drives reported', st.drives && st.drives.error ? st.drives.error : 'The OS drive probe returned nothing.', '<button class="btn ghost sm" type="button" data-action="drives-refresh">' + ic('i-restart') + ' Refresh</button>');
    } else {
      drvHtml = drives.map(function (d) {
        var total = Number(d.total) || 0, free = Number(d.free) || 0, pct = Number(d.pct) || 0;
        var badge = String(d.name || '?').replace(/[\\/]+$/, '');
        if (badge.length > 4) { badge = badge.slice(0, 4); }
        var badgeHtml = d.kind === 'shared' ? ic('i-folder') : esc(badge);
        var sub = total > 0 ? (fmtBytes(free) + ' free of ' + fmtBytes(total)) : 'Shared folder';
        return '<div class="drv"><span class="drv-badge">' + badgeHtml + '</span>' +
          '<div class="drv-info"><div><b title="' + esc(d.root) + '">' + esc(d.root) + '</b><span>' + esc(sub) + '</span></div>' +
          '<div class="drv-bar' + (pct >= 90 ? ' hot' : '') + '"><i style="width:' + Math.max(0, Math.min(100, pct)) + '%"></i></div></div></div>';
      }).join('');
      if (st.drives && st.drives.ok === false && st.drives.source === 'fallback') {
        drvHtml += '<p class="note-line">Drive probe unavailable — showing your shared folders instead.</p>';
      }
    }
    var drivesCard = '<section class="card" aria-label="Drives">' +
      '<div class="card-head"><h4>Drives</h4><button class="pill-btn" type="button" data-action="drives-refresh" title="Refresh drive probe">' + ic('i-restart') + ' Refresh</button></div>' +
      drvHtml + '</section>';

    return netCallout() + '<div class="grid">' + hero + devicesCard + '</div>' +
      '<div class="grid">' + xferCard + drivesCard + '</div>';
  }

  function viewDevices() {
    var st = S.state;
    if (!st) { return skeletonView(); }
    var devs = st.devices || [];
    var head = '<div class="view-head"><h4>' + (devs.length ? plural(devs.length, 'paired device') : 'Paired devices') + '</h4>' +
      '<button class="btn dark sm" type="button" data-action="pair-open-modal">' + ic('i-qr') + ' Pair a device</button></div>';
    if (devs.length === 0) {
      return head + '<div class="card">' + emptyState('i-monitor', 'No devices paired yet', 'Pairing pins the phone\u2019s Ed25519 key only when you press Allow. Scanning the QR alone trusts nothing.', '<button class="btn primary sm" type="button" data-action="pair-open-modal">' + ic('i-qr') + ' Open a pairing window</button>') + '</div>';
    }
    var cards = devs.map(function (d) {
      var mob = platformIcon(d.platform) === 'i-phone';
      var scopes = (d.superadmin ? '<span class="chip-xs sa">superadmin</span>' : '') + ((d.scopes || []).map(function (s) { return '<span class="chip-xs on">' + esc(s) + '</span>'; }).join('') || '<span class="chip-xs">no scopes</span>');
      return '<div class="dev-card">' +
        '<div class="dev-card-top"><span class="dev-ico' + (mob ? ' mob' : '') + '">' + ic(platformIcon(d.platform)) + '</span>' +
        '<div style="flex:1;min-width:0"><h5>' + esc(d.name) + '</h5><small style="font-size:11px;color:var(--muted)">' + esc(platformLabel(d.platform)) + ' · ' + (d.online ? 'online' : 'offline') + '</small></div>' +
        '<span class="dev-tag' + (d.online ? ' on' : '') + '">' + (d.online ? 'Online' : 'Offline') + '</span></div>' +
        '<div class="fp">' + esc(d.fp) + '</div>' +
        '<div class="scope-row">' + scopes + '</div>' +
        '<div style="font-size:11px;color:var(--muted)">Paired ' + esc(timeAgo(d.paired_at)) + (d.last_seen ? ' · last seen ' + esc(timeAgo(d.last_seen)) : ' · never connected') + (d.addr ? ' · ' + esc(d.addr) : '') + '</div>' +
        '<div class="dev-card-foot">' +
        '<button class="btn ghost sm" type="button" data-action="device-open" data-id="' + esc(d.id) + '">' + ic('i-settings') + ' Scopes &amp; key</button>' +
        '<button class="btn danger-soft sm" type="button" data-action="device-revoke" data-id="' + esc(d.id) + '">' + ic('i-trash') + ' Revoke</button>' +
        '</div></div>';
    }).join('');
    return head + '<div class="dev-card-grid">' + cards + '</div>';
  }

  function viewTransfers() {
    var st = S.state;
    if (!st) { return skeletonView(); }
    var xfers = st.transfers || [];
    var head = '<div class="view-head"><h4>' + (xfers.length ? plural(xfers.length, 'transfer') : 'Transfers') + '</h4>' +
      '<button class="btn dark sm" type="button" data-action="send-files">' + ic('i-send') + ' Send files</button></div>';
    if (xfers.length === 0) {
      return head + '<div class="card">' + emptyState('i-send', 'Nothing has moved yet', 'Drop files or folders anywhere in this window to send them to a folder on this PC.', '<button class="btn primary sm" type="button" data-action="send-files">' + ic('i-send') + ' Send files</button>') + '</div>';
    }
    return head + '<div class="card">' + xfers.map(function (t) { return xferRow(t, false); }).join('') + '</div>';
  }

  function screenCard() {
    var st = S.state;
    var scr = (st && st.screen) || {};
    var avail = scr.available === true;
    var workerOk = scr.worker_ok !== false;
    var backend = String(scr.backend || '');
    var backendLabel = backend === 'powershell' ? 'Windows capture worker \u00b7 tools/capture_worker.ps1'
      : (backend === 'ffmpeg' ? 'Linux ffmpeg x11grab' : (backend === 'fake' ? 'Simulated capture (test)' : 'No capture backend'));
    var pending = Array.isArray(scr.pending) ? scr.pending : [];
    var sessions = Array.isArray(scr.sessions) ? scr.sessions : [];
    if (!avail) {
      return '<div class="card screen-card">' +
        '<div class="card-head"><h4>Screen view</h4><span class="meta">Unavailable</span></div>' +
        '<p class="remote-note">' + esc(scr.reason || 'Screen view is not available on this PC.') + '</p>' +
        '<p class="remote-note">Remote control, files and power keep working without it.</p>' +
        '</div>';
    }
    var warn = '';
    if (!workerOk) {
      warn = '<div class="power-warn">' + ic('i-alert') + ' The screen capture worker is missing. Keep <code>tools/capture_worker.ps1</code> next to the app, then start viewing from the phone again.</div>';
    }
    var head = '<div class="card-head"><h4>Screen view</h4><span class="meta">' + esc(backendLabel) + '</span></div>';
    if (scr.active) {
      var since = scr.since ? fmtClock(Math.floor(Number(scr.since) / 1000)) : '\u2014';
      var stats = esc(String(scr.width || 1280)) + '\u00d7' + esc(String(scr.height || 720)) + ' JPEG \u00b7 up to ' + esc(String(scr.fps_cap || 4)) + ' fps \u00b7 ' + fmtBytes(scr.bytes_per_frame) + '/frame' + (scr.capture_ms ? ' \u00b7 ' + esc(String(scr.capture_ms)) + ' ms capture' : '');
      return '<div class="card screen-card screen-live">' + head + warn +
        '<p class="screen-live-line">' + ic('i-eye') + ' <b>Screen is being viewed by ' + esc(scr.device || 'A phone') + '</b>' + (Number(scr.viewers) > 1 ? ' <span class="meta">+' + (Number(scr.viewers) - 1) + ' more</span>' : '') + '</p>' +
        '<p class="remote-note">Since ' + esc(since) + ' \u00b7 ' + plural(Number(scr.viewers) || 1, 'viewer') + ' \u00b7 ' + stats + '. Frames are deleted right after each send; nothing is recorded.</p>' +
        '<div class="remote-actions">' +
        '<button class="btn danger" type="button" data-action="screen-stop"' + (S.screenStopBusy ? ' disabled' : '') + '>' + ic('i-x') + ' Stop screen view</button>' +
        '<span class="meta">The phone also stops when it taps Stop, closes the tab, or loses the connection.</span>' +
        '</div></div>';
    }
    var pendLine = '';
    if (pending.length > 0) {
      pendLine = '<div class="msg err screen-pending-line" role="alert">' + ic('i-eye') + ' ' + esc(pending[0].device || 'A phone') + ' is asking to view this PC\u2019s screen. ' +
        '<button class="link-btn" type="button" data-action="screen-review">Review request</button></div>';
    }
    return '<div class="card screen-card">' + head + warn +
      '<p class="screen-live-line off">' + ic('i-eye') + ' <b>No phone is viewing this PC\u2019s screen</b></p>' +
      pendLine +
      '<p class="remote-note">Screen view is off by default and needs the <code>screen_view</code> scope, which you grant per device from <b>Devices \u2192 Manage</b> (never at pairing). When a phone taps <b>Show PC screen</b>, a prompt appears here first \u2014 nothing is captured until you allow it. A persistent banner with a Stop button stays pinned while someone is watching, capture pauses while the pairing window is open, and it stops if the PC locks.</p>' +
      '<p class="remote-note">' + esc(String(scr.width || 1280)) + '\u00d7' + esc(String(scr.height || 720)) + ' JPEG \u00b7 target ' + esc(String(scr.fps_cap || 4)) + ' fps \u00b7 one persistent worker process, no per-frame spawn.</p>' +
      '</div>';
  }

  function viewRemote() {
    var st = S.state;
    if (!st) { return skeletonView(); }
    var rem = st.remote || {};
    var available = rem.available === true;
    var backend = String(rem.backend || '');
    var backendLabel = backend === 'helper' ? 'Windows input helper · bin/yconnect-input.exe'
      : (backend === 'xdotool' ? 'Linux xdotool fallback (X11 only)' : 'No input backend');
    if (!available) {
      return '<div class="placeholder-card">' +
        '<span class="big-ico">' + ic('i-mouse') + '</span>' +
        '<h4>Remote control is not available on this PC</h4>' +
        '<p>' + esc(rem.reason || 'This platform does not support synthetic input yet.') + '</p>' +
        '<p class="note-line">Pairing, files, power and wake keep working — only phone-driven cursor and keyboard input is hidden here instead of failing on tap.</p>' +
        '</div>';
    }
    var helperWarn = '';
    if (backend === 'helper' && rem.helper_ok === false) {
      helperWarn = '<div class="power-warn">' + ic('i-alert') + ' The input helper is not built yet. Run <code>spidr build src/adapters/input_agent.matrix -o bin/yconnect-input.exe --release</code> in the YConnect folder, then start a session from the phone again.</div>';
    }
    var liveCard;
    if (rem.active) {
      var since = rem.since ? fmtClock(Math.floor(Number(rem.since) / 1000)) : '—';
      liveCard = '<div class="card remote-live">' +
        '<div class="card-head"><h4>' + esc(rem.device || 'A phone') + ' is controlling this PC</h4><span class="meta">since ' + esc(since) + ' · ' + esc(backendLabel) + '</span></div>' +
        '<p class="remote-note">Cursor moves, clicks, scrolling, special keys and clipboard paste from this phone go straight to this PC. Stop ends the session immediately; closing the phone tab, revoking the device, or 10 minutes without input also ends it.</p>' +
        '<div class="remote-actions">' +
        '<button class="btn danger" type="button" data-action="remote-stop"' + (S.remoteStopBusy ? ' disabled' : '') + '>' + ic('i-x') + ' Stop remote control</button>' +
        '<span class="meta">' + plural((rem.sessions || []).length, 'live session') + '</span>' +
        '</div></div>';
    } else {
      liveCard = '<div class="card">' +
        '<div class="card-head"><h4>No phone is controlling this PC</h4><span class="meta">Idle</span></div>' +
        '<p class="remote-note">Open Remote on a paired phone that has the <code>remote</code> scope and tap <b>Start remote control</b>. While a session is live, a coral banner stays pinned to the top of this window with a Stop button.</p>' +
        '</div>';
    }
    var capsCard = '<div class="card">' +
      '<div class="card-head"><h4>What the phone can do</h4><span class="meta">' + esc(backendLabel) + '</span></div>' +
      '<ul class="remote-list">' +
      '<li>' + ic('i-check') + '<span><b>Trackpad</b> — relative moves at 60 Hz, tap to left-click, two-finger scroll</span></li>' +
      '<li>' + ic('i-check') + '<span><b>Keyboard</b> — Enter, Esc, Tab, Backspace, arrows, Ctrl/Alt/Shift/Win chords</span></li>' +
      '<li>' + ic('i-check') + '<span><b>Paste</b> — phone text goes to the PC clipboard, then Ctrl+V (never read back automatically)</span></li>' +
      '<li>' + ic('i-eye') + '<span><b>Screen view</b> — on demand, asks you on this PC first, off by default</span></li>' +
      '</ul>' +
      '<p class="remote-note">Sessions stop on disconnect, device revoke, 10 minutes idle, or the Stop button. At most ' + esc(String(rem.rate_limit || 120)) + ' events/second per session are accepted; moves coalesce at 60 Hz.</p>' +
      '</div>';
    return '<div style="display:flex;flex-direction:column;gap:14px;max-width:720px" class="remote-card">' + helperWarn + liveCard + screenCard() + capsCard + '</div>';
  }

  function viewPower() {
    var st = S.state;
    if (!st) { return skeletonView(); }
    var active = Number(st.active_transfers) || 0;
    var warn = active > 0 ? '<div class="power-warn" style="margin:0 0 12px">' + ic('i-alert') + ' ' + plural(active, 'transfer') + ' still running — sleep, restart and shut down will ask for a second confirmation.</div>' : '';
    var opts = [
      { id: 'lock', icon: 'i-lock', title: 'Lock screen', desc: 'Lock this PC immediately after the countdown. Nothing closes.' },
      { id: 'sleep', icon: 'i-moon', title: 'Sleep', desc: 'Suspend this PC. Running transfers pause with it.' },
      { id: 'restart', icon: 'i-restart', title: 'Restart', desc: 'Close everything and restart.' },
      { id: 'shutdown', icon: 'i-power', title: 'Shut down', desc: 'Power off this PC.', danger: true }
    ];
    return '<div style="display:flex;flex-direction:column;gap:14px;max-width:720px">' +
      '<div class="card">' +
      '<div class="card-head"><h4>Power options for ' + esc(st.name) + '</h4><span class="meta">10-second cancelable countdown</span></div>' +
      warn +
      opts.map(function (o) {
        return '<div class="power-opt' + (o.danger ? ' danger' : '') + '">' +
          '<span class="pico">' + ic(o.icon) + '</span>' +
          '<div style="flex:1;min-width:0"><b>' + esc(o.title) + '</b><small>' + esc(o.desc) + '</small></div>' +
          '<button class="btn ' + (o.danger ? 'danger-soft' : 'ghost') + ' sm" type="button" data-action="power-open" data-power="' + o.id + '">' + esc(o.title) + '</button>' +
          '</div>';
      }).join('') +
      '<p class="note-line">Every action runs a 10-second countdown on this PC that you can cancel at any time. Nothing executes until it reaches zero — or until you press “Do it now”.</p>' +
      '</div>' +
      wakeCard() +
      '</div>';
  }

  /* ----- wake from off (Wake-on-LAN) ----- */

  var WAKE_WAIT_MS = 60000;

  function wakeWaitText() {
    if (!S.wake.targetId) { return ''; }
    var left = Math.max(0, Math.ceil((S.wake.until - Date.now()) / 1000));
    if (left <= 0) { return 'No sign of ' + (S.wake.targetName || 'the PC') + ' yet.'; }
    return 'Magic packet sent — waiting for ' + (S.wake.targetName || 'the PC') + ' to appear · ' + left + 's';
  }

  function wakeCard() {
    var st = S.state || {};
    var r = st.relay || {};
    var online = r.online === true;
    var relay = r.relay || null;
    var ownMac = r.own_mac || st.mac || '';
    var targets = Array.isArray(r.targets) ? r.targets : [];
    var reason = r.reason || 'Needs another online YConnect PC on this network.';
    var tag = online ? '<span class="wake-tag on">READY</span>' : '<span class="wake-tag off">NO RELAY</span>';
    var status;
    if (online && relay) {
      status = '<b>' + esc(relay.name || 'Another YConnect PC') + '</b> (' + esc(osLabel(relay.os)) + ') is online on this network and can wake this PC from off.';
    } else {
      status = esc(reason);
    }
    var macLine = ownMac
      ? 'This PC’s MAC: <b>' + esc(ownMac) + '</b>'
      : 'This PC’s MAC address is unknown — it cannot be woken from off until one is recorded.';
    var rows;
    if (targets.length === 0) {
      rows = '<p class="note-line" style="margin:10px 0 0">No other PC with a recorded MAC yet. Wake one while YConnect is running on it so its MAC is recorded from its signed beacon.</p>';
    } else {
      rows = targets.map(function (t) {
        var on = t.online === true;
        var btn = on
          ? '<button class="btn ghost sm" type="button" disabled>Already on</button>'
          : '<button class="btn ghost sm" type="button" data-action="wake-send" data-target="' + esc(t.id) + '"' + (S.wake.busy ? ' disabled' : '') + '>' + ic('i-wake') + ' Wake</button>';
        var kind = t.kind === 'peer' ? 'YConnect PC' : (t.kind === 'device' ? 'Paired PC' : 'Seen earlier');
        return '<div class="power-opt wake-target" data-wake-target="' + esc(t.id) + '">' +
          '<span class="pico">' + ic('i-wake') + '</span>' +
          '<div style="flex:1;min-width:0"><b>' + esc(t.name) + ' ' + (on ? '<span class="wake-tag on">ONLINE</span>' : '<span class="wake-tag off">SLEEPING</span>') + '</b>' +
          '<small>' + esc(t.mac) + ' · ' + esc(kind) + '</small></div>' + btn + '</div>';
      }).join('');
    }
    var waiting = '';
    if (S.wake.targetId) {
      if (S.wake.timedOut || Date.now() >= S.wake.until) {
        waiting = '<div class="power-warn" id="wakeHint">' + ic('i-alert') + ' No sign of <b>' + esc(S.wake.targetName || 'the PC') + '</b> after 60 seconds. Check that Wake-on-LAN (magic packet) is enabled in its BIOS/UEFI and network adapter settings, that it is wired by Ethernet, and that it is on the same network as this PC. <button class="pill-btn" type="button" data-action="wake-dismiss" style="margin-left:6px">Dismiss</button></div>';
      } else {
        waiting = '<div class="wake-wait" id="wakeWait"><span class="wake-spin"></span><span id="wakeWaitText">' + esc(wakeWaitText()) + '</span></div>';
      }
    }
    var err = S.wake.error ? '<p class="msg err" style="margin:10px 0 0">' + esc(S.wake.error) + '</p>' : '';
    return '<div class="card wake-card">' +
      '<div class="card-head"><h4>Wake from off</h4>' + tag + '</div>' +
      '<p class="wake-status" id="wakeStatus">' + status + '</p>' +
      '<p class="note-line" style="margin:4px 0 0">' + macLine + '</p>' +
      '<div class="wake-label">Wake another PC from off</div>' +
      rows + waiting + err +
      '<p class="note-line" style="margin:10px 0 0">Wake-on-LAN checklist: enable “Wake on Magic Packet” in the target PC’s BIOS/UEFI and network adapter, use Ethernet (Wi-Fi WoL is rarely supported), and turn off Fast Startup on Windows. Test it once while the PC is asleep — no software can promise wake from a full shutdown on unknown hardware.</p>' +
      '</div>';
  }

  function stopWakeTimers() {
    if (S.wake.timer) { clearInterval(S.wake.timer); S.wake.timer = null; }
    if (S.wake.pollTimer) { clearTimeout(S.wake.pollTimer); S.wake.pollTimer = null; }
  }

  function clearWakeWait() {
    stopWakeTimers();
    S.wake.targetId = null;
    S.wake.targetName = '';
    S.wake.sentAt = 0;
    S.wake.until = 0;
    S.wake.timedOut = false;
  }

  function wakeTimedOut() {
    stopWakeTimers();
    S.wake.timedOut = true;
    if (S.view === 'power') { renderView(); }
  }

  function startWakeTimers() {
    stopWakeTimers();
    S.wake.timer = setInterval(function () {
      if (!S.wake.targetId) { stopWakeTimers(); return; }
      if (Date.now() >= S.wake.until) { wakeTimedOut(); return; }
      var el = $('wakeWaitText');
      if (el) { el.textContent = wakeWaitText(); }
    }, 500);
    pollWake();
  }

  function pollWake() {
    if (!S.wake.targetId) { return; }
    if (Date.now() >= S.wake.until) { wakeTimedOut(); return; }
    invoke('app.state').then(function (s) {
      if (!S.wake.targetId) { return; }
      if (s) { S.state = s; }
      var r = (s && s.relay) || {};
      var targets = Array.isArray(r.targets) ? r.targets : [];
      var hit = null;
      targets.forEach(function (t) { if (t.id === S.wake.targetId) { hit = t; } });
      if (hit && hit.online === true) {
        var nm = hit.name || S.wake.targetName || 'The PC';
        clearWakeWait();
        S.wake.last = { name: nm, at: Date.now(), mac: hit.mac || '' };
        toast(nm + ' is online', 'ok');
        if (S.view === 'power') { renderView(); }
        return;
      }
      if (S.view === 'power') { renderView(); }
      S.wake.pollTimer = setTimeout(pollWake, 2500);
    }).catch(function () {
      if (!S.wake.targetId) { return; }
      S.wake.pollTimer = setTimeout(pollWake, 2500);
    });
  }

  function sendWake(targetId) {
    if (S.wake.busy) { return; }
    var name = 'that PC';
    var r = (S.state && S.state.relay) || {};
    (Array.isArray(r.targets) ? r.targets : []).forEach(function (t) { if (t.id === targetId) { name = t.name || name; } });
    S.wake.busy = true;
    S.wake.error = '';
    if (S.view === 'power') { renderView(); }
    invoke('power.wol', { target_id: targetId }).then(function (res) {
      S.wake.busy = false;
      clearWakeWait();
      S.wake.targetId = res.target_id || targetId;
      S.wake.targetName = res.name && res.name !== 'This PC' ? res.name : name;
      S.wake.sentAt = Date.now();
      S.wake.until = Date.now() + WAKE_WAIT_MS;
      S.wake.last = { name: S.wake.targetName, at: Date.now(), mac: res.mac || '' };
      toast('Magic packet sent to ' + S.wake.targetName + ' — waiting for it to appear', 'ok');
      startWakeTimers();
      if (S.view === 'power') { renderView(); }
      refresh();
    }).catch(function (e) {
      S.wake.busy = false;
      S.wake.error = friendlyError(e);
      if (S.view === 'power') { renderView(); }
    });
  }

  function viewActivity() {
    var st = S.state;
    if (!st) { return skeletonView(); }
    var rows = st.audit || [];
    var head = '<div class="view-head"><h4>Activity log</h4>' +
      '<button class="pill-btn" type="button" data-action="activity-refresh">' + ic('i-restart') + ' Refresh</button></div>';
    if (rows.length === 0) {
      return head + '<div class="card">' + emptyState('i-activity', 'No activity yet', 'Pairing, connections, transfers, scope changes and power actions are recorded here.') + '</div>';
    }
    var body = rows.map(function (r) {
      return '<div class="act-row" data-audit="' + esc(r.id) + '">' +
        '<span class="act-time" title="' + esc(fmtDate(r.ts)) + '">' + esc(fmtClock(r.ts)) + '</span>' +
        '<span class="act-actor" title="' + esc(r.actor) + '">' + esc(actorLabel(r.actor)) + '</span>' +
        '<span class="act-action" title="' + esc(r.action) + '">' + esc(actionLabel(r.action)) + '</span>' +
        '<span class="act-detail">' + esc(r.detail || '') + '</span>' +
        '</div>';
    }).join('');
    return head + '<div class="card">' + body + '</div>';
  }

  function settingsDraft() {
    if (!S.settingsDraft) {
      var s = (S.state && S.state.settings) || {};
      S.settingsDraft = {
        device_name: s.device_name || (S.state && S.state.name) || '',
        shared_roots: Array.isArray(s.shared_roots) ? s.shared_roots.slice() : []
      };
    }
    return S.settingsDraft;
  }

  function viewSettings() {
    var st = S.state;
    if (!st) { return skeletonView(); }
    var s = st.settings || {};
    var d = settingsDraft();
    var trusted = s.trusted_lan === 'on';
    var minOn = s.start_minimized === 'on';
    var closeOn = s.close_to_background !== 'off';
    // Windows hides the window in the notification area (tools/tray.ps1);
    // other platforms keep the runtime's plain minimize to the taskbar.
    var trayWord = (String(st.os || '').toLowerCase() === 'windows') ? 'system tray' : 'taskbar';
    var installed = !!st.installed;
    var auto = st.autostart || { supported: false, enabled: false, command: '', entry: '', detail: '' };
    var fw = st.firewall || { available: false, rules: [] };

    // Windows Firewall card: one line per rule, private-profile only.
    var fwBody = '';
    if (!fw.available) {
      fwBody = '<p class="note-line" style="margin:0">' + esc(fw.reason || 'Not checked yet.') + '</p>';
    } else {
      var fwRows = '';
      (fw.rules || []).forEach(function (r) {
        var bad = r.present && !r.private_only;
        var fwState = r.present ? (bad ? 'present · NOT private-only' : 'present · ' + (r.profiles || 'Private')) : 'missing';
        fwRows += '<div class="kv"><span>' + esc(r.name) + ' · ' + esc(r.protocol) + ' ' + esc(r.port) + '</span><b>' + esc(fwState) + '</b></div>';
      });
      fwBody = fwRows + '<p class="note-line" style="margin:8px 0 0">Private networks only — never the public profile. Adding or removing rules needs administrator rights; if this window is not elevated, run <b>tools\\firewall.ps1 add</b> from an administrator PowerShell.</p>';
    }
    var fwMsg = S.firewall.msg ? '<p class="msg ' + (S.firewall.ok ? 'ok' : 'err') + '">' + esc(S.firewall.msg) + '</p>' : '';
    var fwCmds = (S.firewall.commands && S.firewall.commands.length)
      ? '<pre style="margin:8px 0 0;padding:8px 10px;border:1px solid var(--line);border-radius:10px;background:rgba(255,255,255,.55);font-family:var(--font-mono);font-size:10.5px;line-height:1.5;white-space:pre-wrap;word-break:break-all">' + esc(S.firewall.commands.join('\n')) + '</pre>'
      : '';
    var fwDisabled = S.firewall.busy ? ' disabled' : '';
    var autoChip = auto.enabled ? 'Entry present' : (installed ? 'Not registered' : 'Install first');
    var autoNote = installed
      ? 'Adds a per-user startup entry (HKCU Run → YConnect.exe --minimized). No administrator needed. Off by default.'
      : 'Autostart needs the installed copy (tools\\install.ps1). This portable / dev checkout has no YConnect.exe to register.';

    var rootsHtml = d.shared_roots.length === 0
      ? '<p class="note-line" style="margin:0">No shared folders yet — nothing is browsable from phones.</p>'
      : d.shared_roots.map(function (r, i) {
        return '<div class="root-item"><span>' + esc(r) + '</span><button class="icon-btn" type="button" data-action="root-remove" data-i="' + i + '" aria-label="Remove ' + esc(r) + '">' + ic('i-x') + '</button></div>';
      }).join('');
    var err = S.settingsError ? '<p class="msg err">' + esc(S.settingsError) + '</p>' : '';

    return '<div style="display:flex;flex-direction:column;gap:14px;max-width:860px">' +
      netHealthCard(st) +
      '<div class="set-card">' +
      '<div class="set-row"><div><h5>Device name</h5><p>Shown on phones and in signed discovery beacons. Defaults to your computer name.</p></div>' +
      '<div class="set-ctl"><div class="row"><input class="input" id="setName" type="text" maxlength="64" value="' + esc(d.device_name) + '" aria-label="Device name" autocomplete="off"><button class="btn dark sm" type="button" data-action="settings-save-name">Save</button></div></div></div>' +
      '<div class="set-row"><div><h5>Shared folders</h5><p>Folders phones may browse. Empty by default; every path must be an absolute, existing folder.</p></div>' +
      '<div class="set-ctl wide"><div style="display:flex;flex-direction:column;gap:6px;width:100%">' + rootsHtml + '</div>' +
      '<div class="row"><button class="btn ghost sm" type="button" data-action="root-add">' + ic('i-plus') + ' Add folder…</button>' +
      '<button class="btn dark sm" type="button" data-action="roots-save"' + (S.settingsDirty ? '' : ' disabled') + '>Save folders</button></div>' + err + '</div></div>' +
      '</div>' +

      '<div class="set-card">' +
      '<div class="set-row"><div><h5>Trusted LAN mode</h5><p>On by default. It opens plain, unencrypted WebSocket port ' + esc(st.ws_port) + ' for phones and browsers on this network. Turning it off closes the port and cuts those sessions immediately; turning it back on asks for confirmation. The firewall rule for :47802 (private profile only) follows the setting.</p></div>' +
      '<div class="set-ctl"><label class="switch-wrap"><input type="checkbox" id="trustedToggle"' + (trusted ? ' checked' : '') + ' aria-label="Trusted LAN mode"><span class="switch"></span></label>' +
      '<span class="chip-xs' + (trusted ? ' warn' : '') + '">' + (trusted ? 'Listening on :' + esc(st.ws_port) + ' · unencrypted' : 'Off') + '</span></div></div>' +
      '</div>' +

      '<div class="set-card">' +
      '<div class="set-row"><div><h5>Start minimized</h5><p>Open YConnect minimized to the ' + trayWord + ' whenever it launches, including at login. Phones stay connected while the window is hidden.</p></div>' +
      '<div class="set-ctl"><label class="switch-wrap"><input type="checkbox" id="minToggle"' + (minOn ? ' checked' : '') + ' aria-label="Start minimized"><span class="switch"></span></label></div></div>' +
      '<div class="set-row"><div><h5>Start with Windows</h5><p>' + autoNote + '</p></div>' +
      '<div class="set-ctl"><label class="switch-wrap"><input type="checkbox" id="autostartToggle"' + (auto.enabled ? ' checked' : '') + (installed ? '' : ' disabled') + ' aria-label="Start with Windows"><span class="switch"></span></label>' +
      '<span class="chip-xs' + (auto.enabled ? ' on' : '') + '">' + esc(autoChip) + '</span></div></div>' +
      '<div class="set-row"><div><h5>Close button minimizes to the ' + trayWord + '</h5><p>Closing the window keeps YConnect running in the ' + trayWord + ' and reachable from your phones; minimizing does the same. Use Quit YConnect below to exit for real.</p></div>' +
      '<div class="set-ctl"><label class="switch-wrap"><input type="checkbox" id="closeToBgToggle"' + (closeOn ? ' checked' : '') + ' aria-label="Close button minimizes to the ' + trayWord + '"><span class="switch"></span></label></div></div>' +
      '</div>' +

      '<div class="set-card">' +
      '<div class="set-row" style="display:block"><h5 style="margin-bottom:8px">Windows Firewall</h5>' + fwBody +
      '<div class="row" style="margin-top:10px;gap:8px;flex-wrap:wrap">' +
      '<button class="btn ghost sm" type="button" data-action="firewall-check"' + fwDisabled + '>' + ic('i-shield') + ' Check rules</button>' +
      (fw.available ? '<button class="btn dark sm" type="button" data-action="firewall-apply"' + fwDisabled + '>Add rules</button>' +
      '<button class="btn ghost sm" type="button" data-action="firewall-remove"' + fwDisabled + '>Remove rules</button>' : '') +
      '</div>' + fwMsg + fwCmds + '</div>' +
      '</div>' +

      '<div class="set-card">' +
      '<div class="set-row"><div><h5>Quit YConnect</h5><p>Stops the node and closes the window for real. Phones lose access until you start YConnect again.</p></div>' +
      '<div class="set-ctl"><button class="btn ghost sm" type="button" data-action="app-quit">' + ic('i-power') + ' Quit YConnect</button></div></div>' +
      '</div>' +

      '<div class="set-card">' +
      '<div class="set-row" style="display:block"><h5 style="margin-bottom:8px">About this node</h5>' +
      '<div class="kv"><span>Version</span><b>' + esc(st.version) + '</b></div>' +
      '<div class="kv"><span>Publisher</span><b>ANSNEW TECH.</b></div>' +
      '<div class="kv"><span>System</span><b>' + esc(osLabel(st.os)) + ' · ' + esc(st.hostname) + '</b></div>' +
      '<div class="kv"><span>LAN address</span><b>' + esc(st.ip) + '</b></div>' +
      '<div class="kv"><span>Control (TLS)</span><b>wss://:' + '47800' + ' · ' + ((st.gateway && st.gateway.wss) ? 'listening' : 'off') + '</b></div>' +
      '<div class="kv"><span>Bulk transfer (TLS)</span><b>:' + '47801' + ' · ' + ((st.gateway && st.gateway.bulk) ? 'listening' : 'off') + '</b></div>' +
      '<div class="kv"><span>Phone UI (HTTP)</span><b>' + ((st.gateway && st.gateway.pwa) ? ('http://' + esc(st.ip) + ':' + esc(st.ui_port) + '/ · listening') : (':' + esc(st.ui_port) + ' · off')) + '</b></div>' +
      '<div class="kv"><span>Downloads folder</span><b>' + esc(st.inbox || '—') + '</b></div>' +
      '<div class="kv"><span>Installed</span><b>' + (installed ? esc(st.app_dir || 'yes') : 'Portable / dev checkout') + '</b></div>' +
      '<div class="kv"><span>Data folder</span><b>' + esc(st.data_home || st.inbox || '—') + '</b></div>' +
      '<div class="kv"><span>Firewall</span><b>' + (fw.available ? (fw.all_present ? 'rules present · private only' : (fw.base_present ? 'base rules present · :47802 off' : 'rules missing')) : 'not checked') + '</b></div>' +
      '<div class="kv"><span>Startup entry</span><b>' + (auto.enabled ? esc(auto.command || 'present') : 'not registered') + '</b></div>' +
      '<div class="kv"><span>PC fingerprint</span><b>' + esc(st.fp) + '</b></div>' +
      '</div></div>' +
      '</div>';
  }

  function skeletonView() {
    return '<div class="grid"><div class="card"><div class="skeleton"><div class="sk-line" style="width:30%"></div><div class="sk-line" style="width:64%"></div><div class="sk-line" style="width:48%"></div><div class="sk-line" style="width:72%"></div></div></div>' +
      '<div class="card"><div class="skeleton"><div class="sk-line" style="width:42%"></div><div class="sk-line" style="width:80%"></div><div class="sk-line" style="width:60%"></div></div></div></div>';
  }

  function renderView() {
    var host = $('view');
    if (!host) { return; }
    var html = '';
    if (S.bridgeMissing) {
      html = '<div class="card">' + emptyState('i-monitor', 'No node connection', 'This window is not attached to a YConnect node. Launch it through Spidr to see live state.') + '</div>';
    } else {
      switch (S.view) {
        case 'overview': html = viewOverview(); break;
        case 'devices': html = viewDevices(); break;
        case 'transfers': html = viewTransfers(); break;
        case 'remote': html = viewRemote(); break;
        case 'power': html = viewPower(); break;
        case 'activity': html = viewActivity(); break;
        case 'settings': html = viewSettings(); break;
        default: html = viewOverview();
      }
    }
    host.innerHTML = html;
  }

  /* ---------- modals ---------- */

  function renderModal() {
    var host = $('modalRoot');
    if (!host) { return; }
    if (!S.modal) { host.innerHTML = ''; S.lastModalShown = null; return; }
    // Animate only when a modal opens; in-place re-renders (toggling a switch,
    // a progress tick, a pending request) must not replay the pop-in.
    var fresh = S.lastModalShown !== S.modal;
    S.lastModalShown = S.modal;
    var html = '';
    if (S.modal === 'pair') { html = modalPair(); }
    else if (S.modal === 'picker') { html = modalPicker(); }
    else if (S.modal === 'power') { html = modalPower(); }
    else if (S.modal === 'device') { html = modalDevice(); }
    else if (S.modal === 'confirm') { html = modalConfirm(); }
    else if (S.modal === 'screen') { html = modalScreenConsent(); }
    if (!fresh) { html = html.replace('class="modal-back"', 'class="modal-back still"'); }
    host.innerHTML = html;
    if (S.modal === 'pair') {
      paintQr(); updatePairCountdown();
      var linkInput = $('pairLinkUrl');
      if (linkInput) { linkInput.addEventListener('focus', function () { try { linkInput.select(); } catch (e) { } }); }
    }
    if (S.modal === 'power') { updatePowerDom(); }
    if (S.modal === 'screen') { updateScreenConsentDom(); }
  }

  function closeModal() {
    S.modal = null;
    renderModal();
  }

  /* ----- pairing modal ----- */

  function pairIsOpen() {
    return !!S.pair.win && !S.pair.closed && !S.pair.expired && Date.now() < S.pair.expiresLocal;
  }
  function pairRemaining() {
    if (!pairIsOpen()) { return 0; }
    return Math.max(0, S.pair.expiresLocal - Date.now());
  }
  // Human label for the current window length ("3-minute" / "180-second").
  function pairWindowLabel() {
    var secs = Math.max(1, Math.round((Number(S.pair.ttlMs) || 180000) / 1000));
    if (secs >= 60 && secs % 60 === 0) { return (secs / 60) + '-minute'; }
    return secs + '-second';
  }
  function selectedScopes() {
    return SCOPES.filter(function (s) { return S.pair.selected[s.id]; }).map(function (s) { return s.id; });
  }
  function formatCode(code) {
    var c = String(code || '');
    return c.length === 6 ? c.slice(0, 3) + ' ' + c.slice(3) : c;
  }
  // Copies through the async Clipboard API when the page is a secure context,
  // otherwise falls back to a hidden textarea + execCommand('copy') (WebView2
  // loads the dashboard from a local file, so navigator.clipboard is absent).
  function copyWithSelection(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.left = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    var ok = false;
    try {
      ta.focus();
      ta.select();
      try { ta.setSelectionRange(0, text.length); } catch (e) { }
      ok = document.execCommand('copy');
    } catch (e) { ok = false; }
    if (ta.parentNode) { ta.parentNode.removeChild(ta); }
    return ok;
  }
  function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }, function () { return copyWithSelection(text); });
    }
    return Promise.resolve(copyWithSelection(text));
  }
  function copyPairLink() {
    if (!pairIsOpen() || !S.pair.win || !S.pair.win.url) { return; }
    var url = String(S.pair.win.url);
    copyText(url).then(function (ok) {
      if (ok) {
        var btn = $('pairCopyBtn');
        if (btn) { btn.innerHTML = ic('i-check') + ' Copied'; }
        toast('Pairing link copied — paste it into a browser on the same network', 'ok');
      } else {
        var inp = $('pairLinkUrl');
        if (inp) { inp.focus(); inp.select(); }
        toast('Could not copy automatically — the link is selected, press Ctrl+C', 'err');
      }
    });
  }
  function modalPair() {
    var p = S.pair;
    var open = pairIsOpen();
    var pending = p.pending;
    var perms = SCOPES.map(function (s) {
      var on = !!p.selected[s.id];
      return '<label class="perm' + (on ? '' : ' off') + '" data-scope-row="' + s.id + '">' +
        '<span class="pico">' + ic(s.icon) + '</span>' +
        '<span class="txt"><b>' + esc(s.title) + '</b><small>' + esc(s.desc) + '</small></span>' +
        '<input type="checkbox" data-pair-scope="' + s.id + '" aria-label="Grant ' + esc(s.title) + '"' + (on ? ' checked' : '') + '>' +
        '<span class="switch"></span></label>';
    }).join('');

    var codeText = (open && p.win && p.win.code) ? formatCode(p.win.code) : '— — —';
    // One pairing link only. It is always the plain HTTP address so it opens
    // on any device with no certificate setup. The page itself finishes the
    // secure setup: on another Windows PC it installs the certificate with one
    // click (YConnect-Connect.cmd) and continues over HTTPS + wss:// by itself.
    var linkUrl = (open && p.win && (p.win.http_url || p.win.url)) ? String(p.win.http_url || p.win.url) : '';
    var baseUrl = (open && p.win && p.win.ip && p.win.ui_port) ? ('http://' + p.win.ip + ':' + p.win.ui_port + '/') : '';
    var httpsNote = '';
    if (linkUrl && p.win && p.win.https_on) {
      httpsNote = '<p class="pair-link-note"><b>One link, automatic setup.</b> On another Windows PC the page installs the certificate in one click and reconnects over HTTPS/WSS by itself; on phones and tablets it connects over Trusted LAN, or installs the certificate from the page for HTTPS.</p>';
    }
    var linkHtml = linkUrl
      ? '<div class="pair-link" id="pairLink">' +
          '<label for="pairLinkUrl">No phone? Copy this link into any browser on the same network</label>' +
          '<div class="pair-link-row">' +
            '<input class="pair-link-url" id="pairLinkUrl" type="text" readonly spellcheck="false" value="' + esc(linkUrl) + '" aria-label="Pairing link">' +
            '<button class="btn ghost sm" id="pairCopyBtn" type="button" data-action="pair-copy-link">' + ic('i-link') + ' Copy link</button>' +
          '</div>' +
          '<p class="pair-link-note">Opens the same YConnect page in Chrome, Edge, Safari or Firefox on a PC, tablet or phone on this Wi-Fi. It connects the WebSocket automatically — on a Windows PC the page installs the certificate for you, and Trusted LAN stays on by default for phones. Or type ' + esc(baseUrl || 'the PC address') + ' and enter the code above.</p>' +
          httpsNote +
        '</div>'
      : '';
    var hint;
    if (open && p.win && p.win.adopted) {
      hint = 'A pairing window is open on this PC. Open the link you copied from YConnect on the other device, then confirm the request below.';
    } else if (open) {
      hint = 'Scan with your phone camera, or copy the link and open it in any browser on the same network. The token stays in the link fragment and never reaches a server log.';
    } else if (p.success) {
      hint = 'Window closed. Open a new window to pair another device.';
    } else if (p.expired) {
      hint = 'This window expired. Open a new one — expired tokens are refused by the PC.';
    } else {
      hint = 'Open a window to generate a one-time QR and a 6-digit code.';
    }
    var statusText = open ? (pending ? 'Request received — confirm below' : 'Waiting for a device to scan or open the link…') : (p.expired ? 'Window expired' : 'No active window');

    return '<div class="modal-back" data-action="modal-back" data-modal="pair">' +
      '<div class="modal" role="dialog" aria-modal="true" aria-label="Pair a device">' +
      '<div class="modal-head"><div><h3>Pair a device</h3><p>Open the ' + pairWindowLabel() + ' window, scan the QR or open the link on any device on the same network, then confirm here. Reconnects are silent after this.</p></div>' +
      '<button class="icon-btn" type="button" data-action="pair-close" aria-label="Close pairing">' + ic('i-x') + '</button></div>' +
      netCallout() +
      '<div class="pair-grid">' +
      '<div class="qr-wrap"><div class="qr empty" id="qr" role="img" aria-label="Pairing QR code"></div>' +
      '<span class="chip' + (open ? ' open' : (p.expired ? ' warn' : '')) + '" id="pairChip"><i></i><span id="pairCountdown">' + (open ? 'Window closes in ' + Math.ceil(pairRemaining() / 1000) + 's' : (p.expired ? 'Expired' : 'Closed')) + '</span></span></div>' +
      '<div class="pair-side">' +
      '<small>Or enter this code on your phone</small>' +
      '<div class="code' + (open ? '' : ' dim') + '" id="pairCode">' + esc(codeText) + '</div>' +
      '<p id="pairHint">' + esc(hint) + '</p>' +
      '<span class="waiting' + (open ? '' : ' off') + '" id="pairWaiting"><i></i><span id="pairStatus" aria-live="polite">' + esc(statusText) + '</span></span>' +
      linkHtml +
      '</div></div>' +
      '<div class="bar' + (open && pairRemaining() <= 10000 ? ' warn' : '') + '" id="pairBar" aria-hidden="true"><i id="pairBarFill" style="width:' + (open ? Math.round(pairRemaining() / p.ttlMs * 100) : 0) + '%"></i></div>' +
      (open && pending
        ? '<div class="pending" id="pairPending"><div><b>Allow ' + esc(pending.name || 'this phone') + '?</b><small>' + esc((pending.platform || 'phone') + ' · ' + (pending.fp || '') + ' · ' + (pending.id || '')) + '</small></div><span class="tag">Pending approval</span></div>'
        : '') +
      '<div class="perms" role="group" aria-label="Scopes granted to this device">' + perms + '</div>' +
      '<div class="actions">' +
      '<button class="btn primary" id="pairAllowBtn" type="button" data-action="pair-allow"' + ((open && pending && selectedScopes().length && !p.busy) ? '' : ' disabled') + '>' + (p.busy ? 'Working…' : 'Allow this device') + '</button>' +
      (open ? '' : '<button class="btn ghost" id="pairOpenBtn" type="button" data-action="pair-open-window"' + (p.busy ? ' disabled' : '') + '>' + ((p.expired || p.success) ? 'Open new window' : 'Open ' + pairWindowLabel() + ' window') + '</button>') +
      (open ? '<button class="btn ghost" id="pairCancelBtn" type="button" data-action="pair-cancel-window"' + (p.busy ? ' disabled' : '') + '>Cancel window</button>' : '') +
      '</div>' +
      (p.error ? '<p class="msg err" role="alert">' + esc(p.error) + '</p>' : '') +
      (p.success ? '<p class="msg ok" role="status">' + esc(p.success) + '</p>' : '') +
      '<p class="modal-note"><b>Ed25519</b> · keys are generated on-device and never leave it. The token is single-use and the window closes on first use, cancel, or expiry. Allow pins the device key and signs the transcript so the device can verify this PC.</p>' +
      '</div></div>';
  }

  function paintQr() {
    var el = $('qr');
    if (!el) { return; }
    el.innerHTML = '';
    var text = (S.pair.win && pairIsOpen()) ? S.pair.win.url : '';
    if (!text || typeof window.qrcode !== 'function') {
      el.classList.add('empty');
      el.setAttribute('aria-label', 'No active pairing QR');
      return;
    }
    try {
      var qr = window.qrcode(0, 'M');
      qr.addData(text);
      qr.make();
      var n = qr.getModuleCount();
      var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 ' + n + ' ' + n);
      svg.setAttribute('shape-rendering', 'crispEdges');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', 'Pairing QR code');
      var path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      var d = '';
      for (var r = 0; r < n; r++) {
        for (var c = 0; c < n; c++) {
          if (qr.isDark(r, c)) { d += 'M' + c + ' ' + r + 'h1v1h-1z'; }
        }
      }
      path.setAttribute('d', d);
      path.setAttribute('fill', '#10120D');
      svg.appendChild(path);
      el.appendChild(svg);
      el.classList.remove('empty');
    } catch (e) {
      el.classList.add('empty');
    }
  }

  function updatePairCountdown() {
    if (S.modal !== 'pair') { return; }
    var chip = $('pairChip'), txt = $('pairCountdown'), fill = $('pairBarFill'), bar = $('pairBar');
    if (!chip || !txt) { return; }
    var open = pairIsOpen();
    if (!open) {
      if (S.pair.win && !S.pair.closed && !S.pair.expired) {
        S.pair.expired = true;
        S.pair.pending = null;
        renderChrome();
        renderModal();
        return;
      }
      chip.className = 'chip' + (S.pair.expired ? ' warn' : '');
      txt.textContent = S.pair.expired ? 'Expired' : 'Closed';
      if (fill) { fill.style.width = '0%'; }
      if (bar) { bar.className = 'bar'; }
      return;
    }
    var left = pairRemaining();
    var secs = Math.ceil(left / 1000);
    chip.className = 'chip open' + (secs <= 10 ? ' warn' : '');
    txt.textContent = 'Window closes in ' + secs + 's';
    if (fill) { fill.style.width = Math.max(0, Math.min(100, (left / S.pair.ttlMs) * 100)) + '%'; }
    if (bar) { bar.className = 'bar' + (secs <= 10 ? ' warn' : ''); }
  }

  function openPairModal() {
    S.modal = 'pair';
    S.pair.error = '';
    S.pair.success = '';
    renderModal();
    if (!pairIsOpen()) { openPairWindow(); }
    // Refresh the connection-health diagnostics in the background so the
    // dialog warns about a Public profile / missing firewall rules right away.
    invoke('network.check').then(function (r) {
      if (S.state && r && r.network) { S.state.network = r.network; }
      renderModal();
      renderView();
    }).catch(function () { });
  }

  function openPairWindow() {
    if (!bridge || S.pair.busy) { return; }
    S.pair.busy = true;
    S.pair.error = '';
    S.pair.success = '';
    renderModal();
    invoke('pair.open').then(function (w) {
      S.pair.win = w;
      S.pair.pending = null;
      S.pair.closed = false;
      S.pair.expired = false;
      S.pair.ttlMs = Math.max(1, w.expires_at - w.opened_at);
      S.pair.expiresLocal = Date.now() + S.pair.ttlMs;
    }).catch(function (e) {
      S.pair.win = null;
      S.pair.closed = true;
      S.pair.error = friendlyError(e);
    }).then(function () {
      S.pair.busy = false;
      renderModal();
    });
  }

  function allowPairing() {
    if (!pairIsOpen() || !S.pair.pending || S.pair.busy) { return; }
    if (!selectedScopes().length) { S.pair.error = 'Pick at least one scope before allowing.'; renderModal(); return; }
    S.pair.busy = true;
    S.pair.error = '';
    renderModal();
    invoke('pair.allow', { id: S.pair.pending.id, scopes: selectedScopes() }).then(function (r) {
      var name = r && r.device ? r.device.name : (S.pair.pending ? S.pair.pending.name : 'Device');
      var scopes = r && r.scopes ? r.scopes.join(', ') : selectedScopes().join(', ');
      S.pair.success = name + ' is paired with scopes: ' + scopes + '.';
      S.pair.pending = null;
      S.pair.closed = true;
      toast(name + ' paired', 'ok');
      refresh();
    }).catch(function (e) {
      S.pair.error = friendlyError(e);
    }).then(function () {
      S.pair.busy = false;
      renderModal();
    });
  }

  function cancelPairWindow() {
    if (S.pair.busy) { return; }
    S.pair.busy = true;
    S.pair.error = '';
    renderModal();
    invoke('pair.cancel').then(function () {
      S.pair.pending = null;
      S.pair.closed = true;
    }).catch(function (e) {
      S.pair.error = friendlyError(e);
    }).then(function () {
      S.pair.busy = false;
      renderModal();
      refresh();
    });
  }

  function closePairModal() {
    // Closing the dialog only hides it: the window keeps running so a link
    // that was just copied still works, and a pending request pops the prompt
    // back up. "Cancel window" is the explicit way to close it.
    if (pairIsOpen()) {
      toast('Pairing window stays open for ' + Math.ceil(pairRemaining() / 1000) + 's — use Cancel window to close it', 'info');
    }
    closeModal();
  }

  /* ----- destination picker modal ----- */

  function destOptions() {
    var st = S.state || {};
    var opts = [];
    if (st.inbox) { opts.push({ id: 'inbox', label: 'Downloads', sub: st.inbox, path: st.inbox, icon: 'i-download' }); }
    var drives = (st.drives && st.drives.drives) || [];
    drives.forEach(function (d) {
      if (!d.root) { return; }
      if (st.inbox && d.root === st.inbox) { return; }
      var sub = Number(d.total) > 0 ? (fmtBytes(d.free) + ' free of ' + fmtBytes(d.total)) : 'Shared folder';
      opts.push({ id: 'drive:' + d.root, label: d.kind === 'shared' ? ('Shared · ' + (d.name || d.root)) : (String(d.root).replace(/[\\/]+$/, '') + ' drive'), sub: d.root, path: d.root, icon: d.kind === 'shared' ? 'i-folder' : 'i-drive', note: sub });
    });
    var roots = (st.settings && st.settings.shared_roots) || [];
    roots.forEach(function (r) {
      var exists = opts.some(function (o) { return o.path === r; });
      if (!exists) { opts.push({ id: 'shared:' + r, label: 'Shared · ' + baseName(r), sub: r, path: r, icon: 'i-folder' }); }
    });
    if (S.picker.customDest && !opts.some(function (o) { return o.path === S.picker.customDest; })) {
      opts.push({ id: 'custom', label: 'Chosen folder', sub: S.picker.customDest, path: S.picker.customDest, icon: 'i-folder' });
    }
    return opts;
  }

  function modalPicker() {
    var p = S.picker;
    var opts = destOptions();
    if (!p.dest && opts.length) { p.dest = opts[0].path; }
    var items = p.paths.map(function (path) {
      return '<div class="pick-item">' + ic('i-file') + '<span>' + esc(path) + '</span></div>';
    }).join('');
    var destHtml = opts.length === 0
      ? '<p class="note-line" style="margin:0">No destination is available. Choose a folder below.</p>'
      : opts.map(function (o) {
        var sel = p.dest === o.path;
        return '<label class="dest-opt' + (sel ? ' sel' : '') + '"><input type="radio" name="pickerDest" data-dest="' + esc(o.path) + '"' + (sel ? ' checked' : '') + '>' +
          '<span class="dest-radio" aria-hidden="true"></span>' +
          '<span class="dico">' + ic(o.icon) + '</span>' +
          '<span style="flex:1;min-width:0"><b>' + esc(o.label) + '</b><small>' + esc(o.sub) + '</small></span>' +
          (o.note ? '<small style="white-space:nowrap">' + esc(o.note) + '</small>' : '') +
          '</label>';
      }).join('');
    var policies = [['keep_both', 'Keep both'], ['overwrite', 'Overwrite'], ['skip', 'Skip existing']];
    var targetNote = '';
    if (p.target && p.target !== 'local' && p.target !== 'this_pc') {
      var td = (S.state && S.state.devices || []).filter(function (d) { return d.id === p.target; })[0];
      var tname = td ? td.name : 'That device';
      targetNote = '<p class="msg err" style="margin:0 0 10px">' + esc(tname) + ' is a paired device — it pulls files from this PC in the phone app (Phase 6). Sending PC → device isn\u2019t available yet, so this send goes to a folder on This PC instead.</p>';
    }
    return '<div class="modal-back" data-action="modal-back" data-modal="picker">' +
      '<div class="modal medium" role="dialog" aria-modal="true" aria-label="Choose destination">' +
      '<div class="modal-head"><div><h3>Send ' + plural(p.paths.length, 'item') + '</h3><p>Pick where the files land on This PC, then how to handle name clashes.</p></div>' +
      '<button class="icon-btn" type="button" data-action="picker-close" aria-label="Close">' + ic('i-x') + '</button></div>' +
      targetNote +
      '<div class="pick-list">' + items + '</div>' +
      '<button class="link-btn" type="button" data-action="picker-add-folder">+ Add a folder to this send…</button>' +
      '<span class="field-label">Destination</span>' +
      '<div class="dest-list">' + destHtml + '</div>' +
      '<div style="margin-top:8px"><button class="btn ghost sm" type="button" data-action="picker-browse">' + ic('i-folder') + ' Choose another folder…</button></div>' +
      '<span class="field-label">If a file already exists</span>' +
      '<div class="seg" role="group" aria-label="Conflict policy">' +
      policies.map(function (pl) {
        return '<button type="button" class="' + (p.policy === pl[0] ? 'on' : '') + '" data-action="picker-policy" data-policy="' + pl[0] + '">' + pl[1] + '</button>';
      }).join('') + '</div>' +
      (p.error ? '<p class="msg err" role="alert">' + esc(p.error) + '</p>' : '') +
      '<div class="modal-actions"><button class="btn ghost" type="button" data-action="picker-close">Cancel</button>' +
      '<button class="btn primary" type="button" data-action="picker-start"' + (p.busy ? ' disabled' : '') + '>' + (p.busy ? 'Starting…' : ic('i-send') + ' Start send') + '</button></div>' +
      '</div></div>';
  }

  function openPicker(paths, target) {
    var st = S.state || {};
    var list = (paths || []).filter(function (x) { return typeof x === 'string' && x.trim() !== ''; });
    if (!list.length) { return; }
    var dest = st.inbox || '';
    if (!dest) {
      var ds = (st.drives && st.drives.drives) || [];
      if (ds.length) { dest = ds[0].root; }
    }
    S.picker = { paths: list, target: target || null, dest: dest, customDest: null, policy: 'keep_both', busy: false, error: '' };
    S.modal = 'picker';
    renderModal();
  }

  function startSend() {
    var p = S.picker;
    if (p.busy) { return; }
    if (!p.paths.length) { p.error = 'Nothing to send.'; renderModal(); return; }
    if (!p.dest) { p.error = 'Choose a destination folder first.'; renderModal(); return; }
    p.busy = true;
    p.error = '';
    renderModal();
    invoke('transfer.offer', { target: 'local', paths: p.paths, dest_root: p.dest, policy: p.policy }).then(function (r) {
      S.modal = null;
      renderModal();
      toast('Sending ' + plural(r.files || p.paths.length, 'file') + ' to ' + p.dest, 'ok');
      refresh();
    }).catch(function (e) {
      p.busy = false;
      p.error = friendlyError(e);
      renderModal();
    });
  }

  /* ----- power modal ----- */

  function modalPower() {
    var p = S.power;
    if (p.needConfirm && p.action) {
      var n = (S.state && S.state.active_transfers) || 0;
      return '<div class="modal-back" data-action="modal-back" data-modal="power">' +
        '<div class="modal small power-modal" role="dialog" aria-modal="true" aria-label="Confirm power action">' +
        '<div class="ring armed" style="--ring:100%"><span>!</span></div>' +
        '<h3>' + plural(n, 'transfer') + ' still running</h3>' +
        '<p>' + esc(POWER_VERB[p.action] || 'Continuing') + ' now will interrupt ' + plural(n, 'running transfer') + '. Pause it first or confirm to go ahead anyway.</p>' +
        '<div class="power-actions">' +
        '<button class="btn ghost" type="button" data-action="power-dismiss">Keep running</button>' +
        '<button class="btn danger" type="button" data-action="power-force"' + (p.busy ? ' disabled' : '') + '>' + esc(POWER_LABEL[p.action] || 'Continue') + ' anyway</button>' +
        '</div></div></div>';
    }
    var pend = p.pending;
    if (!pend) {
      var a0 = p.action || 'shutdown';
      return '<div class="modal-back" data-action="modal-back" data-modal="power">' +
        '<div class="modal small power-modal" role="dialog" aria-modal="true" aria-label="Power">' +
        '<div class="ring" style="--ring:100%"><span>10</span></div>' +
        '<h3>' + esc(POWER_VERB[a0] || 'Starting') + '…</h3>' +
        '<p>Starting the 10-second countdown…</p>' +
        (p.error ? '<p class="msg err">' + esc(p.error) + '</p>' : '') +
        '<div class="power-actions"><button class="btn ghost" type="button" data-action="power-dismiss">Cancel</button><button class="btn danger" type="button" disabled>Do it now</button></div>' +
        '</div></div>';
    }
    var left = Math.max(0, pend.deadlineLocal - Date.now());
    var secs = Math.max(1, Math.ceil(left / 1000));
    var n2 = (S.state && S.state.active_transfers) || 0;
    var warn = n2 > 0 && pend.action !== 'lock' ? '<div class="power-warn">' + ic('i-alert') + ' ' + plural(n2, 'transfer') + ' still running — it will be interrupted.</div>' : '';
    return '<div class="modal-back" data-action="modal-back" data-modal="power">' +
      '<div class="modal small power-modal" role="dialog" aria-modal="true" aria-label="Power countdown">' +
      '<div class="ring" id="powerRing" style="--ring:' + Math.round(left / pend.ttl * 100) + '%"><span id="powerSecs">' + secs + '</span></div>' +
      '<h3 id="powerTitle">' + esc(POWER_VERB[pend.action] || 'Working') + ' in ' + secs + 's</h3>' +
      '<p>' + esc(POWER_DESC[pend.action] || '') + ' Cancel to keep this PC running.</p>' +
      warn +
      '<div class="power-actions">' +
      '<button class="btn ghost" type="button" data-action="power-cancel">Cancel</button>' +
      '<button class="btn danger" type="button" data-action="power-confirm">' + esc(POWER_LABEL[pend.action] || 'Do it') + ' now</button>' +
      '</div></div></div>';
  }

  function updatePowerDom() {
    if (S.modal !== 'power') { return; }
    var pend = S.power.pending;
    if (!pend) { return; }
    var left = Math.max(0, pend.deadlineLocal - Date.now());
    var secs = Math.max(0, Math.ceil(left / 1000));
    var ring = $('powerRing'), secsEl = $('powerSecs'), title = $('powerTitle');
    if (ring) { ring.style.setProperty('--ring', Math.round(Math.max(0, Math.min(1, left / pend.ttl)) * 100) + '%'); }
    if (secsEl) { secsEl.textContent = String(secs); }
    if (title) { title.textContent = (POWER_VERB[pend.action] || 'Working') + ' in ' + secs + 's'; }
  }

  function requestPower(action, confirmActive) {
    S.power.action = action;
    S.power.error = '';
    S.power.busy = true;
    if (!S.modal) { S.modal = 'power'; S.power.pending = null; S.power.needConfirm = false; }
    renderModal();
    var args = { action: action };
    if (confirmActive) { args.confirm_active = true; }
    invoke('power.request', args).then(function (r) {
      S.power.busy = false;
      S.power.needConfirm = false;
      S.power.dismissedId = null;
      S.power.pending = { id: r.id, action: r.action, ttl: Math.max(1000, Number(r.ttl_ms) || 10000), deadlineLocal: Date.now() + (Number(r.ttl_ms) || 10000) };
      renderModal();
      refresh();
    }).catch(function (e) {
      S.power.busy = false;
      var msg = friendlyError(e);
      if (msg.indexOf('still running') >= 0) {
        S.power.needConfirm = true;
        S.power.pending = null;
        S.power.error = '';
      } else {
        S.power.pending = null;
        S.power.error = msg;
      }
      renderModal();
      refresh();
    });
  }

  function cancelPower() {
    if (S.power.busy) { return; }
    S.power.busy = true;
    var pend = S.power.pending;
    invoke('power.cancel', pend && pend.id ? { ticket: pend.id } : {}).then(function () {
      S.power.busy = false;
      if (pend) { S.power.dismissedId = pend.id; }
      S.power.pending = null;
      S.power.needConfirm = false;
      if (S.modal === 'power') { S.modal = null; }
      renderModal();
      toast((pend && POWER_LABEL[pend.action] ? POWER_LABEL[pend.action] : 'Power action') + ' cancelled', 'info');
      refresh();
    }).catch(function (e) {
      S.power.busy = false;
      toast(friendlyError(e), 'err');
      renderModal();
    });
  }

  function confirmPower() {
    if (S.power.busy) { return; }
    S.power.busy = true;
    invoke('power.confirm').then(function () {
      S.power.busy = false;
      // power.done event settles the modal; refresh as a fallback.
      refresh();
    }).catch(function (e) {
      S.power.busy = false;
      toast(friendlyError(e), 'err');
      renderModal();
    });
  }

  function onPowerDone(p) {
    var wasOpen = S.modal === 'power';
    S.power.pending = null;
    S.power.needConfirm = false;
    S.power.busy = false;
    if (wasOpen) { S.modal = null; }
    renderModal();
    var label = POWER_LABEL[p.action] || String(p.action || 'Power');
    if (p.cancelled) {
      toast(label + ' cancelled', 'info');
    } else if (p.simulated) {
      toast(label + ' simulated — no OS command runs in this mode', 'info');
    } else if (p.executed) {
      toast(label + ' command sent to the system', 'ok');
    } else {
      toast(label + ' could not run: ' + (p.detail || 'unknown error'), 'err');
    }
    refresh();
  }

  /* ----- device modal ----- */

  function modalDevice() {
    var dev = null;
    var devs = (S.state && S.state.devices) || [];
    for (var i = 0; i < devs.length; i++) { if (devs[i].id === S.device.id) { dev = devs[i]; break; } }
    if (!dev) { return ''; }
    var scopes = S.device.scopes || [];
    var isSa = S.device.superadmin === true;
    var saRow = '<label class="perm sa' + (isSa ? '' : ' off') + '">' +
      '<span class="pico">' + ic(SUPERADMIN_OPTION.icon) + '</span>' +
      '<span class="txt"><b>' + esc(SUPERADMIN_OPTION.title) + '</b><small>' + esc(SUPERADMIN_OPTION.desc) + '</small></span>' +
      '<input type="checkbox" data-device-superadmin="1" aria-label="Grant Superadmin"' + (isSa ? ' checked' : '') + '>' +
      '<span class="switch"></span></label>';
    var perms = DEVICE_SCOPES.map(function (s) {
      var on = isSa || scopes.indexOf(s.id) >= 0;
      return '<label class="perm' + (on ? '' : ' off') + (isSa ? ' locked' : '') + '">' +
        '<span class="pico">' + ic(s.icon) + '</span>' +
        '<span class="txt"><b>' + esc(s.title) + '</b><small>' + esc(s.desc) + '</small></span>' +
        '<input type="checkbox" data-device-scope="' + s.id + '" aria-label="Grant ' + esc(s.title) + '"' + (on ? ' checked' : '') + (isSa ? ' disabled' : '') + '>' +
        '<span class="switch"></span></label>';
    }).join('');
    return '<div class="modal-back" data-action="modal-back" data-modal="device">' +
      '<div class="modal medium" role="dialog" aria-modal="true" aria-label="Device details">' +
      '<div class="modal-head"><div><h3>' + esc(dev.name) + '</h3><p>' + esc(platformLabel(dev.platform)) + ' · ' + (dev.online ? 'online' : 'offline') + ' · paired ' + esc(timeAgo(dev.paired_at)) + '</p></div>' +
      '<button class="icon-btn" type="button" data-action="device-close" aria-label="Close">' + ic('i-x') + '</button></div>' +
      '<div class="kv"><span>Fingerprint</span><b>' + esc(dev.fp) + '</b></div>' +
      '<div class="kv"><span>Device id</span><b>' + esc(dev.id) + '</b></div>' +
      '<div class="kv"><span>Last seen</span><b>' + (dev.last_seen ? esc(fmtDate(dev.last_seen) + ' ' + fmtClock(dev.last_seen)) : 'never') + '</b></div>' +
      '<div class="kv"><span>Address</span><b>' + esc(dev.addr || '—') + '</b></div>' +
      '<span class="field-label">Scopes granted</span>' +
      '<div class="perms" role="group" aria-label="Scopes">' + saRow + perms + '</div>' +
      (isSa ? '<p class="msg ok" role="status">' + ic('i-shield') + ' Superadmin is on \u2014 this device gets every scope and skips permission prompts.</p>' : '') +
      (S.device.error ? '<p class="msg err" role="alert">' + esc(S.device.error) + '</p>' : '') +
      '<div class="modal-actions" style="justify-content:space-between">' +
      '<button class="btn danger-soft" type="button" data-action="device-revoke" data-id="' + esc(dev.id) + '">' + ic('i-trash') + ' Revoke access</button>' +
      '<span style="display:flex;gap:8px"><button class="btn ghost" type="button" data-action="device-close">Cancel</button>' +
      '<button class="btn dark" type="button" data-action="device-save-scopes"' + (S.device.busy ? ' disabled' : '') + '>' + (S.device.busy ? 'Saving…' : 'Save access') + '</button></span>' +
      '</div>' +
      '<p class="modal-note">Changing scopes or Superadmin closes the device\u2019s open sessions so the new access applies on its next connect. Superadmin lets the device perform every action \u2014 including screen view, control and power \u2014 without a permission prompt on this PC. Revoking deletes the pinned key immediately.</p>' +
      '</div></div>';
  }

  function openDeviceModal(id) {
    var devs = (S.state && S.state.devices) || [];
    var dev = null;
    for (var i = 0; i < devs.length; i++) { if (devs[i].id === id) { dev = devs[i]; break; } }
    if (!dev) { return; }
    S.device = { id: dev.id, scopes: (dev.scopes || []).slice(), superadmin: dev.superadmin === true, busy: false, error: '' };
    S.modal = 'device';
    renderModal();
  }

  function saveDeviceScopes() {
    if (S.device.busy) { return; }
    S.device.busy = true;
    S.device.error = '';
    renderModal();
    var payload = { id: S.device.id, scopes: S.device.scopes, superadmin: S.device.superadmin === true };
    invoke('device.scopes', payload).then(function (r) {
      S.device.busy = false;
      S.modal = null;
      renderModal();
      var label = r.superadmin ? 'Superadmin access saved' : (r.changed ? 'Scopes updated' : 'No scope changes');
      toast(r.changed ? (label + (r.closed_sessions ? ' · ' + plural(r.closed_sessions, 'session') + ' closed, device must reconnect' : '')) : 'No scope changes', r.changed ? 'ok' : 'info');
      refresh();
    }).catch(function (e) {
      S.device.busy = false;
      S.device.error = friendlyError(e);
      renderModal();
    });
  }

  /* ----- screen view consent modal ----- */

  function modalScreenConsent() {
    var r = S.screenConsent.req;
    if (!r) { return ''; }
    var left = Math.max(0, Math.ceil((Number(r.deadlineLocal) - Date.now()) / 1000));
    return '<div class="modal-back" data-action="modal-back" data-modal="screen">' +
      '<div class="modal small" role="dialog" aria-modal="true" aria-label="Screen view request">' +
      '<div class="modal-head"><div><h3>' + esc(r.device || 'A phone') + ' wants to view this PC\u2019s screen</h3>' +
      '<p>Frames are captured on demand at 1280\u00d7720 JPEG, up to 4 fps, with the mouse cursor drawn in, together with this PC\u2019s system audio (speaker loopback), and sent only to this phone while the session is live. Nothing is recorded to disk.</p></div>' +
      '<button class="icon-btn" type="button" data-action="screen-consent-deny" aria-label="Deny screen view">' + ic('i-x') + '</button></div>' +
      '<div class="screen-consent-meta"><span class="chip warn" id="screenConsentChip"><i></i><span id="screenConsentLeft">Expires in ' + left + 's</span></span></div>' +
      (S.screenConsent.error ? '<p class="msg err" role="alert">' + esc(S.screenConsent.error) + '</p>' : '') +
      '<div class="modal-actions">' +
      '<button class="btn ghost" type="button" data-action="screen-consent-deny"' + (S.screenConsent.busy ? ' disabled' : '') + '>Deny</button>' +
      '<button class="btn dark" type="button" data-action="screen-consent-allow" id="screenAllowBtn"' + (S.screenConsent.busy ? ' disabled' : '') + '>' + ic('i-eye') + (S.screenConsent.busy ? ' Answering\u2026' : ' Allow screen view') + '</button>' +
      '</div>' +
      '<p class="modal-note">While a phone is viewing, a persistent banner stays pinned to the top of this window with a Stop button. Capture pauses while the pairing window is open and stops when the PC locks. System audio (what this PC plays) is streamed only while the screen view is live.</p>' +
      '</div></div>';
  }

  function updateScreenConsentDom() {
    var el = $('screenConsentLeft');
    var r = S.screenConsent.req;
    if (!el || !r) { return; }
    var left = Math.max(0, Math.ceil((Number(r.deadlineLocal) - Date.now()) / 1000));
    el.textContent = left > 0 ? 'Expires in ' + left + 's' : 'Expired \u2014 waiting for the PC to clear it';
  }

  function answerScreenConsent(allow) {
    var r = S.screenConsent.req;
    if (!r || S.screenConsent.busy) { return; }
    S.screenConsent.busy = true;
    S.screenConsent.error = '';
    renderModal();
    invoke('screen.consent', { id: r.id, allow: !!allow }).then(function () {
      S.screenConsent.busy = false;
      S.screenConsent.req = null;
      if (S.modal === 'screen') { S.modal = null; renderModal(); }
      toast(allow ? 'Screen view allowed \u2014 ' + (r.device || 'the phone') + ' can see this PC' : 'Screen view denied', allow ? 'ok' : 'info');
      refresh();
    }).catch(function (e) {
      S.screenConsent.busy = false;
      S.screenConsent.error = friendlyError(e);
      renderModal();
      refresh();
    });
  }

  function openScreenRequestFromState() {
    var pend = (S.state && S.state.screen && Array.isArray(S.state.screen.pending)) ? S.state.screen.pending : [];
    if (!pend.length) { return; }
    var pr = pend[0];
    S.screenConsent.req = {
      id: pr.id, device: pr.device || 'A phone', device_id: pr.device_id || '',
      deadlineLocal: Number(pr.expires_at) || (Date.now() + 60000)
    };
    S.screenConsent.busy = false;
    S.screenConsent.error = '';
    S.modal = 'screen';
    renderModal();
  }

  /* ----- confirm modal ----- */

  function modalConfirm() {
    var c = S.confirm;
    return '<div class="modal-back" data-action="modal-back" data-modal="confirm">' +
      '<div class="modal small" role="dialog" aria-modal="true" aria-label="Confirm">' +
      '<div class="modal-head"><div><h3>' + esc(c.title) + '</h3><p>' + esc(c.body) + '</p></div>' +
      '<button class="icon-btn" type="button" data-action="confirm-cancel" aria-label="Close">' + ic('i-x') + '</button></div>' +
      '<div class="modal-actions"><button class="btn ghost" type="button" data-action="confirm-cancel">Cancel</button>' +
      '<button class="btn ' + (c.danger ? 'danger' : 'dark') + '" type="button" data-action="confirm-ok">' + esc(c.okLabel || 'Confirm') + '</button></div>' +
      '</div></div>';
  }

  function askConfirm(title, body, okLabel, danger, onOk) {
    S.confirm = { title: title, body: body, okLabel: okLabel, danger: !!danger, onOk: onOk };
    S.modal = 'confirm';
    renderModal();
  }

  /* ---------- actions ---------- */

  function go(view) {
    if (!VIEWS[view]) { return; }
    S.view = view;
    if (view === 'settings') {
      S.settingsDraft = null;
      S.settingsDirty = false;
      S.settingsError = '';
    }
    renderChrome();
    renderView();
    var main = $('main');
    if (main) { main.scrollTop = 0; }
  }

  function pickFilesAndSend() {
    if (S.state && S.state.preview) { toast('Preview mode — sending is disabled', 'info'); return; }
    invoke('fs.pick_files').then(function (r) {
      var paths = (r && Array.isArray(r.paths) && r.paths.length) ? r.paths : (r && r.path ? [r.path] : []);
      if (!paths.length) { return; }
      openPicker(paths, null);
    }).catch(function (e) { toast(friendlyError(e), 'err'); });
  }

  function transferAction(action, id) {
    if (!id) { return; }
    invoke('transfer.' + action, { id: id }).then(function (r) {
      if (action === 'pause') { toast('Transfer paused', 'info'); }
      if (action === 'resume') { toast('Transfer resumed', 'ok'); }
      if (action === 'cancel') { toast('Transfer cancelled' + (r && r.staging_removed ? ' · partial files removed' : ''), 'info'); }
      refresh();
    }).catch(function (e) {
      toast(friendlyError(e), 'err');
      refresh();
    });
  }

  function refreshDrives() {
    invoke('drives.list').then(function (d) {
      if (S.state) {
        S.state.drives = d;
        renderView();
      }
      toast(d && d.ok ? 'Drives refreshed' : 'Drive probe unavailable' + (d && d.source === 'fallback' ? ' — showing shared folders' : ''), d && d.ok ? 'ok' : 'info');
    }).catch(function (e) { toast(friendlyError(e), 'err'); });
  }

  /* ---------- connection health (LAN reachability) ---------- */

  // Warning callout for the cached network diagnostics (app.state.network).
  // Explains why another PC/phone on the same network cannot reach port 47802
  // and offers the one-click elevated repair when the backend says it can.
  function netCallout(withActions) {
    var net = (S.state && S.state.network) || null;
    if (!net || net.ok !== false || net.not_checked || !Array.isArray(net.issues) || !net.issues.length) { return ''; }
    var rows = net.issues.map(function (it) {
      return '<li><b>' + esc(it.title || it.code || 'Connection issue') + '</b> — ' + esc(it.detail || '') + '</li>';
    }).join('');
    var actions = '';
    if (withActions !== false) {
      var fixBtn = net.fixable ? '<button class="btn primary sm" type="button" data-action="network-fix"' + (S.net.busy ? ' disabled' : '') + '>' + ic('i-shield') + ' ' + (S.net.busy ? 'Waiting for administrator approval…' : 'Fix connection (admin)') + '</button>' : '';
      actions = '<div class="net-warn-actions">' + fixBtn + '<button class="btn ghost sm" type="button" data-action="network-check"' + (S.net.busy ? ' disabled' : '') + '>Re-check</button></div>';
    }
    var msg = S.net.msg ? '<p class="msg ' + (S.net.ok ? 'ok' : 'err') + '" style="margin:8px 0 0">' + esc(S.net.msg) + '</p>' : '';
    return '<div class="net-warn" role="alert">' +
      '<div class="net-warn-head"><span class="net-warn-ico">' + ic('i-alert') + '</span><div>' +
      '<b>Other devices on this network can\'t reach this PC</b>' +
      '<span>Pairing and the phone web app need TCP ports 47802 and 47880 open to the local network.</span>' +
      '</div></div>' +
      '<ul>' + rows + '</ul>' + actions + msg +
      '</div>';
  }

  function netHealthCard(st) {
    var net = (st && st.network) || null;
    if (!net || net.not_checked) { return ''; }
    var prof = 'not checked';
    if (net.profile_available) {
      prof = net.lan_public ? 'Public — other devices are blocked' : 'Private';
      if (net.lan_alias) { prof += ' · ' + net.lan_alias; }
    }
    var fw = net.firewall || st.firewall || {};
    var fwText = 'not checked';
    if (fw.available) {
      fwText = fw.all_present ? 'all four rules present · private only' : (fw.base_present ? 'base rules present · :47802 missing' : 'rules missing');
    }
    var tlText = 'off';
    if (net.trusted_lan) { tlText = (net.gateway && net.gateway.ws) ? ('listening on :' + (st.ws_port || 47802)) : ('on, but :' + (st.ws_port || 47802) + ' is not listening'); }
    var uiText = (net.gateway && net.gateway.pwa) ? ('listening on :' + (st.ui_port || 47880)) : 'not listening';
    var httpsText = 'not listening';
    if (net.gateway && net.gateway.https) {
      httpsText = 'listening on :' + (st.https_port || 47881) + (st.https_trusted ? ' · local CA trusted' : ' · self-signed');
    }
    var fixBtn = net.fixable ? '<button class="btn dark sm" type="button" data-action="network-fix"' + (S.net.busy ? ' disabled' : '') + '>' + ic('i-shield') + ' ' + (S.net.busy ? 'Waiting for approval…' : 'Fix connection') + '</button>' : '';
    var msg = S.net.msg ? '<p class="msg ' + (S.net.ok ? 'ok' : 'err') + '" style="margin:8px 0 0">' + esc(S.net.msg) + '</p>' : '';
    return '<div class="set-card">' +
      '<div class="set-row" style="display:block"><h5 style="margin-bottom:8px">Connection health</h5>' +
      '<div class="kv"><span>LAN address</span><b>' + esc(st.ip) + '</b></div>' +
      '<div class="kv"><span>Network profile</span><b>' + esc(prof) + '</b></div>' +
      '<div class="kv"><span>Windows Firewall</span><b>' + esc(fwText) + '</b></div>' +
      '<div class="kv"><span>Trusted LAN (:47802)</span><b>' + esc(tlText) + '</b></div>' +
      '<div class="kv"><span>Phone UI (:47880)</span><b>' + esc(uiText) + '</b></div>' +
      '<div class="kv"><span>Phone UI HTTPS (:47881)</span><b>' + esc(httpsText) + '</b></div>' +
      netCallout(false) + msg +
      '<div class="row" style="margin-top:10px;gap:8px;flex-wrap:wrap">' +
      '<button class="btn ghost sm" type="button" data-action="network-check"' + (S.net.busy ? ' disabled' : '') + '>' + ic('i-shield') + ' Re-check</button>' + fixBtn +
      '</div></div></div>';
  }

  function networkRun(kind) {
    if (S.net.busy) { return; }
    S.net.busy = true;
    S.net.msg = '';
    renderView();
    renderModal();
    var p = kind === 'fix' ? invoke('network.fix') : invoke('network.check');
    p.then(function (r) {
      S.net.busy = false;
      if (S.state && r && r.network) { S.state.network = r.network; }
      if (S.state && r && r.firewall) { S.state.firewall = r.firewall; }
      if (kind === 'fix') {
        var ok = !!(r && r.ok);
        S.net.ok = ok;
        if (ok) {
          var res = (r && r.result) || {};
          var bits = [];
          if (res.profiles_changed && res.profiles_changed.length) { bits.push('network set to Private'); }
          if (res.rules_added && res.rules_added.length) { bits.push(res.rules_added.length + ' firewall rules added'); }
          S.net.msg = 'Connection fixed' + (bits.length ? ' — ' + bits.join(', ') : '') + '. Other devices can connect now.';
          toast('Connection fixed', 'ok');
        } else {
          S.net.msg = (r && r.hint) || 'The connection repair did not complete.';
          toast(S.net.msg, 'err');
        }
      }
      refresh();
      renderView();
      renderModal();
    }).catch(function (e) {
      S.net.busy = false;
      S.net.ok = false;
      S.net.msg = friendlyError(e);
      toast(friendlyError(e), 'err');
      renderView();
      renderModal();
    });
  }

  // Windows Firewall card: check / add / remove through the bridge. The
  // backend caches the fresh status in app.state, so the card updates on the
  // next refresh; the message line shows the immediate outcome.
  function firewallRun(kind) {
    if (S.firewall.busy) { return; }
    S.firewall.busy = true;
    S.firewall.msg = '';
    renderView();
    var p = kind === 'status' ? invoke('firewall.status') : invoke(kind === 'apply' ? 'firewall.apply' : 'firewall.remove', {});
    p.then(function (r) {
      S.firewall.busy = false;
      S.firewall.ok = true;
      if (S.state && r && r.firewall) { S.state.firewall = r.firewall; }
      if (r && Array.isArray(r.commands)) { S.firewall.commands = r.commands; }
      if (kind === 'apply') {
        var n = (r && r.added) ? r.added.length : 0;
        S.firewall.msg = n + ' firewall ' + (n === 1 ? 'rule' : 'rules') + ' added (private profile only).';
        toast('Firewall rules added', 'ok');
      } else if (kind === 'remove') {
        var m = (r && r.removed) ? r.removed.length : 0;
        S.firewall.msg = m + ' firewall ' + (m === 1 ? 'rule' : 'rules') + ' removed.';
        toast('Firewall rules removed', 'ok');
      } else {
        S.firewall.msg = '';
      }
      refresh();
      renderView();
    }).catch(function (e) {
      S.firewall.busy = false;
      S.firewall.ok = false;
      S.firewall.msg = friendlyError(e);
      toast(friendlyError(e), 'err');
      renderView();
    });
  }

  function saveSetting(args, okMsg, errTarget) {
    return invoke('settings.set', args).then(function (r) {
      S.settingsDirty = false;
      S.settingsDraft = null;
      S.settingsError = '';
      if (okMsg) { toast(typeof okMsg === 'function' ? okMsg(r) : okMsg, 'ok'); }
      refresh();
      return r;
    }).catch(function (e) {
      var msg = friendlyError(e);
      if (errTarget === 'settings') { S.settingsError = msg; renderView(); }
      toast(msg, 'err');
      throw e;
    });
  }

  function onAction(action, el, ev) {
    var id = el.getAttribute('data-id');
    switch (action) {
      case 'nav':
        go(el.getAttribute('data-nav'));
        break;
      case 'open-url':
        if (ev && ev.preventDefault) { ev.preventDefault(); }
        openExternal(el.getAttribute('data-url') || '');
        break;

      case 'pair-open-modal':
        openPairModal();
        break;
      case 'pair-review':
        S.modal = 'pair';
        S.pair.error = '';
        renderChrome();
        renderModal();
        break;
      case 'pair-close':
        closePairModal();
        break;
      case 'pair-open-window':
        openPairWindow();
        break;
      case 'pair-cancel-window':
        cancelPairWindow();
        break;
      case 'pair-allow':
        allowPairing();
        break;
      case 'pair-copy-link':
        copyPairLink();
        break;

      case 'send-files':
        pickFilesAndSend();
        break;
      case 'xfer-pause':
        transferAction('pause', id);
        break;
      case 'xfer-resume':
        transferAction('resume', id);
        break;
      case 'xfer-cancel':
        transferAction('cancel', id);
        break;

      case 'picker-close':
        S.modal = null;
        renderModal();
        break;
      case 'picker-policy':
        S.picker.policy = el.getAttribute('data-policy') || 'keep_both';
        renderModal();
        break;
      case 'picker-browse':
        invoke('fs.pick_folder').then(function (r) {
          var p = r && r.path ? r.path : null;
          if (p) {
            S.picker.customDest = p;
            S.picker.dest = p;
            S.picker.error = '';
            renderModal();
          }
        }).catch(function (e) { S.picker.error = friendlyError(e); renderModal(); });
        break;
      case 'picker-add-folder':
        invoke('fs.pick_folder').then(function (r) {
          var p = r && r.path ? r.path : null;
          if (p && S.picker.paths.indexOf(p) < 0) {
            S.picker.paths.push(p);
            renderModal();
          }
        }).catch(function (e) { S.picker.error = friendlyError(e); renderModal(); });
        break;
      case 'picker-start':
        startSend();
        break;

      case 'device-open':
        openDeviceModal(id);
        break;
      case 'device-close':
        S.modal = null;
        renderModal();
        break;
      case 'device-save-scopes':
        saveDeviceScopes();
        break;
      case 'device-revoke':
        var dev = ((S.state && S.state.devices) || []).filter(function (d) { return d.id === id; })[0];
        var dname = dev ? dev.name : 'this device';
        askConfirm('Revoke ' + dname + '?', 'This deletes the pinned key and closes its sessions immediately. ' + dname + ' must pair again to reconnect.', 'Revoke access', true, function () {
          invoke('device.revoke', { id: id }).then(function (r) {
            toast('Revoked ' + dname + (r && r.closed_sessions ? ' · ' + plural(r.closed_sessions, 'session') + ' closed' : ''), 'ok');
            refresh();
          }).catch(function (e) { toast(friendlyError(e), 'err'); });
        });
        break;

      case 'power-open':
        requestPower(el.getAttribute('data-power') || 'shutdown', false);
        break;
      case 'power-cancel':
      case 'power-dismiss':
        cancelPower();
        break;
      case 'power-confirm':
        confirmPower();
        break;
      case 'power-force':
        requestPower(S.power.action || 'shutdown', true);
        break;

      case 'wake-send':
        sendWake(el.getAttribute('data-target') || '');
        break;
      case 'wake-dismiss':
        clearWakeWait();
        S.wake.error = '';
        renderView();
        break;

      case 'settings-save-name':
        var nameInput = $('setName');
        var d0 = settingsDraft();
        if (nameInput) { d0.device_name = nameInput.value; }
        saveSetting({ device_name: d0.device_name }, 'Device name saved', 'settings').catch(function () { });
        break;
      case 'root-add':
        invoke('fs.pick_folder').then(function (r) {
          var p = r && r.path ? r.path : null;
          if (!p) { return; }
          var d1 = settingsDraft();
          if (d1.shared_roots.indexOf(p) < 0) {
            d1.shared_roots.push(p);
            S.settingsDirty = true;
            S.settingsError = '';
            renderView();
          }
        }).catch(function (e) { S.settingsError = friendlyError(e); renderView(); });
        break;
      case 'root-remove':
        var idx = parseInt(el.getAttribute('data-i'), 10);
        var d2 = settingsDraft();
        if (idx >= 0 && idx < d2.shared_roots.length) {
          d2.shared_roots.splice(idx, 1);
          S.settingsDirty = true;
          S.settingsError = '';
          renderView();
        }
        break;
      case 'roots-save':
        var d3 = settingsDraft();
        saveSetting({ shared_roots: d3.shared_roots }, 'Shared folders saved', 'settings').catch(function () { });
        break;

      case 'firewall-check':
        firewallRun('status');
        break;
      case 'network-check':
        networkRun('check');
        break;
      case 'network-fix':
        networkRun('fix');
        break;
      case 'firewall-apply':
        firewallRun('apply');
        break;
      case 'firewall-remove':
        askConfirm('Remove YConnect firewall rules?', 'This deletes the four private-profile rules: Control 47800-47801 (TLS + bulk), Phone UI 47880, Discovery 47810 UDP and Trusted LAN 47802. Windows Firewall may block phones until you add them again.', 'Remove rules', true, function () {
          firewallRun('remove');
        });
        break;
      case 'app-quit':
        askConfirm('Quit YConnect?', 'The node stops and this window closes. Phones lose access until you start YConnect again.', 'Quit YConnect', true, function () {
          invoke('app.quit').catch(function (e) { toast(friendlyError(e), 'err'); });
        });
        break;

      case 'remote-stop':
        if (S.remoteStopBusy) { break; }
        S.remoteStopBusy = true;
        renderChrome();
        renderView();
        invoke('remote.stop').then(function () {
          S.remoteStopBusy = false;
          refresh();
        }).catch(function (e) {
          S.remoteStopBusy = false;
          toast('Could not stop remote control: ' + friendlyError(e), 'err');
          renderChrome();
          renderView();
        });
        break;

      case 'screen-stop':
        if (S.screenStopBusy) { break; }
        S.screenStopBusy = true;
        renderChrome();
        renderView();
        invoke('screen.stop').then(function (r) {
          S.screenStopBusy = false;
          var n = Number(r && r.stopped) || 0;
          if (n > 0) { toast('Screen view stopped', 'ok'); }
          refresh();
        }).catch(function (e) {
          S.screenStopBusy = false;
          toast('Could not stop screen view: ' + friendlyError(e), 'err');
          renderChrome();
          renderView();
        });
        break;
      case 'screen-consent-allow':
        answerScreenConsent(true);
        break;
      case 'screen-consent-deny':
        answerScreenConsent(false);
        break;
      case 'screen-review':
        openScreenRequestFromState();
        break;

      case 'activity-refresh':
        invoke('activity.list', { limit: 60 }).then(function (r) {
          if (S.state && r && Array.isArray(r.rows)) { S.state.audit = r.rows; renderView(); }
          toast('Activity refreshed', 'info');
        }).catch(function (e) { toast(friendlyError(e), 'err'); });
        break;
      case 'drives-refresh':
        refreshDrives();
        break;

      case 'confirm-cancel':
        S.modal = null;
        renderModal();
        break;
      case 'confirm-ok':
        var fn = S.confirm.onOk;
        S.modal = null;
        renderModal();
        if (typeof fn === 'function') { fn(); }
        break;

      case 'modal-back':
        if (ev && ev.target !== el) { break; }
        if (S.modal === 'pair') { closePairModal(); }
        else if (S.modal === 'power') { cancelPower(); }
        else if (S.modal === 'screen') { answerScreenConsent(false); }
        else { S.modal = null; renderModal(); }
        break;
      default:
        break;
    }
  }

  function onInput(ev) {
    var t = ev.target;
    if (!t || !t.id) { return; }
    if (t.id === 'setName') {
      var d = settingsDraft();
      d.device_name = t.value;
    }
  }

  function onChange(ev) {
    var t = ev.target;
    if (!t || !t.getAttribute) { return; }
    var pairScope = t.getAttribute('data-pair-scope');
    if (pairScope) {
      S.pair.selected[pairScope] = !!t.checked;
      S.pair.error = '';
      renderModal();
      return;
    }
    var devSa = t.getAttribute('data-device-superadmin');
    if (devSa) {
      S.device.superadmin = !!t.checked;
      S.device.error = '';
      renderModal();
      return;
    }
    var devScope = t.getAttribute('data-device-scope');
    if (devScope) {
      if (S.device.superadmin) { return; }
      var i = S.device.scopes.indexOf(devScope);
      if (t.checked && i < 0) { S.device.scopes.push(devScope); }
      if (!t.checked && i >= 0) { S.device.scopes.splice(i, 1); }
      S.device.error = '';
      renderModal();
      return;
    }
    var dest = t.getAttribute('data-dest');
    if (dest) {
      S.picker.dest = dest;
      S.picker.error = '';
      renderModal();
      return;
    }
    if (t.id === 'trustedToggle') {
      if (t.checked) {
        // Re-render first so the switch reflects the stored value until confirmed.
        renderView();
        askConfirm('Turn on Trusted LAN?', 'This opens plain, unencrypted WebSocket port 47802 for phones on this network. Only turn it on on a network you trust — turning it off again closes the port and cuts those sessions.', 'Turn on Trusted LAN', true, function () {
          saveSetting({ trusted_lan: 'on' }, function (r) {
            return 'Trusted LAN is on — :' + ((S.state && S.state.ws_port) || 47802) + ' is unencrypted';
          }).catch(function () { renderView(); });
        });
      } else {
        saveSetting({ trusted_lan: 'off' }, function (r) {
          var n = Number(r && r.closed_sessions) || 0;
          return 'Trusted LAN off' + (n ? ' · ' + plural(n, 'session') + ' closed' : '');
        }).catch(function () { renderView(); });
      }
      return;
    }
    if (t.id === 'minToggle') {
      saveSetting({ start_minimized: t.checked ? 'on' : 'off' }, 'Start minimized saved').catch(function () { renderView(); });
      return;
    }
    if (t.id === 'autostartToggle') {
      saveSetting({ autostart: t.checked ? 'on' : 'off' }, function () {
        return t.checked ? 'YConnect will start with Windows, minimized' : 'Start with Windows off';
      }).catch(function () { renderView(); });
      return;
    }
    if (t.id === 'closeToBgToggle') {
      var tw = (String((S.state && S.state.os) || '').toLowerCase() === 'windows') ? 'system tray' : 'taskbar';
      saveSetting({ close_to_background: t.checked ? 'on' : 'off' }, function () {
        return t.checked ? ('Close button now minimizes to the ' + tw) : 'Close button now quits YConnect';
      }).catch(function () { renderView(); });
      return;
    }
  }

  /* ---------- bridge events ---------- */

  function onProgress(p) {
    if (!S.state || !p || !p.id) { return; }
    var list = S.state.transfers || [];
    var t = null;
    for (var i = 0; i < list.length; i++) { if (list[i].id === p.id) { t = list[i]; break; } }
    if (!t) { refresh(); return; }
    var st = 'active';
    if (p.state === 'done') { st = 'done'; }
    else if (p.state === 'paused') { st = 'paused'; }
    else if (p.state === 'cancelled') { st = 'cancelled'; }
    else if (p.state === 'failed') { st = 'failed'; }
    t.state = st;
    t.phase = p.state;
    t.done = p.done;
    t.total = p.total;
    t.speed = p.speed;
    t.eta_s = p.eta_s;
    t.can_pause = st === 'active';
    t.can_resume = st === 'paused';
    t.can_cancel = st === 'active' || st === 'paused';
    if (st === 'active') { t.error = null; }
    // Update counters in place.
    var running = 0;
    for (var j = 0; j < list.length; j++) { if (list[j].state === 'active' || list[j].state === 'paused') { running++; } }
    S.state.running_count = running;
    if (S.view === 'overview' || S.view === 'transfers') {
      renderView();
      renderNav();
    }
  }

  function mergeAudit(row) {
    if (!row || !S.state) { return; }
    var list = S.state.audit || [];
    for (var i = 0; i < list.length; i++) { if (list[i].id === row.id) { return; } }
    list.unshift(row);
    if (list.length > 60) { list.length = 60; }
    S.state.audit = list;
    if (S.view === 'activity') { renderView(); }
  }

  function attachBridge() {
    if (!bridge || typeof bridge.on !== 'function') { return; }
    bridge.on('app.state', function (s) { applyState(s); });
    bridge.on('state.changed', function () { refresh(); });

    bridge.on('pair.pending', function (p) {
      if (!p || !p.id) { return; }
      S.pair.pending = p;
      S.pair.error = '';
      S.pair.success = '';
      // The node only emits this while a pairing window is open, so adopt the
      // window even if this page never saw pair.open (reloaded UI) or its
      // local countdown drifted. The server stays authoritative.
      var exp = Number(p.expires_at) || 0;
      if (!S.pair.win) {
        S.pair.win = { code: '', url: '', ip: '', ui_port: 0, adopted: true };
        S.pair.ttlMs = Math.max(1000, exp ? (exp - Date.now()) : (S.pair.ttlMs || 180000));
      }
      S.pair.closed = false;
      S.pair.expired = false;
      if (exp > 0) { S.pair.expiresLocal = Math.max(S.pair.expiresLocal, exp); }
      else if (Date.now() >= S.pair.expiresLocal) { S.pair.expiresLocal = Date.now() + 15000; }
      var otherModal = S.modal && S.modal !== 'pair';
      if (!otherModal) { S.modal = 'pair'; }
      toast((p.name || 'A device') + ' wants to pair — press “Allow this device”', 'info');
      renderChrome();
      renderModal();
      refresh();
    });
    bridge.on('pair.closed', function (ev) {
      var reason = ev && ev.reason ? ev.reason : 'closed';
      if (S.pair.win) {
        S.pair.pending = null;
        S.pair.closed = true;
        if (reason === 'allowed' && !S.pair.success) { S.pair.success = 'Device paired.'; }
        if (S.modal === 'pair') { renderModal(); }
      }
      renderChrome();
      refresh();
    });

    bridge.on('transfer.progress', onProgress);
    bridge.on('transfer.done', function (p) {
      toast('Transfer complete', 'ok');
      refresh();
    });
    bridge.on('transfer.error', function (p) {
      toast('Transfer failed: ' + ((p && p.error) || 'unknown error'), 'err');
      refresh();
    });

    bridge.on('power.tick', function (p) {
      if (!p || !S.power.pending || S.power.pending.id !== p.id) { return; }
      S.power.pending.deadlineLocal = Date.now() + (Number(p.remaining_ms) || 0);
      updatePowerDom();
    });
    bridge.on('power.done', function (p) { if (p) { onPowerDone(p); } });

    bridge.on('remote.session', function (p) {
      if (!p) { return; }
      if (S.state) {
        if (!S.state.remote) { S.state.remote = {}; }
        S.state.remote.active = p.active === true;
        if (p.active === true) {
          S.state.remote.device = p.device || S.state.remote.device || 'A phone';
          S.state.remote.since = p.since || Date.now();
        }
      }
      if (p.active === true) {
        toast((p.device || 'A phone') + ' started controlling this PC', 'info');
      } else if (p.reason === 'helper_died') {
        toast('Input helper stopped unexpectedly — remote control ended', 'err');
      } else if (p.reason === 'desktop') {
        toast('Remote control stopped', 'ok');
      } else if (p.reason === 'user') {
        toast('Remote control ended from ' + (p.device || 'the phone'), 'info');
      } else if (p.reason === 'idle') {
        toast('Remote control ended after 10 minutes without input', 'info');
      } else if (p.reason === 'revoked') {
        toast('Remote control ended — device revoked', 'info');
      } else if (p.reason === 'shutdown') {
        toast('Remote control ended — YConnect is closing', 'info');
      }
      renderChrome();
      if (S.view === 'remote') { renderView(); }
      refresh();
    });

    bridge.on('screen.request', function (p) {
      if (!p || !p.id) { return; }
      S.screenConsent.req = {
        id: p.id, device: p.device || 'A phone', device_id: p.device_id || '',
        deadlineLocal: Date.now() + (Number(p.expires_in_ms) || 60000)
      };
      S.screenConsent.busy = false;
      S.screenConsent.error = '';
      S.modal = 'screen';
      renderModal();
      refresh();
    });

    bridge.on('screen.state', function (p) {
      if (!p) { return; }
      if (S.state) {
        if (!S.state.screen) { S.state.screen = {}; }
        S.state.screen.active = p.active === true;
        if (p.active === true) {
          S.state.screen.device = p.device || S.state.screen.device || 'A phone';
          S.state.screen.since = p.since || Date.now();
          S.state.screen.viewers = Number(p.viewers) || 1;
        } else {
          S.state.screen.device = '';
          S.state.screen.since = 0;
          S.state.screen.viewers = 0;
        }
        S.state.screen.pending = p.pending || [];
      }
      if (S.modal === 'screen' && S.screenConsent.req) {
        if (p.active === true || p.pending === 0) {
          S.screenConsent.req = null;
          S.modal = null;
          renderModal();
        }
      }
      if (p.active === true) {
        toast((p.device || 'A phone') + ' is viewing this PC\u2019s screen', 'info');
      } else if (p.reason === 'desktop') {
        toast('Screen view stopped', 'ok');
      } else if (p.reason === 'user') {
        toast('Screen view ended from ' + (p.device || 'the phone'), 'info');
      } else if (p.reason === 'locked') {
        toast('Screen view stopped \u2014 this PC is locked', 'info');
      } else if (p.reason === 'revoked') {
        toast('Screen view ended \u2014 device revoked', 'info');
      } else if (p.reason === 'disconnect') {
        toast('Screen view ended \u2014 phone disconnected', 'info');
      } else if (p.reason === 'expired') {
        toast('Screen view request expired', 'info');
      } else if (p.reason === 'denied') {
        toast('Screen view request denied', 'info');
      } else if (p.reason === 'capture_failed' || p.reason === 'worker_died') {
        toast('Screen capture stopped unexpectedly on this PC', 'err');
      } else if (p.reason === 'shutdown') {
        toast('Screen view ended \u2014 YConnect is closing', 'info');
      }
      renderChrome();
      if (S.view === 'remote') { renderView(); }
      refresh();
    });

    bridge.on('audit.appended', mergeAudit);
    bridge.on('device.seen', function () { refresh(); });
    bridge.on('device.gone', function () { refresh(); });
    bridge.on('files.dropped', function (p) {
      var paths = (p && Array.isArray(p.paths)) ? p.paths : [];
      if (paths.length) { openPicker(paths, null); }
    });
    bridge.on('toast', function (p) {
      if (!p) { return; }
      var text = typeof p === 'string' ? p : (p.text || p.message || '');
      if (text) { toast(text, (p && p.type) || 'info'); }
    });
    // Tray menu "Quit YConnect" (Windows): the helper writes tray.quit, the
    // node pushes tray.quit here, and the normal quit path closes the window
    // and stops the servers cleanly. No confirm dialog: the user asked in the tray.
    bridge.on('tray.quit', function () {
      invoke('app.quit').catch(function () {});
    });
  }

  /* ---------- drag & drop overlay ---------- */

  function attachDragDrop() {
    var overlay = $('dropOverlay');
    var depth = 0;
    function hide() { depth = 0; if (overlay) { overlay.hidden = true; } }
    window.addEventListener('dragenter', function (ev) {
      if (!ev.dataTransfer) { return; }
      depth++;
      if (overlay && S.state && !S.state.preview) { overlay.hidden = false; }
    });
    window.addEventListener('dragleave', function () {
      depth = Math.max(0, depth - 1);
      if (depth === 0) { hide(); }
    });
    window.addEventListener('dragover', function (ev) { ev.preventDefault(); });
    window.addEventListener('drop', function (ev) {
      ev.preventDefault();
      hide();
      var dt = ev.dataTransfer;
      if (!dt) { return; }
      var paths = [];
      if (dt.files && dt.files.length) {
        for (var i = 0; i < dt.files.length; i++) {
          var f = dt.files[i];
          if (f && typeof f.path === 'string' && f.path) { paths.push(f.path); }
        }
      }
      if (paths.length) { openPicker(paths, null); }
      // OS-level drops without a DOM path arrive through the host's files.dropped event.
    });
  }

  /* ---------- boot ---------- */

  function boot() {
    renderChrome();
    renderView();
    attachDragDrop();

    if (!bridge || typeof bridge.invoke !== 'function') {
      S.bridgeMissing = true;
      S.ready = true;
      renderChrome();
      renderView();
      return;
    }

    attachBridge();
    var pairPollTicks = 0;
    setInterval(function () {
      if (S.modal === 'pair') { updatePairCountdown(); }
      if (S.modal === 'power') { updatePowerDom(); }
      if (S.modal === 'screen') { updateScreenConsentDom(); }
      // Safety net: while a pairing window is open, poll app.state every 1.5s
      // so a missed WebView push never leaves a remote browser hanging silently.
      pairPollTicks++;
      if (pairPollTicks >= 6) {
        pairPollTicks = 0;
        if (pairIsOpen() && !S.pair.busy) {
          invoke('app.state').then(applyState).catch(function () { });
        }
      }
    }, 250);

    invoke('app.state').then(function (s) {
      applyState(s);
      // First run: nothing paired, no history — walk straight into pairing.
      if (s && !s.preview && (s.device_count || 0) === 0 && (s.audit || []).length === 0 && (s.transfers || []).length === 0 && !s.pairing_open) {
        openPairModal();
      }
    }).catch(function (e) {
      S.ready = true;
      renderChrome();
      renderView();
      toast('Could not load state: ' + friendlyError(e), 'err');
    });
  }

  document.addEventListener('click', function (ev) {
    var el = ev.target && ev.target.closest ? ev.target.closest('[data-action]') : null;
    if (!el) { return; }
    onAction(el.getAttribute('data-action'), el, ev);
  });
  document.addEventListener('input', onInput);
  document.addEventListener('change', onChange);

  boot();
})();
