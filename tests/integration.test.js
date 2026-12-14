'use strict';
/* Testes de integração do motor-salas-p2p — dois (ou mais) jogos ligados
 * por um PeerJS falso em processo (tests/fake-peer.js).
 *
 * Cobre: criar/entrar/pronto/iniciar, progresso/STATE nos dois sentidos,
 * queda do anfitrião com migração, volta do anfitrião como convidado,
 * REJOIN do convidado, saída graciosa (HOST_LEFT) e espectador.
 *
 * Os tempos de heartbeat/migração são encurtados via setTiming/opção
 * `timing` — na vida real são 5s/15s etc.
 *
 * Rode com: npm test   (node:test nativo, sem dependências)
 */
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
require('./fake-env'); // aponta globalThis.self p/ o global (WebCrypto real)
const { create } = require('../room-net.js');
const { FakePeer } = require('./fake-peer');
const { makeStorage, waitFor } = require('./fake-env');

// Tempos curtos só para o teste (produção: hb 5000, pong 15000, migrate 15000).
const FAST = { hb: 60, drop: 300, pong: 300, away: 200, migrate: 250, awayMigrate: 150 };

const allNets = [];
afterEach(() => {
  for (const net of allNets.splice(0)) { try { net.destroy(); } catch (e) { /* ignora */ } }
  FakePeer.reset();
});

/* Um "jogador" = uma instância do RoomNet + o estado do jogo (um objeto
 * JSON qualquer — aqui, uma mini-partida de Wordle) + coletores de eventos.
 * Cada jogador tem seu próprio storage (um aparelho) e seu próprio nome. */
function makePlayer(name, opts) {
  opts = opts || {};
  const box = { state: { word: null, tema: null, progress: {} } };
  const events = { lobby: [], start: [], state: [], event: [], joined: [], left: [], hostChanged: [], error: [], reconnecting: [] };
  const net = create({
    prefix: 'bw:',
    peerPrefix: 'battle-wordle-',
    Peer: FakePeer,
    storage: opts.storage || makeStorage(),
    timing: FAST,
    maxPlayers: opts.maxPlayers || 4,
    getProfile: () => ({ name, icon: '🎮' }),
    getState: () => box.state,
    applyState: (s) => { box.state = JSON.parse(JSON.stringify(s)); },
    onLobby: (l) => events.lobby.push(l),
    onStart: (s, m) => events.start.push({ s, m }),
    onState: (s, m) => events.state.push({ s, m }),
    onMemberJoined: (m, info) => events.joined.push({ m, info }),
    onMemberLeft: (m, info) => events.left.push({ m, info }),
    onHostChanged: (info) => events.hostChanged.push(info),
    onError: (e) => events.error.push(e),
    onReconnecting: (info) => events.reconnecting.push(info),
    onEvent: (e) => events.event.push(e),
  });
  allNets.push(net);
  return { name, net, events, box, storage: net.storage || null,
    get state() { return box.state; } };
}

/* Sobe uma sala com anfitrião + 1 convidado, ambos prontos. */
async function roomWithGuest(host, guest) {
  const code = await host.net.createRoom();
  assert.equal(code.length, 4, 'código tem 4 caracteres');
  const joined = await guest.net.joinRoom(code);
  assert.equal(joined.spectator, false, 'convidado entra como jogador');
  await waitFor(() => host.net.getMembers().length === 2, 5000, 'convidado no lobby do anfitrião');
  await waitFor(() => guest.net.getLobby() !== null, 5000, 'lobby chegou ao convidado');
  return code;
}

