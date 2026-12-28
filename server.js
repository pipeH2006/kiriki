const path = require('path');
const { randomUUID } = require('crypto');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;

app.use(express.static(path.join(__dirname, 'public')));

// ---------------------------------------------------------------------------
// Baraja
// ---------------------------------------------------------------------------
const SUITS = ['♠', '♥', '♦', '♣']; // picas, corazones, diamantes, tréboles
const RANKS = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];

const isRed = (s) => s === '♥' || s === '♦';
const isBlack = (s) => s === '♠' || s === '♣';
const isNumber = (r) => !['J', 'Q', 'K'].includes(r);
const matchesCenter = (card, center) => isNumber(card.rank) && (card.rank === center.rank || card.suit === center.suit);

function makeDeck() {
  const deck = [];
  let i = 0;
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({ id: 'c' + (i++), suit, rank, color: isRed(suit) ? 'red' : 'black' });
    }
  }
  return deck;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

// ---------------------------------------------------------------------------
// Salas
// ---------------------------------------------------------------------------
const rooms = new Map(); // code -> room

function makeRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code;
  do {
    code = '';
    for (let i = 0; i < 4; i++) code += chars[Math.floor(Math.random() * chars.length)];
  } while (rooms.has(code));
  return code;
}

function newPlayer({ id, name, socketId = null, isBot = false }) {
  return {
    id, name, socketId, connected: true, isBot,
    token: randomUUID(),
    graceTimer: null,
    hasLeft: false,
    slots: Array(4).fill(null),
    seenBy: [[], [], [], []],
  };
}

function newRoom(host) {
  const room = {
    code: makeRoomCode(),
    hostId: host.id,
    state: 'lobby', // lobby | playing | over
    players: [host],
    center: null,
    turn: 0,
    kirikiId: null,
    finalTurns: new Set(),
    finishedBy: null,
    winnerIds: [],
    lastMove: null,
    botTimer: null,
  };
  rooms.set(room.code, room);
  return room;
}

function findSeat(matches) {
  for (const room of rooms.values()) {
    const player = room.players.find(matches);
    if (player) return { room, player };
  }
  return {};
}

function seatOf(socket) {
  return findSeat((p) => p.socketId === socket.id);
}

function seatWithToken(token) {
  if (typeof token !== 'string') return {};
  return findSeat((p) => p.token === token);
}

function getPlayer(room, id) {
  return room.players.find((p) => p.id === id);
}

// ---------------------------------------------------------------------------
// Configuración de la partida
// ---------------------------------------------------------------------------
function startGame(room) {
  const deck = shuffle(makeDeck());

  // Carta central: una carta numérica (A-10)
  let center = null;
  for (let i = 0; i < deck.length; i++) {
    if (isNumber(deck[i].rank)) {
      center = deck.splice(i, 1)[0];
      break;
    }
  }
  room.center = center;

  // Repartir 4 cartas a cada jugador (matriz 2x2)
  for (const p of room.players) {
    p.slots = Array(4).fill(null);
    p.seenBy = [[], [], [], []];
    for (let i = 0; i < 4; i++) {
      p.slots[i] = { card: deck.pop(), faceUp: false };
    }
    // El jugador ve 2 de sus 4 cartas (elegidas al azar)
    const idx = [0, 1, 2, 3];
    shuffle(idx);
    p.slots[idx[0]].faceUp = true;
    p.slots[idx[1]].faceUp = true;
  }

  room.turn = 0;
  room.state = 'playing';
  room.kirikiId = null;
  room.finalTurns = new Set();
  room.finishedBy = null;
  room.winnerIds = [];
  recordMove(room, { type: 'deal' });
}

