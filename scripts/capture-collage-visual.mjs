/**
 * Local synthetic visual regression for the collage/bag layout work (M5a).
 *
 * Runs against the built Muse (dist/muse, POST /actions) or Dot
 * (dist/dot, POST /api/actions) frontend, selected with
 * --mode=muse|dot|both (default both). Every image is a generated SVG data
 * URL; no private photos, credentials, APIs or databases are involved.
 * Each run writes a fresh output directory
 * artifacts/collage-visual-<unique>/<mode>/ and never deletes old artifacts.
 * Every capture uses an isolated BrowserContext served from a random
 * loopback-only port with all non-loopback requests blocked.
 */
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const artifactsRoot = join(root, 'artifacts');
const ACTION_PATHS = { muse: '/actions', dot: '/api/actions' };
const THRESHOLDS = {
  mainVisibility: 0.6,
  bagVisibility: 0.9,
  accessoryVisibility: 0.45,
  foregroundAlpha: 8,
  occlusionAlpha: 80,
  boardAspect: 16 / 10,
  aspectTolerance: 0.01,
};
const MAIN_ROLES = new Set(['outer', 'top', 'one_piece', 'bottom', 'shoes']);
const KNOWN_ROLES = new Set(['outer', 'top', 'one_piece', 'bottom', 'shoes', 'bag', 'hat', 'accessory', 'other']);

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
const nowIso = new Date().toISOString();
const fg = { x: 0.08, y: 0.08, w: 0.84, h: 0.84, fillRatio: 0.58 };

function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

function svgData(name, w, h, shapes) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-label="${esc(name)}">
    <g stroke="rgba(31,36,42,.35)" stroke-width="3" stroke-linejoin="round" stroke-linecap="round">${shapes}</g>
  </svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function garmentSvg(kind, colors) {
  const [main, accent] = colors;
  const box = (rx, ry, rw, rh, r = 12) => `<rect x="${rx}" y="${ry}" width="${rw}" height="${rh}" rx="${r}" fill="${main}"/>`;
  switch (kind) {
    case 'coat': return { w: 360, h: 500, svg: svgData('外套', 360, 500, `
      <path d="M130 42 L180 78 L230 42 L310 82 L340 260 L286 266 L272 148 L284 458 H76 L88 148 L74 266 L20 260 L50 82 Z" fill="${main}"/>
      <path d="M130 42 L180 78 L230 42" fill="none" stroke="${accent}" stroke-width="10"/>
      <line x1="180" y1="78" x2="180" y2="458" stroke="${accent}" stroke-width="4" opacity=".65"/>
      <circle cx="162" cy="178" r="6" fill="${accent}"/><circle cx="162" cy="230" r="6" fill="${accent}"/><circle cx="162" cy="282" r="6" fill="${accent}"/>`),
    };
    case 'trench': return { w: 340, h: 520, svg: svgData('长风衣', 340, 520, `
      <path d="M120 42 L170 76 L220 42 L294 86 L318 282 L266 288 L256 170 L268 478 H72 L84 170 L74 288 L22 282 L46 86 Z" fill="${main}"/>
      <path d="M120 42 L170 76 L220 42 L210 140 L130 140 Z" fill="${accent}" opacity=".45"/>
      <line x1="170" y1="140" x2="170" y2="478" stroke="${accent}" stroke-width="4"/>
      <rect x="110" y="188" width="120" height="14" rx="7" fill="${accent}" opacity=".55"/>`),
    };
    case 'tee': return { w: 360, h: 440, svg: svgData('T恤', 360, 440, `
      <path d="M132 42 L180 86 L228 42 L316 92 L288 188 L246 170 L246 398 H114 L114 170 L72 188 L44 92 Z" fill="${main}"/>
      <path d="M132 42 Q180 116 228 42" fill="none" stroke="${accent}" stroke-width="8"/>`),
    };
    case 'fleece': return { w: 360, h: 460, svg: svgData('抓绒', 360, 460, `
      <path d="M128 42 L180 88 L232 42 L316 96 L286 200 L250 182 L252 416 H108 L110 182 L74 200 L44 96 Z" fill="${main}"/>
      <line x1="180" y1="88" x2="180" y2="416" stroke="${accent}" stroke-width="5"/>
      <path d="M132 42 Q180 112 228 42" fill="none" stroke="${accent}" stroke-width="7"/>`),
    };
    case 'pants': return { w: 300, h: 500, svg: svgData('长裤', 300, 500, `
      <path d="M82 42 H218 L232 458 H166 L150 186 L134 458 H68 Z" fill="${main}"/>
      <rect x="82" y="42" width="136" height="22" rx="6" fill="${accent}"/>
      <line x1="150" y1="64" x2="150" y2="148" stroke="${accent}" stroke-width="4"/>`),
    };
    case 'leggings': return { w: 280, h: 480, svg: svgData('打底裤', 280, 480, `
      <path d="M78 42 H202 L214 438 H154 L140 176 L126 438 H66 Z" fill="${main}"/>
      <rect x="78" y="42" width="124" height="20" rx="5" fill="${accent}"/>`),
    };
    case 'skirt': return { w: 340, h: 420, svg: svgData('半裙', 340, 420, `
      <path d="M104 42 H236 L304 376 Q170 396 36 376 Z" fill="${main}"/>
      <path d="M124 42 H216" stroke="${accent}" stroke-width="8"/>`) };
    case 'dress': return { w: 340, h: 520, svg: svgData('连衣裙', 340, 520, `
      <path d="M130 42 Q170 96 210 42 L244 70 L228 176 L292 474 Q170 500 48 474 L112 176 L96 70 Z" fill="${main}"/>
      <path d="M112 176 Q170 190 228 176" fill="none" stroke="${accent}" stroke-width="7"/>
      <path d="M130 42 Q170 108 210 42" fill="none" stroke="${accent}" stroke-width="6"/>`),
    };
    case 'shoes': return { w: 420, h: 220, svg: svgData('鞋', 420, 220, `
      <g transform="translate(0,8)">
        <path d="M40 150 L118 62 Q150 54 176 92 L258 130 Q332 136 378 164 L382 190 H40 Z" fill="${main}"/>
        <rect x="40" y="170" width="342" height="22" rx="9" fill="${accent}"/>
        <line x1="170" y1="92" x2="204" y2="74" stroke="${accent}" stroke-width="5"/>
        <line x1="196" y1="108" x2="230" y2="90" stroke="${accent}" stroke-width="5"/>
      </g>`),
    };
    case 'boots': return { w: 320, h: 480, svg: svgData('长靴', 320, 480, `
      <path d="M96 40 H212 L206 330 L300 368 Q322 378 318 420 L304 442 H84 L92 356 Z" fill="${main}"/>
      <rect x="90" y="332" width="218" height="20" rx="6" fill="${accent}"/>
      <line x1="152" y1="66" x2="152" y2="316" stroke="${accent}" stroke-width="4" opacity=".7"/>`),
    };
    case 'clutch': return { w: 360, h: 260, svg: svgData('手拿包', 360, 260, `
      <rect x="34" y="96" width="292" height="128" rx="26" fill="${main}"/>
      <path d="M122 96 Q122 44 180 44 Q238 44 238 96" fill="none" stroke="${accent}" stroke-width="8"/>
      <path d="M34 132 H326" stroke="${accent}" stroke-width="5" opacity=".6"/>
      <circle cx="180" cy="170" r="10" fill="${accent}"/>`),
    };
    case 'tote': return { w: 340, h: 420, svg: svgData('托特包', 340, 420, `
      <path d="M112 132 Q112 40 170 40 Q228 40 228 132" fill="none" stroke="${accent}" stroke-width="10"/>
      <path d="M38 126 H302 L330 376 H10 Z" fill="${main}"/>
      <rect x="38" y="126" width="264" height="42" rx="8" fill="${accent}" opacity=".4"/>`),
    };
    case 'backpack': return { w: 320, h: 460, svg: svgData('双肩包', 320, 460, `
      <path d="M122 74 Q122 34 160 34 Q198 34 198 74" fill="none" stroke="${accent}" stroke-width="10"/>
      <path d="M86 98 Q44 140 52 240" fill="none" stroke="${accent}" stroke-width="12"/>
      <rect x="52" y="76" width="216" height="348" rx="44" fill="${main}"/>
      <rect x="88" y="250" width="144" height="132" rx="26" fill="${accent}" opacity=".35"/>
      <path d="M98 132 Q160 110 222 132" fill="none" stroke="${accent}" stroke-width="7"/>`),
    };
    case 'duffel': return { w: 540, h: 300, svg: svgData('旅行驮包', 540, 300, `
      <path d="M142 118 Q192 34 270 34 Q348 34 398 118" fill="none" stroke="${accent}" stroke-width="12"/>
      <path d="M48 124 Q48 100 76 100 H464 Q492 100 492 124 L486 236 Q484 258 458 258 H82 Q54 258 52 236 Z" fill="${main}"/>
      <rect x="184" y="100" width="172" height="158" rx="16" fill="${accent}" opacity=".32"/>
      <line x1="270" y1="100" x2="270" y2="258" stroke="${accent}" stroke-width="5"/>
      <path d="M210 174 H330" stroke="${accent}" stroke-width="6"/>`),
    };
    case 'suitcase': return { w: 320, h: 460, svg: svgData('行李箱', 320, 460, `
      <path d="M118 86 Q118 40 160 40 Q202 40 202 86" fill="none" stroke="${accent}" stroke-width="10"/>
      <rect x="46" y="86" width="228" height="322" rx="34" fill="${main}"/>
      <line x1="160" y1="86" x2="160" y2="408" stroke="${accent}" stroke-width="4" opacity=".6"/>
      <circle cx="96" cy="426" r="10" fill="${accent}"/><circle cx="224" cy="426" r="10" fill="${accent}"/>`),
    };
    case 'stressLong': return { w: 560, h: 640, svg: svgData('宽袖长大衣', 560, 640, `
      <path d="M200 56 L280 96 L360 56 L500 116 L520 320 L450 332 L434 196 L450 584 H110 L126 196 L110 332 L40 320 L60 116 Z" fill="${main}"/>
      <path d="M200 56 L280 96 L360 56" fill="none" stroke="${accent}" stroke-width="10"/>
      <line x1="280" y1="96" x2="280" y2="584" stroke="${accent}" stroke-width="5"/>
      <path d="M60 116 L40 320 M500 116 L520 320" stroke="${accent}" stroke-width="5" opacity=".55"/>`),
    };
    case 'stressOff': return { w: 600, h: 520, svg: svgData('偏心宽袖外套', 600, 520, `
      <path d="M300 98 L352 132 L404 98 L520 154 L552 300 L478 312 L462 200 L476 452 H208 L226 200 L202 312 L134 300 L156 154 Z" fill="${main}"/>
      <path d="M300 98 L352 132 L404 98" fill="none" stroke="${accent}" stroke-width="9"/>
      <line x1="352" y1="132" x2="362" y2="452" stroke="${accent}" stroke-width="5"/>
      <path d="M156 154 L134 300 M520 154 L552 300" stroke="${accent}" stroke-width="5" opacity=".55"/>`),
    };
    case 'stressIrregular': return { w: 520, h: 480, svg: svgData('不规则轮廓上衣', 520, 480, `
      <path d="M150 48 L260 90 L390 48 L474 150 L452 270 L408 384 L320 432 L192 420 L88 362 L46 238 L70 120 Z" fill="${main}"/>
      <path d="M150 48 L260 90 L390 48" fill="none" stroke="${accent}" stroke-width="9"/>
      <path d="M70 120 L46 238 L88 362 M474 150 L452 270 L408 384" stroke="${accent}" stroke-width="4" opacity=".55"/>
      <path d="M192 420 L320 432 L408 384" fill="none" stroke="${accent}" stroke-width="5"/>`),
    };
    case 'stressTee': return { w: 560, h: 480, svg: svgData('直身宽袖T恤', 560, 480, `
      <path d="M150 52 L280 100 L410 52 L534 150 L492 256 L432 228 L432 428 H128 L128 228 L68 256 L26 150 Z" fill="${main}"/>
      <path d="M150 52 Q280 148 410 52" fill="none" stroke="${accent}" stroke-width="9"/>
      <path d="M26 150 L68 256 M534 150 L492 256" stroke="${accent}" stroke-width="4" opacity=".55"/>`),
    };
    case 'hat': return { w: 320, h: 220, svg: svgData('帽子', 320, 220, `
      <path d="M90 164 Q90 48 160 48 Q230 48 230 164 Z" fill="${main}"/>
      <path d="M40 172 Q160 142 280 172 Q160 206 40 172 Z" fill="${accent}"/>`),
    };
    case 'earrings': return { w: 220, h: 220, svg: svgData('耳饰', 220, 220, `
      <circle cx="84" cy="112" r="46" fill="none" stroke="${main}" stroke-width="18"/>
      <circle cx="146" cy="112" r="46" fill="none" stroke="${accent}" stroke-width="18"/>`),
    };
    case 'necklace': return { w: 240, h: 240, svg: svgData('项链', 240, 240, `
      <path d="M46 54 Q120 218 194 54" fill="none" stroke="${main}" stroke-width="10"/>
      <circle cx="120" cy="164" r="16" fill="${accent}"/>`),
    };
    case 'watch': return { w: 220, h: 260, svg: svgData('手表', 220, 260, `
      <rect x="82" y="34" width="56" height="192" rx="18" fill="${accent}" opacity=".55"/>
      <circle cx="110" cy="130" r="48" fill="${main}" stroke="${accent}" stroke-width="8"/>`),
    };
    default: return { w: 320, h: 360, svg: svgData('单品', 320, 360, box(44, 44, 232, 272, 24)) };
  }
}

