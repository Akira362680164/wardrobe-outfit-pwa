import { useMemo, useState } from 'react';
import {
  COLOR_CATALOG, COLOR_HUE_GROUPS,
  COLOR_SWATCHES,
  GARMENT_CATEGORY_CATALOG,
  GARMENT_STATUS_LABELS,
  SEASON_CATALOG,
  STYLE_CATALOG,
} from '../generated/catalog';
import {
  type AttributeDraft,
  type ColorInfo,
  type ColorMode,
  type GarmentStatus,
  type ReviewField,
} from '../contract';
import { Minus, Plus } from './Icons';

const STATUS_ORDER: GarmentStatus[] = ['active', 'laundry', 'repair', 'archived'];

export function AttributeEditor({
  draft,
  onChange,
  includeGarmentOnly,
  errorText,
  disabled,
  reviewField,
}: {
  draft: AttributeDraft;
  onChange: (next: AttributeDraft) => void;
  includeGarmentOnly: boolean;
  errorText: string | null;
  disabled?: boolean;
  reviewField?: ReviewField;
}) {
  const [colorGroup, setColorGroup] = useState<string>(() => COLOR_HUE_GROUPS.find(g=>(g.colors as readonly string[]).includes(draft.colors.mode==="multicolor"?draft.colors.primaries[0]:draft.colors.primary))?.id ?? "neutral");
  const [colorTarget, setColorTarget] = useState<'primary' | 'accent'>('accent');
  const activeGroup = useMemo(
    () => GARMENT_CATEGORY_CATALOG.find((g) => g.id === draft.category),
    [draft.category],
  );

  const selectedColors = useMemo(() => {
    if (draft.colors.mode === 'single') return [draft.colors.primary];
    if (draft.colors.mode === 'main_with_accent') {
      return [draft.colors.primary, ...draft.colors.accents];
    }
    return draft.colors.primaries;
  }, [draft.colors]);

  const setColorMode = (mode: ColorMode) => {
    const first = selectedColors[0] ?? '黑';
    if (mode === 'single') {
      onChange({ ...draft, colors: { mode: 'single', primary: first } });
    } else if (mode === 'main_with_accent') {
      setColorTarget(selectedColors.length > 1 ? 'accent' : 'accent');
      onChange({
        ...draft,
        colors: {
          mode: 'main_with_accent',
          primary: first,
          accents: selectedColors.slice(1, 9),
        },
      });
    } else {
      const second = selectedColors[1] ?? (first === '白' ? '黑' : '白');
      onChange({
        ...draft,
        colors: {
          mode: 'multicolor',
          primaries: Array.from(new Set([first, second, ...selectedColors.slice(2)])).slice(0, 8),
        },
      });
    }
  };

  const toggleColor = (colorVal: string) => {
    let next: ColorInfo = draft.colors;
    if (draft.colors.mode === 'single') {
      next = { mode: 'single', primary: colorVal };
    } else if (draft.colors.mode === 'main_with_accent') {
      if (colorTarget === 'primary') {
        if (draft.colors.primary === colorVal) return;
        next = {
          mode: 'main_with_accent',
          primary: colorVal,
          accents: draft.colors.accents.filter((c) => c !== colorVal),
        };
      } else {
        if (draft.colors.primary === colorVal) {
          return;
        }
        if (draft.colors.accents.includes(colorVal)) {
          next = {
            mode: 'main_with_accent',
            primary: draft.colors.primary,
            accents: draft.colors.accents.filter((c) => c !== colorVal),
          };
        } else if (draft.colors.accents.length < 8) {
          next = {
            mode: 'main_with_accent',
            primary: draft.colors.primary,
            accents: [...draft.colors.accents, colorVal],
          };
        } else {
          return;
        }
      }
    } else {
      if (draft.colors.primaries.includes(colorVal)) {
        if (draft.colors.primaries.length <= 2) return;
        next = {
          mode: 'multicolor',
          primaries: draft.colors.primaries.filter((c) => c !== colorVal),
        };
      } else if (draft.colors.primaries.length < 8) {
        next = {
          mode: 'multicolor',
          primaries: [...draft.colors.primaries, colorVal],
        };
      } else {
        return;
      }
    }
    onChange({ ...draft, colors: next });
  };

  const toggleMulti = (field: 'seasons' | 'styles', val: string) => {
    const current = draft[field];
    const next = current.includes(val) ? current.filter((x) => x !== val) : [...current, val];
    onChange({ ...draft, [field]: next });
  };

  const stepTemp = (field: 'minC' | 'maxC', delta: number) => {
    const raw = draft[field].trim();
    const fallback = field === 'minC' ? 10 : 20;
    const base = raw ? Number(raw) : fallback;
    const safe = Number.isFinite(base) ? base : fallback;
    const next = Math.max(-100, Math.min(100, safe + delta));
    onChange({ ...draft, [field]: String(next) });
  };

  const show = (...fields: ReviewField[]) => !reviewField || fields.includes(reviewField);
  return (
    <div className="stack">
      {errorText ? (
        <div className="info-banner error" role="alert">
          <span>{errorText}</span>
        </div>
      ) : null}

      {show("name") && <label className="form-field">
        <span className="form-label">
          <span>名称</span>
          <span className="form-hint tabular">{draft.name.trim().length}/200</span>
        </span>
        <input
          type="text"
          className="text-input"
          maxLength={200}
          disabled={disabled}
          value={draft.name}
          onChange={(e) => onChange({ ...draft, name: e.target.value })}
          placeholder="输入单品名称"
        />
      </label>}

      {show("category") && <div className="form-field">
        <span className="form-label">分类</span>
        <div className="chip-row">
          {GARMENT_CATEGORY_CATALOG.map((group) => (
            <button
              key={group.id}
              type="button"
              disabled={disabled}
              className={`chip ${draft.category === group.id ? 'selected' : ''}`}
              onClick={() => {
                const subExists = group.subcategories.some((s) => s.id === draft.subcategory);
                onChange({
                  ...draft,
                  category: group.id,
                  subcategory: subExists ? draft.subcategory : '',
                });
              }}
            >
              {group.label}
            </button>
          ))}
        </div>
      </div>}

      {show("category", "subcategory") && activeGroup && activeGroup.subcategories.length > 0 ? (
        <div className="form-field">
          <span className="form-label">
            <span>细分</span>
            {draft.subcategory ? (
              <button
                type="button"
                className="tap-link"
                disabled={disabled}
                onClick={() => onChange({ ...draft, subcategory: '' })}
              >
                清除
              </button>
            ) : null}
          </span>
          <div className="chip-row">
            {activeGroup.subcategories.map((sub) => (
              <button
                key={sub.id}
                type="button"
                disabled={disabled}
                className={`chip ${draft.subcategory === sub.id ? 'selected' : ''}`}
                onClick={() =>
                  onChange({
                    ...draft,
                    subcategory: draft.subcategory === sub.id ? '' : sub.id,
                  })
                }
              >
                {sub.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}

      {show("colors") && <div className="form-field">
        <span className="form-label">
          <span>颜色</span>
          <span className="form-hint">{draft.colors.mode === 'main_with_accent' ? '辅色 1–8 个' : draft.colors.mode === 'multicolor' ? '2–8 色' : '单色'}</span>
        </span>
        <div className="segmented" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
          {(
            [
              { value: 'single', label: '纯色' },
              { value: 'main_with_accent', label: '主色+辅色' },
              { value: 'multicolor', label: '多色' },
            ] as const
          ).map((mode) => (
            <button
              key={mode.value}
              type="button"
              disabled={disabled}
              className={`seg-btn ${draft.colors.mode === mode.value ? 'active' : ''}`}
              onClick={() => setColorMode(mode.value)}
            >
              {mode.label}
            </button>
          ))}
        </div>
        {draft.colors.mode === 'main_with_accent' ? (
          <div className="stack-sm">
            <div className="chip-row">
              <button type="button" disabled={disabled} className={`chip ${colorTarget === 'primary' ? 'selected' : ''}`} onClick={() => setColorTarget('primary')}>
                修改主色：{draft.colors.primary}
              </button>
              <button type="button" disabled={disabled} className={`chip ${colorTarget === 'accent' ? 'selected' : ''}`} onClick={() => setColorTarget('accent')}>
                增减辅色（{draft.colors.accents.length}/8）
              </button>
            </div>
            {draft.colors.accents.length === 0 ? (
              <p className="muted-note">请至少选择 1 个辅色后再保存。</p>
            ) : null}
          </div>
        ) : draft.colors.mode === 'multicolor' ? (
          <p className="muted-note">
            已选 {draft.colors.primaries.length}/8 色（至少保留 2 色）。
          </p>
        ) : null}
        <p className="muted-note">已选：{selectedColors.join(" / ") || "未标注"}</p>
        <div className="chip-row">{COLOR_HUE_GROUPS.map(g => <button key={g.id} type="button" disabled={disabled} className={`chip ${colorGroup === g.id ? "selected" : ""}`} onClick={() => setColorGroup(g.id)}>{g.label}</button>)}</div>
        <div className="swatch-grid">
          {COLOR_CATALOG.filter(c => COLOR_HUE_GROUPS.some(g => g.id === colorGroup && (g.colors as readonly string[]).includes(c.value))).map((entry) => {
            const swatch = COLOR_SWATCHES[entry.value];
            const isSelected = selectedColors.includes(entry.value);
            return (
              <button
                key={entry.value}
                type="button"
                disabled={disabled}
                className={`swatch-option ${isSelected ? 'selected' : ''}`}
                onClick={() => toggleColor(entry.value)}
              >
                <span
                  className="swatch-dot"
                  style={{
                    background: swatch?.bg ?? '#ccc',
                    borderColor: swatch?.border ?? 'var(--color-label-edge)',
                  }}
                />
                <span>{entry.value}</span>
              </button>
            );
          })}
        </div>
      </div>}

      {!reviewField && <><div className="form-field"><label className="form-label">商品官方色名（可选）</label><input className="text-input" maxLength={120} disabled={disabled} value={draft.productColorName ?? ""} onChange={e => onChange({...draft, productColorName:e.target.value})}/></div>
      <div className="form-field"><label className="form-label">商品官方色号（可选）</label><input className="text-input" maxLength={80} disabled={disabled} value={draft.productColorCode ?? ""} onChange={e => onChange({...draft, productColorCode:e.target.value})}/></div></>}
      {show("seasons") && <div className="form-field">
        <span className="form-label">季节</span>
        <div className="chip-row">
          {SEASON_CATALOG.map((season) => (
            <button
              key={season.value}
              type="button"
              disabled={disabled}
              className={`chip ${draft.seasons.includes(season.value) ? 'selected' : ''}`}
              onClick={() => toggleMulti('seasons', season.value)}
            >
              {season.label}
            </button>
          ))}
        </div>
      </div>}

      {show("styles") && <div className="form-field">
        <span className="form-label">风格</span>
        <div className="chip-row">
          {STYLE_CATALOG.map((style) => (
            <button
              key={style.value}
              type="button"
              disabled={disabled}
              className={`chip ${draft.styles.includes(style.value) ? 'selected' : ''}`}
              onClick={() => toggleMulti('styles', style.value)}
            >
              {style.label}
            </button>
          ))}
        </div>
      </div>}

      {show("temperatureRange") && <div className="form-field">
        <span className="form-label">
          <span>适穿温度（参考）</span>
          {draft.minC || draft.maxC ? (
            <button
              type="button"
              className="tap-link"
              disabled={disabled}
              onClick={() => onChange({ ...draft, minC: '', maxC: '' })}
            >
              置空
            </button>
          ) : null}
        </span>
        <span className="section-meta">随内搭、外搭、活动及个人体感而变化；无适穿温度的单品可置空。</span>
        <div className="stepper-grid">
          <div className="stepper">
            <button
              type="button"
              className="stepper-btn"
              aria-label="降低最低温度"
              disabled={disabled}
              onClick={() => stepTemp('minC', -1)}
            >
              <Minus size={15} />
            </button>
            <span className="stepper-val tabular">{draft.minC ? `${draft.minC}°C` : '未设'}</span>
            <button
              type="button"
              className="stepper-btn"
              aria-label="提高最低温度"
              disabled={disabled}
              onClick={() => stepTemp('minC', 1)}
            >
              <Plus size={15} />
            </button>
          </div>
          <div className="stepper">
            <button
              type="button"
              className="stepper-btn"
              aria-label="降低最高温度"
              disabled={disabled}
              onClick={() => stepTemp('maxC', -1)}
            >
              <Minus size={15} />
            </button>
            <span className="stepper-val tabular">{draft.maxC ? `${draft.maxC}°C` : '未设'}</span>
            <button
              type="button"
              className="stepper-btn"
              aria-label="提高最高温度"
              disabled={disabled}
              onClick={() => stepTemp('maxC', 1)}
            >
              <Plus size={15} />
            </button>
          </div>
        </div>
      </div>}

      {!reviewField && includeGarmentOnly ? (
        <>
          <div className="form-field">
            <span className="form-label">状态</span>
            <div className="segmented" style={{ gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' }}>
              {STATUS_ORDER.map((st) => (
                <button
                  key={st}
                  type="button"
                  disabled={disabled}
                  className={`seg-btn ${draft.status === st ? 'active' : ''}`}
                  onClick={() => onChange({ ...draft, status: st })}
                >
                  {GARMENT_STATUS_LABELS[st] ?? st}
                </button>
              ))}
            </div>
          </div>
        </>
      ) : null}

      <div className="detail-kv-grid">
        {show("material") && <label className="form-field">
          <span className="form-label">材质</span>
          <input
            type="text"
            className="text-input"
            maxLength={300}
            disabled={disabled}
            value={draft.material}
            onChange={(e) => onChange({ ...draft, material: e.target.value })}
            placeholder="例如：纯棉 / 羊绒"
          />
        </label>}
        {!reviewField && <label className="form-field">
          <span className="form-label">价格（元）</span>
          <input
            type="number"
            min="0"
            inputMode="decimal"
            className="text-input tabular"
            disabled={disabled}
            value={draft.price}
            onChange={(e) => onChange({ ...draft, price: e.target.value })}
            placeholder="可选"
          />
        </label>}
      </div>

      {!reviewField && <label className="form-field">
        <span className="form-label">
          <span>备注</span>
          <span className="form-hint tabular">{draft.notes.length}/4000</span>
        </span>
        <textarea
          className="text-area"
          maxLength={4000}
          disabled={disabled}
          value={draft.notes}
          onChange={(e) => onChange({ ...draft, notes: e.target.value })}
          placeholder="记录版型、养护或搭配心得"
        />
      </label>}
    </div>
  );
}
