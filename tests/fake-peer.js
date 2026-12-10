'use strict';
/* PeerJS falso em processo, para os testes de integração do motor-salas-p2p.
 *
 * Imita só o que o room-net.js usa: `new Peer(id?, {config})`, eventos
 * 'open'/'error'/'connection'/'disconnected', `peer.connect(id)`,
 * `conn.send/on('data'|'open'|'close'|'error')`, `conn.close()`,
 * `peer.destroy()` e `peer.reconnect()`. A entrega é assíncrona
 * (setTimeout 0), como numa rede de verdade, mas sem sair do processo.
 *
 * Registro global por id: dois peers com o mesmo id → o segundo recebe
 * erro 'unavailable-id' (é assim que o anfitrião percebe que o código
 * já está em uso e sorteia outro). Conectar num id inexistente → erro
 * 'peer-unavailable' na conexão.
 */
class FakeConn {
  constructor(peer, remoteId) {
    this.peer = peer;
    this.remoteId = remoteId;
    this.open = false;
    this._handlers = {};
    this._paired = null;
    this._closed = false;
  }
  on(ev, fn) {
    (this._handlers[ev] = this._handlers[ev] || []).push(fn);
    return this;
  }
  _emit(ev, data) {
    const list = (this._handlers[ev] || []).slice();
    for (const fn of list) { try { fn(data); } catch (e) { /* ignora */ } }
  }
  _open() {
    if (this.open || this._closed) return;
    this.open = true;
    this._emit('open');
  }
  send(msg) {
    if (!this.open || !this._paired || !this._paired.open) return;
    const data = JSON.parse(JSON.stringify(msg));
    const paired = this._paired;
    setTimeout(() => { if (paired.open) paired._emit('data', data); }, 0);
  }
  close() {
    if (this._closed) return;
    this._closed = true;
    this.open = false;
    setTimeout(() => this._emit('close'), 0);
    if (this._paired && !this._paired._closed) {
      const paired = this._paired;
      paired._closed = true;
      paired.open = false;
      setTimeout(() => paired._emit('close'), 0);
    }
  }
}

class FakePeer {
  constructor(idOrOpts, maybeOpts) {
    let id = null;
    if (typeof idOrOpts === 'string') id = idOrOpts;
    this._handlers = {};
    this._conns = new Set();
    this.destroyed = false;
    this._taken = false;
    if (id) {
      if (FakePeer.registry.has(id)) {
        this.id = id;
        this._taken = true;
        setTimeout(() => this._emit('error', { type: 'unavailable-id' }), 0);
      } else {
        this.id = id;
        FakePeer.registry.set(id, this);
        setTimeout(() => { if (!this.destroyed) this._emit('open', id); }, 0);
      }
    } else {
      this.id = 'fake-' + Math.random().toString(36).slice(2, 10);
      FakePeer.registry.set(this.id, this);
      setTimeout(() => { if (!this.destroyed) this._emit('open', this.id); }, 0);
    }
  }
  on(ev, fn) {
    (this._handlers[ev] = this._handlers[ev] || []).push(fn);
    return this;
  }
  _emit(ev, data) {
    const list = (this._handlers[ev] || []).slice();
    for (const fn of list) { try { fn(data); } catch (e) { /* ignora */ } }
  }
  connect(remoteId, _opts) {
    const connA = new FakeConn(this, remoteId);
    this._conns.add(connA);
    if (this.destroyed) {
      setTimeout(() => connA._emit('error', { type: 'peer-unavailable' }), 0);
      return connA;
    }
    const remote = FakePeer.registry.get(remoteId);
    if (!remote || remote.destroyed) {
      setTimeout(() => connA._emit('error', { type: 'peer-unavailable' }), 0);
      return connA;
    }
    const connB = new FakeConn(remote, this.id);
    connA._paired = connB;
    connB._paired = connA;
    remote._conns.add(connB);
    setTimeout(() => {
      if (this.destroyed || remote.destroyed) return;
      remote._emit('connection', connB);
      // O lado remoto abre primeiro: quando o 'open' local dispara e o
      // jogo manda JOIN/PING na hora, o canal remoto já está pronto para
      // receber (igual ao PeerJS real, onde o canal já existe dos dois
      // lados quando o 'open' do iniciador dispara).
      connB._open();
      connA._open();
    }, 0);
    return connA;
  }
  reconnect() { /* sem efeito no falso; o 'open' original já aconteceu */ }
  disconnect() { /* sem efeito */ }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    // Só remove o registro se ESTE peer for o dono dele. Um peer criado
    // com id já em uso ('unavailable-id') nunca foi dono do id: destruir
    // ele não pode desregistrar o peer legítimo (igual ao PeerJS real,
    // onde cada socket só afeta o próprio registro no servidor).
    if (this.id && FakePeer.registry.get(this.id) === this) FakePeer.registry.delete(this.id);
    for (const c of Array.from(this._conns)) c.close();
    this._conns.clear();
  }
}
FakePeer.registry = new Map();
FakePeer.reset = function () {
  for (const p of Array.from(FakePeer.registry.values())) p.destroy();
  FakePeer.registry.clear();
};

module.exports = { FakePeer, FakeConn };
