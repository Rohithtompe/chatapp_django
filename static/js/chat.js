// ChatApp main client: chat list, long-polling, sending, uploads, typing, presence, groups.
(function () {
  'use strict';
  var el = UI.el, toast = UI.toast;
  var $ = function (id) { return document.getElementById(id); };
  var app = $('app');
  var ME = parseInt(app.dataset.me, 10), MYNAME = app.dataset.name, CSRF = app.dataset.csrf;
  var DEFAULT_AVATAR = '/static/img/default-avatar.png';
  var IMG_EXT = ['jpg', 'jpeg', 'png', 'gif', 'webp'];
  var DOC_EXT = ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'zip', 'txt'];
  var IS_TOUCH = window.matchMedia('(pointer:coarse)').matches;

  var S = {
    chats: [], listMode: app.dataset.tab === 'groups' ? 'groups' : 'all',
    cur: null, curId: 0, msgs: [], temps: [], lastId: 0, hasMore: false, sig: '', token: 0, ctrl: null,
    aiMode: false, aiSending: false, aiMessages: [],
    loadingOld: false, reply: null, editing: null, files: [], sendingAttachments: false,
    selected: new Set(), selectionMode: false,
    typingAt: 0, search: '', typing: [], peer: null,
    onlineCount: 0, infoOpen: false, infoCount: -1, prevUnread: null, missCount: 0, markBusy: false, stickUntil: 0, tmpSeq: 0
  };

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  function api(url, opts) {
    opts = opts || {};
    var o = { method: 'GET', signal: opts.signal, headers: { 'X-CSRF-Token': CSRF }, credentials: 'same-origin' };
    if (opts.body) {
      o.method = 'POST';
      o.body = (opts.body instanceof FormData) ? opts.body : new URLSearchParams(opts.body);
    }
    return fetch(url, o).then(function (r) {
      if (r.status === 401) { location.href = '/login/'; throw new Error('Session expired'); }
      return r.json().catch(function () { throw new Error('Server error (' + r.status + ')'); }).then(function (d) {
        if (!r.ok || d.ok === false) throw new Error(d.error || 'Request failed');
        return d;
      });
    });
  }

  /* ------------------------------------------------------------------ chat list */
  function loadChats() {
    return api('/api/get_chats/').then(function (d) {
      notifyNew(d.chats);
      S.chats = d.chats;
      if (S.curId && !S.aiMode) {
        var c = S.chats.filter(function (x) { return x.id === S.curId; })[0];
        if (c) {
          S.cur = c; S.missCount = 0; updateHeader();
          if (S.infoOpen && S.infoCount !== -1 && c.member_count !== S.infoCount) renderInfo();
        } else if (++S.missCount >= 2) {
          toast('You are no longer in this chat', true); closeChat();
        }
      }
      renderList();
      var total = S.chats.reduce(function (a, c) { return a + (c.id === S.curId && !document.hidden ? 0 : c.unread); }, 0);
      document.title = (total ? '(' + total + ') ' : '') + 'Chats - ChatApp';
    }).catch(function () { /* network blip: try again on next tick */ });
  }

  function notifyNew(list) {
    var prev = S.prevUnread;
    var next = {};
    var ring = false;
    list.forEach(function (c) {
      next[c.id] = c.unread;
      if (prev && c.unread > (prev[c.id] || 0) && (c.id !== S.curId || document.hidden)) ring = true;
    });
    S.prevUnread = next;
    if (ring) UI.beep();
  }

  function avatarEl(src, online, cls) {
    var img = el('img', { class: 'avatar ' + (cls || ''), src: src || DEFAULT_AVATAR, alt: '', onerror: function () { this.onerror = null; this.src = DEFAULT_AVATAR; } });
    return el('div', { class: 'av-wrap' }, img, online ? el('span', { class: 'dot' }) : null);
  }

  function previewText(c) {
    var l = c.last;
    if (!l) return 'No messages yet';
    var icon = l.deleted ? '\uD83D\uDEAB ' : (l.type === 'image' ? '\uD83D\uDCF7 ' : (l.type === 'document' ? '\uD83D\uDCC4 ' : ''));
    var who = '';
    if (!l.deleted) who = l.mine ? 'You: ' : (c.type === 'group' ? l.sender.split(' ')[0] + ': ' : '');
    return who + icon + l.text;
  }

  function renderList() {
    var box = $('chatList');
    var q = S.search.trim().toLowerCase();
    var showAI = S.listMode !== 'groups' && (!q || 'mr ai groq assistant'.indexOf(q) !== -1);
    var list = S.chats.filter(function (c) {
      return (S.listMode !== 'groups' || c.type === 'group') &&
        (!q || (c.name || '').toLowerCase().indexOf(q) !== -1);
    });
    box.replaceChildren();
    if (showAI) {
      box.append(el('div', {
        class: 'chat-item ai-chat-item' + (S.aiMode ? ' active' : ''),
        role: 'button',
        tabindex: '0',
        onclick: openAI,
        onkeydown: function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openAI(); } }
      },
        el('div', { class: 'ai-avatar', text: '\u2726', 'aria-hidden': 'true' }),
        el('div', { class: 'ci-body' },
          el('div', { class: 'ci-top' }, el('span', { class: 'ci-name', text: 'MR AI' }),
            el('span', { class: 'ai-badge', text: 'AI' })),
          el('div', { class: 'ci-bot' }, el('span', {
            class: 'ci-last',
            text: S.aiMessages && S.aiMessages.length ? S.aiMessages[S.aiMessages.length - 1].text : 'Ask anything'
          })))));
    }
    if (!list.length && !showAI) {
      var emptyText = S.listMode === 'groups'
        ? 'No groups yet. Click "+ New" to create one.'
        : (S.chats.length ? 'No chats match your search' : 'No chats yet. Click "+ New" to start one.');
      box.append(el('div', { class: 'list-empty', text: emptyText }));
      return;
    }
    list.forEach(function (c) {
      var unread = (c.id === S.curId && !document.hidden) ? 0 : c.unread;
      box.append(el('div', { class: 'chat-item' + (!S.aiMode && c.id === S.curId ? ' active' : ''), onclick: function () { openChat(c.id); } },
        avatarEl(c.avatar, c.type === 'private' && c.online),
        el('div', { class: 'ci-body' },
          el('div', { class: 'ci-top' }, el('span', { class: 'ci-name', text: c.name || 'Chat' }),
            c.last ? el('span', { class: 'ci-time' + (unread ? ' unread' : ''), text: UI.listTime(c.last.ts) }) : null),
          el('div', { class: 'ci-bot' }, el('span', { class: 'ci-last', text: previewText(c) }),
            unread ? el('span', { class: 'badge', text: unread > 99 ? '99+' : String(unread) }) : null))));
    });
  }

  /* search box: filters chats + queries users */
  var userSearchSeq = 0;
  var onSearch = UI.debounce(function () {
    var q = S.search.trim();
    var box = $('userResults');
    if (q.length < 2) { box.classList.add('hidden'); box.replaceChildren(); return; }
    var seq = ++userSearchSeq;
    api('/api/search_users/?q=' + encodeURIComponent(q)).then(function (d) {
      if (seq !== userSearchSeq) return;
      box.replaceChildren(el('div', { class: 'list-title', text: 'People' }));
      if (!d.users.length) box.append(el('div', { class: 'list-empty', text: 'No users found' }));
      d.users.forEach(function (u) {
        box.append(el('div', { class: 'user-item', onclick: function () { clearSearch(); startPrivate(u.id); } },
          avatarEl(u.avatar, u.online),
          el('div', { class: 'ci-body' }, el('div', { class: 'ci-name', text: u.full_name }),
            el('div', { class: 'ci-last', text: '@' + u.username + (u.about ? ' \u00B7 ' + u.about : '') }))));
      });
      box.classList.remove('hidden');
    }).catch(function () {});
  }, 300);

  function clearSearch() {
    $('searchInput').value = ''; S.search = '';
    $('userResults').classList.add('hidden'); $('userResults').replaceChildren();
    renderList();
  }

  function startPrivate(userId) {
    return api('/api/create_group/', { body: { type: 'private', user_id: userId } }).then(function (d) {
      return loadChats().then(function () { openChat(d.chat_id); });
    }).catch(function (e) { toast(e.message, true); });
  }

  /* ------------------------------------------------------------------ open / close chat */
  function stopPoll() {
    S.token++;
    if (S.ctrl) { try { S.ctrl.abort(); } catch (e) {} S.ctrl = null; }
  }

  function closeChat() {
    stopPoll();
    S.curId = 0; S.cur = null; S.msgs = []; S.temps = []; S.infoOpen = false; S.infoCount = -1;
    S.aiMode = false; S.aiSending = false;
    S.selected.clear(); S.selectionMode = false;
    $('fileBtn').classList.remove('hidden');
    $('infoBtn').classList.remove('hidden');
    $('headerClick').classList.remove('hidden');
    $('sendBtn').disabled = false;
    $('msgInput').maxLength = 5000; $('msgInput').placeholder = 'Type a message';
    renderSelectionToolbar();
    app.classList.remove('chat-open');
    $('chatView').classList.add('hidden'); $('emptyState').classList.remove('hidden');
    $('infoPanel').classList.add('hidden');
    if (location.hash) history.replaceState(null, '', location.pathname);
    renderList();
  }

  function openChat(id) {
    var ready = S.chats.some(function (c) { return c.id === id; }) ? Promise.resolve() : loadChats();
    return ready.then(function () {
      var c = S.chats.filter(function (x) { return x.id === id; })[0];
      if (!c) return;
      stopPoll();
      S.curId = id; S.cur = c; S.msgs = []; S.temps = []; S.lastId = 0; S.hasMore = false; S.sig = ''; S.missCount = 0;
      S.aiMode = false; S.aiSending = false;
      S.typing = []; S.peer = null; S.onlineCount = 0; S.reply = null; S.editing = null; S.infoCount = -1;
      S.selected.clear(); S.selectionMode = false;
      $('fileBtn').classList.remove('hidden'); $('infoBtn').classList.remove('hidden'); $('headerClick').classList.remove('hidden');
      $('sendBtn').disabled = false;
      $('msgInput').maxLength = 5000; $('msgInput').placeholder = 'Type a message';
      clearFile(); $('msgInput').value = ''; autogrow(); $('emojiPanel').classList.add('hidden');
      app.classList.add('chat-open');
      $('chatView').classList.remove('hidden'); $('emptyState').classList.add('hidden');
      if (location.hash) history.replaceState(null, '', '#chat=' + id);
      else history.pushState({ chatId: id }, '', '#chat=' + id);
      $('messages').replaceChildren(el('div', { class: 'list-empty', text: 'Loading messages\u2026' }));
      $('typingRow').classList.add('hidden');
      updateHeader(); renderList(); renderBars();
      if (S.infoOpen) renderInfo();
      var token = ++S.token;
      renderSelectionToolbar();
      return api('/api/fetch_messages/?chat_id=' + id + '&init=1').then(function (d) {
        if (token !== S.token) return;
        S.msgs = d.messages; S.hasMore = d.has_more; S.sig = d.sig; S.typing = d.typing; S.peer = d.peer; S.onlineCount = d.online_count;
        S.lastId = S.msgs.reduce(function (a, m) { return Math.max(a, m.id); }, 0);
        renderMessages({ scroll: 'bottom' }); updateHeader(); renderTyping();
        markRead(); pollLoop(id, token);
        if (!IS_TOUCH) $('msgInput').focus();
      }).catch(function (e) {
        if (token !== S.token) return;
        $('messages').replaceChildren(el('div', { class: 'list-empty', text: 'Could not load messages: ' + e.message }));
      });
    });
  }

  function readAIHistory() {
    try {
      var stored = JSON.parse(localStorage.getItem('mr-chat-ai-' + ME) || '[]');
      if (!Array.isArray(stored)) return [];
      return stored.filter(function (message) {
        return message && (message.role === 'user' || message.role === 'assistant')
          && typeof message.content === 'string' && typeof message.ts === 'number';
      }).slice(-40).map(function (message, index) {
        return {
          id: 'ai-' + message.ts + '-' + index,
          ai: true, sender_id: message.role === 'user' ? ME : 0,
          sender_name: message.role === 'user' ? MYNAME : 'MR AI',
          type: 'text', text: message.content, ts: message.ts,
          edited: false, deleted: false, status: null, can_edit: false
        };
      });
    } catch (e) {
      toast('Could not read the saved AI conversation on this device', true);
      return [];
    }
  }

  function saveAIHistory(messages) {
    try {
      localStorage.setItem('mr-chat-ai-' + ME, JSON.stringify((messages || S.msgs).slice(-40).map(function (message) {
        return { role: message.sender_id === ME ? 'user' : 'assistant', content: message.text, ts: message.ts };
      })));
    } catch (e) {
      toast('Could not save the AI conversation on this device', true);
    }
  }

  function openAI() {
    stopPoll();
    S.curId = -1;
    S.cur = { id: -1, type: 'ai', name: 'MR AI', avatar: '/static/img/mrlogo.png' };
    S.aiMode = true; S.aiSending = false; S.aiMessages = readAIHistory(); S.msgs = S.aiMessages;
    S.temps = []; S.reply = null; S.editing = null; S.infoOpen = false;
    S.typing = []; S.peer = null; S.onlineCount = 0;
    S.selected.clear(); S.selectionMode = false;
    clearFile(); $('msgInput').value = ''; autogrow(); $('emojiPanel').classList.add('hidden');
    $('fileBtn').classList.add('hidden');
    $('infoBtn').classList.add('hidden');
    $('msgInput').maxLength = 4000; $('msgInput').placeholder = 'Message MR AI...';
    $('infoPanel').classList.add('hidden');
    app.classList.add('chat-open');
    $('chatView').classList.remove('hidden'); $('emptyState').classList.add('hidden');
    if (location.hash) history.replaceState({ ai: true }, '', '#ai');
    else history.pushState({ ai: true }, '', '#ai');
    $('messages').replaceChildren();
    $('typingRow').classList.add('hidden');
    updateHeader(); renderList(); renderBars(); renderSelectionToolbar();
    if (S.msgs.length) renderMessages({ scroll: 'bottom' });
    else $('messages').append(el('div', { class: 'ai-welcome' },
      el('div', { class: 'ai-avatar ai-welcome-icon', text: '\u2726', 'aria-hidden': 'true' }),
      el('strong', { text: 'Ask MR AI anything' }),
      el('span', { text: 'Get help, ideas, explanations, and more.' }),
      el('small', { text: 'Powered by Groq \u00B7 AI can make mistakes' })));
    if (!IS_TOUCH) $('msgInput').focus();
  }

  function updateHeader() {
    var c = S.cur;
    if (!c) return;
    $('chName').textContent = c.name || 'Chat';
    var av = $('chAvatar'); if (av.getAttribute('src') !== c.avatar) av.src = c.avatar || DEFAULT_AVATAR;
    if (c.type === 'ai') {
      $('chStatus').textContent = 'Powered by Groq';
      return;
    }
    var st = '';
    if (S.typing.length) st = S.typing.join(', ') + ' is typing...';
    else if (c.type === 'private') {
      var p = S.peer || { online: c.online, last_seen: c.last_seen };
      st = p.online ? 'online' : UI.lastSeen(p.last_seen);
    } else st = c.member_count + ' members' + (S.onlineCount ? ', ' + S.onlineCount + ' online' : '');
    $('chStatus').textContent = st;
  }

  function renderTyping() {
    var row = $('typingRow');
    if (S.typing.length) { row.textContent = S.typing.join(', ') + ' is typing...'; row.classList.remove('hidden'); }
    else row.classList.add('hidden');
  }

  /* ------------------------------------------------------------------ long polling */
  function checkIds() {
    return S.msgs.slice(-60).map(function (m) { return m.id; });
  }

  function pollLoop(chatId, token) {
    (function next() {
      if (token !== S.token) return;
      var ctrl = new AbortController(); S.ctrl = ctrl;
      var q = new URLSearchParams({ chat_id: chatId, last_message_id: S.lastId, sig: S.sig, check: checkIds().join(',') });
      api('/api/fetch_messages/?' + q.toString(), { signal: ctrl.signal }).then(function (d) {
        if (token !== S.token) return;
        applyPoll(d);
        setTimeout(next, 400);
      }).catch(function (e) {
        if (token !== S.token || e.name === 'AbortError') return;
        if (/not a member/i.test(e.message)) { toast('You are no longer in this chat', true); closeChat(); loadChats(); return; }
        setTimeout(next, 3000);
      });
    })();
  }

  function applyPoll(d) {
    var changed = false, incoming = false, atBottom = nearBottom();
    d.messages.forEach(function (m) {
      if (!S.msgs.some(function (x) { return x.id === m.id; })) {
        S.msgs.push(m); changed = true;
        if (m.sender_id !== ME) incoming = true;
      }
      S.lastId = Math.max(S.lastId, m.id);
    });
    S.msgs.sort(function (a, b) { return a.id - b.id; });
    d.updates.forEach(function (u) {
      var m = S.msgs.filter(function (x) { return x.id === u.id; })[0];
      if (!m) return;
      if (m.text !== u.text || m.edited !== u.edited || m.deleted !== u.deleted || m.status !== u.status || m.can_edit !== u.can_edit) {
        m.text = u.text; m.edited = u.edited; m.deleted = u.deleted; m.status = u.status; m.can_edit = u.can_edit;
        if (u.deleted) { m.file_url = null; m.reply = null; }
        changed = true;
      }
    });
    S.sig = d.sig; S.typing = d.typing; S.peer = d.peer; S.onlineCount = d.online_count;
    if (changed) renderMessages({ scroll: atBottom ? 'bottom' : 'keep' });
    updateHeader(); renderTyping();
    if (S.typing.length && atBottom) scrollBottom();
    if (incoming) {
      if (!document.hidden) markRead(); else UI.beep();
      loadChats();
    }
  }

  function markRead() {
    if (!S.curId || S.aiMode || S.markBusy || document.hidden) return;
    S.markBusy = true;
    var id = S.curId;
    api('/api/mark_read/', { body: { chat_id: id } }).then(function () {
      var c = S.chats.filter(function (x) { return x.id === id; })[0];
      if (c) c.unread = 0;
      renderList();
    }).catch(function () {}).then(function () { S.markBusy = false; });
  }

  /* ------------------------------------------------------------------ messages rendering */
  function nearBottom() {
    var b = $('messages');
    return b.scrollHeight - b.scrollTop - b.clientHeight < 140;
  }
  function scrollBottom() { var b = $('messages'); b.scrollTop = b.scrollHeight; }

  function renderMessages(opt) {
    opt = opt || {};
    var box = $('messages');
    var prevH = box.scrollHeight, prevTop = box.scrollTop;
    var frag = document.createDocumentFragment();
    var all = S.msgs.concat(S.temps);
    if (S.hasMore) frag.append(el('div', { class: 'load-more', text: 'Scroll up for older messages' }));
    if (!all.length) frag.append(el('div', {
      class: 'list-empty',
      text: S.aiMode ? 'Start a conversation with MR AI.' : 'No messages yet. Say hello! \uD83D\uDC4B'
    }));
    var prev = null, lastDay = '';
    all.forEach(function (m) {
      var day = new Date(m.ts * 1000).toDateString();
      if (day !== lastDay) {
        frag.append(el('div', { class: 'date-sep' }, el('span', { text: UI.dayLabel(m.ts) })));
        lastDay = day; prev = null;
      }
      frag.append(msgRow(m, !prev || prev.sender_id !== m.sender_id));
      prev = m;
    });
    box.replaceChildren(frag);
    if (opt.scroll === 'bottom') { scrollBottom(); S.stickUntil = Date.now() + 2500; }
    else if (opt.scroll === 'prepend') box.scrollTop = box.scrollHeight - prevH + prevTop;
    else box.scrollTop = prevTop;
    renderSelectionToolbar();
  }

  function tickEl(m) {
    if (m.temp) return el('span', { class: 'tick pending', text: '\uD83D\uDD53' });
    if (m.status === 'read') return el('span', { class: 'tick read', text: '\u2713\u2713' });
    if (m.status === 'delivered') return el('span', { class: 'tick', text: '\u2713\u2713' });
    return el('span', { class: 'tick', text: '\u2713' });
  }

  function msgRow(m, first) {
    var mine = m.sender_id === ME;
    var bubble = el('div', { class: 'bubble' });
    if (!mine && m.ai) bubble.append(el('div', { class: 'sender', text: 'MR AI' }));
    else if (!mine && S.cur && S.cur.type === 'group' && first) bubble.append(el('div', { class: 'sender', text: m.sender_name }));
    if (m.deleted) {
      bubble.append(el('div', { class: 'mtext deleted', text: mine ? '\uD83D\uDEAB You deleted this message' : '\uD83D\uDEAB This message was deleted' }));
    } else {
      if (m.reply) {
        bubble.append(el('div', { class: 'quote', onclick: function () { jumpTo(m.reply.id); } },
          el('b', { text: m.reply.sender }),
          el('span', { text: (m.reply.type === 'image' ? '\uD83D\uDCF7 ' : m.reply.type === 'document' ? '\uD83D\uDCC4 ' : '') + (m.reply.text || (m.reply.type === 'image' ? 'Photo' : 'Document')) })));
      }
      if (m.type === 'image' && m.file_url) {
        bubble.append(el('img', {
          class: 'msg-img', src: m.file_url, alt: m.file_name || 'image',
          onclick: function () { UI.openLightbox(m.file_url); },
          onload: function () { if (Date.now() < S.stickUntil) scrollBottom(); }
        }));
      }
      if (m.type === 'document' && m.file_url) {
        var ext = (m.file_name || '').split('.').pop().slice(0, 4);
        bubble.append(el('a', { class: 'doc-card', href: m.temp ? '#' : m.file_url, download: m.file_name || true, target: '_blank', rel: 'noopener' },
          el('div', { class: 'doc-ico', text: ext }),
          el('div', { class: 'doc-info' }, el('b', { text: m.file_name || 'Document' }), el('small', { text: UI.fmtSize(m.file_size || 0) })),
          el('span', { class: 'doc-dl', text: '\u2B07' })));
      }
      if (m.text) bubble.append(el('div', { class: 'mtext', text: m.text }));
    }
    bubble.append(el('span', { class: 'meta' }, m.edited && !m.deleted ? 'edited' : null, UI.fmtTime(m.ts), mine && !m.deleted ? tickEl(m) : null));
    if (!m.temp && !m.ai) {
      bubble.append(el('button', { class: 'msg-menu-btn', 'aria-label': 'Message options', text: '\u25BE', onclick: function (e) { e.stopPropagation(); showCtx(m, e.currentTarget); } }));
    }
    var selected = !m.temp && S.selected.has(Number(m.id));
    var row = el('div', {
      class: 'msg-row ' + (mine ? 'out' : 'in') + (m.ai ? ' ai-message' : '') + (first ? ' first gap' : '') + (selected ? ' selected' : ''),
      dataset: { id: m.id }
    }, bubble);
    var suppressClick = false;
    row.addEventListener('click', function (e) {
      if (suppressClick) {
        suppressClick = false;
        e.preventDefault();
        e.stopImmediatePropagation();
      } else if (S.selectionMode && !m.temp) {
        e.preventDefault();
        e.stopImmediatePropagation();
        toggleSelectedMessage(m.id);
      }
    }, true);
    if (!m.deleted && !m.temp && !m.ai) {
      var swipeStart = null;
      function resetSwipe() {
        swipeStart = null;
        row.classList.remove('reply-swiping');
        row.style.removeProperty('transform');
      }
      row.addEventListener('pointerdown', function (e) {
        if (S.selectionMode || e.pointerType === 'mouse' || e.target.closest('button,a')) return;
        swipeStart = { x: e.clientX, y: e.clientY };
      }, { passive: true });
      row.addEventListener('pointermove', function (e) {
        if (!swipeStart) return;
        var dx = e.clientX - swipeStart.x, dy = e.clientY - swipeStart.y;
        if (dx > 8 && Math.abs(dx) > Math.abs(dy)) {
          row.classList.add('reply-swiping');
          row.style.transform = 'translateX(' + Math.min(dx * 0.3, 42) + 'px)';
        }
      }, { passive: true });
      row.addEventListener('pointerup', function (e) {
        if (!swipeStart) return;
        var dx = e.clientX - swipeStart.x, dy = e.clientY - swipeStart.y;
        resetSwipe();
        if (dx >= 58 && dx > Math.abs(dy) * 1.3 && !S.selectionMode) {
          suppressClick = true;
          setTimeout(function () { suppressClick = false; }, 400);
          startReply(m);
        }
      });
      row.addEventListener('pointercancel', resetSwipe);
    }
    return row;
  }

  function jumpTo(id) {
    var row = $('messages').querySelector('.msg-row[data-id="' + id + '"]');
    if (!row) { toast('Original message is not loaded yet - scroll up to load older messages'); return; }
    row.scrollIntoView({ block: 'center', behavior: 'smooth' });
    row.classList.add('flash'); setTimeout(function () { row.classList.remove('flash'); }, 1400);
  }

  /* older messages (infinite scroll) */
  $('messages').addEventListener('scroll', function () {
    if (this.scrollTop < 70 && S.hasMore && !S.loadingOld && S.msgs.length) loadOlder();
  });
  function loadOlder() {
    S.loadingOld = true;
    var id = S.curId, token = S.token, oldest = S.msgs[0].id;
    api('/api/fetch_messages/?chat_id=' + id + '&before_id=' + oldest).then(function (d) {
      if (token !== S.token) return;
      var have = {}; S.msgs.forEach(function (m) { have[m.id] = 1; });
      S.msgs = d.messages.filter(function (m) { return !have[m.id]; }).concat(S.msgs);
      S.hasMore = d.has_more;
      renderMessages({ scroll: 'prepend' });
    }).catch(function (e) { toast(e.message, true); }).then(function () { S.loadingOld = false; });
  }

  /* ------------------------------------------------------------------ context menu: share / reply / edit / copy / delete */
  var ctx = $('ctxMenu');
  function hideCtx() { ctx.classList.add('hidden'); }
  document.addEventListener('click', hideCtx);
  window.addEventListener('resize', hideCtx);
  $('messages').addEventListener('scroll', hideCtx);

  function showCtx(m, anchor) {
    ctx.replaceChildren();
    function item(label, fn, danger) {
      ctx.append(el('button', { class: danger ? 'danger' : '', text: label, onclick: function (e) { e.stopPropagation(); hideCtx(); fn(); } }));
    }
    item('Select', function () { startSelection(m); });
    if (!m.deleted) {
      item('Share', function () { shareMessage(m); });
      item('Reply', function () { startReply(m); });
      if (m.can_edit) item('Edit', function () { startEdit(m); });
      if (m.text) item('Copy text', function () { if (navigator.clipboard) navigator.clipboard.writeText(m.text).then(function () { toast('Copied'); }); });
    }
    item('Delete', function () { askDelete(m); }, true);
    ctx.classList.remove('hidden');
    var r = anchor.getBoundingClientRect();
    var w = ctx.offsetWidth, h = ctx.offsetHeight;
    var left = Math.min(Math.max(8, r.right - w), window.innerWidth - w - 8);
    var top = r.bottom + 4; if (top + h > window.innerHeight - 8) top = Math.max(8, r.top - h - 4);
    ctx.style.left = left + 'px'; ctx.style.top = top + 'px';
  }

  function shareMessage(m) {
    if (m.deleted || m.temp) return;
    var destinations = S.chats.filter(function (chat) { return chat.id !== m.chat_id; });
    if (!destinations.length) { toast('No other chats to share to', true); return; }

    var selected = new Set(), dlg, sending = false;
    var search = el('input', { class: 'share-search', type: 'search', placeholder: 'Search chats', 'aria-label': 'Search chats' });
    var list = el('div', { class: 'share-chat-list' });
    var count = el('div', { class: 'share-count', text: '0 selected' });
    var submit = el('button', { class: 'btn primary', type: 'button', text: 'Share', onclick: function () {
      if (sending || !selected.size) return;
      sending = true;
      submit.disabled = true;
      var body = new URLSearchParams();
      body.set('message_id', m.id);
      selected.forEach(function (chatId) { body.append('chat_ids[]', chatId); });
      api('/api/share_message/', { body: body }).then(function (result) {
        dlg.close();
        toast('Shared to ' + result.count + (result.count === 1 ? ' chat' : ' chats'));
        loadChats();
      }).catch(function (e) {
        sending = false;
        submit.disabled = false;
        toast(e.message, true);
      });
    } });
    submit.disabled = true;

    function renderDestinations() {
      var query = search.value.trim().toLowerCase();
      var visible = destinations.filter(function (chat) {
        return (chat.name || 'Chat').toLowerCase().indexOf(query) !== -1;
      });
      list.replaceChildren();
      if (!visible.length) {
        list.append(el('div', { class: 'share-empty', text: 'No matching chats' }));
        return;
      }
      visible.forEach(function (chat) {
        var checkbox = el('input', { type: 'checkbox', 'aria-label': 'Share to ' + (chat.name || 'Chat') });
        checkbox.checked = selected.has(chat.id);
        checkbox.addEventListener('change', function () {
          if (checkbox.checked && !selected.has(chat.id) && selected.size >= 10) {
            checkbox.checked = false;
            toast('Choose up to 10 chats', true);
            return;
          }
          if (checkbox.checked) selected.add(chat.id);
          else selected.delete(chat.id);
          count.textContent = selected.size + ' selected';
          submit.disabled = selected.size === 0 || sending;
        });
        list.append(el('label', { class: 'share-chat-option' }, checkbox,
          avatarEl(chat.avatar, chat.type === 'private' && chat.online, 'sm'),
          el('span', { class: 'share-chat-name', text: chat.name || 'Chat' }),
          chat.type === 'group' ? el('small', { class: 'share-chat-type', text: 'Group' }) : null));
      });
    }

    search.addEventListener('input', renderDestinations);
    renderDestinations();
    dlg = UI.modal({
      title: 'Share message',
      body: el('div', {}, search, count, list),
      footer: [
        el('button', { class: 'btn', type: 'button', text: 'Cancel', onclick: function () { dlg.close(); } }),
        submit
      ]
    });
  }

  function renderSelectionToolbar() {
    var bar = $('selectionToolbar');
    var active = S.selectionMode && S.selected.size > 0;
    $('headerClick').classList.toggle('hidden', active);
    $('infoBtn').classList.toggle('hidden', active || S.aiMode);
    bar.classList.toggle('hidden', !active);
    if (!active) { bar.replaceChildren(); return; }
    var total = S.msgs.filter(function (m) { return !m.temp; }).length;
    var allSelected = total > 0 && S.selected.size === total;
    bar.replaceChildren(
      el('button', { class: 'selection-close', type: 'button', text: '\u2715', 'aria-label': 'Cancel selection', onclick: clearSelection }),
      el('span', { class: 'selection-count', text: S.selected.size + ' selected' }),
      el('button', { class: 'selection-all', type: 'button', text: allSelected ? 'Clear' : 'All', 'aria-label': allSelected ? 'Clear selection' : 'Select all loaded messages', onclick: selectAllLoaded }),
      el('button', { class: 'selection-delete', type: 'button', text: 'Delete', onclick: askDeleteSelected })
    );
  }

  function clearSelection() {
    S.selected.clear();
    S.selectionMode = false;
    renderMessages({ scroll: 'keep' });
  }

  function startSelection(m) {
    if (m.temp) return;
    S.selectionMode = true;
    S.selected.clear();
    S.selected.add(Number(m.id));
    renderMessages({ scroll: 'keep' });
  }

  function toggleSelectedMessage(id) {
    id = Number(id);
    if (S.selected.has(id)) S.selected.delete(id);
    else if (S.selected.size < 200) S.selected.add(id);
    else { toast('Select up to 200 messages at a time', true); return; }
    if (!S.selected.size) S.selectionMode = false;
    renderMessages({ scroll: 'keep' });
  }

  function selectAllLoaded() {
    var messages = S.msgs.filter(function (m) { return !m.temp; });
    if (messages.length > 200) { toast('Select up to 200 messages at a time', true); return; }
    if (S.selected.size === messages.length) {
      S.selected.clear();
      S.selectionMode = false;
    } else {
      S.selectionMode = true;
      S.selected.clear();
      messages.forEach(function (m) { S.selected.add(Number(m.id)); });
    }
    renderMessages({ scroll: 'keep' });
  }

  function askDeleteSelected() {
    var ids = Array.from(S.selected);
    var selected = S.msgs.filter(function (m) { return S.selected.has(Number(m.id)); });
    if (!ids.length || selected.length !== ids.length) return;
    var canDeleteAll = selected.every(function (m) { return m.sender_id === ME && !m.deleted; });
    var dlg;
    function run(mode) {
      dlg.close();
      var body = new URLSearchParams();
      ids.forEach(function (id) { body.append('message_ids[]', id); });
      body.set('mode', mode);
      api('/api/delete_messages/', { body: body }).then(function () {
        if (mode === 'all') {
          selected.forEach(function (m) {
            m.deleted = true; m.text = null; m.file_url = null; m.reply = null;
          });
        } else {
          var remove = new Set(ids);
          S.msgs = S.msgs.filter(function (m) { return !remove.has(Number(m.id)); });
        }
        S.selected.clear(); S.selectionMode = false;
        renderMessages({ scroll: 'keep' }); loadChats();
      }).catch(function (e) { toast(e.message, true); });
    }
    var footer = [
      el('button', { class: 'btn', text: 'Cancel', onclick: function () { dlg.close(); } }),
      el('button', { class: 'btn danger', text: 'Delete for me', onclick: function () { run('me'); } })
    ];
    if (canDeleteAll) footer.push(el('button', { class: 'btn danger', text: 'Delete for everyone', onclick: function () { run('all'); } }));
    dlg = UI.modal({
      title: 'Delete ' + ids.length + ' message' + (ids.length === 1 ? '' : 's') + '?',
      body: el('p', { text: 'Choose how you want to delete the selected messages.', style: 'margin:0' }),
      footer: footer
    });
  }

  function startReply(m) {
    if (S.selectionMode) return;
    S.editing = null; S.reply = { id: m.id, sender: m.sender_id === ME ? 'You' : m.sender_name, type: m.type, text: m.text || '' };
    renderBars(); $('msgInput').focus();
  }
  function startEdit(m) {
    S.reply = null; S.editing = m; $('msgInput').value = m.text || ''; autogrow(); renderBars(); $('msgInput').focus();
  }

  function askDelete(m) {
    var mine = m.sender_id === ME && !m.deleted;
    var dlg;
    function run(mode) {
      dlg.close();
      api('/api/delete_message/', { body: { message_id: m.id, mode: mode } }).then(function () {
        if (mode === 'all') { m.deleted = true; m.text = null; m.file_url = null; m.reply = null; }
        else S.msgs = S.msgs.filter(function (x) { return x.id !== m.id; });
        renderMessages({ scroll: 'keep' }); loadChats();
      }).catch(function (e) { toast(e.message, true); });
    }
    var foot = [el('button', { class: 'btn', text: 'Cancel', onclick: function () { dlg.close(); } }),
      el('button', { class: 'btn danger', text: 'Delete for me', onclick: function () { run('me'); } })];
    if (mine) foot.push(el('button', { class: 'btn danger', text: 'Delete for everyone', onclick: function () { run('all'); } }));
    dlg = UI.modal({ title: 'Delete message?', body: el('p', { text: 'Choose how you want to delete this message.', style: 'margin:0' }), footer: foot });
  }

  /* ------------------------------------------------------------------ compose bars (reply / edit / file) */
  function renderBars() {
    var rb = $('replyBar');
    if (S.editing) {
      rb.replaceChildren(el('div', { class: 'cb-body' }, el('b', { text: 'Editing message' }), el('span', { text: S.editing.text || '' })),
        el('button', { class: 'icon-btn', 'aria-label': 'Cancel edit', text: '\u2715', onclick: cancelCompose }));
      rb.classList.remove('hidden');
    } else if (S.reply) {
      rb.replaceChildren(el('div', { class: 'cb-body' }, el('b', { text: 'Replying to ' + S.reply.sender }),
        el('span', { text: (S.reply.type === 'image' ? '\uD83D\uDCF7 ' : S.reply.type === 'document' ? '\uD83D\uDCC4 ' : '') + (S.reply.text || (S.reply.type === 'image' ? 'Photo' : 'Document')) })),
        el('button', { class: 'icon-btn', 'aria-label': 'Cancel reply', text: '\u2715', onclick: cancelCompose }));
      rb.classList.remove('hidden');
    } else { rb.classList.add('hidden'); rb.replaceChildren(); }

    var fp = $('filePreview');
    if (S.files.length) {
      var list = el('div', { class: 'attachment-list' });
      S.files.forEach(function (file, index) {
        var ext = (file.f.name.split('.').pop() || '').slice(0, 4).toUpperCase();
        var preview = file.kind === 'image'
          ? el('img', { src: file.preview, alt: '' })
          : el('div', { class: 'doc-ico', text: ext });
        list.append(el('div', { class: 'attachment-item' }, preview,
          el('div', { class: 'attachment-info' },
            el('b', { text: file.f.name }),
            el('small', { text: UI.fmtSize(file.f.size) })),
          el('button', {
            class: 'attachment-remove',
            type: 'button',
            'aria-label': 'Remove ' + file.f.name,
            text: '\u2715',
            onclick: function () { removeFile(index); }
          })));
      });
      fp.replaceChildren(
        el('div', { class: 'attachment-header' },
          el('span', { text: S.files.length + ' file' + (S.files.length === 1 ? '' : 's') + ' selected' }),
          el('button', { type: 'button', class: 'attachment-clear', text: 'Remove all', onclick: clearFile })),
        list,
        S.files.length > 1 ? el('small', { class: 'attachment-note', text: 'Caption and reply apply to the first file.' }) : null
      );
      fp.classList.remove('hidden');
    } else { fp.classList.add('hidden'); fp.replaceChildren(); }
  }
  function cancelCompose() {
    if (S.editing) { $('msgInput').value = ''; autogrow(); }
    S.editing = null; S.reply = null; renderBars();
  }
  function clearFile() {
    S.files.forEach(function (file) {
      if (file.preview && !file.keep) URL.revokeObjectURL(file.preview);
    });
    S.files = []; $('fileInput').value = '';
    if (S.curId) renderBars();
  }
  function removeFile(index) {
    var file = S.files.splice(index, 1)[0];
    if (file && file.preview && !file.keep) URL.revokeObjectURL(file.preview);
    renderBars();
  }

  $('fileBtn').addEventListener('click', function () { $('fileInput').click(); });
  $('fileInput').addEventListener('change', function () {
    var picked = Array.prototype.slice.call(this.files || []);
    this.value = '';
    if (!picked.length) return;

    var available = Math.max(0, 10 - S.files.length);
    if (picked.length > available) {
      toast('You can attach up to 10 files at a time; extra files were skipped.', true);
      picked = picked.slice(0, available);
    }
    var accepted = [], rejected = [];
    picked.forEach(function (f) {
      var ext = (f.name.split('.').pop() || '').toLowerCase();
      var kind = IMG_EXT.indexOf(ext) !== -1 ? 'image' : (DOC_EXT.indexOf(ext) !== -1 ? 'document' : null);
      if (!kind) { rejected.push(f.name + ': file type not allowed'); return; }
      if (kind === 'image' && f.size > 5 * 1024 * 1024) { rejected.push(f.name + ': image exceeds 5 MB'); return; }
      if (kind === 'document' && f.size > 20 * 1024 * 1024) { rejected.push(f.name + ': document exceeds 20 MB'); return; }
      accepted.push({ f: f, kind: kind, preview: URL.createObjectURL(f) });
    });
    if (rejected.length) toast(rejected.slice(0, 2).join('; ') + (rejected.length > 2 ? '; more files skipped' : ''), true);
    if (!accepted.length) return;
    S.editing = null;
    S.files = S.files.concat(accepted);
    renderBars(); $('msgInput').focus();
  });

  /* ------------------------------------------------------------------ sending */
  function send() {
    var input = $('msgInput');
    var text = input.value.trim();
    var chatId = S.curId;
    if (!chatId || S.sendingAttachments) return;
    if (S.aiMode) {
      if (text) sendAIMessage(text, input);
      return;
    }
    if (S.editing) return doEdit(text);
    if (!text && !S.files.length) return;
    var reply = S.reply;
    if (S.files.length) {
      var files = S.files.slice();
      files.forEach(function (file) { file.keep = true; });
      input.value = ''; autogrow(); S.reply = null; S.files = [];
      S.sendingAttachments = true;
      $('sendBtn').disabled = true;
      $('fileBtn').disabled = true;
      $('fileInput').value = '';
      renderBars();
      sendNextAttachment(files, 0, text, reply, chatId, input);
      return;
    }

    var temp = {
      id: 't' + (++S.tmpSeq), temp: true, chat_id: chatId, sender_id: ME, sender_name: MYNAME,
      type: 'text', text: text, file_url: null, file_name: null, file_size: null,
      reply: reply ? { id: reply.id, sender: reply.sender, type: reply.type, text: reply.text } : null,
      edited: false, deleted: false, ts: Date.now() / 1000, status: 'pending', can_edit: false
    };
    S.temps.push(temp);
    input.value = ''; autogrow(); S.reply = null;
    renderBars(); renderMessages({ scroll: 'bottom' });

    api('/api/send_message/', { body: { chat_id: chatId, message: text, reply_to_id: reply ? reply.id : 0 } }).then(function (d) {
      S.temps = S.temps.filter(function (t) { return t !== temp; });
      if (S.curId === chatId && d.message) {
        if (!S.msgs.some(function (x) { return x.id === d.message.id; })) S.msgs.push(d.message);
        S.msgs.sort(function (a, b) { return a.id - b.id; });
        renderMessages({ scroll: 'bottom' });
      }
      loadChats();
    }).catch(function (e) {
      S.temps = S.temps.filter(function (t) { return t !== temp; });
      toast(e.message, true);
      if (S.curId === chatId) {
        if (!input.value) { input.value = text; autogrow(); }
        if (!S.reply) S.reply = reply;
        renderBars(); renderMessages({ scroll: 'keep' });
      }
    });
  }

  function sendAIMessage(text, input) {
    if (S.aiSending) return;
    var conversation = S.msgs;
    var userMessage = {
      id: 'ai-' + Date.now() + '-' + (++S.tmpSeq), ai: true, sender_id: ME, sender_name: MYNAME,
      type: 'text', text: text, ts: Date.now() / 1000, edited: false, deleted: false, status: null, can_edit: false
    };
    conversation.push(userMessage);
    S.aiMessages = conversation;
    saveAIHistory(conversation);
    input.value = ''; autogrow(); S.aiSending = true; $('sendBtn').disabled = true;
    if (S.aiMode && S.msgs === conversation) {
      renderMessages({ scroll: 'bottom' });
      $('typingRow').textContent = 'MR AI is thinking...';
      $('typingRow').classList.remove('hidden');
    }
    var history = conversation.slice(0, -1).slice(-12).map(function (message) {
      return { role: message.sender_id === ME ? 'user' : 'assistant', content: message.text };
    });
    api('/api/ai_chat/', { body: { message: text, history: JSON.stringify(history) } }).then(function (result) {
      conversation.push({
        id: 'ai-' + Date.now() + '-' + (++S.tmpSeq), ai: true, sender_id: 0, sender_name: 'MR AI',
        type: 'text', text: result.reply, ts: Date.now() / 1000, edited: false, deleted: false, status: null, can_edit: false
      });
      saveAIHistory(conversation);
      if (S.aiMode && S.msgs === conversation) {
        S.aiSending = false; $('sendBtn').disabled = false;
        $('typingRow').classList.add('hidden');
        renderMessages({ scroll: 'bottom' }); renderList();
      }
    }).catch(function (e) {
      var index = conversation.indexOf(userMessage);
      if (index !== -1) conversation.splice(index, 1);
      saveAIHistory(conversation);
      if (S.aiMode && S.msgs === conversation) {
        S.aiSending = false; $('sendBtn').disabled = false;
        $('typingRow').classList.add('hidden');
        if (!input.value) { input.value = text; autogrow(); }
        renderMessages({ scroll: 'keep' });
      }
      toast(e.message, true);
    });
  }

  function sendNextAttachment(files, index, text, reply, chatId, input) {
    if (index >= files.length) {
      S.sendingAttachments = false;
      $('sendBtn').disabled = false;
      $('fileBtn').disabled = false;
      loadChats();
      return;
    }

    var file = files[index], first = index === 0;
    var caption = first ? text : '';
    var fileReply = first ? reply : null;
    var temp = {
      id: 't' + (++S.tmpSeq), temp: true, chat_id: chatId, sender_id: ME, sender_name: MYNAME,
      type: file.kind, text: caption || null, file_url: file.preview || null,
      file_name: file.f.name, file_size: file.f.size,
      reply: fileReply ? { id: fileReply.id, sender: fileReply.sender, type: fileReply.type, text: fileReply.text } : null,
      edited: false, deleted: false, ts: Date.now() / 1000, status: 'pending', can_edit: false
    };
    if (S.curId === chatId) {
      S.temps.push(temp);
      renderMessages({ scroll: 'bottom' });
    }

    var form = new FormData();
    form.append('chat_id', chatId);
    form.append('file', file.f);
    api('/api/upload_file/', { body: form }).then(function (uploaded) {
      return api('/api/send_message/', {
        body: {
          chat_id: chatId,
          message: caption,
          reply_to_id: fileReply ? fileReply.id : 0,
          upload_token: uploaded.token
        }
      });
    }).then(function (result) {
      S.temps = S.temps.filter(function (message) { return message !== temp; });
      if (file.preview) URL.revokeObjectURL(file.preview);
      file.keep = false;
      if (S.curId === chatId && result.message) {
        if (!S.msgs.some(function (message) { return message.id === result.message.id; })) S.msgs.push(result.message);
        S.msgs.sort(function (a, b) { return a.id - b.id; });
        renderMessages({ scroll: 'bottom' });
      }
      loadChats();
      sendNextAttachment(files, index + 1, text, reply, chatId, input);
    }, function (error) {
      S.temps = S.temps.filter(function (message) { return message !== temp; });
      if (S.curId === chatId) {
        var retryFiles = files.slice(index);
        retryFiles.forEach(function (pending) { pending.keep = false; });
        S.files = retryFiles.concat(S.files);
        if (first) {
          if (!input.value) { input.value = text; autogrow(); }
          if (!S.reply) S.reply = reply;
        }
        renderBars(); renderMessages({ scroll: 'keep' });
      } else {
        files.slice(index).forEach(function (pending) {
          if (pending.preview) URL.revokeObjectURL(pending.preview);
        });
      }
      S.sendingAttachments = false;
      $('sendBtn').disabled = false;
      $('fileBtn').disabled = false;
      toast('Could not send ' + file.f.name + ': ' + error.message, true);
    });
  }

  function doEdit(text) {
    var m = S.editing;
    if (!text) { toast('Message cannot be empty', true); return; }
    if (text === m.text) { cancelCompose(); return; }
    api('/api/edit_message/', { body: { message_id: m.id, message: text } }).then(function () {
      m.text = text; m.edited = true;
      S.editing = null; $('msgInput').value = ''; autogrow(); renderBars();
      renderMessages({ scroll: 'keep' }); loadChats();
    }).catch(function (e) { toast(e.message, true); });
  }

  var msgInput = $('msgInput');
  function autogrow() { msgInput.style.height = 'auto'; msgInput.style.height = Math.min(msgInput.scrollHeight, 140) + 'px'; }
  msgInput.addEventListener('input', function () {
    autogrow();
    if (S.curId && msgInput.value.trim() && !S.editing && Date.now() - S.typingAt > 2000) {
      S.typingAt = Date.now();
      api('/api/typing/', { body: { chat_id: S.curId } }).catch(function () {});
    }
  });
  msgInput.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !IS_TOUCH) { e.preventDefault(); send(); }
    if (e.key === 'Escape') cancelCompose();
  });
  $('sendBtn').addEventListener('click', send);

  /* emoji picker */
  (function () {
    var panel = $('emojiPanel');
    UI.emojis.forEach(function (e) {
      panel.append(el('button', { type: 'button', text: e, onclick: function () {
        var s = msgInput.selectionStart, en = msgInput.selectionEnd, v = msgInput.value;
        msgInput.value = v.slice(0, s) + e + v.slice(en);
        msgInput.selectionStart = msgInput.selectionEnd = s + e.length;
        msgInput.focus(); autogrow();
      } }));
    });
    $('emojiBtn').addEventListener('click', function () { panel.classList.toggle('hidden'); });
  })();

  /* ------------------------------------------------------------------ new chat / group modal */
  function userSearch(o) {
    var selected = o.selected || new Map(), exclude = o.exclude || {};
    var input = el('input', { class: 'field', placeholder: 'Search by name or username', autocomplete: 'off' });
    var list = el('div', { class: 'pick-list' });
    function draw(users, msg) {
      list.replaceChildren();
      users = (users || []).filter(function (u) { return !exclude[u.id]; });
      if (msg || !users.length) { list.append(el('div', { class: 'list-empty', text: msg || 'No users found' })); return; }
      users.forEach(function (u) {
        var row = el('div', { class: 'user-item' + (selected.has(u.id) ? ' sel' : ''), onclick: function () {
          if (o.multi) {
            if (selected.has(u.id)) selected.delete(u.id); else selected.set(u.id, u);
            row.classList.toggle('sel'); if (o.onChange) o.onChange();
          } else o.onPick(u);
        } }, avatarEl(u.avatar, u.online, 'sm'),
          el('div', { class: 'ci-body' }, el('div', { class: 'ci-name', text: u.full_name }),
            el('div', { class: 'ci-last', text: '@' + u.username + (u.about ? ' \u00B7 ' + u.about : '') })));
        list.append(row);
      });
    }
    var seq = 0;
    input.addEventListener('input', UI.debounce(function () {
      var q = input.value.trim();
      if (!q) { draw([], 'Type a name or username to search'); return; }
      var my = ++seq;
      api('/api/search_users/?q=' + encodeURIComponent(q)).then(function (d) { if (my === seq) draw(d.users); })
        .catch(function (e) { draw([], e.message); });
    }, 250));
    draw([], 'Type a name or username to search');
    return { node: el('div', null, input, list), input: input };
  }

  function openNewChat() {
    var dlg;
    var tab1 = el('button', { class: 'on', text: 'New chat' }), tab2 = el('button', { text: 'New group' });
    var p1 = userSearch({ onPick: function (u) { dlg.close(); startPrivate(u.id); } });

    var selected = new Map();
    var gName = el('input', { class: 'field', placeholder: 'Group name', maxlength: '100' });
    var gAvatar = el('input', { type: 'file', class: 'field', accept: 'image/jpeg,image/png,image/gif,image/webp' });
    var chips = el('div', { class: 'chips' });
    function drawChips() {
      chips.replaceChildren();
      selected.forEach(function (u) {
        chips.append(el('span', { class: 'chip' }, u.full_name, el('button', { type: 'button', 'aria-label': 'Remove', text: '\u00D7', onclick: function () { selected.delete(u.id); drawChips(); p2.node.replaceWith((p2 = userSearch(p2opts)).node); } })));
      });
    }
    var p2opts = { multi: true, selected: selected, onChange: drawChips };
    var p2 = userSearch(p2opts);
    var createBtn = el('button', { class: 'btn primary', text: 'Create group' });
    var panel2 = el('div', { class: 'hidden' }, gName, el('label', { style: 'font-size:13px;color:#667781' }, 'Group icon (optional)'), gAvatar,
      el('div', { style: 'margin-top:10px;font-size:13px;color:#667781', text: 'Add members' }), chips, p2.node);
    var panel1 = el('div', null, p1.node);

    function show(n) {
      tab1.classList.toggle('on', n === 1); tab2.classList.toggle('on', n === 2);
      panel1.classList.toggle('hidden', n !== 1); panel2.classList.toggle('hidden', n !== 2);
      createBtn.classList.toggle('hidden', n !== 2);
    }
    tab1.addEventListener('click', function () { show(1); });
    tab2.addEventListener('click', function () { show(2); });
    createBtn.classList.add('hidden');
    createBtn.addEventListener('click', function () {
      var name = gName.value.trim();
      if (!name) { toast('Enter a group name', true); return; }
      if (!selected.size) { toast('Select at least one member', true); return; }
      var fd = new FormData(); fd.append('type', 'group'); fd.append('name', name);
      selected.forEach(function (u) { fd.append('member_ids[]', u.id); });
      if (gAvatar.files[0]) fd.append('avatar', gAvatar.files[0]);
      createBtn.disabled = true;
      api('/api/create_group/', { body: fd }).then(function (d) {
        dlg.close(); return loadChats().then(function () { openChat(d.chat_id); });
      }).catch(function (e) { createBtn.disabled = false; toast(e.message, true); });
    });
    var body = el('div', null, el('div', { class: 'tabs' }, tab1, tab2), el('div', { style: 'padding-top:12px' }, panel1, panel2));
    dlg = UI.modal({ title: 'Start chatting', body: body, footer: [createBtn] });
    setTimeout(function () { p1.input.focus(); }, 50);
  }

  /* ------------------------------------------------------------------ info panel */
  function renderInfo() {
    var panel = $('infoPanel');
    if (!S.infoOpen || !S.cur) { panel.classList.add('hidden'); return; }
    var c = S.cur, id = c.id;
    panel.classList.remove('hidden');
    var close = el('button', { class: 'icon-btn ip-close', 'aria-label': 'Close', text: '\u2715', onclick: function () { S.infoOpen = false; renderInfo(); } });
    if (c.type === 'private') {
      var p = S.peer || { online: c.online, last_seen: c.last_seen };
      panel.replaceChildren(el('div', { class: 'ip-head' }, close, avatarEl(c.avatar, false, 'lg'), el('h3', { text: c.name }),
        el('p', { text: c.username ? '@' + c.username : '' }), el('p', { text: p.online ? 'online' : UI.lastSeen(p.last_seen) })),
        el('div', { class: 'ip-sec' }, el('h4', { text: 'About' }), el('div', { text: c.about || '' })));
      return;
    }
    api('/api/get_group_members/?chat_id=' + id).then(function (d) {
      if (!S.infoOpen || S.curId !== id) return;
      S.infoCount = d.members.length;
      var members = el('div', { class: 'ip-sec' }, el('h4', { text: d.members.length + ' members' }));
      d.members.forEach(function (u) {
        var isMe = u.id === ME;
        members.append(el('div', { class: 'member' }, avatarEl(u.avatar, u.online, 'sm'),
          el('div', { class: 'mi' }, el('b', { text: isMe ? 'You' : u.full_name }), el('small', { text: u.about || '' })),
          u.is_admin ? el('span', { class: 'tag', text: 'Admin' }) : null,
          d.me_admin && !isMe ? el('div', { style: 'display:flex;gap:4px' },
            !u.is_admin ? el('button', { class: 'mini-btn', text: 'Make admin', onclick: function () { makeAdmin(u.id); } }) : null,
            el('button', { class: 'mini-btn danger', text: 'Remove', onclick: function () { removeMember(u); } })) : null));
      });
      var actions = el('div', { class: 'ip-sec' },
        d.me_admin ? el('button', { class: 'link-btn', text: '+ Add member', onclick: function () { addMemberDialog(d.members); } }) : null,
        el('button', { class: 'link-btn danger', text: 'Leave group', onclick: leaveGroup }));
      var groupHeader = el('div', { class: 'ip-head' },
        close,
        avatarEl(c.avatar, false, 'lg'),
        el('h3', { text: d.name || c.name }),
        el('p', { text: 'Group \u00B7 ' + d.members.length + ' members' }));
      if (d.me_admin) {
        var iconInput = el('input', {
          class: 'hidden',
          type: 'file',
          accept: 'image/jpeg,image/png,image/gif,image/webp',
          'aria-label': 'Choose a new group icon'
        });
        var iconButton = el('button', {
          class: 'mini-btn group-icon-edit',
          type: 'button',
          text: 'Change group icon',
          onclick: function () { iconInput.click(); }
        });
        iconInput.addEventListener('change', function () {
          var image = iconInput.files && iconInput.files[0];
          if (!image) return;
          var form = new FormData();
          form.append('chat_id', id);
          form.append('avatar', image);
          iconButton.disabled = true;
          api('/api/update_group_avatar/', { body: form }).then(function (result) {
            c.avatar = result.avatar;
            var chat = S.chats.filter(function (item) { return item.id === id; })[0];
            if (chat) chat.avatar = result.avatar;
            updateHeader(); renderList(); renderInfo();
            toast('Group icon updated');
          }).catch(function (error) {
            toast(error.message, true);
          }).then(function () {
            iconButton.disabled = false;
            iconInput.value = '';
          });
        });
        groupHeader.append(el('div', { class: 'group-icon-controls' }, iconButton, iconInput));
      }
      panel.replaceChildren(groupHeader, members, actions);
    }).catch(function (e) { toast(e.message, true); });
  }
  function toggleInfo() { S.infoOpen = !S.infoOpen; renderInfo(); }
  function makeAdmin(uid) {
    api('/api/add_group_member/', { body: { chat_id: S.curId, user_id: uid, make_admin: 1 } }).then(renderInfo).catch(function (e) { toast(e.message, true); });
  }
  function removeMember(u) {
    UI.confirm('Remove member', 'Remove ' + u.full_name + ' from this group?', 'Remove', true).then(function (ok) {
      if (!ok) return;
      api('/api/remove_group_member/', { body: { chat_id: S.curId, user_id: u.id } }).then(function () { renderInfo(); loadChats(); })
        .catch(function (e) { toast(e.message, true); });
    });
  }
  function leaveGroup() {
    UI.confirm('Leave group', 'You will no longer see this group or its messages. Leave?', 'Leave', true).then(function (ok) {
      if (!ok) return;
      api('/api/remove_group_member/', { body: { chat_id: S.curId, user_id: ME } }).then(function () { closeChat(); loadChats(); })
        .catch(function (e) { toast(e.message, true); });
    });
  }
  function addMemberDialog(members) {
    var exclude = {}; members.forEach(function (m) { exclude[m.id] = true; });
    var dlg, chatId = S.curId;
    var s = userSearch({ exclude: exclude, onPick: function (u) {
      api('/api/add_group_member/', { body: { chat_id: chatId, user_id: u.id } }).then(function () {
        dlg.close(); toast(u.full_name + ' added'); renderInfo(); loadChats();
      }).catch(function (e) { toast(e.message, true); });
    } });
    dlg = UI.modal({ title: 'Add member', body: s.node });
    setTimeout(function () { s.input.focus(); }, 50);
  }

  /* ------------------------------------------------------------------ wiring + boot */
  $('searchInput').addEventListener('input', function () { S.search = this.value; renderList(); onSearch(); });
  $('newChatBtn').addEventListener('click', openNewChat);
  $('tabChats').addEventListener('click', function () {
    S.listMode = 'all';
    $('mobileNavChat').classList.add('active');
    $('mobileNavGroup').classList.remove('active');
    $('mobileNavChat').setAttribute('aria-pressed', 'true');
    $('mobileNavGroup').setAttribute('aria-pressed', 'false');
    renderList();
  });
  $('mobileNavChat').addEventListener('click', function () { $('tabChats').click(); });
  $('mobileNavGroup').addEventListener('click', function () {
    $('tabChats').click();
    S.listMode = 'groups';
    $('mobileNavChat').classList.remove('active');
    $('mobileNavGroup').classList.add('active');
    $('mobileNavChat').setAttribute('aria-pressed', 'false');
    $('mobileNavGroup').setAttribute('aria-pressed', 'true');
    renderList();
  });
  $('infoBtn').addEventListener('click', toggleInfo);
  $('headerClick').addEventListener('click', function () { if (!S.aiMode) toggleInfo(); });
  $('menuBtn').addEventListener('click', function (e) { e.stopPropagation(); $('menuDrop').classList.toggle('hidden'); });
  document.addEventListener('click', function () { $('menuDrop').classList.add('hidden'); });
  document.addEventListener('visibilitychange', function () { if (!document.hidden) { markRead(); loadChats(); } });
  window.addEventListener('focus', markRead);
  window.addEventListener('popstate', function () {
    if (S.curId && !/#chat=\d+/.test(location.hash)) closeChat();
  });

  function heartbeat() { api('/api/presence/', { body: { t: 1 } }).catch(function () {}); }
  heartbeat(); setInterval(heartbeat, 30000);
  setInterval(loadChats, 3000);

  S.aiMessages = readAIHistory();
  loadChats().then(function () {
    var m = /chat=(\d+)/.exec(location.hash);
    if (m) openChat(parseInt(m[1], 10));
  });
})();
