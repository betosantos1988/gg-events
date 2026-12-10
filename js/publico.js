/*
 * G&G Events · pantalla pública.
 * Lee SOLO la instantánea pública (premios y números revelados). Nunca el padrón ni el registro.
 */
(function () {
  'use strict';
  var KEY_PUBLIC = 'gge.v1.publico';
  var lastRaw = null;
  var lastNumber = null;

  function $(id) { return document.getElementById(id); }
  function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }

  // Puesto: del 1 al 3 en negrita; del 4 en adelante, normal.
  function pos(n) {
    var b = el('span', 'pos' + (n <= 3 ? ' pos-top' : ''), n);
    b.setAttribute('aria-label', 'Puesto ' + n);
    return b;
  }

  function valid(s) {
    return s && typeof s === 'object' && s.schema === 'gg-events-publico' && (s.mode === 'ensayo' || s.mode === 'real') &&
      typeof s.eventName === 'string' && Array.isArray(s.prizes) && s.prizes.length <= 50 &&
      s.prizes.every(function (p) { return p && typeof p.name === 'string' && (p.number === null || Number.isInteger(p.number)); });
  }

  function render() {
    var raw = null;
    try { raw = localStorage.getItem(KEY_PUBLIC); } catch (e) { raw = null; }
    if (raw === lastRaw) return;
    lastRaw = raw;
    var s = null;
    try { s = raw ? JSON.parse(raw) : null; } catch (e) { s = null; }
    if (!valid(s)) s = { mode: 'ensayo', eventName: '', prizes: [], last: null };

    var banner = $('pubBanner');
    banner.hidden = s.mode !== 'ensayo';
    banner.textContent = 'Ensayo · resultado sin validez';
    $('pubEvent').textContent = s.eventName;
    document.title = 'G&G Events · ' + (s.mode === 'ensayo' ? 'ENSAYO' : 'Premios');

    var last = $('pubLast');
    clear(last);
    if (s.last && Number.isInteger(s.last.number)) {
      if (Number.isInteger(s.last.position) && s.last.position >= 1) last.appendChild(pos(s.last.position));
      last.appendChild(el('div', 'lbl', 'Número ganador'));
      var num = el('div', 'number', s.last.number);
      if (lastNumber !== s.last.number + '|' + s.last.prize) num.className += ' new';
      lastNumber = s.last.number + '|' + s.last.prize;
      last.appendChild(num);
      last.appendChild(el('div', 'prize', s.last.prize));
    } else {
      lastNumber = null;
      last.appendChild(el('div', 'lbl', 'Premios'));
      last.appendChild(el('div', 'waiting', s.prizes.length ? 'Ya empezamos' : 'G&G × Under-Fit'));
    }

    var list = $('pubPrizes');
    clear(list);
    s.prizes.forEach(function (p, i) {
      var li = el('li', p.number !== null ? 'won' : '');
      li.appendChild(pos(i + 1));
      li.appendChild(el('span', 'p-name', p.name));
      li.appendChild(el('span', 'p-num', p.number !== null ? 'Nº ' + p.number : '—'));
      list.appendChild(li);
    });
  }

  window.addEventListener('storage', function (ev) { if (ev.key === KEY_PUBLIC || ev.key === null) render(); });
  setInterval(render, 1500); // respaldo por si el evento de almacenamiento no llega (lectura local, sin red)
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'f' || ev.key === 'F') {
      if (document.fullscreenElement) document.exitFullscreen();
      else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen();
    }
  });
  document.addEventListener('fullscreenchange', function () { document.body.classList.toggle('fs', !!document.fullscreenElement); });
  render();
})();
