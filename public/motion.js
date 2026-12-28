const CENTER_KEY = 'centro';
const FLIGHT_MS = 480;
const FLIP_MS = 420;
const FOLLOW_UP_MS = 300;
const DEAL_STEP_MS = 70;
const DEAL_TOTAL_MS = 1000;
const REVEAL_STEP_MS = 90;
const REVEAL_TOTAL_MS = 900;
const REVEAL_END_MS = FLIGHT_MS + REVEAL_TOTAL_MS + FLIP_MS;
const WINNER_PAUSE_MS = 400;
const CENTER_FLIP_DELAY_MS = 380;
const GLIDE = getComputedStyle(document.documentElement).getPropertyValue('--glide').trim();

const slotKey = (playerId, slot) => playerId + ':' + slot;
const cardAt = (key) => document.querySelector(`.card[data-key="${CSS.escape(key)}"]`);
const wantsLessMotion = matchMedia('(prefers-reduced-motion: reduce)');

function viewAt(state, key) {
  if (key === CENTER_KEY) return state.center;
  const player = state.players.find((p) => key.startsWith(p.id + ':'));
  return player.slots[Number(key.at(-1))];
}

function turnOver(el, from, to, timing) {
  if (!el || !from || !to || Boolean(from.hidden) === Boolean(to.hidden)) return;
  if (to.hidden) paintFront(el, from);
  const angle = (view) => `rotateY(${view.hidden ? 180 : 0}deg)`;
  el.querySelector('.card-body').animate(
    [{ transform: angle(from) }, { transform: angle(to) }],
    { duration: FLIP_MS, easing: 'ease-in-out', fill: 'backwards', ...timing },
  );
}

function fly(el, start, { delay = 0, lift = 26 } = {}) {
  const end = el.getBoundingClientRect();
  const dx = start.left + start.width / 2 - (end.left + end.width / 2);
  const dy = start.top + start.height / 2 - (end.top + end.height / 2);
  const scale = start.width / end.width;
  const tilt = Math.sign(dx) * -7;
  el.style.zIndex = 20;
  return el.animate(
    [
      { transform: `translate(${dx}px, ${dy}px) scale(${scale})` },
      { transform: `translate(${dx * 0.42}px, ${dy * 0.42 - lift}px) scale(${(1 + scale) * 0.55}) rotate(${tilt}deg)`, offset: 0.45 },
      { transform: 'none' },
    ],
    { duration: FLIGHT_MS, delay, easing: GLIDE, fill: 'backwards' },
  ).finished.then(() => { el.style.zIndex = ''; });
}

function nudge(el, delay = 0) {
  el?.animate(
    [{ transform: 'none' }, { transform: 'translateY(-14px) rotate(-3deg)', offset: 0.4 }, { transform: 'none' }],
    { duration: FLIGHT_MS, delay, easing: 'ease-in-out' },
  );
}

/** Lists the journeys of a move as [from, to, delay] slot keys. */
function journeysOf(move) {
  const played = slotKey(move.playerId, move.slot);
  const journeys = [[played, CENTER_KEY, 0]];
  if (move.type === 'swap') journeys.push([CENTER_KEY, played, 0]);
  if (move.type === 'q' || move.type === 'kb') {
    const traded = slotKey(move.playerId, move.tradedSlot);
    const target = slotKey(move.targetId, move.targetSlot);
    journeys.push([target, traded, FOLLOW_UP_MS], [traded, target, FOLLOW_UP_MS]);
  }
  return journeys;
}

function keepOldCenterUntilCovered(center, landing) {
  const under = buildCardEl(center, 'div');
  under.classList.add('under');
  under.setAttribute('aria-hidden', 'true');
  cardAt(CENTER_KEY).before(under);
  landing.then(() => under.remove());
}

