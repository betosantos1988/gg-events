/*
 * G&G Events · núcleo (G&G-COM-003, especificación v0.2)
 *
 * Lógica pura, sin DOM ni red. La usan la vista de administración (app.js),
 * la vista pública (publico.js) y las pruebas de Node (tests/core.test.js).
 *
 * Reglas que este archivo hace cumplir (no solo la interfaz):
 *  - El padrón se identifica SOLO por número oficial de inscripción. No hay nombres.
 *  - Ampliar el padrón conserva acreditaciones; quitar números acreditados exige confirmación.
 *  - Un número quitado y vuelto a agregar empieza de cero (no revive su acreditación).
 *  - Con el padrón cerrado no se puede editar padrón, acreditaciones ni premios.
 *  - El sorteo solo elige entre números habilitados del padrón congelado.
 *  - En modo real el sorteo se hace una sola vez: no se puede descartar ni repetir.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('crypto').webcrypto);
  } else {
    root.GGCore = factory(root.crypto);
  }
})(typeof self !== 'undefined' ? self : this, function (cryptoImpl) {
  'use strict';

  var SCHEMA = 'gg-events';
  // v2: la pantalla pública guarda qué premios están publicados (por ID y en orden de revelado).
  // v1 guardaba un contador `revealed` que contaba desde el puesto 1 (hasta 7d713a2).
  var VERSION = 2;
  var MODES = ['ensayo', 'real'];
  var MAX_ID = 99999;
  var MAX_TEXT = 120;
  var MAX_ALTERNATES = 20;

  var CHECKS = ['presente', 'sigueGG', 'sigueUF'];
  var CHECK_LABELS = { presente: 'Presente', sigueGG: 'Sigue a G&G', sigueUF: 'Sigue a Under-Fit' };
  var STATUS_LABELS = {
    pendiente: 'Pendiente',
    parcial: 'En verificación',
    habilitado: 'Habilitado',
    excluido: 'Excluido'
  };

  function GGError(code, message, extra) {
    var e = new Error(message);
    e.code = code;
    if (extra) e.extra = extra;
    return e;
  }

  function nowIso() { return new Date().toISOString(); }

  function cleanText(s) {
    // Texto libre del operador: se recorta, se quitan caracteres de control y se limita el largo.
    return String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, MAX_TEXT);
  }

  function defaultPrizes() {
    var names = [
      'Canguro Crudo · Drop 01 · talle L',
      'Remera Arena · Drop 01 · talle L',
      'Remera Carbón · Drop 01 · talle L',
      'Cupón web 15 %',
      'Cupón web 15 %',
      'Cupón web 15 %',
      'Cupón web 10 %',
      'Cupón web 10 %',
      'Cupón web 10 %'
    ];
    return names.map(function (n, i) { return { id: 'p' + (i + 1), name: n }; });
  }

  function newState(mode) {
    if (MODES.indexOf(mode) < 0) throw GGError('MODO', 'Modo desconocido: ' + mode);
    var t = nowIso();
    return {
      schema: SCHEMA,
      version: VERSION,
      mode: mode,
      createdAt: t,
      updatedAt: t,
      event: { name: 'Evento Under-Fit · 13/12/2026' },
      roster: { declaredTotal: null, source: null, entries: {} },
      prizes: defaultPrizes(),
      closure: null,
      draw: null,
      results: [],
      revealedPrizes: [],
      lastBackupAt: null,
      lastBackupHash: null,
      log: [{ at: t, type: 'inicio', detail: 'Datos nuevos en modo ' + mode }]
    };
  }

  function addLog(state, type, detail) {
    var t = nowIso();
    state.log.push({ at: t, type: type, detail: String(detail) });
    state.updatedAt = t;
  }

  /* ---------- Números de inscripción ---------- */

  function idKey(n) { return String(n); }

  function sortedIds(state) {
    return Object.keys(state.roster.entries).map(Number).sort(function (a, b) { return a - b; });
  }

  function isValidId(n) {
    return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= MAX_ID;
  }

  /**
   * Lee una columna pegada desde Excel (o un CSV de solo números).
   * Separadores aceptados: salto de línea, tabulación, coma, punto y coma, espacios.
   * Devuelve válidos (únicos, en orden), inválidos (texto tal cual) y repetidos.
   */
  function parseIdList(text) {
    var tokens = String(text == null ? '' : text).replace(/^﻿/, '').split(/[\s,;]+/).filter(Boolean);
    var seen = {};
    var valid = [];
    var invalid = [];
    var duplicates = [];
    tokens.forEach(function (tok) {
      if (/^\d{1,9}$/.test(tok)) {
        var n = parseInt(tok, 10);
        if (isValidId(n)) {
          if (seen[n]) { if (duplicates.indexOf(n) < 0) duplicates.push(n); }
          else { seen[n] = true; valid.push(n); }
          return;
        }
      }
      invalid.push(tok.slice(0, 40));
    });
    return { valid: valid, invalid: invalid, duplicates: duplicates, tokens: tokens.length };
  }

  function consecutiveIds(n) {
    if (!isValidId(n)) throw GGError('CANTIDAD', 'La cantidad debe ser un entero entre 1 y ' + MAX_ID + '.');
    var out = [];
    for (var i = 1; i <= n; i++) out.push(i);
    return out;
  }

  function hasAnyCheck(e) { return !!(e.presente || e.sigueGG || e.sigueUF || e.excluido); }

  function emptyEntry() {
    return { presente: false, sigueGG: false, sigueUF: false, excluido: false, motivo: '', updatedAt: null };
  }

  function assertOpen(state) {
    if (state.closure) throw GGError('CERRADO', 'El padrón está cerrado: no se puede modificar.');
  }

  /** Calcula qué cambia si el padrón pasa a ser exactamente `newIds`. No modifica nada. */
  function planRoster(state, newIds) {
    var target = {};
    newIds.forEach(function (n) { target[n] = true; });
    var current = state.roster.entries;
    var toAdd = newIds.filter(function (n) { return !current[idKey(n)]; }).sort(function (a, b) { return a - b; });
    var toRemove = [];
    var removeAccredited = [];
    sortedIds(state).forEach(function (n) {
      if (!target[n]) {
        toRemove.push(n);
        if (hasAnyCheck(current[idKey(n)])) removeAccredited.push(n);
      }
    });
    return { toAdd: toAdd, toRemove: toRemove, removeAccredited: removeAccredited, finalCount: newIds.length };
  }

  /**
   * Reemplaza el padrón por `newIds` sin renumerar: los números que siguen conservan su estado,
   * los nuevos empiezan sin verificar y los quitados se borran (queda constancia en el registro).
   * Quitar números con alguna verificación exige opts.confirmRemovals === true.
   */
  function applyRoster(state, newIds, opts) {
    opts = opts || {};
    assertOpen(state);
    if (!Array.isArray(newIds)) throw GGError('LISTA', 'Lista de números inválida.');
    var seen = {};
    newIds.forEach(function (n) {
      if (!isValidId(n)) throw GGError('LISTA', 'Número inválido: ' + n);
      if (seen[n]) throw GGError('LISTA', 'Número repetido: ' + n);
      seen[n] = true;
    });
    var plan = planRoster(state, newIds);
    if (plan.removeAccredited.length && opts.confirmRemovals !== true) {
      throw GGError('CONFIRMAR_BAJAS', 'Se quitarían números con verificaciones registradas: ' +
        plan.removeAccredited.join(', ') + '. Hace falta confirmación.', plan);
    }
    plan.toRemove.forEach(function (n) {
      var e = state.roster.entries[idKey(n)];
      addLog(state, 'baja', 'Nº ' + n + ' quitado del padrón' + (hasAnyCheck(e)
        ? ' (tenía: ' + describeChecks(e) + ')' : ' (sin verificaciones)'));
      delete state.roster.entries[idKey(n)];
    });
    plan.toAdd.forEach(function (n) { state.roster.entries[idKey(n)] = emptyEntry(); });
    if (opts.source) state.roster.source = opts.source;
    addLog(state, 'padron', 'Padrón actualizado (' + (opts.source || 'lista') + '): ' + plan.finalCount +
      ' números; +' + plan.toAdd.length + ' / −' + plan.toRemove.length);
    return plan;
  }

  function setConsecutive(state, n, opts) {
    opts = opts || {};
    if (opts.confirmedConsecutive !== true) {
      throw GGError('CONSECUTIVO', 'Confirmá que el Excel numera de 1 a N sin saltos antes de generar 1..N.');
    }
    return applyRoster(state, consecutiveIds(n), { confirmRemovals: opts.confirmRemovals, source: 'consecutivo 1..' + n });
  }

  /** Da de baja números puntuales (huecos, bajas del Excel). */
  function removeIds(state, ids, opts) {
    var drop = {};
    ids.forEach(function (n) { drop[n] = true; });
    var missing = ids.filter(function (n) { return !state.roster.entries[idKey(n)]; });
    if (missing.length) throw GGError('NO_ESTA', 'No están en el padrón: ' + missing.join(', '));
    var keep = sortedIds(state).filter(function (n) { return !drop[n]; });
    return applyRoster(state, keep, { confirmRemovals: opts && opts.confirmRemovals, source: state.roster.source || 'lista' });
  }

  function setDeclaredTotal(state, n) {
    assertOpen(state);
    if (n !== null && !isValidId(n)) throw GGError('CANTIDAD', 'El total oficial debe ser un entero positivo.');
    state.roster.declaredTotal = n;
    addLog(state, 'padron', 'Total oficial declarado: ' + (n === null ? '—' : n));
  }

  function setEventName(state, name) {
    assertOpen(state);
    var v = cleanText(name);
    if (!v) throw GGError('TEXTO', 'El nombre del evento no puede quedar vacío.');
    state.event.name = v;
    addLog(state, 'evento', 'Nombre del evento: ' + v);
  }

  /* ---------- Acreditación ---------- */

  function getEntry(state, n) {
    var e = state.roster.entries[idKey(n)];
    if (!e) throw GGError('NO_ESTA', 'El Nº ' + n + ' no está en el padrón oficial.');
    return e;
  }

  function statusOf(e) {
    if (e.excluido) return 'excluido';
    if (e.presente && e.sigueGG && e.sigueUF) return 'habilitado';
    if (!e.presente && !e.sigueGG && !e.sigueUF) return 'pendiente';
    return 'parcial';
  }

  function describeChecks(e) {
    var parts = CHECKS.filter(function (c) { return e[c]; }).map(function (c) { return CHECK_LABELS[c].toLowerCase(); });
    if (e.excluido) parts.push('excluido');
    return parts.length ? parts.join(', ') : 'nada';
  }

  function setCheck(state, n, check, value) {
    assertOpen(state);
    if (CHECKS.indexOf(check) < 0) throw GGError('CHECK', 'Verificación desconocida: ' + check);
    var e = getEntry(state, n);
    var v = !!value;
    if (e[check] === v) return e;
    e[check] = v;
    e.updatedAt = nowIso();
    addLog(state, 'acreditacion', 'Nº ' + n + ' · ' + CHECK_LABELS[check] + ': ' + (v ? 'sí' : 'no') + ' → ' + STATUS_LABELS[statusOf(e)]);
    return e;
  }

  function setExcluded(state, n, value, motivo) {
    assertOpen(state);
    var e = getEntry(state, n);
    var v = !!value;
    if (v && !cleanText(motivo)) throw GGError('MOTIVO', 'Indicá el motivo de la exclusión.');
    e.excluido = v;
    e.motivo = v ? cleanText(motivo) : '';
    e.updatedAt = nowIso();
    addLog(state, 'acreditacion', 'Nº ' + n + (v ? ' excluido · motivo: ' + e.motivo : ' vuelve a estar incluido'));
    return e;
  }

  function summary(state) {
    var ids = sortedIds(state);
    var s = { oficial: ids.length, declarado: state.roster.declaredTotal, maxId: ids.length ? ids[ids.length - 1] : 0,
      pendientes: 0, parciales: 0, habilitados: 0, excluidos: 0, presentes: 0, huecos: [] };
    var prev = 0;
    ids.forEach(function (n) {
      var e = state.roster.entries[idKey(n)];
      var st = statusOf(e);
      if (st === 'pendiente') s.pendientes++;
      else if (st === 'parcial') s.parciales++;
      else if (st === 'habilitado') s.habilitados++;
      else s.excluidos++;
      if (e.presente && !e.excluido) s.presentes++;
      if (s.huecos.length < 50) for (var g = prev + 1; g < n && s.huecos.length < 50; g++) s.huecos.push(g);
      prev = n;
    });
    s.totalHuecos = s.maxId - s.oficial;
    s.warnings = [];
    if (s.declarado !== null && s.declarado !== s.oficial) {
      s.warnings.push('El padrón tiene ' + s.oficial + ' números y el total oficial declarado es ' + s.declarado + '.');
    }
    if (s.totalHuecos > 0) {
      s.warnings.push('El número máximo (' + s.maxId + ') no coincide con la cantidad (' + s.oficial + '): hay ' + s.totalHuecos + ' huecos.');
    }
    return s;
  }

  function eligibleIds(state) {
    return sortedIds(state).filter(function (n) { return statusOf(state.roster.entries[idKey(n)]) === 'habilitado'; });
  }

  /* ---------- Premios ---------- */

  function renamePrize(state, index, name) {
    assertOpen(state);
    var p = state.prizes[index];
    if (!p) throw GGError('PREMIO', 'Premio inexistente.');
    var v = cleanText(name);
    if (!v) throw GGError('TEXTO', 'El premio necesita un nombre.');
    addLog(state, 'premios', 'Premio ' + (index + 1) + ': "' + p.name + '" → "' + v + '"');
    p.name = v;
  }

  function movePrize(state, index, delta) {
    assertOpen(state);
    var j = index + delta;
    if (!state.prizes[index] || !state.prizes[j]) return;
    var tmp = state.prizes[index];
    state.prizes[index] = state.prizes[j];
    state.prizes[j] = tmp;
    addLog(state, 'premios', 'Orden de premios cambiado: "' + tmp.name + '" pasa al lugar ' + (j + 1));
  }

  /* ---------- Cierre ---------- */

  function closeRoster(state, opts) {
    opts = opts || {};
    assertOpen(state);
    if (opts.organizerConfirmed !== true) throw GGError('CIERRE', 'Falta confirmar la lista final con el organizador.');
    if (!backupIsCurrent(state)) throw GGError('CIERRE', 'Falta descargar la copia de respaldo previa al cierre (o hubo cambios después del último respaldo).');
    if (!sortedIds(state).length) throw GGError('CIERRE', 'El padrón está vacío.');
    var elig = eligibleIds(state);
    var prizes = state.prizes.map(function (p) { return { id: p.id, name: p.name }; });
    var s = summary(state);
    state.closure = {
      closedAt: nowIso(),
      eligible: elig,
      prizes: prizes,
      counts: { oficial: s.oficial, presentes: s.presentes, habilitados: s.habilitados, excluidos: s.excluidos,
        pendientes: s.pendientes, parciales: s.parciales },
      hash: sha256Hex(canonicalJson({ eligible: elig, prizes: prizes }))
    };
    addLog(state, 'cierre', 'Padrón cerrado. Habilitados: ' + elig.length + ' de ' + s.oficial +
      '. Huella: ' + state.closure.hash.slice(0, 16));
    return state.closure;
  }

  function reopenRoster(state, reason) {
    if (!state.closure) throw GGError('ABIERTO', 'El padrón ya está abierto.');
    if (state.results.length) throw GGError('RESULTADOS', 'Ya hay resultados registrados: no se puede reabrir.');
    var r = cleanText(reason);
    if (!r) throw GGError('MOTIVO', 'Indicá el motivo para reabrir.');
    addLog(state, 'cierre', 'Padrón reabierto (huella ' + state.closure.hash.slice(0, 16) + '). Motivo: ' + r);
    state.closure = null;
  }

  /* ---------- Azar criptográfico sin sesgo ---------- */

  function cryptoRandomUint32() {
    var a = new Uint32Array(1);
    cryptoImpl.getRandomValues(a);
    return a[0];
  }

  /** Entero uniforme en [0, max) por rechazo (sin sesgo de módulo). */
  function randomInt(max, source) {
    if (!Number.isInteger(max) || max < 1 || max > 0x100000000) throw GGError('AZAR', 'Rango inválido.');
    var next = source || cryptoRandomUint32;
    var limit = Math.floor(0x100000000 / max) * max;
    for (var guard = 0; guard < 1000; guard++) {
      var v = next();
      if (v < limit) return v % max;
    }
    throw GGError('AZAR', 'La fuente de azar no responde correctamente.');
  }

  /** Extrae k elementos distintos, en orden, con Fisher-Yates parcial. */
  function sampleWithoutReplacement(list, k, source) {
    var a = list.slice();
    var out = [];
    for (var i = 0; i < k; i++) {
      var j = i + randomInt(a.length - i, source);
      var t = a[i]; a[i] = a[j]; a[j] = t;
      out.push(a[i]);
    }
    return out;
  }

  /* ---------- Sorteo ---------- */

  function drawAllowed(state) {
    if (!state.closure) return { ok: false, code: 'ABIERTO', reason: 'Primero hay que cerrar el padrón.' };
    if (state.results.length) return { ok: false, code: 'YA_HAY', reason: 'Ya hay resultados registrados.' };
    var need = state.closure.prizes.length;
    if (state.closure.eligible.length < need) {
      return { ok: false, code: 'INSUFICIENTES', reason: 'Hay ' + state.closure.eligible.length + ' habilitados y ' + need +
        ' premios. Bloqueado: el organizador tiene que decidir antes qué hacer.' };
    }
    return { ok: true };
  }

  function runDraw(state, opts) {
    opts = opts || {};
    var chk = drawAllowed(state);
    if (!chk.ok) throw GGError(chk.code, chk.reason);
    var prizes = state.closure.prizes;
    var elig = state.closure.eligible;
    var wanted = Math.max(0, Math.min(MAX_ALTERNATES, Math.floor(Number(opts.alternates) || 0)));
    var alt = Math.min(wanted, elig.length - prizes.length);
    var order = sampleWithoutReplacement(elig, prizes.length + alt, opts.randomSource);
    var at = nowIso();
    state.draw = {
      at: at,
      mode: state.mode,
      method: 'Fisher-Yates parcial · crypto.getRandomValues · rechazo sin sesgo',
      rosterHash: state.closure.hash,
      poolSize: elig.length,
      order: order,
      alternates: order.slice(prizes.length),
      alternatesRequested: wanted,
      usedAlternates: 0,
      substitutions: []
    };
    state.results = prizes.map(function (p, i) {
      return { prizeId: p.id, prize: p.name, id: order[i], source: 'sorteo-' + state.mode, at: at, delivered: false, deliveredAt: null };
    });
    state.revealedPrizes = [];
    addLog(state, 'sorteo', 'Sorteo (' + state.mode + ') sobre ' + elig.length + ' habilitados. Orden: ' + order.join(', ') +
      (alt < wanted ? ' · suplentes pedidos ' + wanted + ', disponibles ' + alt : ''));
    return state.draw;
  }

  /** Solo ensayo: descarta el resultado para volver a practicar. Queda todo en el registro. */
  function discardRehearsal(state) {
    if (state.mode !== 'ensayo') throw GGError('MODO', 'Solo se puede descartar un ensayo.');
    if (!state.results.length) return;
    addLog(state, 'sorteo', 'Ensayo descartado. Resultado anterior: ' + state.results.map(function (r, i) {
      return (i + 1) + '→' + r.id; }).join(' '));
    state.draw = null;
    state.results = [];
    state.revealedPrizes = [];
  }

  function awardedIds(state) {
    var used = {};
    state.results.forEach(function (r) { used[r.id] = true; });
    if (state.draw) state.draw.substitutions.forEach(function (s) { used[s.from] = true; });
    return used;
  }

  function substitute(state, index, reason) {
    if (!state.draw) throw GGError('SIN_SORTEO', 'La sustitución por suplente solo aplica a un sorteo.');
    var r = state.results[index];
    if (!r) throw GGError('PREMIO', 'Premio inexistente.');
    if (r.delivered) throw GGError('ENTREGADO', 'Ese premio ya figura como entregado.');
    var why = cleanText(reason);
    if (!why) throw GGError('MOTIVO', 'Indicá el motivo de la sustitución según las bases.');
    var d = state.draw;
    if (d.usedAlternates >= d.alternates.length) throw GGError('SIN_SUPLENTES', 'No quedan suplentes.');
    var next = d.alternates[d.usedAlternates];
    d.usedAlternates++;
    d.substitutions.push({ at: nowIso(), prizeIndex: index, from: r.id, to: next, reason: why });
    addLog(state, 'sustitucion', 'Premio ' + (index + 1) + ' (' + r.prize + '): Nº ' + r.id + ' → suplente Nº ' + next + '. Motivo: ' + why);
    r.id = next;
    r.source = r.source + '+suplente';
    return next;
  }

  /** Adjudicación sin azar (p. ej. concurso con jurado). Registra criterio por premio. */
  function manualAward(state, index, n, note) {
    if (!state.closure) throw GGError('ABIERTO', 'Primero hay que cerrar el padrón.');
    if (state.draw) throw GGError('YA_HAY', 'Ya hay un sorteo registrado.');
    var p = state.closure.prizes[index];
    if (!p) throw GGError('PREMIO', 'Premio inexistente.');
    if (state.closure.eligible.indexOf(n) < 0) throw GGError('NO_HABILITADO', 'El Nº ' + n + ' no está entre los habilitados del padrón cerrado.');
    if (state.results.some(function (r) { return r.prizeId === p.id; })) throw GGError('YA_HAY', 'Ese premio ya está adjudicado.');
    if (awardedIds(state)[n]) throw GGError('REPETIDO', 'El Nº ' + n + ' ya tiene un premio (una oportunidad por inscripción).');
    var why = cleanText(note);
    if (!why) throw GGError('MOTIVO', 'Indicá el criterio o resultado del concurso.');
    var r = { prizeId: p.id, prize: p.name, id: n, source: 'manual', note: why, at: nowIso(), delivered: false, deliveredAt: null };
    state.results.push(r);
    state.results.sort(function (a, b) { return prizeIndex(state, a.prizeId) - prizeIndex(state, b.prizeId); });
    addLog(state, 'adjudicacion', 'Premio ' + (index + 1) + ' (' + p.name + ') → Nº ' + n + '. Criterio: ' + why);
    return r;
  }

  function prizeIndex(state, prizeId) {
    var list = state.closure ? state.closure.prizes : state.prizes;
    for (var i = 0; i < list.length; i++) if (list[i].id === prizeId) return i;
    return -1;
  }

  function setDelivered(state, index, value) {
    var r = state.results[index];
    if (!r) throw GGError('PREMIO', 'Resultado inexistente.');
    r.delivered = !!value;
    r.deliveredAt = value ? nowIso() : null;
    addLog(state, 'entrega', r.prize + ' · Nº ' + r.id + ': ' + (value ? 'entregado' : 'pendiente'));
  }

  /*
   * Pantalla pública. Se publica de a un premio, por ID, y la lista conserva el orden en que se
   * revelaron. Así una adjudicación nueva nunca aparece sola ni cambia lo ya publicado.
   * El próximo a revelar es el puesto más alto (9 → 1) entre los adjudicados y no publicados.
   */
  function resultByPrize(state, prizeId) {
    for (var i = 0; i < state.results.length; i++) if (state.results[i].prizeId === prizeId) return state.results[i];
    return null;
  }

  function isPrizeRevealed(state, prizeId) {
    return state.revealedPrizes.indexOf(prizeId) >= 0;
  }

  function isRevealed(state, index) {
    var r = state.results[index];
    return !!r && isPrizeRevealed(state, r.prizeId);
  }

  /** Próximo resultado a publicar: el de puesto más alto todavía oculto (o null). */
  function nextToReveal(state) {
    var best = null;
    state.results.forEach(function (r) {
      if (isPrizeRevealed(state, r.prizeId)) return;
      if (!best || prizeIndex(state, r.prizeId) > prizeIndex(state, best.prizeId)) best = r;
    });
    return best;
  }

  function revealNext(state) {
    var r = nextToReveal(state);
    if (!r) throw GGError('NADA', 'No hay resultados pendientes de mostrar.');
    state.revealedPrizes.push(r.prizeId);
    addLog(state, 'pantalla', 'Pantalla pública: se muestra el puesto ' + (prizeIndex(state, r.prizeId) + 1) + ' (' + r.prize + ') · Nº ' + r.id);
    return r;
  }

  function hideLast(state) {
    if (!state.revealedPrizes.length) return null;
    var pid = state.revealedPrizes.pop();
    addLog(state, 'pantalla', 'Pantalla pública: se oculta el puesto ' + (prizeIndex(state, pid) + 1));
    return pid;
  }

  function hideAll(state) {
    if (!state.revealedPrizes.length) return;
    state.revealedPrizes = [];
    addLog(state, 'pantalla', 'Pantalla pública: se ocultan todos los resultados');
  }

  /** Lo único que ve la pantalla pública: premios y números revelados. Nada más. */
  function publicSnapshot(state) {
    var prizes = state.closure ? state.closure.prizes : state.prizes;
    var shown = {};
    state.revealedPrizes.forEach(function (pid) { var r = resultByPrize(state, pid); if (r) shown[pid] = r.id; });
    var lastPid = state.revealedPrizes.length ? state.revealedPrizes[state.revealedPrizes.length - 1] : null;
    var last = lastPid ? resultByPrize(state, lastPid) : null;
    return {
      schema: SCHEMA + '-publico',
      mode: state.mode,
      eventName: state.event.name,
      prizes: prizes.map(function (p) {
        return { name: p.name, number: Object.prototype.hasOwnProperty.call(shown, p.id) ? shown[p.id] : null };
      }),
      last: last ? { prize: last.prize, number: last.id, position: prizeIndex(state, last.prizeId) + 1 } : null,
      updatedAt: state.updatedAt
    };
  }

  /* ---------- Datos ficticios (solo ensayo) ---------- */

  function loadFakeData(state, n, source) {
    if (state.mode !== 'ensayo') throw GGError('MODO', 'Los datos ficticios solo se cargan en modo ensayo.');
    assertOpen(state);
    applyRoster(state, consecutiveIds(n), { confirmRemovals: true, source: 'ficticio 1..' + n });
    sortedIds(state).forEach(function (id) {
      var e = state.roster.entries[idKey(id)];
      var r = randomInt(100, source);
      e.presente = r < 85;
      e.sigueGG = e.presente && randomInt(100, source) < 85;
      e.sigueUF = e.presente && randomInt(100, source) < 92;
      e.excluido = false;
      e.motivo = '';
      e.updatedAt = nowIso();
    });
    state.roster.declaredTotal = n;
    addLog(state, 'ficticio', 'Cargados ' + n + ' números ficticios con verificaciones al azar');
  }

  /* ---------- Validación, respaldo y CSV ---------- */

  function isObj(o) { return o !== null && typeof o === 'object' && !Array.isArray(o); }
  function isIso(s) { return typeof s === 'string' && !isNaN(Date.parse(s)); }

  /** Valida estructura y coherencia. Devuelve lista de problemas (vacía = válido). */
  function validateState(s) {
    var p = [];
    function need(cond, msg) { if (!cond) p.push(msg); return cond; }
    if (!need(isObj(s), 'No es un objeto de datos.')) return p;
    need(s.schema === SCHEMA, 'Esquema desconocido.');
    need(s.version === VERSION, 'Versión no compatible.');
    need(MODES.indexOf(s.mode) >= 0, 'Modo inválido.');
    need(isIso(s.createdAt) && isIso(s.updatedAt), 'Fechas inválidas.');
    need(isObj(s.event) && typeof s.event.name === 'string' && s.event.name.length <= MAX_TEXT, 'Nombre de evento inválido.');
    if (!need(isObj(s.roster) && isObj(s.roster.entries), 'Padrón inválido.')) return p;
    need(s.roster.declaredTotal === null || isValidId(s.roster.declaredTotal), 'Total declarado inválido.');
    Object.keys(s.roster.entries).forEach(function (k) {
      var n = Number(k);
      var e = s.roster.entries[k];
      need(/^[1-9]\d*$/.test(k) && isValidId(n), 'Número de inscripción inválido: ' + k.slice(0, 20));
      need(isObj(e) && CHECKS.concat('excluido').every(function (c) { return typeof e[c] === 'boolean'; }) &&
        typeof e.motivo === 'string' && e.motivo.length <= MAX_TEXT && (e.updatedAt === null || isIso(e.updatedAt)),
        'Estado inválido en Nº ' + k.slice(0, 20));
    });
    var prizesOk = need(Array.isArray(s.prizes) && s.prizes.length >= 1 && s.prizes.length <= 50 && s.prizes.every(function (x) {
      return isObj(x) && typeof x.id === 'string' && typeof x.name === 'string' && x.name.length > 0 && x.name.length <= MAX_TEXT;
    }), 'Premios inválidos.');
    if (prizesOk) {
      var pids = {};
      s.prizes.forEach(function (x) { need(!pids[x.id], 'Premio repetido.'); pids[x.id] = true; });
    }
    var eligibleSet = {};
    if (s.closure !== null) {
      var c = s.closure;
      if (need(isObj(c) && isIso(c.closedAt) && Array.isArray(c.eligible) && Array.isArray(c.prizes) && typeof c.hash === 'string',
        'Cierre inválido.')) {
        c.eligible.forEach(function (n) {
          need(isValidId(n) && !eligibleSet[n], 'Habilitado inválido o repetido en el cierre: ' + n);
          eligibleSet[n] = true;
          var e = s.roster.entries[idKey(n)];
          need(e && statusOf(e) === 'habilitado', 'El Nº ' + n + ' figura habilitado en el cierre pero no en el padrón.');
        });
        need(c.hash === sha256Hex(canonicalJson({ eligible: c.eligible, prizes: c.prizes })), 'La huella del cierre no coincide.');
      }
    }
    if (need(Array.isArray(s.results), 'Resultados inválidos.')) {
      var seen = {};
      if (s.results.length) need(s.closure !== null, 'Hay resultados sin padrón cerrado.');
      s.results.forEach(function (r) {
        need(isObj(r) && isValidId(r.id) && eligibleSet[r.id] && !seen[r.id] && typeof r.delivered === 'boolean',
          'Resultado inválido o con número no habilitado.');
        if (isObj(r)) seen[r.id] = true;
      });
    }
    if (need(Array.isArray(s.revealedPrizes), 'Lista de pantalla inválida.') && Array.isArray(s.results)) {
      var seenP = {};
      s.revealedPrizes.forEach(function (pid) {
        need(typeof pid === 'string' && !seenP[pid] && s.results.some(function (r) { return isObj(r) && r.prizeId === pid; }),
          'La pantalla pública muestra un premio sin resultado o repetido.');
        seenP[pid] = true;
      });
    }
    need(!('revealed' in s), 'Campo de versión anterior sin migrar.');
    need(s.lastBackupAt === null || isIso(s.lastBackupAt), 'Fecha de respaldo inválida.');
    need(s.lastBackupHash === null || (typeof s.lastBackupHash === 'string' && /^[0-9a-f]{64}$/.test(s.lastBackupHash)), 'Huella de respaldo inválida.');
    need(Array.isArray(s.log) && s.log.every(function (l) { return isObj(l) && isIso(l.at) && typeof l.type === 'string' && typeof l.detail === 'string'; }),
      'Registro inválido.');
    return p;
  }

  function canonicalJson(v) {
    if (Array.isArray(v)) return '[' + v.map(canonicalJson).join(',') + ']';
    if (isObj(v)) {
      return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + canonicalJson(v[k]); }).join(',') + '}';
    }
    return JSON.stringify(v === undefined ? null : v);
  }

  /** Huella del contenido operativo (sin registro ni marcas de respaldo): detecta cambios posteriores a un respaldo. */
  function contentHash(state) {
    return sha256Hex(canonicalJson({ event: state.event, roster: state.roster, prizes: state.prizes, closure: state.closure,
      draw: state.draw, results: state.results, revealedPrizes: state.revealedPrizes }));
  }

  function markBackup(state) {
    state.lastBackupAt = nowIso();
    state.lastBackupHash = contentHash(state);
    addLog(state, 'respaldo', 'Respaldo descargado (huella ' + state.lastBackupHash.slice(0, 16) + ')');
  }

  function backupIsCurrent(state) {
    return !!state.lastBackupHash && state.lastBackupHash === contentHash(state);
  }

  /**
   * Lleva datos de versiones anteriores a la actual sin cambiar lo publicado.
   * v1 → v2: el contador `revealed` contaba desde el puesto 1 (así funcionó hasta 7d713a2),
   * así que se publican los mismos premios: results[0..revealed-1], en ese orden.
   * Devuelve el mismo objeto si ya está en la versión actual; si no, una copia migrada.
   */
  function migrate(s) {
    if (!isObj(s) || s.version !== 1) return s;
    var m = JSON.parse(JSON.stringify(s));
    var n = Number.isInteger(m.revealed) && m.revealed > 0 && Array.isArray(m.results) ? Math.min(m.revealed, m.results.length) : 0;
    m.revealedPrizes = Array.isArray(m.results) ? m.results.slice(0, n).map(function (r) { return r && r.prizeId; }) : [];
    delete m.revealed;
    m.version = VERSION;
    if (Array.isArray(m.log)) {
      var t = nowIso();
      m.log.push({ at: t, type: 'migracion', detail: 'Datos llevados de la versión 1 a la ' + VERSION + ' (pantalla pública: ' + n + ' premios publicados, se conservan)' });
      m.updatedAt = t;
    }
    return m;
  }

  function makeBackup(state) {
    return JSON.stringify({
      schema: SCHEMA + '-respaldo',
      version: VERSION,
      exportedAt: nowIso(),
      checksum: sha256Hex(canonicalJson(state)),
      state: state
    }, null, 1);
  }

  /** Lee un respaldo. Lanza error con la lista de problemas si está dañado o no es válido. */
  function readBackup(text) {
    var obj;
    if (typeof text !== 'string' || text.length > 20 * 1024 * 1024) throw GGError('RESPALDO', 'Archivo vacío o demasiado grande.');
    try { obj = JSON.parse(text.replace(/^﻿/, '')); } catch (e) { throw GGError('RESPALDO', 'El archivo no es JSON válido (¿está dañado?).'); }
    if (!isObj(obj) || obj.schema !== SCHEMA + '-respaldo' || (obj.version !== 1 && obj.version !== VERSION) || !isObj(obj.state)) {
      throw GGError('RESPALDO', 'No es un respaldo de G&G Events compatible.');
    }
    if (obj.checksum !== sha256Hex(canonicalJson(obj.state))) {
      throw GGError('RESPALDO', 'La suma de verificación no coincide: el respaldo fue modificado o está dañado.');
    }
    var state = migrate(obj.state);
    var problems = validateState(state);
    if (problems.length) throw GGError('RESPALDO', 'Respaldo inconsistente: ' + problems.slice(0, 5).join(' '), problems);
    return state;
  }

  function csvCell(v) {
    var s = v === null || v === undefined ? '' : String(v);
    // Neutraliza fórmulas al abrir en Excel (=, +, -, @, tab, CR) — inyección CSV.
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    if (/[";\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function toCsv(rows) {
    // Punto y coma: separador de lista de Excel en español. BOM para que abra con tildes.
    return '﻿' + rows.map(function (r) { return r.map(csvCell).join(';'); }).join('\r\n') + '\r\n';
  }

  function rosterCsv(state) {
    var rows = [['Número', 'Estado', 'Presente', 'Sigue a G&G', 'Sigue a Under-Fit', 'Excluido', 'Motivo', 'Última modificación']];
    sortedIds(state).forEach(function (n) {
      var e = state.roster.entries[idKey(n)];
      rows.push([n, STATUS_LABELS[statusOf(e)], e.presente ? 'sí' : 'no', e.sigueGG ? 'sí' : 'no', e.sigueUF ? 'sí' : 'no',
        e.excluido ? 'sí' : 'no', e.motivo, e.updatedAt || '']);
    });
    return toCsv(rows);
  }

  function resultsCsv(state) {
    var rows = [['Orden', 'Premio', 'Número', 'Origen', 'Entregado', 'Hora de entrega', 'Modo']];
    state.results.forEach(function (r, i) {
      rows.push([i + 1, r.prize, r.id, r.source, r.delivered ? 'sí' : 'no', r.deliveredAt || '', state.mode]);
    });
    if (state.draw) {
      rows.push([]);
      rows.push(['Suplentes en orden', state.draw.alternates.join(' ')]);
      rows.push(['Huella del padrón', state.draw.rosterHash]);
    }
    return toCsv(rows);
  }

  /* ---------- SHA-256 sincrónico (sin dependencias, funciona en file://) ---------- */

  var K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];

  function utf8Bytes(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.codePointAt(i);
      if (c > 0xffff) i++;
      if (c < 0x80) out.push(c);
      else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c < 0x10000) out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
      else out.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return out;
  }

  function sha256Hex(str) {
    var bytes = utf8Bytes(str);
    var bitLen = bytes.length * 8;
    bytes.push(0x80);
    while (bytes.length % 64 !== 56) bytes.push(0);
    var hi = Math.floor(bitLen / 0x100000000);
    var lo = bitLen >>> 0;
    bytes.push((hi >>> 24) & 255, (hi >>> 16) & 255, (hi >>> 8) & 255, hi & 255,
      (lo >>> 24) & 255, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var W = new Array(64);
    for (var off = 0; off < bytes.length; off += 64) {
      for (var t = 0; t < 16; t++) {
        W[t] = (bytes[off + 4 * t] << 24) | (bytes[off + 4 * t + 1] << 16) | (bytes[off + 4 * t + 2] << 8) | bytes[off + 4 * t + 3];
      }
      for (t = 16; t < 64; t++) {
        var x = W[t - 15], y = W[t - 2];
        var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (t = 0; t < 64; t++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + K[t] + W[t]) | 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var maj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    return H.map(function (v) { return ('00000000' + (v >>> 0).toString(16)).slice(-8); }).join('');
  }

  return {
    SCHEMA: SCHEMA, VERSION: VERSION, MODES: MODES, MAX_ID: MAX_ID, MAX_ALTERNATES: MAX_ALTERNATES,
    CHECKS: CHECKS, CHECK_LABELS: CHECK_LABELS, STATUS_LABELS: STATUS_LABELS,
    newState: newState, addLog: addLog, cleanText: cleanText,
    parseIdList: parseIdList, consecutiveIds: consecutiveIds, planRoster: planRoster, applyRoster: applyRoster,
    setConsecutive: setConsecutive, removeIds: removeIds, setDeclaredTotal: setDeclaredTotal, setEventName: setEventName,
    sortedIds: sortedIds, getEntry: getEntry, statusOf: statusOf, describeChecks: describeChecks,
    setCheck: setCheck, setExcluded: setExcluded, summary: summary, eligibleIds: eligibleIds,
    renamePrize: renamePrize, movePrize: movePrize,
    closeRoster: closeRoster, reopenRoster: reopenRoster,
    randomInt: randomInt, sampleWithoutReplacement: sampleWithoutReplacement,
    drawAllowed: drawAllowed, runDraw: runDraw, discardRehearsal: discardRehearsal, substitute: substitute,
    manualAward: manualAward, setDelivered: setDelivered, publicSnapshot: publicSnapshot,
    isRevealed: isRevealed, isPrizeRevealed: isPrizeRevealed, nextToReveal: nextToReveal,
    revealNext: revealNext, hideLast: hideLast, hideAll: hideAll, migrate: migrate,
    loadFakeData: loadFakeData,
    validateState: validateState, canonicalJson: canonicalJson, contentHash: contentHash, markBackup: markBackup, backupIsCurrent: backupIsCurrent, makeBackup: makeBackup, readBackup: readBackup,
    csvCell: csvCell, toCsv: toCsv, rosterCsv: rosterCsv, resultsCsv: resultsCsv, sha256Hex: sha256Hex
  };
});
