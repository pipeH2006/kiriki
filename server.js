const path = require('path');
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

function newRoom(hostId, hostName, socketId) {
  const room = {
    code: makeRoomCode(),
    hostId,
    state: 'lobby', // lobby | playing | over
    players: [],
    deck: [],
    center: null,
    turn: 0,
    winnerId: null,
    winnerName: null,
  };
  room.players.push({ id: hostId, name: hostName, socketId, connected: true, slots: Array(4).fill(null), seenBy: [[], [], [], []] });
  rooms.set(room.code, room);
  return room;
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

function computeLegal(room, p) {
  const myTurn = room.players[room.turn].id === p.id;
  const legal = {
    reveal: [], discard: [], redK: [], redKOut: [],
    j: [], q: [], kb: [], block: [],
    draw: false, pass: false,
  };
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
      legal.q.push(i);
    } else if (r === 'K' && c === 'black') {
      legal.kb.push(i);
    } else if (isNumber(r) && room.center && r === room.center.rank) {
      legal.discard.push(i);
      legal.block.push(i);
    }
  }
  if (myTurn) {
    legal.draw = room.deck.length > 0 && p.slots.some((x) => x === null);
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
  if (cardCount(p) === 0) {
    room.state = 'over';
    room.winnerId = p.id;
    room.winnerName = p.name;
    return true;
  }
  return false;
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

function handleAction(socket, room, player, act) {
  const myTurn = room.state === 'playing' && room.players[room.turn].id === player.id;

  switch (act.type) {
    // ---- Revelar una carta propia boca abajo ----
    case 'reveal': {
      if (!myTurn) return fail(socket, 'No es tu turno.');
      const i = act.slot;
      const s = player.slots[i];
      if (!s || !s.card) return fail(socket, 'Esa casilla está vacía.');
      if (s.faceUp) return fail(socket, 'Esa carta ya está visible.');
      s.faceUp = true;
      nextTurn(room);
      return true;
    }

    // ---- Lanzar una carta numérica que coincide con el centro ----
    case 'discard': {
      if (!myTurn) return fail(socket, 'No es tu turno.');
      const i = act.slot;
      const s = player.slots[i];
      if (!s || !s.card) return fail(socket, 'Esa casilla está vacía.');
      if (!s.faceUp) return fail(socket, 'Debes revelar esa carta antes de lanzarla.');
      if (!isNumber(s.card.rank) || !room.center || s.card.rank !== room.center.rank) {
        return fail(socket, 'Debe coincidir el valor con la carta del centro.');
      }
      const thrown = s.card;
      player.slots[i] = null;
      player.seenBy[i] = [];
      room.center = thrown;
      if (checkWin(room, player)) return true;
      // Regla: si es tu turno y coincide, no pierdes el turno (otra jugada)
      return true;
    }

    // ---- K roja (vale 0): lanzar en cualquier momento ----
    case 'redk': {
      const i = act.slot;
      const s = player.slots[i];
      if (!s || !s.card) return fail(socket, 'Esa casilla está vacía.');
      if (!s.faceUp) return fail(socket, 'Debes revelar esa carta antes de lanzarla.');
      if (!(s.card.rank === 'K' && s.card.color === 'red')) return fail(socket, 'No es una K roja.');
      player.slots[i] = null;
      player.seenBy[i] = [];
      if (checkWin(room, player)) return true;
      // No cambia el centro ni el turno (la puedes lanzar en cualquier momento)
      return true;
    }

    // ---- J: ver una carta de un contrincante (sin cambiar) ----
    case 'j': {
      if (!myTurn) return fail(socket, 'No es tu turno.');
      const i = act.jSlot;
      const s = player.slots[i];
      if (!s || !s.card || !s.faceUp || s.card.rank !== 'J') return fail(socket, 'Debes jugar una J visible.');
      const target = getPlayer(room, act.playerId);
      if (!target || target.id === player.id) return fail(socket, 'Contrincante inválido.');
      const ts = target.slots[act.slot];
      if (!ts || !ts.card) return fail(socket, 'Esa casilla del contrincante está vacía.');
      // Descartar la J y espiar la carta
      player.slots[i] = null;
      player.seenBy[i] = [];
      target.seenBy[act.slot].push(player.id);
      nextTurn(room);
      return true;
    }

    // ---- Q: cambiar sin mirar ----
    case 'q': {
      if (!myTurn) return fail(socket, 'No es tu turno.');
      const i = act.qSlot;
      const s = player.slots[i];
      if (!s || !s.card || !s.faceUp || s.card.rank !== 'Q') return fail(socket, 'Debes jugar una Q visible.');
      const mi = act.mySlot;
      if (mi === i) return fail(socket, 'Elige una carta distinta a la Q para intercambiar.');
      const ms = player.slots[mi];
      if (!ms || !ms.card) return fail(socket, 'Tu casilla a intercambiar está vacía.');
      const target = getPlayer(room, act.playerId);
      if (!target || target.id === player.id) return fail(socket, 'Contrincante inválido.');
      const ts = target.slots[act.slot];
      if (!ts || !ts.card) return fail(socket, 'Esa casilla del contrincante está vacía.');
      // Descartar la Q y hacer el cambio a ciegas
      player.slots[i] = null;
      player.seenBy[i] = [];
      swapCards(player, mi, target, act.slot, true);
      nextTurn(room);
      return true;
    }

    // ---- K negra: cambiar viendo la carta del contrincante ----
    case 'kb': {
      if (!myTurn) return fail(socket, 'No es tu turno.');
      const i = act.kbSlot;
      const s = player.slots[i];
      if (!s || !s.card || !s.faceUp || !(s.card.rank === 'K' && s.card.color === 'black')) {
        return fail(socket, 'Debes jugar una K negra visible.');
      }
      const mi = act.mySlot;
      if (mi === i) return fail(socket, 'Elige una carta distinta a la K para intercambiar.');
      const ms = player.slots[mi];
      if (!ms || !ms.card) return fail(socket, 'Tu casilla a intercambiar está vacía.');
      const target = getPlayer(room, act.playerId);
      if (!target || target.id === player.id) return fail(socket, 'Contrincante inválido.');
      const ts = target.slots[act.slot];
      if (!ts || !ts.card) return fail(socket, 'Esa casilla del contrincante está vacía.');
      player.slots[i] = null;
      player.seenBy[i] = [];
      swapCards(player, mi, target, act.slot, false);
      nextTurn(room);
      return true;
    }

    // ---- Bloqueo: lanzar fuera de turno una carta del mismo valor (roba el turno) ----
    case 'block': {
      if (myTurn) return fail(socket, 'Estás en tu turno: lanza la carta normalmente.');
      const i = act.slot;
      const s = player.slots[i];
      if (!s || !s.card) return fail(socket, 'Esa casilla está vacía.');
      if (!s.faceUp) return fail(socket, 'Debes revelar esa carta antes de lanzarla.');
      if (!isNumber(s.card.rank) || !room.center || s.card.rank !== room.center.rank) {
        return fail(socket, 'Solo puedes bloquear con una carta del mismo valor que el centro.');
      }
      const thrown = s.card;
      player.slots[i] = null;
      player.seenBy[i] = [];
      room.center = thrown;
      if (checkWin(room, player)) return true;
      // Roba el turno: pasa a ser tu turno
      room.turn = room.players.indexOf(player);
      return true;
    }

    // ---- Robar carta del mazo ----
    case 'draw': {
      if (!myTurn) return fail(socket, 'No es tu turno.');
      if (room.deck.length === 0) return fail(socket, 'El mazo está vacío.');
      const empty = player.slots.findIndex((s) => s === null);
      if (empty === -1) return fail(socket, 'No tienes casillas vacías.');
      player.slots[empty] = { card: room.deck.pop(), faceUp: true };
      nextTurn(room);
      return true;
    }

    // ---- Pasar ----
    case 'pass': {
      if (!myTurn) return fail(socket, 'No es tu turno.');
      nextTurn(room);
      return true;
    }

    default:
      return fail(socket, 'Acción desconocida.');
  }
}

// ---------------------------------------------------------------------------
// Conexiones
// ---------------------------------------------------------------------------
io.on('connection', (socket) => {
  socket.on('createRoom', (name, cb) => {
    const clean = String(name || 'Jugador').slice(0, 16) || 'Jugador';
    const id = socket.id;
    const room = newRoom(id, clean, socket.id);
    socket.join(room.code);
    if (typeof cb === 'function') cb({ ok: true, roomCode: room.code, playerId: id });
    broadcast(room);
  });

  socket.on('joinRoom', (code, name, cb) => {
    const room = rooms.get(String(code || '').toUpperCase());
    if (!room) return typeof cb === 'function' && cb({ ok: false, error: 'Sala no encontrada.' });
    if (room.state !== 'lobby') return typeof cb === 'function' && cb({ ok: false, error: 'La partida ya comenzó.' });
    if (room.players.length >= 6) return typeof cb === 'function' && cb({ ok: false, error: 'Sala llena (máx. 6).' });
    const clean = String(name || 'Jugador').slice(0, 16) || 'Jugador';
    const id = socket.id;
    room.players.push({ id, name: clean, socketId: socket.id, connected: true, slots: Array(4).fill(null), seenBy: [[], [], [], []] });
    socket.join(room.code);
    if (typeof cb === 'function') cb({ ok: true, roomCode: room.code, playerId: id });
    broadcast(room);
  });

  socket.on('startGame', () => {
    const room = [...rooms.values()].find((r) => r.players.some((p) => p.socketId === socket.id));
    if (!room) return;
    if (room.hostId !== socket.id) return fail(socket, 'Solo el anfitrión puede iniciar.');
    if (room.players.length < 2) return fail(socket, 'Se necesitan al menos 2 jugadores.');
    if (room.state !== 'lobby') return;
    startGame(room);
    broadcast(room);
  });

  socket.on('action', (act) => {
    const room = [...rooms.values()].find((r) => r.players.some((p) => p.socketId === socket.id));
    if (!room) return;
    const player = room.players.find((p) => p.socketId === socket.id);
    if (!player || room.state !== 'playing') return;
    const ok = handleAction(socket, room, player, act || {});
    if (ok) broadcast(room);
  });

  socket.on('disconnect', () => {
    for (const room of rooms.values()) {
      const p = room.players.find((pl) => pl.socketId === socket.id);
      if (!p) continue;
      if (room.state === 'lobby') {
        room.players = room.players.filter((pl) => pl.socketId !== socket.id);
        if (room.players.length === 0) rooms.delete(room.code);
        else {
          if (room.hostId === p.id) room.hostId = room.players[0].id;
          broadcast(room);
        }
      } else if (room.state === 'playing') {
        p.connected = false;
        p.socketId = null;
        const alive = room.players.filter((pl) => pl.connected);
        if (alive.length <= 1) {
          room.state = 'over';
          room.winnerId = alive[0] ? alive[0].id : null;
          room.winnerName = alive[0] ? alive[0].name : null;
        } else if (room.turn === room.players.indexOf(p)) {
          nextTurn(room);
        }
        broadcast(room);
      }
    }
  });
});

server.listen(PORT, () => {
  console.log('Kiriki corriendo en http://localhost:' + PORT);
});