// ---------------------------------------------------------------------------
// Vistas (información oculta por jugador)
// ---------------------------------------------------------------------------
function slotView(room, viewerId, ownerId, slot) {
  const owner = getPlayer(room, ownerId);
  const s = owner.slots[slot];
  if (!s || !s.card) return null;
  if (viewerId === ownerId && room.state !== 'over') {
    return s.faceUp ? { suit: s.card.suit, rank: s.card.rank, color: s.card.color } : { hidden: true };
  }
  // Otro jugador: solo ve la carta si la ha "espiado" antes (J) o en un intercambio con vista
  return room.state === 'over' || owner.seenBy[slot].includes(viewerId)
    ? { suit: s.card.suit, rank: s.card.rank, color: s.card.color }
    : { hidden: true };
}

function computeLegal(room, p) {
  const myTurn = room.players[room.turn].id === p.id;
  const legal = {
    reveal: [], discard: [], redKOut: [],
    j: [], q: [], kb: [], block: [], swap: [],
    kiriki: myTurn && !room.kirikiId,
  };
  const hasRivalCard = room.players.some((q) => q !== p && cardCount(q) > 0);
  const hasCardToTrade = cardCount(p) > 1 && hasRivalCard;
  for (let i = 0; i < 4; i++) {
    const s = p.slots[i];
    if (!s || !s.card) continue;
    if (myTurn) legal.swap.push(i);
    if (!s.faceUp) {
      if (myTurn) legal.reveal.push(i);
      continue;
    }
    const r = s.card.rank;
    const c = s.card.color;
    if (r === 'K' && c === 'red') {
      legal.redKOut.push(i);
    } else if (r === 'J') {
      if (hasRivalCard) legal.j.push(i);
    } else if (r === 'Q') {
      if (hasCardToTrade) legal.q.push(i);
    } else if (r === 'K' && c === 'black') {
      if (hasCardToTrade) legal.kb.push(i);
    } else if (room.center && matchesCenter(s.card, room.center)) {
      legal.discard.push(i);
      if (!room.kirikiId) legal.block.push(i);
    }
  }
  return legal;
}

function viewFor(room, playerId) {
  const p = getPlayer(room, playerId);
  const players = room.players.map((q) => {
    const slots = q.slots.map((_, i) => slotView(room, playerId, q.id, i));
    return {
      id: q.id,
      name: q.name,
      connected: q.connected,
      cardCount: cardCount(q),
      score: room.state === 'over' ? handScore(q) : null,
      isTurn: room.state === 'playing' && room.turn === room.players.indexOf(q),
      isYou: q.id === playerId,
      slots,
    };
  });
  return {
    roomCode: room.code,
    state: room.state,
    paused: isPaused(room),
    hostId: room.hostId,
    youId: playerId,
    winnerIds: room.winnerIds,
    finishedBy: room.finishedBy,
    kirikiId: room.kirikiId,
    lastMove: room.lastMove,
    turnPlayerId: room.players[room.turn] ? room.players[room.turn].id : null,
    center: room.center ? { suit: room.center.suit, rank: room.center.rank, color: room.center.color } : null,
    players,
    legal: computeLegal(room, p),
  };
}

function broadcast(room) {
  for (const p of room.players) {
    if (p.socketId && p.connected) {
      io.to(p.socketId).emit('state', viewFor(room, p.id));
    }
  }
}

// ---------------------------------------------------------------------------
// Lógica de turnos y acciones
// ---------------------------------------------------------------------------
function cardCount(p) {
  return p.slots.filter((s) => s && s.card).length;
}

function cardPoints({ rank, color }) {
  if (rank === 'K') return color === 'red' ? 0 : 13;
  return { A: 1, J: 11, Q: 12 }[rank] ?? Number(rank);
}

function handScore(p) {
  return p.slots.filter(Boolean).reduce((sum, s) => sum + cardPoints(s.card), 0);
}

function endGame(room, winners, finishedBy) {
  room.state = 'over';
  room.finishedBy = finishedBy;
  room.winnerIds = winners.map((p) => p.id);
}

function endByPoints(room) {
  const contenders = room.players.filter((p) => !p.hasLeft);
  const lowest = Math.min(...contenders.map(handScore));
  endGame(room, contenders.filter((p) => handScore(p) === lowest), 'points');
}

