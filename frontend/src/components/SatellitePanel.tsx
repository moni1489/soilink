import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

type Point = [string, number | null];

interface Comparison {
  n: number;
  verdict: 'agree' | 'offset' | 'diverge' | 'insufficient';
  series: [string, number, number][];
  r?: number | null;
  r_change?: number | null;
  bias?: number;
  rmse?: number;
  suggested_offset?: number;
}

type Layer = 'smap_surface' | 'smap_rootzone';

interface SensorReport {
  sensor_id: string;
  name: string;
  depth_cm: number | null;
  primary_layer: Layer;
  days_with_data: number;
  comparison: Record<Layer, Comparison>;
}

interface SatelliteReport {
  available: boolean;
  reason?: string;
  days: number;
  smap_pixel_km: number;
  smap_surface: Point[];
  smap_rootzone: Point[];
  ndvi: [string, number][];
  latest: {
    smap_surface: number | null;
    smap_rootzone: number | null;
    ndvi: number | null;
    ndvi_date: string | null;
    ndvi_peak_12m: number | null;
  };
  sensors: SensorReport[];
}

// Первые два слота категориальной палитры (проверены на дальтонизм как пара)
const SENSOR_COLOR = '#257de0';
const SMAP_COLOR = '#f47230';

const VERDICT_STYLE: Record<Comparison['verdict'], string> = {
  agree: 'bg-green-50 text-green-700',
  offset: 'bg-amber-50 text-amber-700',
  diverge: 'bg-red-50 text-red-700',
  insufficient: 'bg-[#f5f5f7] text-[#6e6e73]',
};

interface Series { name: string; color: string; points: Point[] }

