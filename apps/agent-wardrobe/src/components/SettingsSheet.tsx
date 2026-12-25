import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { APP_DATA_MODE, APP_GIT_COMMIT, APP_RELEASE_VERSION, dataSource, invalidateAllWardrobeQueries } from '../data';
import { copyText, makeMutationId } from '../utils/helpers';
import { COMMON_PROMPTS } from '../utils/prompts';
import { CheckCircle2, Copy, WifiOff } from './Icons';
import {collectWeatherAttribution,weatherCards} from "../utils/weatherForecast";
import {matchedAirQuality,uvMeter,WHO_UV_ATTRIBUTION} from "../utils/weatherAirQuality";
import type {TodayView,WeatherAttribution} from "../contract";
import {WeatherAttributionDetails} from "./WeatherForecastCards";
import { OverlaySheet } from './UiPrimitives';

const MODE_LABELS = {
  mock: '本地模拟',
  muse: 'Muse 空间',
  dot: 'Dot Site',
} as const;

export function SettingsSheet({
  open,
  onClose,
  syncVersion,
  lastSyncedAt,
  onConnected,
  onToast,
}: {
  open: boolean;
  onClose: () => void;
  syncVersion: number | null;
  lastSyncedAt: string;
  onConnected?: () => void;
  onToast: (text: string, kind?: 'info' | 'success' | 'warn' | 'error') => void;
}) {
  const qc = useQueryClient();
  const [tokenInput, setTokenInput] = useState('');
  const [savingToken, setSavingToken] = useState(false);

  const statusQuery = useQuery({
    queryKey: ['connection'],
    enabled: open,
    queryFn: () => dataSource.getConnectionStatus(),
  });

  const weatherMetaQuery=useQuery({queryKey:['today'],enabled:open&&statusQuery.data?.connected===true,queryFn:()=>dataSource.getToday(),staleTime:60_000});
  // Detail data are lazy. Include AQI/UV attribution only if this verified day's
  // details are already cached; opening settings never requests another provider.
  const weatherExtra:WeatherAttribution[]=[];
  if(weatherMetaQuery.data)for(const card of weatherCards(weatherMetaQuery.data)){
    const cached=qc.getQueryData<TodayView>(['today',card.date,'weather-detail']);
    const detail=cached?.weatherDetail;
    if(cached?.date!==card.date||!detail||detail.date!==card.date||detail.city!==card.city||detail.locationId!==card.locationId)continue;
    const aqi=matchedAirQuality(detail,card,weatherMetaQuery.data.date);
    if(aqi)weatherExtra.push(aqi.attribution);
    if(uvMeter(detail.daily?.uvIndex))weatherExtra.push(WHO_UV_ATTRIBUTION);
  }
  const weatherSources=collectWeatherAttribution(weatherMetaQuery.data,weatherExtra);

  const handleSaveToken = async () => {
    if (!dataSource.saveConnectionToken) return;
    const trimmed = tokenInput.trim();
    if (!trimmed) {
      onToast('请先输入连接 Token', 'warn');
      return;
    }
    setSavingToken(true);
    try {
      const res = await dataSource.saveConnectionToken({
        token: trimmed,
        clientMutationId: makeMutationId('tok'),
      });
      setTokenInput('');
      qc.setQueryData(['connection'], res.status);
      await invalidateAllWardrobeQueries(qc);
      onConnected?.();
      onToast('服务器连接成功，Token 已安全保存', 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '连接失败，请核对 Token', 'error');
    } finally {
      setSavingToken(false);
    }
  };

  const status = statusQuery.data;

  return (
    <OverlaySheet open={open} title="设置与连接" onClose={onClose}>
      <div className="stack">
        <section className="card-compact stack-sm">
          <div className="row-between">
            <span style={{ fontSize: 15, fontWeight: 700 }}>连接状态</span>
            <span className={`badge ${status?.connected ? 'badge-success' : 'badge-danger'}`}>
              {status?.connected ? (
                <>
                  <CheckCircle2 size={13} /> 已连接
                </>
              ) : (
                <>
                  <WifiOff size={13} /> 未连接
                </>
              )}
            </span>
          </div>
          <div className="detail-kv-grid">
            <div className="detail-kv">
              <span className="detail-kv-k">运行模式</span>
              <span className="detail-kv-v">{MODE_LABELS[APP_DATA_MODE]}</span>
            </div>
            <div className="detail-kv">
              <span className="detail-kv-k">衣橱别名</span>
              <span className="detail-kv-v">{status?.wardrobeAlias ?? '—'}</span>
            </div>
            <div className="detail-kv">
              <span className="detail-kv-k">数据版本</span>
              <span className="detail-kv-v tabular">
                {syncVersion ?? status?.syncVersion ?? '—'}
              </span>
            </div>
            <div className="detail-kv">
              <span className="detail-kv-k">最近同步</span>
              <span className="detail-kv-v tabular">
                {lastSyncedAt || (status?.lastSyncedAt ? status.lastSyncedAt.slice(11, 19) : '—')}
              </span>
            </div>
            <div className="detail-kv">
              <span className="detail-kv-k">前端版本</span>
              <span className="detail-kv-v tabular" title={`${APP_RELEASE_VERSION} (${APP_GIT_COMMIT})`}>
                {APP_RELEASE_VERSION}
              </span>
            </div>
            <div className="detail-kv">
              <span className="detail-kv-k">云端版本</span>
              <span className="detail-kv-v tabular" title={status?.gitCommit ? `${status.releaseVersion ?? '—'} (${status.gitCommit.slice(0, 7)})` : undefined}>
                {status?.releaseVersion ?? '—'}
              </span>
            </div>
          </div>
          {status?.connected && status.releaseVersion && status.releaseVersion !== APP_RELEASE_VERSION ? (
            <div className="row" style={{ paddingTop: 4 }}>
              <span className="badge badge-warn">可对齐至 {status.releaseVersion}</span>
            </div>
          ) : null}
          {status?.scopes && status.scopes.length > 0 ? (
            <div className="row" style={{ flexWrap: 'wrap', paddingTop: 4 }}>
              <span className="section-meta">已授权：</span>
              {status.scopes.map((sc) => (
                <span key={sc} className="badge badge-neutral">
                  {sc}
                </span>
              ))}
            </div>
          ) : null}
        </section>

        {APP_DATA_MODE === 'muse' ? (
          <section className="card-compact stack">
            <div>
              <h3 style={{ margin: '0 0 4px', fontSize: 15, fontWeight: 700 }}>连接服务器</h3>
              <p className="muted-note">
                填写专用于本空间的 Grant Token。提交后仅保存在空间后端，页面永远不会回读明文。
              </p>
            </div>
            <input
              type="password"
              className="text-input"
              autoComplete="new-password"
              value={tokenInput}
              disabled={savingToken}
              onChange={(e) => setTokenInput(e.target.value)}
              placeholder="粘贴连接 Token（保存后自动清空）"
            />
            <button
              type="button"
              className="btn btn-primary btn-block"
              disabled={savingToken}
              onClick={() => void handleSaveToken()}
            >
              {savingToken ? '验证并保存中…' : '保存并测试连接'}
            </button>
          </section>
        ) : null}

        <section className="stack-sm">
          <div style={{ padding: '0 2px' }}>
            <h3 style={{ margin: '0 0 2px', fontSize: 15, fontWeight: 700 }}>常用对话指令</h3>
            <p className="muted-note">录入、抠图、买前评估与推荐在对话里完成，点击即可复制。</p>
          </div>
          {COMMON_PROMPTS.map((tpl) => (
            <div key={tpl.id} className="prompt-item">
              <div className="prompt-head">
                <span style={{ fontSize: 14, fontWeight: 600 }}>{tpl.label}</span>
                <button
                  type="button"
                  className="btn btn-ai btn-sm"
                  onClick={async () => {
                    const ok = await copyText(tpl.prompt);
                    onToast(ok ? `已复制「${tpl.label}」指令` : '复制失败，请手动复制', ok ? 'success' : 'warn');
                  }}
                >
                  <Copy size={13} />
                  <span>复制</span>
                </button>
              </div>
              <div className="section-meta">{tpl.description}</div>
              <p className="prompt-text">{tpl.prompt}</p>
            </div>
          ))}
        </section>
        {weatherSources.length>0&&<section className="card-compact stack-sm"><span className="section-title">天气数据来源与许可</span><WeatherAttributionDetails entries={weatherSources}/></section>}
      </div>
    </OverlaySheet>
  );
}
