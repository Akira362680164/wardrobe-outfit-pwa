import type { AttributeDraft } from '../contract';

const FIELD_LABELS: Array<[keyof AttributeDraft, string]> = [
  ['name', '名称'],
  ['category', '分类'],
  ['subcategory', '细类'],
  ['colors', '颜色'],
  ['productColorName', '官方色名'],
  ['productColorCode', '官方色号'],
  ['seasons', '季节'],
  ['styles', '风格'],
  ['minC', '最低温'],
  ['maxC', '最高温'],
  ['material', '材质'],
  ['price', '价格'],
  ['notes', '备注'],
  ['status', '状态'],
];

function stableValue(value: unknown): string {
  if (Array.isArray(value)) return JSON.stringify([...value].sort());
  return JSON.stringify(value ?? null);
}

/** Return readable names of fields that changed on the server since editing began. */
export function diffDraftFields(
  snapshot: AttributeDraft,
  latest: AttributeDraft,
): string[] {
  const changed: string[] = [];
  for (const [key, label] of FIELD_LABELS) {
    if (stableValue(snapshot[key]) !== stableValue(latest[key])) {
      changed.push(label);
    }
  }
  return changed;
}

export function diffOutfitFields(
  snapshot: { name: string; scene: string },
  latest: { name: string; scene: string },
): string[] {
  const changed: string[] = [];
  if (snapshot.name !== latest.name) changed.push('搭配名称');
  if (snapshot.scene !== latest.scene) changed.push('适用场景');
  return changed;
}