async function startBattle(host, guest, word) {
  word = word || { word: 'GATO', tema: 'Animal', progress: {} };
  assert.equal(host.net.canStart(), false, 'sem pronto, não pode iniciar');
  guest.net.toggleReady();
  await waitFor(() => host.net.canStart(), 5000, 'todos prontos');
  const meta = host.net.startMatch(JSON.parse(JSON.stringify(word)));
  assert.ok(meta && meta.gameId, 'startMatch devolve gameId');
  await waitFor(() => guest.events.start.length === 1, 5000, 'START chegou ao convidado');
  assert.equal(host.events.start.length, 1, 'anfitrião também viu o START');
  assert.equal(guest.state.word, word.word, 'convidado tem a mesma palavra');
  assert.equal(guest.state.tema, word.tema, 'convidado tem o mesmo tema');
  assert.equal(guest.net.getGameId(), host.net.getGameId(), 'mesmo gameId nos dois');
  return meta;
}

describe('criar / entrar / pronto / iniciar', () => {
  it('sala com mesma palavra e tema nos dois lados', async () => {
    const host = makePlayer('Ana');
    const guest = makePlayer('Bia');
    const code = await roomWithGuest(host, guest);
    assert.equal(host.net.getCode(), code);
    assert.equal(guest.net.getCode(), code);
    assert.equal(host.net.isHost(), true);
    assert.equal(guest.net.isHost(), false);
    assert.equal(host.net.getMembers().length, 2);
    assert.equal(guest.net.getLobby().members.length, 2);
    assert.equal(host.events.joined.length, 1, 'onMemberJoined disparou no anfitrião');
    assert.equal(host.events.joined[0].m.name, 'Bia');
    await startBattle(host, guest);
    assert.equal(host.state.word, 'GATO');
  });

  it('entrar com texto colado ("sala XXXX") funciona', async () => {
    const host = makePlayer('Ana');
    const guest = makePlayer('Bia');
    const code = await host.net.createRoom();
    const joined = await guest.net.joinRoom('entra na sala ' + code + ' pra jogar!');
    assert.equal(joined.spectator, false);
    assert.equal(guest.net.getCode(), code);
  });

  it('código inválido é rejeitado na hora', async () => {
    const guest = makePlayer('Bia');
    await assert.rejects(() => guest.net.joinRoom('XX'), /4 caracteres/);
    await assert.rejects(() => guest.net.joinRoom(''), /4 caracteres/);
  });
});

describe('progresso e STATE', () => {
  it('progresso do convidado chega ao anfitrião e volta como STATE', async () => {
    const host = makePlayer('Ana');
    const guest = makePlayer('Bia');
    await roomWithGuest(host, guest);
    await startBattle(host, guest);

    guest.net.sendProgress({ attempts: 1, progress: 1 });
    const ev = await waitFor(() => host.events.event.find((e) => e.type === 'progress'), 5000, 'progresso no anfitrião');
    assert.equal(ev.member.id, guest.net.getMyId());
    assert.equal(ev.data.attempts, 1);

    // O jogo do anfitrião incorpora o progresso e republica o estado.
    host.box.state.progress[guest.net.getMyId()] = 1;
    host.net.publishState();
    await waitFor(() => guest.state.progress[guest.net.getMyId()] === 1, 5000, 'STATE com o progresso no convidado');
    assert.equal(guest.net.getVersion(), 1);
    assert.equal(host.net.getVersion(), 1);
  });

  it('progresso do anfitrião chega ao convidado via STATE', async () => {
    const host = makePlayer('Ana');
    const guest = makePlayer('Bia');
    await roomWithGuest(host, guest);
    await startBattle(host, guest);

    host.net.sendProgress({ attempts: 1, progress: 2 });
    const ev = await waitFor(() => host.events.event.find((e) => e.type === 'progress'), 5000, 'progresso local do anfitrião');
    assert.equal(ev.member.id, host.net.getMyId());
    host.box.state.progress[host.net.getMyId()] = 2;
    host.net.publishState();
    await waitFor(() => guest.state.progress[host.net.getMyId()] === 2, 5000, 'STATE no convidado');
  });
});