const PALETTE = {
  navy: ['#2f4258', '#c6a15b'], slate: ['#5d6b7a', '#d8c7a8'], sand: ['#c8a97e', '#8f6b45'],
  wine: ['#7a3348', '#d9a6a1'], forest: ['#42614d', '#c8b78f'], cream: ['#e7ddca', '#9b7a54'],
  charcoal: ['#3d4248', '#b9aa95'], denim: ['#4f6f92', '#d7d2c4'], rust: ['#a3563c', '#e0bfa4'],
  gold: ['#b48846', '#f1dfb8'], black: ['#2c2d31', '#a8a39a'], red: ['#8e3f38', '#e3b7a2'],
  olive: ['#657052', '#d8ccb0'], white: ['#f2eee5', '#a59078'], brown: ['#7b5a42', '#dbc3a5'],
};

const KINDS = {
  coat: { cat: 'tops', sub: 'down_jacket', name: '轻量防风羽绒服', kind: 'coat' },
  trench: { cat: 'tops', sub: 'trench_coat', name: '卡其双排扣风衣', kind: 'trench' },
  tee: { cat: 'tops', sub: 't_shirt', name: '白色打底T恤', kind: 'tee' },
  fleece: { cat: 'tops', sub: 'fleece_jacket', name: '森林绿抓绒中层', kind: 'fleece' },
  shell: { cat: 'tops', sub: 'hardshell', name: '深海蓝硬壳冲锋衣', kind: 'fleece' },
  pants: { cat: 'pants', sub: 'jeans', name: '深蓝直筒牛仔裤', kind: 'pants' },
  leggings: { cat: 'pants', sub: 'leggings', name: '黑色高弹打底裤', kind: 'leggings' },
  skirt: { cat: 'skirts', sub: 'a_line_skirt', name: '及踝羊毛半裙', kind: 'skirt' },
  dress: { cat: 'one_piece', sub: 'dress', name: '酒红丝绒及踝连衣裙', kind: 'dress' },
  shoes: { cat: 'shoes', sub: 'loafers', name: '焦糖乐福鞋', kind: 'shoes' },
  boots: { cat: 'shoes', sub: 'long_boots', name: '黑色长筒靴', kind: 'boots' },
  hiking: { cat: 'shoes', sub: 'hiking_boots', name: '防滑徒步鞋', kind: 'boots' },
  hat: { cat: 'hats', sub: 'beret', name: '驼色贝雷帽', kind: 'hat' },
  earrings: { cat: 'jewelry', sub: 'earrings', name: '珍珠耳饰', kind: 'earrings' },
  necklace: { cat: 'jewelry', sub: 'necklace', name: '细锁骨项链', kind: 'necklace' },
  watch: { cat: 'accessories', sub: 'watch', name: '金属腕表', kind: 'watch' },
  clutch: { cat: 'bags', sub: 'clutch', name: '酒红手拿包', kind: 'clutch', measurements: { bagWidth: 24, bagHeight: 16 }, palette: 'wine' },
  smallTote: { cat: 'bags', sub: 'fashion_bag', name: '棕色小手提包', kind: 'tote', measurements: { bagWidth: 25, bagHeight: 20 }, palette: 'brown' },
  crossbody: { cat: 'bags', sub: 'crossbody_bag', name: '小号斜挎包', kind: 'clutch', measurements: { bagWidth: 22, bagHeight: 16, strapLength: 110 }, palette: 'forest' },
  miniPack: { cat: 'bags', sub: 'backpack', name: '迷你双肩包', kind: 'backpack', measurements: { bagWidth: 20, bagHeight: 26 }, palette: 'rust' },
  commuter: { cat: 'bags', sub: 'backpack', name: '通勤双肩包', kind: 'backpack', measurements: { bagWidth: 30, bagHeight: 42 }, palette: 'black' },
  out20: { cat: 'bags', sub: 'hiking_backpack', name: '20L 登山包', kind: 'backpack', palette: 'forest' },
  out30: { cat: 'bags', sub: 'hiking_backpack', name: '30L 登山包', kind: 'backpack', palette: 'navy' },
  duffel: { cat: 'bags', sub: 'duffel_bag', name: '横向旅行驮包', kind: 'duffel', palette: 'olive' },
  suitcase: { cat: 'bags', sub: 'suitcase', name: '竖版旅行箱', kind: 'suitcase', measurements: { bagWidth: 38, bagHeight: 55 }, palette: 'navy' },
  largeTote: { cat: 'bags', sub: 'tote_bag', name: '超大托特包', kind: 'tote', measurements: { bagWidth: 52, bagHeight: 40 }, palette: 'wine' },
  regularTote: { cat: 'bags', sub: 'tote_bag', name: '帆布托特包', kind: 'tote', measurements: { bagWidth: 38, bagHeight: 34 }, palette: 'cream' },
  stressLong: { cat: 'tops', sub: 'overcoat', name: '宽袖及踝长大衣', kind: 'stressLong', palette: 'navy', fg: { x: 0.06, y: 0.08, w: 0.88, h: 0.84, fillRatio: 0.62 } },
  stressOff: { cat: 'tops', sub: 'down_jacket', name: '偏心留白宽袖外套', kind: 'stressOff', palette: 'charcoal', fg: { x: 0.21, y: 0.18, w: 0.71, h: 0.7, fillRatio: 0.58 } },
  stressIrregular: { cat: 'tops', sub: 'fleece_jacket', name: '不规则轮廓抓绒', kind: 'stressIrregular', palette: 'forest', fg: { x: 0.08, y: 0.09, w: 0.85, h: 0.82, fillRatio: 0.6 } },
  stressTee: { cat: 'tops', sub: 't_shirt', name: '直身宽袖打底', kind: 'stressTee', palette: 'cream', fg: { x: 0.04, y: 0.1, w: 0.92, h: 0.8, fillRatio: 0.68 } },
};

function makeGarment(key, paletteDefault = 'navy') {
  const def = KINDS[key];
  const palette = PALETTE[def.palette ?? paletteDefault] ?? PALETTE.navy;
  const art = garmentSvg(def.kind, palette);
  return {
    id: `g-${key}`,
    revision: 1,
    name: def.name,
    category: def.cat,
    subcategory: def.sub,
    colors: { mode: 'single', primary: palette[0] },
    seasons: ['autumn', 'winter'],
    styles: ['casual'],
    locationId: 'loc-main',
    status: 'active',
    wornDates: [],
    notes: '',
    ...(def.measurements ? {
      measurements: {
        source: { kind: 'owner_measured', checkedOn: '2026-12-20', notes: '合成测试尺寸，仅本地视觉用' },
        dimensionsCm: { ...def.measurements },
      },
    } : {}),
    images: [{
      assetId: `asset-${key}`,
      thumbUrl: art.svg,
      originalUrl: art.svg,
      expiresAt: '2099-12-31T23:59:59.000Z',
      isPrimary: true,
      width: art.w,
      height: art.h,
      thumbVariant: 'thumbnail',
      foregroundBox: def.fg ?? fg,
    }],
    createdAt: nowIso,
    updatedAt: nowIso,
  };
}

function plan(id, role, title, scene, items, layoutMembers) {
  return {
    id, revision: 1, date: today, role, status: 'planned', title, scene,
    itemIds: items, ...(layoutMembers ? { layoutMembers } : {}), updatedAt: nowIso,
  };
}
function makeOutfit(def) {
  const members = {};
  const collect = (keys) => keys.map(([key, palette]) => {
    if (!members[key]) members[key] = makeGarment(key, palette ?? 'navy');
    return members[key];
  });
  const primaryItems = collect(def.primary.items);
  const backups = def.backups.map((b, index) => {
    const items = collect(b.items);
    return plan(`plan-${def.id}-b${index}`, 'backup', b.title, b.scene, items.map((g) => g.id), b.layoutMembers);
  });
  return {
    garments: Object.values(members),
    today: {
      date: today, weather: null, primary: plan(`plan-${def.id}`, 'primary', def.primary.title, def.primary.scene, primaryItems.map((g) => g.id), def.primary.layoutMembers),
      backups, worn: null, nextTrip: null, latestPush: null,
    },
  };
}

const lightLayer = (keys) => [
  { garmentId: `g-${keys[0][0]}`, layerRole: 'shell', layerOrder: 0, bodyZone: 'upper' },
  { garmentId: `g-${keys[1][0]}`, layerRole: 'outer', layerOrder: 1, bodyZone: 'upper' },
  { garmentId: `g-${keys[2][0]}`, layerRole: 'mid', layerOrder: 2, bodyZone: 'upper' },
  { garmentId: `g-${keys[3][0]}`, layerRole: 'base', layerOrder: 3, bodyZone: 'upper' },
];

