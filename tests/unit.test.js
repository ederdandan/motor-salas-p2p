'use strict';
/* Testes unitários do motor-salas-p2p — lógica pura, sem rede.
 *
 * Cobre: geração/validação de código de sala, assinatura de estado,
 * comparação de versão (STATE velho é ignorado), regras de lobby
 * (máx 4, pronto obrigatório, espectador quando cheia/em andamento),
 * escolha de sucessor por ordem de entrada e epoch/peerId.
 *
 * Rode com: npm test   (node:test nativo, sem dependências)
 */
const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
require('./fake-env'); // aponta globalThis.self p/ o global (WebCrypto real)
const { create, RoomNet, makeCode, normalizeCode, VERSION } = require('../room-net.js');
const { makeStorage } = require('./fake-env');

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const FORBIDDEN = '01OIL';

function makeNet(extra) {
  return create(Object.assign({
    prefix: 'test:',
    storage: makeStorage(),
    getProfile: () => ({ name: 'Teste', icon: '🎮' }),
    getState: () => ({ word: 'GATO', tema: 'Animal', progress: {} }),
    applyState: () => {},
  }, extra || {}));
}

describe('código de sala', () => {
  it('makeCode gera 4 caracteres do alfabeto', () => {
    for (let i = 0; i < 200; i++) {
      const c = makeCode(ALPHABET);
      assert.equal(c.length, 4, 'código tem 4 caracteres: ' + c);
      for (const ch of c) assert.ok(ALPHABET.includes(ch), 'caractere fora do alfabeto: ' + ch);
    }
  });

  it('makeCode nunca usa 0, O, 1, I ou L (confundíveis)', () => {
    for (let i = 0; i < 500; i++) {
      const c = makeCode(ALPHABET);
      for (const ch of FORBIDDEN) assert.ok(!c.includes(ch), 'código com caractere proibido: ' + c);
    }
  });

  it('makeCode gera códigos variados', () => {
    const set = new Set();
    for (let i = 0; i < 200; i++) set.add(makeCode(ALPHABET));
    assert.ok(set.size > 150, 'pouca variação: ' + set.size + ' únicos em 200');
  });

  it('normalizeCode aceita o código puro', () => {
    assert.equal(normalizeCode('7K2P'), '7K2P');
    assert.equal(normalizeCode('7k2p'), '7K2P');
    assert.equal(normalizeCode('  7K2P  '), '7K2P');
  });

  it('normalizeCode aceita o formato antigo BTL-4821', () => {
    assert.equal(normalizeCode('BTL-4821'), '4821');
    assert.equal(normalizeCode('btl-4821'), '4821');
    assert.equal(normalizeCode('BTL4821'), '4821');
  });

  it('normalizeCode extrai o código de texto colado', () => {
    assert.equal(normalizeCode('Battle Wordle — sala 7K2P'), '7K2P');
    assert.equal(normalizeCode('entra na sala 7K2P pra jogar!'), '7K2P');
    assert.equal(normalizeCode('SALA 7K2P'), '7K2P');
  });

  it('normalizeCode devolve vazio para entrada inválida', () => {
    assert.equal(normalizeCode(''), '');
    assert.equal(normalizeCode(null), '');
    assert.equal(normalizeCode(undefined), '');
  });
});

describe('assinatura de estado', () => {
  it('é determinística para o mesmo envelope', () => {
    const net = makeNet();
    const env = { gameId: 'g1', version: 3, phase: 'game', state: { players: [{ id: 'a', attempts: 2, progress: 1, solved: false }] } };
    assert.equal(net._stateSignature(env), net._stateSignature(JSON.parse(JSON.stringify(env))));
  });

  it('muda quando a versão muda', () => {
    const net = makeNet();
    const base = { gameId: 'g1', version: 3, phase: 'game', state: { players: [] } };
    const next = Object.assign({}, base, { version: 4 });
    assert.notEqual(net._stateSignature(base), net._stateSignature(next));
  });

  it('muda quando o progresso de um jogador muda', () => {
    const net = makeNet();
    const a = { gameId: 'g1', version: 3, phase: 'game', state: { players: [{ id: 'a', attempts: 1, progress: 0, solved: false }] } };
    const b = { gameId: 'g1', version: 3, phase: 'game', state: { players: [{ id: 'a', attempts: 2, progress: 0, solved: false }] } };
    assert.notEqual(net._stateSignature(a), net._stateSignature(b));
  });

  it('muda quando a fase muda e aceita envelope sem jogadores', () => {
    const net = makeNet();
    const a = { gameId: 'g1', version: 1, phase: 'game', state: {} };
    const b = { gameId: 'g1', version: 1, phase: 'finished', state: {} };
    assert.notEqual(net._stateSignature(a), net._stateSignature(b));
    assert.equal(net._stateSignature(a), 'g1|1|game');
  });

  it('devolve null sem envelope', () => {
    assert.equal(makeNet()._stateSignature(null), null);
    assert.equal(makeNet()._stateSignature(undefined), null);
  });
});

