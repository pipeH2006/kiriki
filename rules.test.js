const test = require('node:test');
const assert = require('node:assert/strict');
const { startGame, applyAction, playAction, chooseBotAction, computeLegal, handScore, slotView } = require('./server');

function parseCard(text) {
  const suit = text.slice(-1);
  return { id: text, suit, rank: text.slice(0, -1), color: '♥♦'.includes(suit) ? 'red' : 'black' };
}

function makePlayer(id, cards) {
  const slots = [0, 1, 2, 3].map((i) => {
    if (!cards[i]) return null;
    return { card: parseCard(cards[i].replace('?', '')), faceUp: !cards[i].endsWith('?') };
  });
  return { id, name: id, connected: true, slots, seenBy: [[], [], [], []] };
}

/** Cards are written as rank + suit; a trailing "?" means face down. */
function makeRoom({ center, ana, rival = ['5♦'], turn = 0 }) {
  return {
    state: 'playing',
    turn,
    center: parseCard(center),
    kirikiId: null,
    finalTurns: new Set(),
    players: [makePlayer('ana', ana), makePlayer('rival', rival)],
  };
}

const anaPlays = (room, action) => applyAction(room, room.players[0], action);

test('una carta del mismo valor o palo entra al centro y conserva el turno', () => {
  for (const card of ['4♠', '7♥']) {
    const room = makeRoom({ center: '7♠', ana: [card, '9♥'] });
    assert.ok(anaPlays(room, { type: 'discard', slot: 0 }).ok);
    assert.equal(room.center.id, card);
    assert.equal(room.turn, 0);
  }
});

test('una carta que no coincide se rechaza', () => {
  const room = makeRoom({ center: '7♠', ana: ['4♥'] });
  assert.equal(anaPlays(room, { type: 'discard', slot: 0 }).ok, false);
  assert.equal(room.center.id, '7♠');
});

test('bloquear por palo roba el turno', () => {
  const room = makeRoom({ center: '7♠', ana: ['4♠', '9♥'], turn: 1 });
  assert.ok(anaPlays(room, { type: 'block', slot: 0 }).ok);
  assert.equal(room.turn, 0);
});

test('las especiales quedan en el centro', () => {
  const target = { playerId: 'rival', slot: 0 };
  const plays = {
    'J♠': { type: 'j', jSlot: 0, ...target },
    'Q♠': { type: 'q', qSlot: 0, mySlot: 1, ...target },
    'K♠': { type: 'kb', kbSlot: 0, mySlot: 1, ...target },
    'K♥': { type: 'redk', slot: 0 },
  };
  for (const [card, action] of Object.entries(plays)) {
    const room = makeRoom({ center: '7♦', ana: [card, '9♣'] });
    assert.ok(anaPlays(room, action).ok, card);
    assert.equal(room.center.id, card);
  }
});

test('la K roja se lanza fuera de turno sin robarlo', () => {
  const room = makeRoom({ center: '7♦', ana: ['K♥', '9♣'], turn: 1 });
  assert.ok(anaPlays(room, { type: 'redk', slot: 0 }).ok);
  assert.equal(room.turn, 1);
});

test('tomar la del centro la cambia por una carta propia y pasa el turno', () => {
  for (const given of ['Q♥', '10♥?']) {
    const room = makeRoom({ center: '2♠', ana: ['4♥', given] });
    assert.ok(anaPlays(room, { type: 'swap', slot: 1 }).ok);
    assert.equal(room.center.id, given.replace('?', ''));
    assert.equal(slotView(room, 'ana', 'ana', 1).rank, '2');
    assert.equal(room.turn, 1);
  }
});

test('tomar la del centro se rechaza fuera de turno o con una casilla vacía', () => {
  assert.equal(anaPlays(makeRoom({ center: '2♠', ana: ['4♥'], turn: 1 }), { type: 'swap', slot: 0 }).ok, false);
  assert.equal(anaPlays(makeRoom({ center: '2♠', ana: ['4♥'] }), { type: 'swap', slot: 3 }).ok, false);
});

