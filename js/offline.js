/*
 * G&G Events · activa el funcionamiento sin conexión cuando la app se abre desde una dirección web
 * (versión celular). Abierta con doble clic (file://) no hace nada: ahí ya funciona sin red.
 */
(function () {
  'use strict';
  var status = document.getElementById('offlineStatus');
  function show(text, ok) {
    if (!status) return;
    status.textContent = text;
    status.className = 'offline-status' + (ok ? ' ok' : '');
    status.hidden = false;
  }
  var secure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if (!secure || !('serviceWorker' in navigator)) return;
  show('Preparando la app para usar sin conexión…', false);
  navigator.serviceWorker.register('sw.js').then(function () {
    return navigator.serviceWorker.ready;
  }).then(function () {
    show('✓ Lista para usar sin conexión en este dispositivo.', true);
  }).catch(function () {
    show('No se pudo preparar el uso sin conexión. Abrí la app con internet y recargá.', false);
  });
})();
