// Итоги опроса для модератора: сколько ответили, разбивка по ролям и источникам, по каждому вопросу — сколько выбрали
// каждый вариант, свои ответы людей, контакты для разговора, выгрузка в таблицу (CSV) и сборка ссылок для рассылки.
(function () {
  var S = window.OVI_SURVEY;
  var ROLE = {};
  for (var k in S.OLD_ROLES) ROLE[k] = S.OLD_ROLES[k];
  S.ROLES.forEach(function (r) { ROLE[r[0]] = r[1]; });
  var all = [];
  var f = { role: '', source: '' };
  var app = document.getElementById('app');

  function h(tag, attrs) {
    var el = document.createElement(tag);
    for (var k in attrs || {}) {
      if (k === 'on') for (var ev in attrs.on) el.addEventListener(ev, attrs.on[ev]);
      else if (k === 'text') el.textContent = attrs.text;
      else if (k === 'cls') el.className = attrs.cls;
      else if (k === 'style') el.style.cssText = attrs.style;
      else if (attrs[k] !== false && attrs[k] != null) el.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    }
    for (var i = 2; i < arguments.length; i++) {
      var c = arguments[i];
      (Array.isArray(c) ? c : [c]).forEach(function (x) { if (x != null && x !== false) el.appendChild(typeof x === 'string' ? document.createTextNode(x) : x); });
    }
    return el;
  }
  var date = function (s) { return new Date(s).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }); };
  var forRole = function (x, role) { return !x.roles || x.roles.indexOf(role) >= 0; };

  fetch('/api/admin/survey', { credentials: 'same-origin' }).then(function (r) {
    if (r.status === 401 || r.status === 403) throw new Error('auth');
    if (!r.ok) throw new Error('fail');
    return r.json();
  }).then(function (rows) {
    all = rows;
    render();
  }).catch(function (e) {
    app.textContent = '';
    app.appendChild(h('div', { cls: 'panel' },
      h('h1', { text: e.message === 'auth' ? 'Нужен вход модератора' : 'Не удалось загрузить ответы' }),
      h('p', { cls: 'muted', text: e.message === 'auth' ? 'Итоги видит только модератор Ovi. Войдите на сайт под своим номером и откройте эту страницу снова.' : 'Обновите страницу.' }),
      e.message === 'auth' ? h('p', null, h('a', { href: '/' }, 'Войти на ovi.kz')) : null));
  });

  function rows() {
    return all.filter(function (r) { return (!f.role || r.role === f.role) && (!f.source || (r.source || '—') === f.source); });
  }

  function render() {
    app.textContent = '';
    var list = rows();
    app.appendChild(h('h1', { text: 'Итоги опроса' }));
    app.appendChild(h('p', { cls: 'muted', text: 'Всего ответов: ' + all.length + (list.length !== all.length ? ', по выбранным условиям: ' + list.length : '') }));
    app.appendChild(linkBuilder());
    app.appendChild(filters());
    app.appendChild(summary(list));
    S.SECTIONS.forEach(function (sec) {
      var blocks = sec.q.map(function (q) { return questionBlock(sec, q, list); }).filter(Boolean);
      if (!blocks.length) return;
      app.appendChild(h('h2', { text: sec.t[0] + (sec.roles ? ' · ' + sec.roles.map(function (r) { return ROLE[r]; }).join(', ') : '') }));
      blocks.forEach(function (b) { app.appendChild(b); });
    });
    app.appendChild(contacts(list));
  }

  function linkBuilder() {
    var role = h('select', null, h('option', { value: '' }, 'Человек выберет сам'), S.ROLES.map(function (r) { return h('option', { value: r[0] }, r[1]); }));
    var lang = h('select', null, h('option', { value: '' }, 'По телефону человека'), h('option', { value: 'kk' }, 'Қазақша'), h('option', { value: 'ru' }, 'Русский'));
    var src = h('input', { type: 'text', placeholder: 'например: wa-dalnoboi', maxlength: 40 });
    var out = h('div', { cls: 'linkout' });
    var copy = h('button', { type: 'button', cls: 'small primary', on: { click: function () {
      navigator.clipboard.writeText(out.textContent).then(function () { copy.textContent = 'Скопировано'; setTimeout(function () { copy.textContent = 'Скопировать'; }, 1500); });
    } } }, 'Скопировать');
    function update() {
      var p = new URLSearchParams();
      if (role.value) p.set('r', role.value);
      if (src.value.trim()) p.set('s', src.value.trim().replace(/[^\w.-]/g, '-').slice(0, 40));
      if (lang.value) p.set('lang', lang.value);
      out.textContent = location.origin + '/survey' + (p.toString() ? '?' + p : '');
    }
    [role, lang].forEach(function (x) { x.addEventListener('change', update); });
    src.addEventListener('input', update);
    update();
    return h('div', { cls: 'panel' },
      h('h3', { text: 'Ссылка для рассылки' }),
      h('p', { cls: 'muted', text: 'Метка «откуда» покажет, из какой группы или рассылки пришли ответы. Роль в ссылке выбирается заранее, человек может её поменять.' }),
      h('div', { cls: 'row' }, h('label', null, 'Роль', role), h('label', null, 'Откуда (метка)', src), h('label', null, 'Язык', lang), copy),
      out);
  }

  function filters() {
    var sources = {};
    all.forEach(function (r) { sources[r.source || '—'] = (sources[r.source || '—'] || 0) + 1; });
    var role = h('select', { on: { change: function (e) { f.role = e.target.value; render(); } } },
      h('option', { value: '' }, 'Все роли'), S.ROLES.map(function (r) { return h('option', { value: r[0], selected: f.role === r[0] }, r[1]); }));
    var source = h('select', { on: { change: function (e) { f.source = e.target.value; render(); } } },
      h('option', { value: '' }, 'Все источники'), Object.keys(sources).sort().map(function (s) { return h('option', { value: s, selected: f.source === s }, s + ' (' + sources[s] + ')'); }));
    var csv = h('button', { type: 'button', cls: 'small', on: { click: function () { download(rows()); } } }, 'Скачать таблицу (CSV)');
    return h('div', { cls: 'panel' }, h('div', { cls: 'row' }, h('label', null, 'Роль', role), h('label', null, 'Источник', source), csv));
  }

  function summary(list) {
    var by = {};
    list.forEach(function (r) { by[r.role] = (by[r.role] || 0) + 1; });
    var secs = list.map(function (r) { return r.seconds; }).filter(function (s) { return s > 0; }).sort(function (a, b) { return a - b; });
    var med = secs.length ? Math.round(secs[Math.floor(secs.length / 2)] / 60) : 0;
    var withContact = list.filter(function (r) { return r.contact && r.contact.phone; }).length;
    return h('div', { cls: 'stats' },
      h('div', { cls: 'stat' }, h('b', { text: String(list.length) }), h('span', { text: 'ответов' })),
      S.ROLES.map(function (r) { return h('div', { cls: 'stat' }, h('b', { text: String(by[r[0]] || 0) }), h('span', { text: r[1] })); }),
      Object.keys(S.OLD_ROLES).filter(function (k) { return by[k]; }).map(function (k) { return h('div', { cls: 'stat' }, h('b', { text: String(by[k]) }), h('span', { text: S.OLD_ROLES[k] })); }),
      h('div', { cls: 'stat' }, h('b', { text: med ? med + ' мин' : '—' }), h('span', { text: 'обычно на опрос' })),
      h('div', { cls: 'stat' }, h('b', { text: String(withContact) }), h('span', { text: 'готовы к разговору' })));
  }

  function questionBlock(sec, q, list) {
    // вопрос видели только те роли, которым он показывается
    var seen = list.filter(function (r) { return forRole(sec, r.role) && forRole(q, r.role); });
    if (!seen.length) return null;
    var answered = seen.filter(function (r) { return r.answers[q.id]; });
    var box = h('div', { cls: 'qres' }, h('h3', { text: q.t[0] }),
      h('p', { cls: 'muted', text: 'Ответили ' + answered.length + ' из ' + seen.length + (q.type === 'multi' ? ' · можно было несколько' + (q.max ? ', не больше ' + q.max : '') : '') }));
    if (q.o) {
      var counts = {};
      answered.forEach(function (r) { r.answers[q.id].p.forEach(function (p) { counts[p] = (counts[p] || 0) + 1; }); });
      var opts = q.o.slice().sort(function (a, b) { return (counts[b[0]] || 0) - (counts[a[0]] || 0); });
      opts.forEach(function (o) {
        var n = counts[o[0]] || 0;
        var pct = answered.length ? Math.round((n / answered.length) * 100) : 0;
        box.appendChild(h('div', { cls: 'line' }, h('span', { text: o[1] }), h('div', { cls: 'track' }, h('div', { cls: 'fill', style: 'width:' + pct + '%' })), h('span', { cls: 'num', text: n + ' · ' + pct + '%' })));
      });
    }
    var texts = answered.filter(function (r) { return r.answers[q.id].t; });
    if (texts.length) {
      box.appendChild(h('p', { cls: 'muted', style: 'margin:12px 0 0', text: (q.o ? 'Свои ответы' : 'Ответы') + ': ' + texts.length }));
      box.appendChild(h('div', { cls: 'comments' }, texts.map(function (r) {
        return h('div', { cls: 'comment' }, r.answers[q.id].t, h('em', { text: ROLE[r.role] + ' · ' + date(r.at) + (r.source ? ' · ' + r.source : '') + (r.lang === 'kk' ? ' · қаз' : '') }));
      })));
    }
    return box;
  }

  function contacts(list) {
    var c = list.filter(function (r) { return r.contact && (r.contact.phone || r.contact.name); });
    var box = h('div', null, h('h2', { text: 'Готовы к разговору: ' + c.length }));
    if (!c.length) return box;
    box.appendChild(h('div', { cls: 'panel' }, h('table', null,
      h('thead', null, h('tr', null, ['Имя', 'Телефон', 'Роль', 'Когда', 'Откуда'].map(function (t) { return h('th', { text: t }); }))),
      h('tbody', null, c.map(function (r) {
        return h('tr', null, h('td', { text: r.contact.name || '—' }), h('td', { text: r.contact.phone || '—' }), h('td', { text: ROLE[r.role] }), h('td', { text: date(r.at) }), h('td', { text: r.source || '—' }));
      })))));
    return box;
  }

  // таблица: одна строка — один ответ; по каждому вопросу — выбранные варианты и свой ответ отдельной колонкой
  function download(list) {
    var cols = [];
    S.SECTIONS.forEach(function (sec) { sec.q.forEach(function (q) { cols.push({ sec: sec, q: q }); }); });
    var head = ['№', 'Когда', 'Роль', 'Язык', 'Откуда', 'Минут', 'Имя', 'Телефон'];
    cols.forEach(function (c) { if (c.q.o) head.push(c.q.t[0]); head.push(c.q.t[0] + (c.q.o ? ' — свой ответ' : '')); });
    var lines = [head];
    list.forEach(function (r) {
      var line = [r.id, r.at, ROLE[r.role], r.lang, r.source, Math.round(r.seconds / 60), r.contact ? r.contact.name : '', r.contact ? r.contact.phone : ''];
      cols.forEach(function (c) {
        var a = r.answers[c.q.id];
        if (c.q.o) {
          var names = {};
          c.q.o.forEach(function (o) { names[o[0]] = o[1]; });
          line.push(a ? a.p.map(function (p) { return names[p] || p; }).join('; ') : '');
        }
        line.push(a ? a.t : '');
      });
      lines.push(line);
    });
    // формулы в ячейках не исполняем: ответ, начинающийся с «=», Excel иначе посчитает
    var cell = function (v) {
      var s = String(v == null ? '' : v);
      if (/^[=+\-@]/.test(s)) s = "'" + s;
      return '"' + s.replace(/"/g, '""') + '"';
    };
    var text = '﻿' + lines.map(function (l) { return l.map(cell).join(';'); }).join('\r\n');
    var a = h('a', { href: URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' })), download: 'ovi-opros-' + new Date().toISOString().slice(0, 10) + '.csv' });
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
})();
