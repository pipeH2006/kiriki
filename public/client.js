const SEAT_KEY = 'kiriki-asiento';
const socket = io();

let state = null;
let myId = null;
let roomCode = null;
const emptySelection = (mode = null) => ({ mode, jSlot: null, qSlot: null, kbSlot: null, mySlot: null });
let selection = emptySelection();

// ---------------------------------------------------------------------------
// Utilidades
// ---------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);

function show(id) {
  document.querySelectorAll('.screen').forEach((s) => s.classList.add('hidden'));
  $(id).classList.remove('hidden');
}

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(t._timer);
  t._timer = setTimeout(() => t.classList.add('hidden'), 3000);
}

// ---------------------------------------------------------------------------
// Flujo de pantallas
// ---------------------------------------------------------------------------
socket.on('state', (st) => {
  const previous = state;
  state = st;
  myId = st.youId;
  roomCode = st.roomCode;
  if (st.state !== 'playing' || st.paused) selection = emptySelection();
  if (st.state === 'lobby') renderLobby();
  else playMove(previous, state, renderGame);
});

socket.on('error', (msg) => {
  $('home-error').textContent = msg || '';
  $('lobby-error').textContent = msg || '';
  toast(msg || 'Error');
});

socket.on('connect', () => {
  $('connection-lost').classList.add('hidden');
  const token = sessionStorage.getItem(SEAT_KEY);
  if (!token) return;
  socket.emit('resume', token, (res) => {
    const seatWasReplaced = sessionStorage.getItem(SEAT_KEY) !== token;
    if (res.ok || seatWasReplaced) return;
    sessionStorage.removeItem(SEAT_KEY);
    show('screen-home');
    $('home-error').textContent = res.error;
  });
});

socket.on('disconnect', (reason) => {
  const openedElsewhere = reason === 'io server disconnect';
  $('connection-lost').textContent = openedElsewhere
    ? 'Esta partida se abrió en otra pestaña.'
    : 'Sin conexión. Reconectando…';
  $('connection-lost').classList.remove('hidden');
});

function leaveRoom() {
  sessionStorage.removeItem(SEAT_KEY);
  socket.timeout(1000).emit('leaveRoom', () => location.reload());
}

$('btn-leave-lobby').addEventListener('click', leaveRoom);
$('btn-leave').addEventListener('click', () => {
  if (state.state === 'over' || confirm('¿Salir de la partida? No podrás volver a entrar.')) leaveRoom();
});

// ---------------------------------------------------------------------------
// Inicio / Lobby
// ---------------------------------------------------------------------------
function typedName() {
  return $('name-input').value.trim() || 'Jugador';
}

function takeSeat(res) {
  if (!res.ok) {
    $('home-error').textContent = res.error;
    return;
  }
  sessionStorage.setItem(SEAT_KEY, res.token);
  $('home-error').textContent = '';
}

$('btn-create').addEventListener('click', () => socket.emit('createRoom', typedName(), takeSeat));

