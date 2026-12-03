import { useState, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { motion, AnimatePresence } from 'framer-motion';

interface MLPrediction {
  id: number;
  field_id: string;
  sensor_id: string | null;
  timestamp: string;
  crop_recommendation: string | null;
  crop_confidence: number | null;
  fertilizer_recommendation: string | null;
  fertilizer_source: 'ml' | 'rule_based';
  soil_state: string | null;
  soil_state_confidence: number | null;
  feature_snapshot: Record<string, unknown> | null;
}

interface MLAnalysisPanelProps {
  fieldId: string;
}

const SOIL_STATE_THEMES: Record<string, { color: string; bg: string; labelKey: string}> = {
  healthy:  { color: 'text-green-600',  bg: 'bg-green-50',  labelKey: 'ml.soilState.healthy' },
  moderate: { color: 'text-blue-600',   bg: 'bg-blue-50',   labelKey: 'ml.soilState.moderate' },
  poor:     { color: 'text-orange-600', bg: 'bg-orange-50', labelKey: 'ml.soilState.poor' },
  critical: { color: 'text-red-600',    bg: 'bg-red-50',    labelKey: 'ml.soilState.critical' },
};

// Модель отдаёт название культуры и удобрения латиницей — переводим известные, остальное как есть.
const CROP_KEYS = ['wheat', 'barley', 'rice', 'maize', 'chickpea', 'kidneybeans', 'soybean', 'sunflower'];
const FERTILIZER_KEYS = ['urea', 'dap', '17-17-17', '20-20'];

function ConfidenceBar({ value, color }: { value: number; color: string }) {
  const pct = Math.round(value * 100);
  return (
    <div className="flex items-center gap-2 mt-1.5">
      <div className="flex-1 h-1.5 bg-black/5 rounded-full overflow-hidden">
        <motion.div
          initial={{ width: 0 }}
          animate={{ width: `${pct}%` }}
          transition={{ duration: 0.8, ease: 'easeOut' }}
          className={`h-full rounded-full ${color}`}
        />
      </div>
      <span className="text-[10px] font-black text-[#86868b] tabular-nums w-8 text-right">{pct}%</span>
    </div>
  );
}

interface LabSnapshot {
  predicted_nitrogen_g_kg?: number | null;
  predicted_carbon_g_kg?: number | null;
  predicted_moisture_pct?: number | null;
  predicted_ph?: number | null;
  prediction_intervals_90?: Record<string, number>;
  satellite?: { smap_sm_surface?: number | null; ndvi?: number | null; ndvi_peak?: number | null };
  moisture_source?: 'sensor' | 'satellite';
  out_of_range_features?: string[];
  in_training_domain?: boolean;
  crop_features?: { ph?: number };
}

/** Оценки лабораторных свойств ± 90%-интервал, спутниковые входы и честные оговорки */
function LabEstimates({ snapshot }: { snapshot: LabSnapshot }) {
  const { t } = useTranslation();
  const iv = snapshot.prediction_intervals_90 ?? {};
  const rows = [
    { key: 'nitrogen', label: t('ml.nitrogen'), v: snapshot.predicted_nitrogen_g_kg, unit: ` ${t('ml.gkg')}`, d: 2 },
    { key: 'carbon', label: t('ml.carbon'), v: snapshot.predicted_carbon_g_kg, unit: ` ${t('ml.gkg')}`, d: 1 },
    { key: 'moisture', label: t('ml.moisture'), v: snapshot.predicted_moisture_pct, unit: '%', d: 1 },
    { key: 'ph', label: t('ml.calculatedPh'), v: snapshot.predicted_ph, unit: '', d: 2 },
  ].filter(r => r.v != null);
  if (!rows.length) return null;

  const sensorPh = snapshot.crop_features?.ph;
  const phGap = sensorPh != null && snapshot.predicted_ph != null && iv.ph != null
    ? Math.abs(sensorPh - snapshot.predicted_ph) > iv.ph : false;
  const sat = snapshot.satellite ?? {};
  const outOfRange = snapshot.out_of_range_features ?? [];

  return (
    <div className="flex flex-col gap-3">
      <span className="text-[9px] font-black uppercase tracking-[0.15em] text-[#1d1d1f]">{t('ml.labEstimates')}</span>
      <div className="grid grid-cols-2 gap-2">
        {rows.map(r => (
          <div key={r.key} className="bg-[#f5f5f7] rounded-xl p-2.5">
            <p className="text-[9px] font-bold text-[#86868b] uppercase tracking-wider">{r.label}</p>
            <p className="text-[14px] font-bold font-data text-[#1d1d1f] mt-0.5">
              {r.v!.toFixed(r.d)}{r.unit}
            </p>
            {iv[r.key] != null && (
              <p className="text-[9px] text-[#86868b] font-data">± {iv[r.key].toFixed(r.d)} · {t('ml.interval90')}</p>
            )}
          </div>
        ))}
      </div>
      {phGap && (
        <p className="text-[11px] text-amber-700 bg-amber-50 rounded-lg px-2.5 py-1.5 font-medium">
          {t('ml.phDrift', { sensor: sensorPh!.toFixed(2), model: snapshot.predicted_ph!.toFixed(2) })}
        </p>
      )}
      {(sat.ndvi != null || sat.smap_sm_surface != null) && (
        <p className="text-[10px] text-[#6e6e73] font-medium">
          {t('ml.satInputs', {
            ndvi: sat.ndvi?.toFixed(2) ?? '—',
            smap: sat.smap_sm_surface != null ? (sat.smap_sm_surface * 100).toFixed(1) : '—',
          })}
          {snapshot.moisture_source === 'satellite' && ` ${t('ml.moistureFromSat')}`}
        </p>
      )}
      {(snapshot.in_training_domain === false || outOfRange.length > 0) && (
        <p className="text-[10px] text-[#6e6e73] font-medium leading-relaxed">
          {snapshot.in_training_domain === false ? t('ml.outOfRegion') : t('ml.outOfRange', { list: outOfRange.join(', ') })}
        </p>
      )}
    </div>
  );
}

function FeatureSnapshot({ snapshot }: { snapshot: Record<string, unknown> }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const crops = snapshot.crop_features as Record<string, number> | undefined;
  if (!crops) return null;

  const items = [
    { key: 'nitrogen', label: 'N', unit: '' },
    { key: 'phosphorus', label: 'P', unit: '' },
    { key: 'potassium', label: 'K', unit: '' },
    { key: 'ph', label: 'pH', unit: '' },
    { key: 'humidity', label: t('ml.humidityShort'), unit: '%' },
    { key: 'temperature', label: t('ml.tempShort'), unit: '°' },
  ].filter(i => crops[i.key] !== undefined);

  return (
    <div>
      <button
        onClick={() => setOpen(v => !v)}
        className="flex items-center gap-1.5 text-[10px] font-black text-[#86868b] uppercase tracking-wider hover:text-[#1d1d1f] transition-colors"
      >
        {t('ml.modelDataTitle')}
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden"
          >
            <div className="grid grid-cols-3 gap-2 mt-3">
              {items.map(({ key, label, unit }) => (
                <div key={key} className="bg-[#f5f5f7] rounded-xl p-2.5 text-center">
                  <p className="text-[9px] font-bold text-[#86868b] uppercase tracking-wider">{label}</p>
                  <p className="text-[13px] font-bold font-data text-[#1d1d1f] mt-0.5">
                    {typeof crops[key] === 'number' ? (crops[key] as number).toFixed(1) : '—'}{unit}
                  </p>
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function MLAnalysisPanel({ fieldId }: MLAnalysisPanelProps) {
  const { t, i18n } = useTranslation();
  const [data, setData] = useState<MLPrediction | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState<Date | null>(null);

  const apiUrl = import.meta.env.VITE_API_URL || '';

  const fetchLatest = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`${apiUrl}/api/predictions/latest?field_id=${fieldId}`);
      if (res.status === 404) {
        setData(null);
        setError('no_data');
        return;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: MLPrediction = await res.json();
      setData(json);
      setLastRefresh(new Date());
    } catch (err) {
      setError('network');
    } finally {
      setLoading(false);
    }
  }, [fieldId, apiUrl]);

  const runInference = useCallback(async () => {
    setRunning(true);
    setError(null);
    try {
      const res = await fetch(`${apiUrl}/api/predictions/run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ field_id: fieldId }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error((body as { detail?: string }).detail || `HTTP ${res.status}`);
      }
      const json: MLPrediction = await res.json();
      setData(json);
      setLastRefresh(new Date());
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : t('ml.inferError'));
    } finally {
      setRunning(false);
    }
  }, [fieldId, apiUrl]);

  useEffect(() => {
    if (fieldId) fetchLatest();
  }, [fieldId, fetchLatest]);

  if (loading) {
    return (
      <div className="flex flex-col gap-4 p-6">
        {[1, 2, 3].map(i => (
          <div key={i} className="h-24 bg-black/5 rounded-2xl animate-pulse" style={{ animationDelay: `${i * 0.1}s` }} />
        ))}
      </div>
    );
  }

  if (error === 'no_data') {
    return (
      <div className="flex flex-col items-center justify-center h-full text-center p-10 gap-5">
        <div>
          <p className="text-[15px] font-bold text-[#1d1d1f]">{t('ml.notRunTitle')}</p>
          <p className="text-[12px] text-[#6e6e73] mt-1 font-medium leading-relaxed">
            {t('ml.notRunBody')}
          </p>
        </div>
        <button
          onClick={runInference}
          disabled={running}
          className="flex items-center gap-2 px-5 py-2.5 bg-[#f5f5f7] border border-black/10 text-[#1d1d1f] rounded-full text-[12px] font-bold hover:bg-black/5 active:scale-95 transition-all disabled:opacity-50"
        >
          {running ? t('ml.running') : t('ml.runAnalysis')}
        </button>
      </div>
    );
  }

  if (error === 'network') {
    return (
      <div className="flex flex-col items-center justify-center h-full text-center p-10 gap-4">
        <p className="text-[14px] font-bold">{t('ml.noServerTitle')}</p>
        <p className="text-[11px] text-[#6e6e73] font-medium">{t('ml.noServerBody')}</p>
        <button onClick={fetchLatest} className="flex items-center gap-2 px-4 py-2 bg-[#f5f5f7] rounded-full text-[12px] font-bold hover:bg-black/5 transition-all">
          {t('common.retry')}
        </button>
      </div>
    );
  }

  const soilKey = data?.soil_state?.toLowerCase() ?? '';
  const cropCode = data?.crop_recommendation?.toLowerCase() ?? '';
  const cropLabel = CROP_KEYS.includes(cropCode) ? t(`ml.crops.${cropCode}`) : data?.crop_recommendation;
  const fertCode = data?.fertilizer_recommendation?.toLowerCase() ?? '';
  const fertLabel = FERTILIZER_KEYS.includes(fertCode) ? t(`ml.ferts.${fertCode}`) : data?.fertilizer_recommendation;
  const soilTheme = SOIL_STATE_THEMES[soilKey] ?? SOIL_STATE_THEMES.moderate;

  return (
    <div className="flex flex-col gap-4 p-5 pb-8 overflow-y-auto h-full scrollbar-hide">
      {/* Header */}
      <div className="flex items-center justify-between px-1 mb-1">
        <div className="flex items-center gap-2.5">
          <span className="text-[11px] font-black text-[#1d1d1f] uppercase tracking-wider">{t('ml.panelTitle')}</span>
        </div>
        <div className="flex items-center gap-2">
          {lastRefresh && (
            <span className="text-[9px] text-[#86868b] font-bold uppercase tracking-wider hidden sm:block">
              {lastRefresh.toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
          <button
            onClick={fetchLatest}
            disabled={loading}
            title={t('ml.refreshTitle')}
            className="px-2.5 py-1 hover:bg-black/5 rounded-lg text-[11px] font-semibold text-[#0071e3]"
          >
            {t('common.refresh')}
          </button>
        </div>
      </div>

      {/* Soil State Card */}
      {data?.soil_state && (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className={`rounded-2xl border p-5 ${soilTheme.bg} border-black/5`}
        >
          <div className="flex items-start gap-4">
            <div className="flex-1 min-w-0">
              <span className={`text-[9px] font-black uppercase tracking-[0.15em] px-2 py-0.5 rounded-md bg-white/60 ${soilTheme.color}`}>
                {t('ml.soilStateCaption')}
              </span>
              <p className="text-[15px] font-bold text-[#1d1d1f] mt-1.5 capitalize">{t(soilTheme.labelKey)}</p>
              {data.soil_state_confidence !== null && (
                <ConfidenceBar
                  value={data.soil_state_confidence}
                  color={
                    soilKey === 'healthy' ? 'bg-green-500' :
                    soilKey === 'moderate' ? 'bg-blue-500' :
                    soilKey === 'poor' ? 'bg-orange-500' : 'bg-red-500'
                  }
                />
              )}
            </div>
          </div>
        </motion.div>
      )}

      {data?.feature_snapshot && (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.03 }}
          className="rounded-2xl border border-black/5 bg-white p-5 shadow-sm"
        >
          <LabEstimates snapshot={data.feature_snapshot as LabSnapshot} />
        </motion.div>
      )}

      {/* Crop Recommendation */}
      {data?.crop_recommendation && (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.05 }}
          className="rounded-2xl border border-black/5 bg-white p-5 shadow-sm"
        >
          <div className="flex items-start gap-4">
            <div className="flex-1 min-w-0">
              <span className="text-[9px] font-black uppercase tracking-[0.15em] text-green-600 px-2 py-0.5 rounded-md bg-green-50">
                {t('ml.recommendedCrop')}
              </span>
              <p className="text-[15px] font-bold text-[#1d1d1f] mt-1.5">{cropLabel}</p>
              {data.crop_confidence !== null && (
                <ConfidenceBar value={data.crop_confidence} color="bg-green-500" />
              )}
            </div>
          </div>
        </motion.div>
      )}

      {/* Fertilizer Recommendation */}
      {data?.fertilizer_recommendation && (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.1 }}
          className="rounded-2xl border border-black/5 bg-white p-5 shadow-sm"
        >
          <div className="flex items-start gap-4">
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2 mb-1.5">
                <span className="text-[9px] font-black uppercase tracking-[0.15em] text-purple-600 px-2 py-0.5 rounded-md bg-purple-50">
                  {t('ml.fertilizer')}
                </span>
                <span className={`text-[8px] font-black uppercase px-1.5 py-0.5 rounded ${
                  data.fertilizer_source === 'ml'
                    ? 'bg-purple-100 text-purple-600'
                    : 'bg-[#f5f5f7] text-[#86868b]'
                }`}>
                  {data.fertilizer_source === 'ml' ? 'ML' : t('ml.rules')}
                </span>
              </div>
              <p className="text-[14px] font-bold text-[#1d1d1f]">{fertLabel}</p>
            </div>
          </div>
        </motion.div>
      )}

      {/* Feature Snapshot (collapsible) */}
      {data?.feature_snapshot && (
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.15 }}
          className="rounded-2xl border border-black/5 bg-white p-5 shadow-sm"
        >
          <FeatureSnapshot snapshot={data.feature_snapshot} />
        </motion.div>
      )}

      {/* Re-run inference */}
      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.2 }}
        className="rounded-2xl border border-black/5 bg-[#f5f5f7] p-5 flex flex-col gap-3"
      >
        <div className="flex items-center gap-2">
          <p className="text-[11px] text-[#6e6e73] leading-relaxed font-medium">
            {t('ml.recalcHint')}
          </p>
        </div>
        <button
          onClick={runInference}
          disabled={running}
          className="flex items-center justify-center gap-2 w-full py-2.5 bg-[#1d1d1f] text-white rounded-xl text-[12px] font-bold uppercase tracking-widest hover:bg-black transition-all shadow-lg active:scale-95 disabled:opacity-50"
        >
          {running ? t('ml.inference') : t('ml.recalc')}
        </button>
        {error && error !== 'no_data' && error !== 'network' && (
          <p className="text-[11px] text-red-500 font-medium text-center">{error}</p>
        )}
      </motion.div>

      {/* Footer */}
      <div className="flex items-center gap-2 px-1">
        <p className="text-[10px] text-[#6e6e73] font-medium">
          {t('ml.modelsNote')}
        </p>
      </div>
      {data?.timestamp && (
        <p className="text-[9px] text-[#86868b] font-bold text-center uppercase tracking-wider -mt-2">
          {t('ml.lastForecast', { date: new Date(data.timestamp).toLocaleString(i18n.language, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) })}
        </p>
      )}
    </div>
  );
}
