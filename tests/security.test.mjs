// Holes a guest at the table could use, kept shut: taking someone's seat by typing their name,
// joining many times over one connection, passing off another player's voice, calling the
// results of a race, and moves with the wrong types that cheat or freeze the table.
import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.Element ??= class {};
globalThis.DocumentFragment ??= class {};
globalThis.window ??= {};
globalThis.window.Peer ??= class {
  on() {}
  destroy() {}
};
globalThis.location ??= { search: '', protocol: 'http:', origin: 'http://localhost', pathname: '/' };
const { HostRoom } = await import('../public/core/room.js');
const { default: rook } = await import('../public/games/rook/index.js');
const { default: rally } = await import('../public/games/rally/index.js');
const { default: dogfight } = await import('../public/games/dogfight/index.js');
const euchre = await import('../public/games/euchre/engine.js');
const pinochle = await import('../public/games/pinochle/engine.js');
const roofline = await import('../public/games/roofline/engine.js');

// a guest's connection as the table sees it
function conn(peer = `peer-${Math.random().toString(36).slice(2)}`) {
  const handlers = {};
  const got = [];
  return {
    peer,
    open: true,
    got,
    on: (ev, fn) => ((handlers[ev] ||= []).push(fn), undefined),
    send: (m) => got.push(m),
    close() {
      this.open = false;
      for (const fn of handlers.close || []) fn();
    },
    say(msg) {
      for (const fn of handlers.data || []) fn(msg);
    },
    last: (t) => got.filter((m) => m.t === t).at(-1),
  };
}

function table(t, game = rook) {
  const room = new HostRoom({ game, profile: { name: 'Alan', hue: 210 }, online: true });
  t.after(() => room.close());
  room.schedule = () => {};
  return room;
}

const join = (room, name, token) => {
  const c = conn();
  room.acceptLink(c);
  c.say({ t: 'hello', name, token, hue: 1 });
  return c;
};

test('Seats: typing an away player’s name does not take their seat; the host can give it', (t) => {
  const room = table(t);
  const sara = join(room, 'Sara', 'saratoken01');
  const saraId = sara.last('welcome').playerId;
  room.start();
  const seat = room.seatOf(saraId);
  assert.ok(seat != null);
  // Sara's phone locks: her connection goes quiet, then drops
  sara.close();
  // someone else types "Sara" from another browser
  const other = join(room, 'sara', 'someoneelse1');
  const otherId = other.last('welcome').playerId;
  assert.notEqual(otherId, saraId, 'a new player, not Sara');
  assert.equal(room.seatOf(otherId), null, 'watches');
  assert.equal(room.seatOf(saraId), seat, 'Sara keeps her seat');
  assert.equal(room.players.get(saraId).token, 'saratoken01', 'Sara’s own token still works');
  assert.equal(other.last('state')?.view?.hands?.[seat], undefined, 'no look at Sara’s hand');
  assert.equal(room.lobby().players.find((p) => p.id === otherId).returning, saraId, 'the host is offered “Give seat”');

  // the host says yes: it really is Sara on a new phone
  assert.equal(room.giveSeat(otherId), true);
  assert.equal(other.last('welcome').playerId, saraId, 'the new device now plays as Sara');
  assert.equal(room.seatOf(saraId), seat);
  assert.equal(room.players.has(otherId), false);
  // and its messages count as Sara's from now on
  other.say({ t: 'chat', text: 'hi' });
  assert.equal(room.chatLog.at(-1).from, saraId);
});

test('Seats: Sara coming back on the same phone still gets her seat at once', (t) => {
  const room = table(t);
  const sara = join(room, 'Sara', 'saratoken01');
  const saraId = sara.last('welcome').playerId;
  room.start();
  sara.close();
  const back = join(room, 'Sara', 'saratoken01');
  assert.equal(back.last('welcome').playerId, saraId);
  assert.ok(back.last('state'), 'straight back into the game');
});

