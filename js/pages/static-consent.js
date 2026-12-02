'use strict';
// Cookie banner for the static pages (privacy, credits, 404), which share
// the app's origin and consent choice. Loaded as a file so those pages can
// run under a Content-Security-Policy without inline scripts; the Consent
// Mode default comes from /js/boot/consent-default.js, loaded first. Same
// rules as the app (js/analytics/consent.js): gtag.js loads only after
// Accept, Decline also expires the Google Analytics cookies, and the page
// address Google sees carries no query or fragment.
(function () {
  var GA = 'G-0JEDV505S7';
  var KEY = 'inoculens.consent.v1';

  function read() {
    try {
      var r = localStorage.getItem(KEY);
      if (!r) return null;
      var v = JSON.parse(r);
      return (v && (v.choice === 'accepted' || v.choice === 'declined')) ? v.choice : null;
    } catch (e) { return null; }
  }

  function stub() {
    window.dataLayer = window.dataLayer || [];
    if (typeof window.gtag !== 'function') { window.gtag = function () { window.dataLayer.push(arguments); }; }
  }

  function safeLocation() {
    try { return String(location.origin) + String(location.pathname || '/'); } catch (e) { return ''; }
  }

  function load() {
    if (window.__gaLoaded) return;
    stub();
    window.gtag('set', { page_location: safeLocation() });
    window.gtag('js', new Date());
    window.gtag('config', GA, { anonymize_ip: true, page_location: safeLocation() });
    var s = document.createElement('script');
    s.async = true;
    s.src = 'https://www.googletagmanager.com/gtag/js?id=' + GA;
    document.head.appendChild(s);
    window.__gaLoaded = true;
  }

  function expireGaCookies() {
    try {
      var names = [];
      String(document.cookie || '').split(';').forEach(function (c) {
        var n = c.split('=')[0].replace(/^\s+|\s+$/g, '');
        if (n === '_ga' || n.indexOf('_ga_') === 0 || n === '_gid' || n.indexOf('_gat') === 0) names.push(n);
      });
      var host = String(location.hostname || '');
      var parts = host.split('.');
      var domains = [''];
      if (host) domains.push(host);
      for (var i = 1; i < parts.length - 1; i++) domains.push('.' + parts.slice(i).join('.'));
      names.forEach(function (n) {
        domains.forEach(function (d) {
          document.cookie = n + '=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/' + (d ? '; domain=' + d : '');
        });
      });
    } catch (e) { /* ignore */ }
  }

  function apply(c) {
    try { localStorage.setItem(KEY, JSON.stringify({ choice: c, at: new Date().toISOString() })); } catch (e) { /* ignore */ }
    stub();
    try { window.gtag('consent', 'update', { analytics_storage: c === 'accepted' ? 'granted' : 'denied', ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' }); } catch (e) { /* ignore */ }
    try { window['ga-disable-' + GA] = (c !== 'accepted'); } catch (e) { /* ignore */ }
    if (c === 'accepted') load();
    else expireGaCookies();
    var b = document.getElementById('cookie-banner');
    if (b) b.hidden = true;
  }

  function init() {
    var banner = document.getElementById('cookie-banner');
    var cur = read();
    if (cur === 'accepted') { if (banner) banner.hidden = true; load(); }
    else if (cur === 'declined') { if (banner) banner.hidden = true; }
    else if (banner) { banner.hidden = false; }
    var a = document.getElementById('cookie-accept');
    if (a) a.addEventListener('click', function () { apply('accepted'); });
    var d = document.getElementById('cookie-decline');
    if (d) d.addEventListener('click', function () { apply('declined'); });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
