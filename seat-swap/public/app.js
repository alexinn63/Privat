(() => {
  'use strict';

  const $app = document.getElementById('app');
  const $lang = document.getElementById('lang');
  const $toast = document.getElementById('toast');

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* ignore */ } },
  };

  const state = {
    lang: store.get('lang') || guessLang(),
    token: store.get('token'),
    user: null,
    tab: 'flights',
    login: { step: 'contact', contact: '', isNew: false, devCode: null },
    listings: [],
    openMatches: {},   // listing id -> matches array
    offers: [],
    inbox: [],
    showForm: false,
  };

  function guessLang() {
    const l = (navigator.language || 'en').slice(0, 2);
    return ['he', 'ru'].includes(l) ? l : 'en';
  }

  // ---------- i18n ----------
  function t(key, vars) {
    const dict = window.I18N[state.lang] || window.I18N.en;
    let s = dict[key] ?? window.I18N.en[key] ?? key;
    if (vars) s = s.replace(/\{(\w+)\}/g, (_, k) => esc(vars[k] ?? ''));
    return s;
  }
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function applyLang() {
    document.documentElement.lang = state.lang;
    document.documentElement.dir = t('dir');
    $lang.value = state.lang;
    document.querySelectorAll('[data-t]').forEach((el) => { el.textContent = t(el.dataset.t); });
  }

  // ---------- api ----------
  async function api(method, url, body) {
    const res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && state.token) { logoutLocal(); throw new Error('unauthorized'); }
    if (!res.ok) throw new Error(data.error || 'generic');
    return data;
  }
  function errText(e) {
    const k = 'err_' + e.message;
    return window.I18N.en[k] ? t(k) : t('err_generic');
  }
  function toast(text, bad) {
    $toast.textContent = text;
    $toast.className = 'show' + (bad ? ' bad' : '');
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { $toast.className = ''; }, 3200);
  }

  function logoutLocal() {
    state.token = null; state.user = null; store.set('token', null);
    state.login = { step: 'contact', contact: '', isNew: false, devCode: null };
    render();
  }

  // ---------- data loading ----------
  async function loadAll() {
    const [listings, offers] = await Promise.all([api('GET', '/api/listings'), api('GET', '/api/offers')]);
    state.listings = listings;
    state.offers = offers;
    for (const id of Object.keys(state.openMatches)) {
      const l = listings.find((x) => String(x.id) === id && x.status === 'active');
      if (l) state.openMatches[id] = await api('GET', `/api/listings/${id}/matches`);
      else delete state.openMatches[id];
    }
  }

  // ---------- views ----------
  function viewLogin() {
    const L = state.login;
    const how = `
      <section class="hero">
        <h1>${t('tagline')}</h1>
        <ol class="steps">
          <li><span>1</span>${t('how1')}</li>
          <li><span>2</span>${t('how2')}</li>
          <li><span>3</span>${t('how3')}</li>
        </ol>
        <p class="muted">${t('free')}</p>
      </section>`;
    if (L.step === 'contact') {
      return how + `
        <form class="card" id="f-contact">
          <label>${t('contactLabel')}
            <input name="contact" required autocomplete="username" inputmode="email" placeholder="${esc(t('contactPh'))}" value="${esc(L.contact)}" dir="ltr">
          </label>
          <button class="primary">${t('sendCode')}</button>
        </form>`;
    }
    return how + `
      <form class="card" id="f-code">
        <p>${t('codeSentTo')} <b dir="ltr">${esc(L.contact)}</b></p>
        ${L.devCode ? `<p class="dev">${t('devCode')} <b dir="ltr">${esc(L.devCode)}</b></p>` : ''}
        <label>${t('codeLabel')}
          <input name="code" required inputmode="numeric" autocomplete="one-time-code" maxlength="6" dir="ltr">
        </label>
        ${L.isNew ? `<label>${t('nameLabel')}<input name="name" required maxlength="60" autocomplete="given-name"></label>` : ''}
        <div class="row">
          <button type="button" class="ghost" id="b-back">${t('back')}</button>
          <button class="primary">${t('enter')}</button>
        </div>
      </form>`;
  }

  function tabs() {
    const pendingIn = state.offers.filter((o) => o.incoming && o.status === 'pending').length;
    const item = (id, label, badge) =>
      `<button class="tab ${state.tab === id ? 'on' : ''}" data-tab="${id}">${t(label)}${badge ? `<i class="badge">${badge}</i>` : ''}</button>`;
    return `<nav class="tabs">${item('flights', 'tabFlights')}${item('offers', 'tabOffers', pendingIn)}${item('inbox', 'tabInbox')}${item('profile', 'tabProfile')}</nav>`;
  }

  function viewForm() {
    const today = new Date().toISOString().slice(0, 10);
    return `
      <form class="card" id="f-listing">
        <div class="grid2">
          <label>${t('flight')}<input name="flight_no" required placeholder="${t('flightPh')}" dir="ltr" autocapitalize="characters"></label>
          <label>${t('date')}<input name="flight_date" type="date" required min="${today}" dir="ltr"></label>
        </div>
        <label>${t('mySeat')}<input name="seat" required placeholder="${t('seatPh')}" dir="ltr" autocapitalize="characters" maxlength="3"></label>
        <fieldset>
          <legend>${t('modeQ')}</legend>
          <label class="choice"><input type="radio" name="mode" value="together" checked>
            <span><b>${t('modeTogether')}</b><small>${t('modeTogetherHint')}</small></span></label>
          <label class="choice"><input type="radio" name="mode" value="flexible">
            <span><b>${t('modeFlexible')}</b><small>${t('modeFlexibleHint')}</small></span></label>
        </fieldset>
        <div id="together-fields">
          <label>${t('companionSeat')}<input name="companion_seat" placeholder="24A" dir="ltr" autocapitalize="characters" maxlength="3"></label>
          <label>${t('wanted')}<input name="wanted" placeholder="24B" dir="ltr" autocapitalize="characters"></label>
          <p class="muted small">${t('wantedHint')}</p>
        </div>
        <label>${t('note')}<input name="note" maxlength="200" placeholder="${esc(t('notePh'))}"></label>
        <div class="row">
          <button type="button" class="ghost" id="b-cancel-form">${t('cancel')}</button>
          <button class="primary">${t('save')}</button>
        </div>
      </form>`;
  }

  function fmtDate(d) {
    try { return new Date(d + 'T00:00:00').toLocaleDateString(state.lang === 'he' ? 'he-IL' : state.lang, { day: 'numeric', month: 'short', year: 'numeric' }); }
    catch { return d; }
  }

  function viewListing(l) {
    const badge = l.status === 'matched'
      ? `<span class="pill ok">${t('matchedBadge')}</span>`
      : `<span class="pill ${l.mode}">${t(l.mode === 'together' ? 'togetherBadge' : 'flexibleBadge')}</span>`;
    const detail = l.mode === 'together'
      ? `<p class="muted">${t('nextTo')} <b dir="ltr">${esc(l.companion_seat)}</b> · ${t('wants')}: <span dir="ltr">${esc(l.wanted.join(', '))}</span></p>` : '';
    const open = state.openMatches[l.id];
    let matches = '';
    if (open) {
      matches = open.length ? `<ul class="matches">${open.map((m) => viewMatch(l, m)).join('')}</ul>` : `<p class="muted">${t('noMatches')}</p>`;
    }
    const accepted = l.status === 'matched' ? `<p class="okline">✓ ${t('onBoard')}</p>` : '';
    return `
      <article class="card listing">
        <div class="lhead">
          <div><b class="flight" dir="ltr">${esc(l.flight_no)}</b> <span class="muted">${esc(fmtDate(l.flight_date))}</span></div>
          ${badge}
        </div>
        <div class="seatbig"><small>${t('seat')}</small><b dir="ltr">${esc(l.seat)}</b></div>
        ${detail}
        ${l.note ? `<p class="note">“${esc(l.note)}”</p>` : ''}
        ${accepted}
        <div class="row">
          ${l.status === 'active' ? `<button class="secondary" data-matches="${l.id}">${open ? t('hideMatches') : t('showMatches')} <i class="count">${l.matchCount}</i></button>` : ''}
          <button class="ghost danger" data-remove="${l.id}">${t('remove')}</button>
        </div>
        ${matches}
      </article>`;
  }

  function viewMatch(l, m) {
    const typeKey = { mutual: 'typeMutual', helper: 'typeHelper', needs_you: 'typeNeedsYou' }[m.type];
    let action;
    if (m.pendingOffer && m.pendingOffer.outgoing) action = `<span class="pill">${t('proposed')}</span>`;
    else if (m.pendingOffer) action = `<button class="secondary" data-tab="offers">${t('theyProposed')}</button>`;
    else action = `<button class="primary" data-propose="${l.id}:${m.listing_id}">${t('propose')}</button>`;
    return `
      <li class="match ${m.type}">
        <div><b>${esc(m.name)}</b> · <span class="tag">${t(typeKey)}</span></div>
        <div class="swap">${t('swapLine', { mine: l.seat, theirs: m.seat })}</div>
        ${m.note ? `<p class="note">“${esc(m.note)}”</p>` : ''}
        ${action}
      </li>`;
  }

  function viewFlights() {
    const list = state.listings.length ? state.listings.map(viewListing).join('') : `<p class="empty">${t('noListings')}</p>`;
    return `
      ${state.showForm ? viewForm() : `<button class="primary wide" id="b-add">${t('addSeat')}</button>`}
      ${list}
      <p class="muted small center">${t('disclaimer')}</p>`;
  }

  function viewOffer(o) {
    const text = t(o.incoming ? 'offerFrom' : 'offerTo', { name: o.their_name, mine: o.my_seat, theirs: o.their_seat });
    let actions = '';
    if (o.status === 'pending' && o.incoming) {
      actions = `<div class="row"><button class="ghost" data-offer="${o.id}:decline">${t('decline')}</button><button class="primary" data-offer="${o.id}:accept">${t('accept')}</button></div>`;
    } else if (o.status === 'pending') {
      actions = `<div class="row"><button class="ghost" data-offer="${o.id}:cancel">${t('cancel')}</button></div>`;
    }
    return `
      <article class="card offer st-${o.status}">
        <div class="lhead"><div><b class="flight" dir="ltr">${esc(o.flight_no)}</b> <span class="muted">${esc(fmtDate(o.flight_date))}</span></div>
          <span class="pill st-${o.status}">${t('st_' + o.status)}</span></div>
        <p>${text}</p>
        ${o.their_note ? `<p class="note">“${esc(o.their_note)}”</p>` : ''}
        ${o.status === 'accepted' ? `<p class="okline">✓ ${t('onBoard')}</p>` : ''}
        ${actions}
      </article>`;
  }

  function viewOffers() {
    const inc = state.offers.filter((o) => o.incoming);
    const out = state.offers.filter((o) => !o.incoming);
    const block = (title, arr) => `<h2>${t(title)}</h2>${arr.length ? arr.map(viewOffer).join('') : `<p class="empty">${t('noOffers')}</p>`}`;
    return block('incoming', inc) + block('outgoing', out);
  }

  function viewInbox() {
    if (!state.inbox.length) return `<p class="empty">${t('noInbox')}</p>`;
    return state.inbox.map((n) => `
      <article class="card msg ${n.read ? '' : 'unread'}">
        <small class="muted" dir="ltr">${esc(n.created_at)} UTC</small>
        <p>${esc(n.payload.text)}</p>
      </article>`).join('');
  }

  function viewProfile() {
    const u = state.user;
    const phone = u.contact_type === 'phone';
    return `
      <form class="card" id="f-profile">
        <p class="muted" dir="ltr">${esc(u.contact)}</p>
        <label>${t('profileName')}<input name="name" required maxlength="60" value="${esc(u.name)}"></label>
        <label>${t('notifyBy')}
          <select name="notify_channel">
            <option value="email" ${u.notify_channel === 'email' ? 'selected' : ''} ${phone ? 'disabled' : ''}>${t('email')}</option>
            <option value="whatsapp" ${u.notify_channel === 'whatsapp' ? 'selected' : ''} ${phone ? '' : 'disabled'}>${t('whatsapp')}</option>
          </select>
        </label>
        <button class="primary">${t('save')}</button>
      </form>
      <button class="ghost wide" id="b-logout">${t('logout')}</button>`;
  }

  function render() {
    applyLang();
    if (!state.token || !state.user) { $app.innerHTML = viewLogin(); return; }
    const body = { flights: viewFlights, offers: viewOffers, inbox: viewInbox, profile: viewProfile }[state.tab]();
    $app.innerHTML = tabs() + `<section class="pane">${body}</section>`;
    syncModeFields();
  }

  function syncModeFields() {
    const f = document.getElementById('f-listing');
    if (!f) return;
    const together = f.mode.value === 'together';
    document.getElementById('together-fields').hidden = !together;
    f.companion_seat.required = together;
  }

  // ---------- events ----------
  async function go(tab) {
    state.tab = tab;
    try {
      if (tab === 'inbox') state.inbox = await api('GET', '/api/inbox');
      else await loadAll();
    } catch (e) { if (e.message !== 'unauthorized') toast(errText(e), true); }
    render();
  }

  $lang.addEventListener('change', async () => {
    state.lang = $lang.value; store.set('lang', state.lang);
    if (state.user) { try { state.user = await api('PATCH', '/api/me', { lang: state.lang }); } catch { /* ignore */ } }
    render();
  });

  $app.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const btn = f.querySelector('button.primary');
    if (btn) btn.disabled = true;
    try {
      if (f.id === 'f-contact') {
        const r = await api('POST', '/api/auth/request', { contact: f.contact.value });
        state.login = { step: 'code', contact: r.contact, isNew: r.isNew, devCode: r.devCode || null };
        render();
        document.querySelector('[name=code]')?.focus();
      } else if (f.id === 'f-code') {
        const r = await api('POST', '/api/auth/verify', {
          contact: state.login.contact, code: f.code.value, name: f.name?.value, lang: state.lang,
        });
        state.token = r.token; store.set('token', r.token);
        state.user = r.user;
        if (r.user.lang && r.user.lang !== state.lang && !r.isNew) { state.lang = r.user.lang; store.set('lang', state.lang); }
        await go('flights');
      } else if (f.id === 'f-listing') {
        const mode = f.mode.value;
        const body = {
          flight_no: f.flight_no.value, flight_date: f.flight_date.value, seat: f.seat.value, mode, note: f.note.value,
        };
        if (mode === 'together') {
          body.companion_seat = f.companion_seat.value;
          body.wanted = f.wanted.value.split(/[,\s;]+/).filter(Boolean);
        }
        const l = await api('POST', '/api/listings', body);
        state.showForm = false;
        state.openMatches[l.id] = [];
        await go('flights');
      } else if (f.id === 'f-profile') {
        state.user = await api('PATCH', '/api/me', { name: f.name.value, notify_channel: f.notify_channel.value });
        toast(t('saved'));
        render();
      }
    } catch (e) {
      if (e.message !== 'unauthorized') toast(errText(e), true);
      if (btn) btn.disabled = false;
    }
  });

  $app.addEventListener('change', async (ev) => {
    const f = ev.target.form;
    if (!f || f.id !== 'f-listing') return;
    if (ev.target.name === 'mode') syncModeFields();
    if (ev.target.name === 'companion_seat' && !f.wanted.value) {
      try {
        const r = await api('GET', '/api/suggest?companion=' + encodeURIComponent(f.companion_seat.value));
        if (r.wanted.length && !f.wanted.value) f.wanted.value = r.wanted.join(', ');
      } catch { /* ignore */ }
    }
  });

  $app.addEventListener('click', async (ev) => {
    const b = ev.target.closest('button');
    if (!b || b.type === 'submit' && b.form) return;
    try {
      if (b.dataset.tab) return go(b.dataset.tab);
      if (b.id === 'b-back') { state.login.step = 'contact'; return render(); }
      if (b.id === 'b-add') { state.showForm = true; render(); document.querySelector('[name=flight_no]').focus(); return; }
      if (b.id === 'b-cancel-form') { state.showForm = false; return render(); }
      if (b.id === 'b-logout') { await api('POST', '/api/auth/logout').catch(() => {}); return logoutLocal(); }
      if (b.dataset.matches) {
        const id = b.dataset.matches;
        if (state.openMatches[id]) delete state.openMatches[id];
        else state.openMatches[id] = await api('GET', `/api/listings/${id}/matches`);
        return render();
      }
      if (b.dataset.remove) {
        if (!confirm(t('removeQ'))) return;
        await api('DELETE', `/api/listings/${b.dataset.remove}`);
        return go('flights');
      }
      if (b.dataset.propose) {
        b.disabled = true;
        const [from, to] = b.dataset.propose.split(':').map(Number);
        await api('POST', '/api/offers', { from_listing: from, to_listing: to });
        toast(t('proposed'));
        return go('flights');
      }
      if (b.dataset.offer) {
        b.disabled = true;
        const [id, action] = b.dataset.offer.split(':');
        await api('POST', `/api/offers/${id}/${action}`);
        return go('offers');
      }
    } catch (e) {
      b.disabled = false;
      if (e.message !== 'unauthorized') toast(errText(e), true);
      if (b.dataset.propose || b.dataset.offer) go(state.tab);
    }
  });

  // ---------- start ----------
  (async () => {
    applyLang();
    if (state.token) {
      try { state.user = await api('GET', '/api/me'); await go('flights'); return; } catch { /* fallthrough */ }
    }
    render();
  })();
})();
