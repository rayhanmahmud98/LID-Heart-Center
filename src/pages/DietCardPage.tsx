import { useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ClipboardList, Edit3, Plus, Printer, X } from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { OFFICIAL_CLINIC_LOGO_URL } from '../components/ClinicLogo.tsx';
import {
  DIET_ADHERENCE_LABELS,
  DIET_REVIEW_STATUS_LABELS,
  getDietAdherenceBadgeClasses,
} from '../lib/clinicUi.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { getDhakaDateIso } from '../shared/date.ts';
import type {
  DietAdherenceStatus,
  DietCard,
  DietDailyLog,
  Doctor,
  Patient,
  ServiceEnrollment,
  TreatmentStatus,
} from '../shared/types.ts';

type ServiceStatus = TreatmentStatus;
type DietLogReviewStatus = 'Pending' | 'Reviewed' | 'Needs Adjustment';

interface AdherenceSummary {
  total: number;
  followed: number;
  partial: number;
  missed: number;
  adherenceRatePct: number;
}

interface DecoratedDietLog extends DietDailyLog {
  weightKg: number | null;
  reviewStatus: DietLogReviewStatus | null;
  reviewNotes: string;
}

interface EnrichedDietCard extends DietCard {
  patientName: string;
  patientCode: string;
  assignedDoctorName: string | null;
  logCount: number;
  latestLogDate: string | null;
  adherenceSummary: AdherenceSummary;
  isReviewDue: boolean;
}

interface DietCardsPayload {
  dietCards: EnrichedDietCard[];
  enrollments: ServiceEnrollment[];
  patients: Patient[];
  doctors: Doctor[];
}

interface DietLogsPayload {
  dietCard: DietCard;
  range: 'weekly' | 'monthly';
  period: { fromDate: string | null; toDate: string };
  logs: DecoratedDietLog[];
  adherenceSummary: AdherenceSummary;
}

