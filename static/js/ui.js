// ChatApp UI helpers (vanilla JS) - exposed as window.UI
(function () {
  'use strict';

  function el(tag, props) {
    var n = document.createElement(tag);
    if (props) {
      Object.keys(props).forEach(function (k) {
        var v = props[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k === 'dataset') Object.assign(n.dataset, v);
        else if (k.indexOf('on') === 0) n.addEventListener(k.slice(2), v);
        else n.setAttribute(k, v === true ? '' : v);
      });
    }
    for (var i = 2; i < arguments.length; i++) append(n, arguments[i]);
    return n;
  }
  function append(n, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { append(n, x); }); return; }
    n.appendChild(c.nodeType ? c : document.createTextNode(String(c)));
  }

  function sameDay(a, b) { return a.toDateString() === b.toDateString(); }
  function fmtTime(ts) { return new Date(ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); }
  function dayLabel(ts) {
    var d = new Date(ts * 1000), now = new Date(), y = new Date(Date.now() - 864e5);
    if (sameDay(d, now)) return 'Today';
    if (sameDay(d, y)) return 'Yesterday';
    if (now - d < 6 * 864e5) return d.toLocaleDateString([], { weekday: 'long' });
    return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
  }
  function listTime(ts) {
    var d = new Date(ts * 1000), now = new Date(), y = new Date(Date.now() - 864e5);
    if (sameDay(d, now)) return fmtTime(ts);
    if (sameDay(d, y)) return 'Yesterday';
    return d.toLocaleDateString([], { day: '2-digit', month: '2-digit', year: '2-digit' });
  }
  function lastSeen(ts) {
    if (!ts) return '';
    var d = new Date(ts * 1000), now = new Date(), y = new Date(Date.now() - 864e5);
    if (sameDay(d, now)) return 'last seen today at ' + fmtTime(ts);
    if (sameDay(d, y)) return 'last seen yesterday at ' + fmtTime(ts);
    return 'last seen ' + d.toLocaleDateString([], { day: 'numeric', month: 'short' }) + ' at ' + fmtTime(ts);
  }
  function fmtSize(b) {
    if (b >= 1048576) return (b / 1048576).toFixed(1) + ' MB';
    if (b >= 1024) return Math.round(b / 1024) + ' KB';
    return (b || 0) + ' B';
  }

  function toast(msg, isErr) {
    var box = document.getElementById('toasts');
    var t = el('div', { class: 'toast' + (isErr ? ' err' : ''), text: msg });
    box.appendChild(t);
    setTimeout(function () { t.remove(); }, 3500);
  }

  /** opts: {title, body: Node, footer: Node[], onClose} -> {close, root} */
  function modal(opts) {
    var root = document.getElementById('modalRoot');
    var closed = false;
    var back = el('div', { class: 'modal-back' });
    function close() {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey);
      back.remove();
      if (opts.onClose) opts.onClose();
    }
    function onKey(e) { if (e.key === 'Escape') close(); }
    var box = el('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true' },
      el('div', { class: 'modal-head' }, el('h3', { text: opts.title || '' }),
        el('button', { class: 'icon-btn', 'aria-label': 'Close', text: '\u2715', onclick: close })),
      el('div', { class: 'modal-body' }, opts.body),
      opts.footer && opts.footer.length ? el('div', { class: 'modal-foot' }, opts.footer) : null);
    back.appendChild(box);
    back.addEventListener('mousedown', function (e) { if (e.target === back) close(); });
    document.addEventListener('keydown', onKey);
    root.appendChild(back);
    return { close: close, root: box };
  }

  function confirmBox(title, text, okText, danger) {
    return new Promise(function (resolve) {
      var m;
      var done = false;
      function fin(v) { if (done) return; done = true; m.close(); resolve(v); }
      m = modal({
        title: title, body: el('p', { text: text, style: 'margin:0' }),
        footer: [el('button', { class: 'btn', text: 'Cancel', onclick: function () { fin(false); } }),
          el('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), text: okText || 'OK', onclick: function () { fin(true); } })],
        onClose: function () { if (!done) { done = true; resolve(false); } }
      });
    });
  }

  function openLightbox(url) {
    var lb = document.getElementById('lightbox');
    lb.querySelector('img').src = url;
    lb.classList.remove('hidden');
  }
  document.addEventListener('DOMContentLoaded', function () {
    var lb = document.getElementById('lightbox');
    if (!lb) return;
    lb.addEventListener('click', function () { lb.classList.add('hidden'); lb.querySelector('img').removeAttribute('src'); });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') lb.click(); });
  });

  var audioCtx = null;
  function beep() {
    try {
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audioCtx = audioCtx || new AC();
      var o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = 'sine'; o.frequency.value = 880;
      g.gain.setValueAtTime(0.0001, audioCtx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.08, audioCtx.currentTime + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + 0.25);
      o.connect(g); g.connect(audioCtx.destination);
      o.start(); o.stop(audioCtx.currentTime + 0.26);
    } catch (e) { /* sound is optional */ }
  }

  function debounce(fn, ms) {
    var t;
    return function () { var a = arguments, c = this; clearTimeout(t); t = setTimeout(function () { fn.apply(c, a); }, ms); };
  }

  var emojis = ('\uD83D\uDE00 \uD83D\uDE03 \uD83D\uDE04 \uD83D\uDE01 \uD83D\uDE06 \uD83D\uDE05 \uD83D\uDE02 \uD83E\uDD23 \uD83D\uDE0A \uD83D\uDE07 \uD83D\uDE42 \uD83D\uDE09 \uD83D\uDE0C \uD83D\uDE0D \uD83E\uDD70 \uD83D\uDE18 \uD83D\uDE17 \uD83D\uDE0B \uD83D\uDE1B \uD83D\uDE1C \uD83E\uDD2A \uD83D\uDE0E \uD83E\uDD29 \uD83E\uDD73 \uD83D\uDE0F \uD83D\uDE12 \uD83D\uDE1E \uD83D\uDE14 \uD83D\uDE1F \uD83D\uDE15 \uD83D\uDE41 \uD83D\uDE23 \uD83D\uDE16 \uD83D\uDE2B \uD83D\uDE29 \uD83E\uDD7A \uD83D\uDE22 \uD83D\uDE2D \uD83D\uDE24 \uD83D\uDE20 \uD83D\uDE21 \uD83E\uDD2C \uD83E\uDD2F \uD83D\uDE33 \uD83E\uDD75 \uD83E\uDD76 \uD83D\uDE31 \uD83D\uDE28 \uD83D\uDE30 \uD83D\uDE25 \uD83D\uDE13 \uD83E\uDD17 \uD83E\uDD14 \uD83E\uDD2D \uD83E\uDD2B \uD83D\uDE36 \uD83D\uDE10 \uD83D\uDE11 \uD83D\uDE2C \uD83D\uDE44 \uD83D\uDE2F \uD83D\uDE34 \uD83E\uDD24 \uD83D\uDE37 \uD83E\uDD12 \uD83E\uDD15 \uD83E\uDD22 \uD83E\uDD2E \uD83E\uDD27 \uD83D\uDE08 \uD83D\uDC7F \uD83D\uDC80 \uD83D\uDCA9 \uD83E\uDD21 \uD83D\uDC7B \uD83D\uDC4B \uD83E\uDD1A \u270B \uD83D\uDC4C \u270C\uFE0F \uD83E\uDD1E \uD83E\uDD1F \uD83E\uDD18 \uD83D\uDC4D \uD83D\uDC4E \u270A \uD83D\uDC4A \uD83D\uDC4F \uD83D\uDE4C \uD83D\uDE4F \uD83D\uDCAA \uD83E\uDDE0 \uD83D\uDC40 \u2764\uFE0F \uD83E\uDDE1 \uD83D\uDC9B \uD83D\uDC9A \uD83D\uDC99 \uD83D\uDC9C \uD83D\uDDA4 \uD83D\uDC94 \uD83D\uDC95 \uD83D\uDC96 \uD83D\uDC9D \uD83D\uDD25 \u2728 \u2B50 \uD83C\uDF89 \uD83C\uDF8A \uD83C\uDF81 \uD83C\uDF82 \uD83C\uDF55 \uD83C\uDF54 \uD83C\uDF5F \uD83C\uDF7F \u2615 \uD83C\uDF7A \uD83C\uDF77 \u26BD \uD83C\uDFC0 \uD83C\uDFAE \uD83C\uDFB5 \uD83D\uDE80 \uD83D\uDE97 \u2708\uFE0F \uD83C\uDFE0 \uD83C\uDF0D \u2600\uFE0F \uD83C\uDF19 \u26C5 \uD83C\uDF27\uFE0F \uD83C\uDF08 \uD83D\uDC36 \uD83D\uDC31 \uD83D\uDC3C \uD83E\uDD81 \uD83D\uDCA1 \uD83D\uDCDA \uD83D\uDCBB \uD83D\uDCF1 \u2705 \u274C \u2753 \u2757').split(' ');

  window.UI = { el: el, fmtTime: fmtTime, dayLabel: dayLabel, listTime: listTime, lastSeen: lastSeen, fmtSize: fmtSize,
    toast: toast, modal: modal, confirm: confirmBox, openLightbox: openLightbox, beep: beep, debounce: debounce, emojis: emojis };
})();