function declareKiriki(room, player) {
  room.kirikiId = player.id;
  room.finalTurns = new Set(room.players.filter((p) => p !== player).map((p) => p.id));
}

function settleEmptyHand(room, player) {
  if (cardCount(player) > 0) return false;
  if (!room.kirikiId) declareKiriki(room, player);
  room.finalTurns.delete(player.id);
  if (room.players[room.turn] === player) endTurn(room);
  return true;
}

function playToCenter(room, player, slot) {
  room.center = player.slots[slot].card;
  player.slots[slot] = null;
  player.seenBy[slot] = [];
}

function endTurn(room) {
  room.finalTurns.delete(room.players[room.turn].id);
  nextTurn(room);
}

function nextTurn(room) {
  const n = room.players.length;
  for (let i = 1; i <= n; i++) {
    const idx = (room.turn + i) % n;
    const candidate = room.players[idx];
    const canPlay = candidate.connected && (!room.kirikiId || room.finalTurns.has(candidate.id));
    if (canPlay) {
      room.turn = idx;
      return;
    }
  }
  if (room.kirikiId) endByPoints(room);
}

function connectedCount(room) {
  return room.players.filter((p) => p.connected).length;
}

function isPaused(room) {
  return room.state === 'playing' && connectedCount(room) < 2;
}

function skipAbsentTurn(room) {
  if (room.state !== 'playing' || isPaused(room)) return;
  if (!room.players[room.turn].connected) nextTurn(room);
}

function fail(socket, msg) {
  socket.emit('error', msg);
}

// Intercambia las cartas de dos casillas (de dos jugadores)
function swapCards(ownerA, slotA, ownerB, slotB, blind) {
  const ca = ownerA.slots[slotA];
  const cb = ownerB.slots[slotB];
  ownerA.slots[slotA] = cb;
  ownerB.slots[slotB] = ca;
  ownerA.seenBy[slotA] = [];
  ownerB.seenBy[slotB] = [];
  if (blind) {
    // Cambio a ciegas: nadie conoce su nueva carta
    if (ownerA.slots[slotA]) ownerA.slots[slotA].faceUp = false;
    if (ownerB.slots[slotB]) ownerB.slots[slotB].faceUp = false;
  } else {
    // Cambio viendo: el que ejecuta (A) conoce la carta que recibe
    if (ownerA.slots[slotA]) ownerA.slots[slotA].faceUp = true;
    if (ownerB.slots[slotB]) ownerB.slots[slotB].faceUp = false;
  }
}

const SLOT_FIELDS = ['slot', 'jSlot', 'qSlot', 'kbSlot', 'mySlot'];

function hasInvalidSlot(act) {
  return SLOT_FIELDS.some((field) => act[field] !== undefined && ![0, 1, 2, 3].includes(act[field]));
}