describe('revanche na mesma sala', () => {
  it('progresso da 2ª partida não é descartado pelo carimbo da 1ª', async () => {
    const host = makePlayer('Ana');
    const guest = makePlayer('Bia');
    await roomWithGuest(host, guest);
    await startBattle(host, guest);
    // Sobe a versão da 1ª partida e carimba lastVersion alto nos dois lados.
    for (let i = 0; i < 5; i++) host.net.publishState();
    await waitFor(() => guest.net.getVersion() === 5, 5000, 'versão 5 no convidado');
    guest.net.sendProgress({ attempts: 3, progress: 40 });
    await waitFor(() => host.events.event.some((e) => e.type === 'progress' && e.data.attempts === 3), 5000, 'progresso do convidado na 1ª');
    host.net.sendProgress({ attempts: 3, progress: 40 });
    await waitFor(() => host.events.event.some((e) => e.type === 'progress' && e.member.id === host.net.getMyId()), 5000, 'progresso do anfitrião na 1ª');
    host.net.finishMatch();
    await waitFor(() => guest.events.state.some((e) => e.m.phase === 'finished'), 5000, 'finished chega ao convidado');
    host.net.endMatch();
    await waitFor(() => guest.net.getLobby() && guest.net.getLobby().phase === 'lobby', 5000, 'convidado volta ao lobby');
    guest.net.toggleReady();
    await waitFor(() => host.net.canStart(), 5000, 'pronto da revanche');
    const meta2 = host.net.startMatch({ word: 'PATO', tema: 'Animal', progress: {} });
    await waitFor(() => guest.events.start.length === 2, 5000, 'revanche chega ao convidado');
    assert.equal(guest.net.getGameId(), meta2.gameId);
    // Versão recomeçou do 0: sem o reset por partida, estes dois progressos
    // (versão baixa) seriam descartados como "velhos" no anfitrião.
    guest.net.sendProgress({ attempts: 7, progress: 10 });
    const evG = await waitFor(() => host.events.event.find((e) => e.type === 'progress' && e.data.attempts === 7), 5000, 'progresso do convidado na revanche');
    assert.equal(evG.data.gameId, meta2.gameId);
    host.net.sendProgress({ attempts: 8, progress: 10 });
    const evH = await waitFor(() => host.events.event.find((e) => e.type === 'progress' && e.data.attempts === 8), 5000, 'progresso do anfitrião na revanche');
    assert.equal(evH.data.gameId, meta2.gameId);
  });
});

