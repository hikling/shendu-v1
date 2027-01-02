import {cardColors} from './card-palettes.js';

// Each vignette has a distant silhouette, a nearer fold and a small accent.
// Keep the illustration inks, glass stops and small landscape in one palette.
// The badge uses the ink in daylight and the lighter sky color at night.
const scenes = [
  {
    name: 'tide', wash: ['#f1f49c', '#afc64e'], ink: ['#3f501e', '#779129', '#d5de6a'],
    edge: '#c5df66', badge: {ink:'#505f19', ridge:'#5b7322', hill:'#9bb449', sky:'#f2f1ad', sun:'#f6b33e', night:'#e5f3ab'},
    shape: 'M0 100C29 94 20 51 58 49S97 73 121 37Q140 9 160 10V100Z',
    fold: 'M23 100C53 68 77 91 118 66Q142 50 160 55V100Z',
    detail: '<circle cx="128" cy="20" r="8"/><circle cx="144" cy="8" r="3"/>'
  },
  {
    name: 'blossom', wash: ['#ffbfd4', '#f2789c'], ink: ['#76213e', '#c84c75', '#f38aa0'],
    edge: '#fa93b5', badge: {ink:'#963555', ridge:'#aa3456', hill:'#e77491', sky:'#ffd4e1', sun:'#ffb34d', night:'#ffcce1'},
    shape: 'M12 100Q1 55 47 58C33 14 78 6 97 37C100 0 155 1 151 47L160 43V100Z',
    fold: 'M43 100Q51 67 93 78Q117 48 160 63V100Z',
    detail: '<path d="M31 67Q10 69 8 48Q26 49 31 67M36 51Q27 38 42 31Q48 42 36 51"/>'
  },
  {
    name: 'peaks', wash: ['#ddccff', '#a38bf0'], ink: ['#393069', '#7253b8', '#b2a6ff'],
    edge: '#ac91f2', badge: {ink:'#4f4089', ridge:'#58459c', hill:'#9577e4', sky:'#e5dbfd', sun:'#f8ba77', night:'#e4d8ff'},
    shape: 'M0 100L41 48Q48 39 57 47L68 56L100 15Q109 3 119 16L160 63V100Z',
    fold: 'M17 100L65 66L83 76L118 47L160 80V100Z',
    detail: '<circle cx="139" cy="22" r="11"/>'
  },
  {
    name: 'fern', wash: ['#d2ed92', '#7fc657'], ink: ['#295431', '#528c2f', '#b7d664'],
    edge: '#95da68', badge: {ink:'#3f602c', ridge:'#466f36', hill:'#8bb944', sky:'#dfeda8', sun:'#f1d478', night:'#d5f0ab'},
    shape: 'M8 100Q12 55 65 56Q73 14 151 10C151 31 140 46 131 56Q151 49 160 52V100Z',
    fold: 'M34 100Q68 74 103 77Q139 58 160 65V100Z',
    detail: '<path d="M39 48Q18 48 16 28Q36 28 39 48M44 39Q39 23 58 19Q57 34 44 39"/>'
  },
  {
    name: 'cloud', wash: ['#cbdfff', '#6999ee'], ink: ['#273d71', '#4364af', '#94b5fc'],
    edge: '#82a4f6', badge: {ink:'#314d88', ridge:'#335592', hill:'#7194de', sky:'#d6e7ff', sun:'#efb26a', night:'#cddfff'},
    shape: 'M6 100Q1 72 32 70C21 45 45 25 69 36C79 1 129 4 132 44Q149 39 160 56V100Z',
    fold: 'M24 100Q30 82 51 86Q65 63 100 81Q120 55 160 68V100Z',
    detail: '<path d="M138 10L141 18L149 21L141 24L138 32L135 24L127 21L135 18Z"/>'
  },
  {
    name: 'dune', wash: ['#ffe78b', '#fc976a'], ink: ['#713124', '#c25430', '#ffc364'],
    edge: '#ffac91', badge: {ink:'#883e2b', ridge:'#ae512d', hill:'#ea8d5a', sky:'#ffe4bf', sun:'#ffad38', night:'#ffdbc3'},
    shape: 'M0 100C8 67 49 85 64 46C76 14 97 14 116 38Q136 58 160 28V100Z',
    fold: 'M18 100C67 64 112 94 160 53V100Z',
    detail: '<circle cx="135" cy="26" r="14"/>'
  },
  {
    name: 'arches', wash: ['#e3c7ff', '#ad80ed'], ink: ['#562879', '#a454c6', '#e6b5fa'],
    edge: '#ce8ff7', badge: {ink:'#643881', ridge:'#773f99', hill:'#ae73db', sky:'#efd9ff', sun:'#ffbb50', night:'#eed7ff'},
    shape: 'M19 100V78A25 25 0 0 1 69 78V49A37 37 0 0 1 143 49V65Q148 48 160 47V100Z',
    fold: 'M38 100Q41 73 65 73H108A32 32 0 0 1 160 54V100Z',
    detail: '<path d="M30 28L33 38L43 41L33 44L30 54L27 44L17 41L27 38Z"/><circle cx="49" cy="27" r="3"/>'
  },
  {
    name: 'sail', wash: ['#fff8af', '#ebc248'], ink: ['#674519', '#a67d1e', '#f4ce65'],
    edge: '#f9d85e', badge: {ink:'#755115', ridge:'#966522', hill:'#d7a635', sky:'#fff2bd', sun:'#ff9a37', night:'#ffe4aa'},
    shape: 'M2 100Q46 82 61 37Q83 45 91 64L142 8Q138 42 160 72V100Z',
    fold: 'M13 100Q61 72 90 79Q135 86 160 55V100Z',
    detail: '<path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" d="M19 50Q28 48 34 56Q34 47 45 43M35 33Q41 31 45 36Q47 30 53 29"/>'
  },
  {
    name: 'fan', wash: ['#ffd4bc', '#fa8386'], ink: ['#702733', '#c64046', '#ffb279'],
    edge: '#ff968c', badge: {ink:'#873337', ridge:'#a33f3c', hill:'#ef736b', sky:'#ffdfca', sun:'#ffab3f', night:'#ffcec7'},
    shape: 'M14 100Q13 75 29 53L60 72L45 34Q63 18 87 14L98 58L112 13Q136 16 151 34L132 66L160 51V100Z',
    fold: 'M43 100Q56 77 83 83Q112 53 160 78V100Z',
    detail: '<circle cx="25" cy="35" r="5"/><circle cx="36" cy="20" r="2.5"/>'
  },
  {
    name: 'terraces', wash: ['#bef1ae', '#60bc7b'], ink: ['#23533c', '#458e51', '#a0db79'],
    edge: '#7bd390', badge: {ink:'#31613b', ridge:'#40774a', hill:'#80ba63', sky:'#dff5b1', sun:'#edb650', night:'#cfefba'},
    shape: 'M6 100V91Q6 79 18 79H36V63Q36 51 48 51H80V40Q80 28 92 28H123V21Q123 10 134 10H160V100Z',
    fold: 'M38 100V93Q38 84 47 84H109V72Q109 63 118 63H160V100Z',
    detail: '<path d="M24 62Q5 57 13 38Q30 46 24 62M29 49Q29 31 48 29Q44 46 29 49"/>'
  },
  {
    name: 'moon', wash: ['#c2cafa', '#727ace'], ink: ['#373a79', '#626fca', '#a4bffa'],
    edge: '#9597ef', badge: {ink:'#443e84', ridge:'#54428d', hill:'#8077c8', sky:'#d5d9ff', sun:'#f8b95a', night:'#d8d9ff'},
    shape: 'M5 100Q23 66 51 70Q63 11 123 7Q89 59 160 57V100Z',
    fold: 'M16 100Q36 82 64 88Q91 59 118 73Q139 72 160 65V100Z',
    detail: '<path d="M138 19L141 29L151 32L141 35L138 45L135 35L125 32L135 29Z"/><circle cx="150" cy="8" r="2.5"/>'
  },
  {
    name: 'ginkgo', wash: ['#fff3a4', '#f7ba56'], ink: ['#6e3a14', '#ad6514', '#f9d15c'],
    edge: '#ffc16d', badge: {ink:'#7d4819', ridge:'#955719', hill:'#e4a649', sky:'#ffebbc', sun:'#ff994b', night:'#ffdca5'},
    shape: 'M8 100Q-3 61 38 59Q33 21 68 30Q84 3 108 20Q137 5 149 35Q159 38 160 57V100Z',
    fold: 'M30 100Q55 61 92 81Q122 53 160 62V100Z',
    detail: '<path d="M25 50Q5 37 20 23Q39 29 25 50M32 29Q30 14 46 12Q49 24 32 29"/>'
  }
];