function applyAction(room, player, act) {
  if (hasInvalidSlot(act)) return { ok: false, error: 'Casilla inválida.' };
  const myTurn = room.state === 'playing' && room.players[room.turn].id === player.id;

  switch (act.type) {
    // ---- Revelar una carta propia boca abajo ----
    case 'reveal': {
      if (!myTurn) return { ok: false, error: 'No es tu turno.' };
      const i = act.slot;
      const s = player.slots[i];
      if (!s || !s.card) return { ok: false, error: 'Esa casilla está vacía.' };
      if (s.faceUp) return { ok: false, error: 'Esa carta ya está visible.' };
      s.faceUp = true;
      endTurn(room);
      return { ok: true };
    }

    // ---- Lanzar una carta numérica que coincide con el centro ----
    case 'discard': {
      if (!myTurn) return { ok: false, error: 'No es tu turno.' };
      const i = act.slot;
      const s = player.slots[i];
      if (!s || !s.card) return { ok: false, error: 'Esa casilla está vacía.' };
      if (!s.faceUp) return { ok: false, error: 'Debes revelar esa carta antes de lanzarla.' };
      if (!matchesCenter(s.card, room.center)) {
        return { ok: false, error: 'Debe coincidir en valor o palo con la carta del centro.' };
      }
      playToCenter(room, player, i);
      settleEmptyHand(room, player);
      // Regla: si es tu turno y coincide, no pierdes el turno (otra jugada)
      return { ok: true };
    }

    // ---- K roja (vale 0): lanzar en cualquier momento ----
    case 'redk': {
      const i = act.slot;
      const s = player.slots[i];
      if (!s || !s.card) return { ok: false, error: 'Esa casilla está vacía.' };
      if (!s.faceUp) return { ok: false, error: 'Debes revelar esa carta antes de lanzarla.' };
      if (!(s.card.rank === 'K' && s.card.color === 'red')) return { ok: false, error: 'No es una K roja.' };
      playToCenter(room, player, i);
      settleEmptyHand(room, player);
      return { ok: true };
    }

    // ---- J: ver una carta de un contrincante (sin cambiar) ----
    case 'j': {
      if (!myTurn) return { ok: false, error: 'No es tu turno.' };
      const i = act.jSlot;
      const s = player.slots[i];
      if (!s || !s.card || !s.faceUp || s.card.rank !== 'J') return { ok: false, error: 'Debes jugar una J visible.' };
      const target = getPlayer(room, act.playerId);
      if (!target || target.id === player.id) return { ok: false, error: 'Contrincante inválido.' };
      const ts = target.slots[act.slot];
      if (!ts || !ts.card) return { ok: false, error: 'Esa casilla del contrincante está vacía.' };
      // Descartar la J y espiar la carta
      playToCenter(room, player, i);
      target.seenBy[act.slot].push(player.id);
      if (!settleEmptyHand(room, player)) endTurn(room);
      return { ok: true };
    }

    // ---- Q: cambiar sin mirar ----
    case 'q': {
      if (!myTurn) return { ok: false, error: 'No es tu turno.' };
      const i = act.qSlot;
      const s = player.slots[i];
      if (!s || !s.card || !s.faceUp || s.card.rank !== 'Q') return { ok: false, error: 'Debes jugar una Q visible.' };
      const mi = act.mySlot;
      if (mi === i) return { ok: false, error: 'Elige una carta distinta a la Q para intercambiar.' };
      const ms = player.slots[mi];
      if (!ms || !ms.card) return { ok: false, error: 'Tu casilla a intercambiar está vacía.' };
      const target = getPlayer(room, act.playerId);
      if (!target || target.id === player.id) return { ok: false, error: 'Contrincante inválido.' };
      const ts = target.slots[act.slot];
      if (!ts || !ts.card) return { ok: false, error: 'Esa casilla del contrincante está vacía.' };
      // Descartar la Q y hacer el cambio a ciegas
      playToCenter(room, player, i);
      swapCards(player, mi, target, act.slot, true);
      endTurn(room);
      return { ok: true };
    }

    // ---- K negra: cambiar viendo la carta del contrincante ----
    case 'kb': {
      if (!myTurn) return { ok: false, error: 'No es tu turno.' };
      const i = act.kbSlot;
      const s = player.slots[i];
      if (!s || !s.card || !s.faceUp || !(s.card.rank === 'K' && s.card.color === 'black')) {
        return { ok: false, error: 'Debes jugar una K negra visible.' };
      }
      const mi = act.mySlot;
      if (mi === i) return { ok: false, error: 'Elige una carta distinta a la K para intercambiar.' };
      const ms = player.slots[mi];
      if (!ms || !ms.card) return { ok: false, error: 'Tu casilla a intercambiar está vacía.' };
      const target = getPlayer(room, act.playerId);
      if (!target || target.id === player.id) return { ok: false, error: 'Contrincante inválido.' };
      const ts = target.slots[act.slot];
      if (!ts || !ts.card) return { ok: false, error: 'Esa casilla del contrincante está vacía.' };
      // Descartar la K negra y cambiar viendo
      playToCenter(room, player, i);
      swapCards(player, mi, target, act.slot, false);
      endTurn(room);
      return { ok: true };
    }

    // ---- Bloqueo: lanzar fuera de turno una carta del mismo valor o palo (roba el turno) ----
    case 'block': {
      if (myTurn) return { ok: false, error: 'Estás en tu turno: lanza la carta normalmente.' };
      if (room.kirikiId) return { ok: false, error: 'En la última ronda no se puede bloquear.' };
      const i = act.slot;
      const s = player.slots[i];
      if (!s || !s.card) return { ok: false, error: 'Esa casilla está vacía.' };
      if (!s.faceUp) return { ok: false, error: 'Debes revelar esa carta antes de lanzarla.' };
      if (!matchesCenter(s.card, room.center)) {
        return { ok: false, error: 'Solo puedes bloquear con una carta del mismo valor o palo que el centro.' };
      }
      playToCenter(room, player, i);
      // Roba el turno: pasa a ser tu turno
      room.turn = room.players.indexOf(player);
      settleEmptyHand(room, player);
      return { ok: true };
    }

    // ---- Tomar la carta del centro a cambio de una propia ----
    case 'swap': {
      if (!myTurn) return { ok: false, error: 'No es tu turno.' };
      const s = player.slots[act.slot];
      if (!s || !s.card) return { ok: false, error: 'Esa casilla está vacía.' };
      const taken = room.center;
      playToCenter(room, player, act.slot);
      player.slots[act.slot] = { card: taken, faceUp: true };
      endTurn(room);
      return { ok: true };
    }

    // ---- Decir kiriki: los demás juegan un turno más ----
    case 'kiriki': {
      if (!myTurn) return { ok: false, error: 'No es tu turno.' };
      if (room.kirikiId) return { ok: false, error: 'Ya dijeron kiriki.' };
      declareKiriki(room, player);
      endTurn(room);
      return { ok: true };
    }

    default:
      return { ok: false, error: 'Acción desconocida.' };
  }
}

