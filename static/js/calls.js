// Calls list: use the device dialer for chat contacts with a registered number.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var app = $('app'), panel = $('callsPanel');

  function setCallsTab() {
    $('tabChats').classList.remove('on');
    $('tabStatus').classList.remove('on');
    $('chatList').classList.add('hidden');
    $('userResults').classList.add('hidden');
    $('statusPanel').classList.add('hidden');
    $('callsPanel').classList.remove('hidden');
    document.querySelector('.sb-search').classList.add('hidden');
    $('mobileNavChat').classList.remove('active');
    $('mobileNavGroup').classList.remove('active');
    $('mobileNavCalls').classList.add('active');
    $('mobileNavChat').setAttribute('aria-pressed', 'false');
    $('mobileNavGroup').setAttribute('aria-pressed', 'false');
    $('mobileNavCalls').setAttribute('aria-pressed', 'true');
  }

  function renderContacts(contacts) {
    panel.replaceChildren();
    if (!contacts.length) {
      panel.appendChild(UI.el('div', {
        class: 'list-empty',
        text: 'Start a chat with someone to see them here.'
      }));
      return;
    }

    contacts.forEach(function (contact) {
      var avatar = UI.el('img', {
        class: 'avatar',
        src: contact.avatar || '/static/img/default-avatar.png',
        alt: '',
        onerror: function () { this.onerror = null; this.src = '/static/img/default-avatar.png'; }
      });
      var details = UI.el('div', { class: 'ci-body' },
        UI.el('div', { class: 'ci-name', text: contact.full_name }),
        UI.el('div', {
          class: 'ci-last',
          text: contact.phone_number || 'Phone number not provided'
        }));
      var action = contact.phone_number
        ? UI.el('a', {
          class: 'call-action',
          href: 'tel:' + contact.phone_number,
          'aria-label': 'Call ' + contact.full_name,
          title: 'Call ' + contact.full_name
        }, 'Call')
        : UI.el('span', { class: 'call-no-number', text: 'No number' });
      panel.appendChild(UI.el('div', { class: 'call-contact' }, avatar, details, action));
    });
  }

  function loadContacts() {
    panel.replaceChildren(UI.el('div', { class: 'list-empty', text: 'Loading contacts…' }));
    fetch('/api/get_call_contacts/', {
      headers: { 'X-CSRF-Token': app.dataset.csrf },
      credentials: 'same-origin'
    }).then(function (response) {
      if (response.status === 401) {
        location.href = '/login/';
        return null;
      }
      return response.json().then(function (data) {
        if (!response.ok || data.ok === false) throw new Error(data.error || 'Could not load contacts');
        return data.contacts;
      });
    }).then(function (contacts) {
      if (contacts) renderContacts(contacts);
    }).catch(function () {
      panel.replaceChildren(UI.el('div', {
        class: 'list-empty',
        text: 'Could not load call contacts. Try again.'
      }));
    });
  }

  function openCalls() {
    setCallsTab();
    loadContacts();
  }

  $('mobileNavCalls').addEventListener('click', openCalls);
  if (app.dataset.tab === 'calls') openCalls();
})();