export function DietCardPage() {
  const { can } = useAuth();
  const [data, setData] = useState<DietCardsPayload | null>(null);
  const [logsPayload, setLogsPayload] = useState<DietLogsPayload | null>(null);
  const [summaryRange, setSummaryRange] = useState<'weekly' | 'monthly'>('weekly');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');

  const [selectedCardId, setSelectedCardId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [showCardModal, setShowCardModal] = useState(false);
  const [editingCard, setEditingCard] = useState<EnrichedDietCard | null>(null);
  const [showLogModal, setShowLogModal] = useState(false);
  const [editingLog, setEditingLog] = useState<DecoratedDietLog | null>(null);

  const today = getDhakaDateIso();

  const [cardForm, setCardForm] = useState({
    patientId: '',
    assignedDoctorId: '',
    title: 'Cardiac Low-Sodium & Lipid-Control Diet Card',
    startDate: today,
    reviewDate: getDhakaDateIso(7),
    endDate: getDhakaDateIso(30),
    dietaryRestrictions: 'Low Sodium (<1500mg/day), No Fried Foods, Zero Refined Sugar',
    clinicalGoals: 'Lower LDL cholesterol and stabilize resting blood pressure',
    breakfast: 'Whole-grain oats with chia seeds, boiled egg white, green tea',
    lunch: '1 cup brown/red rice, steamed fish or lean chicken, mixed leafy vegetables',
    dinner: '2 whole-wheat chapatis, lentil soup, grilled vegetables',
    snacks: 'Fresh seasonal fruit, unsalted soaked almonds (5–6 pcs)',
    recommendedFoods: 'Fatty fish, garlic, olive/mustard oil (measured), bitter gourd, spinach',
    foodsToAvoid: 'Red meat, ghee, bakery pastries, salty pickles, sugary beverages',
    packageFeeBdt: '5000',
    discountBdt: '0',
    status: 'Active' as ServiceStatus,
    notes: '',
  });

  const [logForm, setLogForm] = useState({
    logDate: today,
    adherenceStatus: 'Followed' as DietAdherenceStatus,
    breakfast: '',
    lunch: '',
    dinner: '',
    snacks: '',
    mealNotes: '',
    weightKg: '',
    bpReading: '124/78',
    symptomsNotes: '',
    notes: '',
    reviewStatus: 'Pending' as DietLogReviewStatus,
    reviewNotes: '',
  });

  const loadLogs = async (cardId: string, range: 'weekly' | 'monthly') => {
    try {
      const res = await apiFetch<DietLogsPayload>(`/api/diet-cards/${cardId}/logs?range=${range}`);
      setLogsPayload(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load daily progress logs.');
    }
  };

  const load = async (selectId?: string) => {
    setLoading(true);
    setError('');
    try {
      const res = await apiFetch<DietCardsPayload>('/api/diet-cards');
      setData(res);
      const nextId = selectId ?? selectedCardId ?? res.dietCards[0]?.id ?? null;
      setSelectedCardId(nextId);
      if (nextId) {
        await loadLogs(nextId, summaryRange);
      } else {
        setLogsPayload(null);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Diet Cards.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (selectedCardId) {
      void loadLogs(selectedCardId, summaryRange);
    }
  }, [selectedCardId, summaryRange]);

  const openNewCardModal = () => {
    setEditingCard(null);
    setModalError('');
    setCardForm({
      patientId: data?.patients[0]?.id ?? '',
      assignedDoctorId: data?.doctors.find((d) => d.status === 'Active')?.id ?? '',
      title: 'Cardiac Low-Sodium & Lipid-Control Diet Card',
      startDate: today,
      reviewDate: getDhakaDateIso(7),
      endDate: getDhakaDateIso(30),
      dietaryRestrictions: 'Low Sodium (<1500mg/day), No Fried Foods, Zero Refined Sugar',
      clinicalGoals: 'Improve vascular endurance & lipid balance alongside therapy',
      breakfast: 'Whole-grain oats, boiled egg white, green tea',
      lunch: '1 cup brown rice, steamed rui/hilsha fish, steamed vegetables',
      dinner: '2 chapatis, thin dal, sautéed greens',
      snacks: 'Apple/guava and soaked almonds',
      recommendedFoods: 'Oats, green vegetables, garlic, fatty fish, lentils',
      foodsToAvoid: 'Beef, deep-fried snacks, condensed milk, excess salt',
      packageFeeBdt: '5000',
      discountBdt: '0',
      status: 'Active',
      notes: '',
    });
    setShowCardModal(true);
  };

  const openEditCardModal = (dc: EnrichedDietCard) => {
    const mp = (dc.mealPlan ?? {}) as Record<string, unknown>;
    setEditingCard(dc);
    setModalError('');
    setCardForm({
      patientId: dc.patientId,
      assignedDoctorId: dc.assignedDoctorId ?? '',
      title: dc.title,
      startDate: dc.startDate,
      reviewDate: dc.reviewDate ?? '',
      endDate: dc.endDate ?? '',
      dietaryRestrictions: dc.dietaryRestrictions,
      clinicalGoals: dc.clinicalGoals,
      breakfast: String(mp.breakfast ?? ''),
      lunch: String(mp.lunch ?? ''),
      dinner: String(mp.dinner ?? ''),
      snacks: String(mp.snacks ?? ''),
      recommendedFoods: String(mp.recommendedFoods ?? ''),
      foodsToAvoid: String(mp.foodsToAvoid ?? ''),
      packageFeeBdt: '5000',
      discountBdt: '0',
      status: dc.status,
      notes: dc.notes,
    });
    setShowCardModal(true);
  };

  const openNewLogModal = (dc: EnrichedDietCard) => {
    const mp = (dc.mealPlan ?? {}) as Record<string, unknown>;
    setEditingLog(null);
    setModalError('');
    setLogForm({
      logDate: today,
      adherenceStatus: 'Followed',
      breakfast: String(mp.breakfast ?? ''),
      lunch: String(mp.lunch ?? ''),
      dinner: String(mp.dinner ?? ''),
      snacks: String(mp.snacks ?? ''),
      mealNotes: '',
      weightKg: '',
      bpReading: '124/78',
      symptomsNotes: '',
      notes: '',
      reviewStatus: 'Pending',
      reviewNotes: '',
    });
    setShowLogModal(true);
  };

  const openEditLogModal = (log: DecoratedDietLog) => {
    const ms = (log.mealsSummary ?? {}) as Record<string, unknown>;
    const weightVal =
      log.weightKg ?? (log.weightKgTenths !== null ? Math.round(log.weightKgTenths) / 10 : null);
    setEditingLog(log);
    setModalError('');
    setLogForm({
      logDate: log.logDate,
      adherenceStatus: log.adherenceStatus,
      breakfast: String(ms.breakfast ?? ''),
      lunch: String(ms.lunch ?? ''),
      dinner: String(ms.dinner ?? ''),
      snacks: String(ms.snacks ?? ''),
      mealNotes: String(ms.notes ?? ''),
      weightKg: weightVal !== null ? String(weightVal) : '',
      bpReading: log.bpReading ?? '',
      symptomsNotes: log.symptomsNotes,
      notes: log.notes,
      reviewStatus: log.reviewStatus ?? 'Pending',
      reviewNotes: log.reviewNotes ?? '',
    });
    setShowLogModal(true);
  };

  const handleSaveCard = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    setFeedback('');
    try {
      if (editingCard) {
        await apiFetch(`/api/diet-cards/${editingCard.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            assignedDoctorId: cardForm.assignedDoctorId,
            title: cardForm.title,
            reviewDate: cardForm.reviewDate || null,
            endDate: cardForm.endDate || null,
            dietaryRestrictions: cardForm.dietaryRestrictions,
            clinicalGoals: cardForm.clinicalGoals,
            breakfast: cardForm.breakfast,
            lunch: cardForm.lunch,
            dinner: cardForm.dinner,
            snacks: cardForm.snacks,
            recommendedFoods: cardForm.recommendedFoods,
            foodsToAvoid: cardForm.foodsToAvoid,
            status: cardForm.status,
            notes: cardForm.notes,
          }),
        });
        setShowCardModal(false);
        setFeedback(`Updated Diet Card ${editingCard.cardCode}.`);
        await load(editingCard.id);
      } else {
        const res = await apiFetch<{ dietCard: DietCard }>('/api/diet-cards', {
          method: 'POST',
          body: JSON.stringify({
            patientId: cardForm.patientId,
            assignedDoctorId: cardForm.assignedDoctorId,
            title: cardForm.title,
            startDate: cardForm.startDate,
            reviewDate: cardForm.reviewDate || null,
            endDate: cardForm.endDate || null,
            dietaryRestrictions: cardForm.dietaryRestrictions,
            clinicalGoals: cardForm.clinicalGoals,
            breakfast: cardForm.breakfast,
            lunch: cardForm.lunch,
            dinner: cardForm.dinner,
            snacks: cardForm.snacks,
            recommendedFoods: cardForm.recommendedFoods,
            foodsToAvoid: cardForm.foodsToAvoid,
            packageFeeBdt: Number(cardForm.packageFeeBdt || 0),
            discountBdt: Number(cardForm.discountBdt || 0),
            notes: cardForm.notes,
          }),
        });
        setShowCardModal(false);
        setFeedback(`Created Diet Card ${res.dietCard.cardCode}.`);
        await load(res.dietCard.id);
      }
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to save Diet Card.');
    }
  };

  const handleSaveLog = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedCardId) return;
    setModalError('');
    setFeedback('');
    try {
      const payload: Record<string, unknown> = {
        logDate: logForm.logDate,
        adherenceStatus: logForm.adherenceStatus,
        mealsSummary: {
          breakfast: logForm.breakfast,
          lunch: logForm.lunch,
          dinner: logForm.dinner,
          snacks: logForm.snacks,
          notes: logForm.mealNotes,
        },
        weightKg: logForm.weightKg ? Number(logForm.weightKg) : null,
        bpReading: logForm.bpReading,
        symptomsNotes: logForm.symptomsNotes,
        notes: logForm.notes,
      };
      if (can('diet.review')) {
        payload.reviewStatus = logForm.reviewStatus;
        payload.reviewNotes = logForm.reviewNotes;
      }

      if (editingLog) {
        await apiFetch(`/api/diet-cards/logs/${editingLog.id}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setFeedback(`Updated daily diet progress log for ${logForm.logDate}.`);
      } else {
        await apiFetch(`/api/diet-cards/${selectedCardId}/logs`, {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setFeedback(`Logged daily diet adherence for ${logForm.logDate}.`);
      }
      setShowLogModal(false);
      setEditingLog(null);
      await load(selectedCardId);
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to save daily progress log.');
    }
  };

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Loading Patient Diet Cards...</div>;
  }

  const cards = (data?.dietCards ?? []).filter((dc) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      dc.cardCode.toLowerCase().includes(q) ||
      dc.patientName.toLowerCase().includes(q) ||
      dc.patientCode.toLowerCase().includes(q) ||
      dc.title.toLowerCase().includes(q)
    );
  });

  const activeCard =
    data?.dietCards.find((dc) => dc.id === selectedCardId) ?? cards[0] ?? null;

  const summary = logsPayload?.adherenceSummary ?? activeCard?.adherenceSummary;

  return (
    <div className="space-y-5">
      {error && (
        <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between gap-3 no-print">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="text-xs font-semibold underline">
            Dismiss
          </button>
        </div>
      )}
      {feedback && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between gap-3 no-print">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback('')} className="text-xs font-semibold underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Header */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 no-print">
        <div>
          <h2 className="font-display text-sm font-bold text-slate-900">
            Diet Card &amp; Daily Nutritional Progress Tracking
          </h2>
          <p className="text-xs text-slate-500">
            Clinician-prescribed cardiac diet plans with duplicate-safe daily adherence logs &amp; weekly/monthly reviews
          </p>
        </div>
        <div className="flex items-center gap-2">
          {activeCard && can('diet.print') && (
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 bg-white hover:bg-slate-50 rounded-lg text-xs font-semibold text-slate-700"
            >
              <Printer className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Print Diet Card</span>
            </button>
          )}
          {can('diet.create') && (
            <button
              type="button"
              onClick={openNewCardModal}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg text-xs font-semibold"
            >
              <Plus className="w-4 h-4" aria-hidden="true" />
              <span>Create Diet Card</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Split */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        {/* Left List */}
        <section className="xl:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col no-print">
          <div className="p-4 border-b border-slate-200 space-y-2">
            <h3 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
              <ClipboardList className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
              <span>Diet Cards ({cards.length})</span>
            </h3>
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search patient, DC code, plan..."
              className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
            />
          </div>

          <div className="divide-y divide-slate-100 max-h-[620px] overflow-y-auto">
            {cards.map((dc) => {
              const selected = activeCard?.id === dc.id;
              return (
                <div
                  key={dc.id}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedCardId(dc.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setSelectedCardId(dc.id);
                    }
                  }}
                  className={`p-4 cursor-pointer transition-colors ${
                    selected ? 'bg-red-50/60' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-slate-900 truncate">
                        {dc.patientName} · <span className="font-mono text-slate-600">{dc.patientCode}</span>
                      </div>
                      <div className="text-[11px] text-slate-600 truncate mt-0.5">{dc.title}</div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {dc.cardCode} · {dc.logCount} logs · {dc.adherenceSummary.adherenceRatePct}% adherence
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <span
                        className={`text-[11px] font-semibold ${
                          dc.status === 'Active' ? 'text-emerald-700' : 'text-slate-600'
                        }`}
                      >
                        {dc.status}
                      </span>
                      {dc.isReviewDue && (
                        <div className="text-[10px] font-semibold text-amber-700 mt-0.5">Review Due</div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            {cards.length === 0 && (
              <div className="p-6 text-center text-xs text-slate-500">No diet cards match your search.</div>
            )}
          </div>
        </section>

        {/* Right Detail & Logs */}
        <section className="xl:col-span-8 space-y-5">
          {!activeCard ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
              Select or create a Patient Diet Card to track prescribed meals and daily adherence.
            </div>
          ) : (
            <>
              {/* Printable Card Plan Details */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3.5">
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="w-14 h-14 sm:w-16 sm:h-16 p-1 rounded-lg border border-slate-200 bg-white flex items-center justify-center shrink-0">
                      <img
                        src={OFFICIAL_CLINIC_LOGO_URL}
                        alt="LID Heart Center Official Logo"
                        className="w-full h-full object-contain select-none"
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold text-[#DC2626] uppercase tracking-wide">
                        LID Heart Center · Official Prescribed Diet Card
                      </div>
                      <div className="flex items-center gap-2 flex-wrap mt-0.5">
                        <h3 className="font-display text-base font-bold text-slate-900">
                          {activeCard.cardCode} — {activeCard.title}
                        </h3>
                        <Link
                          to={`/patients/${activeCard.patientId}`}
                          className="text-xs font-semibold text-[#DC2626] hover:underline no-print"
                        >
                          View 360° Profile
                        </Link>
                      </div>
                    <div className="text-xs text-slate-600 mt-0.5">
                      Patient: <strong>{activeCard.patientName}</strong> ({activeCard.patientCode}) · Prescribing Clinician:{' '}
                      <strong>{activeCard.assignedDoctorName ?? 'Assigned Clinician'}</strong> · Review Date:{' '}
                      <span className={activeCard.isReviewDue ? 'font-semibold text-amber-700' : 'font-medium'}>
                        {activeCard.reviewDate ?? 'Not set'}
                      </span>
                    </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 no-print">
                    {can('diet.edit_plan') && (
                      <button
                        type="button"
                        onClick={() => openEditCardModal(activeCard)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 border border-slate-300 rounded-lg text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Edit Plan</span>
                      </button>
                    )}
                    {can('diet.record_daily_log') && (
                      <button
                        type="button"
                        onClick={() => openNewLogModal(activeCard)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg text-xs font-semibold"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Log Daily Adherence</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                    <div className="font-semibold text-slate-700 mb-1">Clinical Goals</div>
                    <div className="text-slate-800">{activeCard.clinicalGoals || '—'}</div>
                  </div>
                  <div className="p-3 bg-slate-50 rounded-lg border border-slate-200">
                    <div className="font-semibold text-slate-700 mb-1">Dietary Restrictions</div>
                    <div className="text-slate-800">{activeCard.dietaryRestrictions || '—'}</div>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  {[
                    { label: 'Breakfast', value: String(activeCard.mealPlan?.breakfast ?? '') },
                    { label: 'Lunch', value: String(activeCard.mealPlan?.lunch ?? '') },
                    { label: 'Dinner', value: String(activeCard.mealPlan?.dinner ?? '') },
                    { label: 'Snacks', value: String(activeCard.mealPlan?.snacks ?? '') },
                  ].map((m) => (
                    <div key={m.label} className="p-3 rounded-lg border border-slate-200">
                      <div className="font-semibold text-slate-900 mb-1">{m.label}</div>
                      <div className="text-slate-600 leading-relaxed">{m.value || '—'}</div>
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                  <div className="p-3 rounded-lg border border-emerald-200 bg-emerald-50/40">
                    <div className="font-semibold text-emerald-900 mb-1">Recommended Foods</div>
                    <div className="text-slate-700">{String(activeCard.mealPlan?.recommendedFoods ?? '') || '—'}</div>
                  </div>
                  <div className="p-3 rounded-lg border border-red-200 bg-red-50/40">
                    <div className="font-semibold text-red-900 mb-1">Foods to Avoid</div>
                    <div className="text-slate-700">{String(activeCard.mealPlan?.foodsToAvoid ?? '') || '—'}</div>
                  </div>
                </div>
              </div>

              {/* Adherence Summary & Daily Progress Logs */}
              <div className="bg-white border border-slate-200 rounded-xl overflow-hidden no-print">
                <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h4 className="font-display text-sm font-bold text-slate-900">
                      Daily Adherence Logs ({summaryRange === 'weekly' ? '7-Day Weekly' : '30-Day Monthly'} View)
                    </h4>
                    {logsPayload?.period && (
                      <div className="text-[11px] text-slate-500">
                        Period: {logsPayload.period.fromDate} to {logsPayload.period.toDate}
                      </div>
                    )}
                  </div>
                  <div className="inline-flex rounded-lg border border-slate-200 p-0.5 bg-slate-50 text-xs">
                    {(['weekly', 'monthly'] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setSummaryRange(r)}
                        className={`px-3 py-1 rounded-md font-semibold capitalize ${
                          summaryRange === r ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                </div>

                {summary && (
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 p-4 bg-slate-50/60 border-b border-slate-200 text-xs">
                    <div>
                      <div className="text-slate-500">Adherence Rate</div>
                      <div className="font-display text-lg font-bold text-slate-900 tabular-nums">
                        {summary.adherenceRatePct}%
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Total Logs</div>
                      <div className="font-mono font-bold text-base tabular-nums">{summary.total}</div>
                    </div>
                    <div>
                      <div className="text-slate-500">Followed</div>
                      <div className="font-mono font-bold text-base text-emerald-700 tabular-nums">{summary.followed}</div>
                    </div>
                    <div>
                      <div className="text-slate-500">Partially Followed</div>
                      <div className="font-mono font-bold text-base text-amber-700 tabular-nums">{summary.partial}</div>
                    </div>
                    <div>
                      <div className="text-slate-500">Missed</div>
                      <div className="font-mono font-bold text-base text-[#DC2626] tabular-nums">{summary.missed}</div>
                    </div>
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-2.5 px-3 font-semibold">Date</th>
                        <th className="py-2.5 px-3 font-semibold">Adherence</th>
                        <th className="py-2.5 px-3 font-semibold">Vitals (Wt / BP)</th>
                        <th className="py-2.5 px-3 font-semibold">Symptoms &amp; Notes</th>
                        <th className="py-2.5 px-3 font-semibold">Clinician Review</th>
                        <th className="py-2.5 px-3 font-semibold text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(logsPayload?.logs ?? []).map((log) => (
                        <tr key={log.id} className="hover:bg-slate-50/70">
                          <td className="py-2.5 px-3 font-mono font-semibold text-slate-900 tabular-nums">
                            {log.logDate}
                          </td>
                          <td className="py-2.5 px-3">
                            <span
                              className={`inline-block px-2 py-0.5 rounded border text-[11px] font-semibold ${getDietAdherenceBadgeClasses(log.adherenceStatus)}`}
                            >
                              {DIET_ADHERENCE_LABELS[log.adherenceStatus]}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 font-mono tabular-nums text-slate-700">
                            {log.weightKg !== null ? `${log.weightKg} kg` : '—'} · {log.bpReading || '—'}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 max-w-[220px] truncate" title={log.symptomsNotes || log.notes}>
                            {log.symptomsNotes || log.notes || '—'}
                          </td>
                          <td className="py-2.5 px-3">
                            <span className="font-medium text-slate-800">
                              {DIET_REVIEW_STATUS_LABELS[log.reviewStatus ?? 'Pending']}
                            </span>
                            {log.reviewNotes && (
                              <div className="text-[11px] text-slate-500 max-w-[160px] truncate" title={log.reviewNotes}>
                                {log.reviewNotes}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            {(can('diet.record_daily_log') || can('diet.review')) && (
                              <button
                                type="button"
                                onClick={() => openEditLogModal(log)}
                                className="inline-flex items-center gap-1 text-slate-600 hover:text-[#DC2626] font-medium"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                                <span>{can('diet.review') ? 'Review / Edit' : 'Edit'}</span>
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                      {(logsPayload?.logs ?? []).length === 0 && (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-xs text-slate-500">
                            No daily adherence logs recorded in this {summaryRange} period.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </section>
      </div>

      {/* Create / Edit Diet Card Modal */}
      {showCardModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-2xl max-w-2xl w-full border border-slate-200 shadow-xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                {editingCard ? `Edit Diet Card ${editingCard.cardCode}` : 'Create Patient Diet Card'}
              </h3>
              <button type="button" onClick={() => setShowCardModal(false)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveCard} className="p-5 space-y-3 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Patient *</label>
                  <select
                    required
                    disabled={Boolean(editingCard)}
                    value={cardForm.patientId}
                    onChange={(e) => setCardForm((f) => ({ ...f, patientId: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white disabled:bg-slate-100"
                  >
                    <option value="">Select patient...</option>
                    {(data?.patients ?? []).map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.patientCode} — {p.fullName}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Prescribing Doctor / Clinician *</label>
                  <select
                    required
                    value={cardForm.assignedDoctorId}
                    onChange={(e) => setCardForm((f) => ({ ...f, assignedDoctorId: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Select active clinician...</option>
                    {(data?.doctors ?? []).filter((d) => d.status === 'Active').map((d) => (
                      <option key={d.id} value={d.id}>
                        {d.name} ({d.specialization})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">Diet Plan Title *</label>
                  <input
                    required
                    value={cardForm.title}
                    onChange={(e) => setCardForm((f) => ({ ...f, title: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                {editingCard ? (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Status</label>
                    <select
                      value={cardForm.status}
                      onChange={(e) => setCardForm((f) => ({ ...f, status: e.target.value as ServiceStatus }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                    >
                      {(['Planned', 'Active', 'On Hold', 'Completed', 'Discontinued'] as ServiceStatus[]).map((st) => (
                        <option key={st} value={st}>
                          {st}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Start Date *</label>
                    <input
                      type="date"
                      required
                      value={cardForm.startDate}
                      onChange={(e) => setCardForm((f) => ({ ...f, startDate: e.target.value }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                    />
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Next Review Date</label>
                  <input
                    type="date"
                    value={cardForm.reviewDate}
                    onChange={(e) => setCardForm((f) => ({ ...f, reviewDate: e.target.value }))}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Target End Date</label>
                  <input
                    type="date"
                    value={cardForm.endDate}
                    onChange={(e) => setCardForm((f) => ({ ...f, endDate: e.target.value }))}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                {!editingCard && (
                  <>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Card Fee (BDT)</label>
                      <input
                        type="number"
                        min={0}
                        value={cardForm.packageFeeBdt}
                        onChange={(e) => setCardForm((f) => ({ ...f, packageFeeBdt: e.target.value }))}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Discount (BDT)</label>
                      <input
                        type="number"
                        min={0}
                        value={cardForm.discountBdt}
                        onChange={(e) => setCardForm((f) => ({ ...f, discountBdt: e.target.value }))}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg tabular-nums"
                      />
                    </div>
                  </>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Dietary Restrictions</label>
                  <input
                    value={cardForm.dietaryRestrictions}
                    onChange={(e) => setCardForm((f) => ({ ...f, dietaryRestrictions: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Clinical Goals</label>
                  <input
                    value={cardForm.clinicalGoals}
                    onChange={(e) => setCardForm((f) => ({ ...f, clinicalGoals: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Breakfast Plan</label>
                  <input
                    value={cardForm.breakfast}
                    onChange={(e) => setCardForm((f) => ({ ...f, breakfast: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Lunch Plan</label>
                  <input
                    value={cardForm.lunch}
                    onChange={(e) => setCardForm((f) => ({ ...f, lunch: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Dinner Plan</label>
                  <input
                    value={cardForm.dinner}
                    onChange={(e) => setCardForm((f) => ({ ...f, dinner: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Snacks</label>
                  <input
                    value={cardForm.snacks}
                    onChange={(e) => setCardForm((f) => ({ ...f, snacks: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Recommended Foods</label>
                  <input
                    value={cardForm.recommendedFoods}
                    onChange={(e) => setCardForm((f) => ({ ...f, recommendedFoods: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Foods to Avoid</label>
                  <input
                    value={cardForm.foodsToAvoid}
                    onChange={(e) => setCardForm((f) => ({ ...f, foodsToAvoid: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowCardModal(false)} className="px-4 py-2 border border-slate-300 rounded-lg">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg font-semibold">
                  {editingCard ? 'Save Diet Card' : 'Issue Diet Card'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Daily Progress Log Modal */}
      {showLogModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">
                {editingLog ? `Update Daily Log (${editingLog.logDate})` : 'Record Daily Diet Progress'}
              </h3>
              <button type="button" onClick={() => setShowLogModal(false)} className="p-1 text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveLog} className="p-5 space-y-3 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Log Date *</label>
                  <input
                    type="date"
                    required
                    disabled={Boolean(editingLog)}
                    value={logForm.logDate}
                    onChange={(e) => setLogForm((f) => ({ ...f, logDate: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Adherence Status *</label>
                  <select
                    value={logForm.adherenceStatus}
                    onChange={(e) => setLogForm((f) => ({ ...f, adherenceStatus: e.target.value as DietAdherenceStatus }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="Followed">Followed</option>
                    <option value="Partial">Partially Followed</option>
                    <option value="Missed">Missed</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Weight (kg)</label>
                  <input
                    type="number"
                    step="0.1"
                    min={20}
                    max={300}
                    value={logForm.weightKg}
                    onChange={(e) => setLogForm((f) => ({ ...f, weightKg: e.target.value }))}
                    placeholder="e.g. 72.5"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Blood Pressure</label>
                  <input
                    type="text"
                    value={logForm.bpReading}
                    onChange={(e) => setLogForm((f) => ({ ...f, bpReading: e.target.value }))}
                    placeholder="124/78"
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Breakfast Taken</label>
                  <input
                    value={logForm.breakfast}
                    onChange={(e) => setLogForm((f) => ({ ...f, breakfast: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Lunch Taken</label>
                  <input
                    value={logForm.lunch}
                    onChange={(e) => setLogForm((f) => ({ ...f, lunch: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Symptoms / Clinical Observations</label>
                <input
                  value={logForm.symptomsNotes}
                  onChange={(e) => setLogForm((f) => ({ ...f, symptomsNotes: e.target.value }))}
                  placeholder="Chest comfort, energy level, edema, digestion..."
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              {can('diet.review') && (
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Clinician Review Status</label>
                    <select
                      value={logForm.reviewStatus}
                      onChange={(e) => setLogForm((f) => ({ ...f, reviewStatus: e.target.value as DietLogReviewStatus }))}
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="Pending">Pending Review</option>
                      <option value="Reviewed">Reviewed</option>
                      <option value="Needs Adjustment">Needs Adjustment</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Review Notes</label>
                    <input
                      value={logForm.reviewNotes}
                      onChange={(e) => setLogForm((f) => ({ ...f, reviewNotes: e.target.value }))}
                      placeholder="Doctor adjustment or follow-up comment..."
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowLogModal(false)} className="px-4 py-2 border border-slate-300 rounded-lg">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg font-semibold">
                  Save Daily Log
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
