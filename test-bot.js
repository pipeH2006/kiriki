process.env.BOT_DELAY_MS = '0';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { io } = require('socket.io-client');
const { server } = require('./server');

const REPLY_TIMEOUT_MS = 3000;
const MAX_STATES = 2000;

function chooseHumanAction({ legal, players }) {
  const me = players.find((p) => p.isYou);
  const rival = players.find((p) => !p.isYou);
  const target = { playerId: rival.id, slot: rival.slots.findIndex((s) => s) };
  const cardToSwap = (played) => me.slots.findIndex((s, i) => s && i !== played);

  if (legal.discard.length) return { type: 'discard', slot: legal.discard[0] };
  if (legal.redKOut.length) return { type: 'redk', slot: legal.redKOut[0] };
  if (legal.kb.length) return { type: 'kb', kbSlot: legal.kb[0], mySlot: cardToSwap(legal.kb[0]), ...target };
  if (legal.q.length) return { type: 'q', qSlot: legal.q[0], mySlot: cardToSwap(legal.q[0]), ...target };
  if (legal.j.length) return { type: 'j', jSlot: legal.j[0], ...target };
  if (legal.reveal.length) return { type: 'reveal', slot: legal.reveal[0] };
  if (legal.kiriki) return { type: 'kiriki' };
  return { type: 'swap', slot: legal.swap[0] };
}

function playUntilOver(socket) {
  return new Promise((resolve, reject) => {
    let states = 0;
    let stallTimer;
    const finish = (settle, value) => {
      clearTimeout(stallTimer);
      settle(value);
    };
    const watchForStall = () => {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => reject(new Error('La partida se trabó')), REPLY_TIMEOUT_MS);
    };

    socket.on('error', (message) => finish(reject, new Error(message)));
    socket.on('state', (state) => {
      if (state.state === 'over') return finish(resolve, state);
      if (++states > MAX_STATES) return finish(reject, new Error('La partida no terminó'));
      watchForStall();
      if (state.turnPlayerId === state.youId) socket.emit('action', chooseHumanAction(state));
    });
    watchForStall();
  });
}

test('una partida completa contra el bot, en una sola sala por jugador', async (t) => {
  const botErrors = t.mock.method(console, 'error', () => {});
  server.listen(0);
  await once(server, 'listening');
  const socket = io('http://localhost:' + server.address().port, { transports: ['websocket'], reconnection: false });
  t.after(() => {
    socket.close();
    server.close();
  });

  const gameOver = playUntilOver(socket);
  const request = socket.timeout(REPLY_TIMEOUT_MS);
  const [created, repeated] = await Promise.all([
    request.emitWithAck('createBotGame', 'Ana'),
    request.emitWithAck('createBotGame', 'Ana'),
  ]);
  assert.equal(created.ok, true);
  assert.equal(repeated.ok, false);

  const final = await gameOver;
  const lowest = Math.min(...final.players.map((p) => p.score));
  const best = final.players.filter((p) => p.score === lowest).map((p) => p.id);
  assert.equal(final.finishedBy, 'points');
  assert.ok(final.lastMove.seq > 1);
  assert.deepEqual(final.winnerIds, best);
  assert.deepEqual(botErrors.mock.calls.map((call) => call.arguments[0]), []);
});
