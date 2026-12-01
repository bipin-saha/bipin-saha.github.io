/* ==========================================================================
   Insights - first-party, cookieless analytics beacon (bipin-insights Worker).
   --------------------------------------------------------------------------
   Load BEFORE main.js / writeup.js so `window.insights` exists:
     <script src="/js/insights.js" data-endpoint="https://…workers.dev" defer>

   Sends small text/plain JSON beacons (fetch keepalive, no preflight):
     pv   pageview, with the session's landing source (referrer host + utm)
     ev   named event (forwarded from track() in main.js / writeup.js, plus
          homepage section views, rail clicks and writeup read-complete)
     end  engagement snapshot: active seconds + max scroll depth (+ seconds
          each homepage section was on screen while the reader was active)

   Also: a returning-visitor counter kept ONLY in this browser's
   localStorage ("insights-visits": visit number + date of last visit). No
   identifier leaves the browser; the pageview carries just the visit number,
   the days since the previous visit, and the visitor's local hour/weekday.
   Copying an email address on the page sends a "copy-email" event (never
   the address itself).

   No cookies, no fingerprinting, no IP/UA storage (the Worker hashes with a
   salt that rotates daily). Opt out per browser with ?insights=off, back in
   with ?insights=on. Everything is wrapped so analytics can never break the
   page; with no endpoint configured the whole file is a no-op.
   ========================================================================== */

