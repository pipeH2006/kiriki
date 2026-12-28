const SEAT_KEY = 'kiriki-asiento';
const socket = io();

let state = null;
let myId = null;
let roomCode = null;
let selection = { mode: null, jSlot: null, qSlot: null, kbSlot: null, mySlot: null };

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

function cardView2text(cv) {
  if (!cv) return '';
  if (cv.hidden) return '🂠';
  return cv.rank + cv.suit;
}

function colorClass(color) {
  return color === 'red' ? 'red' : 'black';
}

// ---------------------------------------------------------------------------
// Flujo de pantallas
// ---------------------------------------------------------------------------
socket.on('state', (st) => {
  state = st;
  myId = st.youId;
  roomCode = st.roomCode;
  if (st.state === 'lobby') renderLobby();
  else renderGame();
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
    const tag = p.id === state.hostId ? ' 👑' : '';
    li.innerHTML = '<span>' + escapeHtml(p.name) + tag + '</span><span class="tag">' + (p.isYou ? 'Tú' : p.connected ? 'Listo' : 'Desconectado') + '</span>';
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

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------------------------------------------------------------------------
// Juego: render
// ---------------------------------------------------------------------------
function myPlayer() { return state.players.find((p) => p.isYou); }
function nameOf(playerId) { return state.players.find((p) => p.id === playerId).name; }
function opponents() { return state.players.filter((p) => !p.isYou); }

function playerLabel(p) {
  const kiriki = p.id === state.kirikiId ? ' 📣' : '';
  if (state.state === 'over') return p.name + kiriki + ' · ' + p.score + ' pts';
  return p.name + ' (' + p.cardCount + ')' + kiriki + (p.connected ? '' : ' · desconectado');
}

function resultText() {
  const names = new Intl.ListFormat('es').format(state.winnerIds.map(nameOf));
  return state.winnerIds.length > 1 ? '🤝 Empate: ' + names : '🏆 ¡' + names + ' ganó!';
}

function buildCardEl(cv, opts) {
  opts = opts || {};
  const el = document.createElement('div');
  el.className = 'card';
  if (!cv) { el.classList.add('empty'); return el; }
  if (cv.hidden) {
    el.classList.add('back');
    el.textContent = '';
    return el;
  }
  el.classList.add(colorClass(cv.color));
  el.innerHTML = '<span class="rank">' + cv.rank + '</span><span class="suit">' + cv.suit + '</span>';
  if (opts.known) el.classList.add('known');
  if (opts.selectable) el.classList.add('selectable');
  return el;
}

function renderGame() {
  show('screen-game');
  $('game-code').textContent = 'Sala ' + roomCode;

  const me = myPlayer();
  if (!me) { show('screen-home'); return; }
  const legal = state.legal;
  const myTurn = me && me.isTurn;

  // Turno / ganador
  const banner = $('turn-banner');
  if (state.state === 'over') {
    banner.textContent = resultText();
  } else if (state.paused) {
    banner.textContent = '⏸ En pausa';
  } else if (myTurn) {
    banner.textContent = '🎯 Es tu turno';
  } else {
    const tp = state.players.find((p) => p.id === state.turnPlayerId);
    banner.textContent = 'Turno de ' + (tp ? tp.name : '…');
  }

  // Oponentes
  const oppBox = $('opponents');
  oppBox.innerHTML = '';
  for (const op of opponents()) {
    const box = document.createElement('div');
    box.className = 'opponent' + (op.isTurn ? ' active' : '') + (op.connected ? '' : ' absent');
    const name = document.createElement('div');
    name.className = 'op-name';
    name.textContent = playerLabel(op);
    box.appendChild(name);
    const cards = document.createElement('div');
    cards.className = 'op-cards';
    for (let i = 0; i < 4; i++) {
      const cv = op.slots[i];
      const el = buildCardEl(cv, {
        known: cv && !cv.hidden,
        selectable: isOpponentTargetable(op.id, i),
      });
      el.dataset.player = op.id;
      el.dataset.slot = i;
      el.addEventListener('click', () => onOpponentClick(op.id, i));
      cards.appendChild(el);
    }
    box.appendChild(cards);
    oppBox.appendChild(box);
  }

  // Centro
  const centerEl = $('center-card');
  centerEl.innerHTML = '';
  centerEl.className = 'card big';
  if (state.center) {
    centerEl.classList.add(colorClass(state.center.color));
    centerEl.innerHTML = '<span class="rank">' + state.center.rank + '</span><span class="suit">' + state.center.suit + '</span>';
  } else {
    centerEl.classList.add('empty');
  }

  // Mis cartas (matriz 2x2)
  $('my-name').textContent = playerLabel(me);
  const grid = $('my-cards');
  grid.innerHTML = '';
  const order = [0, 1, 2, 3];
  for (const i of order) {
    const cv = me.slots[i];
    const el = buildCardEl(cv, {
      known: cv && !cv.hidden,
      selectable: isMyCardTargetable(i),
    });
    el.dataset.slot = i;
    el.addEventListener('click', () => onMyCardClick(i));
    grid.appendChild(el);
  }

  // Pista + acciones
  $('hint').textContent = hintText();
  renderActions(myTurn, legal, me);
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
      return lastRound + 'Tu turno: lanza una carta del mismo valor o palo, juega una especial o toma la del centro.'
        + (state.legal.reveal.length ? ' También puedes revelar.' : '');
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

function renderActions(myTurn, legal, me) {
  const box = $('actions');
  box.innerHTML = '';

  const addBtn = (label, fn, cls) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (cls) b.className = cls;
    b.addEventListener('click', fn);
    box.appendChild(b);
    return b;
  };

  if (selection.mode) {
    addBtn('Cancelar', () => { selection = { mode: null, jSlot: null, qSlot: null, kbSlot: null, mySlot: null }; renderGame(); }, 'ghost');
    return;
  }

  if (state.state === 'over') {
    addBtn('Volver a jugar', leaveRoom, 'ghost');
    return;
  }
  if (state.paused) return;

  if (myTurn) {
    if (legal.reveal.length) addBtn('🔍 Revelar carta', () => setMode('reveal'));
    if (legal.j.length) addBtn('J · Ver carta rival', () => setMode('j'));
    if (legal.q.length) addBtn('Q · Cambiar sin mirar', () => setMode('q'));
    if (legal.kb.length) addBtn('K· Cambiar viendo', () => setMode('kb'));
    if (legal.swap.length) addBtn('🔄 Tomar la del centro', () => setMode('swap'));
    if (legal.kiriki) addBtn('📣 ¡Kiriki!', sayKiriki, 'danger');
  } else {
    if (legal.block.length) addBtn('⚡ BLOQUEAR (robar turno)', () => setMode('block'), 'danger');
    if (legal.redKOut.length) addBtn('K roja · Lanzar', () => setMode('redkOut'));
  }
}

function setMode(mode) {
  selection = { mode, jSlot: null, qSlot: null, kbSlot: null, mySlot: null };
  renderGame();
}

function sayKiriki() {
  if (confirm('¿Decir kiriki? Los demás juegan un turno más y gana la suma más baja.')) sendAction({ type: 'kiriki' });
}

function sendAction(act) {
  selection = { mode: null, jSlot: null, qSlot: null, kbSlot: null, mySlot: null };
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
show('screen-home');
