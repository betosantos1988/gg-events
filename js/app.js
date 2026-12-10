/*
 * G&G Events · vista de administración.
 * Toda la interfaz se arma con nodos y textContent (nunca HTML a partir de datos).
 * Los datos viven solo en este navegador (localStorage); no hay red.
 */
(function () {
  'use strict';
  var C = window.GGCore;

  var KEY_MODE = 'gge.v1.modo';
  var KEY_PUBLIC = 'gge.v1.publico';
  function keyState(m) { return 'gge.v1.' + m; }
  function keyPrev(m) { return 'gge.v1.' + m + '.anterior'; }

  var TABS = [
    { id: 'acreditar', label: 'Acreditar' },
    { id: 'padron', label: 'Padrón' },
    { id: 'cierre', label: 'Cierre' },
    { id: 'premios', label: 'Premios y resultados', short: 'Premios' },
    { id: 'respaldo', label: 'Respaldo' },
    { id: 'registro', label: 'Registro' }
  ];

  var app = {
    mode: 'ensayo',
    state: null,
    recovery: null,      // { problems, raw } si los datos guardados no son válidos
    tab: 'acreditar',
    selected: null,
    searchMsg: null,
    filter: 'todos',
    stale: false,        // otra ventana modificó los datos
    saveError: null,
    lastSavedAt: null,
    rosterPreview: null, // revisión de una lista pegada
    importPreview: null, // respaldo leído, pendiente de confirmar
    focusSearch: true    // enfocar el buscador en el próximo dibujo de Acreditar
  };

  /* ---------- utilidades de DOM ---------- */

  function h(tag, props) {
    var el = document.createElement(tag);
    props = props || {};
    Object.keys(props).forEach(function (k) {
      var v = props[k];
      if (v === undefined || v === null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = String(v);
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'disabled') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : String(v));
    });
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }
  function append(el, c) {
    if (c === null || c === undefined || c === false) return;
    if (Array.isArray(c)) { c.forEach(function (x) { append(el, x); }); return; }
    el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
  function $(id) { return document.getElementById(id); }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function fmt(iso) {
    if (!iso) return '—';
    var d = new Date(iso);
    return d.toLocaleDateString('es-UY') + ' ' + d.toLocaleTimeString('es-UY');
  }
  // Puesto: del 1 al 3 en negrita; del 4 en adelante, normal.
  function pos(n) {
    return h('span', { class: 'pos' + (n <= 3 ? ' pos-top' : ''), text: n, 'aria-label': 'Puesto ' + n });
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }

  function toast(msg, kind) {
    var t = h('div', { class: 'toast ' + (kind || ''), role: kind === 'error' ? 'alert' : 'status', text: msg });
    $('toasts').appendChild(t);
    setTimeout(function () { if (t.parentNode) t.parentNode.removeChild(t); }, kind === 'error' ? 7000 : 3500);
  }

  /* ---------- diálogo de confirmación ---------- */

  function ask(o) {
    return new Promise(function (resolve) {
      var dlg = $('dlg');
      var input = $('dlgInput');
      var ok = $('dlgOk');
      $('dlgTitle').textContent = o.title;
      var body = $('dlgBody');
      clear(body);
      append(body, typeof o.body === 'string' ? h('p', { text: o.body }) : o.body);
      dlg.classList.toggle('danger', !!o.danger);
      ok.className = 'btn' + (o.danger ? ' danger' : '');
      ok.textContent = o.confirm || 'Confirmar';
      var needInput = !!(o.requireText || o.input);
      $('dlgInputWrap').hidden = !needInput;
      input.value = '';
      $('dlgInputLabel').textContent = o.requireText ? 'Escribí ' + o.requireText + ' para confirmar' : (o.input || '');
      function valid() {
        if (o.requireText) return input.value.trim().toUpperCase() === o.requireText;
        if (o.input) return input.value.trim().length > 0;
        return true;
      }
      ok.disabled = !valid();
      input.oninput = function () { ok.disabled = !valid(); };
      var done = false;
      function finish(result) {
        if (done) return;
        done = true;
        dlg.onclose = null;
        if (dlg.open) dlg.close();
        resolve(result);
      }
      $('dlgForm').onsubmit = function (ev) { ev.preventDefault(); if (valid()) finish({ ok: true, value: input.value.trim() }); };
      $('dlgCancel').onclick = function () { finish({ ok: false }); };
      dlg.onclose = function () { finish({ ok: false }); };
      dlg.showModal();
      (needInput ? input : $('dlgCancel')).focus();
    });
  }

  /* ---------- persistencia ---------- */

  function readStored(mode) {
    var raw;
    try { raw = localStorage.getItem(keyState(mode)); }
    catch (e) { return { error: ['El navegador no permite leer el almacenamiento local: ' + e.message], raw: null }; }
    if (raw === null) return { state: C.newState(mode) , fresh: true };
    var obj;
    try { obj = C.migrate(JSON.parse(raw)); } catch (e) { return { error: ['Los datos guardados no son JSON válido.'], raw: raw }; }
    var problems = C.validateState(obj);
    if (!problems.length && obj.mode !== mode) problems.push('Los datos guardados corresponden a otro modo.');
    return problems.length ? { error: problems, raw: raw } : { state: obj };
  }

  function loadMode(mode) {
    app.mode = mode;
    app.selected = null;
    app.searchMsg = null;
    app.rosterPreview = null;
    app.importPreview = null;
    app.stale = false;
    var r = readStored(mode);
    if (r.error) { app.state = null; app.recovery = { problems: r.error, raw: r.raw }; }
    else {
      app.state = r.state;
      app.recovery = null;
      if (r.fresh) save();
      else publishSnapshot();
    }
    try { localStorage.setItem(KEY_MODE, mode); } catch (e) { /* se informa al guardar */ }
  }

  function publishSnapshot() {
    if (!app.state) return;
    try { localStorage.setItem(KEY_PUBLIC, JSON.stringify(C.publicSnapshot(app.state))); } catch (e) { /* idem */ }
  }

  function save() {
    if (app.stale) { app.saveError = 'Esta ventana quedó desactualizada: no se guardó. Recargá la página.'; return false; }
    try {
      var key = keyState(app.mode);
      var prev = localStorage.getItem(key);
      if (prev !== null) localStorage.setItem(keyPrev(app.mode), prev);
      localStorage.setItem(key, JSON.stringify(app.state));
      publishSnapshot();
      app.saveError = null;
      app.lastSavedAt = new Date().toISOString();
      return true;
    } catch (e) {
      app.saveError = 'No se pudo guardar en este navegador (' + (e && e.name) + '). Descargá un respaldo ya.';
      return false;
    }
  }

  /** Aplica un cambio de forma atómica: si falla, el estado vuelve a como estaba. */
  function mutate(fn, okMsg) {
    if (!app.state) return false;
    if (app.stale) { toast('Esta ventana quedó desactualizada. Recargá la página antes de seguir.', 'error'); return false; }
    var snapshot = JSON.stringify(app.state);
    try {
      fn(app.state);
    } catch (e) {
      app.state = JSON.parse(snapshot);
      toast(e.message || String(e), 'error');
      render();
      return false;
    }
    var saved = save();
    if (okMsg && saved) toast(okMsg);
    render();
    return saved;
  }

  function download(name, content, type) {
    var blob = new Blob([content], { type: type });
    var url = URL.createObjectURL(blob);
    var a = h('a', { href: url, download: name });
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }
  function stamp() {
    var d = new Date();
    function p(n) { return (n < 10 ? '0' : '') + n; }
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
  }

  function exportBackup() {
    if (!app.state) return;
    if (app.stale) { toast('Esta ventana quedó desactualizada. Recargá la página.', 'error'); return; }
    var name = 'gg-events-' + app.mode + '-' + stamp() + '.gge.json';
    C.markBackup(app.state);
    download(name, C.makeBackup(app.state), 'application/json');
    save();
    toast('Respaldo descargado: ' + name + '. Guardalo también en un pendrive.');
    render();
  }

  /* ---------- confirmación de cambios de padrón ---------- */

  function confirmRosterChange(newIds, source, extra) {
    var st = app.state;
    var plan = C.planRoster(st, newIds);
    if (!plan.toAdd.length && !plan.toRemove.length) { toast('El padrón ya es exactamente esa lista. No hay cambios.', 'warn'); return Promise.resolve(false); }
    var body = [
      h('p', { text: 'El padrón pasará a tener ' + plan.finalCount + ' números.' }),
      h('ul', null,
        h('li', { text: 'Se agregan ' + plan.toAdd.length + (plan.toAdd.length ? ' (empiezan sin verificar)' : '') + '.' }),
        h('li', { text: 'Se quitan ' + plan.toRemove.length + (plan.toRemove.length ? ': ' + listShort(plan.toRemove) : '') + '.' }),
        plan.removeAccredited.length ? h('li', { text: 'ATENCIÓN: ' + plural(plan.removeAccredited.length, 'número quitado tiene', 'números quitados tienen') +
          ' verificaciones registradas: ' + listShort(plan.removeAccredited) + '. Se pierden y quedan fuera del sorteo. Si vuelven a agregarse, empiezan de cero.' }) : null
      ),
      h('p', { class: 'muted small', text: 'Los números que quedan no se renumeran ni cambian de estado. Todo queda en el registro.' })
    ];
    var danger = plan.removeAccredited.length > 0;
    return ask({ title: 'Confirmar cambio de padrón', body: body, confirm: 'Aplicar', danger: danger, requireText: danger ? 'QUITAR' : null })
      .then(function (r) {
        if (!r.ok) return false;
        return mutate(function (s) {
          if (extra && extra.consecutive) C.setConsecutive(s, newIds.length, { confirmedConsecutive: true, confirmRemovals: danger });
          else C.applyRoster(s, newIds, { confirmRemovals: danger, source: source });
        }, 'Padrón actualizado: ' + plan.finalCount + ' números.');
      });
  }
  function listShort(ids) { return ids.length > 25 ? ids.slice(0, 25).join(', ') + '… (+' + (ids.length - 25) + ')' : ids.join(', '); }

  /* ---------- render general ---------- */

  function render() {
    var st = app.state;
    var banner = $('banner');
    banner.className = 'mode-banner ' + app.mode;
    clear(banner);
    banner.appendChild(h('span', { class: 'lbl-long', text: app.mode === 'ensayo'
      ? 'Modo ensayo · datos ficticios · los resultados no tienen validez'
      : 'Modo real · padrón oficial · el sorteo vale y no se puede repetir' }));
    banner.appendChild(h('span', { class: 'lbl-short', text: app.mode === 'ensayo' ? 'Ensayo · sin validez' : 'Modo real · el sorteo vale' }));
    $('eventName').textContent = st ? st.event.name : '';
    var btnMode = $('btnMode');
    clear(btnMode);
    btnMode.appendChild(h('span', { class: 'lbl-long', text: app.mode === 'ensayo' ? 'Pasar a modo real' : 'Pasar a modo ensayo' }));
    btnMode.appendChild(h('span', { class: 'lbl-short', text: app.mode === 'ensayo' ? 'Modo real' : 'Modo ensayo' }));
    document.title = 'G&G Events · ' + (app.mode === 'ensayo' ? 'ENSAYO' : 'REAL');

    renderAlerts();
    renderTabs();
    var main = $('main');
    clear(main);
    if (app.recovery) { main.appendChild(viewRecovery()); renderFoot(); return; }
    var view = { acreditar: viewAccred, padron: viewRoster, cierre: viewClosure, premios: viewPrizes, respaldo: viewBackup, registro: viewLog }[app.tab];
    main.appendChild(view());
    renderFoot();
    // El buscador recibe el cursor solo al entrar a Acreditar (o tras un número no encontrado),
    // no en cada redibujado: enfocarlo desplazaba la página hasta arriba.
    if (app.tab === 'acreditar' && app.focusSearch) { app.focusSearch = false; focusAccred(); }
  }

  function renderAlerts() {
    var a = $('alerts');
    clear(a);
    if (app.stale) {
      a.appendChild(h('div', { class: 'note bad' },
        h('strong', { text: 'Los datos cambiaron en otra ventana o pestaña. ' }),
        'Para no pisar información, esta ventana dejó de guardar. ',
        h('button', { type: 'button', class: 'btn small', text: 'Recargar', onclick: function () { location.reload(); } })));
    }
    if (app.saveError) a.appendChild(h('div', { class: 'note bad', text: app.saveError }));
  }

  function renderTabs() {
    var nav = $('tabs');
    var prevLeft = nav.scrollLeft;
    var active = null;
    clear(nav);
    TABS.forEach(function (t) {
      var b = h('button', { type: 'button', role: 'tab', 'aria-selected': String(app.tab === t.id), 'aria-label': t.label,
        disabled: !!app.recovery, onclick: function () {
          app.tab = t.id; app.searchMsg = null; app.focusSearch = t.id === 'acreditar'; render();
          window.scrollTo(0, 0); // cada sección empieza arriba, debajo de la cabecera fija
          if (t.id !== 'acreditar') $('main').focus({ preventScroll: true });
        } },
        h('span', { class: t.short ? 'lbl-long' : null, text: t.label }), t.short ? h('span', { class: 'lbl-short', text: t.short }) : null);
      nav.appendChild(b);
      if (app.tab === t.id) active = b;
    });
    keepTabVisible(nav, active, prevLeft);
    syncHeadHeight();
  }

  /**
   * Deja visible la pestaña activa moviendo SOLO la barra en horizontal (nunca la página:
   * scrollIntoView podía desplazarla en vertical por la cabecera fija y scroll-padding-top).
   */
  function keepTabVisible(nav, tab, prevLeft) {
    nav.scrollLeft = prevLeft; // al rearmar la barra no salta al principio
    if (!tab) return;
    var left = tab.offsetLeft - nav.offsetLeft;
    var right = left + tab.offsetWidth;
    if (left < nav.scrollLeft) nav.scrollLeft = Math.max(0, left - 12);
    else if (right > nav.scrollLeft + nav.clientWidth) nav.scrollLeft = right - nav.clientWidth + 12;
  }
  /** Alto de la cabecera fija (celular): el desplazamiento al enfocar no deja controles tapados. */
  function syncHeadHeight() {
    var head = $('stickyHead');
    if (head) document.documentElement.style.setProperty('--head-h', head.offsetHeight + 'px');
  }
  window.addEventListener('resize', syncHeadHeight);

  function renderFoot() {
    var f = $('foot');
    clear(f);
    var st = app.state;
    if (!st) return;
    f.appendChild(h('span', { text: 'Guardado en este navegador: ' + fmt(app.lastSavedAt || st.updatedAt) }));
    f.appendChild(h('span', { text: 'Último respaldo: ' + fmt(st.lastBackupAt) + (st.lastBackupAt && !C.backupIsCurrent(st) ? ' (hay cambios posteriores)' : '') }));
    f.appendChild(h('span', { text: st.closure ? 'Padrón CERRADO ' + fmt(st.closure.closedAt) : 'Padrón abierto' }));
    f.appendChild(h('span', { text: 'G&G-COM-003 · v0.2 · sin conexión' }));
  }

  /* ---------- Acreditar ---------- */

  function viewAccred() {
    var st = app.state;
    var sum = C.summary(st);
    var closedNow = !!st.closure;
    var wrap = h('div', { class: 'accred' });

    var left = h('section', { class: 'card', 'aria-label': 'Buscar número' });
    left.appendChild(h('h2', { text: 'Buscar número' }));
    var input = h('input', { id: 'buscar', type: 'text', inputmode: 'numeric', autocomplete: 'off', placeholder: 'Nº', 'aria-label': 'Número de inscripción', maxlength: '6' });
    var form = h('form', { class: 'search', onsubmit: function (ev) {
      ev.preventDefault();
      var v = input.value.trim();
      if (!/^\d{1,6}$/.test(v)) { app.searchMsg = { bad: true, text: 'Escribí solo el número de inscripción.' }; app.focusSearch = true; render(); return; }
      var n = parseInt(v, 10);
      if (!st.roster.entries[String(n)]) { app.selected = null; app.searchMsg = { bad: true, text: 'El Nº ' + n + ' no está en el padrón oficial. Revisá el Excel de Under-Fit.' }; app.focusSearch = true; render(); return; }
      app.selected = n;
      app.searchMsg = null;
      render();
      var card = $('person');
      if (card) card.focus();
    } }, input, h('button', { class: 'btn', type: 'submit', text: 'Ir' }));
    left.appendChild(form);
    if (!sum.oficial) left.appendChild(h('p', { class: 'note', text: 'Todavía no hay padrón. Cargalo en la pestaña Padrón.' }));
    if (app.searchMsg) left.appendChild(h('p', { class: 'note' + (app.searchMsg.bad ? ' bad' : ''), text: app.searchMsg.text }));

    if (app.selected !== null && st.roster.entries[String(app.selected)]) {
      left.appendChild(personCard(app.selected, closedNow));
    } else {
      left.appendChild(h('p', { class: 'muted small kbd-hint', text: 'Atajos: escribí el número y Enter. Con un número abierto: 1, 2 y 3 marcan cada verificación; Esc vuelve al buscador.' }));
    }
    left.appendChild(h('p', { class: 'note small', text: 'Las tres verificaciones se hacen a mano, mirando el teléfono de la misma persona que presenta el número. No se guardan usuarios ni capturas.' }));
    wrap.appendChild(left);

    var right = h('section', { 'aria-label': 'Estado del padrón' });
    right.appendChild(statsRow(sum));
    var filters = [['todos', 'Todos', sum.oficial], ['pendiente', 'Pendientes', sum.pendientes], ['parcial', 'En verificación', sum.parciales],
      ['habilitado', 'Habilitados', sum.habilitados], ['excluido', 'Excluidos', sum.excluidos]];
    right.appendChild(h('div', { class: 'filters', role: 'group', 'aria-label': 'Filtrar' }, filters.map(function (f) {
      return h('button', { type: 'button', 'aria-pressed': String(app.filter === f[0]), text: f[1] + ' (' + f[2] + ')',
        onclick: function () { app.filter = f[0]; render(); } });
    })));
    var cells = h('div', { class: 'cells' });
    C.sortedIds(st).forEach(function (n) {
      var e = st.roster.entries[String(n)];
      var s = C.statusOf(e);
      if (app.filter !== 'todos' && app.filter !== s) return;
      cells.appendChild(h('button', { type: 'button', class: 'cell st-' + s + (app.selected === n ? ' sel' : ''),
        'aria-label': 'Nº ' + n + ': ' + C.STATUS_LABELS[s] + ' (' + C.describeChecks(e) + ')',
        onclick: function () { app.selected = n; app.searchMsg = null; render(); var c = $('person'); if (c) c.focus(); } },
        String(n), h('span', { class: 'dots', 'aria-hidden': 'true' }, C.CHECKS.map(function (c) { return h('i', { class: e[c] ? 'on' : '' }); }))));
    });
    right.appendChild(cells);
    right.appendChild(h('div', { class: 'legend' }, 'Puntos: presente · sigue a G&G · sigue a Under-Fit. ',
      h('span', { class: 'chip st-habilitado', text: 'Habilitado = las tres' }),
      h('span', { class: 'chip st-parcial', text: 'En verificación' }),
      h('span', { class: 'chip st-excluido', text: 'Excluido' })));
    wrap.appendChild(right);
    return wrap;
  }

  function personCard(n, closedNow) {
    var st = app.state;
    var e = st.roster.entries[String(n)];
    var s = C.statusOf(e);
    var card = h('div', { id: 'person', class: 'person', tabindex: '-1', 'aria-label': 'Número ' + n });
    card.appendChild(h('div', { class: 'person-num' }, h('span', { text: n }), h('span', { class: 'chip st-' + s, text: C.STATUS_LABELS[s] })));
    if (closedNow) card.appendChild(h('p', { class: 'note', text: 'Padrón cerrado: las verificaciones quedaron congeladas.' }));
    var toggles = h('div', { class: 'toggles' });
    C.CHECKS.forEach(function (c, i) {
      toggles.appendChild(h('button', { type: 'button', class: 'toggle', 'aria-pressed': String(!!e[c]), disabled: closedNow || e.excluido,
        'data-check': c, onclick: function () { toggleCheck(n, c); } },
        h('span', { class: 'box', 'aria-hidden': 'true' }), h('span', { text: C.CHECK_LABELS[c], style: null }),
        h('span', { class: 'key', 'aria-hidden': 'true', text: String(i + 1) })));
    });
    card.appendChild(toggles);
    if (e.excluido) card.appendChild(h('p', { class: 'note bad', text: 'Excluido · motivo: ' + e.motivo }));
    card.appendChild(h('div', { class: 'row' },
      e.excluido
        ? h('button', { type: 'button', class: 'btn ghost', text: 'Quitar exclusión', disabled: closedNow,
          onclick: function () { mutate(function (s2) { C.setExcluded(s2, n, false); }, 'Nº ' + n + ' vuelve a estar incluido.'); } })
        : h('button', { type: 'button', class: 'btn ghost', text: 'Excluir…', disabled: closedNow, onclick: function () {
          ask({ title: 'Excluir Nº ' + n, body: 'Queda fuera del conjunto elegible. Indicá el motivo (sin datos personales).', input: 'Motivo', confirm: 'Excluir', danger: true })
            .then(function (r) { if (r.ok) mutate(function (s2) { C.setExcluded(s2, n, true, r.value); }, 'Nº ' + n + ' excluido.'); });
        } }),
      h('span', { class: 'muted small', text: 'Última modificación: ' + fmt(e.updatedAt) })));
    return card;
  }

  function toggleCheck(n, c) {
    var e = app.state.roster.entries[String(n)];
    if (!e) return;
    mutate(function (s) { C.setCheck(s, n, c, !e[c]); });
    var card = $('person');
    var btn = card && card.querySelector('[data-check="' + c + '"]');
    if (btn) btn.focus(); else if (card) card.focus();
  }

  function focusAccred() {
    var active = document.activeElement;
    if (active && active !== document.body && active.id !== 'main') return;
    var input = $('buscar');
    if (input && app.selected === null) input.focus();
  }

  function statsRow(sum) {
    function stat(v, label, cls) { return h('div', { class: 'stat ' + (cls || '') }, h('b', { text: v }), h('span', { text: label })); }
    return h('div', { class: 'stats' },
      stat(sum.oficial, 'Total en padrón'),
      stat(sum.presentes, 'Presentes'),
      stat(sum.habilitados, 'Habilitados', 'st-habilitado'),
      stat(sum.parciales, 'En verificación', 'st-parcial'),
      stat(sum.pendientes, 'Pendientes'),
      stat(sum.excluidos, 'Excluidos', 'st-excluido'));
  }

  /* ---------- Padrón ---------- */

  function viewRoster() {
    var st = app.state;
    var sum = C.summary(st);
    var closedNow = !!st.closure;
    var root = h('div');
    root.appendChild(h('h2', { text: 'Padrón oficial por número' }));
    root.appendChild(h('p', { class: 'muted', text: 'Se cargan solo números de inscripción. Los nombres quedan en el Excel de Under-Fit: acá no se guardan nombres, apellidos ni usuarios de Instagram.' }));
    if (closedNow) root.appendChild(h('p', { class: 'note', text: 'El padrón está cerrado desde ' + fmt(st.closure.closedAt) + '. Para cambiarlo hay que reabrirlo en Cierre (solo si todavía no hay resultados).' }));
    root.appendChild(statsRow(sum));
    if (sum.warnings.length) root.appendChild(h('div', { class: 'note' }, sum.warnings.map(function (w) { return h('div', { text: w }); }),
      sum.huecos.length ? h('div', { class: 'small muted', text: 'Números que faltan (primeros ' + sum.huecos.length + '): ' + sum.huecos.join(', ') }) : null));

    var grid = h('div', { class: 'grid2' });

    // Evento y total oficial
    var evName = h('input', { type: 'text', value: st.event.name, maxlength: '120', disabled: closedNow, 'aria-label': 'Nombre del evento' });
    var total = h('input', { type: 'number', min: '1', step: '1', value: st.roster.declaredTotal === null ? '' : st.roster.declaredTotal, disabled: closedNow, 'aria-label': 'Total oficial de inscriptos' });
    grid.appendChild(h('section', { class: 'card' },
      h('h3', { text: 'Evento y total oficial' }),
      h('label', { class: 'field' }, h('span', { text: 'Nombre del evento (se ve en la pantalla pública)' }), evName),
      h('label', { class: 'field' }, h('span', { text: 'Total de inscriptos según el Excel oficial (para controlar)' }), total),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', text: 'Guardar', disabled: closedNow, onclick: function () {
        var t = total.value.trim();
        if (t !== '' && !/^\d+$/.test(t)) { toast('El total tiene que ser un número entero.', 'error'); return; }
        mutate(function (s) {
          if (evName.value.trim() !== s.event.name) C.setEventName(s, evName.value);
          var n = t === '' ? null : parseInt(t, 10);
          if (n !== s.roster.declaredTotal) C.setDeclaredTotal(s, n);
        }, 'Guardado.');
      } }))));

    // Opción A: consecutivo
    var conf = h('input', { type: 'checkbox', disabled: closedNow });
    var nInput = h('input', { type: 'number', min: '1', step: '1', 'aria-label': 'Cantidad de inscriptos', disabled: closedNow,
      value: st.roster.declaredTotal || (sum.oficial || '') });
    grid.appendChild(h('section', { class: 'card' },
      h('h3', { text: 'Opción A · Numeración consecutiva 1..N' }),
      h('p', { class: 'small muted', text: 'Solo si el Excel numera de 1 a N sin saltos. Al ampliar (por ejemplo de 105 a 140) se conservan las acreditaciones y los nuevos empiezan sin verificar.' }),
      h('label', { class: 'check' }, conf, h('span', { text: 'Confirmo que el Excel de Under-Fit usa numeración consecutiva desde 1, sin saltos ni bajas.' })),
      h('div', { class: 'row' }, h('span', { text: 'Cantidad N:' }), nInput,
        h('button', { type: 'button', class: 'btn', text: 'Aplicar 1..N', disabled: closedNow, onclick: function () {
          if (!conf.checked) { toast('Primero confirmá que la numeración es consecutiva desde 1.', 'error'); return; }
          var v = nInput.value.trim();
          if (!/^\d+$/.test(v) || parseInt(v, 10) < 1 || parseInt(v, 10) > C.MAX_ID) { toast('La cantidad tiene que ser un entero entre 1 y ' + C.MAX_ID + '.', 'error'); return; }
          confirmRosterChange(C.consecutiveIds(parseInt(v, 10)), 'consecutivo', { consecutive: true });
        } }))));

    // Opción B: pegar lista
    var ta = h('textarea', { 'aria-label': 'Números válidos', placeholder: 'Pegá acá la columna de números del Excel (un número por línea).', disabled: closedNow });
    if (app.rosterPreview) ta.value = app.rosterPreview.text;
    var cardB = h('section', { class: 'card' },
      h('h3', { text: 'Opción B · Pegar números válidos' }),
      h('p', { class: 'small muted', text: 'Para numeraciones con saltos o bajas. Copiá solo la columna del número en Excel y pegala. También sirve un CSV con solo números. El padrón pasa a ser exactamente esta lista.' }),
      ta,
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn ghost', text: 'Revisar lista', disabled: closedNow, onclick: function () {
        var p = C.parseIdList(ta.value);
        app.rosterPreview = { text: ta.value, parsed: p, plan: C.planRoster(st, p.valid) };
        render();
      } })));
    if (app.rosterPreview && !closedNow) cardB.appendChild(rosterPreviewBox());
    grid.appendChild(cardB);

    // Dar de baja
    var bajas = h('input', { type: 'text', placeholder: 'Ej.: 12, 48', 'aria-label': 'Números a dar de baja', disabled: closedNow });
    grid.appendChild(h('section', { class: 'card' },
      h('h3', { text: 'Dar de baja números' }),
      h('p', { class: 'small muted', text: 'Para bajas del Excel. No se renumera a nadie. Si el número tenía verificaciones, se pide confirmación y queda registrado.' }),
      h('div', { class: 'row' }, bajas, h('button', { type: 'button', class: 'btn ghost', text: 'Dar de baja…', disabled: closedNow, onclick: function () {
        var p = C.parseIdList(bajas.value);
        if (p.invalid.length) { toast('Valores no válidos: ' + p.invalid.join(', '), 'error'); return; }
        if (!p.valid.length) { toast('Escribí al menos un número.', 'error'); return; }
        var missing = p.valid.filter(function (n) { return !st.roster.entries[String(n)]; });
        if (missing.length) { toast('No están en el padrón: ' + missing.join(', '), 'error'); return; }
        var drop = {};
        p.valid.forEach(function (n) { drop[n] = true; });
        confirmRosterChange(C.sortedIds(st).filter(function (n) { return !drop[n]; }), st.roster.source || 'lista');
      } }))));

    if (app.mode === 'ensayo') {
      var fakeN = h('input', { type: 'number', min: '9', step: '1', value: '120', 'aria-label': 'Cantidad ficticia', disabled: closedNow });
      grid.appendChild(h('section', { class: 'card warn' },
        h('h3', { text: 'Solo ensayo · datos ficticios' }),
        h('p', { class: 'small muted', text: 'Genera números 1..N con verificaciones al azar para practicar. Reemplaza el padrón de ensayo.' }),
        h('div', { class: 'row' }, fakeN, h('button', { type: 'button', class: 'btn ghost', text: 'Cargar ficticios', disabled: closedNow, onclick: function () {
          var v = parseInt(fakeN.value, 10);
          if (!(v >= 1 && v <= 2000)) { toast('Elegí entre 1 y 2000.', 'error'); return; }
          ask({ title: 'Cargar datos ficticios', body: 'Se reemplaza el padrón de ENSAYO por ' + v + ' números ficticios.', confirm: 'Cargar' })
            .then(function (r) { if (r.ok) mutate(function (s) { C.loadFakeData(s, v); }, 'Cargados ' + v + ' números ficticios.'); });
        } })),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn danger', text: 'Borrar todo el ensayo…', onclick: function () {
          ask({ title: 'Borrar todo el ensayo', body: 'Se borran padrón, cierre, sorteo y registro del modo ENSAYO. El modo real no se toca.', requireText: 'BORRAR', danger: true, confirm: 'Borrar' })
            .then(function (r) {
              if (!r.ok) return;
              app.state = C.newState('ensayo');
              app.selected = null;
              app.rosterPreview = null;
              save();
              toast('Ensayo reiniciado.');
              render();
            });
        } }))));
    }
    root.appendChild(grid);
    return root;
  }

  function rosterPreviewBox() {
    var pv = app.rosterPreview;
    var p = pv.parsed;
    var plan = C.planRoster(app.state, p.valid);
    var hasIssues = p.invalid.length > 0 || p.duplicates.length > 0;
    var ack = h('input', { type: 'checkbox' });
    var box = h('div', { class: 'note' + (hasIssues ? ' bad' : ' good') },
      h('strong', { text: 'Revisión: ' + p.valid.length + ' números válidos de ' + p.tokens + ' valores.' }),
      h('ul', null,
        p.valid.length ? h('li', { text: 'Rango: ' + Math.min.apply(null, p.valid) + ' a ' + Math.max.apply(null, p.valid) + '.' }) : null,
        p.invalid.length ? h('li', { text: 'No válidos (se ignoran): ' + listShort(p.invalid) }) : null,
        p.duplicates.length ? h('li', { text: 'Repetidos (cuentan una vez; revisá el Excel): ' + listShort(p.duplicates) }) : null,
        h('li', { text: 'Se agregan ' + plan.toAdd.length + ', se quitan ' + plan.toRemove.length +
          (plan.removeAccredited.length ? ' (' + plan.removeAccredited.length + ' con verificaciones: ' + listShort(plan.removeAccredited) + ')' : '') + '.' }),
        app.state.roster.declaredTotal !== null && app.state.roster.declaredTotal !== p.valid.length
          ? h('li', { text: 'Ojo: el total oficial declarado es ' + app.state.roster.declaredTotal + '.' }) : null),
      hasIssues ? h('label', { class: 'check' }, ack, h('span', { text: 'Revisé las advertencias contra el Excel oficial.' })) : null,
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', text: 'Aplicar esta lista', disabled: !p.valid.length, onclick: function () {
          if (hasIssues && !ack.checked) { toast('Marcá que revisaste las advertencias.', 'error'); return; }
          confirmRosterChange(p.valid, 'lista pegada').then(function (ok) { if (ok) { app.rosterPreview = null; render(); } });
        } }),
        h('button', { type: 'button', class: 'btn ghost', text: 'Descartar', onclick: function () { app.rosterPreview = null; render(); } })));
    return box;
  }

  /* ---------- Cierre ---------- */

  function viewClosure() {
    var st = app.state;
    var sum = C.summary(st);
    var root = h('div');
    root.appendChild(h('h2', { text: 'Cierre del padrón' }));
    if (st.closure) {
      var c = st.closure;
      root.appendChild(h('div', { class: 'note good' }, h('strong', { text: 'Padrón cerrado el ' + fmt(c.closedAt) + ' · ' }),
        'Los números habilitados y los premios quedaron congelados.'));
      root.appendChild(statsRow({ oficial: c.counts.oficial, presentes: c.counts.presentes, habilitados: c.counts.habilitados,
        parciales: c.counts.parciales, pendientes: c.counts.pendientes, excluidos: c.counts.excluidos }));
      root.appendChild(h('section', { class: 'card' },
        h('h3', { text: 'Conjunto elegible congelado (' + c.eligible.length + ')' }),
        h('div', { class: 'ids' }, c.eligible.map(function (n) { return h('span', { text: n }); })),
        h('p', { class: 'small muted', style: null }, 'Huella SHA-256 (habilitados + premios): ', h('span', { class: 'mono', text: c.hash }))));
      root.appendChild(h('section', { class: 'card' },
        h('h3', { text: 'Reabrir' }),
        h('p', { class: 'small muted', text: st.results.length ? 'No se puede reabrir: ya hay resultados registrados.' : 'Solo si el organizador detecta un error antes de entregar premios. Queda registrado con motivo.' }),
        h('button', { type: 'button', class: 'btn ghost', text: 'Reabrir padrón…', disabled: st.results.length > 0, onclick: function () {
          ask({ title: 'Reabrir padrón', body: 'Se descongela el padrón para corregirlo. Después hay que volver a respaldar y cerrar.', input: 'Motivo', danger: true, confirm: 'Reabrir' })
            .then(function (r) { if (r.ok) mutate(function (s) { C.reopenRoster(s, r.value); }, 'Padrón reabierto.'); });
        } })));
      return root;
    }
    root.appendChild(statsRow(sum));
    var warns = sum.warnings.slice();
    if (sum.pendientes) warns.push(plural(sum.pendientes, 'número sigue pendiente', 'números siguen pendientes') + ' (quedan fuera).');
    if (sum.parciales) warns.push(plural(sum.parciales, 'número tiene', 'números tienen') + ' verificaciones incompletas (quedan fuera).');
    if (sum.habilitados < st.prizes.length) warns.push('Hay ' + sum.habilitados + ' habilitados y ' + st.prizes.length + ' premios: el sorteo quedaría bloqueado.');
    if (warns.length) root.appendChild(h('div', { class: 'note' }, warns.map(function (w) { return h('div', { text: w }); })));

    var backupOk = C.backupIsCurrent(st);
    var orgOk = h('input', { type: 'checkbox' });
    root.appendChild(h('section', { class: 'card' },
      h('h3', { text: 'Pasos para cerrar' }),
      h('div', { class: 'stack' },
        h('div', { class: 'row' }, h('strong', { text: '1.' }),
          h('button', { type: 'button', class: 'btn ghost', text: 'Descargar respaldo previo al cierre', onclick: exportBackup }),
          h('span', { class: 'small ' + (backupOk ? '' : 'muted'), text: backupOk ? '✓ Respaldo al día (' + fmt(st.lastBackupAt) + ')' : 'Pendiente: no hay respaldo del estado actual.' })),
        h('div', { class: 'row' }, h('strong', { text: '2.' }),
          h('label', { class: 'check' }, orgOk, h('span', { text: 'Confirmé con el organizador la lista final: ' + sum.oficial + ' números, ' + sum.habilitados + ' habilitados, ' + sum.excluidos + ' excluidos.' }))),
        h('div', { class: 'row' }, h('strong', { text: '3.' }),
          h('button', { type: 'button', class: 'btn', text: 'Cerrar padrón…', disabled: !backupOk || !sum.oficial, onclick: function () {
            if (!orgOk.checked) { toast('Falta confirmar la lista final con el organizador.', 'error'); return; }
            ask({ title: 'Cerrar padrón', danger: true, requireText: 'CERRAR', confirm: 'Cerrar padrón',
              body: h('div', null, h('p', { text: 'Se congelan ' + sum.habilitados + ' números habilitados y los ' + st.prizes.length + ' premios. Después no se puede acreditar ni editar el padrón.' }),
                h('p', { class: 'muted small', text: 'El sorteo solo usa este conjunto congelado, nunca el rango completo.' })) })
              .then(function (r) { if (r.ok) mutate(function (s) { C.closeRoster(s, { organizerConfirmed: true }); }, 'Padrón cerrado.'); });
          } })))));
    return root;
  }

  /* ---------- Premios y resultados ---------- */

  function viewPrizes() {
    var st = app.state;
    var root = h('div');
    root.appendChild(h('h2', { text: 'Premios y resultados' }));
    var grid = h('div', { class: 'grid2' });

    // Lista de premios
    var prizes = st.closure ? st.closure.prizes : st.prizes;
    var pc = h('section', { class: 'card' }, h('h3', { text: 'Premios (' + prizes.length + ') · orden de entrega' }));
    if (st.closure) {
      pc.appendChild(h('p', { class: 'small muted', text: 'Congelados con el cierre del padrón.' }));
      pc.appendChild(h('ol', { class: 'prize-list' }, prizes.map(function (p, i) { return h('li', null, pos(i + 1), h('span', { text: p.name })); })));
    } else {
      pc.appendChild(h('p', { class: 'small muted', text: 'Se pueden renombrar y ordenar hasta el cierre. El orden define qué premio corresponde a cada extracción.' }));
      var inputs = [];
      st.prizes.forEach(function (p, i) {
        var inp = h('input', { type: 'text', value: p.name, maxlength: '120', 'aria-label': 'Premio ' + (i + 1) });
        inputs.push(inp);
        pc.appendChild(h('div', { class: 'prize-edit' }, pos(i + 1), inp,
          h('button', { type: 'button', class: 'btn ghost small', text: '↑', 'aria-label': 'Subir', disabled: i === 0, onclick: function () { mutate(function (s) { C.movePrize(s, i, -1); }); } }),
          h('button', { type: 'button', class: 'btn ghost small', text: '↓', 'aria-label': 'Bajar', disabled: i === st.prizes.length - 1, onclick: function () { mutate(function (s) { C.movePrize(s, i, 1); }); } })));
      });
      pc.appendChild(h('button', { type: 'button', class: 'btn', text: 'Guardar nombres', onclick: function () {
        mutate(function (s) { inputs.forEach(function (inp, i) { if (inp.value.trim() !== s.prizes[i].name) C.renamePrize(s, i, inp.value); }); }, 'Premios guardados.');
      } }));
      pc.appendChild(h('p', { class: 'small muted', text: 'Esta herramienta no crea cupones ni toca stock ni la web.' }));
    }
    grid.appendChild(pc);

    // Sorteo
    grid.appendChild(drawCard());
    root.appendChild(grid);

    // Resultados
    if (st.results.length) root.appendChild(resultsCard());
    if (st.closure && !st.draw && st.results.length < st.closure.prizes.length) root.appendChild(manualCard());
    return root;
  }

  function drawCard() {
    var st = app.state;
    var card = h('section', { class: 'card' }, h('h3', { text: 'Sorteo' }));
    var chk = C.drawAllowed(st);
    if (st.draw) {
      var d = st.draw;
      card.appendChild(h('p', null, 'Realizado el ' + fmt(d.at) + ' sobre ' + d.poolSize + ' habilitados.'));
      card.appendChild(h('p', { class: 'small muted' }, 'Método: ' + d.method + '. Huella del padrón: ', h('span', { class: 'mono', text: d.rosterHash.slice(0, 16) + '…' })));
      card.appendChild(h('p', { class: 'small', text: 'Suplentes en orden: ' + (d.alternates.length ? d.alternates.join(', ') : 'ninguno') +
        (d.alternates.length < d.alternatesRequested ? ' (se pidieron ' + d.alternatesRequested + '; no había más habilitados)' : '') }));
      if (app.mode === 'ensayo') {
        card.appendChild(h('button', { type: 'button', class: 'btn ghost', text: 'Descartar ensayo y volver a practicar…', onclick: function () {
          ask({ title: 'Descartar ensayo', body: 'El resultado de este ensayo queda en el registro y se borra de la pantalla.', confirm: 'Descartar' })
            .then(function (r) { if (r.ok) mutate(function (s) { C.discardRehearsal(s); }, 'Ensayo descartado.'); });
        } }));
      }
      return card;
    }
    var alt = h('input', { type: 'number', min: '0', max: String(C.MAX_ALTERNATES), step: '1', value: '5', 'aria-label': 'Cantidad de suplentes' });
    card.appendChild(h('p', { class: 'small muted', text: 'Sin reemplazo, solo entre los habilitados del padrón cerrado, con azar criptográfico del navegador. Una oportunidad por inscripción. No se puede repetir por preferencias.' }));
    if (!chk.ok && chk.code !== 'YA_HAY') card.appendChild(h('p', { class: 'note' + (chk.code === 'INSUFICIENTES' ? ' bad' : ''), text: chk.reason }));
    card.appendChild(h('div', { class: 'row' }, h('span', { text: 'Suplentes:' }), alt));
    var sortear = h('button', { type: 'button', id: 'btnSortear', class: 'btn sortear' + (app.mode === 'ensayo' ? '' : ' danger'),
      text: app.mode === 'ensayo' ? 'SORTEAR (ensayo)' : 'SORTEAR', disabled: true, onclick: function () {
        if (!confirmBox.checked) return;
        var a = parseInt(alt.value, 10);
        if (!(a >= 0 && a <= C.MAX_ALTERNATES)) { toast('Suplentes: entre 0 y ' + C.MAX_ALTERNATES + '.', 'error'); return; }
        mutate(function (s) { C.runDraw(s, { alternates: a }); }, 'Sorteo registrado. Revelalo de a uno en la pantalla pública.');
      } });
    var confirmBox = h('input', { type: 'checkbox', id: 'confirmarSorteo', disabled: !chk.ok,
      onchange: function () { sortear.disabled = !confirmBox.checked; } });
    card.appendChild(h('label', { class: 'check confirm-draw' }, confirmBox, h('span', { text: 'Confirmo que el padrón está cerrado y quiero sortear ' +
      st.prizes.length + ' premios entre ' + (st.closure ? st.closure.eligible.length : 0) + ' habilitados. ' +
      (app.mode === 'ensayo' ? 'Es un ensayo: se puede descartar.' : 'Es el sorteo real: no se puede repetir ni descartar.') })));
    card.appendChild(sortear);
    return card;
  }

  function resultsCard() {
    var st = app.state;
    var next = C.nextToReveal(st);
    var card = h('section', { class: 'card' });
    card.appendChild(h('h3', { text: 'Resultados' + (app.mode === 'ensayo' ? ' (ENSAYO, sin validez)' : '') }));
    card.appendChild(h('p', { class: 'small muted', text: 'Para identificar a la persona, el organizador busca el número en el Excel de Under-Fit. La pantalla pública muestra solo premio y número.' }));
    var tbl = h('table', { class: 'results-table' });
    tbl.appendChild(h('thead', null, h('tr', null, ['#', 'Premio', 'Nº', 'Origen', 'En pantalla', 'Entregado', ''].map(function (t) { return h('th', { text: t }); }))));
    var tb = h('tbody');
    st.results.forEach(function (r, i) {
      var cb = h('input', { type: 'checkbox', checked: r.delivered, 'aria-label': 'Entregado ' + r.prize, onchange: function () {
        mutate(function (s) { C.setDelivered(s, i, cb.checked); });
      } });
      tb.appendChild(h('tr', null,
        h('td', null, pos(i + 1)), h('td', { text: r.prize }), h('td', { class: 'num', text: r.id }),
        h('td', { class: 'small', text: r.source + (r.note ? ' · ' + r.note : '') }),
        h('td', { text: C.isRevealed(st, i) ? 'sí' : '—' }),
        h('td', null, h('label', { class: 'check' }, cb, h('span', { class: 'small muted', text: r.deliveredAt ? fmt(r.deliveredAt) : '' }))),
        h('td', null, st.draw ? h('button', { type: 'button', class: 'btn ghost small', text: 'Suplente…', disabled: r.delivered, onclick: function () {
          var d = st.draw;
          if (d.usedAlternates >= d.alternates.length) { toast('No quedan suplentes.', 'error'); return; }
          ask({ title: 'Sustituir Nº ' + r.id, danger: true, input: 'Motivo según las bases',
            body: r.prize + ': el Nº ' + r.id + ' se reemplaza por el próximo suplente, Nº ' + d.alternates[d.usedAlternates] + '.', confirm: 'Sustituir' })
            .then(function (x) { if (x.ok) mutate(function (s) { C.substitute(s, i, x.value); }, 'Sustitución registrada.'); });
        } }) : null)));
    });
    tbl.appendChild(tb);
    card.appendChild(tbl);
    if (st.draw && st.draw.substitutions.length) {
      card.appendChild(h('p', { class: 'small muted', text: 'Sustituciones: ' + st.draw.substitutions.map(function (s) {
        return 'premio ' + (s.prizeIndex + 1) + ': ' + s.from + '→' + s.to + ' (' + s.reason + ')'; }).join(' · ') }));
    }
    card.appendChild(h('div', { class: 'row' },
      h('strong', { text: 'Pantalla pública (del 9 al 1): ' + st.revealedPrizes.length + ' de ' + st.results.length }),
      h('button', { type: 'button', class: 'btn', text: next ? 'Revelar puesto ' + positionOf(st, next.prizeId) : 'Todo revelado', disabled: !next,
        onclick: function () { mutate(function (s) { C.revealNext(s); }); } }),
      h('button', { type: 'button', class: 'btn ghost', text: 'Ocultar último', disabled: !st.revealedPrizes.length,
        onclick: function () { mutate(function (s) { C.hideLast(s); }); } }),
      h('button', { type: 'button', class: 'btn ghost', text: 'Ocultar todo', disabled: !st.revealedPrizes.length,
        onclick: function () { mutate(function (s) { C.hideAll(s); }); } }),
      h('button', { type: 'button', class: 'btn ghost', text: 'Abrir pantalla pública', onclick: openPublic })));
    return card;
  }

  function positionOf(st, prizeId) {
    var list = st.closure ? st.closure.prizes : st.prizes;
    for (var i = 0; i < list.length; i++) if (list[i].id === prizeId) return i + 1;
    return '';
  }

  function manualCard() {
    var st = app.state;
    var awarded = {};
    st.results.forEach(function (r) { awarded[r.prizeId] = true; });
    var sel = h('select', { 'aria-label': 'Premio' });
    st.closure.prizes.forEach(function (p, i) { if (!awarded[p.id]) sel.appendChild(h('option', { value: String(i), text: (i + 1) + '. ' + p.name })); });
    var num = h('input', { type: 'text', inputmode: 'numeric', placeholder: 'Nº', 'aria-label': 'Número', maxlength: '6' });
    var note = h('input', { type: 'text', placeholder: 'Criterio o resultado (ej.: 1.º puesto, jurado)', maxlength: '120', 'aria-label': 'Criterio' });
    return h('section', { class: 'card' },
      h('h3', { text: 'Adjudicación sin azar (concurso con reglas acordadas)' }),
      h('p', { class: 'small muted', text: 'Alternativa al sorteo si el organizador define un concurso por habilidad o jurado. Solo números habilitados del padrón cerrado; un premio por número.' }),
      h('div', { class: 'row' }, sel, num, note, h('button', { type: 'button', class: 'btn', text: 'Adjudicar…', onclick: function () {
        if (!/^\d{1,6}$/.test(num.value.trim())) { toast('Número inválido.', 'error'); return; }
        var n = parseInt(num.value.trim(), 10);
        var idx = parseInt(sel.value, 10);
        ask({ title: 'Adjudicar premio', body: st.closure.prizes[idx].name + ' → Nº ' + n + '. Criterio: ' + C.cleanText(note.value), confirm: 'Adjudicar' })
          .then(function (r) { if (r.ok) mutate(function (s) { C.manualAward(s, idx, n, note.value); }, 'Premio adjudicado.'); });
      } })));
  }

  /* ---------- Respaldo ---------- */

  function viewBackup() {
    var st = app.state;
    var root = h('div');
    root.appendChild(h('h2', { text: 'Respaldo y exportación' }));
    root.appendChild(h('p', { class: 'muted', text: 'Los datos se guardan solo en este navegador de esta computadora. Descargá un respaldo cada tanto y antes del cierre, y copialo a un pendrive. Los archivos tienen datos privados del evento: no los subas a Git, Notion, chats ni servicios de IA.' }));
    var grid = h('div', { class: 'grid2' });
    grid.appendChild(h('section', { class: 'card' },
      h('h3', { text: 'Descargar' }),
      h('div', { class: 'stack' },
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', text: 'Respaldo completo (.gge.json)', onclick: exportBackup })),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn ghost', text: 'Padrón y estados (CSV para Excel)', onclick: function () {
          download('gg-events-' + app.mode + '-padron-' + stamp() + '.csv', C.rosterCsv(st), 'text/csv;charset=utf-8');
        } })),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn ghost', text: 'Resultados (CSV para Excel)', disabled: !st.results.length, onclick: function () {
          download('gg-events-' + app.mode + '-resultados-' + stamp() + '.csv', C.resultsCsv(st), 'text/csv;charset=utf-8');
        } }))),
      h('p', { class: 'small muted', text: 'Último respaldo: ' + fmt(st.lastBackupAt) + (st.lastBackupAt && !C.backupIsCurrent(st) ? ' · hubo cambios después' : '') })));

    var file = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'Archivo de respaldo', onchange: function () {
      var f = file.files && file.files[0];
      if (!f) return;
      if (f.size > 20 * 1024 * 1024) { toast('Archivo demasiado grande.', 'error'); return; }
      var reader = new FileReader();
      reader.onload = function () {
        try { app.importPreview = { name: f.name, state: C.readBackup(String(reader.result)) }; }
        catch (e) { app.importPreview = null; toast(e.message, 'error'); }
        render();
      };
      reader.onerror = function () { toast('No se pudo leer el archivo.', 'error'); };
      reader.readAsText(f);
    } });
    var imp = h('section', { class: 'card' }, h('h3', { text: 'Restaurar respaldo' }),
      h('p', { class: 'small muted', text: 'Se valida la suma de verificación y la coherencia antes de cargarlo. Un archivo dañado o modificado se rechaza.' }), file);
    if (app.importPreview) imp.appendChild(importPreviewBox());
    grid.appendChild(imp);

    grid.appendChild(h('section', { class: 'card' },
      h('h3', { text: 'Deshacer el último cambio' }),
      h('p', { class: 'small muted', text: 'Cada vez que se guarda, el estado anterior queda en una copia automática. Sirve para deshacer un solo paso (por ejemplo, un toque equivocado).' }),
      h('button', { type: 'button', class: 'btn ghost', text: 'Volver al estado anterior…', onclick: restorePrev })));
    root.appendChild(grid);
    return root;
  }

  function importPreviewBox() {
    var s = app.importPreview.state;
    var sum = C.summary(s);
    var otherMode = s.mode !== app.mode;
    return h('div', { class: 'note good' },
      h('strong', { text: 'Respaldo válido: ' + app.importPreview.name }),
      h('ul', null,
        h('li', { text: 'Modo: ' + s.mode.toUpperCase() + (otherMode ? ' (se cambiará a ese modo)' : '') }),
        h('li', { text: 'Evento: ' + s.event.name }),
        h('li', { text: sum.oficial + ' números · ' + sum.habilitados + ' habilitados · ' + (s.closure ? 'cerrado' : 'abierto') + ' · ' + s.results.length + ' resultados' }),
        h('li', { text: 'Última modificación: ' + fmt(s.updatedAt) })),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn danger', text: 'Reemplazar los datos de ' + s.mode.toUpperCase() + '…', onclick: function () {
          ask({ title: 'Restaurar respaldo', danger: true, requireText: 'RESTAURAR', confirm: 'Restaurar',
            body: 'Se reemplazan los datos actuales del modo ' + s.mode.toUpperCase() + ' por los del respaldo. Los actuales quedan en la copia automática (Deshacer).' })
            .then(function (r) {
              if (!r.ok) return;
              if (app.stale) { toast('Esta ventana quedó desactualizada. Recargá la página.', 'error'); return; }
              if (otherMode) loadMode(s.mode);
              if (app.recovery) keepDamaged();
              app.state = s;
              app.recovery = null;
              C.addLog(app.state, 'respaldo', 'Restaurado desde ' + C.cleanText(app.importPreview.name));
              app.importPreview = null;
              if (save()) toast('Respaldo restaurado.');
              render();
            });
        } }),
        h('button', { type: 'button', class: 'btn ghost', text: 'Cancelar', onclick: function () { app.importPreview = null; render(); } })));
  }

  function restorePrev() {
    var raw;
    try { raw = localStorage.getItem(keyPrev(app.mode)); } catch (e) { raw = null; }
    if (!raw) { toast('No hay copia automática anterior.', 'warn'); return; }
    var obj;
    try { obj = C.migrate(JSON.parse(raw)); } catch (e) { toast('La copia automática está dañada.', 'error'); return; }
    var problems = C.validateState(obj);
    if (problems.length || obj.mode !== app.mode) { toast('La copia automática no es válida: ' + problems.slice(0, 2).join(' '), 'error'); return; }
    var last = obj.log.length ? obj.log[obj.log.length - 1] : null;
    ask({ title: 'Volver al estado anterior', danger: true, confirm: 'Volver',
      body: 'Se vuelve al estado guardado el ' + fmt(obj.updatedAt) + (last ? ' (último movimiento: ' + last.detail + ')' : '') + '. El estado actual queda como copia automática.' })
      .then(function (r) {
        if (!r.ok) return;
        if (app.stale) { toast('Esta ventana quedó desactualizada. Recargá la página.', 'error'); return; }
        app.state = obj;
        app.recovery = null;
        C.addLog(app.state, 'respaldo', 'Se volvió al estado anterior (copia automática)');
        if (save()) toast('Listo: se volvió al estado anterior.');
        render();
      });
  }

  /* ---------- Recuperación ---------- */

  function viewRecovery() {
    var rec = app.recovery;
    var root = h('section', { class: 'card danger' });
    root.appendChild(h('h2', { text: 'Modo de recuperación' }));
    root.appendChild(h('p', { text: 'Los datos guardados del modo ' + app.mode.toUpperCase() + ' no pasaron la validación. No se modificó nada.' }));
    root.appendChild(h('ul', null, rec.problems.slice(0, 8).map(function (p) { return h('li', { text: p }); })));
    root.appendChild(h('p', { text: 'Opciones, en este orden:' }));
    var file = h('input', { type: 'file', accept: '.json,application/json', onchange: function () {
      var f = file.files && file.files[0];
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function () {
        try { app.importPreview = { name: f.name, state: C.readBackup(String(reader.result)) }; render(); }
        catch (e) { toast(e.message, 'error'); }
      };
      reader.readAsText(f);
    } });
    root.appendChild(h('ol', null,
      h('li', null, h('button', { type: 'button', class: 'btn', text: 'Usar la copia automática anterior', onclick: function () {
        var raw = null;
        try { raw = localStorage.getItem(keyPrev(app.mode)); } catch (e) { /* nada */ }
        var obj = null;
        try { obj = raw && C.migrate(JSON.parse(raw)); } catch (e) { obj = null; }
        if (!obj || C.validateState(obj).length || obj.mode !== app.mode) { toast('La copia automática tampoco es válida.', 'error'); return; }
        keepDamaged();
        app.state = obj;
        app.recovery = null;
        C.addLog(app.state, 'recuperacion', 'Recuperado desde la copia automática anterior');
        save();
        render();
      } })),
      h('li', null, 'Restaurar un respaldo descargado (.gge.json): ', file),
      h('li', null, h('button', { type: 'button', class: 'btn ghost', text: 'Descargar los datos dañados (para revisión técnica)', onclick: function () {
        download('gg-events-' + app.mode + '-danado-' + stamp() + '.txt', rec.raw || '', 'text/plain');
      } })),
      h('li', null, h('button', { type: 'button', class: 'btn danger', text: 'Empezar de cero…', onclick: function () {
        ask({ title: 'Empezar de cero', danger: true, requireText: 'EMPEZAR', confirm: 'Empezar',
          body: 'Los datos dañados se guardan aparte en este navegador y se empieza con datos vacíos en modo ' + app.mode.toUpperCase() + '.' })
          .then(function (r) {
            if (!r.ok) return;
            keepDamaged();
            app.state = C.newState(app.mode);
            app.recovery = null;
            save();
            render();
          });
      } }))));
    if (app.importPreview) root.appendChild(importPreviewBox());
    return root;
  }

  function keepDamaged() {
    if (!app.recovery || !app.recovery.raw) return;
    try { localStorage.setItem('gge.v1.' + app.mode + '.danado.' + stamp(), app.recovery.raw); }
    catch (e) { toast('No se pudo guardar la copia de los datos dañados. Descargala antes de seguir.', 'error'); throw e; }
  }

  /* ---------- Registro ---------- */

  function viewLog() {
    var st = app.state;
    var root = h('div');
    root.appendChild(h('h2', { text: 'Registro de cambios (' + st.log.length + ')' }));
    root.appendChild(h('p', { class: 'muted small', text: 'Cada acreditación, baja, cierre, sorteo, sustitución y entrega queda con fecha y hora. No se puede editar desde la herramienta.' }));
    var tbl = h('table', { class: 'log' });
    tbl.appendChild(h('thead', null, h('tr', null, h('th', { text: 'Hora' }), h('th', { text: 'Tipo' }), h('th', { text: 'Detalle' }))));
    var tb = h('tbody');
    st.log.slice(-500).reverse().forEach(function (l) {
      tb.appendChild(h('tr', null, h('td', { text: fmt(l.at) }), h('td', { text: l.type }), h('td', { text: l.detail })));
    });
    tbl.appendChild(tb);
    root.appendChild(tbl);
    if (st.log.length > 500) root.appendChild(h('p', { class: 'small muted', text: 'Se muestran los últimos 500. El respaldo incluye el registro completo.' }));
    return root;
  }

  /* ---------- acciones globales ---------- */

  function openPublic() {
    publishSnapshot();
    var w = window.open('publico.html', 'gge-publico');
    if (!w) toast('El navegador bloqueó la ventana. Abrí publico.html desde la carpeta.', 'warn');
  }

  function switchMode() {
    var target = app.mode === 'ensayo' ? 'real' : 'ensayo';
    var body = target === 'real'
      ? h('ul', null,
        h('li', { text: '«Pasar a modo Real» cambia del espacio de práctica al espacio oficial del evento.' }),
        h('li', { text: 'El padrón y los resultados de Ensayo quedan guardados aparte.' }),
        h('li', { text: 'Cambiar de modo no cierra el padrón ni ejecuta el sorteo.' }),
        h('li', { text: 'Una vez que hacés el sorteo en Real, no se puede repetir ni descartar.' }))
      : h('ul', null,
        h('li', { text: '«Pasar a modo Ensayo» cambia al espacio de práctica, con datos ficticios.' }),
        h('li', { text: 'El padrón y los resultados de Real quedan guardados aparte.' }),
        h('li', { text: 'Cambiar de modo no cierra el padrón ni ejecuta el sorteo.' }));
    ask({ title: 'Cambiar a modo ' + target.toUpperCase(), body: body, confirm: 'Cambiar', danger: target === 'real' })
      .then(function (r) { if (r.ok) { loadMode(target); app.tab = 'acreditar'; app.focusSearch = true; render(); toast('Modo ' + target.toUpperCase() + '.'); } });
  }

  document.addEventListener('keydown', function (ev) {
    if (app.tab !== 'acreditar' || !app.state || $('dlg').open) return;
    var t = ev.target;
    var typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT');
    if (ev.key === 'Escape') { var b = $('buscar'); if (b) { b.value = ''; b.focus(); } return; }
    if (typing || ev.ctrlKey || ev.altKey || ev.metaKey || app.selected === null) return;
    var idx = ['1', '2', '3'].indexOf(ev.key);
    if (idx >= 0 && !app.state.closure) {
      ev.preventDefault();
      var e = app.state.roster.entries[String(app.selected)];
      if (e && !e.excluido) toggleCheck(app.selected, C.CHECKS[idx]);
    }
  });

  window.addEventListener('storage', function (ev) {
    if (ev.key === keyState(app.mode) && ev.newValue !== JSON.stringify(app.state)) {
      app.stale = true;
      render();
    }
  });

  $('btnPublic').addEventListener('click', openPublic);
  $('btnMode').addEventListener('click', switchMode);

  var initialMode = 'ensayo';
  try { if (localStorage.getItem(KEY_MODE) === 'real') initialMode = 'real'; } catch (e) { /* ensayo */ }
  loadMode(initialMode);
  render();
})();
