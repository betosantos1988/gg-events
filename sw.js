/*
 * G&G Events · funcionamiento sin conexión (versión celular publicada).
 *
 * Guarda en el celular SOLO los archivos de la app, la primera vez que se abre con internet.
 * Después la app abre sin conexión desde esa copia. No guarda ni envía datos del evento:
 * esos quedan en el almacenamiento local del navegador, que este archivo no toca.
 *
 * Solo responde pedidos GET al mismo origen y a la lista fija de archivos. Para publicar
 * una versión nueva hay que cambiar CACHE (así el celular reemplaza la copia vieja).
 */
'use strict';

var CACHE = 'gg-events-v1';
var FILES = [
  './',
  './index.html',
  './publico.html',
  './css/app.css',
  './js/core.js',
  './js/app.js',
  './js/publico.js',
  './js/offline.js'
];

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) { return cache.addAll(FILES); }));
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // nunca intercepta otros sitios
  event.respondWith(caches.open(CACHE).then(function (cache) {
    return cache.match(req, { ignoreSearch: true }).then(function (hit) {
      if (hit) return hit;
      if (req.mode === 'navigate') return cache.match('./index.html');
      return fetch(req);
    });
  }));
});