test('ninguna acción acepta una casilla que no sea una posición de la mano', () => {
  const unprintable = { toString: null, valueOf: null };
  for (const field of ['slot', 'jSlot', 'qSlot', 'kbSlot', 'mySlot']) {
    for (const type of ['reveal', 'discard', 'redk', 'j', 'q', 'kb', 'swap']) {
      for (const slot of ['length', 'map', '__proto__', -1, 4, null, unprintable]) {
        const room = makeRoom({ center: '7♠', ana: ['4♠', 'K♥', '9♥?'] });
        assert.equal(anaPlays(room, { type, [field]: slot }).ok, false, type + ' con ' + JSON.stringify(slot));
        assert.equal(room.center.id, '7♠');
      }
    }
  }
});

test('robar y pasar ya no existen', () => {
  for (const type of ['draw', 'pass']) {
    assert.equal(anaPlays(makeRoom({ center: '7♠', ana: ['4♥'] }), { type }).ok, false);
  }
});

test('quien espió una carta no ve la que la reemplaza al tomar la del centro', () => {
  const room = makeRoom({ center: '7♠', ana: ['4♥'] });
  room.players[0].seenBy[0] = ['rival'];
  assert.equal(slotView(room, 'rival', 'ana', 0).rank, '4');
  anaPlays(room, { type: 'swap', slot: 0 });
  assert.deepEqual(slotView(room, 'rival', 'ana', 0), { hidden: true });
});

test('cada carta suma sus puntos', () => {
  const scoreOf = (...cards) => handScore(makePlayer('ana', cards));
  assert.equal(scoreOf('A♠', '2♥', '10♦'), 13);
  assert.equal(scoreOf('J♥', 'Q♥', 'K♣'), 36);
  assert.equal(scoreOf('K♥', 'K♦'), 0);
  assert.equal(scoreOf('9♥?'), 9);
});

function makeTable(hands, turn = 0) {
  const room = makeRoom({ center: '7♠', ana: hands[0], turn });
  room.players = hands.map((cards, i) => makePlayer(['ana', 'beto', 'caro'][i], cards));
  return room;
}

const reveal = (room, player) => applyAction(room, room.players[player], { type: 'reveal', slot: 0 });

test('tras el kiriki cada rival juega un turno y gana la suma más baja', () => {
  const room = makeTable([['5♥'], ['9♥?'], ['3♥?']], 1);
  assert.ok(applyAction(room, room.players[1], { type: 'kiriki' }).ok);
  assert.equal(room.turn, 2);
  assert.ok(reveal(room, 2).ok);
  assert.equal(room.turn, 0);
  assert.equal(room.state, 'playing');
  assert.ok(anaPlays(room, { type: 'swap', slot: 0 }).ok);
  assert.equal(room.state, 'over');
  assert.deepEqual(room.winnerIds, ['caro']);
  assert.equal(slotView(room, 'ana', 'beto', 0).rank, '9');
});

test('en un empate se comparte la victoria', () => {
  const room = makeTable([['3♥'], ['3♦?'], ['9♥?']]);
  anaPlays(room, { type: 'kiriki' });
  reveal(room, 1);
  reveal(room, 2);
  assert.deepEqual(room.winnerIds, ['ana', 'beto']);
});

test('en la última ronda no se bloquea ni se repite el kiriki', () => {
  const room = makeTable([['5♥'], ['9♥'], ['4♠']]);
  anaPlays(room, { type: 'kiriki' });
  assert.equal(applyAction(room, room.players[2], { type: 'block', slot: 0 }).ok, false);
  assert.equal(applyAction(room, room.players[1], { type: 'kiriki' }).ok, false);
  assert.equal(room.turn, 1);
});

test('kiriki solo se dice en el turno propio', () => {
  assert.equal(anaPlays(makeRoom({ center: '7♠', ana: ['4♥'], turn: 1 }), { type: 'kiriki' }).ok, false);
});