describe('versão de STATE (o velho é ignorado)', () => {
  it('aplica STATE novo e ignora STATE velho do mesmo gameId', () => {
    const applied = [];
    const net = makeNet({ applyState: (s, meta) => applied.push({ s, meta }) });
    net._applyEnvelope({ gameId: 'g1', version: 5, phase: 'game', state: { word: 'GATO' } }, {});
    assert.equal(applied.length, 1);
    assert.equal(net.getVersion(), 5);
    net._applyEnvelope({ gameId: 'g1', version: 3, phase: 'game', state: { word: 'VELHO' } }, {});
    assert.equal(applied.length, 1, 'STATE velho não pode reaplicar');
    assert.equal(net.getVersion(), 5);
    net._applyEnvelope({ gameId: 'g1', version: 6, phase: 'game', state: { word: 'NOVO' } }, {});
    assert.equal(applied.length, 2);
    assert.equal(applied[1].s.word, 'NOVO');
  });

  it('STATE com gameId novo reinicia a versão (partida nova)', () => {
    const applied = [];
    const net = makeNet({ applyState: (s) => applied.push(s) });
    net._applyEnvelope({ gameId: 'g1', version: 9, phase: 'game', state: { word: 'GATO' } }, {});
    net._applyEnvelope({ gameId: 'g2', version: 0, phase: 'game', state: { word: 'CASA' } }, {});
    assert.equal(net.getGameId(), 'g2');
    assert.equal(net.getVersion(), 0);
    assert.equal(applied[1].word, 'CASA');
  });

  it('STATE de fase lobby zera gameId e versão', () => {
    const net = makeNet();
    net._applyEnvelope({ gameId: 'g1', version: 4, phase: 'game', state: { word: 'GATO' } }, {});
    net._applyEnvelope({ gameId: 'g1', version: 4, phase: 'lobby', state: {} }, {});
    assert.equal(net.getGameId(), null);
    assert.equal(net.getVersion(), 0);
  });
});

describe('regras de lobby', () => {
  function lobbyWith(members) {
    const net = makeNet();
    net.role = 'host';
    net.lobby = { code: '7K2P', epoch: 0, phase: 'lobby', members };
    return net;
  }
  const human = (id, ready, connected) => ({
    id, name: id, isBot: false, isHost: id === 'host',
    ready: !!ready, connected: connected !== false,
  });
  const bot = (id) => ({ id, name: id, isBot: true, isHost: false, ready: true, connected: true });

  it('precisa de ao menos 2 jogadores sentados', () => {
    assert.equal(lobbyWith([human('host', true)]).canStart(), false);
  });

  it('todos precisam estar prontos', () => {
    assert.equal(lobbyWith([human('host', true), human('a', false)]).canStart(), false);
    assert.equal(lobbyWith([human('host', true), human('a', true)]).canStart(), true);
  });

  it('jogador desconectado não trava quem ficou (mas precisa de 2 online)', () => {
    // Só o anfitrião online: não começa sozinho.
    assert.equal(lobbyWith([human('host', true), human('a', true, false)]).canStart(), false);
    // Dois online prontos + um caído sem pronto: revanche anda.
    assert.equal(lobbyWith([human('host', true), human('a', true), human('b', false, false)]).canStart(), true);
    // Online sem pronto continua travando.
    assert.equal(lobbyWith([human('host', true), human('a', false), human('b', true, false)]).canStart(), false);
  });

  it('bot não conta como jogador sentado', () => {
    assert.equal(lobbyWith([human('host', true), bot('bot1')]).canStart(), false);
    assert.equal(lobbyWith([human('host', true), human('a', true), bot('bot1')]).canStart(), true);
  });

  it('só o anfitrião pode iniciar', () => {
    const net = lobbyWith([human('host', true), human('a', true)]);
    net.role = 'client';
    assert.equal(net.canStart(), false);
  });

  it('getMembers esconde o token dos membros', () => {
    const net = lobbyWith([
      Object.assign(human('host', true), { token: 'segredo' }),
      Object.assign(human('a', true), { token: 'outro-segredo' }),
    ]);
    const members = net.getMembers();
    assert.equal(members.length, 2);
    assert.equal(members[0].token, undefined);
    assert.equal(members[1].token, undefined);
    assert.equal(members[0].name, 'host');
  });
});