const scenarios = [
  {
    id: '01-4pc-small-vs-large',
    label: '4件基础套：无包 / 小手提 / 超大托特',
    primary: { title: '通勤四件基础', scene: '无包基线', items: [['coat', 'navy'], ['tee', 'cream'], ['pants', 'denim'], ['shoes', 'brown']] },
    backups: [
      { title: '配小手提包', scene: '小包靠边衣摆', items: [['coat', 'navy'], ['tee', 'cream'], ['pants', 'denim'], ['shoes', 'brown'], ['smallTote']] },
      { title: '配超大托特', scene: '大包独立空间', items: [['coat', 'navy'], ['tee', 'cream'], ['pants', 'denim'], ['shoes', 'brown'], ['largeTote']] },
    ],
  },
  {
    id: '02-mini-vs-commuter-backpack',
    label: '同套换包：无包 / 迷你双肩 / 通勤双肩',
    primary: { title: '轻便周末基础', scene: '无包基线', items: [['tee', 'cream'], ['pants', 'denim'], ['shoes', 'brown']] },
    backups: [
      { title: '迷你双肩包', scene: '不触发大包槽', items: [['tee', 'cream'], ['pants', 'denim'], ['shoes', 'brown'], ['miniPack']] },
      { title: '通勤双肩包', scene: '启用独立大包槽', items: [['tee', 'cream'], ['pants', 'denim'], ['shoes', 'brown'], ['commuter']] },
    ],
  },
  {
    id: '03-outdoor-20-vs-30',
    label: '三层户外：无包 / 20L / 30L 登山包',
    primary: { title: '三层户外叠穿', scene: '无包基线', items: [['shell', 'navy'], ['fleece', 'forest'], ['tee', 'cream'], ['pants', 'charcoal'], ['hiking', 'rust']] },
    backups: [
      { title: '20L 登山包', scene: '包高 46–49%', items: [['shell', 'navy'], ['fleece', 'forest'], ['tee', 'cream'], ['pants', 'charcoal'], ['hiking', 'rust'], ['out20']] },
      { title: '30L 登山包', scene: '包高 49–56%', items: [['shell', 'navy'], ['fleece', 'forest'], ['tee', 'cream'], ['pants', 'charcoal'], ['hiking', 'rust'], ['out30']] },
    ],
  },
  {
    id: '04-travel-duffel-vs-vertical',
    label: '旅行包：无包 / 横向驮包 / 竖版旅行箱',
    primary: { title: '周末短途出行', scene: '无包基线', items: [['trench', 'sand'], ['tee', 'cream'], ['pants', 'charcoal'], ['shoes', 'brown']] },
    backups: [
      { title: '横向旅行驮包', scene: '看宽度 30–38%', items: [['trench', 'sand'], ['tee', 'cream'], ['pants', 'charcoal'], ['shoes', 'brown'], ['duffel']] },
      { title: '竖版旅行箱', scene: '看高度 49–60%', items: [['trench', 'sand'], ['tee', 'cream'], ['pants', 'charcoal'], ['shoes', 'brown'], ['suitcase']] },
    ],
  },
  {
    id: '05-four-layer-backpack',
    label: '四层上装：无包 / 20L 大包 / 小斜挎',
    primary: {
      title: '四层山野叠穿', scene: '四层错排肩领清晰',
      items: [['shell', 'navy'], ['coat', 'charcoal'], ['fleece', 'forest'], ['tee', 'cream'], ['pants', 'olive'], ['boots', 'black']],
      layoutMembers: lightLayer([['shell'], ['coat'], ['fleece'], ['tee']]),
    },
    backups: [
      {
        title: '加 20L 登山包', scene: '独立空间不遮衣物',
        items: [['shell', 'navy'], ['coat', 'charcoal'], ['fleece', 'forest'], ['tee', 'cream'], ['pants', 'olive'], ['boots', 'black'], ['out20']],
        layoutMembers: lightLayer([['shell'], ['coat'], ['fleece'], ['tee']]),
      },
      {
        title: '换小斜挎包', scene: '小包配饰式靠边',
        items: [['shell', 'navy'], ['coat', 'charcoal'], ['fleece', 'forest'], ['tee', 'cream'], ['pants', 'olive'], ['boots', 'black'], ['crossbody']],
        layoutMembers: lightLayer([['shell'], ['coat'], ['fleece'], ['tee']]),
      },
    ],
  },
  {
    id: '06-double-lower-and-accessories',
    label: '外裤+打底裤与配饰：无包 / 小包 / 通勤双肩',
    primary: {
      title: '秋冬裤装叠穿', scene: '打底裤右上错位',
      items: [['coat', 'sand'], ['tee', 'cream'], ['pants', 'charcoal'], ['leggings', 'black'], ['boots', 'brown'], ['hat', 'gold'], ['earrings', 'gold'], ['watch', 'gold']],
    },
    backups: [
      {
        title: '加小号斜挎包', scene: '小包靠衣摆',
        items: [['coat', 'sand'], ['tee', 'cream'], ['pants', 'charcoal'], ['leggings', 'black'], ['boots', 'brown'], ['hat', 'gold'], ['earrings', 'gold'], ['watch', 'gold'], ['crossbody']],
      },
      {
        title: '加通勤双肩包', scene: '大包预留中间空间',
        items: [['coat', 'sand'], ['tee', 'cream'], ['pants', 'charcoal'], ['leggings', 'black'], ['boots', 'brown'], ['hat', 'gold'], ['earrings', 'gold'], ['watch', 'gold'], ['commuter']],
      },
    ],
  },
  {
    id: '07-dress-layer-bags',
    label: '连衣裙叠穿：无包 / 小斜挎 / 超大托特',
    primary: {
      title: '连衣裙与风衣叠穿', scene: '裙身完整只出现一次',
      items: [['trench', 'sand'], ['tee', 'wine'], ['dress', 'red'], ['boots', 'black'], ['earrings', 'gold'], ['necklace', 'gold']],
    },
    backups: [
      {
        title: '配小号斜挎包', scene: '小包靠摆',
        items: [['trench', 'sand'], ['tee', 'wine'], ['dress', 'red'], ['boots', 'black'], ['earrings', 'gold'], ['necklace', 'gold'], ['crossbody']],
      },
      {
        title: '配超大托特包', scene: '大包不缩成小手提',
        items: [['trench', 'sand'], ['tee', 'wine'], ['dress', 'red'], ['boots', 'black'], ['earrings', 'gold'], ['necklace', 'gold'], ['largeTote']],
      },
    ],
  },
  {
    id: '08-synthetic-alpha-stress',
    label: '合成极限轮廓（宽袖/长外套/不规则/偏心）：无包 / 20L 大包 / 小斜挎',
    primary: {
      title: '合成极限轮廓叠穿', scene: '宽袖·长外套·不规则·偏心透明留白',
      items: [['stressLong', 'navy'], ['stressOff', 'charcoal'], ['stressIrregular', 'forest'], ['stressTee', 'cream'], ['pants', 'olive'], ['boots', 'black']],
      layoutMembers: lightLayer([['stressLong'], ['stressOff'], ['stressIrregular'], ['stressTee']]),
    },
    backups: [
      {
        title: '极限轮廓 + 20L 登山包', scene: '合成 Alpha 累计遮挡回归',
        items: [['stressLong', 'navy'], ['stressOff', 'charcoal'], ['stressIrregular', 'forest'], ['stressTee', 'cream'], ['pants', 'olive'], ['boots', 'black'], ['out20']],
        layoutMembers: lightLayer([['stressLong'], ['stressOff'], ['stressIrregular'], ['stressTee']]),
      },
      {
        title: '极限轮廓 + 小斜挎包', scene: '小包靠边配饰区',
        items: [['stressLong', 'navy'], ['stressOff', 'charcoal'], ['stressIrregular', 'forest'], ['stressTee', 'cream'], ['pants', 'olive'], ['boots', 'black'], ['crossbody']],
        layoutMembers: lightLayer([['stressLong'], ['stressOff'], ['stressIrregular'], ['stressTee']]),
      },
    ],
  },
];

const datasets = new Map(scenarios.map((def, index) => [index + 1, makeOutfit(def)]));

