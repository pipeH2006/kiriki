const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { io } = require('socket.io-client');
const { server } = require('./server');

const REPLY_TIMEOUT_MS = 2000;
const LONG_GRACE_MS = '60000';
const SHORT_GRACE_MS = '80';
process.env.BOT_DELAY_MS = '200';

const openSockets = new Set();
let url;

test.before(async () => {
  server.listen(0);
  await once(server, 'listening');
  url = 'http://localhost:' + server.address().port;
});
test.beforeEach(() => {
  process.env.RECONNECT_GRACE_MS = LONG_GRACE_MS;
});
test.afterEach(() => {
  for (const socket of openSockets) socket.close();
  openSockets.clear();
});
test.after(() => server.close());

async function connect() {
  const socket = io(url, { transports: ['websocket'], reconnection: false, forceNew: true });
  openSockets.add(socket);
  const client = { socket, state: null };
  socket.on('state', (state) => { client.state = state; });
  await once(socket, 'connect');
  return client;
}

const ask = (client, ...message) => client.socket.timeout(REPLY_TIMEOUT_MS).emitWithAck(...message);

async function waitFor(client, matches) {
  const deadline = Date.now() + REPLY_TIMEOUT_MS;
  while (!client.state || !matches(client.state)) {
    assert.ok(Date.now() < deadline, 'No llegó el estado esperado');
    await sleep(5);
  }
  return client.state;
}

async function seatPlayers(...names) {
  const clients = [];
  let roomCode;
  for (const name of names) {
    const client = await connect();
    const seat = roomCode ? await ask(client, 'joinRoom', roomCode, name) : await ask(client, 'createRoom', name);
    assert.equal(seat.ok, true);
    roomCode = seat.roomCode;
    clients.push(Object.assign(client, { token: seat.token }));
  }
  return clients;
}

async function startPlaying(...names) {
  const clients = await seatPlayers(...names);
  clients[0].socket.emit('startGame');
  await Promise.all(clients.map((client) => waitFor(client, (s) => s.state === 'playing')));
  return clients;
}

async function comeBack(token) {
  const client = await connect();
  const reply = await ask(client, 'resume', token);
  return Object.assign(client, { reply });
}

const winnerNames = (state) => state.winnerIds.map((id) => state.players.find((p) => p.id === id).name);
const ownHand = (state) => state.players.find((p) => p.isYou).slots;

test('quien se cae pausa la partida de dos y vuelve con su mano y su turno', async () => {
  const [ana, beto] = await startPlaying('Ana', 'Beto');
  const before = ana.state;
  ana.socket.close();
  const paused = await waitFor(beto, (s) => s.paused);
  assert.equal(paused.state, 'playing');

  const back = await comeBack(ana.token);
  assert.equal(back.reply.ok, true);
  const after = await waitFor(back, (s) => !s.paused);
  assert.deepEqual(ownHand(after), ownHand(before));
  assert.equal(after.turnPlayerId, before.turnPlayerId);
  back.socket.emit('action', { type: 'reveal', slot: ownHand(after).findIndex((card) => card.hidden) });
  await waitFor(beto, (s) => s.turnPlayerId === s.youId);
});

test('en pausa no se puede jugar', async () => {
  const [ana, beto] = await startPlaying('Ana', 'Beto');
  beto.socket.close();
  await waitFor(ana, (s) => s.paused);
  const rejected = once(ana.socket, 'error');
  ana.socket.emit('action', { type: 'reveal', slot: ownHand(ana.state).findIndex((card) => card.hidden) });
  assert.deepEqual(await rejected, ['La partida está en pausa.']);
});

test('si nadie vuelve a tiempo gana quien sigue conectado y el asiento caduca al cerrarse la sala', async () => {
  process.env.RECONNECT_GRACE_MS = SHORT_GRACE_MS;
  const [ana, beto] = await startPlaying('Ana', 'Beto');
  ana.socket.close();
  const over = await waitFor(beto, (s) => s.state === 'over');
  assert.deepEqual(winnerNames(over), ['Beto']);

  beto.socket.close();
  await sleep(3 * Number(SHORT_GRACE_MS));
  assert.equal((await comeBack(ana.token)).reply.ok, false);
});

test('quien vuelve gana si el rival salió de la partida mientras tanto', async () => {
  const [ana, beto] = await startPlaying('Ana', 'Beto');
  ana.socket.close();
  await waitFor(beto, (s) => s.paused);
  await ask(beto, 'leaveRoom');
  const back = await comeBack(ana.token);
  assert.deepEqual(winnerNames(await waitFor(back, (s) => s.state === 'over')), ['Ana']);
});

test('quien vuelve gana si el plazo del rival venció mientras tanto', async () => {
  const [ana, beto] = await startPlaying('Ana', 'Beto');
  process.env.RECONNECT_GRACE_MS = SHORT_GRACE_MS;
  ana.socket.close();
  await waitFor(beto, (s) => s.paused);
  process.env.RECONNECT_GRACE_MS = LONG_GRACE_MS;
  beto.socket.close();
  await sleep(3 * Number(SHORT_GRACE_MS));
  const back = await comeBack(beto.token);
  assert.deepEqual(winnerNames(await waitFor(back, (s) => s.state === 'over')), ['Beto']);
});