describe('queda do anfitrião e migração', () => {
  it('convidado assume como novo anfitrião com a mesma palavra', async () => {
    const host = makePlayer('Ana');
    const guest = makePlayer('Bia');
    await roomWithGuest(host, guest);
    await startBattle(host, guest);
    const gameId = host.net.getGameId();

    host.net.crash(); // app morto, sem HOST_LEFT
    await waitFor(() => guest.net.isHost(), 8000, 'migração para o convidado');
    assert.equal(guest.net.getGameId(), gameId, 'mesmo gameId depois da migração');
    assert.equal(guest.state.word, 'GATO', 'a palavra continua a mesma');
    assert.equal(guest.state.tema, 'Animal', 'o tema continua o mesmo');
    assert.equal(guest.net.epoch, 1, 'epoch subiu para 1');
    assert.ok(guest.events.hostChanged.some((h) => h.isHost === true), 'evento hostChanged');
    assert.equal(guest.net.getMembers().find((m) => m.id === host.net.getMyId() || m.name === 'Ana').connected, false, 'anfitrião antigo marcado offline');

    // O novo anfitrião continua a partida: publica estado e a versão anda.
    guest.box.state.progress[guest.net.getMyId()] = 1;
    assert.equal(guest.net.publishState(), true);
    assert.equal(guest.net.getVersion(), 1);
  });

  it('anfitrião antigo volta e vira convidado, no mesmo lugar', async () => {
    const host = makePlayer('Ana');
    const guest = makePlayer('Bia');
    await roomWithGuest(host, guest);
    await startBattle(host, guest);
    const hostId = host.net.getMyId();
    const hostStorage = host.storage;
    const gameId = host.net.getGameId();

    host.net.crash();
    await waitFor(() => guest.net.isHost(), 8000, 'migração');
    assert.equal(guest.net.getGameId(), gameId);

    // O aparelho da Ana volta: nova instância, mesmo storage (mesmo pid/token).
    const hostBack = makePlayer('Ana', { storage: hostStorage });
    const resumed = await hostBack.net.resumeSavedRoom();
    assert.equal(resumed, true, 'retomou a sala salva');
    await waitFor(() => hostBack.net.getMyId() === hostId, 8000, 'volta com o mesmo id de membro');
    assert.equal(hostBack.net.isHost(), false, 'não volta como anfitrião');
    assert.equal(hostBack.net.getGameId(), gameId, 'volta na mesma partida');
    assert.equal(hostBack.state.word, 'GATO', 'recebe o estado atual');
    await waitFor(() => {
      const m = guest.net.getMember(hostId);
      return m && m.connected === true && m.isHost === false;
    }, 5000, 'anfitrião antigo conectado como convidado no lobby do novo anfitrião');
  });

  it('anfitrião antigo volta com joinRoom na mesma instância (não só resumeSavedRoom)', async () => {
    const host = makePlayer('Ana');
    const guest = makePlayer('Bia');
    const code = await roomWithGuest(host, guest);
    await startBattle(host, guest);
    const hostId = host.net.getMyId();
    const gameId = host.net.getGameId();

    host.net.crash();
    await waitFor(() => guest.net.isHost(), 8000, 'migração');
    assert.equal(guest.net.epoch, 1, 'sala migrou para o epoch 1');

    // A Ana volta pelo fluxo normal de entrar numa sala, na MESMA
    // instância que era anfitriã (o join começa no epoch 0, que não
    // existe mais, e precisa subir para o epoch 1 sozinho).
    const joined = await host.net.joinRoom(code);
    assert.equal(joined.spectator, false, 'volta como jogadora, não espectadora');
    assert.equal(host.net.getMyId(), hostId, 'volta com o mesmo id de membro');
    assert.equal(host.net.isHost(), false, 'não volta como anfitriã');
    // O STATE chega logo depois do WELCOME: espera ele antes de conferir.
    await waitFor(() => host.net.getGameId() === gameId, 5000, 'volta na mesma partida');
    await waitFor(() => host.state.word === 'GATO', 5000, 'recebe o estado atual');
    await waitFor(() => {
      const m = guest.net.getMember(hostId);
      return m && m.connected === true;
    }, 5000, 'nova anfitriã vê a Ana conectada de novo');
  });

  it('saída graciosa (HOST_LEFT) passa a sala na hora', async () => {
    const host = makePlayer('Ana');
    const guest = makePlayer('Bia');
    await roomWithGuest(host, guest);
    const hostId = host.net.getMyId();

    host.net.leaveRoom();
    await waitFor(() => guest.net.isHost(), 5000, 'sucessor assumiu na hora');
    assert.equal(guest.net.epoch, 1);
    assert.equal(host.net.isHost(), false);
    assert.equal(host.net.getCode(), null, 'quem saiu não está mais na sala');
    const old = guest.net.getMember(hostId);
    assert.ok(!old || old.connected === false, 'anfitrião antigo sai do lobby');
  });

  it('dois sucessores promovem juntos: um vira anfitrião, o outro vira cliente dele', async () => {
    const host = makePlayer('Ana');
    const first = makePlayer('Bia');
    const second = makePlayer('Caio');
    const code = await host.net.createRoom();
    await first.net.joinRoom(code);
    await second.net.joinRoom(code);
    await waitFor(() => host.net.getMembers().length === 3, 5000, '3 na sala');
    await waitFor(() => first.net.getLobby() !== null, 5000, 'lobby chegou ao primeiro');
    await waitFor(() => second.net.getLobby() !== null, 5000, 'lobby chegou ao segundo');
    second.net.toggleReady();
    await startBattle(host, first);
    const gameId = host.net.getGameId();

    // Os dois sucessores percebem a queda juntos e tentam promover no
    // mesmo instante: só um consegue abrir o peer do epoch 1; o outro
    // recebe 'unavailable-id' e vira cliente do vencedor (_becomeClientOf).
    // Regressão: destruir o peer rejeitado não pode desregistrar o peer
    // do vencedor (fake-peer), e o join do perdedor não pode ficar com
    // rejeição sem handler (room-net).
    host.net.crash();
    await waitFor(() => first.net.isHost() || second.net.isHost(), 8000, 'um sucessor assume');
    const winner = first.net.isHost() ? first : second;
    const loser = first.net.isHost() ? second : first;
    assert.equal(winner.net.epoch, 1, 'vencedor no epoch 1');
    assert.equal(winner.net.getGameId(), gameId, 'vencedor na mesma partida');
    assert.equal(winner.state.word, 'GATO', 'vencedor com a mesma palavra');
    // O perdedor volta como cliente do vencedor, na mesma partida.
    await waitFor(() => loser.net.isHost() === false && loser.net.getGameId() === gameId, 8000, 'perdedor vira cliente do vencedor');
    assert.equal(loser.state.word, 'GATO', 'perdedor recebe o estado atual');
    await waitFor(() => {
      const m = winner.net.getMember(loser.net.getMyId());
      return m && m.connected === true && m.isHost === false;
    }, 5000, 'vencedor vê o perdedor conectado como convidado');
    // Nenhum erro sem handler no caminho (uma rejeição sem handler
    // derrubaria o processo Node antes de chegar aqui).
    assert.equal(loser.events.error.length, 0, 'perdedor sem erro');
  });

  it('migração no meio da batalha: novo anfitrião recebe lobby com o antigo offline', async () => {
    const host = makePlayer('Ana');
    const guest = makePlayer('Bia');
    const code = await host.net.createRoom();
    await guest.net.joinRoom(code);
    await waitFor(() => host.net.getMembers().length === 2, 5000, '2 na sala');
    await waitFor(() => guest.net.getLobby() !== null, 5000, 'lobby chegou ao convidado');
    await startBattle(host, guest);
    const gameId = host.net.getGameId();
    const hostId = host.net.getMyId();
    // Limpa os eventos de lobby anteriores: o que importa é o evento
    // emitido pela migração (_hostRoom ao restaurar no meio do jogo).
    guest.events.lobby.length = 0;
    host.net.crash();
    await waitFor(() => guest.net.isHost(), 8000, 'convidado assume');
    assert.equal(guest.net.getGameId(), gameId, 'mesma partida após migração');
    assert.equal(guest.state.word, 'GATO', 'mesma palavra após migração');
    // Regressão: _hostRoom só emitia 'lobby' ao restaurar fora da
    // partida; no meio da batalha o jogo do novo anfitrião nunca
    // espelhava os flags — o antigo continuava 'conectado' no estado
    // da partida e nenhum bot-proxy era criado para ele.
    await waitFor(() => guest.events.lobby.some((l) => {
      const m = l.members.find((x) => x.id === hostId);
      return m && m.connected === false;
    }), 8000, 'novo anfitrião recebe lobby com o antigo offline');
    const m = guest.net.getMember(hostId);
    assert.ok(m && m.connected === false, 'lobby do novo anfitrião marca o antigo offline');
  });
});