function responseFor(mode, scenarioIndex, action) {
  const ds = datasets.get(scenarioIndex) ?? datasets.get(1);
  const version = 7;
  switch (action) {
    case 'getConnectionStatus':
      return { mode, connected: true, scopes: ['wardrobe:read', 'wardrobe:write', 'images:read'], syncVersion: version, lastSyncedAt: nowIso };
    case 'getSyncVersion':
      return { syncVersion: version, updatedAt: nowIso };
    case 'getToday':
      return { ...ds.today, syncVersion: version };
    case 'listGarments':
      return { items: ds.garments, nextCursor: null, total: ds.garments.length, stats: { total: ds.garments.length, laundry: 0, repair: 0, archived: 0 }, syncVersion: version };
    case 'getGarment':
      return ds.garments.find((g) => g.id === ds.today.primary.itemIds[0]) ?? ds.garments[0];
    case 'listLocations':
      return { items: [{ id: 'loc-main', name: '主衣橱', sortOrder: 1 }, { id: 'loc-entry', name: '玄关', sortOrder: 2 }], syncVersion: version };
    case 'listOutfits':
      return { items: [], syncVersion: version };
    case 'listPlans':
      return { month: today.slice(0, 7), items: [ds.today.primary, ...ds.today.backups], syncVersion: version };
    case 'listPackingLists':
      return { items: [], syncVersion: version };
    case 'listWishlist':
      return { items: [], total: 0, syncVersion: version };
    default:
      return { items: [], syncVersion: version };
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2', '.ico': 'image/x-icon',
};

// ---- CLI, paths, redaction and isolated loopback serving ----

function toPosix(p) { return p.replace(/\\/g, '/'); }
function relToRoot(p) { return toPosix(relative(root, p)); }
const redactions = [[root, '<root>']];
function redact(value) {
  let text = String(value ?? '');
  for (const [needle, replacement] of redactions) {
    if (needle) text = text.split(needle).join(replacement);
  }
  text = text.replace(/data:[a-z0-9.+-]+\/[a-z0-9.+-]+[^\s"'<>]*/gi, '<data-url>');
  text = text.replace(/\b(?:https?|file|blob):\/\/[^\s"'<>]+/gi, '<url>');
  text = text.replace(/\b(?:https?|file|blob):[^\s"'<>]+/gi, '<url>');
  text = text.replace(/\b(?:127\.0\.0\.1|localhost|\[::1\]):\d+\b/gi, '<loopback>');
  text = text.replace(/(^|[\s"'=(])(?:[A-Za-z]:)?[\\/][^\s"'<>:;,)]+(?:[\\/][^\s"'<>:;,)]+)+/g, '$1<path>');
  text = text.replace(/(^|[\s"'=(])[A-Za-z]:\\[^\s"'<>:;,)]+/g, '$1<path>');
  return text;
}

function parseMode(argv) {
  let mode = 'both';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg.startsWith('--mode=')) mode = arg.slice('--mode='.length);
    else if (arg === '--mode') { i += 1; mode = argv[i]; }
    else throw new Error('Unknown argument. Usage: --mode=muse|dot|both');
  }
  if (mode !== 'both' && !Object.prototype.hasOwnProperty.call(ACTION_PATHS, mode)) {
    throw new Error('Invalid --mode. Usage: --mode=muse|dot|both');
  }
  return mode;
}

function assertDist(mode) {
  const dir = join(root, 'apps/agent-wardrobe/dist', mode);
  if (!existsSync(dir) || !statSync(dir).isDirectory() || !existsSync(join(dir, 'index.html'))) {
    throw new Error(`Build dist/${mode} first: npm --prefix apps/agent-wardrobe run build:${mode}`);
  }
  return dir;
}

function createRunDir() {
  mkdirSync(artifactsRoot, { recursive: true });
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const stamp = new Date().toISOString().replace(/[^0-9]/g, '');
    const candidate = join(artifactsRoot, `collage-visual-${stamp}-${randomBytes(4).toString('hex')}`);
    try {
      mkdirSync(candidate);
      return candidate;
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
    }
  }
  throw new Error('Unable to allocate a fresh artifact directory');
}

function resolveStatic(distDir, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { return null; }
  if (!rel || rel === '/') rel = '/index.html';
  if (rel.includes('\0') || rel.includes('\\')) return null;
  const file = resolve(distDir, `.${rel.startsWith('/') ? rel : `/${rel}`}`);
  const relToDist = relative(distDir, file);
  if (!relToDist || relToDist.startsWith('..') || isAbsolute(relToDist)) return null;
  try { return statSync(file).isFile() ? file : null; } catch { return null; }
}

function startStaticServer(distDir) {
  return new Promise((resolveReady, rejectReady) => {
    const server = createServer((req, res) => {
      const method = req.method ?? 'GET';
      res.setHeader('cache-control', 'no-store');
      if (method !== 'GET' && method !== 'HEAD') {
        res.writeHead(405, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('method not allowed');
        return;
      }
      let pathname = '/';
      try { pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname; } catch {
        res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('bad request');
        return;
      }
      const file = resolveStatic(distDir, pathname);
      if (!file) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      let body;
      try { body = readFileSync(file); } catch {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        res.end('not found');
        return;
      }
      res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'content-length': body.length });
      res.end(method === 'HEAD' ? undefined : body);
    });
    server.once('error', rejectReady);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', rejectReady);
      resolveReady(server);
    });
  });
}

const resources = { browser: null, server: null };
let closeInFlight = null;
function closeResources() {
  if (closeInFlight) return closeInFlight;
  const browser = resources.browser;
  const server = resources.server;
  resources.browser = null;
  resources.server = null;
  closeInFlight = (async () => {
    if (browser) { try { await browser.close(); } catch { /* already closed */ } }
    if (server) {
      await new Promise((done) => {
        let settled = false;
        let timer = null;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          done();
        };
        try { server.close(finish); } catch { finish(); }
        server.closeAllConnections?.();
        if (!settled) timer = setTimeout(finish, 2000);
      });
    }
  })().finally(() => { closeInFlight = null; });
  return closeInFlight;
}

let handlingSignal = false;
async function onSignal(signal) {
  if (handlingSignal) return;
  handlingSignal = true;
  await closeResources().catch(() => {});
  process.exit(signal === 'SIGINT' ? 130 : 143);
}
process.once('SIGINT', () => { void onSignal('SIGINT'); });
process.once('SIGTERM', () => { void onSignal('SIGTERM'); });

const MATRIX_SPECS = [
  { width: 320, height: 900, scheme: 'light' },
  { width: 320, height: 900, scheme: 'dark' },
  { width: 360, height: 900, scheme: 'light' },
  { width: 360, height: 900, scheme: 'dark' },
  { width: 390, height: 900, scheme: 'light' },
  { width: 390, height: 900, scheme: 'dark' },
  { width: 382, height: 900, scheme: 'light', note: 'two-column backup card ~154px' },
  { width: 382, height: 900, scheme: 'dark', note: 'two-column backup card ~154px' },
  { width: 1280, height: 900, scheme: 'light' },
  { width: 1280, height: 900, scheme: 'dark' },
];

async function installRoute(context, { mode, scenarioIndex, baseUrl, distDir, api, onViolation }) {
  const expectedPath = ACTION_PATHS[mode];
  const violation = (value) => {
    api.violations.push(value);
    onViolation?.(value);
  };
  await context.route('**/*', async (route) => {
    const request = route.request();
    let url;
    try { url = new URL(request.url()); } catch {
      violation({ code: 'invalid-request-url' });
      await route.abort('blockedbyclient').catch(() => {});
      return;
    }
    if (url.origin !== baseUrl) {
      violation({ code: 'blocked-external-origin', protocol: url.protocol, resourceType: request.resourceType() });
      await route.abort('blockedbyclient').catch(() => {});
      return;
    }
    const method = request.method();
    if (method === 'POST') {
      api.observed.push(url.pathname);
      if (url.pathname !== expectedPath) {
        violation({ code: 'wrong-action-path', path: url.pathname, expected: expectedPath });
        await route.fulfill({ status: 404, contentType: 'application/json; charset=utf-8', body: JSON.stringify({ error: 'unexpected action path' }) }).catch(() => {});
        return;
      }
      let payload = {};
      try { payload = JSON.parse(request.postData() ?? '{}'); } catch { payload = {}; }
      const action = typeof payload?.action === 'string' ? payload.action : '';
      const actionKey = action || '(missing)';
      api.actions[actionKey] = (api.actions[actionKey] ?? 0) + 1;
      const data = responseFor(mode, scenarioIndex, action);
      if (action === 'getConnectionStatus') api.connectionModes.push(data.mode);
      await route.fulfill({
        status: 200,
        contentType: 'application/json; charset=utf-8',
        headers: { 'cache-control': 'no-store' },
        body: JSON.stringify({ data }),
      }).catch(() => {});
      return;
    }
    if (method === 'GET' || method === 'HEAD') {
      if (resolveStatic(distDir, url.pathname)) {
        await route.continue().catch(() => {});
        return;
      }
      if (url.pathname === '/favicon.ico') {
        api.ignored.push('/favicon.ico');
        await route.fulfill({ status: 204, body: '' }).catch(() => {});
        return;
      }
      violation({ code: 'blocked-unknown-static', path: url.pathname, resourceType: request.resourceType() });
      await route.fulfill({ status: 404, contentType: 'text/plain; charset=utf-8', body: 'not found' }).catch(() => {});
      return;
    }
    violation({ code: 'blocked-method', method, path: url.pathname });
    await route.abort('blockedbyclient').catch(() => {});
  });
}

async function settle(page, expectedBackups) {
  await page.waitForFunction((expected) => {
    const stage = document.querySelector('.today-main-stage');
    if (!stage || stage.querySelector('.skeleton')) return false;
    const mainWrap = stage.querySelector('.outfit-collage-joint[data-state]');
    const cards = Array.from(document.querySelectorAll('.today-backup-card'));
    if (!mainWrap || cards.length !== expected) return false;
    const wraps = [mainWrap, ...cards.map((card) => card.querySelector('.outfit-collage-joint[data-state]'))];
    if (wraps.some((wrap) => !wrap)) return false;
    return wraps.every((wrap) => wrap.dataset.state && wrap.dataset.state !== 'pending');
  }, expectedBackups, { timeout: 12000 });
  await page.waitForFunction(
    () => Array.from(document.querySelectorAll('.outfit-collage img')).every((img) => img.complete),
    null,
    { timeout: 10000 },
  );
  await page.evaluate(async () => {
    await document.fonts.ready;
    const imgs = Array.from(document.querySelectorAll('.outfit-collage img'));
    await Promise.all(imgs.map((img) => (typeof img.decode === 'function' ? img.decode().catch(() => undefined) : Promise.resolve())));
    const fingerprint = () => Array.from(document.querySelectorAll('.outfit-collage')).map((board) => {
      const r = board.getBoundingClientRect();
      const items = board.querySelectorAll(':scope > .outfit-collage__item').length;
      const imagesReady = Array.from(board.querySelectorAll('img')).every((img) => img.complete);
      return [board.dataset.state ?? '', board.dataset.topology ?? '', board.dataset.scale ?? '', Math.round(r.width * 10), Math.round(r.height * 10), items, imagesReady ? 1 : 0].join('|');
    }).join(';');
    let previous = '';
    for (let pass = 0; pass < 8; pass += 1) {
      // Two animation frames per pass; stop once two consecutive passes agree.
      await new Promise((resolveFrame) => requestAnimationFrame(() => requestAnimationFrame(resolveFrame)));
      const current = fingerprint();
      if (current && current === previous) break;
      previous = current;
    }
  });
}

async function metrics(page) {
  return page.evaluate(() => {
    const rect = (el) => { const r = el.getBoundingClientRect(); return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) }; };
    const cards = Array.from(document.querySelectorAll('.today-backup-card'));
    const boards = Array.from(document.querySelectorAll('.outfit-collage'));
    const grid = document.querySelector('.today-backup-grid');
    const columns = grid
      ? getComputedStyle(grid).gridTemplateColumns.split(/\s+/).filter((value) => value && value !== 'none').length
      : 0;
    const mainBoard = document.querySelector('.today-main-stage .outfit-collage');
    const mainItems = mainBoard ? Array.from(mainBoard.querySelectorAll(':scope > .outfit-collage__item')).map((el) => ({
      index: el.dataset.collageIndex !== undefined && Number.isInteger(Number(el.dataset.collageIndex))
        ? Number(el.dataset.collageIndex)
        : null,
      role: el.dataset.role ?? null,
      ...rect(el),
    })) : [];
    return {
      viewport: { w: window.innerWidth, h: window.innerHeight },
      documentScrollWidth: document.documentElement.scrollWidth,
      hasHorizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      backupCardCount: cards.length,
      backupCardRects: cards.map(rect),
      backupGridColumns: columns,
      backupCollageWidths: cards.map((card) => {
        const c = card.querySelector('.outfit-collage');
        return c ? +c.getBoundingClientRect().width.toFixed(1) : null;
      }),
      boardRects: boards.map((board) => {
        const r = board.getBoundingClientRect();
        const card = board.closest('.today-backup-card');
        return {
          kind: board.closest('.today-main-stage') ? 'main' : card ? 'backup' : 'other',
          backupIndex: card ? cards.indexOf(card) : -1,
          w: +r.width.toFixed(1),
          h: +r.height.toFixed(1),
          aspect: r.height > 0 ? +(r.width / r.height).toFixed(4) : null,
        };
      }),
      mainItems,
    };
  });
}

/**
 * Independent actual-page alpha visibility audit:
 * - reads real decoded pixels from each rendered <img> (alpha > 8 drives
 *   clipping/bounds, alpha >= 80 drives occlusion and visibility)
 * - maps every item's final frame through computed object-fit: contain and the
 *   CSS affine transform (rotation/scale/translate + transform-origin)
 * - counts each item's opaque pixels covered by the OR-union of every front
 *   layer (higher z-index; DOM paint order breaks ties), plus foreground pixels
 *   actually clipped by the board's overflow + rounded-corner clip window
 * - denominators always use ALL foreground pixels of each item, never only
 *   pixels already inside the board.
 */
