import { COLOR_SWATCHES } from '../generated/catalog';
import { getPrimaryColorValues, type ColorInfo } from '../contract';

function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function resolveHex(colorName: string): string {
  return COLOR_SWATCHES[colorName]?.bg ?? '#9aa3ab';
}

function pickStroke(hex: string): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return 'rgba(29,34,40,0.22)';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum < 0.25 ? 'rgba(255,255,252,0.28)' : 'rgba(29,34,40,0.18)';
}

function pickBg(hex: string): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) return '#f1f2ee';
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (lum > 0.88) return '#e9ebe5';
  if (lum < 0.18) return '#f3f2ee';
  return '#f4f4f0';
}

function garmentShape(category: string, subcategory: string | undefined, primary: string, accent: string, stroke: string): string {
  const isCoat =
    subcategory === 'overcoat' ||
    subcategory === 'trench_coat' ||
    subcategory === 'down_jacket' ||
    subcategory === 'padded_fleece';
  const isShortTop =
    subcategory === 'tank_top' || subcategory === 'camisole' || subcategory === 'vest';

  if (category === 'pants') {
    const isShort = subcategory?.includes('shorts');
    if (isShort) {
      return `<path d="M92 108 H208 L220 226 H162 L150 176 L138 226 H80 Z" fill="${primary}" stroke="${stroke}" stroke-width="2.5" stroke-linejoin="round"/>
        <rect x="92" y="106" width="116" height="16" rx="3" fill="${accent}" opacity="0.28"/>`;
    }
    return `<path d="M94 68 H206 L218 336 H166 L150 166 L134 336 H82 Z" fill="${primary}" stroke="${stroke}" stroke-width="2.5" stroke-linejoin="round"/>
      <line x1="150" y1="68" x2="150" y2="128" stroke="${stroke}" stroke-width="2"/>
      <rect x="94" y="68" width="112" height="16" rx="3" fill="${accent}" opacity="0.26"/>`;
  }

  if (category === 'skirts') {
    return `<path d="M108 82 H192 L228 310 Q150 328 72 310 Z" fill="${primary}" stroke="${stroke}" stroke-width="2.5" stroke-linejoin="round"/>
      <rect x="108" y="80" width="84" height="15" rx="3" fill="${accent}" opacity="0.28"/>
      <line x1="128" y1="95" x2="108" y2="306" stroke="${stroke}" stroke-width="1.4" opacity="0.5"/>
      <line x1="150" y1="95" x2="150" y2="314" stroke="${stroke}" stroke-width="1.4" opacity="0.5"/>
      <line x1="172" y1="95" x2="192" y2="306" stroke="${stroke}" stroke-width="1.4" opacity="0.5"/>`;
  }

  if (category === 'one_piece') {
    return `<path d="M120 72 Q150 100 180 72 L198 86 L186 156 L224 316 Q150 332 76 316 L114 156 L102 86 Z" fill="${primary}" stroke="${stroke}" stroke-width="2.5" stroke-linejoin="round"/>
      <rect x="114" y="152" width="72" height="11" rx="5" fill="${accent}" opacity="0.45"/>`;
  }

  if (category === 'shoes') {
    return `<g transform="translate(0,30)">
      <path d="M46 218 L96 146 Q116 140 132 168 L178 196 Q226 198 250 222 L252 246 H46 Z" fill="${primary}" stroke="${stroke}" stroke-width="2.5" stroke-linejoin="round"/>
      <rect x="46" y="232" width="206" height="18" rx="8" fill="${accent}" stroke="${stroke}" stroke-width="2"/>
      <line x1="124" y1="168" x2="146" y2="156" stroke="${stroke}" stroke-width="2.4" stroke-linecap="round"/>
      <line x1="142" y1="180" x2="164" y2="168" stroke="${stroke}" stroke-width="2.4" stroke-linecap="round"/>
    </g>`;
  }

  if (category === 'bags') {
    return `<path d="M110 144 C110 92 190 92 190 144" fill="none" stroke="${stroke}" stroke-width="7" stroke-linecap="round"/>
      <rect x="64" y="144" width="172" height="168" rx="22" fill="${primary}" stroke="${stroke}" stroke-width="2.5"/>
      <rect x="64" y="144" width="172" height="66" rx="18" fill="${accent}" opacity="0.18"/>
      <circle cx="150" cy="214" r="9" fill="${accent}" stroke="${stroke}" stroke-width="2"/>`;
  }

  if (category === 'hats') {
    return `<g transform="translate(0,32)">
      <path d="M78 198 C78 118 222 118 222 198 Z" fill="${primary}" stroke="${stroke}" stroke-width="2.5"/>
      <path d="M40 202 Q150 184 260 202 Q150 224 40 202 Z" fill="${accent}" stroke="${stroke}" stroke-width="2.5"/>
    </g>`;
  }

  if (category === 'jewelry' || category === 'accessories') {
    return `<circle cx="150" cy="200" r="78" fill="none" stroke="${primary}" stroke-width="20"/>
      <circle cx="150" cy="200" r="78" fill="none" stroke="${stroke}" stroke-width="2"/>
      <circle cx="150" cy="122" r="14" fill="${accent}" stroke="${stroke}" stroke-width="2"/>`;
  }

  if (isCoat) {
    return `<path d="M114 66 L150 92 L186 66 L246 100 L262 246 L216 250 L206 154 L212 332 H88 L94 154 L84 250 L38 246 L54 100 Z" fill="${primary}" stroke="${stroke}" stroke-width="2.5" stroke-linejoin="round"/>
      <line x1="150" y1="92" x2="150" y2="332" stroke="${stroke}" stroke-width="2"/>
      <circle cx="136" cy="166" r="4.5" fill="${accent}"/>
      <circle cx="136" cy="204" r="4.5" fill="${accent}"/>
      <circle cx="136" cy="242" r="4.5" fill="${accent}"/>`;
  }

  if (isShortTop) {
    return `<path d="M108 86 H128 Q150 130 172 86 H192 L202 184 L208 292 H92 L98 184 Z" fill="${primary}" stroke="${stroke}" stroke-width="2.5" stroke-linejoin="round"/>
      <rect x="92" y="274" width="116" height="14" rx="4" fill="${accent}" opacity="0.22"/>`;
  }

  return `<path d="M110 78 Q150 112 190 78 L254 114 L238 192 L196 176 L198 314 H102 L104 176 L62 192 L46 114 Z" fill="${primary}" stroke="${stroke}" stroke-width="2.5" stroke-linejoin="round"/>
    <path d="M110 78 Q150 112 190 78" fill="none" stroke="${accent}" stroke-width="6" opacity="0.45" stroke-linecap="round"/>`;
}

