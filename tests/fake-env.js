'use strict';
/* Helpers de ambiente para os testes do motor-salas-p2p (Node, sem navegador).
 *
 * O room-net.js é UMD e usa `self` como raiz (crypto, localStorage,
 * location). No Node `self` não existe, então apontamos `self` para o
 * globalThis ANTES de carregar a biblioteca — assim ela enxerga o
 * WebCrypto real (SHA-256 de verdade para pid/token) e o TextEncoder.
 */
if (typeof globalThis.self === 'undefined') globalThis.self = globalThis;

function makeStorage() {
  const map = new Map();
  return {
    getItem(k) { const v = map.get(String(k)); return v === undefined ? null : v; },
    setItem(k, v) { map.set(String(k), String(v)); },
    removeItem(k) { map.delete(String(k)); },
    _dump() { return Object.fromEntries(map); },
    _keys() { return Array.from(map.keys()); },
  };
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitFor(cond, timeoutMs, label) {
  const deadline = Date.now() + (timeoutMs || 5000);
  let lastErr = null;
  for (;;) {
    try {
      const v = await cond();
      if (v) return v;
    } catch (e) { lastErr = e; }
    if (Date.now() > deadline) {
      throw new Error('waitFor expirou' + (label ? ': ' + label : '') +
        (lastErr ? ' (último erro: ' + lastErr.message + ')' : ''));
    }
    await sleep(25);
  }
}

module.exports = { makeStorage, sleep, waitFor };