(function () {
  'use strict';
  var w = window, d = document, nav = navigator;
  var api = { event: function () {} };
  w.insights = api;

  try {
    var script = d.currentScript;
    var endpoint = script && script.getAttribute('data-endpoint');

    /* --- opt-out ----------------------------------------------------------- */
    var OFF = 'insights-off';
    var qs = w.location.search || '';
    try {
      if (/[?&]insights=off\b/.test(qs)) w.localStorage.setItem(OFF, '1');
      if (/[?&]insights=on\b/.test(qs)) w.localStorage.removeItem(OFF);
      if (w.localStorage.getItem(OFF) === '1') return;
    } catch (e) { /* storage blocked: keep going */ }

    if (!endpoint || /YOUR-SUBDOMAIN/.test(endpoint) || !/^https?:\/\//.test(endpoint)) return;
    var url = endpoint.replace(/\/+$/, '') + '/e';

    /* --- page + session context --------------------------------------------- */
    var path = (w.location.pathname || '/').replace(/\/index\.html$/, '/');
    var pid = Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

    function hostOf(u) {
      var m = /^[a-z][a-z0-9+.-]*:\/\/([^/:?#]+)/i.exec(u || '');
      return m ? m[1].toLowerCase().replace(/^www\./, '') : '';
    }
    function param(name) {
      var m = new RegExp('[?&]' + name + '=([^&#]*)').exec(qs);
      try { return m ? decodeURIComponent(m[1].replace(/\+/g, ' ')) : ''; } catch (e) { return ''; }
    }

    /* Landing source is stored per tab-session and sent with EVERY beacon, so
       a click three pages later is still attributed to LinkedIn/Scholar/etc. */
    var SRC = 'insights-src';
    var ownHost = (w.location.hostname || '').replace(/^www\./, '');
    var refHost = hostOf(d.referrer);
    var external = refHost && refHost !== ownHost;
    var utm = { us: param('utm_source'), um: param('utm_medium'), uc: param('utm_campaign') };
    var src = null;
    try { src = JSON.parse(w.sessionStorage.getItem(SRC) || 'null'); } catch (e) { src = null; }
    if (external || utm.us || !src) {
      src = { rh: external ? refHost : '', us: utm.us, um: utm.um, uc: utm.uc };
      try { w.sessionStorage.setItem(SRC, JSON.stringify(src)); } catch (e) { /* private mode */ }
    }

    /* Returning visitors: count visits (one per local calendar day) in this
       browser only. Same-day reloads keep the same number. */
    var VKEY = 'insights-visits', visit = {};
    try {
      var now0 = new Date();
      var today = now0.getFullYear() + '-' + ('0' + (now0.getMonth() + 1)).slice(-2) + '-' + ('0' + now0.getDate()).slice(-2);
      var st = JSON.parse(w.localStorage.getItem(VKEY) || 'null');
      if (!st || typeof st.n !== 'number') st = { n: 0, last: null, gap: null };
      if (st.last !== today) {
        st.gap = st.last ? Math.max(0, Math.round((Date.parse(today) - Date.parse(st.last)) / 86400000)) : null;
        st.n += 1; st.last = today;
        w.localStorage.setItem(VKEY, JSON.stringify(st));
      }
      visit = { rv: st.n, sl: st.gap };
    } catch (e) { visit = {}; /* storage blocked: unknown */ }

    var sw = (w.screen && w.screen.width) || w.innerWidth || 0;
    var bucket = sw < 576 ? 'lt576' : sw < 768 ? '576-767' : sw < 1024 ? '768-1023' : sw < 1440 ? '1024-1439' : '1440plus';

    function send(o) {
      try {
        o.p = path; o.pid = pid;
        o.rh = src.rh; o.us = src.us; o.um = src.um; o.uc = src.uc;
        o.l = nav.language || ''; o.w = bucket; o.wd = nav.webdriver === true;
        /* Brave sends a Chrome (desktop) or Safari (iOS) User-Agent, so the
           Worker cannot tell it apart; navigator.brave exists only in Brave. */
        if (nav.brave) o.b = 'brave';
        var body = JSON.stringify(o);
        if (body.length > 4000) return;
        /* fetch+keepalive first: it survives page unload like sendBeacon, but
           blockers' generic third-party beacon rule (uBO "$ping,3p", on by
           default in Brave) does not apply to it. sendBeacon is the fallback. */
        if (w.fetch) {
          w.fetch(url, { method: 'POST', body: body, keepalive: true, mode: 'no-cors', credentials: 'omit' })
            ['catch'](function () {});
          return;
        }
        if (nav.sendBeacon) nav.sendBeacon(url, body);
      } catch (e) { /* never break the page */ }
    }

    api.event = function (name, extra) {
      try {
        if (!name) return;
        send({ t: 'ev', n: String(name).slice(0, 100), x: extra ? String(extra).slice(0, 80) : '' });
      } catch (e) { /* ignore */ }
    };

    var t0 = new Date();
    send({ t: 'pv', rv: visit.rv, sl: visit.sl, hr: t0.getHours(), dw: t0.getDay() });

    /* Copying an email address is contact intent too (many people copy
       rather than click mailto). Only the fact is sent, never the text. */
    d.addEventListener('copy', function () {
      try {
        var sel = String(w.getSelection ? w.getSelection() : '');
        if (/[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(sel)) api.event('copy-email');
      } catch (e) { /* ignore */ }
    }, true);

    /* --- engagement: active time + scroll depth ----------------------------- */
    var active = 0, depth = 0, lastInput = Date.now(), lastTick = Date.now(), flushed = '';
    var secVisible = {}, secTime = {};   /* homepage: section id -> on screen? / seconds */

    function onInput() { lastInput = Date.now(); }
    ['scroll', 'mousemove', 'mousedown', 'keydown', 'touchstart', 'wheel', 'pointerdown'].forEach(function (t) {
      w.addEventListener(t, onInput, { passive: true, capture: true });
    });

    function measureDepth() {
      var de = d.documentElement, b = d.body;
      var h = Math.max(de.scrollHeight, b ? b.scrollHeight : 0);
      var y = (w.pageYOffset || de.scrollTop || 0) + w.innerHeight;
      var p = h > 0 ? Math.min(100, Math.round((y / h) * 100)) : 100;
      if (p > depth) depth = p;
    }

    function flush() {
      var key = active + ':' + depth;
      if (key === flushed) return;
      flushed = key;
      var sec = null;
      for (var id in secTime) {
        if (secTime.hasOwnProperty(id) && secTime[id] >= 1) { sec = sec || {}; sec[id] = Math.round(secTime[id]); }
      }
      send(sec ? { t: 'end', a: active, d: depth, sec: sec } : { t: 'end', a: active, d: depth });
    }

    /* Writeups: read-complete = scrolled >= 88% AND active >= max(45s, 40% of
       the estimated reading time at 230 wpm). Words come from the visible
       language only (innerText skips the hidden en/bn twin). */
    var isWriteup = /^\/writeups\/[^/]+\.html$/.test(path);
    var readDone = false;
    function checkRead() {
      if (!isWriteup || readDone || depth < 88) return;
      var prose = d.querySelector('.prose') || d.querySelector('main');
      var words = prose ? (prose.innerText || '').split(/\s+/).filter(Boolean).length : 0;
      var need = Math.max(45, 0.4 * (words / 230) * 60);
      if (active >= need) {
        readDone = true;
        api.event('read-complete', String(words));
        flush();
      }
    }

    var ticks = 0;
    w.setInterval(function () {
      try {
        var now = Date.now();
        var dt = Math.min(2000, now - lastTick);
        lastTick = now;
        if (!d.hidden && now - lastInput <= 30000) {
          active += dt / 1000;
          for (var sid in secVisible) {
            if (secVisible.hasOwnProperty(sid) && secVisible[sid]) secTime[sid] = (secTime[sid] || 0) + dt / 1000;
          }
        }
        active = Math.round(active * 10) / 10;
        measureDepth();
        if (++ticks % 5 === 0) checkRead();
      } catch (e) { /* ignore */ }
    }, 1000);

    function sealActive() { active = Math.round(active); }
    d.addEventListener('visibilitychange', function () {
      if (d.visibilityState === 'hidden') { sealActive(); flush(); }
    });
    w.addEventListener('pagehide', function () { sealActive(); flush(); });
    w.addEventListener('scroll', function () { try { measureDepth(); } catch (e) {} }, { passive: true });
    measureDepth();

    /* --- homepage: section views (separate from the rail scroll-spy) --------
       A section counts as viewed once >= 30% of it (or half the viewport, for
       sections taller than the screen) stays visible for 1.5 s. The same
       visibility drives per-section time on screen (counted in the tick above
       only while the reader is active). */
    if (path === '/' && 'IntersectionObserver' in w) {
      var seen = {}, timers = {};
      var thresholds = [];
      for (var i = 0; i <= 20; i++) thresholds.push(i / 20);
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          var id = en.target.id;
          if (!id) return;
          var vis = en.isIntersecting &&
            (en.intersectionRatio >= 0.3 || en.intersectionRect.height >= 0.5 * w.innerHeight);
          secVisible[id] = vis;
          if (seen[id]) return;
          if (vis && !timers[id]) {
            timers[id] = w.setTimeout(function () {
              seen[id] = true;
              api.event('view-' + id);
            }, 1500);
          } else if (!vis && timers[id]) {
            w.clearTimeout(timers[id]);
            timers[id] = null;
          }
        });
      }, { threshold: thresholds });
      Array.prototype.forEach.call(d.querySelectorAll('main section[id]'), function (s) { io.observe(s); });
    }

    /* --- rail navigation clicks ---------------------------------------------- */
    d.addEventListener('click', function (e) {
      try {
        var a = e.target && e.target.closest ? e.target.closest('.rail a') : null;
        if (!a) return;
        var id = (a.getAttribute('href') || '').replace(/^#/, '');
        if (id) api.event('nav-' + id.toLowerCase().replace(/[^a-z0-9-]/g, ''));
      } catch (err) { /* ignore */ }
    }, true);
  } catch (e) {
    /* analytics must never break the page */
  }
})();