describe('convidado que cai e volta (REJOIN)', () => {
  it('retoma o mesmo lugar e o mesmo id', async () => {
    const host = makePlayer('Ana');
    const guest = makePlayer('Bia');
    await roomWithGuest(host, guest);
    await startBattle(host, guest);
    const code = host.net.getCode();
    const guestId = guest.net.getMyId();
    const guestStorage = guest.storage;

    guest.net.crash(); // cai no meio da batalha
    await waitFor(() => {
      const m = host.net.getMember(guestId);
      return m && m.connected === false;
    }, 5000, 'anfitrião marcou o convidado como offline');
    assert.equal(host.net.getDroppedMembers().some((m) => m.id === guestId), true, 'convidado na lista de caídos');
    assert.equal(host.net.getGameId(), guest.net.getGameId(), 'partida continua no anfitrião');

    // Volta no mesmo aparelho: nova instância, mesmo storage (mesmo token).
    const guestBack = makePlayer('Bia', { storage: guestStorage });
    const joined = await guestBack.net.joinRoom(code);
    assert.equal(joined.spectator, false, 'volta como jogador, não espectador');
    assert.equal(guestBack.net.getMyId(), guestId, 'mesmo id de membro');
    await waitFor(() => {
      const m = host.net.getMember(guestId);
      return m && m.connected === true;
    }, 5000, 'anfitrião vê o convidado conectado de novo');
    assert.equal(host.net.getDroppedMembers().length, 0, 'ninguém mais caído');
    assert.ok(host.events.joined.some((j) => j.info && j.info.rejoined && j.m.id === guestId),
      'anfitrião viu o retorno como REJOIN');
    await waitFor(() => guestBack.state.word === 'GATO', 5000, 'recebe o estado atual ao voltar');
  });
});