test('con tres jugadores se salta el turno del ausente, que puede volver', async () => {
  const [ana, beto, caro] = await startPlaying('Ana', 'Beto', 'Caro');
  ana.socket.close();
  const state = await waitFor(beto, (s) => s.turnPlayerId === s.youId);
  assert.equal(state.paused, false);

  beto.socket.close();
  await waitFor(caro, (s) => s.paused);
  const back = await comeBack(ana.token);
  assert.equal(back.reply.ok, true);
  await waitFor(caro, (s) => !s.paused && s.turnPlayerId === s.youId);
});

test('el anfitrión vuelve a la sala de espera y puede iniciar', async () => {
  const [ana, beto] = await seatPlayers('Ana', 'Beto');
  ana.socket.close();
  await waitFor(beto, (s) => s.players.some((p) => !p.connected));
  const back = await comeBack(ana.token);
  await waitFor(back, (s) => s.hostId === s.youId);
  back.socket.emit('startGame');
  await waitFor(beto, (s) => s.state === 'playing');
});

test('si el anfitrión no vuelve a la sala de espera, pasa a otro jugador', async () => {
  process.env.RECONNECT_GRACE_MS = SHORT_GRACE_MS;
  const [ana, beto] = await seatPlayers('Ana', 'Beto');
  ana.socket.close();
  const state = await waitFor(beto, (s) => s.players.length === 1);
  assert.equal(state.hostId, state.youId);
});

test('quien vuelve a tiempo a la sala de espera conserva su sitio al vencer el plazo', async () => {
  process.env.RECONNECT_GRACE_MS = '250';
  const [ana, beto] = await seatPlayers('Ana', 'Beto');
  ana.socket.close();
  await waitFor(beto, (s) => s.players.some((p) => !p.connected));
  assert.equal((await comeBack(ana.token)).reply.ok, true);
  await sleep(400);
  assert.deepEqual(beto.state.players.map((p) => [p.name, p.connected]), [['Ana', true], ['Beto', true]]);
});

const visibleTable = ({ center, turnPlayerId, players }) => (
  { center, turnPlayerId, cardCounts: players.map((p) => p.cardCount) }
);

async function leaveBotWaitingAndReturn() {
  const ana = await connect();
  const { token } = await ask(ana, 'createBotGame', 'Ana');
  const { players } = await waitFor(ana, (s) => s.state === 'playing');
  ana.socket.emit('action', { type: 'reveal', slot: players[0].slots.findIndex((card) => card.hidden) });
  const before = await waitFor(ana, (s) => s.turnPlayerId !== s.youId);
  ana.socket.close();
  await sleep(2 * Number(process.env.BOT_DELAY_MS));

  const back = await comeBack(token);
  assert.equal(back.reply.ok, true);
  const after = await waitFor(back, () => true);
  assert.deepEqual(visibleTable(after), visibleTable(before));
  await waitFor(back, (s) => s.turnPlayerId === s.youId || s.state === 'over');
}

test('la partida contra el bot espera a que el jugador vuelva', async () => {
  const GAMES = 12;
  await Promise.all(Array.from({ length: GAMES }, leaveBotWaitingAndReturn));
});

test('volver desde otra pestaña desconecta la anterior sin soltar el asiento', async () => {
  const [ana, beto] = await startPlaying('Ana', 'Beto');
  const dropped = once(ana.socket, 'disconnect');
  const back = await comeBack(ana.token);
  assert.equal(back.reply.ok, true);
  assert.equal((await dropped)[0], 'io server disconnect');
  assert.equal((await waitFor(back, () => true)).paused, false);
  assert.equal(beto.state.paused, false);
});

test('salir termina la partida de dos al instante y anula el asiento', async () => {
  const [ana, beto] = await startPlaying('Ana', 'Beto');
  await ask(ana, 'leaveRoom');
  assert.deepEqual(winnerNames(await waitFor(beto, (s) => s.state === 'over')), ['Beto']);
  assert.equal((await comeBack(ana.token)).reply.ok, false);
});

test('el asiento solo se recupera con su clave, que nunca se envía a los rivales', async () => {
  const [ana, beto] = await startPlaying('Ana', 'Beto');
  assert.equal(JSON.stringify(beto.state).includes(ana.token), false);
  const anaId = ana.state.youId;
  for (const guess of [anaId, '', null, undefined, {}, 'otra']) {
    assert.equal((await comeBack(guess)).reply.ok, false);
  }
});

test('un nombre o un código con formato inválido no tumba el servidor', async () => {
  const unprintable = { toString: null, valueOf: null };
  const ana = await connect();
  assert.equal((await ask(ana, 'joinRoom', unprintable, 'Ana')).ok, false);
  const { roomCode } = await ask(ana, 'createRoom', unprintable);
  const beto = await connect();
  assert.equal((await ask(beto, 'joinRoom', roomCode, unprintable)).ok, true);
  const caro = await connect();
  assert.equal((await ask(caro, 'createBotGame', unprintable)).ok, true);
  const { players } = await waitFor(beto, (s) => s.players.length === 2);
  assert.deepEqual(players.map((p) => p.name), ['Jugador', 'Jugador']);
});
