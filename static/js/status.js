// ChatApp Status (24-hour stories): list, composer, full-screen viewer, viewers list.
(function () {
  'use strict';
  var el = UI.el, toast = UI.toast;
  var $ = function (id) { return document.getElementById(id); };
  var app = $('app');
  var ME = parseInt(app.dataset.me, 10), CSRF = app.dataset.csrf;
  var DEF = '/static/img/default-avatar.png';
  var COLORS = ['#075E54', '#128C7E', '#25D366', '#34B7F1', '#6A1B9A', '#C2185B', '#E65100', '#37474F'];
  var D = { mine: null, others: [], unseen: 0, tab: 'chats', viewerOpen: false };

  function api(url, opts) {
    opts = opts || {};
    var o = { method: 'GET', headers: { 'X-CSRF-Token': CSRF }, credentials: 'same-origin' };
    if (opts.body) { o.method = 'POST'; o.body = (opts.body instanceof FormData) ? opts.body : new URLSearchParams(opts.body); }
    return fetch(url, o).then(function (r) {
      if (r.status === 401) { location.href = '/login/'; throw new Error('Session expired'); }
      return r.json().catch(function () { throw new Error('Server error (' + r.status + ')'); }).then(function (d) {
        if (!r.ok || d.ok === false) throw new Error(d.error || 'Request failed');
        return d;
      });
    });
  }

  function ringAvatar(src, state) {
    return el('div', { class: 'av-wrap ring ' + (state || '') },
      el('img', { class: 'avatar', src: src || DEF, alt: '', onerror: function () { this.onerror = null; this.src = DEF; } }));
  }
  function ringState(g) { return !g || !g.items.length ? '' : (g.unseen > 0 ? 'unseen' : 'seen'); }
  function ago(ts) {
    var m = Math.floor((Date.now() / 1000 - ts) / 60);
    if (m < 1) return 'Just now';
    if (m < 60) return m + ' min ago';
    var h = Math.floor(m / 60);
    return h < 24 ? h + ' h ago' : UI.listTime(ts);
  }

  /* ---------------------------------------------------------------- tabs + list */
  function setTab(t) {
    D.tab = t;
    $('tabChats').classList.toggle('on', t === 'chats');
    $('tabStatus').classList.toggle('on', t === 'status');
    $('mobileNavChat').classList.toggle('active', t === 'chats');
    $('mobileNavGroup').classList.remove('active');
    $('mobileNavChat').setAttribute('aria-pressed', String(t === 'chats'));
    $('mobileNavGroup').setAttribute('aria-pressed', 'false');
    $('mobileNavCalls').classList.remove('active');
    $('mobileNavCalls').setAttribute('aria-pressed', 'false');
    $('callsPanel').classList.add('hidden');
    $('chatList').classList.toggle('hidden', t !== 'chats');
    $('statusPanel').classList.toggle('hidden', t !== 'status');
    document.querySelector('.sb-search').classList.toggle('hidden', t !== 'chats');
    if (t === 'status') { $('userResults').classList.add('hidden'); load(); }
    else $('searchInput').dispatchEvent(new Event('input'));
  }

  function load() {
    return api('/api/get_statuses/').then(function (d) {
      D.mine = d.mine; D.others = d.others; D.unseen = d.unseen_total;
      var b = $('statusBadge');
      b.textContent = D.unseen > 99 ? '99+' : String(D.unseen);
      b.classList.toggle('hidden', !D.unseen);
      if (!D.viewerOpen) renderPanel();
    }).catch(function () {});
  }

  function renderPanel() {
    var p = $('statusPanel');
    p.replaceChildren();
    var my = D.mine;
    p.append(el('div', { class: 'chat-item', onclick: function () { if (my && my.items.length) openViewer([my], 0); else openCompose(); } },
      ringAvatar(my ? my.avatar : (document.querySelector('.sb-header .avatar') || {}).src, my && my.items.length ? 'seen' : ''),
      el('div', { class: 'ci-body' }, el('div', { class: 'ci-name', text: 'My status' }),
        el('div', { class: 'ci-last', text: my && my.items.length ? my.items.length + ' update' + (my.items.length > 1 ? 's' : '') + ' \u00B7 ' + ago(my.latest_ts) : 'Tap to add a status update' })),
      el('button', { class: 'btn-new', text: '+ Add', onclick: function (e) { e.stopPropagation(); openCompose(); } })));
    p.append(el('div', { class: 'list-title', text: 'Recent updates' }));
    if (!D.others.length) {
      p.append(el('div', { class: 'list-empty', text: 'No status updates yet. You see updates from people you share a chat with.' }));
      return;
    }
    D.others.forEach(function (g, i) {
      p.append(el('div', { class: 'chat-item', onclick: function () { openViewer(D.others.slice(i), 0); } },
        ringAvatar(g.avatar, ringState(g)),
        el('div', { class: 'ci-body' }, el('div', { class: 'ci-name', text: g.name }), el('div', { class: 'ci-last', text: ago(g.latest_ts) }))));
    });
  }

  /* ---------------------------------------------------------------- composer */
  function openCompose() {
    var mode = 'text', color = COLORS[0], dlg;
    var ta = el('textarea', { class: 'st-text', placeholder: 'Type a status', maxlength: '700', rows: '4' });
    var box = el('div', { class: 'st-preview' }, ta);
    function paint() { box.style.background = color; }
    var swatches = el('div', { class: 'swatches' });
    COLORS.forEach(function (c) {
      swatches.append(el('button', { type: 'button', class: 'swatch', style: 'background:' + c, 'aria-label': 'Colour ' + c, onclick: function () { color = c; paint(); } }));
    });
    var textPanel = el('div', null, box, swatches);

    var file = el('input', { type: 'file', class: 'field', accept: 'image/jpeg,image/png,image/gif,image/webp' });
    var img = el('img', { class: 'st-img hidden', alt: '' });
    var cap = el('input', { class: 'field', placeholder: 'Add a caption (optional)', maxlength: '200' });
    file.addEventListener('change', function () {
      var f = file.files[0];
      if (!f) { img.classList.add('hidden'); return; }
      if (f.size > 5 * 1024 * 1024) { toast('Images must be 5 MB or smaller', true); file.value = ''; img.classList.add('hidden'); return; }
      img.src = URL.createObjectURL(f); img.classList.remove('hidden');
    });
    var photoPanel = el('div', { class: 'hidden' }, file, img, cap);

    var t1 = el('button', { class: 'on', type: 'button', text: 'Text' }), t2 = el('button', { type: 'button', text: 'Photo' });
    var post = el('button', { class: 'btn primary', text: 'Post status' });
    function show(m) {
      mode = m; t1.classList.toggle('on', m === 'text'); t2.classList.toggle('on', m === 'photo');
      textPanel.classList.toggle('hidden', m !== 'text'); photoPanel.classList.toggle('hidden', m !== 'photo');
    }
    t1.addEventListener('click', function () { show('text'); });
    t2.addEventListener('click', function () { show('photo'); });
    post.addEventListener('click', function () {
      var fd = new FormData();
      if (mode === 'text') {
        var text = ta.value.trim();
        if (!text) { toast('Write something first', true); return; }
        fd.append('type', 'text'); fd.append('content', text); fd.append('bg_color', color);
      } else {
        if (!file.files[0]) { toast('Choose a photo first', true); return; }
        fd.append('type', 'image'); fd.append('file', file.files[0]); fd.append('caption', cap.value.trim());
      }
      post.disabled = true;
      api('/api/post_status/', { body: fd }).then(function () {
        dlg.close(); toast('Status posted'); load();
      }).catch(function (e) { post.disabled = false; toast(e.message, true); });
    });
    paint();
    dlg = UI.modal({ title: 'New status', body: el('div', null, el('div', { class: 'tabs' }, t1, t2), el('div', { style: 'padding-top:12px' }, textPanel, photoPanel)), footer: [post] });
    setTimeout(function () { ta.focus(); }, 50);
  }

  /* ---------------------------------------------------------------- viewer */
  function firstUnseen(g) {
    for (var i = 0; i < g.items.length; i++) if (!g.items[i].seen) return i;
    return 0;
  }

  function openViewer(groups, startGroup) {
    var gi = startGroup, idx = firstUnseen(groups[gi]), elapsed = 0, DUR = 5000, paused = false, timer = null, fill = null;
    var root = el('div', { class: 'story' });
    document.body.appendChild(root);
    D.viewerOpen = true;

    function close() {
      clearInterval(timer);
      document.removeEventListener('keydown', onKey);
      root.remove(); D.viewerOpen = false;
      load();
    }
    function onKey(e) {
      if (e.key === 'Escape') close();
      else if (e.key === 'ArrowRight') next();
      else if (e.key === 'ArrowLeft') prev();
    }
    document.addEventListener('keydown', onKey);

    function next() {
      var g = groups[gi];
      if (idx < g.items.length - 1) idx++;
      else if (gi < groups.length - 1) { gi++; idx = firstUnseen(groups[gi]); }
      else { close(); return; }
      show();
    }
    function prev() {
      if (idx > 0) idx--;
      else if (gi > 0) { gi--; idx = 0; }
      show();
    }

    function show() {
      var g = groups[gi], it = g.items[idx], mine = g.user_id === ME;
      elapsed = 0; clearInterval(timer);

      if (!mine && !it.seen) {
        it.seen = true; g.unseen = Math.max(0, g.unseen - 1);
        api('/api/view_status/', { body: { status_id: it.id } }).catch(function () {});
      }

      var bars = el('div', { class: 'sbars' });
      g.items.forEach(function (_, i) {
        var f = el('i', { style: 'width:' + (i < idx ? '100%' : '0') });
        if (i === idx) fill = f;
        bars.append(el('div', { class: 'sbar' }, f));
      });

      var head = el('div', { class: 'st-head' },
        el('img', { class: 'avatar sm', src: g.avatar || DEF, alt: '' }),
        el('div', { class: 'st-who' }, el('b', { text: mine ? 'My status' : g.name }), el('small', { text: ago(it.ts) })),
        mine ? el('button', { class: 'icon-btn st-btn', title: 'Delete', 'aria-label': 'Delete status', text: '\uD83D\uDDD1', onclick: function (e) { e.stopPropagation(); remove(g, it); } }) : null,
        el('button', { class: 'icon-btn st-btn', title: 'Close', 'aria-label': 'Close', text: '\u2715', onclick: function (e) { e.stopPropagation(); close(); } }));

      var body = el('div', { class: 'st-body', style: 'background:' + (it.type === 'text' ? it.bg : '#000') });
      if (it.type === 'text') body.append(el('div', { class: 'st-big', text: it.content }));
      else {
        body.append(el('img', { class: 'st-photo', src: it.file_url, alt: '' }));
        if (it.caption) body.append(el('div', { class: 'st-caption', text: it.caption }));
      }
      body.addEventListener('click', function (e) {
        var r = body.getBoundingClientRect();
        if (e.clientX - r.left < r.width / 3) prev(); else next();
      });

      var foot = mine ? el('button', { class: 'st-views', text: '\uD83D\uDC41 ' + it.views + (it.views === 1 ? ' view' : ' views'), onclick: function (e) { e.stopPropagation(); showViewers(it); } }) : null;
      root.replaceChildren(bars, head, body, foot);

      timer = setInterval(function () {
        if (paused) return;
        elapsed += 50;
        if (fill) fill.style.width = Math.min(100, elapsed / DUR * 100) + '%';
        if (elapsed >= DUR) next();
      }, 50);
    }

    function showViewers(it) {
      paused = true;
      var list = el('div', null, el('div', { class: 'list-empty', text: 'Loading\u2026' }));
      UI.modal({ title: 'Viewed by', body: list, onClose: function () { paused = false; } });
      api('/api/get_status_viewers/?status_id=' + it.id).then(function (d) {
        list.replaceChildren();
        if (!d.viewers.length) { list.append(el('div', { class: 'list-empty', text: 'No views yet' })); return; }
        it.views = d.viewers.length;
        d.viewers.forEach(function (v) {
          list.append(el('div', { class: 'member' }, el('img', { class: 'avatar sm', src: v.avatar || DEF, alt: '' }),
            el('div', { class: 'mi' }, el('b', { text: v.name }), el('small', { text: ago(v.ts) }))));
        });
      }).catch(function (e) { list.replaceChildren(el('div', { class: 'list-empty', text: e.message })); });
    }

    function remove(g, it) {
      paused = true;
      UI.confirm('Delete status', 'Delete this status update?', 'Delete', true).then(function (ok) {
        paused = false;
        if (!ok) return;
        api('/api/delete_status/', { body: { status_id: it.id } }).then(function () {
          g.items.splice(idx, 1);
          if (!g.items.length) { close(); return; }
          if (idx >= g.items.length) idx = g.items.length - 1;
          show();
        }).catch(function (e) { toast(e.message, true); });
      });
    }

    show();
  }

  $('tabChats').addEventListener('click', function () { setTab('chats'); });
  $('tabStatus').addEventListener('click', function () { setTab('status'); });
  $('mobileNavChat').addEventListener('click', function () { setTab('chats'); });
  var initialTab = app.dataset.tab === 'status' ? 'status' : 'chats';
  setTab(initialTab);
  if (app.dataset.tab === 'groups') {
    $('mobileNavChat').classList.remove('active');
    $('mobileNavGroup').classList.add('active');
    $('mobileNavChat').setAttribute('aria-pressed', 'false');
    $('mobileNavGroup').setAttribute('aria-pressed', 'true');
  } else if (app.dataset.tab === 'calls') {
    $('mobileNavChat').classList.remove('active');
    $('mobileNavChat').setAttribute('aria-pressed', 'false');
  }
  if (initialTab !== 'status') load();
  setInterval(load, 20000);
})();