describe('espectador', () => {
  it('sala cheia (máx 2) vira espectador com ROOM_FULL', async () => {
    const host = makePlayer('Ana', { maxPlayers: 2 });
    const guest = makePlayer('Bia', { maxPlayers: 2 });
    const late = makePlayer('Cid', { maxPlayers: 2 });
    const code = await roomWithGuest(host, guest);
    const joined = await late.net.joinRoom(code);
    assert.equal(joined.spectator, true);
    assert.equal(joined.reason, 'ROOM_FULL');
    assert.equal(late.net.isSpectator(), true);
    assert.equal(late.net.toggleReady(), false, 'espectador não tem botão de pronto');
    await waitFor(() => late.net.getLobby() !== null, 5000, 'lobby chegou ao espectador');
    assert.equal(late.net.getLobby().members.length, 2, 'espectador vê o lobby, sem entrar nele');
  });

  it('partida em andamento vira espectador com IN_PROGRESS e recebe o STATE', async () => {
    const host = makePlayer('Ana');
    const guest = makePlayer('Bia');
    const late = makePlayer('Cid');
    await roomWithGuest(host, guest);
    await startBattle(host, guest);
    const joined = await late.net.joinRoom(host.net.getCode());
    assert.equal(joined.spectator, true);
    assert.equal(joined.reason, 'IN_PROGRESS');
    await waitFor(() => late.state.word === 'GATO', 5000, 'espectador recebe o estado da partida');
    assert.equal(late.net.getGameId(), host.net.getGameId());
  });
});

describe('split-brain: anfitrião antigo volta durante a migração', () => {
  it('retoma antes da promoção e cede quando o sucessor aparece', async () => {
    const host = makePlayer('Ana');
    const guest = makePlayer('Bia');
    await roomWithGuest(host, guest);
    await startBattle(host, guest);
    const hostId = host.net.getMyId();
    const hostStorage = host.storage;
    const gameId = host.net.getGameId();

    host.net.crash();
    // Ana volta rápido, ANTES de a Bia promover: sonda não acha
    // sucessor e ela retoma a sala como anfitriã (epoch 0)...
    const hostBack = makePlayer('Ana', { storage: hostStorage });
    await hostBack.net.resumeSavedRoom();
    // ...mas a Bia pode promover no meio do caminho. No fim tem que
    // sobrar UM anfitrião só, com os dois na mesma partida.
    await waitFor(() => {
      const hosts = [hostBack, guest].filter((x) => x.net.isHost()).length;
      const ana = guest.net.getMember(hostId);
      const bia = hostBack.net.getMember(guest.net.getMyId());
      return hosts === 1 &&
        hostBack.net.getGameId() === gameId && guest.net.getGameId() === gameId &&
        ((ana && ana.connected) || (bia && bia.connected));
    }, 10000, 'um só anfitrião, os dois conectados na mesma partida');
    assert.equal(hostBack.state.word, 'GATO');
    assert.equal(guest.state.word, 'GATO');
  });
});