function encodeSvg(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function buildGarmentSvgUrl(
  category: string,
  subcategory: string | undefined,
  colors: ColorInfo,
  angleLabel?: string,
): string {
  const vals = getPrimaryColorValues(colors);
  const primary = resolveHex(vals[0] ?? '灰');
  const accent = resolveHex(vals[1] ?? vals[0] ?? '米白');
  const bg = pickBg(primary);
  const stroke = pickStroke(primary);
  const badge = angleLabel
    ? `<rect x="208" y="352" width="72" height="28" rx="14" fill="rgba(29,34,40,0.08)"/>
       <text x="244" y="370" text-anchor="middle" font-family="sans-serif" font-size="13" fill="rgba(29,34,40,0.68)">${escapeXml(angleLabel)}</text>`
    : '';
  const dots = vals
    .slice(0, 3)
    .map(
      (c, i) =>
        `<circle cx="${26 + i * 18}" cy="366" r="6" fill="${resolveHex(c)}" stroke="rgba(29,34,40,0.18)" stroke-width="1"/>`,
    )
    .join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400" width="300" height="400">
    <rect width="300" height="400" fill="${bg}"/>
    <circle cx="150" cy="196" r="118" fill="rgba(255,255,252,0.55)"/>
    ${garmentShape(category, subcategory, primary, accent, stroke)}
    ${dots}
    ${badge}
  </svg>`;
  return encodeSvg(svg);
}

export function buildCollageSvgUrl(
  tiles: Array<{ category: string; subcategory?: string; colors: ColorInfo }>,
  title: string,
): string {
  const items = tiles.slice(0, 4);
  const positions = [
    { x: 18, y: 20, w: 128, h: 162 },
    { x: 154, y: 20, w: 128, h: 162 },
    { x: 18, y: 190, w: 128, h: 162 },
    { x: 154, y: 190, w: 128, h: 162 },
  ];
  const cells = items
    .map((tile, idx) => {
      const p = positions[idx];
      const vals = getPrimaryColorValues(tile.colors);
      const primary = resolveHex(vals[0] ?? '灰');
      const accent = resolveHex(vals[1] ?? vals[0] ?? '米白');
      const stroke = pickStroke(primary);
      const bg = pickBg(primary);
      return `<g transform="translate(${p.x},${p.y})">
        <rect width="${p.w}" height="${p.h}" rx="16" fill="${bg}" stroke="rgba(29,34,40,0.08)" stroke-width="1"/>
        <g transform="translate(${p.w / 2 - 48}, ${p.h / 2 - 64}) scale(0.32)">
          ${garmentShape(tile.category, tile.subcategory, primary, accent, stroke)}
        </g>
      </g>`;
    })
    .join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400" width="300" height="400">
    <rect width="300" height="400" fill="#fbfbf8"/>
    ${cells}
    <text x="150" y="382" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="600" fill="rgba(29,34,40,0.68)">${escapeXml(title.slice(0, 14))}</text>
  </svg>`;
  return encodeSvg(svg);
}