/** Линии на одной оси с перекрестием и подсказкой. Пропуски (null) рвут линию. */
function LineChart({ series, unit, digits = 1, height = 150 }: { series: Series[]; unit: string; digits?: number; height?: number }) {
  const { i18n } = useTranslation();
  const [hover, setHover] = useState<number | null>(null);
  const W = 340, H = height, L = 30, R = 8, T = 8, B = 20;
  const dates = useMemo(() => [...new Set(series.flatMap(s => s.points.map(p => p[0])))].sort(), [series]);
  const vals = series.flatMap(s => s.points.map(p => p[1]).filter((v): v is number => v != null));
  if (dates.length < 2 || !vals.length) return null;

  const lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = (hi - lo) * 0.1 || 1;
  const y0 = lo - pad, y1 = hi + pad;
  const x = (d: string) => L + (dates.indexOf(d) / (dates.length - 1)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - y0) / (y1 - y0)) * (H - T - B);
  const ticks = [0, 1, 2].map(i => y0 + ((y1 - y0) * (i + 0.5)) / 3);
  const fmtDate = (d: string) => new Date(d).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short' });

  const path = (pts: Point[]) => {
    const byDate = new Map(pts);
    let d = '', pen = false;
    for (const date of dates) {
      const v = byDate.get(date);
      if (v == null) { if (!byDate.has(date)) continue; pen = false; continue; }
      d += `${pen ? 'L' : 'M'}${x(date).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    }
    return d;
  };

  const hd = hover != null ? dates[hover] : null;
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img"
        onMouseLeave={() => setHover(null)}
        onMouseMove={e => {
          const r = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          setHover(Math.max(0, Math.min(dates.length - 1, Math.round(((px - L) / (W - L - R)) * (dates.length - 1)))));
        }}>
        {ticks.map(v => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="#000" strokeOpacity={0.06} />
            <text x={L - 4} y={y(v) + 3} textAnchor="end" fontSize={9} fill="#86868b">{v.toFixed(digits)}</text>
          </g>
        ))}
        {[0, Math.floor((dates.length - 1) / 2), dates.length - 1].map((i, k) => (
          <text key={i} x={x(dates[i])} y={H - 5} fontSize={9} fill="#86868b" textAnchor={k === 0 ? 'start' : k === 2 ? 'end' : 'middle'}>{fmtDate(dates[i])}</text>
        ))}
        {series.map(s => (
          <path key={s.name} d={path(s.points)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        ))}
        {hd && (
          <>
            <line x1={x(hd)} x2={x(hd)} y1={T} y2={H - B} stroke="#1d1d1f" strokeOpacity={0.25} />
            {series.map(s => {
              const v = new Map(s.points).get(hd);
              return v == null ? null : <circle key={s.name} cx={x(hd)} cy={y(v)} r={4} fill={s.color} stroke="#fff" strokeWidth={2} />;
            })}
          </>
        )}
      </svg>
      {hd && (
        <div className="absolute top-0 right-0 bg-white/95 border border-black/10 rounded-lg px-2 py-1 text-[10px] shadow-sm pointer-events-none">
          <p className="font-bold text-[#1d1d1f]">{fmtDate(hd)}</p>
          {series.map(s => {
            const v = new Map(s.points).get(hd);
            return (
              <p key={s.name} className="text-[#1d1d1f] flex items-center gap-1">
                <span className="inline-block w-2 h-0.5" style={{ background: s.color }} />
                {s.name}: <span className="font-data font-semibold">{v == null ? '—' : `${v.toFixed(digits)}${unit}`}</span>
              </p>
            );
          })}
        </div>
      )}
      {series.length > 1 && (
        <div className="flex gap-3 mt-1 text-[10px] text-[#6e6e73] font-medium">
          {series.map(s => (
            <span key={s.name} className="flex items-center gap-1">
              <span className="inline-block w-3 h-0.5 rounded" style={{ background: s.color }} />{s.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="bg-[#f5f5f7] rounded-xl p-3">
      <p className="text-[9px] font-bold text-[#86868b] uppercase tracking-wider">{label}</p>
      <p className="text-[16px] font-bold font-data text-[#1d1d1f] mt-0.5">{value}</p>
      {sub && <p className="text-[9px] text-[#86868b] font-medium mt-0.5">{sub}</p>}
    </div>
  );
}

function SensorComparison({ sensor, report }: { sensor: SensorReport; report: SatelliteReport }) {
  const { t } = useTranslation();
  const [layer, setLayer] = useState<Layer>(sensor.primary_layer);
  const c = sensor.comparison[layer];
  const fmt = (v: number | null | undefined, d = 2) => (v == null ? '—' : v.toFixed(d));

  const series: Series[] = [
    { name: t('sat.sensor'), color: SENSOR_COLOR, points: c.series.map(([d, s]) => [d, s]) },
    { name: t(`sat.${layer}`), color: SMAP_COLOR, points: report[layer] },
  ];

  return (
    <div className="rounded-2xl border border-black/5 bg-white p-4 shadow-sm flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-[13px] font-bold text-[#1d1d1f] truncate">{sensor.name}</p>
          <p className="text-[10px] text-[#86868b] font-medium">
            {sensor.depth_cm != null ? t('sat.depth', { cm: sensor.depth_cm }) : t('sat.depthUnknown')} · {t('sat.daysWithData', { n: sensor.days_with_data })}
          </p>
        </div>
        <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md whitespace-nowrap ${VERDICT_STYLE[c.verdict]}`}>
          {t(`sat.verdict.${c.verdict}`)}
        </span>
      </div>

      <div className="flex bg-[#f5f5f7] p-0.5 rounded-lg self-start">
        {(['smap_surface', 'smap_rootzone'] as Layer[]).map(l => (
          <button key={l} onClick={() => setLayer(l)}
            className={`px-2.5 py-1 rounded-md text-[10px] font-semibold ${layer === l ? 'bg-white shadow-sm text-[#1d1d1f]' : 'text-[#6e6e73]'}`}>
            {t(`sat.${l}`)}{l === sensor.primary_layer ? ' •' : ''}
          </button>
        ))}
      </div>

      <LineChart series={series} unit="%" />

      {c.verdict === 'insufficient' ? (
        <p className="text-[11px] text-[#6e6e73] font-medium leading-relaxed">{t('sat.insufficientBody', { n: c.n })}</p>
      ) : (
        <>
          <dl className="grid grid-cols-4 gap-2 text-center">
            {[
              ['sat.pairs', String(c.n)],
              ['sat.r', fmt(c.r)],
              ['sat.rChange', fmt(c.r_change)],
              ['sat.bias', `${c.bias! > 0 ? '+' : ''}${fmt(c.bias, 1)}`],
            ].map(([k, v]) => (
              <div key={k} className="bg-[#f5f5f7] rounded-lg py-1.5" title={t(`${k}Hint`)}>
                <dt className="text-[8px] font-bold text-[#86868b] uppercase tracking-wider">{t(k)}</dt>
                <dd className="text-[12px] font-bold font-data text-[#1d1d1f]">{v}</dd>
              </div>
            ))}
          </dl>
          <p className="text-[11px] text-[#1d1d1f] font-medium leading-relaxed">
            {t(`sat.verdictBody.${c.verdict}`, { offset: c.suggested_offset, rmse: c.rmse })}
          </p>
        </>
      )}
    </div>
  );
}