function animateDeal(next) {
  const table = cardAt(CENTER_KEY).getBoundingClientRect();
  const step = Math.min(DEAL_STEP_MS, DEAL_TOTAL_MS / (next.players.length * 4));
  next.players.forEach((player, seat) => {
    player.slots.forEach((view, slot) => {
      const el = cardAt(slotKey(player.id, slot));
      const delay = (slot * next.players.length + seat) * step;
      fly(el, table, { delay, lift: 0 });
      turnOver(el, { hidden: true }, view, { delay: DEAL_TOTAL_MS + slot * REVEAL_STEP_MS });
    });
  });
  turnOver(cardAt(CENTER_KEY), { hidden: true }, next.center, { delay: DEAL_TOTAL_MS + CENTER_FLIP_DELAY_MS });
}

function animateJourneys(previous, next, rects) {
  const move = next.lastMove;
  const arrivals = new Set();
  for (const [from, to, delay] of journeysOf(move)) {
    const el = cardAt(to);
    const start = rects.get(from);
    arrivals.add(to);
    if (!start || el.classList.contains('empty')) continue;
    const landing = fly(el, start, { delay });
    turnOver(el, viewAt(previous, from), viewAt(next, to), { delay, duration: FLIGHT_MS * 0.7 });
    if (to === CENTER_KEY && move.type !== 'swap') keepOldCenterUntilCovered(previous.center, landing);
  }
  if (move.type === 'j') nudge(cardAt(slotKey(move.targetId, move.targetSlot)), FOLLOW_UP_MS);
  return arrivals;
}

function flipChangedCards(previous, next, arrivals) {
  const isOver = next.state === 'over';
  const delayStep = isOver ? Math.min(REVEAL_STEP_MS, REVEAL_TOTAL_MS / (next.players.length * 4)) : 0;
  const startDelay = isOver ? FLIGHT_MS : next.lastMove.type === 'j' ? FOLLOW_UP_MS : 0;
  let order = 0;
  for (const player of next.players) {
    player.slots.forEach((view, slot) => {
      const key = slotKey(player.id, slot);
      const before = viewAt(previous, key);
      if (arrivals.has(key) || !view?.rank || !before?.hidden) return;
      turnOver(cardAt(key), before, view, { delay: startDelay + order++ * delayStep });
    });
  }
}

function announceKiriki(name) {
  document.getElementById('kiriki-call')?.remove();
  const call = document.createElement('div');
  call.id = 'kiriki-call';
  call.setAttribute('role', 'status');
  call.append(textEl('strong', '', '¡Kiriki!'), textEl('span', '', name + ' abre la última ronda'));
  call.addEventListener('animationend', (event) => {
    if (event.target === call) call.remove();
  });
  document.body.append(call);
}

function markEnding(isEnding) {
  const screen = document.getElementById('screen-game');
  screen.classList.toggle('settling', isEnding);
  screen.style.setProperty('--scores-at', REVEAL_END_MS + 'ms');
  screen.style.setProperty('--winner-at', REVEAL_END_MS + WINNER_PAUSE_MS + 'ms');
}

/** Renders the next state and moves each card from where it was to where it is now. */
function playMove(previous, next, render) {
  const move = next.lastMove;
  const wasPlaying = previous?.state === 'playing';
  const isNewMove = move.seq !== previous?.lastMove?.seq;
  const rects = new Map([...document.querySelectorAll('.card[data-key]')].map((el) => [el.dataset.key, el.getBoundingClientRect()]));
  render();
  markEnding(wasPlaying && isNewMove && next.state === 'over' && !wantsLessMotion.matches);

  if (wasPlaying && next.state === 'playing' && next.kirikiId && !previous.kirikiId) {
    announceKiriki(next.players.find((p) => p.id === next.kirikiId).name);
  }
  if (wantsLessMotion.matches || !isNewMove) return;
  if (move.type === 'deal') {
    animateDeal(next);
    return;
  }
  if (!wasPlaying) return;
  const movesCards = move.type !== 'reveal' && move.type !== 'kiriki';
  const arrivals = movesCards ? animateJourneys(previous, next, rects) : new Set();
  if (move.type === 'reveal' && move.playerId !== next.youId) nudge(cardAt(slotKey(move.playerId, move.slot)));
  flipChangedCards(previous, next, arrivals);
}
