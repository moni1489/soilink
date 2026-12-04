import { useState, useMemo, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import {
  format, startOfToday, addDays, startOfWeek, eachDayOfInterval,
  isSameDay, isToday as isDateToday, startOfDay
} from 'date-fns';
import { useTranslation } from 'react-i18next';
import type { TaskStatus, TaskType, WateringEvent } from '@/types';
import { generateTasks, fields } from '@/data/mockData';
import { useUser } from '@/auth/useAuth';
import { contractors, findAccount } from '@/auth/accounts';
import { useDateLocale } from '@/i18n';
import { formatAmount } from '@/i18n/format';
import {
  ROLES, TASK_TYPE_KEYS, canViewTask, canViewField, canPlanTask,
  canOperateTask, canConfirmTask, levelOf,
} from '@/auth/roles';

// Цвет типа работ — полоской слева в карточке задачи
const TYPE_STYLE: Record<TaskType, { bar: string }> = {
  water:      { bar: 'bg-blue-500' },
  fertilizer: { bar: 'bg-green-500' },
  protection: { bar: 'bg-amber-500' },
};

const STATUS_TINT: Record<TaskStatus, string> = {
  scheduled:   'bg-[#f5f5f7] text-[#6e6e73]',
  in_progress: 'bg-blue-50 text-blue-600',
  completed:   'bg-green-50 text-green-600',
  missed:      'bg-red-50 text-red-600',
};

const STATUS_ORDER: TaskStatus[] = ['scheduled', 'in_progress', 'completed', 'missed'];

export function SchedulePage() {
  const { t } = useTranslation();
  const dateLocale = useDateLocale();
  const fieldName = (id: string) => {
    const field = fields.find(f => f.id === id);
    return field ? t(field.shortKey) : id;
  };
  const user = useUser();
  const level = levelOf(user);
  const isContractor = level === 'contractor';

  const [tasks, setTasks] = useState<WateringEvent[]>(generateTasks);
  const [fieldFilter, setFieldFilter] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState(startOfToday());
  const [showAddModal, setShowAddModal] = useState(false);

  const plannableTypes = ROLES[user.role].domains;
  const visibleTasks = useMemo(() => tasks.filter(t => canViewTask(user, t)), [tasks, user]);
  // Подрядчик видит только поля, на которых у него есть задания
  const visibleFields = useMemo(() => fields.filter(f =>
    isContractor ? visibleTasks.some(t => t.fieldId === f.id) : canViewField(user, f.id)
  ), [user, isContractor, visibleTasks]);

  const filteredTasks = useMemo(() =>
    fieldFilter ? visibleTasks.filter(t => t.fieldId === fieldFilter) : visibleTasks,
  [visibleTasks, fieldFilter]);

  const calendarDays = useMemo(() => {
    const start = startOfWeek(selectedDate, { locale: dateLocale });
    return eachDayOfInterval({ start, end: addDays(start, 6) });
  }, [selectedDate, dateLocale]);

  const dailyTasks = useMemo(() =>
    filteredTasks.filter(t => isSameDay(t.date, selectedDate)).sort((a, b) => a.date.getTime() - b.date.getTime()),
  [filteredTasks, selectedDate]);

  const updateTask = (id: string, patch: Partial<WateringEvent>) =>
    setTasks(prev => prev.map(t => t.id === id ? { ...t, ...patch } : t));
  const deleteTask = (id: string) => setTasks(prev => prev.filter(t => t.id !== id));

  const accessNote = isContractor
    ? t('schedule.hintContractor', { company: user.companyKey ? t(user.companyKey) : '' })
    : level === 'field'
      ? t('schedule.hintField', {
          role: t(ROLES[user.role].labelKey),
          fields: visibleFields.map(f => fieldName(f.id)).join(', '),
        })
      : level === 'specialist'
        ? t('schedule.hintSpecialist', {
            role: t(ROLES[user.role].labelKey),
            types: plannableTypes.map(type => t(TASK_TYPE_KEYS[type])).join(', '),
          })
        : t('schedule.hintFull');

  return (
    <div className="h-full flex flex-col bg-[#f5f5f7]">
      {/* Header */}
      <div className="px-4 sm:px-8 py-5 sm:py-8 bg-white border-b border-black/5 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div className="flex flex-col gap-1 min-w-0">
          <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#1d1d1f]">{isContractor ? t('schedule.titleContractor') : t('schedule.title')}</h1>
          <p className="text-[12px] sm:text-[13px] text-[#6e6e73] font-medium flex items-center gap-2">
            {t('schedule.todayIs', { date: format(new Date(), 'd MMMM yyyy', { locale: dateLocale }) })}
          </p>
          <p className="text-[11px] text-[#86868b] font-medium flex items-center gap-1.5 mt-1">
            {accessNote}
          </p>
        </div>

        {plannableTypes.length > 0 && (
          <button onClick={() => setShowAddModal(true)}
            className="flex items-center justify-center gap-2 px-5 py-2.5 bg-[#0071e3] text-white rounded-xl text-[13px] font-bold shadow-sm hover:bg-[#0077ed] transition-all w-full sm:w-auto flex-shrink-0"
          >
            {t('schedule.createTask')}
          </button>
        )}
      </div>

      {/* Weekly Planner Strip */}
      <div className="px-4 sm:px-8 py-4 sm:py-6 bg-white border-b border-black/5 flex-shrink-0">
         <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4 sm:mb-6">
            <div className="flex items-center gap-4">
               <h2 className="text-[13px] sm:text-[15px] font-bold text-[#1d1d1f] uppercase tracking-wider">
                  {format(selectedDate, 'LLLL yyyy', { locale: dateLocale })}
               </h2>
               <div className="flex gap-1">
                  <button onClick={() => setSelectedDate(addDays(selectedDate, -7))} aria-label={t('schedule.prevWeek')} className="px-2.5 py-1 hover:bg-black/5 rounded-lg text-[14px] font-semibold">‹</button>
                  <button onClick={() => setSelectedDate(addDays(selectedDate, 7))} aria-label={t('schedule.nextWeek')} className="px-2.5 py-1 hover:bg-black/5 rounded-lg text-[14px] font-semibold">›</button>
               </div>
            </div>
            <div className="flex gap-2 overflow-x-auto scrollbar-hide">
               {visibleFields.length > 1 && (
                 <button onClick={() => setFieldFilter(null)}
                   className={`flex-shrink-0 text-[11px] font-bold px-3 py-1.5 rounded-lg transition-all border ${fieldFilter === null ? 'bg-[#1d1d1f] text-white border-black' : 'bg-[#f5f5f7] text-[#6e6e73] border-black/5'}`}
                 >
                   {t('common.allFields')}
                 </button>
               )}
               {visibleFields.map(f => (
                 <button key={f.id} onClick={() => setFieldFilter(f.id)}
                   className={`flex-shrink-0 text-[11px] font-bold px-3 py-1.5 rounded-lg transition-all border ${fieldFilter === f.id || visibleFields.length === 1 ? 'bg-[#1d1d1f] text-white border-black' : 'bg-[#f5f5f7] text-[#6e6e73] border-black/5'}`}
                 >
                   {fieldName(f.id)}
                 </button>
               ))}
            </div>
         </div>

         <div className="grid grid-cols-7 gap-1.5 sm:gap-3">
            {calendarDays.map((day, i) => {
              const isSel = isSameDay(day, selectedDate);
              const isTod = isDateToday(day);
              const hasTasks = filteredTasks.some(t => isSameDay(t.date, day));
              return (
                 <button key={i} onClick={() => setSelectedDate(day)}
                   className={`flex flex-col items-center p-1.5 sm:p-3 rounded-lg sm:rounded-xl border transition-all ${isSel ? 'bg-[#0071e3] text-white border-blue-500 shadow-lg shadow-blue-500/20' : 'bg-white text-[#6e6e73] border-black/5 hover:border-black/20'}`}
                 >
                    <span className={`text-[8px] sm:text-[9px] font-bold uppercase tracking-widest mb-1 ${isSel ? 'opacity-80' : 'opacity-60'}`}>
                       {format(day, 'EEEEEE', { locale: dateLocale })}
                    </span>
                    <span className="text-sm sm:text-lg font-bold font-data">{format(day, 'd')}</span>
                    {isTod && !isSel && <div className="mt-1 w-1 h-1 rounded-full bg-blue-500" />}
                    {hasTasks && !isTod && !isSel && (
                       <div className="mt-1 w-3 h-1 rounded-full bg-blue-100" />
                    )}
                 </button>
              );
            })}
         </div>
      </div>

      {/* Daily Timeline View */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-5 sm:py-8 scrollbar-hide">
         <div className="max-w-4xl mx-auto space-y-6">
            <div className="flex items-center justify-between mb-4 px-2">
               <h3 className="text-[13px] font-bold uppercase tracking-[0.2em] text-[#6e6e73]">
                  {isDateToday(selectedDate) ? t('schedule.planToday') : format(selectedDate, 'd MMMM', { locale: dateLocale })}
               </h3>
               <span className="text-[11px] font-bold text-[#86868b]">{t('schedule.tasks', { count: dailyTasks.length })}</span>
            </div>

            <AnimatePresence mode="wait">
               {dailyTasks.length === 0 ? (
                 <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
                    className="py-20 text-center bg-white/50 border-2 border-dashed border-black/5 rounded-3xl"
                 >
                    <p className="text-[14px] font-medium text-[#6e6e73]">
                      {isContractor ? t('schedule.noTasksContractor') : t('schedule.noTasks')}
                    </p>
                 </motion.div>
               ) : (
                 <div className="space-y-3">
                    {dailyTasks.map((task, i) => (
                       <TaskCard key={task.id} task={task} index={i}
                         onUpdate={patch => updateTask(task.id, patch)}
                         onDelete={() => deleteTask(task.id)}
                       />
                    ))}
                 </div>
               )}
            </AnimatePresence>
         </div>
      </div>

      <AddTaskModal isOpen={showAddModal} types={plannableTypes} fieldOptions={visibleFields}
        defaultFieldId={fieldFilter ?? visibleFields[0]?.id} managerName={t(user.nameKey)}
        onClose={() => setShowAddModal(false)}
        onAdd={task => { setTasks(prev => [...prev, task]); setShowAddModal(false); setSelectedDate(startOfDay(task.date)); }}
      />
    </div>
  );
}

function TaskCard({ task, index, onUpdate, onDelete }: {
  task: WateringEvent; index: number;
  onUpdate: (patch: Partial<WateringEvent>) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const dateLocale = useDateLocale();
  const user = useUser();
  const canPlan = canPlanTask(user, task.type);
  const canOperate = canOperateTask(user, task);
  const canConfirm = canConfirmTask(user, task);
  const [editing, setEditing] = useState<'fact' | 'plan' | null>(null);
  const [draft, setDraft] = useState('');

  const { bar } = TYPE_STYLE[task.type];
  const field = fields.find(f => f.id === task.fieldId);
  const assignee = findAccount(task.assigneeId);
  const done = task.status === 'completed';

  const startEdit = (kind: 'fact' | 'plan') => {
    setDraft(formatAmount(t, kind === 'fact' ? (task.factVolume ?? task.volume) : task.volume));
    setEditing(kind);
  };
  const saveEdit = () => {
    if (!draft.trim()) return;
    onUpdate(editing === 'fact' ? { factVolume: draft.trim() } : { volume: draft.trim() });
    setEditing(null);
  };

  const selectCls = 'h-8 px-2.5 rounded-lg bg-[#f5f5f7] border border-black/5 text-[12px] font-semibold outline-none focus:ring-2 focus:ring-blue-500/20';
  const actionBtn = 'flex items-center gap-1.5 h-8 px-3 rounded-lg text-[12px] font-bold transition-all';

  return (
    <motion.div initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: index * 0.05 }}
      className="p-3 sm:p-5 bg-white border border-black/5 rounded-2xl shadow-sm transition-all hover:shadow-md"
    >
      <div className={`flex items-stretch gap-3 sm:gap-4 ${done ? 'opacity-70' : ''}`}>
        <span className={`w-1 rounded-full flex-shrink-0 ${bar}`} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            <span className={`text-[13px] sm:text-[15px] font-bold ${done ? 'line-through text-[#6e6e73]' : ''}`}>
              {t(TASK_TYPE_KEYS[task.type])} · {t(task.sector)}
            </span>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-md bg-[#f5f5f7] text-[#6e6e73] uppercase tracking-wider">{t(task.crop)}</span>
            <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md uppercase tracking-wider ${STATUS_TINT[task.status]}`}>{t(`taskStatus.${task.status}`)}</span>
          </div>
          <div className="flex items-center gap-x-4 gap-y-1 text-[11px] sm:text-[12px] font-medium text-[#6e6e73] flex-wrap">
            <span className="flex items-center gap-1.5">{format(task.date, 'HH:mm')} • {task.duration} {t('common.min')}</span>
            <span className="flex items-center gap-1.5">{field ? t(field.shortKey) : ''} · {field?.areaHectares} {t('common.ha')}</span>
            <span>{t('schedule.norm')} <b className="text-[#1d1d1f]">{formatAmount(t, task.volume)}</b></span>
            {task.factVolume && <span>{t('schedule.fact')} <b className="text-green-600">{formatAmount(t, task.factVolume)}</b></span>}
          </div>
          <div className="flex items-center gap-x-4 gap-y-1 text-[11px] font-medium text-[#86868b] mt-1 flex-wrap">
            <span className="flex items-center gap-1.5">{t('schedule.assignee')} {assignee?.companyKey ? t(assignee.companyKey) : t('schedule.notAssigned')}</span>
            <span>{t('schedule.planner')} {t(task.managerName)}</span>
            {field && <span className="font-data">{field.center.latitude.toFixed(4)}, {field.center.longitude.toFixed(4)}</span>}
          </div>
        </div>
      </div>

      {/* Actions — each block appears only for roles allowed to use it */}
      {(canOperate || canPlan || canConfirm) && (
        <div className="mt-3 pt-3 border-t border-black/5 flex items-center gap-2 flex-wrap">
          {editing ? (
            <div className="flex items-center gap-2 flex-1 min-w-0">
              <span className="text-[11px] font-bold text-[#6e6e73] uppercase tracking-wider flex-shrink-0">
                {editing === 'fact' ? t('schedule.factShort') : t('schedule.normShort')}
              </span>
              <input value={draft} onChange={e => setDraft(e.target.value)} autoFocus
                onKeyDown={e => { if (e.key === 'Enter') saveEdit(); if (e.key === 'Escape') setEditing(null); }}
                className={`${selectCls} flex-1 min-w-0`}
              />
              <button onClick={saveEdit} className={`${actionBtn} bg-[#0071e3] text-white`}>{t('sensors.save')}</button>
              <button onClick={() => setEditing(null)} className={`${actionBtn} bg-[#f5f5f7] text-[#6e6e73]`}>{t('sensors.cancel')}</button>
            </div>
          ) : (
            <>
              {canOperate && (
                <>
                  <select value={task.assigneeId ?? ''} onChange={e => onUpdate({ assigneeId: e.target.value || undefined })}
                    className={selectCls} aria-label={t('schedule.assigneeAria')}
                  >
                    <option value="">{t('schedule.noAssignee')}</option>
                    {contractors.map(c => <option key={c.id} value={c.id}>{c.companyKey ? t(c.companyKey) : t(c.nameKey)}</option>)}
                  </select>
                  <select value={task.status} onChange={e => onUpdate({ status: e.target.value as TaskStatus })}
                    className={selectCls} aria-label={t('schedule.statusAria')}
                  >
                    {STATUS_ORDER.map(s => <option key={s} value={s}>{t(`taskStatus.${s}`)}</option>)}
                  </select>
                  <button onClick={() => startEdit('fact')} className={`${actionBtn} bg-[#f5f5f7] text-[#1d1d1f] hover:bg-black/10`}>
                    {t('schedule.enterFact')}
                  </button>
                </>
              )}
              {canPlan && (
                <>
                  <button onClick={() => startEdit('plan')} className={`${actionBtn} bg-[#f5f5f7] text-[#1d1d1f] hover:bg-black/10`}>
                    {t('schedule.changeNorm')}
                  </button>
                  <button onClick={onDelete} className={`${actionBtn} text-red-500 hover:bg-red-50`}>{t('schedule.deleteTask')}</button>
                </>
              )}
              {canConfirm && (
                <>
                  <button onClick={() => startEdit('fact')} className={`${actionBtn} bg-[#f5f5f7] text-[#1d1d1f] hover:bg-black/10`}>
                    {t('schedule.setFact')}
                  </button>
                  <button onClick={() => onUpdate({ status: 'completed', confirmedAt: new Date() })}
                    className={`${actionBtn} bg-green-500 text-white shadow-md shadow-green-500/20 hover:bg-green-600 ml-auto`}
                  >
                    {t('schedule.confirmDone')}
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}
      <WorkCheck task={task} />
      {task.confirmedAt && (
        <p className="mt-2 text-[11px] font-semibold text-green-600 flex items-center gap-1.5">
          {t('schedule.confirmedAt', { date: format(task.confirmedAt, 'd MMM, HH:mm', { locale: dateLocale }) })}
        </p>
      )}
    </motion.div>
  );
}

interface CheckResult {
  sensor: { status: string; metric?: string; before?: number; after?: number };
  satellite: { status: string; ndvi_peak?: number; season?: number };
}

const CHECK_TINT: Record<string, string> = {
  confirmed: 'text-green-600', vegetation: 'text-green-600',
  not_confirmed: 'text-red-600', no_vegetation: 'text-red-600',
};
// Спутник по мелким полям и без данных — молчит, чтобы не шуметь
const SAT_SHOWN = ['vegetation', 'no_vegetation', 'off_season'];

/** Сверка задачи с датчиком и спутником: подтвердилась ли работа на самом деле */
function WorkCheck({ task }: { task: WateringEvent }) {
  const { t } = useTranslation();
  const [res, setRes] = useState<CheckResult | null>(null);
  const at = task.date.toISOString();

  useEffect(() => {
    // Будущие задачи проверять рано
    if (new Date(at).getTime() > Date.now()) return;
    let alive = true;
    const q = new URLSearchParams({ kind: task.type, at });
    fetch(`${import.meta.env.VITE_API_URL || ''}/api/fields/${task.fieldId}/work-check?${q}`)
      .then(r => (r.ok ? r.json() : Promise.reject(r.status)))
      .then(json => { if (alive) setRes(json); })
      .catch(() => {});
    return () => { alive = false; };
  }, [task.fieldId, task.type, at]);

  if (!res) return null;
  const { sensor, satellite } = res;
  const isEc = sensor.metric === 'electrical_conductivity';
  const fmt = (v?: number) => (v ?? 0).toFixed(isEc ? 2 : 0).replace('.', ',');
  const values = sensor.before !== undefined
    ? t(isEc ? 'check.ec' : 'check.moisture', { before: fmt(sensor.before), after: fmt(sensor.after) })
    : '';
  return (
    <div className="mt-2 flex flex-col gap-0.5 text-[11px] font-semibold">
      <p className={CHECK_TINT[sensor.status] ?? 'text-[#86868b]'}>
        {t(`check.sensor.${sensor.status}.${task.type}`, { defaultValue: t(`check.sensor.${sensor.status}.any`) })}
        {values && ` · ${values}`}
      </p>
      {SAT_SHOWN.includes(satellite.status) && (
        <p className={CHECK_TINT[satellite.status] ?? 'text-[#86868b]'}>
          {t(`check.sat.${satellite.status}`, { ndvi: satellite.ndvi_peak?.toFixed(2).replace('.', ','), season: satellite.season })}
        </p>
      )}
    </div>
  );
}

function AddTaskModal({ isOpen, types, fieldOptions, defaultFieldId, managerName, onClose, onAdd }: {
  isOpen: boolean; types: TaskType[]; fieldOptions: typeof fields;
  defaultFieldId?: string; managerName: string;
  onClose: () => void; onAdd: (task: WateringEvent) => void;
}) {
  const { t } = useTranslation();
  const [form, setForm] = useState({
    fieldId: defaultFieldId ?? '',
    sector: t('data.sectors.zoneA'), crop: t('data.crops.wheat'),
    type: types[0] as TaskType | undefined,
    volume: `15 ${t('unit.lm2')}`, duration: 40,
    date: format(new Date(), "yyyy-MM-dd'T'HH:mm"),
  });

  const fieldId = form.fieldId || defaultFieldId || fieldOptions[0]?.id;
  const type = form.type && types.includes(form.type) ? form.type : types[0];

  const handleSubmit = () => {
    if (!fieldId || !type) return;
    const [first, last = ''] = managerName.split(' ');
    onAdd({
      id: `t-${Date.now()}`, fieldId,
      date: new Date(form.date),
      sector: form.sector, crop: form.crop,
      managerName: `${first} ${last[0] ?? ''}.`, managerAvatar: '',
      type, volume: form.volume, duration: form.duration,
      status: 'scheduled', targetMoisture: 50,
    });
  };

  const inputCls = 'w-full h-11 px-4 rounded-xl bg-[#f5f5f7] border-transparent font-bold text-[14px]';
  const labelCls = 'block text-[11px] font-bold text-[#6e6e73] uppercase tracking-wider';

  return (
    <AnimatePresence>
      {isOpen && (
        <div className="fixed inset-0 bg-black/40 backdrop-blur-sm z-[100] flex items-center justify-center p-4 sm:p-6" onClick={onClose}>
          <motion.div initial={{ opacity: 0, scale: 0.95 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.95 }}
            onClick={e => e.stopPropagation()}
            className="bg-white rounded-3xl p-5 sm:p-10 w-full max-w-lg max-h-[90vh] overflow-y-auto shadow-2xl"
          >
            <div className="flex items-center justify-between mb-6 sm:mb-8">
              <h2 className="text-lg sm:text-xl font-bold">{t('schedule.newOperation')}</h2>
              <button onClick={onClose} className="px-2.5 py-1 rounded-lg text-[12px] font-semibold text-[#6e6e73] hover:bg-black/5 flex-shrink-0">{t('common.close')}</button>
            </div>

            <div className="space-y-6">
               <div>
                  <label className={`${labelCls} mb-2`}>{t('schedule.impactType')}</label>
                  <div className={`grid gap-3 ${types.length > 1 ? 'grid-cols-3' : 'grid-cols-1'}`}>
                     {types.map(kind => {
                       return (
                         <button key={kind} onClick={() => setForm(f => ({ ...f, type: kind }))}
                           className={`flex items-center justify-center gap-2 py-3 rounded-xl text-[13px] font-bold border transition-all ${type === kind ? 'bg-[#0071e3] text-white border-blue-500 shadow-lg shadow-blue-500/20' : 'bg-white border-black/10 text-[#6e6e73]'}`}
                         >
                           {t(TASK_TYPE_KEYS[kind])}
                         </button>
                       );
                     })}
                  </div>
               </div>
               <div className="space-y-2">
                  <label className={labelCls}>{t('schedule.fieldLabel')}</label>
                  <select value={fieldId} onChange={e => setForm(f => ({ ...f, fieldId: e.target.value }))} className={inputCls}>
                    {fieldOptions.map(f => <option key={f.id} value={f.id}>{t(f.nameKey)}</option>)}
                  </select>
               </div>
               <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                     <label className={labelCls}>{t('schedule.sectorLabel')}</label>
                     <input value={form.sector} onChange={e => setForm(f => ({ ...f, sector: e.target.value }))} className={inputCls} />
                  </div>
                  <div className="space-y-2">
                     <label className={labelCls}>{t('schedule.cropLabel')}</label>
                     <input value={form.crop} onChange={e => setForm(f => ({ ...f, crop: e.target.value }))} className={inputCls} />
                  </div>
                  <div className="space-y-2">
                     <label className={labelCls}>{t('schedule.normLabel')}</label>
                     <input value={form.volume} onChange={e => setForm(f => ({ ...f, volume: e.target.value }))} className={inputCls} />
                  </div>
                  <div className="space-y-2">
                     <label className={labelCls}>{t('schedule.durationLabel')}</label>
                     <input type="number" min={1} value={form.duration} onChange={e => setForm(f => ({ ...f, duration: Number(e.target.value) }))} className={inputCls} />
                  </div>
               </div>
               <div className="space-y-2">
                  <label className={labelCls}>{t('schedule.dateTimeLabel')}</label>
                  <input type="datetime-local" value={form.date} onChange={e => setForm(f => ({ ...f, date: e.target.value }))} className={inputCls} />
               </div>
               <button onClick={handleSubmit} className="w-full py-4 bg-[#0071e3] text-white rounded-2xl text-[15px] font-bold shadow-lg shadow-blue-500/20 hover:bg-[#0077ed] transition-all">{t('schedule.saveToPlan')}</button>
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
