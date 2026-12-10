/*
 * G&G Events · activa el funcionamiento sin conexión cuando la app se abre desde una dirección web
 * (versión celular). Abierta con doble clic (file://) no hace nada: ahí ya funciona sin red.
 *
 * No espera `serviceWorker.ready` (queda pendiente para siempre si la instalación falla):
 * sigue el estado del worker y avisa si queda listo, si falla o si tarda demasiado.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root.document) api.start(root.navigator, root.location, root.document.getElementById('offlineStatus'), root.setTimeout.bind(root));
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TIMEOUT_MS = 30000;
  var MESSAGES = {
    preparing: 'Preparando la app para usar sin conexión…',
    ok: '✓ Lista para usar sin conexión en este dispositivo.',
    error: 'No quedó lista para usar sin conexión. Revisá la conexión y recargá la página.'
  };

  function isSecure(loc) {
    return loc.protocol === 'https:' || loc.hostname === 'localhost' || loc.hostname === '127.0.0.1';
  }

  /**
   * Sigue una registración y llama report('ok' | 'error') una sola vez.
   * 'ok' si hay un worker activo; 'error' si la instalación termina descartada (redundant)
   * sin worker activo, o si pasa el tiempo límite sin activarse.
   */
  function watch(reg, report, setTimer) {
    var done = false;
    function finish(kind) { if (!done) { done = true; report(kind); } }
    if (reg.active) { finish('ok'); return; }
    var worker = reg.installing || reg.waiting;
    if (!worker) { finish('error'); return; }
    worker.addEventListener('statechange', function () {
      if (worker.state === 'activated') finish('ok');
      else if (worker.state === 'redundant') finish(reg.active ? 'ok' : 'error');
    });
    setTimer(function () { finish(reg.active ? 'ok' : 'error'); }, TIMEOUT_MS);
  }

  function start(nav, loc, status, setTimer) {
    function show(kind) {
      if (!status) return;
      status.textContent = MESSAGES[kind];
      status.className = 'offline-status' + (kind === 'ok' ? ' ok' : '');
      status.hidden = false;
    }
    if (!isSecure(loc) || !nav || !('serviceWorker' in nav)) return;
    show('preparing');
    nav.serviceWorker.register('sw.js').then(function (reg) {
      watch(reg, show, setTimer);
    }).catch(function () { show('error'); });
  }

  return { watch: watch, start: start, isSecure: isSecure, MESSAGES: MESSAGES, TIMEOUT_MS: TIMEOUT_MS };
});