async function alphaVisibility(page) {
  return page.evaluate(() => {
    const mainRoles = new Set(['outer', 'top', 'one_piece', 'bottom', 'shoes']);
    const parseAffine = (transform) => {
      if (!transform || transform === 'none') return [1, 0, 0, 1, 0, 0];
      const match = transform.match(/matrix(?:3d)?\(([^)]+)\)/);
      if (!match) return [1, 0, 0, 1, 0, 0];
      const numbers = match[1].split(',').map((v) => Number(v.trim()));
      if (transform.startsWith('matrix3d')) return [numbers[0], numbers[1], numbers[4], numbers[5], numbers[12], numbers[13]];
      return [numbers[0], numbers[1], numbers[2], numbers[3], numbers[4], numbers[5]];
    };
    const cache = globalThis.__collageAlphaAuditCache || (globalThis.__collageAlphaAuditCache = new Map());
    const loadAlpha = (img) => {
      const key = `${img.currentSrc || img.src}|${img.naturalWidth}x${img.naturalHeight}`;
      if (cache.has(key)) return cache.get(key);
      try {
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0);
        const rgba = ctx.getImageData(0, 0, w, h).data;
        const alpha = new Uint8Array(w * h);
        const maskSize = 40;
        const mask = new Uint8Array(maskSize * maskSize);
        for (let y = 0, i = 0; y < h; y += 1) {
          const gy = Math.min(maskSize - 1, Math.floor(((y + 0.5) / h) * maskSize));
          for (let x = 0; x < w; x += 1, i += 1) {
            const av = rgba[i * 4 + 3];
            alpha[i] = av;
            if (av >= 80) {
              const gx = Math.min(maskSize - 1, Math.floor(((x + 0.5) / w) * maskSize));
              mask[gy * maskSize + gx] = 1;
            }
          }
        }
        const maskUs = [];
        const maskVs = [];
        const boundaryUs = [];
        const boundaryVs = [];
        const occupied = (gx, gy) => gx >= 0 && gy >= 0 && gx < maskSize && gy < maskSize && mask[gy * maskSize + gx] > 0;
        for (let gy = 0; gy < maskSize; gy += 1) {
          for (let gx = 0; gx < maskSize; gx += 1) {
            if (!mask[gy * maskSize + gx]) continue;
            const u = (gx + 0.5) / maskSize;
            const v = (gy + 0.5) / maskSize;
            maskUs.push(u);
            maskVs.push(v);
            if (!(occupied(gx - 1, gy) && occupied(gx + 1, gy) && occupied(gx, gy - 1) && occupied(gx, gy + 1))) {
              boundaryUs.push(u);
              boundaryVs.push(v);
            }
          }
        }
        const boundaryStride = Math.max(1, Math.ceil(boundaryUs.length / 48));
        const sampledBoundaryUs = [];
        const sampledBoundaryVs = [];
        for (let i = 0; i < boundaryUs.length; i += boundaryStride) {
          sampledBoundaryUs.push(boundaryUs[i]);
          sampledBoundaryVs.push(boundaryVs[i]);
        }
        const entry = {
          w, h, alpha,
          maskSize, mask,
          maskUs, maskVs, maskTotal: maskUs.length,
          boundaryUs: sampledBoundaryUs, boundaryVs: sampledBoundaryVs,
        };
        cache.set(key, entry);
        return entry;
      } catch {
        return null;
      }
    };
    const parseLength = (raw, basis) => {
      const text = String(raw ?? '').trim();
      const n = Number.parseFloat(text);
      if (!Number.isFinite(n)) return NaN;
      return text.endsWith('%') ? (n / 100) * basis : n;
    };
    const resolveBoxPx = (inline, computed, basis) => {
      const c = String(computed ?? '').trim();
      if (c.endsWith('px')) return Number.parseFloat(c);
      const i = String(inline ?? '').trim();
      if (i.endsWith('%') || i.endsWith('px')) return parseLength(i, basis);
      const n = Number.parseFloat(c);
      return Number.isFinite(n) ? n : NaN;
    };
    const measureBoard = (board, kind, backupIndex, wrapperState) => {
      const boardRect = board.getBoundingClientRect();
      const bw = boardRect.width;
      const bh = boardRect.height;
      const boardStyle = getComputedStyle(board);
      const topology = board.dataset.topology ?? null;
      const scaleRaw = board.dataset.scale ?? null;
      const scale = scaleRaw !== null && scaleRaw !== '' && Number.isFinite(Number(scaleRaw)) ? Number(scaleRaw) : null;
      const base = {
        kind, backupIndex, wrapperState,
        dataState: board.dataset.state ?? null,
        topology, scale, scaleRaw,
        boardPx: { w: +bw.toFixed(2), h: +bh.toFixed(2) },
        aspect: bh > 0 ? +(bw / bh).toFixed(4) : null,
        boardProblems: [],
      };
      const emptyComposition = { gaps: {}, upperOverlaps: [], lowerOverlaps: [], sizes: [] };
      if (!(bw > 0) || !(bh > 0)) {
        return {
          ...base,
          boardError: 'zero-size',
          items: [],
          composition: emptyComposition,
          empty: true,
          layerCount: 0,
          worstMain: 1,
          worstBag: 1,
          worstAccessory: 1,
          minAll: 1,
          clippedTotal: 0,
          clippedOpaqueTotal: 0,
        };
      }
      const clips = boardStyle.overflowX !== 'visible' && boardStyle.overflowY !== 'visible';
      if (!clips) base.boardProblems.push('overflow-not-clipped');
      let tl = Math.max(0, parseLength(boardStyle.borderTopLeftRadius, bw) || 0);
      let tr = Math.max(0, parseLength(boardStyle.borderTopRightRadius, bw) || 0);
      let br = Math.max(0, parseLength(boardStyle.borderBottomRightRadius, bw) || 0);
      let bl = Math.max(0, parseLength(boardStyle.borderBottomLeftRadius, bw) || 0);
      const rf = Math.min(
        1,
        tl + tr > 0 ? bw / (tl + tr) : 1,
        bl + br > 0 ? bw / (bl + br) : 1,
        tl + bl > 0 ? bh / (tl + bl) : 1,
        tr + br > 0 ? bh / (tr + br) : 1,
      );
      [tl, tr, br, bl] = [tl * rf, tr * rf, br * rf, bl * rf];
      const insideBoard = (x, y) => {
        if (x < -1e-4 || x > bw + 1e-4 || y < -1e-4 || y > bh + 1e-4) return false;
        if (!clips) return true;
        const px = Math.min(bw, Math.max(0, x));
        const py = Math.min(bh, Math.max(0, y));
        if (tl > 0 && px < tl && py < tl) return (tl - px) ** 2 + (tl - py) ** 2 <= tl * tl + 1e-3;
        if (tr > 0 && px > bw - tr && py < tr) return (px - (bw - tr)) ** 2 + (py - tr) ** 2 <= tr * tr + 1e-3;
        if (br > 0 && px > bw - br && py > bh - br) return (px - (bw - br)) ** 2 + (py - (bh - br)) ** 2 <= br * br + 1e-3;
        if (bl > 0 && px < bl && py > bh - bl) return (px - bl) ** 2 + (py - (bh - bl)) ** 2 <= bl * bl + 1e-3;
        return true;
      };
      const els = Array.from(board.querySelectorAll(':scope > .outfit-collage__item'));
      const records = [];
      const layers = [];
      for (let order = 0; order < els.length; order += 1) {
        const el = els[order];
        const img = el.querySelector('img.outfit-collage__image');
        const indexRaw = el.dataset.collageIndex;
        const indexNum = indexRaw === undefined || indexRaw === '' ? NaN : Number(indexRaw);
        const elStyle = getComputedStyle(el);
        const rec = {
          index: Number.isInteger(indexNum) ? indexNum : null,
          indexRaw: indexRaw ?? null,
          role: el.dataset.role ?? null,
          dataZ: el.dataset.z ?? null,
          name: (el.getAttribute('aria-label') || img?.alt || '').replace(/^(?:选择|查看或更换)\s*/, ''),
          z: Number.parseInt(elStyle.zIndex || '0', 10) || 0,
          order,
          problems: [],
        };
        records.push(rec);
        if (!img) { rec.problems.push('missing-image'); continue; }
        if (!img.complete) { rec.problems.push('image-not-loaded'); continue; }
        if (!(img.naturalWidth > 0) || !(img.naturalHeight > 0)) { rec.problems.push('image-load-failed'); continue; }
        const alpha = loadAlpha(img);
        if (!alpha) { rec.problems.push('alpha-read-failed'); continue; }
        const fx = resolveBoxPx(el.style.left, elStyle.left, bw);
        const fy = resolveBoxPx(el.style.top, elStyle.top, bh);
        const fw = resolveBoxPx(el.style.width, elStyle.width, bw);
        const fh = resolveBoxPx(el.style.height, elStyle.height, bh);
        if (![fx, fy, fw, fh].every(Number.isFinite) || !(fw > 0) || !(fh > 0)) { rec.problems.push('invalid-frame'); continue; }
        const imgStyle = getComputedStyle(img);
        const fit = imgStyle.objectFit || 'contain';
        if (fit !== 'contain') rec.problems.push(`object-fit:${fit}`);
        const position = (imgStyle.objectPosition || '50% 50%').replace(/\s+/g, ' ').trim();
        if (!['50% 50%', 'center', 'center center'].includes(position)) rec.problems.push('object-position');
        const imgW = Number.parseFloat(imgStyle.width);
        const imgH = Number.parseFloat(imgStyle.height);
        if (!(Number.isFinite(imgW) && Number.isFinite(imgH) && Math.abs(imgW - fw) <= 0.5 && Math.abs(imgH - fh) <= 0.5)) {
          rec.problems.push('img-box-mismatch');
        }
        let dw;
        let dh;
        if (fit === 'fill') { dw = fw; dh = fh; }
        else if (fit === 'cover') { const s = Math.max(fw / alpha.w, fh / alpha.h); dw = alpha.w * s; dh = alpha.h * s; }
        else if (fit === 'none') { dw = alpha.w; dh = alpha.h; }
        else if (fit === 'scale-down') { const s = Math.min(1, fw / alpha.w, fh / alpha.h); dw = alpha.w * s; dh = alpha.h * s; }
        else { const s = Math.min(fw / alpha.w, fh / alpha.h); dw = alpha.w * s; dh = alpha.h * s; }
        if (!(dw > 0) || !(dh > 0)) { rec.problems.push('invalid-contain-size'); continue; }
        const [a, b, c, d, e, f] = parseAffine(elStyle.transform);
        const originParts = String(elStyle.transformOrigin || '').split(/\s+/);
        const parsedOx = parseLength(originParts[0], fw);
        const parsedOy = parseLength(originParts[1], fh);
        const ox = Number.isFinite(parsedOx) ? parsedOx : fw / 2;
        const oy = Number.isFinite(parsedOy) ? parsedOy : fh / 2;
        // Full CSS affine transform around transform-origin, mapping the
        // contained image rectangle (centered in the item box) to board space.
        const x0 = fx + ox + a * (fw / 2 - ox) + c * (fh / 2 - oy) + e;
        const y0 = fy + oy + b * (fw / 2 - ox) + d * (fh / 2 - oy) + f;
        const mapUnit = (u, v) => {
          const lx = (u - 0.5) * dw;
          const ly = (v - 0.5) * dh;
          return [x0 + a * lx + c * ly, y0 + b * lx + d * ly];
        };
        const boundary = new Float32Array(alpha.boundaryUs.length * 2);
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (let k = 0; k < alpha.boundaryUs.length; k += 1) {
          const [bx, by] = mapUnit(alpha.boundaryUs[k], alpha.boundaryVs[k]);
          boundary[k * 2] = bx;
          boundary[k * 2 + 1] = by;
          if (bx < minX) minX = bx;
          if (bx > maxX) maxX = bx;
          if (by < minY) minY = by;
          if (by > maxY) maxY = by;
        }
        const cellAreaPx = (dw / alpha.maskSize) * (dh / alpha.maskSize);
        const silAreaPx = alpha.maskTotal * cellAreaPx;
        const halfW = (Math.abs(a) * dw + Math.abs(c) * dh) / 2;
        const halfH = (Math.abs(b) * dw + Math.abs(d) * dh) / 2;
        const layer = {
          index: rec.index,
          role: rec.role ?? '',
          name: rec.name,
          z: rec.z,
          order,
          frameW: (fw / bw) * 100,
          frameH: (fh / bh) * 100,
          cx: x0,
          cy: y0,
          a, b, c, d, dw, dh, alpha,
          mapUnit, boundary, minX, minY, maxX, maxY,
          silAreaPx,
          linearPx: Math.sqrt(Math.max(0, silAreaPx)),
          boxMinX: x0 - halfW,
          boxMaxX: x0 + halfW,
          boxMinY: y0 - halfH,
          boxMaxY: y0 + halfH,
        };
        rec.layer = layer;
        layers.push(layer);
      }
      // Exact per-pixel audit: alpha > 8 drives real clipping; alpha >= 80
      // drives occlusion/visibility. Denominators include every foreground
      // pixel of the item, including pixels mapped outside the board.
      for (const layer of layers) {
        const { a, b, c, d, dw, dh, cx, cy, alpha } = layer;
        const aw = alpha.w;
        const ah = alpha.h;
        const alphaData = alpha.alpha;
        const fronts = [];
        for (const front of layers) {
          if (!(front.z > layer.z || (front.z === layer.z && front.order > layer.order))) continue;
          const det = front.a * front.d - front.b * front.c || 1;
          fronts.push({
            ia: front.d / det, ib: -front.c / det, ic: -front.b / det, id: front.a / det,
            cx: front.cx, cy: front.cy, dw: front.dw, dh: front.dh,
            w: front.alpha.w, h: front.alpha.h, data: front.alpha.alpha,
            minX: front.boxMinX, maxX: front.boxMaxX, minY: front.boxMinY, maxY: front.boxMaxY,
          });
        }
        const stepX = dw / aw;
        const stepY = dh / ah;
        const halfAw = aw / 2;
        const halfAh = ah / 2;
        let total = 0;
        let visible = 0;
        let occluded = 0;
        let clippedAny = 0;
        let clippedOpaque = 0;
        for (let py = 0; py < ah; py += 1) {
          const ly = (py + 0.5 - halfAh) * stepY;
          const rowBaseX = cx + c * ly;
          const rowBaseY = cy + d * ly;
          const rowOffset = py * aw;
          for (let px = 0; px < aw; px += 1) {
            const av = alphaData[rowOffset + px];
            if (av <= 8) continue;
            const lx = (px + 0.5 - halfAw) * stepX;
            const bx = rowBaseX + a * lx;
            const by = rowBaseY + b * lx;
            const inside = insideBoard(bx, by);
            if (av < 80) {
              if (!inside) clippedAny += 1;
              continue;
            }
            total += 1;
            if (!inside) {
              clippedOpaque += 1;
              clippedAny += 1;
              continue;
            }
            let covered = false;
            for (let fi = 0; fi < fronts.length; fi += 1) {
              const front = fronts[fi];
              if (bx < front.minX || bx > front.maxX || by < front.minY || by > front.maxY) continue;
              const dx = bx - front.cx;
              const dy = by - front.cy;
              const fu = 0.5 + (front.ia * dx + front.ib * dy) / front.dw;
              const fv = 0.5 + (front.ic * dx + front.id * dy) / front.dh;
              if (fu < 0 || fu >= 1 || fv < 0 || fv >= 1) continue;
              const ix = Math.min(front.w - 1, Math.max(0, Math.floor(fu * front.w)));
              const iy = Math.min(front.h - 1, Math.max(0, Math.floor(fv * front.h)));
              if (front.data[iy * front.w + ix] >= 80) { covered = true; break; }
            }
            if (covered) occluded += 1;
            else visible += 1;
          }
        }
        const readable = total > 0;
        if (!readable) layer.record.problems.push('no-readable-pixels');
        layer.metrics = {
          visibility: total ? visible / total : 0,
          visibleSamples: visible,
          totalSamples: total,
          occludedSamples: occluded,
          clippedSamples: clippedAny,
          clippedOpaque,
          readable,
        };
      }
      const items = records.map((rec) => {
        const baseItem = {
          index: rec.index,
          indexRaw: rec.indexRaw,
          role: rec.role,
          dataZ: rec.dataZ,
          name: rec.name,
          z: rec.z,
          order: rec.order,
          problems: rec.problems,
        };
        if (!rec.layer) {
          return {
            ...baseItem,
            visibility: 0,
            visibleSamples: 0,
            totalSamples: 0,
            occludedSamples: 0,
            clippedSamples: 0,
            clippedOpaque: 0,
            readable: false,
          };
        }
        return {
          ...baseItem,
          ...rec.layer.metrics,
          frameWidthPct: +rec.layer.frameW.toFixed(1),
          frameHeightPct: +rec.layer.frameH.toFixed(1),
        };
      });
      // ---- Page-level composition metrics: real silhouette overlap/gaps/sizes ----
      const overlapCache = new Map();
      const maskOccupied = (layer, bx, by) => {
        const det = layer.a * layer.d - layer.b * layer.c || 1;
        const dx = bx - layer.cx;
        const dy = by - layer.cy;
        const lx = (layer.d * dx - layer.c * dy) / det;
        const ly = (-layer.b * dx + layer.a * dy) / det;
        const u = 0.5 + lx / layer.dw;
        const v = 0.5 + ly / layer.dh;
        if (u < 0 || u >= 1 || v < 0 || v >= 1) return false;
        const n = layer.alpha.maskSize;
        const gx = Math.min(n - 1, Math.max(0, Math.floor(u * n)));
        const gy = Math.min(n - 1, Math.max(0, Math.floor(v * n)));
        return layer.alpha.mask[gy * n + gx] > 0;
      };
      const pairOverlap = (la, lb) => {
        const [small, large] = la.silAreaPx <= lb.silAreaPx ? [la, lb] : [lb, la];
        const key = `${small.order}:${large.order}`;
        if (overlapCache.has(key)) return overlapCache.get(key);
        let hits = 0;
        const total = small.alpha.maskTotal;
        for (let i = 0; i < total; i += 1) {
          const [bx, by] = small.mapUnit(small.alpha.maskUs[i], small.alpha.maskVs[i]);
          if (maskOccupied(large, bx, by)) hits += 1;
        }
        const value = total ? hits / total : 0;
        overlapCache.set(key, value);
        return value;
      };
      const layerAabbGap = (la, lb) => {
        const dx = Math.max(0, la.minX - lb.maxX, lb.minX - la.maxX);
        const dy = Math.max(0, la.minY - lb.maxY, lb.minY - la.maxY);
        return Math.hypot(dx, dy);
      };
      const layerBoundaryGap = (la, lb) => {
        let best = Infinity;
        const na = la.alpha.boundaryUs.length;
        const nb = lb.alpha.boundaryUs.length;
        for (let i = 0; i < na; i += 1) {
          const ax = la.boundary[i * 2];
          const ay = la.boundary[i * 2 + 1];
          for (let j = 0; j < nb; j += 1) {
            const dx = ax - lb.boundary[j * 2];
            const dy = ay - lb.boundary[j * 2 + 1];
            const d = dx * dx + dy * dy;
            if (d < best) best = d;
          }
        }
        return Number.isFinite(best) ? Math.sqrt(best) : layerAabbGap(la, lb);
      };
      const groupGap = (groupA, groupB) => {
        if (!groupA.length || !groupB.length) return null;
        const pairs = [];
        for (const a of groupA) {
          for (const b of groupB) {
            if (a.order === b.order) continue;
            pairs.push({ a, b, boxGap: layerAabbGap(a, b) });
          }
        }
        if (!pairs.length) return null;
        pairs.sort((p, q) => p.boxGap - q.boxGap);
        let bestGap = Infinity;
        let overlap = 0;
        for (const pair of pairs) {
          if (pair.boxGap >= bestGap) break;
          let gap;
          if (pair.boxGap === 0) {
            const ov = pairOverlap(pair.a, pair.b);
            overlap = Math.max(overlap, ov);
            gap = ov > 0 ? 0 : layerBoundaryGap(pair.a, pair.b);
          } else if (pair.boxGap <= bw * 0.12) {
            gap = layerBoundaryGap(pair.a, pair.b);
          } else {
            gap = pair.boxGap;
          }
          if (gap < bestGap) bestGap = gap;
        }
        if (!Number.isFinite(bestGap)) return null;
        return {
          gapWidthPct: +((bestGap / bw) * 100).toFixed(2),
          gapRefPx: +((bestGap / bw) * 384).toFixed(1),
          overlap: +overlap.toFixed(3),
        };
      };
      const uppersPage = layers.filter((l) => l.role === 'outer' || l.role === 'top').sort((x, y) => x.z - y.z);
      const lowersPage = layers.filter((l) => l.role === 'bottom');
      const dressesPage = layers.filter((l) => l.role === 'one_piece');
      const bagsPage = layers.filter((l) => l.role === 'bag');
      const shoesPage = layers.filter((l) => l.role === 'shoes');
      const upperOverlapsPage = [];
      for (let i = 0; i < uppersPage.length; i += 1) {
        for (let j = i + 1; j < uppersPage.length; j += 1) {
          upperOverlapsPage.push(+pairOverlap(uppersPage[i], uppersPage[j]).toFixed(3));
        }
      }
      const lowerOverlapsPage = [];
      for (let i = 0; i < lowersPage.length; i += 1) {
        for (let j = i + 1; j < lowersPage.length; j += 1) {
          lowerOverlapsPage.push(+pairOverlap(lowersPage[i], lowersPage[j]).toFixed(3));
        }
      }
      const gaps = {};
      const upperLowerGap = groupGap(uppersPage, lowersPage);
      if (upperLowerGap) gaps.upperLower = upperLowerGap;
      const upperDressGap = groupGap(uppersPage, dressesPage);
      if (upperDressGap) gaps.upperDress = upperDressGap;
      if (lowersPage.length && dressesPage.length) {
        const gap = groupGap(dressesPage, lowersPage);
        if (gap) gaps.dressLower = gap;
      }
      gaps.bags = bagsPage.map((bag) => ({
        index: bag.index,
        name: bag.name,
        upper: groupGap([bag], uppersPage),
        lower: groupGap([bag], lowersPage),
        dress: groupGap([bag], dressesPage),
        nearestMain: groupGap([bag], [...uppersPage, ...lowersPage, ...dressesPage]),
      }));
      if (shoesPage.length) {
        const ref = lowersPage.length ? lowersPage : dressesPage.length ? dressesPage : uppersPage;
        const gap = groupGap(shoesPage, ref);
        if (gap) gaps.shoes = gap;
      }
      const sizeMetrics = layers.map((layer) => ({
        index: layer.index,
        role: layer.role,
        name: layer.name,
        z: layer.z,
        frameWidthPct: +layer.frameW.toFixed(1),
        frameHeightPct: +layer.frameH.toFixed(1),
        silhouetteWidthPct: +(((layer.maxX - layer.minX) / bw) * 100).toFixed(1),
        silhouetteHeightPct: +(((layer.maxY - layer.minY) / bh) * 100).toFixed(1),
        linearSizePct: +((layer.linearPx / Math.sqrt(bw * bh)) * 100).toFixed(1),
      }));
      const composition = {
        gaps,
        upperOverlaps: upperOverlapsPage,
        lowerOverlaps: lowerOverlapsPage,
        sizes: sizeMetrics,
      };
      const mains = items.filter((item) => mainRoles.has(item.role));
      const bags = items.filter((item) => item.role === 'bag');
      const accessories = items.filter((item) => item.role && !mainRoles.has(item.role) && item.role !== 'bag');
      return {
        ...base,
        boardError: null,
        items,
        composition,
        empty: items.length === 0,
        layerCount: layers.length,
        worstMain: mains.length ? Math.min(...mains.map((i) => i.visibility)) : 1,
        worstBag: bags.length ? Math.min(...bags.map((i) => i.visibility)) : 1,
        worstAccessory: accessories.length ? Math.min(...accessories.map((i) => i.visibility)) : 1,
        minAll: items.length ? Math.min(...items.map((i) => i.visibility)) : 1,
        clippedTotal: items.reduce((sum, item) => sum + item.clippedSamples, 0),
        clippedOpaqueTotal: items.reduce((sum, item) => sum + item.clippedOpaque, 0),
      };
    };
    const cards = Array.from(document.querySelectorAll('.today-backup-card'));
    return Array.from(document.querySelectorAll('.outfit-collage')).map((board) => {
      const mainHost = board.closest('.today-main-stage');
      const card = board.closest('.today-backup-card');
      const kind = mainHost ? 'main' : card ? 'backup' : 'other';
      const wrapper = board.closest('.outfit-collage-joint');
      return measureBoard(board, kind, card ? cards.indexOf(card) : -1, wrapper?.dataset.state ?? null);
    });
  });
}

