import type { ComicBook } from '../types/domain.ts';

function svgDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.trim())}`;
}

const COMIC_PAGE_1 = svgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 1120" width="800" height="1120">
  <rect width="800" height="1120" fill="#f4f1ea"/>
  <!-- Panel 1 (LTR) -->
  <rect x="28" y="32" width="356" height="490" fill="#0f172a" stroke="#000000" stroke-width="6"/>
  <circle cx="206" cy="240" r="95" fill="#f59e0b" opacity="0.24"/>
  <polygon points="80,460 190,150 280,460" fill="#1e293b"/>
  <polygon points="180,460 275,210 355,460" fill="#334155"/>
  <circle cx="200" cy="295" r="34" fill="#e2e8f0"/>
  <path d="M155 460 L175 335 L225 335 L245 460 Z" fill="#f97316"/>

  <!-- Panel 2 (LTR) -->
  <rect x="416" y="32" width="356" height="490" fill="#1e1b4b" stroke="#000000" stroke-width="6"/>
  <circle cx="594" cy="270" r="120" fill="#38bdf8" opacity="0.22"/>
  <path d="M470 430 L594 190 L718 430 Z" fill="#4f46e5"/>
  <text x="594" y="140" text-anchor="middle" font-family="Impact,sans-serif" font-size="38" fill="#facc15" transform="rotate(-6 594 140)">VROOOM!</text>

  <!-- Panel 3 (LTR) -->
  <rect x="28" y="558" width="460" height="526" fill="#172554" stroke="#000000" stroke-width="6"/>
  <circle cx="258" cy="790" r="125" fill="#e11d48" opacity="0.25"/>
  <rect x="138" y="700" width="240" height="260" rx="12" fill="#1e3a8a" stroke="#60a5fa" stroke-width="4"/>
  <circle cx="258" cy="790" r="46" fill="#fde047"/>

  <!-- Panel 4 (LTR) -->
  <rect x="520" y="558" width="252" height="526" fill="#3f1d2b" stroke="#000000" stroke-width="6"/>
  <line x1="550" y1="620" x2="740" y2="1020" stroke="#fb7185" stroke-width="6" stroke-dasharray="14 10"/>
  <text x="646" y="820" text-anchor="middle" font-family="Impact,sans-serif" font-size="32" fill="#ffffff">KRA-KOOM!</text>
</svg>
`);

const MANGA_PAGE_1 = svgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 1120" width="800" height="1120">
  <rect width="800" height="1120" fill="#ffffff"/>
  <rect x="424" y="34" width="346" height="440" fill="#f1f5f9" stroke="#09090b" stroke-width="6"/>
  <path d="M460 430 Q600 130 735 430" fill="#09090b"/>
  <line x1="450" y1="90" x2="740" y2="140" stroke="#09090b" stroke-width="3"/>

  <rect x="30" y="34" width="362" height="440" fill="#e2e8f0" stroke="#09090b" stroke-width="6"/>
  <circle cx="211" cy="245" r="95" fill="#09090b"/>
  <circle cx="211" cy="245" r="56" fill="#ffffff"/>

  <rect x="30" y="510" width="740" height="574" fill="#09090b" stroke="#09090b" stroke-width="6"/>
  <polygon points="80,1040 400,560 720,1040" fill="#27272a"/>
  <line x1="120" y1="920" x2="680" y2="630" stroke="#ffffff" stroke-width="10"/>
  <text x="400" y="790" text-anchor="middle" font-family="Impact,sans-serif" font-size="48" fill="#ffffff">SLASH!!</text>
