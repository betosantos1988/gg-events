/*
 * G&G Events · «Instalar app» (versión celular).
 *  - Chrome para Android: el botón aparece SOLO cuando el navegador ofrece la instalación
 *    (evento beforeinstallprompt) y abre su cuadro de instalación.
 *  - En cualquier otro sistema (por ejemplo Chrome de escritorio) no se escucha ese evento:
 *    no se muestra nada y el navegador sigue con su comportamiento normal.
 *  - iPhone/iPad (Safari): no hay ese evento; se muestra cómo agregarla a inicio.
 *  - Abierta desde el ícono (modo app), con doble clic (file://) o ya instalada: no muestra nada.
 * No toca datos ni reglas.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else if (root.document) {
    var d = root.document;
    api.setup({
      win: root,
      bar: d.getElementById('installBar'),
      text: d.getElementById('installText'),
      btn: d.getElementById('installBtn'),
      ua: root.navigator.userAgent,
      touch: root.navigator.maxTouchPoints || 0,
      standalone: !!(root.navigator.standalone || (root.matchMedia && root.matchMedia('(display-mode: standalone)').matches)),
      secure: root.location.protocol === 'https:' || root.location.hostname === 'localhost' || root.location.hostname === '127.0.0.1'
    });
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var TEXT = {
    android: 'Instalá la app para abrirla desde un ícono, también sin conexión.',
    ios: 'En iPhone: tocá Compartir y después «Agregar a inicio» para abrirla desde un ícono.'
  };

  function isAndroid(ua) {
    return /Android/i.test(ua);
  }

  function isIOS(ua, touch) {
    return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touch > 1); // iPad nuevo se presenta como Mac
  }

  function setup(env) {
    var state = { mode: null, deferred: null };
    if (!env.bar || !env.btn || !env.text) return state;
    function show(mode) {
      state.mode = mode;
      env.text.textContent = TEXT[mode];
      env.btn.hidden = mode !== 'android';
      env.bar.hidden = false;
    }
    function hide() {
      state.mode = null;
      env.bar.hidden = true;
    }
    hide();
    if (env.standalone || !env.secure) return state;

    if (isIOS(env.ua, env.touch)) { show('ios'); return state; }
    if (!isAndroid(env.ua)) return state; // escritorio y otros: no se intercepta el aviso del navegador

    env.win.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault(); // lo mostramos con nuestro botón, cuando el operador quiera
      state.deferred = e;
      show('android');
    });
    env.win.addEventListener('appinstalled', function () { state.deferred = null; hide(); });
    env.btn.addEventListener('click', function () {
      var e = state.deferred;
      if (!e) return;
      state.deferred = null;
      e.prompt();
      Promise.resolve(e.userChoice).then(function () { hide(); }, function () { hide(); });
    });
    return state;
  }

  return { setup: setup, isIOS: isIOS, isAndroid: isAndroid, TEXT: TEXT };
});
