// Страница опроса: шаги по разделам, ответы копятся в памяти браузера (можно закрыть и вернуться), в конце — отправка.
// Ссылка может нести ?r=роль (сразу выбрана), ?s=откуда пришёл человек (whatsapp, группа…), ?lang=kk|ru.
(function () {
  var S = window.OVI_SURVEY;
  var KEY = 'ovi_survey_v1';
  var LANGS = [['kk', 'Қаз'], ['ru', 'Рус']]; // казахский — первым
  var params = new URLSearchParams(location.search);
  var roleIds = S.ROLES.map(function (r) { return r[0]; });

  var saved = load();
  var st = saved || fresh();
  // язык из ссылки — только при первом открытии: дальше человек выбирает сам, и перезагрузка его выбор не сбрасывает
  if (!saved && (params.get('lang') === 'kk' || params.get('lang') === 'ru')) st.lang = params.get('lang');
  var src = (params.get('s') || '').replace(/[^\w.-]/g, '').slice(0, 40);
  if (src) st.source = src;
  // черновик с ролью, которой в опросе больше нет, начинаем заново с выбора роли
  if (st.role && roleIds.indexOf(st.role) < 0) { st.role = ''; st.step = 0; }
  var r0 = params.get('r');
  if (r0 && roleIds.indexOf(r0) >= 0 && !st.role) st.role = r0;
  var sending = false;
  var error = '';

  function fresh() {
    var nav = (navigator.language || '').toLowerCase();
    return { lang: nav.indexOf('kk') === 0 || nav.indexOf('kz') === 0 ? 'kk' : 'ru', role: '', step: 0, answers: {}, contact: { name: '', phone: '' }, source: '', started: Date.now(), done: false, open: {} };
  }
  function load() {
    try { return JSON.parse(localStorage.getItem(KEY)); } catch (e) { return null; }
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(st)); } catch (e) { /* приватный режим — просто без черновика */ }
  }
  var L = function (pair) { return pair[st.lang === 'kk' ? 1 : 0] || pair[0]; };
  var opt = function (o) { return st.lang === 'kk' ? o[2] || o[1] : o[1]; };
  var ui = function (k, vars) {
    var s = L(S.UI[k]);
    for (var v in vars || {}) s = s.replace('{' + v + '}', vars[v]);
    return s;
  };
  var shown = function (x) { return !x.roles || x.roles.indexOf(st.role) >= 0; };
  var sections = function () { return S.SECTIONS.filter(shown); };
  var ans = function (id) { return st.answers[id] || (st.answers[id] = { p: [], t: '' }); };

  // маленький помощник для разметки: текст всегда через textContent
  function h(tag, attrs) {
    var el = document.createElement(tag);
    for (var k in attrs || {}) {
      if (k === 'on') for (var ev in attrs.on) el.addEventListener(ev, attrs.on[ev]);
      else if (k === 'text') el.textContent = attrs.text;
      else if (k === 'cls') el.className = attrs.cls;
      else if (attrs[k] !== false && attrs[k] != null) el.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      if (c == null || c === false) continue;
      (Array.isArray(c) ? c : [c]).forEach(function (x) { if (x != null && x !== false) el.appendChild(typeof x === 'string' ? document.createTextNode(x) : x); });
    }
    return el;
  }

  function renderLang() {
    var box = document.getElementById('lang');
    box.textContent = '';
    LANGS.forEach(function (l) {
      box.appendChild(h('button', { type: 'button', cls: st.lang === l[0] ? 'on' : '', 'aria-pressed': String(st.lang === l[0]), on: { click: function () { st.lang = l[0]; save(); render(); } } }, l[1]));
    });
    document.documentElement.lang = st.lang === 'kk' ? 'kk' : 'ru';
    document.title = ui('title');
  }

  function question(q) {
    var a = ans(q.id);
    var card = h('section', { cls: 'q' }, h('h3', { text: L(q.t) }));
    if (q.type === 'text') {
      card.appendChild(h('textarea', { placeholder: ui('textPh'), maxlength: 1500, on: { input: function (e) { a.t = e.target.value; save(); } } }));
      card.lastChild.value = a.t;
      return card;
    }
    card.appendChild(h('p', { cls: 'hint', text: q.type === 'single' ? ui('single') : q.max ? ui('max', { n: q.max }) : ui('multi') }));
    var list = h('div', { cls: 'opts', role: q.type === 'single' ? 'radiogroup' : 'group', 'aria-label': L(q.t) });
    var full = q.max && a.p.length >= q.max;
    q.o.forEach(function (o) {
      var on = a.p.indexOf(o[0]) >= 0;
      list.appendChild(h('button', {
        type: 'button', cls: 'opt' + (q.type === 'single' ? ' radio' : '') + (on ? ' on' : ''),
        role: q.type === 'single' ? 'radio' : 'checkbox', 'aria-checked': String(on), disabled: !on && full,
        on: { click: function () {
          if (q.type === 'single') a.p = on ? [] : [o[0]];
          else if (on) a.p = a.p.filter(function (x) { return x !== o[0]; });
          else a.p.push(o[0]);
          save();
          card.replaceWith(question(q));
        } },
      }, h('span', { cls: 'box' }), h('span', { text: opt(o) })));
    });
    card.appendChild(list);
    // свой ответ: поле раскрывается по кнопке, чтобы не загромождать вопрос
    if (st.open[q.id] || a.t) {
      var ta = h('textarea', { placeholder: ui('ownPh'), maxlength: 1500, 'aria-label': ui('ownPh'), on: { input: function (e) { a.t = e.target.value; save(); } } });
      ta.value = a.t;
      card.appendChild(ta);
    } else {
      card.appendChild(h('button', { type: 'button', cls: 'own', on: { click: function () {
        st.open[q.id] = true;
        save();
        var c = question(q);
        card.replaceWith(c);
        c.querySelector('textarea').focus();
      } } }, '+ ' + ui('own')));
    }
    return card;
  }

  function progress(i, n) {
    document.getElementById('progress').style.width = (st.done ? 100 : Math.round((i / n) * 100)) + '%';
  }

  function render() {
    renderLang();
    var app = document.getElementById('app');
    app.textContent = '';
    if (st.done) return renderDone(app);
    var secs = sections();
    var total = secs.length + 1;
    if (st.step > secs.length) st.step = secs.length;
    progress(st.step, total);

    if (st.step === 0) {
      app.appendChild(h('h1', { text: ui('title') }));
      app.appendChild(h('p', { cls: 'lead', text: ui('intro') }));
      var card = h('section', { cls: 'q' }, h('h3', { text: ui('roleQ') }), h('p', { cls: 'hint', text: ui('roleHint') }));
      var grid = h('div', { cls: 'roles', role: 'radiogroup', 'aria-label': ui('roleQ') });
      S.ROLES.forEach(function (r) {
        var on = st.role === r[0];
        grid.appendChild(h('button', { type: 'button', cls: 'opt radio' + (on ? ' on' : ''), role: 'radio', 'aria-checked': String(on),
          on: { click: function () { st.role = r[0]; error = ''; save(); render(); } } },
        h('span', { cls: 'box' }), h('span', null, h('b', { text: st.lang === 'kk' ? r[2] : r[1] }), h('small', { text: st.lang === 'kk' ? r[4] : r[3] }))));
      });
      card.appendChild(grid);
      app.appendChild(card);
      if (error) app.appendChild(h('p', { cls: 'err', text: error }));
      app.appendChild(h('div', { cls: 'nav' }, h('button', { type: 'button', cls: 'btn', on: { click: function () {
        if (!st.role) { error = ui('pickRole'); return render(); }
        go(1);
      } } }, ui('start'))));
      return;
    }

    var sec = secs[st.step - 1];
    app.appendChild(h('p', { cls: 'step', text: ui('step', { a: st.step, b: secs.length }) }));
    app.appendChild(h('h1', { text: L(sec.t) }));
    sec.q.filter(shown).forEach(function (q) { app.appendChild(question(q)); });
    var last = st.step === secs.length;
    if (sec.contact) {
      var c = h('section', { cls: 'q' }, h('h3', { text: ui('contactQ') }), h('p', { cls: 'hint', text: ui('contactHint') }));
      var name = h('input', { type: 'text', maxlength: 80, autocomplete: 'name', on: { input: function (e) { st.contact.name = e.target.value; save(); } } });
      var phone = h('input', { type: 'tel', maxlength: 40, autocomplete: 'tel', inputmode: 'tel', on: { input: function (e) { st.contact.phone = e.target.value; save(); } } });
      name.value = st.contact.name;
      phone.value = st.contact.phone;
      c.appendChild(h('label', { cls: 'field' }, ui('name'), name));
      c.appendChild(h('label', { cls: 'field' }, ui('phone'), phone));
      // ловушка для роботов: человек это поле не видит
      c.appendChild(h('label', { cls: 'trap', 'aria-hidden': 'true' }, 'Website', h('input', { type: 'text', tabindex: '-1', autocomplete: 'off', id: 'website' })));
      app.appendChild(c);
    }
    if (error) app.appendChild(h('p', { cls: 'err', text: error }));
    app.appendChild(h('div', { cls: 'nav' },
      h('button', { type: 'button', cls: 'btn ghost', on: { click: function () { go(st.step - 1); } } }, ui('back')),
      h('button', { type: 'button', cls: 'btn', disabled: sending, on: { click: function () { if (last) submit(); else go(st.step + 1); } } }, last ? (sending ? ui('sending') : ui('send')) : ui('next'))));
  }

  function go(step) {
    error = '';
    st.step = Math.max(0, step);
    save();
    render();
    window.scrollTo(0, 0);
  }

  function submit() {
    if (sending) return;
    // отправляются только вопросы, которые человек видел при выбранной роли
    var answers = {};
    sections().forEach(function (sec) {
      sec.q.filter(shown).forEach(function (q) {
        var a = st.answers[q.id];
        if (a && (a.p.length || a.t.trim())) answers[q.id] = { p: a.p, t: a.t.trim().slice(0, 1500) };
      });
    });
    var trap = document.getElementById('website');
    sending = true;
    error = '';
    render();
    fetch('/api/survey', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, credentials: 'same-origin',
      body: JSON.stringify({ role: st.role, lang: st.lang, source: st.source || '', seconds: Math.min(86400, Math.round((Date.now() - st.started) / 1000)),
        answers: answers, contact: { name: st.contact.name.trim(), phone: st.contact.phone.trim() }, website: trap ? trap.value : '' }),
    }).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (d) { throw new Error(d.message || ''); });
      st.done = true;
      save();
    }).catch(function (e) {
      error = (e && e.message && st.lang === 'ru' ? e.message + '. ' : '') + ui('error');
    }).then(function () {
      sending = false;
      render();
      window.scrollTo(0, 0);
    });
  }

  function renderDone(app) {
    progress(1, 1);
    app.appendChild(h('div', { cls: 'done' },
      h('div', { cls: 'ok' }),
      h('h1', { text: ui('thanks') }),
      h('p', { cls: 'lead', text: ui('thanksText') }),
      h('div', { cls: 'links' },
        h('a', { cls: 'btn', href: '/' }, ui('open')),
        h('button', { type: 'button', cls: 'link-btn', on: { click: function () {
          var keep = { lang: st.lang, source: st.source };
          st = fresh();
          st.lang = keep.lang;
          st.source = keep.source;
          save();
          render();
        } } }, ui('again')))));
  }

  render();
})();
