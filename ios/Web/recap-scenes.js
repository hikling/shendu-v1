// Each vignette has a distant silhouette, a nearer fold and a small accent.
// Keep both washes and the illustration inks together: even a month of daily
// records can use the original subject without repeating its green palette.
const scenes = [
  {
    name: 'tide', wash: ['#aff1cf', '#42c6d5'], ink: ['#144956', '#028f98', '#92e0c8'],
    shape: 'M0 100C29 94 20 51 58 49S97 73 121 37Q140 9 160 10V100Z',
    fold: 'M23 100C53 68 77 91 118 66Q142 50 160 55V100Z',
    detail: '<circle cx="128" cy="20" r="8"/><circle cx="144" cy="8" r="3"/>'
  },
  {
    name: 'blossom', wash: ['#ffe9aa', '#ff87a9'], ink: ['#762743', '#cf4764', '#ffb184'],
    shape: 'M12 100Q1 55 47 58C33 14 78 6 97 37C100 0 155 1 151 47L160 43V100Z',
    fold: 'M43 100Q51 67 93 78Q117 48 160 63V100Z',
    detail: '<path d="M31 67Q10 69 8 48Q26 49 31 67M36 51Q27 38 42 31Q48 42 36 51"/>'
  },
  {
    name: 'peaks', wash: ['#addaff', '#ac8bef'], ink: ['#413379', '#7161cc', '#8fcafa'],
    shape: 'M0 100L41 48Q48 39 57 47L68 56L100 15Q109 3 119 16L160 63V100Z',
    fold: 'M17 100L65 66L83 76L118 47L160 80V100Z',
    detail: '<circle cx="139" cy="22" r="11"/>'
  },
  {
    name: 'fern', wash: ['#e2ee94', '#68cfac'], ink: ['#265647', '#39945b', '#c9dd71'],
    shape: 'M8 100Q12 55 65 56Q73 14 151 10C151 31 140 46 131 56Q151 49 160 52V100Z',
    fold: 'M34 100Q68 74 103 77Q139 58 160 65V100Z',
    detail: '<path d="M39 48Q18 48 16 28Q36 28 39 48M44 39Q39 23 58 19Q57 34 44 39"/>'
  },
  {
    name: 'cloud', wash: ['#a1f0f7', '#6b9cf4'], ink: ['#244d8b', '#2989d8', '#90dfef'],
    shape: 'M6 100Q1 72 32 70C21 45 45 25 69 36C79 1 129 4 132 44Q149 39 160 56V100Z',
    fold: 'M24 100Q30 82 51 86Q65 63 100 81Q120 55 160 68V100Z',
    detail: '<path d="M138 10L141 18L149 21L141 24L138 32L135 24L127 21L135 18Z"/>'
  },
  {
    name: 'dune', wash: ['#ffe78b', '#fc976a'], ink: ['#713124', '#c25430', '#ffc364'],
    shape: 'M0 100C8 67 49 85 64 46C76 14 97 14 116 38Q136 58 160 28V100Z',
    fold: 'M18 100C67 64 112 94 160 53V100Z',
    detail: '<circle cx="135" cy="26" r="14"/>'
  },
  {
    name: 'arches', wash: ['#e3c7ff', '#ad80ed'], ink: ['#562879', '#a454c6', '#e6b5fa'],
    shape: 'M19 100V78A25 25 0 0 1 69 78V49A37 37 0 0 1 143 49V65Q148 48 160 47V100Z',
    fold: 'M38 100Q41 73 65 73H108A32 32 0 0 1 160 54V100Z',
    detail: '<path d="M30 28L33 38L43 41L33 44L30 54L27 44L17 41L27 38Z"/><circle cx="49" cy="27" r="3"/>'
  },
  {
    name: 'sail', wash: ['#86edda', '#67a7e9'], ink: ['#164870', '#1289b2', '#76e0c7'],
    shape: 'M2 100Q46 82 61 37Q83 45 91 64L142 8Q138 42 160 72V100Z',
    fold: 'M13 100Q61 72 90 79Q135 86 160 55V100Z',
    detail: '<path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" d="M19 50Q28 48 34 56Q34 47 45 43M35 33Q41 31 45 36Q47 30 53 29"/>'
  },
  {
    name: 'fan', wash: ['#ffd4bc', '#fa8386'], ink: ['#702733', '#c64046', '#ffb279'],
    shape: 'M14 100Q13 75 29 53L60 72L45 34Q63 18 87 14L98 58L112 13Q136 16 151 34L132 66L160 51V100Z',
    fold: 'M43 100Q56 77 83 83Q112 53 160 78V100Z',
    detail: '<circle cx="25" cy="35" r="5"/><circle cx="36" cy="20" r="2.5"/>'
  },
  {
    name: 'terraces', wash: ['#b1e5ae', '#55b6b9'], ink: ['#194d50', '#278875', '#9cda96'],
    shape: 'M6 100V91Q6 79 18 79H36V63Q36 51 48 51H80V40Q80 28 92 28H123V21Q123 10 134 10H160V100Z',
    fold: 'M38 100V93Q38 84 47 84H109V72Q109 63 118 63H160V100Z',
    detail: '<path d="M24 62Q5 57 13 38Q30 46 24 62M29 49Q29 31 48 29Q44 46 29 49"/>'
  },
  {
    name: 'moon', wash: ['#bdcafa', '#9787df'], ink: ['#373a79', '#626fca', '#a4bffa'],
    shape: 'M5 100Q23 66 51 70Q63 11 123 7Q89 59 160 57V100Z',
    fold: 'M16 100Q36 82 64 88Q91 59 118 73Q139 72 160 65V100Z',
    detail: '<path d="M138 19L141 29L151 32L141 35L138 45L135 35L125 32L135 29Z"/><circle cx="150" cy="8" r="2.5"/>'
  },
  {
    name: 'ginkgo', wash: ['#fff3a4', '#f7ba56'], ink: ['#6e3a14', '#ad6514', '#f9d15c'],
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

export function sceneDefinitions(count) {
  return `<svg class="phone-recap-paints" width="0" height="0" aria-hidden="true" focusable="false">
    <defs>${scenes.slice(0, count).map(paint).join('')}</defs>
  </svg>`;
}

// Start at the oldest end so adding a new day won't restyle its neighbors.
export function recapScene(index, escapedSource) {
  const {name} = scenes[index % scenes.length];
  return `<span class="phone-recap-scene" data-scene="${name}" aria-hidden="true">
    <svg viewBox="0 0 160 100" preserveAspectRatio="none" focusable="false"><use href="#land-${name}"/></svg>
    <img src="${escapedSource}" style="filter:url(#ink-${name})" alt="" width="96" height="96" loading="lazy" decoding="async" draggable="false">
  </span>`;
}