function emptyMetrics(viewport) {
  return {
    viewport: { w: viewport.width, h: viewport.height },
    documentScrollWidth: 0,
    hasHorizontalOverflow: false,
    backupCardCount: 0,
    backupCardRects: [],
    backupGridColumns: 0,
    backupCollageWidths: [],
    boardRects: [],
    mainItems: [],
  };
}

function fail(manifest, entry, code, extra = {}) {
  manifest.failures.push({ capture: entry.id, code, ...extra });
}

function stripLabel(name) {
  return String(name ?? '').replace(/^(?:选择|查看或更换)\s*/, '');
}

function auditEntry(manifest, entry, mode, scenarioIndex) {
  const ds = datasets.get(scenarioIndex);
  const expectedMain = ds.today.primary.itemIds;
  const expectedBackups = ds.today.backups.map((backup) => backup.itemIds);
  const m = entry.metrics;
  const boards = entry.boards ?? [];

  for (const issue of entry.issues) {
    const { code, ...detail } = issue;
    fail(manifest, entry, code, detail);
  }
  for (const message of entry.consoleErrors) {
    manifest.consoleErrors.push(`${entry.id}: ${message}`);
    fail(manifest, entry, 'console-error', { message });
  }
  for (const violation of entry.api.violations) {
    const { code, ...detail } = violation;
    fail(manifest, entry, code, detail);
    manifest.blockedRequests.push({ capture: entry.id, code, ...detail });
  }
  if (entry.api.postCount === 0) {
    fail(manifest, entry, 'api-not-called', { expectedPath: entry.api.expectedPath });
  }
  if (entry.api.connectionStatusModes.some((returned) => returned !== mode)) {
    fail(manifest, entry, 'connection-status-mode', { expected: mode, returned: entry.api.connectionStatusModes });
  }
  if (m.hasHorizontalOverflow) {
    manifest.overflow.push({ capture: entry.id, file: entry.file, type: 'document', width: m.documentScrollWidth, viewportWidth: m.viewport.w });
    fail(manifest, entry, 'document-overflow', { scrollWidth: m.documentScrollWidth, viewportWidth: m.viewport.w });
  }
  if (m.backupCardCount !== expectedBackups.length) {
    fail(manifest, entry, 'backup-card-count', { expected: expectedBackups.length, actual: m.backupCardCount });
  }
  if (expectedBackups.length > 0 && m.backupGridColumns !== 2) {
    fail(manifest, entry, 'backup-grid-columns', { expected: 2, actual: m.backupGridColumns });
  }

  const groups = new Map();
  for (const board of boards) {
    const key = board.kind === 'main'
      ? 'main'
      : board.kind === 'backup' && board.backupIndex >= 0
        ? `backup-${board.backupIndex}`
        : 'other';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(board);
  }
  const expectedGroups = [
    { key: 'main', kind: 'main', ids: expectedMain },
    ...expectedBackups.map((ids, index) => ({ key: `backup-${index}`, kind: 'backup', ids })),
  ];
  const expectedKeys = new Set(expectedGroups.map((group) => group.key));

  for (const group of expectedGroups) {
    const list = groups.get(group.key) ?? [];
    if (list.length === 0) {
      fail(manifest, entry, 'missing-board', { group: group.key });
      continue;
    }
    const ids = group.ids;
    const names = ids.map((id) => ds.garments.find((garment) => garment.id === id)?.name ?? id);
    for (const board of list) {
      for (const item of board.items ?? []) {
        if (Number.isInteger(item.index) && item.index >= 0 && item.index < ids.length) item.name = names[item.index];
        else item.name = stripLabel(item.name);
      }
      for (const size of board.composition?.sizes ?? []) {
        if (Number.isInteger(size.index) && size.index >= 0 && size.index < ids.length) size.name = names[size.index];
      }
      for (const bag of board.composition?.gaps?.bags ?? []) {
        if (Number.isInteger(bag.index) && bag.index >= 0 && bag.index < ids.length) bag.name = names[bag.index];
      }
    }
    const seen = new Map();
    const scales = new Set();
    for (let bi = 0; bi < list.length; bi += 1) {
      const board = list[bi];
      const where = { group: group.key, board: bi };
      if (board.wrapperState !== null && board.wrapperState !== undefined && board.wrapperState !== 'ready') {
        fail(manifest, entry, 'non-ready', { ...where, source: 'wrapper', state: board.wrapperState });
      }
      if (board.dataState !== 'ready') {
        fail(manifest, entry, 'non-ready', { ...where, source: 'board', state: board.dataState ?? null });
      }
      if (typeof board.topology !== 'string' || board.topology.length === 0) {
        fail(manifest, entry, 'missing-topology', { ...where, topology: board.topology ?? null });
      }
      if (typeof board.scale === 'number' && Number.isFinite(board.scale) && board.scale > 0) {
        scales.add(board.scale);
      } else {
        fail(manifest, entry, 'missing-scale', { ...where, scale: board.scaleRaw ?? null });
      }
      if (board.boardError) fail(manifest, entry, 'board-error', { ...where, message: board.boardError });
      const px = board.boardPx ?? { w: 0, h: 0 };
      if (!(px.w > 0) || !(px.h > 0)) {
        fail(manifest, entry, 'board-size', { ...where, width: px.w, height: px.h });
      } else if (Math.abs(px.w / px.h - THRESHOLDS.boardAspect) > THRESHOLDS.aspectTolerance) {
        fail(manifest, entry, 'board-aspect', { ...where, aspect: board.aspect, expected: THRESHOLDS.boardAspect });
      }
      for (const problem of board.boardProblems ?? []) fail(manifest, entry, problem, where);
      if (board.empty) fail(manifest, entry, 'empty-scene', where);

      const visReasons = [];
      if (board.clippedTotal > 0) visReasons.push('clipped');
      if (board.worstMain < THRESHOLDS.mainVisibility - 1e-6) visReasons.push('visibility-main');
      if (board.worstBag < THRESHOLDS.bagVisibility - 1e-6) visReasons.push('visibility-bag');
      if (board.worstAccessory < THRESHOLDS.accessoryVisibility - 1e-6) visReasons.push('visibility-accessory');
      if (visReasons.length > 0) {
        manifest.visibilityFailures.push({
          capture: entry.id,
          file: entry.file,
          group: group.key,
          kind: group.kind,
          worstMain: +board.worstMain.toFixed(3),
          worstBag: +board.worstBag.toFixed(3),
          worstAccessory: +board.worstAccessory.toFixed(3),
          clippedTotal: board.clippedTotal,
          clippedOpaqueTotal: board.clippedOpaqueTotal,
          reasons: visReasons,
        });
      }
      const failing = (predicate) => (board.items ?? []).filter(predicate).map((item) => ({
        index: item.index,
        role: item.role,
        name: item.name,
        visibility: +item.visibility.toFixed(4),
        clipped: item.clippedSamples,
      }));
      if (board.clippedTotal > 0) {
        fail(manifest, entry, 'clipped', {
          ...where,
          clippedSamples: board.clippedTotal,
          clippedOpaque: board.clippedOpaqueTotal,
          items: failing((item) => item.clippedSamples > 0),
        });
      }
      if (board.worstMain < THRESHOLDS.mainVisibility - 1e-6) {
        fail(manifest, entry, 'visibility-main', {
          ...where,
          worstMain: +board.worstMain.toFixed(3),
          threshold: THRESHOLDS.mainVisibility,
          items: failing((item) => MAIN_ROLES.has(item.role) && item.visibility < THRESHOLDS.mainVisibility - 1e-6),
        });
      }
      if (board.worstBag < THRESHOLDS.bagVisibility - 1e-6) {
        fail(manifest, entry, 'visibility-bag', {
          ...where,
          worstBag: +board.worstBag.toFixed(3),
          threshold: THRESHOLDS.bagVisibility,
          items: failing((item) => item.role === 'bag' && item.visibility < THRESHOLDS.bagVisibility - 1e-6),
        });
      }
      if (board.worstAccessory < THRESHOLDS.accessoryVisibility - 1e-6) {
        fail(manifest, entry, 'visibility-accessory', {
          ...where,
          worstAccessory: +board.worstAccessory.toFixed(3),
          threshold: THRESHOLDS.accessoryVisibility,
          items: failing((item) => item.role && !MAIN_ROLES.has(item.role) && item.role !== 'bag' && item.visibility < THRESHOLDS.accessoryVisibility - 1e-6),
        });
      }

      for (const item of board.items ?? []) {
        const idx = item.index;
        const validIndex = Number.isInteger(idx) && idx >= 0 && idx < ids.length;
        if (!validIndex) {
          fail(manifest, entry, 'invalid-index', { group: group.key, rawIndex: item.indexRaw ?? null, expectedCount: ids.length });
        } else if (seen.has(idx)) {
          fail(manifest, entry, 'duplicate-item', { group: group.key, index: idx, name: item.name, order: item.order, firstOrder: seen.get(idx) });
        } else {
          seen.set(idx, item.order);
        }
        if (typeof item.role !== 'string' || !KNOWN_ROLES.has(item.role)) {
          fail(manifest, entry, 'invalid-role', { group: group.key, index: item.index, role: item.role ?? null });
        }
        for (const problem of item.problems ?? []) {
          const identity = { group: group.key, index: item.index, name: item.name || undefined };
          if (problem === 'missing-image') fail(manifest, entry, 'missing-image', identity);
          else if (problem === 'image-not-loaded' || problem === 'image-load-failed') fail(manifest, entry, 'image-not-loaded', { ...identity, status: problem });
          else if (problem === 'alpha-read-failed') fail(manifest, entry, 'alpha-read-failed', identity);
          else if (problem === 'no-readable-pixels') fail(manifest, entry, 'no-readable-pixels', identity);
          else fail(manifest, entry, 'item-anomaly', { ...identity, problem });
        }
      }
    }
    if (scales.size > 1) fail(manifest, entry, 'scale-mismatch', { group: group.key, scales: [...scales].sort((a, b) => a - b) });
    const missing = [];
    for (let i = 0; i < ids.length; i += 1) if (!seen.has(i)) missing.push(i);
    if (missing.length > 0) {
      fail(manifest, entry, 'missing-item', { group: group.key, missing, expected: ids.length, names: missing.map((i) => names[i]) });
    }
  }
  for (const [key, list] of groups) {
    if (!expectedKeys.has(key)) fail(manifest, entry, 'unexpected-board', { group: key, count: list.length });
  }
}

