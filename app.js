/* Open Play — online check-in, the organizer's phone page.

   Talks to the organizer's Supabase project directly (REST and Auth, plain
   fetch, no library), so it works anywhere with internet, laptop on or
   off. The laptop syncs the same tables (openplay/online.py): it starts
   and ends the night, marks players here and takes payments too.

   The project is built in (project.js), so a new phone only signs in with
   the email and password; the session (not the password) is kept and
   renewed. Row-level security (online/supabase/) lets only organizers see
   or change anything. With no project built in, the QR code in Open Play
   (Settings > Online) opens this page as ...#u=<project address>
   &k=<publishable key>, or the two are typed here, and the phone keeps them.

   ES2017 at most (cheap phones); names only through textContent. */
(function () {
  'use strict';

  var CONFIG_KEY = 'openplay.online.config';
  var SESSION_KEY = 'openplay.online.session';
  var POLL_MS = 20000;
  var REQUEST_MS = 15000;
  var DEFAULT_FEE = 150;              // a new open play's fee per player (pesos)

  function $(id) {
    return document.getElementById(id);
  }

  var els = {};
  ['back', 'bar-title', 'refresh', 'banner', 'v-setup', 'setup-form', 'setup-url', 'setup-key', 'setup-error',
    'v-login', 'login-form', 'login-email', 'login-password', 'login-error', 'login-save', 'setup-again',
    'v-plays', 'new-play', 'plays-next', 'plays-next-empty', 'plays-past-title', 'plays-past',
    'v-play', 'pp-when', 'pp-status', 'pp-totals', 'pp-winners', 'pp-edit', 'pp-csv', 'add-form', 'add-name',
    'roster', 'add-save', 'add-error', 'entries', 'entries-empty', 'foot', 'foot-laptop', 'foot-user',
    'sign-out', 'play-sheet', 'play-form', 'play-form-title', 'pf-name', 'pf-date', 'pf-time', 'pf-fee', 'pf-max', 'pf-hours',
    'pf-error', 'pf-drop', 'pf-cancel', 'pf-save', 'sheet', 'pay-form', 'pay-name', 'pay-here', 'pay-unpaid',
    'pay-gcash', 'pay-cash', 'pay-ref-field', 'pay-ref', 'pay-amount-field', 'pay-amount', 'pay-error',
    'pay-fee', 'pay-move-field', 'pay-move',
    'pay-remove', 'pay-delete', 'pay-cancel', 'pay-save', 'toast',
    'pp-delete', 'pf-delete', 'del-sheet', 'del-form', 'del-title', 'del-what', 'del-word', 'del-error',
    'del-cancel', 'del-go'
  ].forEach(function (id) { els[id.replace(/-([a-z])/g, function (m, c) { return c.toUpperCase(); })] = $(id); });

  var cfg = load(CONFIG_KEY);         // {url, key}
  var session = load(SESSION_KEY);    // {access_token, refresh_token, expires_at, email}
  var view = '';
  var plays = [];
  var counts = {};                    // play id -> totals
  var current = null;                 // the open play shown
  var entries = [];
  var filter = 'all';
  var laptop = null;
  var payCtx = null;
  var editCtx = null;
  var delCtx = null;
  var pollTimer = null;
  var refreshing = null;

  /* ---------------------------------------------------------- helpers */

  function load(key) {
    try {
      return JSON.parse(window.localStorage.getItem(key) || 'null');
    } catch (e) {
      return null;
    }
  }

  function save(key, value) {
    try {
      if (value) window.localStorage.setItem(key, JSON.stringify(value));
      else window.localStorage.removeItem(key);
    } catch (e) { /* private mode: kept for this visit only */ }
  }

  function text(el, value) {
    el.textContent = value === undefined || value === null ? '' : String(value);
  }

  function h(tag, cls, content) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (content !== undefined && content !== null) {
      if (Array.isArray(content)) content.forEach(function (c) { if (c) el.appendChild(c); });
      else el.textContent = String(content);
    }
    return el;
  }

  function clear(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
  }

  function peso(n) {
    return '₱' + String(Math.round(n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function plural(n, one, many) {
    return n + ' ' + (n === 1 ? one : many);
  }

  function today(offsetDays) {
    var d = new Date(Date.now() + (offsetDays || 0) * 86400000);
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }

  function clock(t) {
    if (!t) return '';
    var parts = String(t).split(':');
    var hr = Number(parts[0]);
    return (hr % 12 || 12) + ':' + parts[1] + (hr < 12 ? ' AM' : ' PM');
  }

  function dayText(date) {
    if (date === today(0)) return 'Today';
    if (date === today(1)) return 'Tomorrow';
    if (date === today(-1)) return 'Yesterday';
    return new Date(date + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
  }

  function timeOf(iso) {
    return iso ? new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : '';
  }

  function ago(iso) {
    if (!iso) return 'never';
    var s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    if (s < 90) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' min ago';
    if (s < 86400) return Math.round(s / 3600) + ' h ago';
    return Math.round(s / 86400) + ' days ago';
  }

  /* The reserve: one list (the same id on the laptop) of players who paid
     and wait for an open play not scheduled yet. */
  var RESERVE_ID = '00000000-0000-4000-a000-000000000001';
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
    'October', 'November', 'December'];

  function isReserve(p) {
    return !!p && (p.kind === 'reserve' || p.id === RESERVE_ID);
  }

  /* An open play's name: its date and start time, "December 19, 2026 ·
     5:00 PM" (as the laptop names it). */
  function playName(date, time) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date || '');
    if (!m) return 'Open Play';
    var name = MONTHS[Number(m[2]) - 1] + ' ' + Number(m[3]) + ', ' + m[1];
    return time ? name + ' · ' + clock(time) : name;
  }

  /* An open play's player limit (0: none) and hours (null: not said), kept
     as small JSON in its note: {"max": 24, "hours": 3}. As the laptop reads
     it (service.py, _plan). */
  function plan(p) {
    var note = null;
    try {
      note = JSON.parse((p && p.note) || '{}');
    } catch (err) { /* words, not a plan */ }
    var max = note ? note.max : 0;
    var hours = note ? note.hours : null;
    return { max: typeof max === 'number' && max >= 2 && max <= 200 ? Math.floor(max) : 0,
      hours: typeof hours === 'number' && hours >= 0 && hours <= 16 ? hours : null };
  }

  function planNote(max, hours) {
    var note = {};
    if (max) note.max = max;
    if (hours !== null) note.hours = hours;
    return max || hours !== null ? JSON.stringify(note) : null;
  }

  /* {entry id: place on the waitlist (1 is next)}: everyone after the first
     `max` put on the list, as on the laptop (service.py, _waitlist). */
  function waitlist(p, list) {
    var max = plan(p).max;
    var waits = {};
    if (!max || isReserve(p) || p.status === 'ended' || p.status === 'cancelled') return waits;
    var place = 0;
    list.filter(function (e) { return !e.removed; }).sort(function (a, b) {
      var x = (a.created_at || '') + '|' + a.id;
      var y = (b.created_at || '') + '|' + b.id;
      return x < y ? -1 : x > y ? 1 : 0;
    }).slice(max).forEach(function (e) {
      if (!e.here) waits[e.id] = ++place;   // let in anyway by the organizer: not waiting
    });
    return waits;
  }

  function dated(p) {
    return p.name === playName(p.play_date, p.start_time);
  }

  /* 'unpaid', 'paid', 'partial' (less than the fee), 'over' (more). */
  function payState(e, fee) {
    if (e.pay !== 'gcash' && e.pay !== 'cash') return 'unpaid';
    var amount = Number(e.amount || 0);
    fee = Number(fee || 0);
    if (fee && amount < fee) return 'partial';
    if (fee && amount > fee) return 'over';
    return 'paid';
  }

  function payText(e, fee) {
    var base = e.pay === 'gcash' ? 'GCash ·' + (e.gcash_ref || '') : e.pay === 'cash' ? 'Cash' : 'Not paid';
    var state = payState(e, fee);
    if (state === 'partial') return base + ' · partly paid ' + peso(e.amount);
    if (state === 'over') return base + ' · ' + peso(Number(e.amount) - Number(fee)) + ' to give back';
    return base;
  }

  /* `waits`: the waitlist, who have nothing to pay until they get a place. */
  function totals(list, fee, waits) {
    waits = waits || {};
    var t = { waitlist: Object.keys(waits).length, registered: 0, paid: 0, unpaid: 0, here: 0, gcash: 0, cash: 0, partial: 0, owed: 0 };
    list.forEach(function (e) {
      if (e.removed) return;
      t.registered += 1;
      if (e.here) t.here += 1;
      if (e.pay === 'gcash' || e.pay === 'cash') {
        t.paid += 1;
        t[e.pay] += e.amount || 0;
        if (payState(e, fee) === 'partial') {
          t.partial += 1;
          t.owed += Number(fee) - Number(e.amount || 0);
        }
      } else if (!waits[e.id]) {
        t.unpaid += 1;
      }
    });
    return t;
  }

  var toastTimer = null;

  function toast(message, bad) {
    text(els.toast, message);
    els.toast.className = 'toast' + (bad ? ' bad' : '');
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { els.toast.hidden = true; }, bad ? 6000 : 3000);
  }

  els.toast.addEventListener('click', function () { els.toast.hidden = true; });

  function banner(message) {
    els.banner.hidden = !message;
    text(els.banner, message || '');
  }

  /* -------------------------------------------------------------- api */

  function projectUrl(value) {
    var t = String(value || '').trim().replace(/\/+$/, '');
    var m = /^(https:\/\/[a-z0-9.-]+(?::\d+)?)$/i.exec(t) ||
      /^(http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?)$/i.exec(t);   // tests on this machine only
    return m ? m[1] : null;
  }

  function projectKey(value) {
    var t = String(value || '').trim();
    return /^[A-Za-z0-9._\-]{20,1024}$/.test(t) && !/^sb_secret_/.test(t) ? t : null;
  }

  /* The project built into this page (project.js), or null. */
  function builtInProject() {
    var p = window.OpenPlayProject || {};
    var url = projectUrl(p.url);
    var key = projectKey(p.key);
    return url && key ? { url: url, key: key } : null;
  }

  function timedFetch(url, options) {
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    if (controller) options.signal = controller.signal;
    var timer = setTimeout(function () { if (controller) controller.abort(); }, REQUEST_MS);
    return fetch(url, options).then(function (resp) {
      clearTimeout(timer);
      return resp;
    }, function () {
      clearTimeout(timer);
      var err = new Error('No internet, or the online service did not answer. Try again.');
      err.offline = true;
      throw err;
    });
  }

  function readReply(resp) {
    return resp.text().then(function (body) {
      var data = null;
      try {
        data = body ? JSON.parse(body) : null;
      } catch (e) { /* not JSON */ }
      if (resp.ok) return data;
      var err = new Error((data && (data.msg || data.message || data.error_description || data.error)) ||
        'The online service answered ' + resp.status + '.');
      err.status = resp.status;
      err.code = data && (data.code || data.error_code);
      throw err;
    });
  }

  function auth(grant, body) {
    return timedFetch(cfg.url + '/auth/v1/token?grant_type=' + grant, {
      method: 'POST', cache: 'no-store',
      headers: { apikey: cfg.key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    }).then(readReply).then(function (data) {
      if (!data || !data.access_token) throw new Error('The sign-in did not work.');
      session = {
        access_token: data.access_token, refresh_token: data.refresh_token,
        expires_at: Date.now() + (Number(data.expires_in) || 3600) * 1000,
        email: (data.user && data.user.email) || (session && session.email) || body.email || ''
      };
      save(SESSION_KEY, session);
      return session.access_token;
    });
  }

  function token() {
    if (!session) return Promise.reject(signedOut());
    if (Date.now() < session.expires_at - 60000) return Promise.resolve(session.access_token);
    if (!refreshing) {
      refreshing = auth('refresh_token', { refresh_token: session.refresh_token }).then(function (t) {
        refreshing = null;
        return t;
      }, function (err) {
        refreshing = null;
        if (err.offline) throw err;
        session = null;
        save(SESSION_KEY, null);
        throw signedOut();
      });
    }
    return refreshing;
  }

  function signedOut() {
    var err = new Error('Please sign in again.');
    err.signin = true;
    return err;
  }

  function api(method, path, body, retried) {
    return token().then(function (t) {
      var headers = { apikey: cfg.key, Authorization: 'Bearer ' + t, Accept: 'application/json' };
      var options = { method: method, headers: headers, cache: 'no-store' };
      if (body !== undefined) {
        headers['Content-Type'] = 'application/json';
        headers.Prefer = 'return=representation';
        options.body = JSON.stringify(body);
      }
      // A delete answers with the rows it removed, so none removed shows.
      if (method === 'DELETE') headers.Prefer = 'return=representation';
      return timedFetch(cfg.url + '/rest/v1/' + path, options);
    }).then(function (resp) {
      if (resp.status === 401 && !retried && session) {
        session.expires_at = 0;   // expired early: renew once
        return api(method, path, body, true);
      }
      return readReply(resp);
    });
  }

  function failed(err) {
    if (err && err.signin) {
      show('login');
      text(els.loginError, err.message);
      return;
    }
    if (err && (err.status === 403 || err.code === '42501')) {
      toast('This login is not an organizer yet (see the setup steps, step 4).', true);
      return;
    }
    if (err && err.code === 'PGRST205') {
      toast('The online tables are missing (see the setup steps, step 3).', true);
      return;
    }
    toast((err && err.message) || 'Something went wrong.', true);
  }

  /* ------------------------------------------------------------ views */

  function show(name) {
    view = name;
    ['setup', 'login', 'plays', 'play'].forEach(function (v) { els['v' + v.charAt(0).toUpperCase() + v.slice(1)].hidden = v !== name; });
    els.back.hidden = name !== 'play';
    els.refresh.hidden = name !== 'plays' && name !== 'play';
    els.foot.hidden = name !== 'plays' && name !== 'play';
    if (name !== 'play') text(els.barTitle, 'Online check-in');
    if (name === 'plays' || name === 'play') startPolling();
    else stopPolling();
    window.scrollTo(0, 0);
  }

  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(function () {
      if (document.visibilityState === 'visible' && !payCtx && !editCtx && !delCtx) reload();
    }, POLL_MS);
  }

  function stopPolling() {
    clearInterval(pollTimer);
    pollTimer = null;
  }

  function reload() {
    if (view === 'play' && current) return openPlay(current.id, true);
    if (view === 'plays') return loadPlays();
    return Promise.resolve();
  }

  function paintFoot() {
    text(els.footUser, session && session.email ? session.email : '');
    text(els.footLaptop, laptop && laptop.seen_at
      ? 'Laptop synced ' + ago(laptop.seen_at) + (laptop.night ? ' · night running' : '')
      : 'Laptop not synced yet');
  }

  function loadLaptop() {
    return api('GET', 'dianes_pickleball_laptop?select=seen_at,night,version&id=eq.1').then(function (rows) {
      laptop = rows && rows[0] ? rows[0] : null;
      paintFoot();
    }, function () { /* the footer is a nicety */ });
  }

  /* -------------------------------------------------------- the plays */

  function loadPlays() {
    banner('');
    return api('GET', 'dianes_pickleball_open_plays?select=*&or=(play_date.gte.' + today(-30) + ',kind.eq.reserve)' +
      '&order=play_date.asc,start_time.asc').then(function (rows) {
      plays = rows || [];
      if (!plays.length) return [];
      var ids = plays.map(function (p) { return p.id; }).join(',');
      return api('GET', 'dianes_pickleball_entries?select=id,created_at,open_play_id,pay,amount,here,removed&removed=eq.false&open_play_id=in.(' + ids + ')');
    }).then(function (rows) {
      counts = {};
      plays.forEach(function (p) {
        var list = (rows || []).filter(function (e) { return e.open_play_id === p.id; });
        counts[p.id] = totals(list, isReserve(p) ? 0 : p.fee, waitlist(p, list));
      });
      paintPlays();
      loadLaptop();
    }).catch(failed);
  }

  function statusText(p) {
    if (p.status === 'started') return 'Started on the laptop' + (p.started_at ? ' at ' + timeOf(p.started_at) : '');
    if (p.status === 'ended') return 'Ended' + (p.ended_at ? ' at ' + timeOf(p.ended_at) : '');
    if (p.status === 'cancelled') return 'Cancelled';
    return '';
  }

  /* "18 players", or with a limit "18 of 20 players", "Full: 20 players". */
  function placesText(p, t) {
    var max = plan(p).max;
    var inside = t.registered - t.waitlist;
    if (!max || isReserve(p)) return plural(t.registered, 'player', 'players');
    return inside < max ? inside + ' of ' + max + ' players' : 'Full: ' + plural(inside, 'player', 'players');
  }

  function playCard(p) {
    var t = counts[p.id] || totals([]);
    var card = h('button', 'card play-card st-' + p.status);
    card.type = 'button';
    card.appendChild(h('div', 'pc-name', p.name));
    card.appendChild(h('div', 'pc-when', isReserve(p) ? 'Paid, waiting for an open play not scheduled yet'
      : (dated(p) ? dayText(p.play_date) : dayText(p.play_date) + (p.start_time ? ', ' + clock(p.start_time) : '')) +
      ' · ' + peso(p.fee) + ' fee'));
    var line = h('div', 'pc-line', [
      h('span', null, placesText(p, t)),
      t.waitlist ? h('span', 'warn', t.waitlist + ' on the waitlist') : null,
      h('span', 'ok', t.paid + ' paid · ' + peso(t.gcash + t.cash)),
      t.unpaid ? h('span', 'warn', t.unpaid + ' not paid') : null,
      t.partial ? h('span', 'warn', t.partial + ' partly paid') : null
    ]);
    card.appendChild(line);
    var st = statusText(p);
    if (st) card.appendChild(h('div', 'pc-status', st));
    card.addEventListener('click', function () { openPlay(p.id); });
    return card;
  }

  function paintPlays() {
    var reserve = plays.filter(isReserve)[0];
    var rest = plays.filter(function (p) { return !isReserve(p); });
    var next = rest.filter(function (p) { return p.play_date >= today(0) || p.status === 'started'; });
    var past = rest.filter(function (p) { return next.indexOf(p) < 0; }).reverse();
    clear(els.playsNext);
    clear(els.playsPast);
    if (reserve && (counts[reserve.id] || {}).registered) els.playsNext.appendChild(playCard(reserve));
    next.forEach(function (p) { els.playsNext.appendChild(playCard(p)); });
    past.forEach(function (p) { els.playsPast.appendChild(playCard(p)); });
    els.playsNextEmpty.hidden = next.length > 0;
    els.playsPastTitle.hidden = !past.length;
  }

  /* --------------------------------------------------- one open play */

  function openPlay(id, quiet) {
    if (!quiet) {
      current = plays.filter(function (p) { return p.id === id; })[0] || { id: id, name: '' };
      entries = [];
      show('play');
      paintPlay();
      setHash('#/play/' + id);
    }
    return Promise.all([
      api('GET', 'dianes_pickleball_open_plays?select=*&id=eq.' + encodeURIComponent(id)),
      api('GET', 'dianes_pickleball_entries?select=*&removed=eq.false&open_play_id=eq.' + encodeURIComponent(id) + '&order=name.asc')
    ]).then(function (got) {
      if (!got[0] || !got[0][0]) {
        toast('That open play is gone.', true);
        goPlays();
        return;
      }
      if (view !== 'play' || !current || current.id !== id) return;
      current = got[0][0];
      entries = got[1] || [];
      paintPlay();
      loadLaptop();
    }).catch(failed);
  }

  function paintPlay() {
    var p = current;
    text(els.barTitle, p.name || 'Open play');
    if (!p.play_date) return;
    els.ppEdit.hidden = isReserve(p);
    els.ppDelete.hidden = isReserve(p);
    text(els.ppWhen, isReserve(p) ? 'Players who paid and wait for an open play not scheduled yet. When there is one, ' +
      'tap a player and move them to it (their payment goes with them).'
      : (dated(p) ? dayText(p.play_date) : dayText(p.play_date) + (p.start_time ? ', ' + clock(p.start_time) : '')) +
      ' · ' + peso(p.fee) + ' per player' + (plan(p).hours ? ' · ' + plural(plan(p).hours, 'hour', 'hours') : ''));
    text(els.ppStatus, isReserve(p) ? '' : statusText(p));
    var waits = waitlist(p, entries);
    var t = totals(entries, isReserve(p) ? 0 : p.fee, waits);
    clear(els.ppTotals);
    var max = isReserve(p) ? 0 : plan(p).max;
    els.ppTotals.appendChild(h('div', 'tot', [h('b', null, (t.registered - t.waitlist) + (max ? '/' + max : '')),
      h('span', null, max && t.registered - t.waitlist >= max ? 'full' : 'on the list')]));
    if (t.waitlist) {
      els.ppTotals.appendChild(h('div', 'tot warn', [h('b', null, String(t.waitlist)), h('span', null, 'waitlist')]));
    }
    els.ppTotals.appendChild(h('div', 'tot ok', [h('b', null, String(t.paid)), h('span', null, 'paid')]));
    els.ppTotals.appendChild(h('div', 'tot warn', [h('b', null, String(t.unpaid)), h('span', null, 'not paid')]));
    els.ppTotals.appendChild(h('div', 'tot', [h('b', null, String(t.here)), h('span', null, 'here')]));
    els.ppTotals.appendChild(h('div', 'tot-money', 'Collected ' + peso(t.gcash + t.cash) +
      ' · GCash ' + peso(t.gcash) + ' · Cash ' + peso(t.cash) +
      (t.partial ? ' · ' + t.partial + ' partly paid: ' + peso(t.owed) + ' to collect' : '')));
    var winners = Array.isArray(p.winners) ? p.winners : [];
    els.ppWinners.hidden = !winners.length;
    clear(els.ppWinners);
    var places = { 1: '1st', 2: '2nd', 3: '3rd' };
    winners.forEach(function (w) {
      els.ppWinners.appendChild(h('div', 'win', [
        h('b', null, (w.names && w.names.length > 1 ? 'Tied ' : '') + (places[w.place] || w.place)),
        h('span', null, (w.names || []).join(' & ') + ' · ' + plural(w.wins || 0, 'win', 'wins'))
      ]));
    });
    paintEntries();
  }

  function paintEntries() {
    var waits = waitlist(current, entries);
    var shown = entries.filter(function (e) {
      if (filter === 'unpaid') return e.pay === 'unpaid' && !waits[e.id];
      if (filter === 'paid') return e.pay !== 'unpaid';
      if (filter === 'here') return e.here;
      return true;
    });
    // The waitlist under the others, in its order.
    shown = shown.filter(function (e) { return !waits[e.id]; }).concat(shown.filter(function (e) {
      return waits[e.id];
    }).sort(function (a, b) { return waits[a.id] - waits[b.id]; }));
    clear(els.entries);
    shown.forEach(function (e) {
      var li = h('li');
      var btn = h('button', 'entry');
      btn.type = 'button';
      btn.appendChild(h('span', 'e-name', e.name));
      if (e.here) btn.appendChild(h('span', 'e-here', 'Here'));
      if (waits[e.id]) btn.appendChild(h('span', 'e-wait', 'Waitlist ' + waits[e.id]));
      var fee = isReserve(current) ? 0 : current.fee;
      var state = payState(e, fee);
      if (!waits[e.id] || state !== 'unpaid') {   // on the waitlist: nothing to pay yet
        btn.appendChild(h('span', 'e-pay pay-' + e.pay + (state === 'partial' || state === 'over' ? ' pay-partial' : ''),
          payText(e, fee)));
      }
      btn.addEventListener('click', function () { openPay(e); });
      li.appendChild(btn);
      els.entries.appendChild(li);
    });
    var note = '';
    if (!shown.length) {
      note = !entries.length ? 'Nobody on the list yet. Add players above.'
        : { unpaid: 'Everyone has paid.', paid: 'Nobody has paid yet.', here: 'Nobody is checked in at the venue yet.' }[filter] || '';
    }
    text(els.entriesEmpty, note);
    els.entriesEmpty.hidden = !note;
  }

  Array.prototype.forEach.call(document.querySelectorAll('.chip'), function (chip) {
    chip.addEventListener('click', function () {
      filter = chip.getAttribute('data-filter');
      Array.prototype.forEach.call(document.querySelectorAll('.chip'), function (c) {
        c.setAttribute('aria-selected', c === chip ? 'true' : 'false');
      });
      paintEntries();
    });
  });

  els.addForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var name = els.addName.value.replace(/\s+/g, ' ').trim();
    text(els.addError, '');
    if (!name) return;
    var key = name.toLowerCase();
    if (entries.some(function (e) { return e.name.toLowerCase() === key; })) {
      text(els.addError, name + ' is already on the list.');
      return;
    }
    els.addSave.disabled = true;
    api('POST', 'dianes_pickleball_entries', { open_play_id: current.id, name: name, added_by: 'phone', updated_by: 'phone' }).then(function (rows) {
      els.addSave.disabled = false;
      els.addName.value = '';
      if (rows && rows[0]) {
        entries.push(rows[0]);
        entries.sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : 1; });
        paintPlay();
        var place = waitlist(current, entries)[rows[0].id];
        if (place) toast('Full: ' + rows[0].name + ' is number ' + place + ' on the waitlist.');
        else openPay(rows[0]);   // straight on to how they paid
      }
    }, function (err) {
      els.addSave.disabled = false;
      if (err && err.code === '23505') text(els.addError, name + ' is already on the list.');
      else failed(err);
    });
  });

  function csvCell(value) {
    var s = value === null || value === undefined ? '' : String(value);
    if (/^[=+\-@]/.test(s)) s = "'" + s;
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  els.ppCsv.addEventListener('click', function () {
    var rows = [['Name', 'Paid', 'GCash ref (last 4)', 'Amount', 'Paid at', 'Here']];
    entries.forEach(function (e) {
      rows.push([e.name, e.pay === 'unpaid' ? 'Not paid' : e.pay === 'gcash' ? 'GCash' : 'Cash', e.gcash_ref || '',
        e.pay === 'unpaid' ? '' : e.amount, e.paid_at ? new Date(e.paid_at).toLocaleString() : '', e.here ? 'Yes' : '']);
    });
    var csv = '\ufeff' + rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n');
    var link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    link.download = (current.name || 'open-play').replace(/[^A-Za-z0-9 -]+/g, '').trim() + ' ' + current.play_date + '.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  });

  /* ---------------------------------------------------------- payment */

  function setPay(pay) {
    payCtx.pay = pay;
    [['unpaid', els.payUnpaid], ['gcash', els.payGcash], ['cash', els.payCash]].forEach(function (pair) {
      pair[1].setAttribute('aria-checked', pair[0] === pay ? 'true' : 'false');
    });
    els.payRefField.hidden = pay !== 'gcash';
    els.payAmountField.hidden = pay === 'unpaid';
    text(els.payError, '');
    paintPayFee();
  }

  /* Under the amount: what is still to pay, or to give back. */
  function paintPayFee() {
    if (!payCtx) return;
    var fee = isReserve(current) ? 0 : Number(current.fee || 0);
    var amount = els.payAmount.value.trim();
    var note = '';
    if (fee && payCtx.pay !== 'unpaid' && /^[0-9]{1,6}$/.test(amount)) {
      var paid = Number(amount);
      note = paid < fee ? 'Partly paid: ' + peso(fee - paid) + ' still to pay (the fee is ' + peso(fee) + ').'
        : paid > fee ? peso(paid - fee) + ' more than the fee (' + peso(fee) + ').' : 'Paid in full.';
    }
    text(els.payFee, note);
    els.payFee.className = 'help pay-fee' + (note === 'Paid in full.' ? ' pay-full' : '');
    els.payFee.hidden = !note;
  }

  /* Move to: the open plays coming up, and the reserve. */
  function paintMove(e) {
    clear(els.payMove);
    var first = document.createElement('option');
    first.value = '';
    first.textContent = 'Move to another open play…';
    els.payMove.appendChild(first);
    var targets = plays.filter(function (p) {
      return !isReserve(p) && p.id !== current.id && p.status === 'open' && p.play_date >= today(0);
    });
    if (!isReserve(current)) targets.push({ id: RESERVE_ID, kind: 'reserve', name: 'Reserve (no open play yet)' });
    targets.forEach(function (p) {
      var opt = document.createElement('option');
      opt.value = p.id;
      var diff = '';
      if (!isReserve(p) && e.pay !== 'unpaid' && p.fee && Number(e.amount || 0) !== Number(p.fee)) {
        diff = Number(e.amount || 0) > p.fee ? ' · ' + peso(Number(e.amount) - p.fee) + ' to give back'
          : ' · ' + peso(p.fee - Number(e.amount || 0)) + ' more to pay';
      }
      opt.textContent = p.name + diff;
      els.payMove.appendChild(opt);
    });
    els.payMoveField.hidden = !targets.length || e.here;
  }

  /* The reserve on the online lists (made the first time; the laptop uses
     the same id, so there is only ever one). */
  function ensureReserve() {
    return api('GET', 'dianes_pickleball_open_plays?select=id&id=eq.' + RESERVE_ID).then(function (rows) {
      if (rows && rows.length) return null;
      return api('POST', 'dianes_pickleball_open_plays', { id: RESERVE_ID, name: 'Reserve', kind: 'reserve', play_date: today(0),
        fee: 0, updated_by: 'phone' }).catch(function (err) {
        if (!err || err.code !== '23505') throw err;   // made meanwhile elsewhere
      });
    });
  }

  els.payMove.addEventListener('change', function () {
    var ctx = payCtx;
    var id = els.payMove.value;
    if (!ctx || !id) return;
    var target = id === RESERVE_ID ? { id: RESERVE_ID, name: 'the reserve' }
      : plays.filter(function (p) { return p.id === id; })[0];
    if (!target) return;
    var e = ctx.entry;
    els.payMove.disabled = true;
    (id === RESERVE_ID ? ensureReserve() : Promise.resolve()).then(function () {
      return api('POST', 'dianes_pickleball_entries', { open_play_id: id, name: e.name, pay: e.pay, gcash_ref: e.gcash_ref,
        amount: e.amount, paid_at: e.paid_at, added_by: 'phone', updated_by: 'phone' });
    }).then(function () {
      return patchEntry(e, { removed: true });
    }).then(function () {
      els.payMove.disabled = false;
      closePay();
      toast(e.name + ' moved to ' + target.name + ', with their payment.');
    }, function (err) {
      els.payMove.disabled = false;
      els.payMove.value = '';
      text(els.payError, err && err.code === '23505' ? e.name + ' is already on that list.' : err.message);
    });
  });

  function openPay(e) {
    payCtx = { entry: e, pay: e.pay || 'unpaid' };
    els.toast.hidden = true;   // it would cover the buttons
    text(els.payName, e.name);
    text(els.payHere, e.here ? 'Checked in at the venue' + (e.here_at ? ' at ' + timeOf(e.here_at) : '') + '.'
      : 'Not checked in at the venue yet.');
    els.payRef.value = e.gcash_ref || '';
    els.payAmount.value = String(e.amount !== null && e.amount !== undefined ? e.amount : current.fee || 0);
    setPay(payCtx.pay);
    paintMove(e);
    els.sheet.hidden = false;
    els.paySave.disabled = false;
    els.paySave.focus();
  }

  function closePay() {
    els.sheet.hidden = true;
    payCtx = null;
  }

  els.payUnpaid.addEventListener('click', function () { setPay('unpaid'); });
  els.payGcash.addEventListener('click', function () {
    setPay('gcash');
    els.payRef.focus();
  });
  els.payCash.addEventListener('click', function () { setPay('cash'); });
  els.payAmount.addEventListener('input', paintPayFee);
  els.payCancel.addEventListener('click', closePay);
  els.sheet.addEventListener('click', function (ev) { if (ev.target === els.sheet) closePay(); });

  function patchEntry(entry, change) {
    change.updated_by = 'phone';
    return api('PATCH', 'dianes_pickleball_entries?id=eq.' + encodeURIComponent(entry.id), change).then(function (rows) {
      var row = rows && rows[0];
      if (!row) throw new Error('That player is no longer on the list.');
      var waited = waitlist(current, entries);
      entries = entries.map(function (e) { return e.id === row.id ? row : e; }).filter(function (e) { return !e.removed; });
      paintPlay();
      var waits = waitlist(current, entries);
      // Who got the place of a player taken off a full list.
      row._up = entries.filter(function (e) { return waited[e.id] && !waits[e.id] && e.id !== row.id; })
        .map(function (e) { return e.name; });
      return row;
    });
  }

  els.payForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var ctx = payCtx;
    if (!ctx) return;
    var change;
    if (ctx.pay === 'unpaid') {
      change = { pay: 'unpaid', gcash_ref: null, amount: null, paid_at: null };
    } else {
      var amount = els.payAmount.value.trim();
      if (!/^[0-9]{1,6}$/.test(amount)) {
        text(els.payError, 'The amount is a number of pesos.');
        return;
      }
      change = { pay: ctx.pay, gcash_ref: null, amount: Number(amount), paid_at: new Date().toISOString() };
      if (ctx.pay === 'gcash') {
        var ref = els.payRef.value.trim();
        if (!/^[0-9]{4}$/.test(ref)) {
          text(els.payError, 'Type the last 4 digits of the GCash reference number.');
          els.payRef.focus();
          return;
        }
        change.gcash_ref = ref;
      }
    }
    els.paySave.disabled = true;
    patchEntry(ctx.entry, change).then(function () {
      closePay();
      var fee = isReserve(current) ? 0 : Number(current.fee || 0);
      toast(ctx.entry.name + (ctx.pay === 'unpaid' ? ': not paid.' : fee && change.amount < fee
        ? ': partly paid, ' + peso(change.amount) + ' of ' + peso(fee) + '.' : ': paid.'));
    }, function (err) {
      els.paySave.disabled = false;
      text(els.payError, err.message);
    });
  });

  els.payRemove.addEventListener('click', function () {
    var ctx = payCtx;
    if (!ctx) return;
    if (!window.confirm('Take ' + ctx.entry.name + ' off the list?')) return;
    patchEntry(ctx.entry, { removed: true }).then(function (row) {
      closePay();
      toast(ctx.entry.name + ' was taken off the list.' + (row._up.length
        ? ' ' + row._up.join(', ') + ' moves up from the waitlist: tell them!' : ''));
    }, function (err) {
      text(els.payError, err.message);
    });
  });

  /* ------------------------------------------- new or edit open play */

  function openPlayForm(play) {
    editCtx = { play: play };
    els.toast.hidden = true;
    text(els.playFormTitle, play ? 'Edit open play' : 'New open play');
    var last = plays.filter(function (p) { return !isReserve(p); }).slice(-1)[0] || null;
    els.pfDate.value = play ? play.play_date : today(0);
    els.pfTime.value = play && play.start_time ? String(play.start_time).slice(0, 5) : (last && last.start_time ? String(last.start_time).slice(0, 5) : '17:00');
    els.pfFee.value = String(play ? play.fee : DEFAULT_FEE);
    var was = plan(play || last);
    els.pfMax.value = was.max ? String(was.max) : '';
    els.pfHours.value = was.hours ? String(was.hours) : '';
    els.pfDrop.hidden = !play || play.status === 'ended' || play.status === 'cancelled';
    els.pfDelete.hidden = !play || isReserve(play);
    text(els.pfError, '');
    els.pfSave.disabled = false;
    paintPfName();
    els.playSheet.hidden = false;
    els.pfDate.focus();
  }

  function paintPfName() {
    text(els.pfName, els.pfDate.value ? playName(els.pfDate.value, els.pfTime.value) : '');
  }

  els.pfDate.addEventListener('input', paintPfName);
  els.pfTime.addEventListener('input', paintPfName);

  function closePlayForm() {
    els.playSheet.hidden = true;
    editCtx = null;
  }

  els.newPlay.addEventListener('click', function () { openPlayForm(null); });
  els.ppEdit.addEventListener('click', function () { if (current && current.play_date) openPlayForm(current); });
  els.pfCancel.addEventListener('click', closePlayForm);
  els.playSheet.addEventListener('click', function (ev) { if (ev.target === els.playSheet) closePlayForm(); });

  els.playForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var fee = els.pfFee.value.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(els.pfDate.value)) return text(els.pfError, 'Choose the date.');
    if (!/^[0-9]{1,6}$/.test(fee)) return text(els.pfError, 'The fee is a number of pesos (0 for free).');
    var max = els.pfMax.value.trim();
    if (max && (!/^[0-9]{1,3}$/.test(max) || Number(max) < 2 || Number(max) > 200)) {
      return text(els.pfError, 'The player limit is a number from 2 to 200, or empty for no limit.');
    }
    var hours = els.pfHours.value.trim().replace(',', '.');
    if (hours && (!/^[0-9]{1,2}(\.[05])?$/.test(hours) || Number(hours) > 16)) {
      return text(els.pfError, 'The hours are a number like 3 or 2.5 (16 at most), or empty.');
    }
    var name = playName(els.pfDate.value, els.pfTime.value);
    var row = { name: name, play_date: els.pfDate.value, start_time: els.pfTime.value || null, fee: Number(fee),
      updated_by: 'phone' };
    var play = editCtx && editCtx.play;
    // Left empty on the laptop's "no closing time" (0): it stays so.
    var kept = play && plan(play).hours === 0 && !hours ? 0 : null;
    row.note = planNote(max ? Number(max) : 0, hours ? Number(hours) : kept);
    // An older open play with a title keeps it unless it is rescheduled.
    if (play && play.play_date === row.play_date && String(play.start_time || '').slice(0, 5) === (row.start_time || '')) {
      delete row.name;
    }
    els.pfSave.disabled = true;
    var done = play ? api('PATCH', 'dianes_pickleball_open_plays?id=eq.' + encodeURIComponent(play.id), row) : api('POST', 'dianes_pickleball_open_plays', row);
    done.then(function (rows) {
      closePlayForm();
      toast(play ? 'Saved.' : name + ' is ready. Add players to its list.');
      if (!play && plays.some(function (p) { return isReserve(p) && (counts[p.id] || {}).registered; })) {
        toast(name + ' is ready. Players are waiting in the reserve: open it and move them here.');
      }
      if (rows && rows[0]) {
        if (play) {
          current = rows[0];
          paintPlay();
        } else {
          plays.push(rows[0]);
          openPlay(rows[0].id);
        }
      }
    }, function (err) {
      els.pfSave.disabled = false;
      text(els.pfError, err.message);
    });
  });

  els.pfDrop.addEventListener('click', function () {
    var play = editCtx && editCtx.play;
    if (!play || !window.confirm('Cancel ' + play.name + '? Its list stays, but the laptop will not offer it.')) return;
    api('PATCH', 'dianes_pickleball_open_plays?id=eq.' + encodeURIComponent(play.id), { status: 'cancelled', updated_by: 'phone' }).then(function (rows) {
      closePlayForm();
      if (rows && rows[0]) {
        current = rows[0];
        paintPlay();
      }
      toast(play.name + ' is cancelled.');
    }, function (err) { text(els.pfError, err.message); });
  });

  /* ----------------------------------------------------------- delete */

  /* Deleting is for good, so the organizer types DELETE (capital letters)
     first. run() does the delete and returns a promise. */
  var DELETE_WORD = 'DELETE';

  function askDelete(title, what, run) {
    delCtx = { run: run };
    text(els.delTitle, title);
    text(els.delWhat, what);
    text(els.delError, '');
    els.delWord.value = '';
    els.delGo.disabled = true;
    els.delSheet.hidden = false;
    els.delWord.focus();
  }

  function closeDelete() {
    els.delSheet.hidden = true;
    els.delWord.value = '';
    delCtx = null;
  }

  els.delWord.addEventListener('input', function () {
    els.delGo.disabled = els.delWord.value.trim() !== DELETE_WORD;
    text(els.delError, '');
  });
  els.delCancel.addEventListener('click', closeDelete);
  els.delSheet.addEventListener('click', function (ev) { if (ev.target === els.delSheet) closeDelete(); });

  els.delForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var ctx = delCtx;
    if (!ctx) return;
    if (els.delWord.value.trim() !== DELETE_WORD) {
      text(els.delError, 'Type DELETE in capital letters.');
      return;
    }
    els.delGo.disabled = true;
    ctx.run().then(function () {
      closeDelete();
    }, function (err) {
      els.delGo.disabled = false;
      if (err && err.signin) {
        closeDelete();
        failed(err);
        return;
      }
      text(els.delError, (err && err.message) || 'It was not deleted. Try again.');
    });
  });

  function deleteEntry(entry) {
    var name = entry.name;
    askDelete('Delete ' + name + '?',
      'This deletes ' + name + ' from this list for good, with their payment' +
      (entry.pay !== 'unpaid' ? ' (' + payText(entry, isReserve(current) ? 0 : current.fee) + ')' : '') +
      '. It cannot be undone.' + (entry.here ? ' They are checked in at the venue.' : '') +
      ' To keep the record, use "Take off the list" instead.',
      function () {
        return api('DELETE', 'dianes_pickleball_entries?id=eq.' + encodeURIComponent(entry.id)).then(function (rows) {
          if (!rows || !rows.length) throw new Error(name + ' was not deleted: already gone, or this login cannot delete.');
          entries = entries.filter(function (e) { return e.id !== entry.id; });
          closePay();
          paintPlay();
          toast(name + ' was deleted.');
        });
      });
  }

  function deletePlay(play) {
    if (!play || isReserve(play)) return;
    if (play.status === 'started') {
      toast(play.name + ' is running on the laptop. End it there first, then delete it.', true);
      return;
    }
    var n = current && current.id === play.id ? entries.length : ((counts[play.id] || {}).registered || 0);
    askDelete('Delete ' + play.name + '?',
      'This deletes the open play and its whole list (' + plural(n, 'player', 'players') +
      ', with their payments) for good. It cannot be undone.' +
      (play.status === 'ended' ? ' The night\'s results go with it.' : ''),
      function () {
        return api('DELETE', 'dianes_pickleball_open_plays?id=eq.' + encodeURIComponent(play.id)).then(function (rows) {
          if (!rows || !rows.length) throw new Error(play.name + ' was not deleted: already gone, or this login cannot delete.');
          plays = plays.filter(function (p) { return p.id !== play.id; });
          closePlayForm();
          toast(play.name + ' was deleted.');
          goPlays();
        });
      });
  }

  els.payDelete.addEventListener('click', function () { if (payCtx) deleteEntry(payCtx.entry); });
  els.ppDelete.addEventListener('click', function () { if (current && current.play_date) deletePlay(current); });
  els.pfDelete.addEventListener('click', function () { if (editCtx && editCtx.play) deletePlay(editCtx.play); });

  /* ------------------------------------------------- set up, sign in */

  els.setupForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var url = projectUrl(els.setupUrl.value);
    var key = projectKey(els.setupKey.value);
    if (!url) return text(els.setupError, 'The project address looks like https://abcdefgh.supabase.co');
    if (!key) return text(els.setupError, 'Paste the publishable key (never the secret one).');
    cfg = { url: url, key: key };
    save(CONFIG_KEY, cfg);
    show('login');
  });

  els.setupAgain.addEventListener('click', function () {
    els.setupUrl.value = cfg ? cfg.url : '';
    els.setupKey.value = cfg ? cfg.key : '';
    show('setup');
  });

  els.loginForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var email = els.loginEmail.value.trim();
    var password = els.loginPassword.value;
    text(els.loginError, '');
    if (!email || !password) return text(els.loginError, 'Type the email and password.');
    els.loginSave.disabled = true;
    auth('password', { email: email, password: password }).then(function () {
      els.loginPassword.value = '';
      els.loginSave.disabled = false;
      goPlays();
    }, function (err) {
      els.loginSave.disabled = false;
      text(els.loginError, err.status === 400 ? 'The email or password is wrong.' : err.message);
    });
  });

  els.signOut.addEventListener('click', function () {
    var t = session && session.access_token;
    session = null;
    save(SESSION_KEY, null);
    if (t && cfg) {
      timedFetch(cfg.url + '/auth/v1/logout', { method: 'POST', headers: { apikey: cfg.key, Authorization: 'Bearer ' + t } })
        .catch(function () { /* signed out here anyway */ });
    }
    show('login');
  });

  /* ------------------------------------------------------- navigation */

  function setHash(hash) {
    if (window.location.hash !== hash) window.history.pushState(null, '', hash);
  }

  function goPlays() {
    current = null;
    setHash('#/');
    show('plays');
    loadPlays();
    loadRoster();
  }

  els.back.addEventListener('click', goPlays);
  els.refresh.addEventListener('click', function () {
    reload();
    toast('Up to date.');
  });

  window.addEventListener('popstate', route);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && (view === 'plays' || view === 'play')) reload();
  });

  function loadRoster() {
    api('GET', 'dianes_pickleball_roster?select=name&order=name.asc').then(function (rows) {
      clear(els.roster);
      (rows || []).forEach(function (r) {
        var opt = document.createElement('option');
        opt.value = r.name;
        els.roster.appendChild(opt);
      });
    }, function () { /* suggestions are a nicety */ });
  }

  function route() {
    var m = /^#\/play\/([0-9A-Za-z-]+)$/.exec(window.location.hash);
    if (m) {
      openPlay(m[1]);
      loadRoster();
    } else {
      goPlays();
    }
  }

  function boot() {
    var builtIn = builtInProject();
    // The QR code from the laptop: #u=<project address>&k=<publishable key>
    // (not needed, and not used, with a project built in).
    var hash = window.location.hash;
    if (/^#u=/.test(hash)) {
      var params = {};
      hash.slice(1).split('&').forEach(function (part) {
        var kv = part.split('=');
        params[kv[0]] = decodeURIComponent(kv[1] || '');
      });
      var url = projectUrl(params.u);
      if (url && params.k && !builtIn) {
        cfg = { url: url, key: params.k };
        save(CONFIG_KEY, cfg);
      }
      window.history.replaceState(null, '', window.location.pathname);
    }
    if (builtIn) {
      // A phone set up before keeps its sign-in, unless it was for another
      // project.
      if (session && (!cfg || cfg.url !== builtIn.url)) {
        session = null;
        save(SESSION_KEY, null);
      }
      cfg = builtIn;
      save(CONFIG_KEY, cfg);
    }
    els.setupAgain.hidden = !!builtIn;
    if (!cfg) return show('setup');
    if (!session) return show('login');
    route();
  }

  // Lets Chrome install the page as an app (sw.js keeps a copy of the page).
  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').catch(function () { /* still works as a web page */ });
  }

  boot();
})();