// One set of SVG resources per overview, not per record. Map the source
// luminance through dark ink, accent and reflected light. Alpha and the
// original paper highlights survive, including for non-daily illustrations.
function paint({name, wash, ink, shape, fold, detail}) {
  // Hold the dark tone through 40% so fine lines survive at phone size.
  const stops = ['#182035', ink[0], ...ink, '#fffef7'];
  const transfer = ['R', 'G', 'B'].map((channel, i) => {
    const values = stops.map(color => (parseInt(color.slice(1 + 2 * i, 3 + 2 * i), 16) / 255).toFixed(3));
    return `<feFunc${channel} type="table" tableValues="${values.join(' ')}"/>`;
  }).join('');
  return `<linearGradient id="wash-${name}" x1="0" y1="0" x2=".95" y2=".75">
      <stop stop-color="${wash[0]}"/><stop offset="1" stop-color="${wash[1]}"/>
    </linearGradient>
    <filter id="ink-${name}" color-interpolation-filters="sRGB" x="0" y="0" width="100%" height="100%">
      <feColorMatrix type="saturate" values="0"/><feComponentTransfer>${transfer}</feComponentTransfer>
    </filter>
    <g id="land-${name}">
      <path fill="url(#wash-${name})" d="${shape}"/>
      <path fill="${ink[1]}" fill-opacity=".24" d="${fold}"/>
      <g color="${ink[2]}" fill="currentColor">${detail}</g>
    </g>`;
}

