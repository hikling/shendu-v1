// The first stop lights the reading edge, the second pools at the far edge.
// Exclude the page's own field colours from BOTH stops.
const tones = {
  rose:      ['#ffb9d5', '#f379ad'],
  apricot:   ['#ffd596', '#ff9f65'],
  lilac:     ['#d7bdff', '#ab86fb'],
  lime:      ['#e5f590', '#b4d957'],
  berry:     ['#fdadea', '#df75c0'],
  honey:     ['#ffed97', '#ffbd51'],
  iris:      ['#b7c5ff', '#8689eb'],
  pistachio: ['#c1efab', '#86d56b'],
  coral:     ['#ffb8ab', '#ff857d'],
  orchid:    ['#e3b1ff', '#c67cef'],
  jade:      ['#a2efca', '#53cf96'],
  melon:     ['#ffd2bf', '#ed9373'],
  mist:      ['#a4e9ff', '#62c5f4'],
  pool:      ['#9ceee9', '#5ad8d0'],
  blue:      ['#b1d4ff', '#78a6f7'],
  mint:      ['#aef1d9', '#60d6b8'],
  plum:      ['#ffc2e0', '#ce83ac'],
  pear:      ['#f4f795', '#d6d358']
};

// Adjacent cards alternate warm and cool hues. Some pages have the same
// exclusions, e.g. the blue monthly ledger and the turquoise daily editor.
const daily = ['lilac', 'apricot', 'pistachio', 'rose', 'iris', 'honey', 'berry', 'lime', 'coral', 'orchid', 'pear', 'plum'];
const history = ['honey', 'pool', 'rose', 'pistachio', 'apricot', 'berry', 'mint', 'coral', 'lime', 'plum', 'melon', 'jade'];
const weekly = ['blue', 'lime', 'orchid', 'mint', 'iris', 'pistachio', 'mist', 'pear', 'lilac', 'jade', 'pool', 'honey'];
const decks = {
  daily, weekly, history,
  monthly: ['jade', 'lilac', 'mist', 'berry', 'pistachio', 'iris', 'mint', 'rose', 'blue', 'lime', 'orchid', 'pool'],
  quarterly: history,
  yearly: ['apricot', 'pool', 'rose', 'lime', 'blue', 'coral', 'mint', 'honey', 'mist', 'pistachio', 'melon', 'jade'],
  decision: ['coral', 'iris', 'mist', 'berry', 'apricot', 'lilac', 'rose', 'blue', 'melon', 'orchid', 'pool', 'plum']
};

// Advance the two ends independently. For twelve hues this visits all 144
// pairs before repeating (the two strides have determinant 19, coprime to 12).
export function cardColors(surface, index) {
  const deck = decks[surface];
  const slot = index % deck.length;
  const round = Math.floor(index / deck.length);
  const start = deck[(slot * 5 + round + 1) % deck.length];
  const end = deck[(slot + round * 4) % deck.length];
  return [tones[start][0], tones[end][1]];
}

export function tintCard(card, surface, index) {
  const [start, end] = cardColors(surface, index);
  card.style.setProperty('--card-start', start);
  card.style.setProperty('--card-end', end);
}

// Use the record's calendar day even when other days are missing or filtered.
// Extended reviews also have week, quarter and year keys.
export function periodIndex(period = '') {
  if (/^\d{4}-\d{2}-\d{2}$/.test(period)) {
    const time = Date.parse(period);
    if (Number.isFinite(time)) return Math.abs(time / 86400000);
  }
  let index = 0;
  for (const character of String(period)) index = (index * 31 + character.charCodeAt(0)) >>> 0;
  return index;
}