const PLAYED_SLOT_FIELD = { j: 'jSlot', q: 'qSlot', kb: 'kbSlot' };

function recordMove(room, move) {
  room.lastMove = { ...move, seq: (room.lastMove?.seq ?? 0) + 1 };
}

/** Describes which cards moved, never what they are: every player receives it. */
function publicMove(player, act) {
  const move = { type: act.type, playerId: player.id };
  if (act.type === 'kiriki') return move;
  const playedField = PLAYED_SLOT_FIELD[act.type];
  if (!playedField) return { ...move, slot: act.slot };
  const aimed = { ...move, slot: act[playedField], targetId: act.playerId, targetSlot: act.slot };
  return act.type === 'j' ? aimed : { ...aimed, tradedSlot: act.mySlot };
}

function playAction(room, player, act) {
  const res = applyAction(room, player, act);
  if (res.ok) recordMove(room, publicMove(player, act));
  return res;
}

// ---------------------------------------------------------------------------
// Bot (modo contra la máquina)
// ---------------------------------------------------------------------------
const HIDDEN_CARD_ESTIMATE = 6.5;
const KIRIKI_MAX_SCORE = 8;
const MIN_SWAP_GAIN = 2;

function estimatedPoints(slot) {
  return slot.faceUp ? cardPoints(slot.card) : HIDDEN_CARD_ESTIMATE;
}

function worstSlot(bot, played) {
  return [0, 1, 2, 3]
    .filter((i) => i !== played && bot.slots[i])
    .sort((a, b) => estimatedPoints(bot.slots[b]) - estimatedPoints(bot.slots[a]))[0];
}

function randomItem(items) {
  return items[Math.floor(Math.random() * items.length)];
}

function pickOpponentCard(room, bot) {
  const opponent = randomItem(room.players.filter((p) => p !== bot && cardCount(p) > 0));
  const slot = randomItem([0, 1, 2, 3].filter((i) => opponent.slots[i]));
  return { playerId: opponent.id, slot };
}