// One shared disc clip. Keep the sun and moon in place so a system theme
// change can switch them without recreating the card or its scroll state.
function horizon({name, badge: {ridge, hill, sky, sun}}, discId) {
  return `<linearGradient id="sky-${name}" x1="0" y1="0" x2=".66" y2="1" color="${ridge}">
      <stop class="recap-zenith" stop-color="#fff"/><stop class="recap-skyline" offset=".8" stop-color="${sky}"/>
      <stop offset="1" stop-color="${hill}"/>
    </linearGradient>
    <linearGradient id="hill-${name}" x1="0" y1="0" x2="1" y2=".45">
      <stop stop-color="${hill}"/><stop offset="1" stop-color="${ridge}"/>
    </linearGradient>
    <g id="horizon-${name}">
      <circle class="recap-disc" cx="14" cy="14" r="13.3" color="${hill}" stroke="#fff" fill="url(#sky-${name})"/>
      <g clip-path="url(#${discId})">
        <circle class="recap-sun" cx="17.5" cy="9.5" r="4.4" fill="${sun}"/>
        <g class="recap-night">
          <path d="M18 4.7a4.95 4.95 0 1 0 4.85 6A4.9 4.9 0 0 1 18 4.7Z" fill="#ffecb7"/>
          <circle cx="8" cy="8" r=".93" fill="#fff"/><circle cx="12" cy="5" r=".65" fill="#fff"/>
        </g>
        <path class="recap-peak" d="M-1 21 8 11.5l3.6 3 4.7-2.5L24 19l2 9H-1Z" color="${sky}" fill="${hill}" opacity=".66"/>
        <path d="M-1 20.5Q4 14.6 10.9 17.3q5.9 2.25 9-1.5Q23 13.4 28 14v17H-1Z" fill="url(#hill-${name})"/>
        <path class="recap-foothill" d="M-3 25Q4 18.3 12 20.9T29 18V29H-3Z" fill="${ridge}"/>
        <path d="M3 18.2q3.9-2.5 9.8-.2T24 15" stroke="#fff" stroke-opacity=".65" stroke-width=".9" fill="none"/>
      </g>
    </g>`;
}

function definitions(active, hasArtwork, discId) {
  return `<svg class="phone-recap-paints" width="0" height="0" aria-hidden="true" focusable="false">
    <defs>
      <clipPath id="${discId}"><circle cx="14" cy="14" r="12.1"/></clipPath>
      ${active.map(scene => horizon(scene, discId)).join('')}
      ${hasArtwork ? active.map(paint).join('') : ''}
    </defs>
  </svg>`;
}

export function sceneDefinitions(count, hasArtwork) {
  return definitions(scenes.slice(0, count), hasArtwork, 'recap-disc');
}

// Both places use the same daylight / moonlit miniature. Only trusted SVG
// names and already escaped markup go into this template.
export function horizonLabel(name, tags = '') {
  return `<span class="phone-recap-kinds">
    <svg aria-hidden="true" focusable="false" width="20" height="20" viewBox="0 0 28 28"><use href="#horizon-${name}"/></svg>
    <span>${tags}</span>
  </span>`;
}

// Status colours stay consistent across record types and filter changes.
const historyBadges = new Map([
  ['draft', 'ginkgo'], ['completed', 'cloud'], ['verified', 'terraces']
].map(([status, name]) => [status, {
  name: 'history-' + status, badge: scenes.find(scene => scene.name === name).badge
}]));

export function installHistoryBadges(page) {
  if (!page.querySelector('.phone-recap-paints') && page.querySelector('.history-status')) {
    page.insertAdjacentHTML('beforeend', definitions([...historyBadges.values()], false, 'history-disc'));
  }
}

export function decorateHistoryStatus(status, state) {
  const scene = historyBadges.get(state);
  if (!scene || !status) return;
  const label = status.textContent;
  status.style.setProperty('--badge-ink', scene.badge.ink);
  status.style.setProperty('--badge-night', scene.badge.night);
  status.innerHTML = horizonLabel(scene.name);
  status.querySelector('.phone-recap-kinds > span').textContent = label;
}

// Start at the oldest end so adding a new day won't restyle its neighbors.
export function recapPalette(index) {
  const {name, edge, badge} = scenes[index % scenes.length];
  // Vary the opposite corner without creating more SVG filters or losing
  // the connection between the pool of colour and the illustration.
  return {name, badge, glass: [cardColors('daily', index)[0], edge]};
}

export function recapScene(name, escapedSource) {
  return `<span class="phone-recap-scene" data-scene="${name}" aria-hidden="true">
    <svg viewBox="0 0 160 100" preserveAspectRatio="none" focusable="false"><use href="#land-${name}"/></svg>
    <img src="${escapedSource}" style="filter:url(#ink-${name})" alt="" width="96" height="96" loading="lazy" decoding="async" draggable="false">
  </span>`;
}