// Run after the screenshots so the projection probe cannot alter the audit.
async function checkReducedMotionResize(page) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const result = await page.evaluate(async () => {
    const host = document.querySelector('.today-main-card .outfit-collage-joint__boards');
    const board = host?.querySelector('.outfit-collage--joint');
    if (!board) return { legacy: true };
    const signature = () => [board.dataset.topology, board.dataset.scale, ...Array.from(
      board.querySelectorAll('[data-collage-index]'), item => item.getAttribute('style'),
    )].join('|');
    const original = signature();
    const style = host.style.cssText;
    const width = board.getBoundingClientRect().width;
    const before = board.querySelectorAll('button').length;
    let focusShift = 0;
    for (const button of board.querySelectorAll('button')) {
      button.focus();
      focusShift = Math.max(focusShift, Math.abs(board.scrollLeft), Math.abs(board.scrollTop));
    }
    const nonScrolling = getComputedStyle(board).overflow === 'clip';
    const resize = (w) => {
      host.style.setProperty('width', w + 'px', 'important');
      return board.getBoundingClientRect().width;
    };
    const settle = () => new Promise(resolve => requestAnimationFrame(() =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
    const compact = resize(128);
    await settle();
    const compactTargets = board.querySelectorAll('button').length;
    const unchanged = signature() === original;
    const zero = resize(0);
    await settle();
    const zeroTargets = board.querySelectorAll('button').length;
    host.style.cssText = style;
    const restored = board.getBoundingClientRect().width;
    await settle();
    const after = board.querySelectorAll('button').length;
    return {
      width, before, focusShift, nonScrolling, compact, compactTargets, zero, zeroTargets, restored, after,
      stable: unchanged && signature() === original,
    };
  });
  return result;
}

async function captureEntry(env, spec) {
  const { mode, browser, baseUrl, distDir, outDir, manifest } = env;
  const entry = {
    id: spec.id,
    type: spec.type,
    scenario: spec.scenario.id,
    label: spec.label,
    viewport: { ...spec.viewport },
    scheme: spec.scheme,
    ...(spec.note ? { note: spec.note } : {}),
    file: spec.shots[0].file,
    extraFiles: spec.shots.slice(1).map((shot) => shot.file),
    issues: [],
    consoleErrors: [],
  };
  const context = await browser.newContext({
    viewport: spec.viewport,
    colorScheme: spec.scheme,
    deviceScaleFactor: 2,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    serviceWorkers: 'block',
  });
  const api = {
    expectedPath: ACTION_PATHS[mode],
    observed: [],
    actions: {},
    connectionModes: [],
    violations: [],
    ignored: [],
  };
  const abort = new AbortController();
  const aborted = new Promise((_, reject) => {
    abort.signal.addEventListener('abort', () => reject(new Error(String(abort.signal.reason ?? 'aborted'))), { once: true });
  });
  aborted.catch(() => {});
  try {
    await installRoute(context, {
      mode,
      scenarioIndex: spec.scenarioIndex,
      baseUrl,
      distDir,
      api,
      onViolation: (value) => abort.abort(`blocked request: ${value.code}`),
    });
    const page = await context.newPage();
    page.on('pageerror', (err) => {
      entry.consoleErrors.push(redact(err?.message ?? String(err)));
      abort.abort('page error');
    });
    page.on('console', (msg) => { if (msg.type() === 'error') entry.consoleErrors.push(redact(msg.text())); });
    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 20000 });
      await Promise.race([settle(page, datasets.get(spec.scenarioIndex).today.backups.length), aborted]);
    } catch (err) {
      entry.issues.push({ code: 'settle-failed', message: redact(err?.message ?? String(err)) });
    }
    try {
      entry.metrics = await metrics(page);
    } catch (err) {
      entry.metrics = emptyMetrics(spec.viewport);
      entry.issues.push({ code: 'metrics-failed', message: redact(err?.message ?? String(err)) });
    }
    try {
      entry.boards = await alphaVisibility(page);
    } catch (err) {
      entry.boards = [];
      entry.issues.push({ code: 'alpha-audit-failed', message: redact(err?.message ?? String(err)) });
    }
    for (const shot of spec.shots) {
      try {
        if (shot.selector) await page.locator(shot.selector).screenshot({ path: join(outDir, shot.file), timeout: 10000 });
        else await page.screenshot({ path: join(outDir, shot.file), fullPage: true });
      } catch (err) {
        entry.issues.push({ code: 'screenshot-failed', file: shot.file, message: redact(err?.message ?? String(err)) });
      }
    }
    if (spec.viewport.width === 382 && !entry.issues.length) {
      try {
        const probe = await checkReducedMotionResize(page);
        entry.resize = probe;
        if (!probe.legacy && (!probe.nonScrolling || probe.focusShift || Math.abs(probe.compact - 128) > 0.1 || probe.compactTargets ||
            probe.zero !== 0 || probe.zeroTargets || Math.abs(probe.restored - probe.width) > 0.1 ||
            probe.after !== probe.before || !probe.stable)) {
          entry.issues.push({ code: 'unstable-resize', probe });
        }
      } catch (err) {
        entry.issues.push({ code: 'resize-probe-failed', message: redact(err?.message ?? String(err)) });
      }
    }
  } finally {
    await context.close().catch(() => {});
  }
  const observedPaths = [...new Set(api.observed)].sort();
  entry.api = {
    expectedPath: api.expectedPath,
    observedPaths,
    postCount: api.observed.length,
    actions: { ...api.actions },
    connectionStatusModes: [...new Set(api.connectionModes)].sort(),
    connectionStatusCalls: api.connectionModes.length,
    ignoredRequests: [...new Set(api.ignored)],
    violations: api.violations,
    verified: api.observed.length > 0
      && api.observed.every((path) => path === api.expectedPath)
      && api.connectionModes.every((returned) => returned === mode)
      && api.violations.length === 0,
  };
  auditEntry(manifest, entry, mode, spec.scenarioIndex);
  return entry;
}