function chooseBotAction(room, bot) {
  const legal = computeLegal(room, bot);
  const score = bot.slots.filter(Boolean).reduce((sum, s) => sum + estimatedPoints(s), 0);

  if (legal.discard.length) return { type: 'discard', slot: legal.discard[0] };
  if (legal.kiriki && score <= KIRIKI_MAX_SCORE) return { type: 'kiriki' };
  if (legal.kb.length) {
    const [kbSlot] = legal.kb;
    return { type: 'kb', kbSlot, mySlot: worstSlot(bot, kbSlot), ...pickOpponentCard(room, bot) };
  }
  if (legal.q.length) {
    const [qSlot] = legal.q;
    return { type: 'q', qSlot, mySlot: worstSlot(bot, qSlot), ...pickOpponentCard(room, bot) };
  }
  if (legal.j.length) return { type: 'j', jSlot: legal.j[0], ...pickOpponentCard(room, bot) };

  const worst = worstSlot(bot);
  const swapGain = estimatedPoints(bot.slots[worst]) - cardPoints(room.center);
  if (swapGain < MIN_SWAP_GAIN && legal.reveal.length) return { type: 'reveal', slot: legal.reveal[0] };
  if (swapGain <= 0 && legal.kiriki) return { type: 'kiriki' };
  return { type: 'swap', slot: worst };
}

function botDelayMs() {
  return Number(process.env.BOT_DELAY_MS ?? 1100 + Math.floor(Math.random() * 900));
}

function scheduleBotTurn(room) {
  if (room.state !== 'playing' || isPaused(room)) return;
  const cur = room.players[room.turn];
  if (!cur || !cur.isBot) return;
  if (room.botTimer) clearTimeout(room.botTimer);
  room.botTimer = setTimeout(() => {
    room.botTimer = null;
    if (room.state !== 'playing' || isPaused(room)) return;
    const now = room.players[room.turn];
    if (!now || !now.isBot) return;
    const res = playAction(room, now, chooseBotAction(room, now));
    if (!res.ok) {
      console.error('Jugada del bot rechazada en la sala ' + room.code + ': ' + res.error);
      endTurn(room);
    }
    broadcast(room);
    scheduleBotTurn(room);
  }, botDelayMs());
}

// ---------------------------------------------------------------------------
// Ausencias y reconexión
// ---------------------------------------------------------------------------
function reconnectGraceMs() {
  return Number(process.env.RECONNECT_GRACE_MS ?? 2 * 60 * 1000);
}

function markAbsent(room, player) {
  player.connected = false;
  player.socketId = null;
  skipAbsentTurn(room);
}

function settleAbsence(room, player) {
  player.graceTimer = null;
  if (room.state === 'lobby') removeFromLobby(room, player);
  settleRoom(room);
  broadcast(room);
}

function settleRoom(room) {
  const humans = room.players.filter((p) => !p.isBot);
  if (humans.some((p) => p.graceTimer)) return;
  const present = humans.find((p) => p.connected);
  if (!present) closeRoom(room);
  else if (isPaused(room)) endGame(room, [present], 'absence');
}

function removeFromLobby(room, player) {
  room.players = room.players.filter((p) => p !== player);
  if (room.hostId === player.id && room.players.length > 0) {
    room.hostId = (room.players.find((p) => p.connected) ?? room.players[0]).id;
  }
}

function closeRoom(room) {
  clearTimeout(room.botTimer);
  rooms.delete(room.code);
}

// ---------------------------------------------------------------------------
// Conexiones
// ---------------------------------------------------------------------------
function cleanName(name) {
  return (typeof name === 'string' && name.slice(0, 16)) || 'Jugador';
}

const ALREADY_IN_ROOM = 'Ya estás en una sala.';