$('btn-join').addEventListener('click', joinRoom);
$('code-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinRoom(); });
$('name-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('btn-create').click(); });

function joinRoom() {
  const code = $('code-input').value.trim().toUpperCase();
  if (!code) { $('home-error').textContent = 'Escribe un código.'; return; }
  socket.emit('joinRoom', code, typedName(), takeSeat);
}

$('btn-start').addEventListener('click', () => socket.emit('startGame'));

$('btn-bot').addEventListener('click', () => socket.emit('createBotGame', typedName(), takeSeat));

function renderLobby() {
  show('screen-lobby');
  $('lobby-code').textContent = roomCode;
  const list = $('lobby-players');
  list.innerHTML = '';
  for (const p of state.players) {
    const li = document.createElement('li');
    const name = textEl('span', 'player-name', p.name);
    if (p.id === state.hostId) name.append(icon('crown'));
    li.append(name, textEl('span', 'tag', p.isYou ? 'Tú' : p.connected ? 'Listo' : 'Desconectado'));
    list.appendChild(li);
  }
  const startBtn = $('btn-start');
  if (myId === state.hostId) {
    startBtn.classList.remove('hidden');
    startBtn.disabled = state.players.filter((p) => p.connected).length < 2;
  } else {
    startBtn.classList.add('hidden');
  }
}

// ---------------------------------------------------------------------------
// Juego: render
// ---------------------------------------------------------------------------
function myPlayer() { return state.players.find((p) => p.isYou); }
function nameOf(playerId) { return state.players.find((p) => p.id === playerId).name; }
function opponents() { return state.players.filter((p) => !p.isYou); }

function fillNameTag(tag, p) {
  tag.replaceChildren(textEl('span', 'name', p.name));
  if (p.id === state.kirikiId) tag.append(textEl('span', 'called', 'Kiriki'));
  if (state.state === 'over') tag.append(textEl('span', 'score', p.score + ' pts'));
  else if (!p.connected) tag.append(textEl('span', 'note', 'Desconectado'));
}

function resultText() {
  const names = new Intl.ListFormat('es').format(state.winnerIds.map(nameOf));
  return state.winnerIds.length > 1 ? 'Empate: ' + names : '¡' + names + ' ganó!';
}

function moveText() {
  const move = state.lastMove;
  if (!move || !move.playerId || move.playerId === myId) return '';
  const who = nameOf(move.playerId);
  const rival = move.targetId === myId ? 'contigo' : move.targetId && 'con ' + nameOf(move.targetId);
  const owner = move.targetId === myId ? 'tuya' : move.targetId && 'de ' + nameOf(move.targetId);
  return {
    reveal: who + ' miró una de sus cartas.',
    discard: who + ' lanzó una carta que coincide.',
    block: who + ' bloqueó y robó el turno.',
    redk: who + ' lanzó una K roja.',
    j: who + ' espió una carta ' + owner + '.',
    q: who + ' cambió una carta a ciegas ' + rival + '.',
    kb: who + ' cambió una carta ' + rival + ' y la vio.',
    swap: who + ' tomó la carta del centro.',
    kiriki: who + ' dijo kiriki.',
  }[move.type];
}

function playableSlots() {
  const { discard, j, q, kb, block } = state.legal;
  if (state.state !== 'playing' || state.paused) return [];
  return myPlayer().isTurn ? [...discard, ...j, ...q, ...kb] : block;
}

function buildSlot(player, slot) {
  const view = player.slots[slot];
  const targetable = player.isYou ? isMyCardTargetable(slot) : isOpponentTargetable(player.id, slot);
  const chosen = [selection.jSlot, selection.qSlot, selection.kbSlot, selection.mySlot].includes(slot);
  const el = buildCardEl(view, 'button');
  el.dataset.key = slotKey(player.id, slot);
  el.tabIndex = view && (player.isYou || targetable) ? 0 : -1;
  if (view) {
    el.classList.toggle('selectable', targetable);
    el.classList.toggle('chosen', player.isYou && chosen);
    el.classList.toggle('playable', player.isYou && !selection.mode && playableSlots().includes(slot));
    el.classList.toggle('spied', !player.isYou && !view.hidden && state.state === 'playing');
  }
  el.addEventListener('click', () => (player.isYou ? onMyCardClick(slot) : onOpponentClick(player.id, slot)));
  return el;
}

function buildOpponent(op) {
  const box = document.createElement('div');
  box.className = 'opponent';
  box.classList.toggle('active', op.isTurn);
  box.classList.toggle('absent', !op.connected);
  box.classList.toggle('winner', state.winnerIds.includes(op.id));
  const tag = textEl('div', 'name-tag', '');
  fillNameTag(tag, op);
  const cards = document.createElement('div');
  cards.className = 'op-cards';
  cards.append(...op.slots.map((_, slot) => buildSlot(op, slot)));
  box.append(tag, cards);
  return box;
}

function renderBanner(myTurn) {
  const banner = $('turn-banner');
  const isOver = state.state === 'over';
  banner.className = isOver ? 'result' : myTurn && !state.paused ? 'mine' : '';
  if (isOver) banner.textContent = resultText();
  else if (state.paused) banner.textContent = 'En pausa';
  else banner.textContent = myTurn ? 'Es tu turno' : 'Turno de ' + nameOf(state.turnPlayerId);
}

function renderGame() {
  show('screen-game');
  const focusKey = document.activeElement?.dataset.key;
  const me = myPlayer();
  $('game-code').textContent = 'Sala ' + roomCode;
  $('screen-game').classList.toggle('choosing', Boolean(selection.mode));
  renderBanner(me.isTurn);

  $('opponents').replaceChildren(...opponents().map(buildOpponent));

  const center = buildCardEl(state.center, 'div');
  center.id = 'center-card';
  center.dataset.key = CENTER_KEY;
  $('center-card').replaceWith(center);
  $('move-note').textContent = moveText();

  fillNameTag($('my-name'), me);
  $('my-area').classList.toggle('winner', state.winnerIds.includes(me.id));
  $('my-cards').replaceChildren(...me.slots.map((_, slot) => buildSlot(me, slot)));

  $('hint').textContent = hintText();
  renderActions(me.isTurn, state.legal);
  if (focusKey) document.querySelector(`[data-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
}

// ---------------------------------------------------------------------------
// Interacción
// ---------------------------------------------------------------------------
function isMyCardTargetable(i) {
  const me = myPlayer();
  if (!me) return false;
  const cv = me.slots[i];
  if (!cv) return false;
  const m = selection.mode;
  if (m === 'reveal') return cv.hidden;
  if (m === 'j') return selection.jSlot === null && cv.rank === 'J' && !cv.hidden;
  if (m === 'q') {
    if (selection.qSlot === null) return cv.rank === 'Q' && !cv.hidden;
    if (selection.mySlot === null) return i !== selection.qSlot;
    return false;
  }
  if (m === 'kb') {
    if (selection.kbSlot === null) return cv.rank === 'K' && cv.color === 'black' && !cv.hidden;
    if (selection.mySlot === null) return i !== selection.kbSlot;
    return false;
  }
  if (m === 'block') return isBlockableSlot(i);
  if (m === 'redkOut') return cv.rank === 'K' && cv.color === 'red' && !cv.hidden;
  if (m === 'swap') return true;
  return false;
}

function isOpponentTargetable(playerId, slot) {
  const m = selection.mode;
  if (m === 'j') return selection.jSlot !== null;
  if (m === 'q') return selection.qSlot !== null && selection.mySlot !== null;
  if (m === 'kb') return selection.kbSlot !== null && selection.mySlot !== null;
  return false;
}

function isBlockableSlot(i) {
  const me = myPlayer();
  if (!me || !me.isTurn) {
    const cv = me && me.slots[i];
    return cv && !cv.hidden && state.legal.block.includes(i);
  }
  return false;
}

function onMyCardClick(i) {
  const me = myPlayer();
  if (!me) return;
  const cv = me.slots[i];
  if (!cv) return;
  const m = selection.mode;

  if (!m) {
    // Acción rápida sin modo
    if (!me.isTurn) {
      // Fuera de turno solo la K roja se puede lanzar en cualquier momento
      if (!cv.hidden && cv.rank === 'K' && cv.color === 'red') {
        sendAction({ type: 'redk', slot: i });
      } else {
        toast(state.kirikiId ? 'No es tu turno.' : 'No es tu turno. Usa BLOQUEAR si tienes una carta del mismo valor o palo.');
      }
      return;
    }
    if (cv.hidden) {
      if (state.legal.reveal.includes(i)) sendAction({ type: 'reveal', slot: i });
      else toast('No puedes revelar esa carta.');
      return;
    }
    if (cv.rank === 'K' && cv.color === 'red') {
      sendAction({ type: 'redk', slot: i });
      return;
    }
    if (state.legal.j.includes(i)) { setMode('j'); return; }
    if (state.legal.q.includes(i)) { setMode('q'); return; }
    if (state.legal.kb.includes(i)) { setMode('kb'); return; }
    if (state.legal.discard.includes(i)) {
      sendAction({ type: 'discard', slot: i });
      return;
    }
    toast('Esa carta no se puede lanzar. Puedes cambiarla por la del centro.');
    return;
  }

  if (m === 'reveal') {
    if (cv.hidden) sendAction({ type: 'reveal', slot: i });
    return;
  }
  if (m === 'j') {
    if (selection.jSlot === null) {
      if (cv.rank === 'J' && !cv.hidden) { selection.jSlot = i; renderGame(); }
    }
    return;
  }
  if (m === 'q') {
    if (selection.qSlot === null) {
      if (cv.rank === 'Q' && !cv.hidden) { selection.qSlot = i; renderGame(); }
    } else if (selection.mySlot === null && i !== selection.qSlot) {
      selection.mySlot = i; renderGame();
    }
    return;
  }
  if (m === 'kb') {
    if (selection.kbSlot === null) {
      if (cv.rank === 'K' && cv.color === 'black' && !cv.hidden) { selection.kbSlot = i; renderGame(); }
    } else if (selection.mySlot === null && i !== selection.kbSlot) {
      selection.mySlot = i; renderGame();
    }
    return;
  }
  if (m === 'block') {
    if (state.legal.block.includes(i)) sendAction({ type: 'block', slot: i });
    return;
  }
  if (m === 'redkOut') {
    if (cv.rank === 'K' && cv.color === 'red' && !cv.hidden) sendAction({ type: 'redk', slot: i });
    return;
  }
  if (m === 'swap') sendAction({ type: 'swap', slot: i });
}

function onOpponentClick(playerId, slot) {
  const m = selection.mode;
  if (!m) return;
  const op = state.players.find((p) => p.id === playerId);
  if (!op) return;
  const cv = op.slots[slot];
  if (!cv) { toast('Esa casilla está vacía.'); return; }

  if (m === 'j' && selection.jSlot !== null) {
    sendAction({ type: 'j', jSlot: selection.jSlot, playerId, slot });
  } else if (m === 'q' && selection.qSlot !== null && selection.mySlot !== null) {
    sendAction({ type: 'q', qSlot: selection.qSlot, mySlot: selection.mySlot, playerId, slot });
  } else if (m === 'kb' && selection.kbSlot !== null && selection.mySlot !== null) {
    sendAction({ type: 'kb', kbSlot: selection.kbSlot, mySlot: selection.mySlot, playerId, slot });
  }
}

function hintText() {
  const m = selection.mode;
  if (!m) {
    if (state.state === 'over') {
      return state.finishedBy === 'points'
        ? 'La partida terminó: gana la suma más baja.'
        : 'La partida terminó porque nadie más siguió conectado.';
    }
    if (state.paused) return 'Esperando a que alguien vuelva a conectarse. Si nadie vuelve en unos minutos, ganas tú.';
    const me = myPlayer();
    const lastRound = state.kirikiId ? 'Última ronda: ' + nameOf(state.kirikiId) + ' dijo kiriki. ' : '';
    if (me && me.isTurn) {
      return lastRound + 'Lanza una carta del mismo valor o palo, juega una especial o toma la del centro.';
    }
    if (lastRound) return lastRound + 'Ya no se puede bloquear.';
    return 'Puedes bloquear si tienes una carta del mismo valor o palo que el centro.';
  }
  switch (m) {
    case 'reveal': return 'Elige una carta boca abajo para revelarla.';
    case 'j':
      return selection.jSlot === null ? 'Elige tu J.' : 'Elige la carta del contrincante que quieres ver.';
    case 'q':
      return selection.qSlot === null ? 'Elige tu Q.' : selection.mySlot === null ? 'Elige una carta tuya para intercambiar.' : 'Elige la carta del contrincante (cambio a ciegas).';
    case 'kb':
      return selection.kbSlot === null ? 'Elige tu K negra.' : selection.mySlot === null ? 'Elige una carta tuya para intercambiar.' : 'Elige la carta del contrincante (la verás antes de cambiar).';
    case 'block': return 'Elige tu carta del mismo valor o palo para BLOQUEAR y robar el turno.';
    case 'redkOut': return 'Elige tu K roja para lanzarla.';
    case 'swap': return 'Elige cuál de tus cartas dejas en el centro a cambio de la que tomas.';
  }
  return '';
}

function renderActions(myTurn, legal) {
  const box = $('actions');
  box.innerHTML = '';

  const addBtn = (label, fn, { iconName, cls = '' } = {}) => {
    const b = textEl('button', cls, label);
    if (iconName) b.prepend(icon(iconName));
    b.dataset.key = label;
    b.addEventListener('click', fn);
    box.appendChild(b);
  };

  if (state.state === 'over') {
    addBtn('Volver a jugar', leaveRoom);
    return;
  }
  if (state.paused) return;

  if (selection.mode) {
    addBtn('Cancelar', () => setMode(null), { cls: 'ghost' });
    return;
  }

  if (myTurn) {
    if (legal.swap.length) addBtn('Tomar la del centro', () => setMode('swap'), { iconName: 'trade' });
    if (legal.reveal.length) addBtn('Revelar carta', () => setMode('reveal'), { iconName: 'eye' });
    if (legal.j.length) addBtn('J: ver carta rival', () => setMode('j'), { cls: 'ghost' });
    if (legal.q.length) addBtn('Q: cambiar sin mirar', () => setMode('q'), { cls: 'ghost' });
    if (legal.kb.length) addBtn('K: cambiar viendo', () => setMode('kb'), { cls: 'ghost' });
    if (legal.kiriki) addBtn('¡Kiriki!', sayKiriki, { iconName: 'horn', cls: 'danger' });
  } else {
    if (legal.block.length) addBtn('Bloquear y robar el turno', () => setMode('block'), { iconName: 'bolt', cls: 'danger' });
    if (legal.redKOut.length) addBtn('Lanzar K roja', () => setMode('redkOut'), { cls: 'ghost' });
  }
}

function setMode(mode) {
  selection = emptySelection(mode);
  renderGame();
}

function sayKiriki() {
  if (confirm('¿Decir kiriki? Los demás juegan un turno más y gana la suma más baja.')) sendAction({ type: 'kiriki' });
}

function sendAction(act) {
  selection = emptySelection();
  socket.emit('action', act);
}

// ---------------------------------------------------------------------------
// Modal de reglas
// ---------------------------------------------------------------------------
$('btn-rules').addEventListener('click', () => $('rules-modal').classList.remove('hidden'));
$('btn-rules2').addEventListener('click', () => $('rules-modal').classList.remove('hidden'));
$('btn-close-rules').addEventListener('click', () => $('rules-modal').classList.add('hidden'));
$('rules-modal').addEventListener('click', (e) => { if (e.target === $('rules-modal')) $('rules-modal').classList.add('hidden'); });

// Pantalla inicial
$('home-fan').append(...[
  { rank: 'A', suit: '♠', color: 'black' },
  { rank: 'J', suit: '♦', color: 'red' },
  { rank: 'K', suit: '♥', color: 'red' },
  { hidden: true },
].map((view, i) => {
  const el = buildCardEl(view, 'div');
  el.style.setProperty('--i', i);
  return el;
}));
show('screen-home');