test('quedarse sin cartas cuenta como kiriki con 0 puntos', () => {
  const lastPlays = {
    '4♠': { type: 'discard', slot: 0 },
    'K♥': { type: 'redk', slot: 0 },
    'J♥': { type: 'j', jSlot: 0, playerId: 'beto', slot: 0 },
  };
  for (const [card, action] of Object.entries(lastPlays)) {
    const room = makeTable([[card], ['9♥?'], ['3♥?']]);
    assert.ok(anaPlays(room, action).ok);
    assert.equal(room.kirikiId, 'ana');
    reveal(room, 1);
    reveal(room, 2);
    assert.equal(room.state, 'over');
    assert.deepEqual(room.winnerIds, ['ana']);
  }
});

test('quedarse sin cartas al bloquear también da un turno más a cada rival', () => {
  const room = makeTable([['4♠'], ['9♥?'], ['3♥?']], 1);
  assert.ok(anaPlays(room, { type: 'block', slot: 0 }).ok);
  assert.equal(room.turn, 1);
  reveal(room, 1);
  reveal(room, 2);
  assert.equal(room.state, 'over');
});

test('quedarse sin cartas fuera de turno no le quita a nadie su último turno', () => {
  const room = makeTable([['5♥?'], ['9♥?'], ['K♥']], 1);
  assert.ok(applyAction(room, room.players[2], { type: 'redk', slot: 0 }).ok);
  assert.equal(room.turn, 1);
  reveal(room, 1);
  assert.equal(room.turn, 0);
  reveal(room, 0);
  assert.equal(room.state, 'over');
});

test('en la última ronda se salta a los ausentes y quien salió no puede ganar', () => {
  const room = makeTable([['5♥'], ['A♥'], ['9♥?']]);
  Object.assign(room.players[1], { connected: false, hasLeft: true });
  anaPlays(room, { type: 'kiriki' });
  assert.equal(room.turn, 2);
  reveal(room, 2);
  assert.deepEqual(room.winnerIds, ['ana']);
});

test('no se puede apuntar a rivales sin cartas', () => {
  const room = makeTable([['J♥', 'Q♥', 'K♣'], [], []]);
  const { j, q, kb } = computeLegal(room, room.players[0]);
  assert.deepEqual([j, q, kb], [[], [], []]);
});

test('el bot dice kiriki si la carta del centro ya no mejora su mano', () => {
  const room = makeRoom({ center: '10♠', ana: ['9♥', '8♥', '7♦'] });
  assert.deepEqual(chooseBotAction(room, room.players[0]), { type: 'kiriki' });
});

test('la última jugada dice qué cartas se movieron, nunca cuáles son', () => {
  const room = makeRoom({ center: '7♠', ana: ['Q♥', '9♥?'] });
  const act = { type: 'q', qSlot: 0, mySlot: 1, playerId: 'rival', slot: 0, extra: 'x' };
  playAction(room, room.players[0], act);
  assert.deepEqual(room.lastMove, { seq: 1, type: 'q', playerId: 'ana', slot: 0, tradedSlot: 1, targetId: 'rival', targetSlot: 0 });
  playAction(room, room.players[0], { type: 'swap', slot: 1 });
  assert.equal(room.lastMove.seq, 1);
});

test('las partidas entre bots terminan, sin jugadas inválidas ni cartas repetidas', () => {
  const MAX_MOVES = 1000;
  for (let game = 0; game < 300; game++) {
    const room = { players: [makePlayer('ana', []), makePlayer('rival', [])] };
    startGame(room);
    for (let move = 0; room.state === 'playing' && move < MAX_MOVES; move++) {
      const player = room.players[room.turn];
      assert.deepEqual(applyAction(room, player, chooseBotAction(room, player)), { ok: true });
    }
    assert.equal(room.state, 'over');
    const held = room.players.flatMap((p) => p.slots).filter(Boolean).map((s) => s.card);
    const ids = [room.center, ...held].map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length);
  }
});