describe('escolha de sucessor (saída graciosa)', () => {
  function captureHostLeave(members) {
    const net = makeNet();
    net.role = 'host';
    net.lobby = { code: '7K2P', epoch: 0, phase: 'lobby', members };
    net.gameId = null;
    const sent = [];
    net._sendAll = (msg) => sent.push(msg);
    net._clearHostSave = () => {};
    net._hostLeaveGraceful();
    return sent;
  }
  const member = (id, opts) => Object.assign(
    { id, name: id, isBot: false, isHost: id === 'host', connected: true },
    opts || {});

  it('nomeia o primeiro conectado por ordem de entrada', () => {
    const sent = captureHostLeave([member('host'), member('ana'), member('bia')]);
    const left = sent.find((m) => m.type === 'HOST_LEFT');
    assert.ok(left, 'esperava HOST_LEFT');
    assert.equal(left.payload.successor, 'ana');
  });

  it('pula quem está desconectado', () => {
    const sent = captureHostLeave([member('host'), member('ana', { connected: false }), member('bia')]);
    const left = sent.find((m) => m.type === 'HOST_LEFT');
    assert.equal(left.payload.successor, 'bia');
  });

  it('pula bots', () => {
    const sent = captureHostLeave([member('host'), member('bot1', { isBot: true }), member('ana')]);
    const left = sent.find((m) => m.type === 'HOST_LEFT');
    assert.equal(left.payload.successor, 'ana');
  });

  it('sem sucessor, fecha a sala (ROOM_CLOSED)', () => {
    const sent = captureHostLeave([member('host')]);
    assert.equal(sent.find((m) => m.type === 'HOST_LEFT'), undefined);
    assert.ok(sent.find((m) => m.type === 'ROOM_CLOSED'), 'esperava ROOM_CLOSED');
  });
});

describe('epoch e peerId', () => {
  it('epoch 0 não tem sufixo; epoch > 0 vira -hN', () => {
    const net = makeNet();
    assert.equal(net.peerIdFor('7K2P', 0), 'roomnet-7k2p');
    assert.equal(net.peerIdFor('7K2P', 1), 'roomnet-7k2p-h1');
    assert.equal(net.peerIdFor('7K2P', 2), 'roomnet-7k2p-h2');
  });

  it('peerId é sempre minúsculo e usa o prefixo configurado', () => {
    const net = makeNet({ peerPrefix: 'battle-wordle-' });
    assert.equal(net.peerIdFor('AbCd', 0), 'battle-wordle-abcd');
    assert.equal(net.peerIdFor('AbCd', 3), 'battle-wordle-abcd-h3');
  });

  it('prefixo de armazenamento é configurável por jogo', () => {
    const storage = makeStorage();
    const net = makeNet({ prefix: 'ludo:', storage });
    net._playerKey();
    assert.ok(storage._keys().some((k) => k === 'ludo:pid'), 'pid salvo com prefixo ludo:');
    const net2 = makeNet({ prefix: 'bw:', storage });
    net2._playerKey();
    assert.ok(storage._keys().some((k) => k === 'bw:pid'), 'pid salvo com prefixo bw:');
  });

  it('pid é estável no mesmo aparelho (mesmo storage)', () => {
    const storage = makeStorage();
    const a = makeNet({ storage });
    const b = makeNet({ storage });
    assert.equal(a._playerKey(), b._playerKey());
    assert.ok(a._playerKey().length >= 16);
  });
});

describe('metadados', () => {
  it('VERSION é 0.1.3', () => {
    assert.equal(VERSION, '0.1.3');
  });
});
