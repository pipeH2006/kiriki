const SUIT_SHAPES = { '♠': 'spade', '♥': 'heart', '♦': 'diamond', '♣': 'club' };
const SUIT_NAMES = { '♠': 'picas', '♥': 'corazones', '♦': 'diamantes', '♣': 'tréboles' };

function textEl(tag, className, text) {
  const el = document.createElement(tag);
  el.className = className;
  el.textContent = text;
  return el;
}

function icon(name, className = 'icon') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#' + name);
  svg.append(use);
  return svg;
}

function cardCorner(view, className) {
  const corner = textEl('span', className, view.rank);
  corner.append(icon(SUIT_SHAPES[view.suit], ''));
  return corner;
}

function cardEmblem({ rank, suit, color }) {
  const emblem = document.createElement('span');
  emblem.className = 'emblem';
  if (rank === 'J') emblem.append(icon('eye'));
  else if (rank === 'Q') emblem.append(icon('trade'));
  else if (rank !== 'K') emblem.append(icon(SUIT_SHAPES[suit], 'pip'));
  else if (color === 'black') emblem.append(icon('eye'), icon('trade'));
  else emblem.append(icon('crown', 'icon solid'), textEl('span', 'zero', '0'));
  return emblem;
}

function paintFront(el, view) {
  el.classList.toggle('red', view.color === 'red');
  el.querySelector('.front').replaceChildren(cardCorner(view, 'corner'), cardEmblem(view), cardCorner(view, 'corner flipped'));
}

function cardName(view) {
  if (!view) return 'Casilla vacía';
  return view.hidden ? 'Carta oculta' : view.rank + ' de ' + SUIT_NAMES[view.suit];
}

function buildCardEl(view, tag) {
  const el = document.createElement(tag);
  el.className = 'card';
  el.setAttribute('aria-label', cardName(view));
  if (tag === 'button') el.type = 'button';
  else el.setAttribute('role', 'img');
  if (!view) {
    el.classList.add('empty');
    return el;
  }
  const body = document.createElement('span');
  body.className = 'card-body';
  body.append(textEl('span', 'face front', ''), textEl('span', 'face rear', ''));
  el.append(body);
  if (view.hidden) el.classList.add('back');
  else paintFront(el, view);
  return el;
}
