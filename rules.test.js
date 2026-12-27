const test = require('node:test');
const assert = require('node:assert/strict');
const { startGame, applyAction, chooseBotAction, slotView } = require('./server');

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
    deck: [parseCard('2♣'), parseCard('3♣')],
    discardPile: [],
    players: [makePlayer('ana', ana), makePlayer('rival', rival)],
  };
}

const anaPlays = (room, action) => applyAction(room, room.players[0], action);

test('una carta del mismo valor o palo entra al centro y conserva el turno', () => {
  for (const card of ['4♠', '7♥']) {
    const room = makeRoom({ center: '7♠', ana: [card, '9♥'] });
    assert.ok(anaPlays(room, { type: 'discard', slot: 0 }).ok);
    assert.equal(room.center.id, card);
    assert.deepEqual(room.discardPile.map((c) => c.id), ['7♠']);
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

test('robar y pasar solo se permiten sin una carta visible para jugar', () => {
  for (const type of ['draw', 'pass']) {
    for (const hand of [['4♠'], ['J♦'], ['Q♥', '9♥']]) {
      assert.equal(anaPlays(makeRoom({ center: '7♠', ana: hand }), { type }).ok, false, type + ' con ' + hand);
    }
    for (const hand of [['4♥', '9♠?'], ['Q♥'], ['K♣']]) {
      assert.ok(anaPlays(makeRoom({ center: '7♠', ana: hand }), { type }).ok, type + ' con ' + hand);
    }
  }
});

test('gana quien juega una J como última carta', () => {
  const room = makeRoom({ center: '7♠', ana: ['J♥'] });
  anaPlays(room, { type: 'j', jSlot: 0, playerId: 'rival', slot: 0 });
  assert.equal(room.state, 'over');
  assert.equal(room.winnerId, 'ana');
});

test('quien espió una carta no ve la que la reemplaza al robar', () => {
  const room = makeRoom({ center: '7♠', ana: ['4♥', '9♥', '10♥', '6♥'] });
  room.players[0].seenBy[0] = ['rival'];
  assert.equal(slotView(room, 'rival', 'ana', 0).rank, '4');
  assert.ok(anaPlays(room, { type: 'draw', replaceSlot: 0 }).ok);
  assert.deepEqual(slotView(room, 'rival', 'ana', 0), { hidden: true });
});

test('las partidas entre bots terminan, sin jugadas inválidas ni cartas perdidas', () => {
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
    const ids = [...room.deck, ...room.discardPile, room.center, ...held].map((c) => c.id);
    assert.equal(ids.length, 52);
    assert.equal(new Set(ids).size, 52);
  }
});
