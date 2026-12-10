# motor-salas-p2p

Biblioteca standalone de **salas P2P para jogos web** — criar/entrar em sala com
código de 4 caracteres, identidade estável por aparelho, heartbeat, estado
versionado e migração de anfitrião. Um arquivo só (`room-net.js`), sem build,
sem dependências além do PeerJS (carregado por `<script>`).

> **Status: 0.1.2 — primeira versão, em revisão.** O repositório
> [`ederdandan/motor-salas-p2p`](https://github.com/ederdandan/motor-salas-p2p)
> já existe, vazio, aguardando o primeiro push após revisão e testes.
> **Não está no npm** — e não vai por enquanto (ver [Distribuição](#distribuição)).
> Os testes passam (`npm test`, 41/41), mas o fluxo real entre dois aparelhos
> ainda não foi testado.

A biblioteca **não sabe nada do seu jogo**: o jogo fornece o estado compartilhado
como um objeto JSON qualquer e duas funções (`getState()` / `applyState()`).
A biblioteca só transporta, versiona, ressincroniza e gerencia membros.
O anfitrião é a única autoridade sobre o estado.

## Como usar num jogo novo (~30 linhas)

```html
<script src="https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js"></script>
<script src="https://cdn.jsdelivr.net/gh/ederdandan/motor-salas-p2p@v0.1.2/room-net.js"></script>
<script>
  let shared = { word: 'GATO', tema: 'Animal', progress: {} }; // estado do jogo
  const net = RoomNet.create({
    prefix: 'meujogo:',            // localStorage do SEU jogo (ex.: 'bw:', 'ludo:')
    peerPrefix: 'meu-jogo-',       // prefixo do peerId (um por jogo)
    getProfile: () => ({ name: 'Luna', icon: '🌙' }),
    getState: () => shared,
    applyState: (state) => { shared = state; render(); },
    onLobby: (lobby) => renderLobby(lobby),
    onStart: (state) => startGameUI(state),
    onState: (state) => render(),
    onMemberJoined: (m, info) => toast(m.name + ' entrou'),
    onMemberLeft: (m, info) => toast(m.name + (info.dropped ? ' caiu' : ' saiu')),
    onHostChanged: (info) => toast(info.isHost ? 'Você é o anfitrião' : 'Novo anfitrião'),
    onEvent: (e) => { if (e.type === 'progress') onProgress(e.member, e.data); },
    onError: (err) => toast(err.message),
  });
  document.getElementById('criar').onclick = async () => {
    const code = await net.createRoom();          // ex.: '7K2P'
    showCode(code);
  };
  document.getElementById('entrar').onclick = async () => {
    await net.joinRoom(document.getElementById('codigo').value); // aceita texto colado
  };
  // Anfitrião começa a partida (só com >= 2 jogadores, todos prontos):
  document.getElementById('iniciar').onclick = () => net.startMatch({ word: 'GATO', tema: 'Animal', progress: {} });
  // Jogador avisa seu progresso; o anfitrião incorpora e republica:
  function meuPalpite(n) { net.sendProgress({ attempts: n }); }
  // No anfitrião, dentro de onEvent(progress): shared.progress[id] = data.attempts; net.publishState();
</script>
```

Veja a demonstração funcional em [`demo.html`](demo.html): dois jogadores
simulados na mesma página (criar/entrar, pronto, iniciar, trocar estado,
simular queda do anfitrião e do convidado, bot-proxy e log de eventos).
Basta abrir o arquivo num navegador — ele usa o PeerJS real.

## O que cada jogo precisa implementar

| Responsabilidade | Onde | Detalhe |
|---|---|---|
| Estado compartilhado | `getState()` / `applyState(state, meta)` | Um objeto JSON qualquer. A biblioteca versiona e difunde; o jogo decide o formato. |
| Perfil do jogador | `getProfile()` ou `profile` | `{ name, icon, photo }` (nome até 12 caracteres). |
| Progresso | `onEvent({type:'progress', member, data})` | O convidado manda `sendProgress(data)`; o **anfitrião** recebe, incorpora no estado e chama `publishState()`. O progresso do próprio anfitrião passa pelo mesmo caminho (evento local). |
| Fim de partida | `publishState('finished')` / `finishMatch()` | O jogo decide quando acaba e quem venceu. |
| Jogador que caiu | `onMemberLeft(m, {dropped:true})` + `getDroppedMembers()` | A biblioteca só marca offline. Se o jogo quiser um bot-proxy no lugar (como o Ludo faz), ele mesmo implementa — a demo mostra um exemplo. Quando o jogador volta com REJOIN, o jogo tira o bot. |
| Interface | lobby, pronto, botões | A biblioteca não renderiza nada: ela emite eventos e o jogo desenha. |

## API

### Criação

| Função | Descrição |
|---|---|
| `RoomNet.create(options)` (ou `new RoomNet(options)`) | Cria uma instância. Opções: `prefix` (padrão `'bw:'`), `peerPrefix` (padrão `'roomnet-'`), `maxPlayers` (4), `codeAlphabet`, `iceServers`, `Peer` (classe PeerJS injetada — testes), `storage` (localStorage injetado — testes), `profile` / `getProfile()`, `getState()`, `applyState()`, `timing`, callbacks. |
| `RoomNet.makeCode(alphabet?)` | Gera um código de 4 caracteres do alfabeto (sem `0/O/1/I/L`). |
| `RoomNet.normalizeCode(texto)` | Normaliza código digitado ou colado: `'7K2P'`, `'btl-4821'` → `'4821'`, `'entra na sala 7K2P pra jogar!'` → `'7K2P'`. |
| `RoomNet.VERSION` | `'0.1.1'`. |

### Sala

| Método | Descrição |
|---|---|
| `await createRoom()` | Cria a sala como anfitrião. Devolve o código (`'7K2P'`). Se o código estiver em uso, sorteia outro. |
| `await joinRoom(code, epoch?)` | Entra na sala. Aceita código puro ou texto colado. Resolve `{spectator, reason}` — `reason` é `'ROOM_FULL'` ou `'IN_PROGRESS'` quando entra como espectador. Rejeita se o código for inválido ou a sala não existir. |
| `leaveRoom()` | Saída graciosa: anfitrião passa a sala ao sucessor (ou fecha); convidado avisa `LEAVE`. |
| `crash()` | Simula o app sendo morto (sem `HOST_LEFT`): só para testes/demo. |
| `resumeSavedRoom()` | Reabre a sala salva no `localStorage` (anfitrião que recarregou). Se outro jogador já assumiu, volta como convidado. Devolve `true` se retomou algo. |
| `destroy()` | Desliga tudo (intervalos, peer, listeners). |

### Partida

| Método | Descrição |
|---|---|
| `toggleReady()` | Convidado marca/desmarca "Estou pronto". Devolve `false` se for espectador. |
| `canStart()` | Anfitrião, `>= 2` jogadores sentados, todos prontos e conectados. |
| `startMatch(initialState?)` | Anfitrião inicia: cria `gameId`, zera a versão, difunde `STATE`. Devolve `{gameId, version, phase}`. |
| `publishState(phase?)` | Anfitrião: incrementa a versão e difunde o `STATE` atual (`getState()`). |
| `finishMatch()` | Atalho para `publishState('finished')`. |
| `endMatch()` | Anfitrião volta a sala para o lobby (zera `gameId`/versão). |
| `sendProgress(data)` | Envia progresso (vai com `gameId` e `version` atuais). No anfitrião, cai no mesmo evento local. |
| `sendCustom(type, payload)` | Mensagem livre (ex.: sticker, chat): o anfitrião retransmite a todos. |
| `requestSync()` | Convidado pede `STATE` + `LOBBY` completos ao anfitrião. |

### Leitura

`getCode()`, `isHost()`, `getMyId()`, `getGameId()`, `getVersion()`,
`isSpectator()`, `getLobby()`, `getMembers()` (sem token), `getMember(id)`,
`getDroppedMembers()`, `getInviteLink()`, `readRoomFromUrl()`,
`setTiming(patch)` (encurta heartbeat/migração — usado pelos testes),
`on(evento, fn)` / `off(evento, fn)`.

## Eventos

| Evento / callback | Quando dispara |
|---|---|
| `onLobby(lobby)` | Lobby mudou (entrou/saiu alguém, pronto, queda, migração). |
| `onStart(state, meta)` | Partida nova começou (ou foi retomada com outro `gameId`). |
| `onState(state, meta)` | `STATE` aplicado (versão nova). `meta = {gameId, version, phase}`. |
| `onMemberJoined(member, {rejoined})` | Alguém entrou; `rejoined: true` quando voltou com REJOIN. |
| `onMemberLeft(member, {reason, dropped})` | Alguém saiu (`reason: 'left'`) ou caiu (`dropped: true`). |
| `onHostChanged({isHost, reason, successorId})` | Você virou anfitrião (ou deixou de ser). |
| `onReconnecting({status, ...})` | `create` / `connecting` / `lost` / `takeover` / `reopen` / `become-client` / `unstable`. |
| `onEvent(evento)` | `progress` (ver acima) e mensagens `CUSTOM` (`{type, ...payload, from}`). |
| `onError({type, message})` | Falha de conexão, sala fechada (`room-closed`), etc. |

Membros são `{id, name, icon, photo, isHost, ready, connected, spectator}`.
O `token` nunca sai do aparelho — `getMembers()` e o `LOBBY` público o removem.

## Mecânica (resumo)

- **Código:** 4 caracteres, alfabeto `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (sem
  `0/O/1/I/L` para não confundir). `peerId` é
  `<peerPrefix><código-minúsculo>` no epoch 0 e `…-h<epoch>` acima.
  ICE explícito: `stun.l.google.com:19302` e `global.stun.twilio.com:3478`.
- **Identidade:** chave estável por aparelho em `<prefix>pid` (16 bytes hex) +
  token por sala em `<prefix>session:<CÓDIGO>` (`{token, epoch}`).
  REJOIN casa pelo token; sem token, pelo hash SHA-256 do pid ou pelo nome
  na partida em andamento.
- **Persistência:** o anfitrião salva lobby + envelope de estado em
  `<prefix>host:<CÓDIGO>` e `<prefix>lastHost` a cada mudança. Recarregar
  reabre a sala; se outro jogador já assumiu (probe no epoch+1), o antigo
  anfitrião volta como convidado.
- **Heartbeat:** PING/PONG a cada 5 s nos dois lados. Anfitrião derruba
  conexões sem sinal há mais de 20 s; convidado sem PONG por 15 s (7 s se
  `HOST_AWAY`) fecha e tenta reconectar com backoff até 5 s.
- **Estado:** envelope `{gameId, version, phase, state}`, versionado, com
  fila ordenada de mensagens. `STATE`/progresso velho é ignorado. O PONG
  traz a assinatura do estado (`gameId|version|phase|progresso`); com
  assinatura diferente, fila vazia e mais de 3 s desde o último resync, o
  convidado pede `SYNC_REQUEST`.
- **Migração:** sem PONG por 15 s (8 s se `HOST_AWAY`), o primeiro convidado
  conectado assume com epoch+1 usando o último `STATE` recebido — palavra,
  tema e palpites continuam, sem sortear nada novo. `HOST_AWAY`/`HOST_BACK`
  vão por `visibilitychange`. Saída de propósito: `HOST_LEFT` com sucessor
  nomeado (primeiro conectado por ordem de entrada); sem sucessor,
  `ROOM_CLOSED`.
- **Queda de convidado:** o anfitrião marca `connected: false` e o progresso
  congela; com REJOIN ele retoma o mesmo lugar e id. O bot-proxy é
  responsabilidade do jogo (ver demo).
- **Lobby:** convidado tem Pronto; anfitrião só começa com `>= 2` jogadores e
  todos prontos. Sala cheia (máx 4) ou partida em andamento → espectador
  (recebe `LOBBY` + `STATE`, sem Pronto). Link de convite `?room=CÓDIGO`.

## Chaves de localStorage (prefixo configurável por jogo)

| Chave | Conteúdo |
|---|---|
| `<prefix>pid` | Chave estável do aparelho (16 bytes hex). |
| `<prefix>session:<CÓDIGO>` | `{token, epoch}` da sala. |
| `<prefix>host:<CÓDIGO>` | `{lobby, envelope, savedAt}` — salvo pelo anfitrião. |
| `<prefix>lastHost` | Código da última sala em que este aparelho foi anfitrião. |

Exemplos: Battle Wordle usa `bw:`, o Ludo usaria `ludo:`. Troque só o
`prefix` na criação — nada mais muda.

## Testes

```bash
npm test    # node:test nativo, sem dependências (unitários + integração)
npm run check  # node --check room-net.js
```

- `tests/unit.test.js` (30 testes): lógica pura, sem rede — código de sala,
  assinatura de estado, versão (STATE velho ignorado), regras de lobby,
  escolha de sucessor, epoch/peerId.
- `tests/integration.test.js` (11 testes): dois ou mais jogos ligados por um
  PeerJS falso em processo (`tests/fake-peer.js`) — criar/entrar/pronto/
  iniciar, progresso/STATE nos dois sentidos, queda do anfitrião com
  migração, volta do anfitrião como convidado, REJOIN do convidado, saída
  graciosa e espectador. Tempos encurtados via `timing`.
- `tests/fake-env.js`: storage falso em memória + `waitFor`/`sleep`.

**Resultado atual: 44/44 passando (rodado 1 vez; v0.1.2 inclui o teste de lobby na migração).

## Distribuição

- **GitHub + jsDelivr por tag, sem build:** um arquivo só. Depois da tag
  `v0.1.1`, use:
  `https://cdn.jsdelivr.net/gh/ederdandan/motor-salas-p2p@v0.1.2/room-net.js`
- **npm: NÃO, por enquanto.** Decisão do Eder (10/12/2026): o npm só entra
  depois que a biblioteca provar que funciona em pelo menos dois jogos reais
  em aparelhos de verdade. O `package.json` existe só para os scripts de
  teste e metadados, e está marcado `"private": true` para ninguém publicar
  sem querer.

## LIMITAÇÕES (leia antes de usar)

- **Jogos entre amigos, sem anti-cheat.** Qualquer pessoa com o código entra
  na sala. O token é identidade (para reconhecer quem voltou), não segurança:
  quem tiver o token de outro jogador pode se passar por ele. O anfitrião é a
  autoridade, mas ele também é só um celular — um anfitrião malicioso (ou com
  o jogo modificado) pode inventar qualquer estado. Não use para jogos com
  aposta, prêmio ou ranking oficial.
- **Depende da nuvem pública do PeerJS.** Sem servidor próprio: se o serviço
  do PeerJS cair, nenhuma sala abre. Os dados passam pelo servidor de
  sinalização do PeerJS (só para conectar os aparelhos; o jogo em si é
  peer-to-peer via WebRTC).
- **Se todos caírem, a sala morre.** Não há servidor guardando a partida: o
  último `STATE` vive nos aparelhos. Se o anfitrião e todos os convidados
  fecharem o app ao mesmo tempo, não há como retomar — é preciso criar outra
  sala. (Se só o anfitrião cair e houver convidados, a migração resolve.)
- **Máximo de 4 jogadores** por padrão (configurável com `maxPlayers`).
- **Sem criptografia** além do TLS do WebRTC: o estado viaja como JSON puro
  entre os aparelhos.
- **Navegador moderno** com WebRTC. Não funciona em WebView muito antiga.

## Simplificações em relação ao Ludo

A mecânica foi adaptada do jogo Ludo (repo `ederdandan/ludo`, lido só como
texto) e reescrita do zero — nada foi copiado. Ficou de fora, de propósito:

- **Sem QR code** de convite (só link `?room=` + copiar).
- **Sem `REJECT` de ACTION velha:** aqui o progresso velho é só ignorado
  (`version < lastVersion`), sem mensagem de rejeição.
- **Sem fila de ações ordenada por versão no jogo:** a biblioteca ordena as
  mensagens de rede (promise chain), mas a ordenação semântica do jogo
  (ex.: dois palpites no mesmo instante) é do jogo, via `version`.
- **Sem probe de epoch no `visibilitychange` do convidado:** só o anfitrião
  faz probe ao voltar; o convidado apenas ressincroniza.
- **Bot-proxy fora da biblioteca:** o Ludo embute o robô; aqui a biblioteca
  só avisa a queda e o jogo decide (a demo mostra como).
- **Sem persistência do estado no convidado:** só o anfitrião salva a sala;
  o convidado retoma o *lugar* (REJOIN), não o tabuleiro — o tabuleiro vem
  do `STATE` do anfitrião. (No Battle Wordle, a retomada local do tabuleiro
  continua sendo `bw:match:<CÓDIGO>`, do jogo, não da biblioteca.)

## Pendências para plugar no Battle Wordle

1. Trocar o Net inline do `index.html` (v0.6 congelado, não commitado) pelo
   `RoomNet`: `prefix: 'bw:'`, `peerPrefix: 'battle-wordle-'`.
2. O jogo passa `{word, tema, len, attempts, diff, phase, players:[...]}`
   como estado; progresso via `sendProgress` + `publishState()`.
3. Bot-proxy para convidado que cai (reaproveitar `state.bots`).
4. Retomada local do tabuleiro (`bw:match:<CÓDIGO>`) continua no jogo.
5. Testar de verdade entre dois aparelhos (celular + celular) e com o PWA
   instalado — hoje só existe teste com Peer falso.
6. **Battle Matemática:** mesmo motor, mas a equação secreta de cada jogador
   **nunca** vai no estado compartilhado — cada celular guarda a sua e só
   as cores/progresso viajam pelo P2P.

## Licença

MIT — ver [`LICENSE`](LICENSE).
