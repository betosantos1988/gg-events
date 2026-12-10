/*
 * G&G Events · funcionamiento sin conexión (versión celular publicada).
 *
 * Guarda en el celular SOLO los archivos de la app, la primera vez que se abre con internet.
 * Después la app abre sin conexión desde esa copia. No guarda ni envía datos del evento:
 * esos quedan en el almacenamiento local del navegador, que este archivo no toca.
 *
 * Reglas:
 *  - Solo atiende pedidos GET a la lista fija de archivos de la app (mismo origen y alcance).
 *    Cualquier otra dirección sigue el comportamiento normal del navegador.
 *  - La precarga pide cada archivo al servidor salteando la caché HTTP (cache: 'reload') y
 *    solo guarda si TODOS respondieron bien; si alguno falla, la instalación falla entera.
 *  - Al activarse borra solo versiones anteriores de SU caché (prefijo gg-events-), nunca
 *    cachés de otros proyectos del mismo origen.
 *  - Para publicar una versión nueva hay que cambiar CACHE.
 */
'use strict';

var PREFIX = 'gg-events-';
var CACHE = PREFIX + 'v6';
var FILES = [
  './',
  './index.html',
  './publico.html',
  './css/app.css',
  './js/core.js',
  './js/app.js',
  './js/publico.js',
  './js/offline.js',
  './js/instalar.js',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-512-maskable.png',
  './icons/apple-touch-icon.png'
];

function scopeUrl(path) { return new URL(path, self.registration.scope).href; }

/** Dirección (sin consulta ni fragmento) → clave guardada. Solo los archivos de la lista. */
function knownFiles() {
  var map = {};
  FILES.forEach(function (f) { var u = scopeUrl(f); map[u] = u; });
  return map;
}

/**
 * Pide los archivos de a uno y lee cada respuesta completa antes de pedir el siguiente
 * (pedirlos todos juntos sin leerlos puede dejar la instalación colgada esperando conexiones).
 */
function precache(urls) {
  var pairs = [];
  return urls.reduce(function (chain, u) {
    return chain.then(function () {
      return fetch(new Request(u, { cache: 'reload' })).then(function (res) {
        if (!res.ok) throw new Error('Precarga fallida: ' + u + ' respondió ' + res.status);
        return res.arrayBuffer().then(function (body) {
          pairs.push([u, new Response(body, { status: res.status, headers: res.headers })]);
        });
      });
    });
  }, Promise.resolve()).then(function () { return pairs; });
}

self.addEventListener('install', function (event) {
  var urls = FILES.map(scopeUrl);
  event.waitUntil(precache(urls).then(function (pairs) {
    return caches.open(CACHE).then(function (cache) {
      return Promise.all(pairs.map(function (p) { return cache.put(p[0], p[1]); }));
    });
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf(PREFIX) === 0 && k !== CACHE; })
      .map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // nunca intercepta otros sitios
  var key = knownFiles()[url.origin + url.pathname];
  if (!key) return; // dirección desconocida: comportamiento normal del navegador
  event.respondWith(caches.open(CACHE).then(function (cache) {
    return cache.match(key).then(function (hit) { return hit || fetch(req); });
  }));
});