</svg>
`);

const MANHUA_PAGE_1 = svgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 1280" width="720" height="1280">
  <rect width="720" height="1280" fill="#fafaf9"/>
  <rect x="36" y="32" width="648" height="360" fill="#042f2e" stroke="#09090b" stroke-width="5"/>
  <circle cx="520" cy="175" r="78" fill="#2dd4bf" opacity="0.35"/>
  <path d="M90 360 Q290 120 630 360" fill="#115e59"/>

  <rect x="36" y="438" width="648" height="360" fill="#0f172a" stroke="#09090b" stroke-width="5"/>
  <circle cx="360" cy="618" r="110" fill="#38bdf8" opacity="0.25"/>
  <polygon points="240,740 360,480 480,740" fill="#0284c7"/>

  <rect x="36" y="844" width="648" height="400" fill="#31102f" stroke="#09090b" stroke-width="5"/>
  <circle cx="360" cy="1044" r="130" fill="#f472b6" opacity="0.28"/>
  <text x="360" y="1060" text-anchor="middle" font-family="Impact,sans-serif" font-size="40" fill="#fdf2f8">AWAKEN</text>
</svg>
`);

export const DEMO_BOOKS: readonly ComicBook[] = [
  {
    id: 'demo-aegis-sentinel',
    title: 'Aegis Sentinel #01',
    author: 'Kirby-Inspired (LTR)',
    format: 'CBZ',
    direction: 'ltr',
    languages: ['en', 'es', 'fr', 'ja'],
    coverUrl: COMIC_PAGE_1,
    summary:
      'Superhero issue demonstrating Left-to-Right tier detection, in-page highlighted dynamic word bubbles (20-50 ms), emotional tags, and derived user voice playback.',
    tags: ['Comic LTR', 'Superhero', 'Multilingual'],
    pageCount: 1,
    isFavorite: true,
    isNew: false,
    lastPanelStep: 0,
    pages: [
      {
        index: 0,
        title: 'Issue 01 — Neon Spire',
        width: 800,
        height: 1120,
        imageUrl: COMIC_PAGE_1,
        presetPanels: [
          { id: 'p0', tierIndex: 0, orderIndex: 0, rect: { x: 0.035, y: 0.028, w: 0.445, h: 0.438 }, isSplash: false },
          { id: 'p1', tierIndex: 0, orderIndex: 1, rect: { x: 0.52, y: 0.028, w: 0.445, h: 0.438 }, isSplash: false },
          { id: 'p2', tierIndex: 1, orderIndex: 2, rect: { x: 0.035, y: 0.498, w: 0.575, h: 0.47 }, isSplash: false },
          { id: 'p3', tierIndex: 1, orderIndex: 3, rect: { x: 0.65, y: 0.498, w: 0.315, h: 0.47 }, isSplash: false }
        ],
        presetCharacters: [
          { id: 'c0', panelId: 'p0', label: 'Sentinel', rect: { x: 0.16, y: 0.21, w: 0.18, h: 0.22 }, confidence: 0.94 },
          { id: 'c2', panelId: 'p2', label: 'Core Avatar', rect: { x: 0.21, y: 0.62, w: 0.22, h: 0.25 }, confidence: 0.91 }
        ],
        bubbles: [
          {
            id: 'b1',
            panelId: 'p0',
            kind: 'word',
            emotion: 'intense',
            speaker: 'Sentinel',
            rect: { x: 0.06, y: 0.06, w: 0.38, h: 0.13 },
            translations: {
              en: "Hi! I'm Jess — Sector Seven relays are collapsing. Hold the perimeter!",
              es: '¡Hola! Soy Jess — los repetidores están cayendo. ¡Mantengan el perímetro!',
              fr: 'Salut ! Ici Jess — les relais lâchent. Tenez le périmètre !',
              ja: 'ジェスだ！第7セクターのリレーが崩壊している。境界線を死守しろ！'
            }
          },
          {
            id: 'b2',
            panelId: 'p1',
            kind: 'sfx',
            emotion: 'angry',
            speaker: 'SFX',
            rect: { x: 0.56, y: 0.09, w: 0.36, h: 0.11 },
            translations: {
              en: 'VROOOM — Thrusters at 120% overdrive!',
              es: 'VROOOM — ¡Propulsores al 120%!',
              fr: 'VROOOM — Propulseurs à 120 % !',
              ja: 'ゴォォォ — スラスター出力120%突破！'
            }
          },
          {
            id: 'b3',
            panelId: 'p2',
            kind: 'thought',
            emotion: 'sad',
            speaker: 'Jess (Thought)',
            rect: { x: 0.07, y: 0.53, w: 0.48, h: 0.14 },
            translations: {
              en: 'If the core fractures before dawn, we lose everyone in the lower wards.',
              es: 'Si el núcleo se fractura antes del alba, perderemos los barrios bajos.',
              fr: 'Si le cœur se fissure avant l’aube, nous perdrons les quartiers bas.',
              ja: '夜明け前にコアが割れれば、下層区のみんなを失ってしまう。'
            }
          },
          {
            id: 'b4',
            panelId: 'p3',
            kind: 'emotional',
            emotion: 'happy',
            speaker: 'Sentinel',
            rect: { x: 0.67, y: 0.64, w: 0.27, h: 0.14 },
            translations: {
              en: 'KRA-KOOM! Shockwave contained — skyline saved!',
              es: '¡KRA-KOOM! Onda de choque contenida.',
              fr: 'KRA-KOOM ! Onde de choc contenue !',
              ja: 'ドゴォォン！衝撃波を封じた！'
            }
          }
        ]
      }
    ]
  },
  {
    id: 'demo-kurogane-blade',
    title: 'Kurogane Blade Ch. 12',
    author: 'Gekiga Press (RTL)',
    format: 'CBZ',
    direction: 'rtl',
    languages: ['en', 'ja', 'es'],
    coverUrl: MANGA_PAGE_1,
    summary:
      'High-contrast Right-to-Left manga chapter showcasing Japanese tier ordering, silent tension pauses, and full-width splash panel transitions.',
    tags: ['Manga RTL', 'Gekiga', 'Splash'],
    pageCount: 1,
    isFavorite: false,
    isNew: true,
    lastPanelStep: 0,
    pages: [
      {
        index: 0,
        title: 'Chapter 12 — Steel Moon',
        width: 800,
        height: 1120,
        imageUrl: MANGA_PAGE_1,
        presetPanels: [
          { id: 'p0', tierIndex: 0, orderIndex: 0, rect: { x: 0.53, y: 0.03, w: 0.432, h: 0.393 }, isSplash: false },
          { id: 'p1', tierIndex: 0, orderIndex: 1, rect: { x: 0.038, y: 0.03, w: 0.452, h: 0.393 }, isSplash: false },
          { id: 'p2', tierIndex: 1, orderIndex: 2, rect: { x: 0.038, y: 0.455, w: 0.925, h: 0.512 }, isSplash: true }
        ],
        presetCharacters: [
          { id: 'mc0', panelId: 'p0', label: 'Ren', rect: { x: 0.61, y: 0.18, w: 0.26, h: 0.21 }, confidence: 0.92 },
          { id: 'mc1', panelId: 'p1', label: 'Shadow Eye', rect: { x: 0.14, y: 0.14, w: 0.24, h: 0.2 }, confidence: 0.89 }
        ],
        bubbles: [
          {
            id: 'm1',
            panelId: 'p0',
            kind: 'word',
            emotion: 'naughty',
            speaker: 'Ren',
            rect: { x: 0.56, y: 0.06, w: 0.36, h: 0.13 },
            translations: {
              en: 'You read my stance from the right flank... clever little trick.',
              ja: '右からの構えを見切ったか……大した腕だ。',
              es: 'Leíste mi postura desde el flanco derecho... qué astuto.'
            }
          },
          {
            id: 'm2',
            panelId: 'p1',
            kind: 'thought',
            emotion: 'whisper',
            speaker: 'Ren (Thought)',
            rect: { x: 0.06, y: 0.06, w: 0.37, h: 0.13 },
            translations: {
              en: 'One breath left. Strike on the fourth heartbeat.',
              ja: '残る呼吸はあと一つ。四拍目で斬る。',
              es: 'Queda un aliento. Atacar en el cuarto latido.'
            }
          },
          {
            id: 'm3',
            panelId: 'p2',
            kind: 'sfx',
            emotion: 'angry',
            speaker: 'SFX',
            rect: { x: 0.24, y: 0.62, w: 0.52, h: 0.13 },
            translations: {
              en: 'SLASH!! Crescent Gale Technique!',
              ja: 'ザンッ！！ 秘剣・三日月風！',
              es: '¡SLASH!! ¡Técnica Vendaval Creciente!'
            }
          }
        ]
      }
    ]
  },
  {
    id: 'demo-jade-sky-scroll',
    title: 'Jade Sky Scroll Ep. 04',
    author: 'Scroll Ink (Vertical)',
    format: 'WEBP',
    direction: 'vertical',
    languages: ['en', 'zh', 'es'],
    coverUrl: MANHUA_PAGE_1,
    summary:
      'Vertical-scroll Manhua episode reusing cached "sad" and "happy" voice samples from earlier comics without re-prompting the reader.',
    tags: ['Manhua Vertical', 'Xianxia', 'Voice Reuse'],
    pageCount: 1,
    isFavorite: false,
    isNew: true,
    lastPanelStep: 0,
    pages: [
      {
        index: 0,
        title: 'Episode 04 — Spirit Peak',
        width: 720,
        height: 1280,
        imageUrl: MANHUA_PAGE_1,
        presetPanels: [
          { id: 'p0', tierIndex: 0, orderIndex: 0, rect: { x: 0.05, y: 0.025, w: 0.9, h: 0.281 }, isSplash: false },
          { id: 'p1', tierIndex: 1, orderIndex: 1, rect: { x: 0.05, y: 0.342, w: 0.9, h: 0.281 }, isSplash: false },
          { id: 'p2', tierIndex: 2, orderIndex: 2, rect: { x: 0.05, y: 0.659, w: 0.9, h: 0.313 }, isSplash: false }
        ],
        presetCharacters: [
          { id: 'mhc0', panelId: 'p0', label: 'Lin Wei', rect: { x: 0.45, y: 0.11, w: 0.34, h: 0.16 }, confidence: 0.9 }
        ],
        bubbles: [
          {
            id: 'mh1',
            panelId: 'p0',
            kind: 'word',
            emotion: 'sad',
            speaker: 'Lin Wei',
            rect: { x: 0.1, y: 0.05, w: 0.78, h: 0.1 },
            translations: {
              en: 'The mountain mist parts only for those who survived the loss.',
              zh: '唯有经历别离之人，方能拨开这重重灵雾。',
              es: 'La niebla de la montaña solo se abre para quien sobrevivió a la pérdida.'
            }
          },
          {
            id: 'mh2',
            panelId: 'p1',
            kind: 'thought',
            emotion: 'intense',
            speaker: 'Lin Wei (Thought)',
            rect: { x: 0.1, y: 0.37, w: 0.78, h: 0.1 },
            translations: {
              en: 'My meridian channels are resonating with the summit array!',
              zh: '我的经脉正在与山巅阵法产生共鸣！',
              es: '¡Mis meridianos resuenan con la formación de la cima!'
            }
          },
          {
            id: 'mh3',
            panelId: 'p2',
            kind: 'sfx',
            emotion: 'happy',
            speaker: 'SFX',
            rect: { x: 0.2, y: 0.77, w: 0.6, h: 0.11 },
            translations: {
              en: 'AWAKEN — Azure Lotus Formation Activated!',
              zh: '觉醒——青莲大阵开启！',
              es: 'DESPERTAR — ¡Formación Loto Azur activada!'
            }
          }
        ]
      }
    ]
  }
];
