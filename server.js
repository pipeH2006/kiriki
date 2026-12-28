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
    deck: [],
    center: null,
    turn: 0,
    winnerId: null,
    winnerName: null,
    botTimer: null,
    discardPile: [],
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
  room.deck = deck;
  room.discardPile = [];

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
  room.winnerId = null;
  room.winnerName = null;
}

// ---------------------------------------------------------------------------
// Vistas (información oculta por jugador)
// ---------------------------------------------------------------------------
function slotView(room, viewerId, ownerId, slot) {
  const owner = getPlayer(room, ownerId);
  const s = owner.slots[slot];
  if (!s || !s.card) return null;
  if (viewerId === ownerId) {
    return s.faceUp ? { suit: s.card.suit, rank: s.card.rank, color: s.card.color } : { hidden: true };
  }
  // Otro jugador: solo ve la carta si la ha "espiado" antes (J) o en un intercambio con vista
  return owner.seenBy[slot].includes(viewerId)
    ? { suit: s.card.suit, rank: s.card.rank, color: s.card.color }
    : { hidden: true };
}

function hasPlay(legal) {
  return [legal.discard, legal.redK, legal.j, legal.q, legal.kb].some((slots) => slots.length > 0);
}

function computeLegal(room, p) {
  const myTurn = room.players[room.turn].id === p.id;
  const legal = {
    reveal: [], discard: [], redK: [], redKOut: [],
    j: [], q: [], kb: [], block: [],
    draw: false, pass: false,
  };
  const hasCardToSwap = cardCount(p) > 1;
  for (let i = 0; i < 4; i++) {
    const s = p.slots[i];
    if (!s || !s.card) continue;
    if (!s.faceUp) {
      if (myTurn) legal.reveal.push(i);
      continue;
    }
    const r = s.card.rank;
    const c = s.card.color;
    if (r === 'K' && c === 'red') {
      legal.redK.push(i);
      legal.redKOut.push(i);
    } else if (r === 'J') {
      legal.j.push(i);
    } else if (r === 'Q') {
      if (hasCardToSwap) legal.q.push(i);
    } else if (r === 'K' && c === 'black') {
      if (hasCardToSwap) legal.kb.push(i);
    } else if (room.center && matchesCenter(s.card, room.center)) {
      legal.discard.push(i);
      legal.block.push(i);
    }
  }
  if (myTurn && !hasPlay(legal)) {
    const hasSlotForDraw = p.slots.some((s) => s === null || s.faceUp);
    legal.draw = hasSlotForDraw && (room.deck.length > 0 || room.discardPile.length > 0);
    legal.pass = true;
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
      cardCount: q.slots.filter((s) => s && s.card).length,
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
    winnerId: room.winnerId,
    winnerName: room.winnerName,
    turnPlayerId: room.players[room.turn] ? room.players[room.turn].id : null,
    center: room.center ? { suit: room.center.suit, rank: room.center.rank, color: room.center.color } : null,
    deckCount: room.deck.length,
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

function checkWin(room, p) {
  if (cardCount(p) > 0) return false;
  endGame(room, p);
  return true;
}

function endGame(room, winner) {
  room.state = 'over';
  room.winnerId = winner.id;
  room.winnerName = winner.name;
}

function playToCenter(room, player, slot) {
  room.discardPile.push(room.center);
  room.center = player.slots[slot].card;
  player.slots[slot] = null;
  player.seenBy[slot] = [];
}

function nextTurn(room) {
  const n = room.players.length;
  for (let i = 1; i <= n; i++) {
    const idx = (room.turn + i) % n;
    if (room.players[idx].connected) {
      room.turn = idx;
      return;
    }
  }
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

function applyAction(room, player, act) {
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
      nextTurn(room);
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
      checkWin(room, player);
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
      checkWin(room, player);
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
      if (!checkWin(room, player)) nextTurn(room);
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
      nextTurn(room);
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
      nextTurn(room);
      return { ok: true };
    }

    // ---- Bloqueo: lanzar fuera de turno una carta del mismo valor o palo (roba el turno) ----
    case 'block': {
      if (myTurn) return { ok: false, error: 'Estás en tu turno: lanza la carta normalmente.' };
      const i = act.slot;
      const s = player.slots[i];
      if (!s || !s.card) return { ok: false, error: 'Esa casilla está vacía.' };
      if (!s.faceUp) return { ok: false, error: 'Debes revelar esa carta antes de lanzarla.' };
      if (!matchesCenter(s.card, room.center)) {
        return { ok: false, error: 'Solo puedes bloquear con una carta del mismo valor o palo que el centro.' };
      }
      playToCenter(room, player, i);
      checkWin(room, player);
      // Roba el turno: pasa a ser tu turno
      room.turn = room.players.indexOf(player);
      return { ok: true };
    }

    // ---- Robar carta del mazo ----
    case 'draw': {
      if (!myTurn) return { ok: false, error: 'No es tu turno.' };
      if (hasPlay(computeLegal(room, player))) return { ok: false, error: 'Tienes una carta para jugar: no puedes robar.' };
      const empty = player.slots.findIndex((s) => s === null);
      if (empty === -1) {
        if (act.replaceSlot == null) return { ok: false, error: 'Elige una carta visible para reemplazar.' };
        const r = player.slots[act.replaceSlot];
        if (!r || !r.card || !r.faceUp) return { ok: false, error: 'Elige una carta visible para reemplazar.' };
      }
      if (room.deck.length === 0 && room.discardPile.length > 0) {
        room.deck = shuffle(room.discardPile);
        room.discardPile = [];
      }
      if (room.deck.length === 0) return { ok: false, error: 'El mazo está vacío.' };
      const card = room.deck.pop();
      if (empty !== -1) {
        player.slots[empty] = { card, faceUp: true };
      } else {
        room.discardPile.push(player.slots[act.replaceSlot].card);
        player.slots[act.replaceSlot] = { card, faceUp: true };
        player.seenBy[act.replaceSlot] = [];
      }
      nextTurn(room);
      return { ok: true };
    }

    // ---- Pasar ----
    case 'pass': {
      if (!myTurn) return { ok: false, error: 'No es tu turno.' };
      if (hasPlay(computeLegal(room, player))) return { ok: false, error: 'Tienes una carta para jugar: no puedes pasar.' };
      nextTurn(room);
      return { ok: true };
    }

    default:
      return { ok: false, error: 'Acción desconocida.' };
  }
}

// ---------------------------------------------------------------------------
// Bot (modo contra la máquina)
// ---------------------------------------------------------------------------
function botSwapOutSlot(bot, played) {
  const candidates = [0, 1, 2, 3].filter((i) => i !== played && bot.slots[i]);
  const hidden = candidates.find((i) => !bot.slots[i].faceUp);
  return hidden ?? candidates[0];
}

function randomItem(items) {
  return items[Math.floor(Math.random() * items.length)];
}

function pickOpponentCard(room, bot) {
  const opponent = randomItem(room.players.filter((p) => p.id !== bot.id && p.connected));
  const slot = randomItem([0, 1, 2, 3].filter((i) => opponent.slots[i]));
  return { playerId: opponent.id, slot };
}

function chooseBotAction(room, bot) {
  const legal = computeLegal(room, bot);

  if (legal.discard.length) return { type: 'discard', slot: legal.discard[0] };
  if (legal.redK.length) return { type: 'redk', slot: legal.redK[0] };
  if (legal.kb.length) {
    const [kbSlot] = legal.kb;
    return { type: 'kb', kbSlot, mySlot: botSwapOutSlot(bot, kbSlot), ...pickOpponentCard(room, bot) };
  }
  if (legal.q.length) {
    const [qSlot] = legal.q;
    return { type: 'q', qSlot, mySlot: botSwapOutSlot(bot, qSlot), ...pickOpponentCard(room, bot) };
  }
  if (legal.j.length) return { type: 'j', jSlot: legal.j[0], ...pickOpponentCard(room, bot) };
  if (legal.reveal.length) return { type: 'reveal', slot: legal.reveal[0] };
  if (legal.draw) return { type: 'draw', replaceSlot: randomItem([0, 1, 2, 3]) };
  return { type: 'pass' };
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
    const res = applyAction(room, now, chooseBotAction(room, now));
    if (!res.ok) {
      console.error('Jugada del bot rechazada en la sala ' + room.code + ': ' + res.error);
      nextTurn(room);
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
  else if (isPaused(room)) endGame(room, present);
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
const ALREADY_IN_ROOM = 'Ya estás en una sala.';

io.on('connection', (socket) => {
  socket.on('createRoom', (name, cb) => {
    if (seatOf(socket).room) return typeof cb === 'function' && cb({ ok: false, error: ALREADY_IN_ROOM });
    const clean = String(name || 'Jugador').slice(0, 16) || 'Jugador';
    const id = socket.id;
    const room = newRoom(newPlayer({ id, name: clean, socketId: id }));
    socket.join(room.code);
    if (typeof cb === 'function') cb({ ok: true, roomCode: room.code, token: getPlayer(room, id).token });
    broadcast(room);
  });

  socket.on('joinRoom', (code, name, cb) => {
    if (seatOf(socket).room) return typeof cb === 'function' && cb({ ok: false, error: ALREADY_IN_ROOM });
    const room = rooms.get(String(code || '').toUpperCase());
    if (!room) return typeof cb === 'function' && cb({ ok: false, error: 'Sala no encontrada.' });
    if (room.state !== 'lobby') return typeof cb === 'function' && cb({ ok: false, error: 'La partida ya comenzó.' });
    if (room.players.length >= 6) return typeof cb === 'function' && cb({ ok: false, error: 'Sala llena (máx. 6).' });
    const clean = String(name || 'Jugador').slice(0, 16) || 'Jugador';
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
    const clean = String(name || 'Jugador').slice(0, 16) || 'Jugador';
    const id = socket.id;
    const room = newRoom(newPlayer({ id, name: clean, socketId: id }));
    room.players.push(newPlayer({ id: 'bot_' + id, name: 'Máquina 🤖', isBot: true }));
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
    const res = applyAction(room, player, act || {});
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

module.exports = { server, startGame, applyAction, chooseBotAction, slotView };