export function SatellitePanel({ fieldId }: { fieldId: string }) {
  const { t, i18n } = useTranslation();
  const [data, setData] = useState<SatelliteReport | null>(null);
  const [state, setState] = useState<'loading' | 'error' | 'ready'>('loading');

  useEffect(() => {
    // Смена поля перемонтирует панель (key в DashboardPage) — сброс состояния не нужен
    let alive = true;
    fetch(`${import.meta.env.VITE_API_URL || ''}/api/fields/${fieldId}/satellite`)
      .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
      .then(json => { if (alive) { setData(json); setState('ready'); } })
      .catch(() => alive && setState('error'));
    return () => { alive = false; };
  }, [fieldId]);

  if (state === 'loading') {
    return (
      <div className="flex flex-col gap-3">
        <p className="text-[11px] text-[#86868b] font-medium">{t('sat.loading')}</p>
        {[1, 2].map(i => <div key={i} className="h-28 bg-black/5 rounded-2xl animate-pulse" />)}
      </div>
    );
  }
  if (state === 'error' || !data) {
    return <p className="text-[12px] text-[#6e6e73] font-medium p-4 text-center">{t('sat.error')}</p>;
  }
  if (!data.available) {
    return <p className="text-[12px] text-[#6e6e73] font-medium p-4 text-center">{t('sat.noCoordinates')}</p>;
  }

  const L = data.latest;
  const pct = (v: number | null) => (v == null ? '—' : `${v.toFixed(1)}%`);
  const ndviDate = L.ndvi_date && new Date(L.ndvi_date).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short' });

  return (
    <div className="flex flex-col gap-4">
      <div className="px-1">
        <p className="text-[11px] font-black text-[#1d1d1f] uppercase tracking-wider">{t('sat.title')}</p>
        <p className="text-[10px] text-[#86868b] font-medium mt-0.5">NASA SMAP L4 · MODIS NDVI · NASA GIBS</p>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <Tile label={t('sat.smap_surface')} value={pct(L.smap_surface)} sub={t('sat.volumetric')} />
        <Tile label={t('sat.smap_rootzone')} value={pct(L.smap_rootzone)} sub={t('sat.volumetric')} />
        <Tile label="NDVI" value={L.ndvi == null ? '—' : L.ndvi.toFixed(2)} sub={ndviDate ? t('sat.composite', { date: ndviDate }) : undefined} />
        <Tile label={t('sat.ndviPeak')} value={L.ndvi_peak_12m == null ? '—' : L.ndvi_peak_12m.toFixed(2)} sub={t('sat.last12m')} />
      </div>

      <div className="rounded-2xl border border-black/5 bg-white p-4 shadow-sm">
        <p className="text-[12px] font-bold text-[#1d1d1f] mb-2">{t('sat.smapTitle', { days: data.days })}</p>
        <LineChart unit="%" series={[
          { name: t('sat.smap_surface'), color: SENSOR_COLOR, points: data.smap_surface },
          { name: t('sat.smap_rootzone'), color: SMAP_COLOR, points: data.smap_rootzone },
        ]} />
      </div>

      <div className="px-1">
        <p className="text-[11px] font-black text-[#1d1d1f] uppercase tracking-wider">{t('sat.compareTitle')}</p>
        <p className="text-[10px] text-[#6e6e73] font-medium mt-0.5 leading-relaxed">{t('sat.compareHint', { km: data.smap_pixel_km })}</p>
      </div>
      {data.sensors.length ? (
        data.sensors.map(s => <SensorComparison key={s.sensor_id} sensor={s} report={data} />)
      ) : (
        <p className="text-[11px] text-[#6e6e73] font-medium px-1">{t('sat.noSensorData', { days: data.days })}</p>
      )}

      {data.ndvi.length > 1 && (
        <div className="rounded-2xl border border-black/5 bg-white p-4 shadow-sm">
          <p className="text-[12px] font-bold text-[#1d1d1f] mb-2">{t('sat.ndviTitle')}</p>
          <LineChart unit="" digits={2} series={[{ name: 'NDVI', color: SENSOR_COLOR, points: data.ndvi }]} />
        </div>
      )}
    </div>
  );
}