function finalizeManifest(manifest, mode, outDir) {
  const entries = [...manifest.scenarios, ...manifest.matrix, ...manifest.details];
  const observed = new Set();
  const connModes = new Set();
  const actions = {};
  let connectionStatusCalls = 0;
  for (const entry of entries) {
    for (const path of entry.api.observedPaths) observed.add(path);
    for (const returned of entry.api.connectionStatusModes) connModes.add(returned);
    connectionStatusCalls += entry.api.connectionStatusCalls;
    for (const [action, count] of Object.entries(entry.api.actions)) actions[action] = (actions[action] ?? 0) + count;
  }
  const expectedPath = ACTION_PATHS[mode];
  const observedPaths = [...observed].sort();
  manifest.api = {
    expectedPath,
    otherActionPath: mode === 'muse' ? ACTION_PATHS.dot : ACTION_PATHS.muse,
    observedPaths,
    connectionStatusModes: [...connModes].sort(),
    connectionStatusCalls,
    actions,
    allVerified: entries.length > 0
      && entries.every((entry) => entry.api.verified)
      && observedPaths.length === 1
      && observedPaths[0] === expectedPath,
  };
  if (!manifest.api.allVerified) {
    manifest.failures.push({ capture: 'mode', code: 'mode-api-verification', expectedPath, observedPaths });
  }
  manifest.outputDir = relToRoot(outDir);
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx' });
}

function summarize(manifest) {
  const outputDir = manifest.outputDir;
  const entries = [...manifest.scenarios, ...manifest.matrix, ...manifest.details];
  const screenshotCount = entries.reduce((sum, entry) => sum + 1 + (entry.extraFiles?.length ?? 0), 0);
  const failureCodes = {};
  for (const failure of manifest.failures) failureCodes[failure.code] = (failureCodes[failure.code] ?? 0) + 1;
  const boardSummary = (board) => ({
    kind: board.kind,
    group: board.kind === 'backup' ? `backup-${board.backupIndex}` : board.kind,
    dataState: board.dataState,
    wrapperState: board.wrapperState,
    topology: board.topology,
    scale: board.scale,
    worstMain: +board.worstMain.toFixed(3),
    worstBag: +board.worstBag.toFixed(3),
    worstAccessory: +board.worstAccessory.toFixed(3),
    clipped: board.clippedTotal,
    clippedOpaque: board.clippedOpaqueTotal,
    items: (board.items ?? []).map((item) => ({
      index: item.index,
      role: item.role,
      name: item.name,
      vis: +item.visibility.toFixed(3),
      clipped: item.clippedSamples,
      readable: item.readable,
    })),
    upperLowerGapPct: board.composition?.gaps.upperLower?.gapWidthPct ?? null,
    upperOverlaps: board.composition?.upperOverlaps ?? [],
    lowerOverlaps: board.composition?.lowerOverlaps ?? [],
    bagGaps: (board.composition?.gaps.bags ?? []).map((bag) => ({
      name: bag.name,
      upperPct: bag.upper?.gapWidthPct ?? null,
      lowerPct: bag.lower?.gapWidthPct ?? null,
      dressPct: bag.dress?.gapWidthPct ?? null,
      nearestMainPct: bag.nearestMain?.gapWidthPct ?? null,
    })),
    shoesGapPct: board.composition?.gaps.shoes?.gapWidthPct ?? null,
    sizes: (board.composition?.sizes ?? []).map((item) => ({
      role: item.role,
      name: item.name,
      linearPct: item.linearSizePct,
      heightPct: item.silhouetteHeightPct,
      widthPct: item.silhouetteWidthPct,
    })),
    upperSizes: (board.composition?.sizes ?? []).filter((item) => item.role === 'outer' || item.role === 'top').map((item) => ({
      name: item.name,
      hPct: item.silhouetteHeightPct,
      linearPct: item.linearSizePct,
    })),
  });
  const worstOf = (boards, key) => (boards.length ? +Math.min(...boards.map((board) => board[key])).toFixed(3) : null);
  const clippedOf = (boards) => boards.reduce((sum, board) => sum + board.clippedTotal, 0);
  return {
    mode: manifest.mode,
    outputDir,
    manifest: `${outputDir}/manifest.json`,
    screenshots: screenshotCount,
    thresholds: manifest.thresholds,
    scenarios: manifest.scenarios.map((scenario) => ({
      scenario: scenario.scenario,
      label: scenario.label,
      file: scenario.file,
      extraFiles: scenario.extraFiles,
      backupCardCount: scenario.metrics.backupCardCount,
      backupGridColumns: scenario.metrics.backupGridColumns,
      backupCollageWidths: scenario.metrics.backupCollageWidths,
      overflow: scenario.metrics.hasHorizontalOverflow,
      boards: scenario.boards.map(boardSummary),
      api: scenario.api,
    })),
    matrix: manifest.matrix.map((matrix) => ({
      file: matrix.file,
      extraFiles: matrix.extraFiles,
      width: matrix.viewport.width,
      scheme: matrix.scheme,
      ...(matrix.note ? { note: matrix.note } : {}),
      backupCardCount: matrix.metrics.backupCardCount,
      backupGridColumns: matrix.metrics.backupGridColumns,
      backupCollageWidths: matrix.metrics.backupCollageWidths,
      overflow: matrix.metrics.hasHorizontalOverflow,
      worstMain: worstOf(matrix.boards, 'worstMain'),
      worstBag: worstOf(matrix.boards, 'worstBag'),
      worstAccessory: worstOf(matrix.boards, 'worstAccessory'),
      clipped: clippedOf(matrix.boards),
      boards: matrix.boards.map((board) => ({
        kind: board.kind,
        backupIndex: board.backupIndex,
        dataState: board.dataState,
        topology: board.topology,
        scale: board.scale,
        items: (board.items ?? []).map((item) => ({ index: item.index, role: item.role, vis: +item.visibility.toFixed(3) })),
      })),
      api: matrix.api,
    })),
    details: manifest.details.map((detail) => ({
      file: detail.file,
      scenario: detail.scenario,
      width: detail.viewport.width,
      scheme: detail.scheme,
      worstMain: worstOf(detail.boards, 'worstMain'),
      worstBag: worstOf(detail.boards, 'worstBag'),
      worstAccessory: worstOf(detail.boards, 'worstAccessory'),
      clipped: clippedOf(detail.boards),
      boards: detail.boards.map((board) => ({
        kind: board.kind,
        backupIndex: board.backupIndex,
        dataState: board.dataState,
        topology: board.topology,
        scale: board.scale,
      })),
      api: detail.api,
    })),
    cardWidths382: manifest.matrix.filter((matrix) => matrix.viewport.width === 382).map((matrix) => ({
      file: matrix.file,
      extraFiles: matrix.extraFiles,
      widths: matrix.metrics.backupCollageWidths,
      cards: matrix.metrics.backupCardRects,
    })),
    failureCount: manifest.failures.length,
    failureCodes,
    failures: manifest.failures,
    overflowEntries: manifest.overflow,
    visibilityFailures: manifest.visibilityFailures,
    blockedRequests: manifest.blockedRequests,
    consoleErrorCount: manifest.consoleErrors.length,
    consoleErrors: manifest.consoleErrors.slice(0, 10),
    api: manifest.api,
    ...(manifest.fatal ? { fatal: manifest.fatal } : {}),
  };
}

async function runMode(mode, runDir) {
  const distDir = join(root, 'apps/agent-wardrobe/dist', mode);
  const outDir = join(runDir, mode);
  mkdirSync(outDir);
  const manifest = {
    mode,
    generatedAt: nowIso,
    outputDir: relToRoot(outDir),
    build: `apps/agent-wardrobe/dist/${mode}`,
    thresholds: THRESHOLDS,
    scenarios: [],
    matrix: [],
    details: [],
    failures: [],
    overflow: [],
    consoleErrors: [],
    visibilityFailures: [],
    blockedRequests: [],
    api: null,
    fatal: null,
  };
  try {
    const server = await startStaticServer(distDir);
    resources.server = server;
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Unexpected loopback server address');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    redactions.push([baseUrl, '<loopback>']);
    const browser = await chromium.launch({ headless: true });
    resources.browser = browser;
    const env = { mode, browser, baseUrl, distDir, outDir, manifest };

    // Eight before/after bag groups at mobile 390 light (primary + two backups).
    for (let i = 0; i < scenarios.length; i += 1) {
      const scenario = scenarios[i];
      manifest.scenarios.push(await captureEntry(env, {
        id: `scenario-${scenario.id}-390-light`,
        type: 'scenario',
        scenarioIndex: i + 1,
        scenario,
        label: scenario.label,
        viewport: { width: 390, height: 1000 },
        scheme: 'light',
        shots: [{ file: `group-${scenario.id}-390-light.png` }],
      }));
    }

    // Viewport/theme matrix on scenario 5 (layered + big backpack) and desktop.
    const matrixScenario = scenarios[4];
    for (const spec of MATRIX_SPECS) {
      const shots = [{ file: `matrix-s05-${spec.width}-${spec.scheme}.png` }];
      if (spec.width === 382) shots.push({ file: `backup-cards-154px-${spec.scheme}.png`, selector: '.today-backups' });
      manifest.matrix.push(await captureEntry(env, {
        id: `matrix-s05-${spec.width}-${spec.scheme}`,
        type: 'matrix',
        scenarioIndex: 5,
        scenario: matrixScenario,
        label: matrixScenario.label,
        viewport: { width: spec.width, height: spec.height },
        scheme: spec.scheme,
        ...(spec.note ? { note: spec.note } : {}),
        shots,
      }));
    }

    // Same-width detail crop for group 1 comparison cards (light/dark at 390).
    const detailScenario = scenarios[0];
    for (const scheme of ['light', 'dark']) {
      manifest.details.push(await captureEntry(env, {
        id: `detail-s01-backups-390-${scheme}`,
        type: 'detail',
        scenarioIndex: 1,
        scenario: detailScenario,
        label: detailScenario.label,
        viewport: { width: 390, height: 1000 },
        scheme,
        shots: [{ file: `group-01-backups-390-${scheme}.png`, selector: '.today-backups' }],
      }));
    }
  } catch (err) {
    const message = redact(err?.message ?? String(err));
    manifest.fatal = message;
    manifest.failures.push({ capture: 'run', code: 'run-error', message });
  } finally {
    await closeResources();
  }
  finalizeManifest(manifest, mode, outDir);
  return {
    summary: summarize(manifest),
    hardFailures: manifest.failures.length,
    observedPaths: manifest.api.observedPaths,
  };
}

async function main() {
  const mode = parseMode(process.argv.slice(2));
  const modes = mode === 'both' ? ['muse', 'dot'] : [mode];
  for (const entry of modes) assertDist(entry);
  const runDir = createRunDir();
  const results = [];
  for (const entry of modes) results.push(await runMode(entry, runDir));
  let hardFailures = results.reduce((sum, result) => sum + result.hardFailures, 0);
  if (modes.length === 2) {
    const [first, second] = results;
    const sameEndpoint = first.observedPaths.length === second.observedPaths.length
      && first.observedPaths.every((path, index) => path === second.observedPaths[index]);
    if (sameEndpoint) {
      hardFailures += 1;
      console.error('Action path verification failed: muse and dot used identical action endpoints');
    }
  }
  console.log(JSON.stringify(modes.length === 1 ? results[0].summary : { hardFailures, modes: results.map((result) => result.summary) }, null, 2));
  if (hardFailures > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(`capture-collage-visual failed: ${redact(err?.message ?? err)}`);
  process.exitCode = 1;
});