test('Seats: one connection saying hello again does not add players or take seats', (t) => {
  const room = table(t);
  const c = join(room, 'Ben', 'bentoken0001');
  for (let i = 0; i < 5; i++) c.say({ t: 'hello', name: `Ben${i}`, token: `bentoken99${i}` });
  assert.equal([...room.players.values()].filter((p) => !p.isHost).length, 1);
  assert.equal(room.seats.filter((s) => s.kind === 'human').length, 2, 'the host and Ben');
});

test('Voice: a guest’s voice address is its own connection, whatever it claims', (t) => {
  const room = table(t);
  const ben = join(room, 'Ben', 'bentoken0001');
  ben.say({ t: 'voice', on: true, peerId: 'gamecenter-v1-SOMEONE-ELSE', muted: false, mic: true });
  const me = room.lobby().players.find((p) => p.name === 'Ben');
  assert.equal(me.voice.peerId, ben.peer);
});

test('Races: only the host can call the results', (t) => {
  for (const game of [rally, dogfight]) {
    const room = table(t, game);
    const g = join(room, 'Ben', 'bentoken0001');
    room.start();
    g.say({ t: 'action', action: { type: 'finish', results: {} } });
    assert.equal(room.state.over, false, `${game.id}: a guest can't end the round`);
    assert.match(g.last('reject')?.text || '', /host/);
  }
});

test('Rally: a result gap that is not a time is dropped (it is drawn as HTML)', () => {
  const s = rally.engine.setup({ seed: 1, options: {} });
  const rows = ['1:23.45', '+2.10', '+1 lap', 'racing', '—', "<img src=x a='", "'onerror='/*"].map((gap) => ({ name: 'A', gap }));
  const out = rally.engine.apply(s, 0, { type: 'finish', results: { rows } }).results.rows.map((r) => r.gap);
  assert.deepEqual(out, ['1:23.45', '+2.10', '+1 lap', 'racing', '—', '', '']);
});

test('Card games: a move with the wrong type is not a legal move', () => {
  // Rook: a bid sent as text
  let s = rook.engine.setup({ seed: 172, options: {} });
  const bidder = rook.engine.actors(s)[0];
  const bid = rook.engine.legal(s, bidder).find((a) => a.type === 'bid');
  assert.equal(rook.engine.check(s, bidder, bid), null);
  assert.ok(rook.engine.check(s, bidder, { ...bid, amount: String(bid.amount) }), 'Rook: bid as text refused');

  // Euchre: a card wrapped in a list
  s = euchre.setup({ seed: 5, options: {} });
  for (let guard = 0; guard < 400 && s.phase !== 'play'; guard++) {
    const seat = euchre.actors(s)[0];
    s = euchre.apply(s, seat, euchre.legal(s, seat)[0]);
  }
  const seat = euchre.actors(s)[0];
  const card = euchre.legal(s, seat)[0].card;
  assert.ok(euchre.check(s, seat, { type: 'play', card: [card] }), 'Euchre: card in a list refused');

  // Pinochle: any move whose fields are lists instead of plain values
  let p = pinochle.setup({ seed: 3, options: {} });
  const ps = pinochle.actors(p)[0];
  for (const a of pinochle.legal(p, ps)) {
    const bad = Object.fromEntries(Object.entries(a).map(([k, v]) => [k, k === 'type' ? v : [v]]));
    if (Object.keys(a).length > 1) assert.ok(pinochle.check(p, ps, bad), `Pinochle: ${JSON.stringify(bad)} refused`);
  }
});

test('Roofline: a color or rack of the wrong type is refused, and the table never freezes', (t) => {
  const s = roofline.setup({ seed: 4, options: {}, players: 2 });
  const seat = roofline.actors(s)[0];
  const ok = roofline.legal(s, seat)[0];
  assert.equal(roofline.check(s, seat, ok), null);
  for (const bad of [{ color: 'constructor' }, { color: 'length' }, { rack: String(ok.rack) }, { src: String(ok.src) }, { color: 1.5 }]) {
    assert.ok(roofline.check(s, seat, { ...ok, src: -1, ...bad }), `refused: ${JSON.stringify(bad)}`);
    assert.ok(roofline.check(s, seat, { ...ok, ...bad }), `refused: ${JSON.stringify(bad)}`);
  }
});
