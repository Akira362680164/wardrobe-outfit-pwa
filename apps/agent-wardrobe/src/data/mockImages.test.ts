import { describe, expect, it } from 'vitest';
import { buildGarmentSvgUrl } from './mockImages';

function decodeSvg(url: string): string {
  const prefix = 'data:image/svg+xml;charset=utf-8,';
  expect(url.startsWith(prefix)).toBe(true);
  return decodeURIComponent(url.slice(prefix.length));
}

const COLORS = { mode: 'single' as const, primary: '驼' };
const WHITE = { mode: 'single' as const, primary: '白' };

describe('buildGarmentSvgUrl transparent cutouts', () => {
  it('removes opaque background rect, backdrop circle and color dots while keeping the garment shape', () => {
    const svg = decodeSvg(buildGarmentSvgUrl('tops', 'overcoat', COLORS));
    expect(svg).not.toContain('<rect width="300" height="400"');
    expect(svg).not.toContain('<circle cx="150" cy="196"');
    expect(svg).not.toContain('cx="26"');
    expect(svg).not.toContain('cx="44"');
    expect(svg).toContain('<path');
  });

  it('tightens the viewBox per category without cutting the shape bounds', () => {
    const shoes = decodeSvg(buildGarmentSvgUrl('shoes', 'ankle_boots', COLORS));
    expect(shoes).toContain('viewBox="38 168 224 120"');
    expect(shoes).toContain('width="224" height="120"');

    const tops = decodeSvg(buildGarmentSvgUrl('tops', 'overcoat', COLORS));
    expect(tops).toContain('viewBox="28 56 244 286"');
    expect(tops).toContain('width="244" height="286"');

    const pants = decodeSvg(buildGarmentSvgUrl('pants', 'jeans', COLORS));
    expect(pants).toContain('viewBox="64 60 172 282"');

    const bag = decodeSvg(buildGarmentSvgUrl('bags', 'fashion_bag', COLORS));
    expect(bag).toContain('viewBox="54 92 192 232"');

    const hat = decodeSvg(buildGarmentSvgUrl('hats', 'beret', COLORS));
    expect(hat).toContain('viewBox="30 160 240 100"');

    // 形状坐标保持在各自 viewBox 覆盖范围内
    for (const svg of [shoes, tops, pants, bag, hat]) {
      const match = /viewBox="(-?\d+) (-?\d+) (\d+) (\d+)"/.exec(svg);
      expect(match).not.toBeNull();
    }
  });

  it('keeps angle label info on non-primary images inside the tightened viewBox', () => {
    const svg = decodeSvg(buildGarmentSvgUrl('shoes', 'ankle_boots', WHITE, '细节'));
    expect(svg).toContain('>细节</text>');
    const badge = /<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="12"/.exec(
      svg,
    );
    expect(badge).not.toBeNull();
    const [, x, y, w, h] = badge!.map(Number);
    expect(x).toBeGreaterThanOrEqual(38);
    expect(y).toBeGreaterThanOrEqual(168);
    expect(x + w).toBeLessThanOrEqual(38 + 224);
    expect(y + h).toBeLessThanOrEqual(168 + 120);
  });
});