io.on('connection', (socket) => {
  socket.on('createRoom', (name, cb) => {
    if (seatOf(socket).room) return typeof cb === 'function' && cb({ ok: false, error: ALREADY_IN_ROOM });
    const clean = cleanName(name);
    const id = socket.id;
    const room = newRoom(newPlayer({ id, name: clean, socketId: id }));
    socket.join(room.code);
    if (typeof cb === 'function') cb({ ok: true, roomCode: room.code, token: getPlayer(room, id).token });
    broadcast(room);
  });

  socket.on('joinRoom', (code, name, cb) => {
    if (seatOf(socket).room) return typeof cb === 'function' && cb({ ok: false, error: ALREADY_IN_ROOM });
    const room = typeof code === 'string' && rooms.get(code.toUpperCase());
    if (!room) return typeof cb === 'function' && cb({ ok: false, error: 'Sala no encontrada.' });
    if (room.state !== 'lobby') return typeof cb === 'function' && cb({ ok: false, error: 'La partida ya comenzó.' });
    if (room.players.length >= 6) return typeof cb === 'function' && cb({ ok: false, error: 'Sala llena (máx. 6).' });
    const clean = cleanName(name);
    const id = socket.id;
    room.players.push(newPlayer({ id, name: clean, socketId: id }));
    socket.join(room.code);
    if (typeof cb === 'function') cb({ ok: true, roomCode: room.code, token: getPlayer(room, id).token });
    broadcast(room);
  });

  socket.on('startGame', () => {
    const { room } = seatOf(socket);
    if (!room) return;
    if (getPlayer(room, room.hostId).socketId !== socket.id) return fail(socket, 'Solo el anfitrión puede iniciar.');
    if (connectedCount(room) < 2) return fail(socket, 'Se necesitan al menos 2 jugadores conectados.');
    if (room.state !== 'lobby') return;
    startGame(room);
    skipAbsentTurn(room);
    broadcast(room);
  });

  // Jugar contra la máquina
  socket.on('createBotGame', (name, cb) => {
    if (seatOf(socket).room) return typeof cb === 'function' && cb({ ok: false, error: ALREADY_IN_ROOM });
    const clean = cleanName(name);
    const id = socket.id;
    const room = newRoom(newPlayer({ id, name: clean, socketId: id }));
    room.players.push(newPlayer({ id: 'bot_' + id, name: 'Máquina', isBot: true }));
    socket.join(room.code);
    startGame(room);
    if (typeof cb === 'function') cb({ ok: true, roomCode: room.code, token: getPlayer(room, id).token });
    broadcast(room);
    scheduleBotTurn(room);
  });

  socket.on('action', (act) => {
    const { room, player } = seatOf(socket);
    if (!room || room.state !== 'playing') return;
    if (isPaused(room)) return fail(socket, 'La partida está en pausa.');
    const res = playAction(room, player, act || {});
    if (!res.ok) return fail(socket, res.error);
    broadcast(room);
    scheduleBotTurn(room);
  });

  socket.on('resume', (token, cb) => {
    if (typeof cb !== 'function') return;
    if (seatOf(socket).room) return cb({ ok: false, error: ALREADY_IN_ROOM });
    const { room, player } = seatWithToken(token);
    if (!player) return cb({ ok: false, error: 'Esa partida ya no está disponible.' });
    const previousSocket = io.sockets.sockets.get(player.socketId);
    clearTimeout(player.graceTimer);
    player.graceTimer = null;
    player.socketId = socket.id;
    player.connected = true;
    previousSocket?.disconnect(true);
    socket.join(room.code);
    settleRoom(room);
    skipAbsentTurn(room);
    cb({ ok: true });
    broadcast(room);
    scheduleBotTurn(room);
  });

  socket.on('leaveRoom', (cb) => {
    const { room, player } = seatOf(socket);
    if (room) {
      player.token = null;
      player.hasLeft = true;
      markAbsent(room, player);
      settleAbsence(room, player);
    }
    if (typeof cb === 'function') cb();
  });

  socket.on('disconnect', () => {
    const { room, player } = seatOf(socket);
    if (!room) return;
    markAbsent(room, player);
    player.graceTimer = setTimeout(() => settleAbsence(room, player), reconnectGraceMs());
    player.graceTimer.unref();
    broadcast(room);
  });
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log('Kiriki corriendo en http://localhost:' + PORT);
  });
}

module.exports = { server, startGame, applyAction, playAction, chooseBotAction, computeLegal, slotView, handScore };