describe('lobby info e recado de espectador', () => {
  it('setLobbyInfo do anfitrião chega ao convidado e a quem entra depois', async () => {
    const host = makePlayer('Ana');
    const guest = makePlayer('Bia');
    const code = await roomWithGuest(host, guest);
    assert.equal(host.net.setLobbyInfo({ diff: 'dificil' }), true);
    await waitFor(() => guest.net.getLobbyInfo() && guest.net.getLobbyInfo().diff === 'dificil',
      5000, 'convidado vê o nível da sala');
    const late = makePlayer('Cid');
    await late.net.joinRoom(code);
    await waitFor(() => late.net.getLobbyInfo() && late.net.getLobbyInfo().diff === 'dificil',
      5000, 'quem entra depois também vê');
    assert.equal(guest.net.setLobbyInfo({ diff: 'facil' }), false, 'convidado não muda a info da sala');
  });

  it('CUSTOM de espectador não chega a ninguém; de jogador chega com nome', async () => {
    const host = makePlayer('Ana');
    const guest = makePlayer('Bia');
    await roomWithGuest(host, guest);
    await startBattle(host, guest);
    const late = makePlayer('Cid');
    await late.net.joinRoom(host.net.getCode());
    assert.equal(late.net.isSpectator(), true);
    late.net.sendCustom('sticker', { idx: 4 });
    guest.net.sendCustom('sticker', { idx: 0 });
    await waitFor(() => host.events.event.some((e) => e.type === 'sticker' && e.fromName === 'Bia'),
      5000, 'sticker da jogadora chega com o nome dela');
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(host.events.event.filter((e) => e.type === 'sticker').length, 1,
      'sticker do espectador não atravessa');
    assert.ok(!host.events.event.some((e) => e.fromName === '?'), 'nada chega como ?');
  });
});

describe('saída explícita e limpeza da revanche', () => {
  it('quem sai de propósito no meio da partida sai do lobby; quem cai mantém o lugar', async () => {
    const host = makePlayer('Ana');
    const guest = makePlayer('Bia');
    const third = makePlayer('Caio');
    const code = await host.net.createRoom();
    await guest.net.joinRoom(code);
    await third.net.joinRoom(code);
    await waitFor(() => host.net.getMembers().length === 3, 5000, '3 na sala');
    await waitFor(() => guest.net.getLobby() && third.net.getLobby(), 5000, 'lobby chegou aos convidados');
    guest.net.toggleReady(); third.net.toggleReady();
    await waitFor(() => host.net.canStart(), 5000, 'todos prontos');
    host.net.startMatch({ word: 'GATO', tema: 'Animal', progress: {} });
    await waitFor(() => guest.net.getGameId() && third.net.getGameId(), 5000, 'partida nos três');
    const guestId = guest.net.getMyId(), thirdId = third.net.getMyId();
    third.net.crash(); // caiu: mantém o lugar para voltar
    await waitFor(() => { const m = host.net.getMember(thirdId); return m && m.connected === false; },
      5000, 'caído marcado offline, ainda membro');
    guest.net.leaveRoom(); // saiu de propósito: some do lobby
    await waitFor(() => !host.net.getMember(guestId), 5000, 'quem saiu some do lobby');
    assert.ok(host.net.getMember(thirdId), 'quem caiu continua membro');
    // Fim da partida: quem caiu e não voltou sai do lobby da revanche.
    host.net.finishMatch();
    host.net.endMatch();
    assert.ok(!host.net.getMember(thirdId), 'offline limpo do lobby da revanche');
    assert.equal(host.net.canStart(), false, 'sozinho não começa');
  });
});
