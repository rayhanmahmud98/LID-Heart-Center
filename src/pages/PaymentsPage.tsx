import { useEffect, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  CreditCard,
  Plus,
  Printer,
  RotateCcw,
  Search,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/api.ts';
import { OFFICIAL_CLINIC_LOGO_URL } from '../components/ClinicLogo.tsx';
import { useAuth } from '../context/AuthContext.tsx';
import {
  SERVICE_TYPE_LABELS,
  formatEnrollmentTargetLabel,
  getServiceBadgeClasses,
} from '../lib/clinicUi.ts';
import { getDhakaDateIso, getDhakaDatetimeLocalIso } from '../shared/date.ts';
import { formatBdt } from '../shared/money.ts';
import type {
  Appointment,
  AppointmentServiceType,
  BankProvider,
  EecpTreatment,
  InstallmentPlan,
  MfsProvider,
  Patient,
  Payment,
  PaymentMethod,
  Refund,
  ServiceEnrollment,
} from '../shared/types.ts';

interface EnrichedTreatment extends EecpTreatment {
  patientName: string;
  patientCode: string;
}

interface EnrichedEnrollment extends ServiceEnrollment {
  patientName: string;
  patientCode: string;
  verifiedPaidPaisa: number;
  remainingBalancePaisa: number;
}

interface EnrichedConsultation extends Appointment {
  verifiedPaidPaisa: number;
  remainingFeePaisa: number;
}

interface PaymentsPayload {
  payments: Payment[];
  refunds: Refund[];
  installments: Array<InstallmentPlan & { patientName: string; patientCode: string }>;
  treatments: EnrichedTreatment[];
  serviceEnrollments: EnrichedEnrollment[];
  consultations: EnrichedConsultation[];
  patients: Patient[];
  activeBanks: BankProvider[];
  activeMfs: MfsProvider[];
}

interface ReceiptPayload {
  clinicName: string;
  clinicAddress: string;
  clinicPhone: string;
  receiptNumber: string;
  paymentCode: string;
  patientName: string;
  patientCode: string;
  patientPhone: string;
  serviceType?: AppointmentServiceType;
  paymentDatetime: string;
  amountPaisa: number;
  amountInWords: string;
  paymentMethod: PaymentMethod;
  providerName: string;
  externalTrxId: string;
  maskedSenderAccount: string;
  previousBalancePaisa: number;
  remainingBalancePaisa: number;
  verificationStatus: string;
  receivedByName: string;
  verifiedByName: string | null;
}

type PaymentTab = 'pending' | 'verified' | 'rejected' | 'installments' | 'refunds';

const PAYMENT_METHODS: PaymentMethod[] = [
  'Cash',
  'bKash/MFS',
  'Nagad/MFS',
  'Bank Transfer',
  'Card/POS',
  'Other',
];

export function PaymentsPage() {
  const { can } = useAuth();
  const [data, setData] = useState<PaymentsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalError, setModalError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [activeTab, setActiveTab] = useState<PaymentTab>('pending');
  const [query, setQuery] = useState('');
  const [serviceFilter, setServiceFilter] = useState<string>('ALL');

  const [showRecordModal, setShowRecordModal] = useState(false);
  const [showInstallmentModal, setShowInstallmentModal] = useState(false);
  const [showRefundModal, setShowRefundModal] = useState(false);
  const [rejectTarget, setRejectTarget] = useState<Payment | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectRefundTarget, setRejectRefundTarget] = useState<Refund | null>(null);
  const [rejectRefundReason, setRejectRefundReason] = useState('');
  const [receipt, setReceipt] = useState<ReceiptPayload | null>(null);

  const nowLocal = getDhakaDatetimeLocalIso();
  const today = getDhakaDateIso();

  // targetKey format: "ENR:<enrollmentId>" or "APT:<appointmentId>" or "TRT:<treatmentId>"
  const [payForm, setPayForm] = useState({
    patientId: '',
    targetKey: '',
    paymentDatetime: nowLocal,
    amountBdt: '15000',
    paymentMethod: 'bKash/MFS' as PaymentMethod,
    providerId: '',
    externalTrxId: '',
    maskedSenderAccount: '',
    confirmCashImmediately: false,
    remarks: '',
  });

  const [insForm, setInsForm] = useState({
    patientId: '',
    enrollmentId: '',
    installmentNumber: '2',
    dueDate: today,
    amountBdt: '15000',
    notes: '',
  });

  const [refForm, setRefForm] = useState({
    patientId: '',
    targetKey: '',
    refundDate: today,
    amountBdt: '5000',
    refundMethod: 'Cash' as PaymentMethod,
    reason: '',
  });

  const load = async (q = query, svc = serviceFilter) => {
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (q.trim()) params.set('q', q.trim());
      if (svc && svc !== 'ALL') params.set('serviceType', svc);
      const qs = params.toString() ? `?${params.toString()}` : '';
      const res = await apiFetch<PaymentsPayload>(`/api/payments${qs}`);
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load payments.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load('', 'ALL');
  }, []);

  const defaultTargetForPatient = (patientId: string, source: PaymentsPayload | null): string => {
    if (!source || !patientId) return '';
    const enr = source.serviceEnrollments.find((se) => se.patientId === patientId);
    if (enr) return `ENR:${enr.id}`;
    const apt = source.consultations.find(
      (c) =>
        c.patientId === patientId &&
        c.status !== 'Cancelled' &&
        c.status !== 'No Show' &&
        c.remainingFeePaisa > 0,
    );
    if (apt) return `APT:${apt.id}`;
    const trt = source.treatments.find((t) => t.patientId === patientId);
    if (trt) return `TRT:${trt.id}`;
    return '';
  };

  const openRecordModal = () => {
    const firstPatient = data?.patients[0];
    const defaultMfs = data?.activeMfs[0]?.id ?? '';
    setModalError('');
    setPayForm({
      patientId: firstPatient?.id ?? '',
      targetKey: defaultTargetForPatient(firstPatient?.id ?? '', data),
      paymentDatetime: getDhakaDatetimeLocalIso(),
      amountBdt: '15000',
      paymentMethod: 'bKash/MFS',
      providerId: defaultMfs,
      externalTrxId: '',
      maskedSenderAccount: '',
      confirmCashImmediately: can('payments.verify'),
      remarks: '',
    });
    setShowRecordModal(true);
  };

  const resolvePaymentTargetPayload = (targetKey: string) => {
    if (targetKey.startsWith('APT:')) {
      const appointmentId = targetKey.slice(4);
      return {
        serviceType: 'CONSULTATION' as AppointmentServiceType,
        appointmentId,
        serviceEnrollmentId: null,
        treatmentId: '',
      };
    }
    if (targetKey.startsWith('ENR:')) {
      const enrollmentId = targetKey.slice(4);
      const enr = data?.serviceEnrollments.find((se) => se.id === enrollmentId);
      return {
        serviceType: (enr?.serviceType ?? 'EECP') as AppointmentServiceType,
        appointmentId: null,
        serviceEnrollmentId: enrollmentId,
        treatmentId: enr?.legacyTreatmentId ?? '',
      };
    }
    const treatmentId = targetKey.startsWith('TRT:') ? targetKey.slice(4) : targetKey;
    return {
      serviceType: 'EECP' as AppointmentServiceType,
      appointmentId: null,
      serviceEnrollmentId: null,
      treatmentId,
    };
  };

  const handleRecordPayment = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    setFeedback('');
    const targetPayload = resolvePaymentTargetPayload(payForm.targetKey);
    try {
      const res = await apiFetch<{ payment: Payment }>('/api/payments', {
        method: 'POST',
        body: JSON.stringify({
          patientId: payForm.patientId,
          ...targetPayload,
          paymentDatetime: payForm.paymentDatetime,
          amountBdt: Number(payForm.amountBdt),
          paymentMethod: payForm.paymentMethod,
          providerId:
            payForm.paymentMethod === 'Bank Transfer' ||
            payForm.paymentMethod === 'bKash/MFS' ||
            payForm.paymentMethod === 'Nagad/MFS'
              ? payForm.providerId || null
              : null,
          externalTrxId:
            payForm.paymentMethod === 'Cash'
              ? 'N/A — Cash Payment'
              : payForm.externalTrxId.trim(),
          maskedSenderAccount: payForm.maskedSenderAccount,
          confirmCashImmediately:
            can('payments.verify') && payForm.paymentMethod === 'Cash' && payForm.confirmCashImmediately,
          remarks: payForm.remarks,
        }),
      });
      setShowRecordModal(false);
      setFeedback(
        `Recorded ${res.payment.paymentCode} (${res.payment.receiptNumber}) — Status: ${res.payment.verificationStatus}.`,
      );
      setActiveTab(res.payment.verificationStatus === 'Verified' ? 'verified' : 'pending');
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to record payment.');
    }
  };

  const handleVerify = async (paymentId: string) => {
    setError('');
    setFeedback('');
    try {
      const res = await apiFetch<{ payment: Payment }>(`/api/payments/${paymentId}/verify`, {
        method: 'POST',
      });
      setFeedback(`Verified payment ${res.payment.paymentCode} (${res.payment.receiptNumber}).`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify payment.');
    }
  };

  const handleRejectSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!rejectTarget) return;
    setModalError('');
    try {
      const res = await apiFetch<{ payment: Payment }>(`/api/payments/${rejectTarget.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: rejectReason }),
      });
      setRejectTarget(null);
      setRejectReason('');
      setFeedback(`Rejected payment ${res.payment.paymentCode}.`);
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to reject payment.');
    }
  };

  const openReceipt = async (paymentId: string) => {
    setError('');
    try {
      const res = await apiFetch<{ receipt: ReceiptPayload }>(`/api/payments/${paymentId}/receipt`);
      setReceipt(res.receipt);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load receipt.');
    }
  };

  const handleCreateInstallment = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    const selectedEnr = data?.serviceEnrollments.find((se) => se.id === insForm.enrollmentId);
    try {
      await apiFetch('/api/payments/installments', {
        method: 'POST',
        body: JSON.stringify({
          patientId: insForm.patientId,
          serviceEnrollmentId: selectedEnr ? selectedEnr.id : null,
          treatmentId: selectedEnr ? selectedEnr.legacyTreatmentId ?? null : insForm.enrollmentId,
          installmentNumber: Number(insForm.installmentNumber),
          dueDate: insForm.dueDate,
          amountBdt: Number(insForm.amountBdt),
          notes: insForm.notes,
        }),
      });
      setShowInstallmentModal(false);
      setFeedback('Added installment schedule item.');
      setActiveTab('installments');
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to add installment.');
    }
  };

  const handleCreateRefund = async (e: FormEvent) => {
    e.preventDefault();
    setModalError('');
    const targetPayload = resolvePaymentTargetPayload(refForm.targetKey);
    try {
      await apiFetch('/api/payments/refunds', {
        method: 'POST',
        body: JSON.stringify({
          patientId: refForm.patientId,
          ...targetPayload,
          refundDate: refForm.refundDate,
          amountBdt: Number(refForm.amountBdt),
          refundMethod: refForm.refundMethod,
          reason: refForm.reason,
        }),
      });
      setShowRefundModal(false);
      setFeedback('Recorded refund request (Pending Verification).');
      setActiveTab('refunds');
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to record refund.');
    }
  };

  const handleVerifyRefund = async (refundId: string) => {
    setError('');
    try {
      await apiFetch(`/api/payments/refunds/${refundId}/verify`, { method: 'POST' });
      setFeedback('Verified refund and updated patient ledger.');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to verify refund.');
    }
  };

  const handleRejectRefundSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!rejectRefundTarget) return;
    setModalError('');
    try {
      await apiFetch(`/api/payments/refunds/${rejectRefundTarget.id}/reject`, {
        method: 'POST',
        body: JSON.stringify({ reason: rejectRefundReason }),
      });
      setFeedback(`Rejected refund ${rejectRefundTarget.refundCode}.`);
      setRejectRefundTarget(null);
      setRejectRefundReason('');
      await load();
    } catch (err) {
      setModalError(err instanceof Error ? err.message : 'Unable to reject refund.');
    }
  };

  const handleInstallmentStatusChange = async (
    installmentId: string,
    status: InstallmentPlan['status'],
  ) => {
    setError('');
    try {
      await apiFetch(`/api/payments/installments/${installmentId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setFeedback(`Updated installment status to ${status}.`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update installment status.');
    }
  };

  if (loading && !data) {
    return <div className="p-8 text-sm text-slate-500">Loading payment ledger...</div>;
  }

  const allPayments = data?.payments ?? [];
  const pendingPayments = allPayments.filter((p) => p.verificationStatus === 'Pending Verification');
  const verifiedPayments = allPayments.filter((p) => p.verificationStatus === 'Verified');
  const rejectedPayments = allPayments.filter((p) => p.verificationStatus === 'Rejected');

  const visiblePayments =
    activeTab === 'pending'
      ? pendingPayments
      : activeTab === 'verified'
        ? verifiedPayments
        : rejectedPayments;

  const payEnrollments = (data?.serviceEnrollments ?? []).filter((se) => se.patientId === payForm.patientId);
  const payConsultations = (data?.consultations ?? []).filter(
    (c) =>
      c.patientId === payForm.patientId &&
      c.status !== 'Cancelled' &&
      c.status !== 'No Show' &&
      c.remainingFeePaisa > 0,
  );
  const payFallbackTreatments =
    payEnrollments.length === 0
      ? (data?.treatments ?? []).filter((t) => t.patientId === payForm.patientId)
      : [];

  const insEnrollments = (data?.serviceEnrollments ?? []).filter((se) => se.patientId === insForm.patientId);
  const insFallbackTreatments =
    insEnrollments.length === 0
      ? (data?.treatments ?? []).filter((t) => t.patientId === insForm.patientId)
      : [];

  const refEnrollments = (data?.serviceEnrollments ?? []).filter((se) => se.patientId === refForm.patientId);
  const refConsultations = (data?.consultations ?? []).filter(
    (c) => c.patientId === refForm.patientId && c.verifiedPaidPaisa > 0,
  );
  const refFallbackTreatments =
    refEnrollments.length === 0
      ? (data?.treatments ?? []).filter((t) => t.patientId === refForm.patientId)
      : [];

  const isBank = payForm.paymentMethod === 'Bank Transfer';
  const isMfs = payForm.paymentMethod === 'bKash/MFS' || payForm.paymentMethod === 'Nagad/MFS';
  const isCash = payForm.paymentMethod === 'Cash';
  const selectedBank = isBank
    ? (data?.activeBanks ?? []).find((b) => b.id === payForm.providerId) ?? null
    : null;
  const selectedMfs = isMfs
    ? (data?.activeMfs ?? []).find((m) => m.id === payForm.providerId) ?? null
    : null;

  const filteredRefunds = (data?.refunds ?? []).filter(
    (r) => serviceFilter === 'ALL' || (r.serviceType ?? 'EECP') === serviceFilter,
  );

  return (
    <div className="space-y-5">
      {error && (
        <div
          role="alert"
          className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between gap-3 no-print"
        >
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} className="text-xs font-semibold underline shrink-0">
            Dismiss
          </button>
        </div>
      )}
      {feedback && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-sm flex items-center justify-between gap-3 no-print">
          <span>{feedback}</span>
          <button type="button" onClick={() => setFeedback('')} className="text-xs font-semibold underline shrink-0">
            Dismiss
          </button>
        </div>
      )}

      {/* Search, Service Filter & Primary Actions */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 no-print">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void load(query, serviceFilter);
          }}
          className="flex flex-wrap items-center gap-2 flex-1 min-w-[240px]"
        >
          <div className="relative flex-1 min-w-[200px] max-w-sm">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search receipt #, TrxID, payment code, patient..."
              className="w-full pl-9 pr-3 py-2 text-xs border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-red-200"
            />
          </div>
          <select
            aria-label="Filter by service"
            value={serviceFilter}
            onChange={(e) => {
              const nextSvc = e.target.value;
              setServiceFilter(nextSvc);
              void load(query, nextSvc);
            }}
            className="px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
          >
            <option value="ALL">All Services</option>
            <option value="EECP">EECP Therapy</option>
            <option value="DETOX">Detox Medicine</option>
            <option value="DIET_CARD">Diet Card</option>
            <option value="CONSULTATION">Doctor Consultation</option>
          </select>
          <button
            type="submit"
            className="px-3 py-2 text-xs font-medium bg-slate-100 hover:bg-slate-200 rounded-lg text-slate-800"
          >
            Search
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2">
          {can('payments.create') && (
            <>
              <button
                type="button"
                onClick={() => {
                  const p0 = data?.patients[0];
                  const enr0 = data?.serviceEnrollments.find((se) => se.patientId === p0?.id);
                  const trt0 = data?.treatments.find((t) => t.patientId === p0?.id);
                  setModalError('');
                  setInsForm((f) => ({
                    ...f,
                    patientId: p0?.id ?? '',
                    enrollmentId: enr0?.id ?? trt0?.id ?? '',
                  }));
                  setShowInstallmentModal(true);
                }}
                className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg text-slate-700 hover:bg-slate-50"
              >
                + Add Installment
              </button>
              <button
                type="button"
                onClick={openRecordModal}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg text-xs font-semibold"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                <span>Record Manual Payment</span>
              </button>
            </>
          )}
          {can('payments.refund') && (
            <button
              type="button"
              onClick={() => {
                const p0 = data?.patients[0];
                setModalError('');
                setRefForm((f) => ({
                  ...f,
                  patientId: p0?.id ?? '',
                  targetKey: defaultTargetForPatient(p0?.id ?? '', data),
                }));
                setShowRefundModal(true);
              }}
              className="inline-flex items-center gap-1 px-3 py-2 text-xs font-medium border border-red-200 text-[#DC2626] rounded-lg hover:bg-red-50"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Record Refund</span>
            </button>
          )}
        </div>
      </div>

      {/* Verification & Ledger Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2 no-print">
        {[
          { id: 'pending' as PaymentTab, label: `Pending Verification (${pendingPayments.length})` },
          { id: 'verified' as PaymentTab, label: `Verified (${verifiedPayments.length})` },
          { id: 'rejected' as PaymentTab, label: `Rejected (${rejectedPayments.length})` },
          { id: 'installments' as PaymentTab, label: `Installments (${data?.installments.length ?? 0})` },
          { id: 'refunds' as PaymentTab, label: `Refunds (${filteredRefunds.length})` },
        ].map((tab) => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setActiveTab(tab.id)}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors ${
              activeTab === tab.id
                ? 'bg-[#DC2626] text-white'
                : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-50'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Payments Table */}
      {(activeTab === 'pending' || activeTab === 'verified' || activeTab === 'rejected') && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden no-print">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-3 px-4 font-semibold">Receipt / Code</th>
                  <th className="py-3 px-4 font-semibold">Patient</th>
                  <th className="py-3 px-4 font-semibold">Service</th>
                  <th className="py-3 px-4 font-semibold">Method &amp; Provider</th>
                  <th className="py-3 px-4 font-semibold">External TrxID</th>
                  <th className="py-3 px-4 font-semibold text-right">Amount</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visiblePayments.map((p) => {
                  const svc = p.serviceType ?? 'EECP';
                  return (
                    <tr key={p.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <div className="font-mono font-bold text-slate-900">{p.receiptNumber}</div>
                        <div className="text-[11px] text-slate-500 font-mono">
                          {p.paymentCode} · {p.paymentDatetime.slice(0, 10)}
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">{p.patientName}</div>
                        <div className="text-[11px] text-slate-500 font-mono">{p.patientCode}</div>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-semibold ${getServiceBadgeClasses(svc)}`}
                        >
                          {SERVICE_TYPE_LABELS[svc]}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-medium text-slate-900">{p.paymentMethod}</div>
                        {p.providerSnapshot && (
                          <div className="text-[11px] text-slate-500">
                            {p.providerSnapshot.providerName} · {p.providerSnapshot.maskedAccountNumber}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-700">
                        <div>{p.externalTrxId}</div>
                        {p.maskedSenderAccount && (
                          <div className="text-[11px] text-slate-500">From: {p.maskedSenderAccount}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-slate-900 tabular-nums">
                        {formatBdt(p.amountPaisa)}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`font-semibold ${
                            p.verificationStatus === 'Verified'
                              ? 'text-emerald-700'
                              : p.verificationStatus === 'Rejected'
                                ? 'text-[#DC2626]'
                                : 'text-amber-700'
                          }`}
                        >
                          {p.verificationStatus}
                        </span>
                        {p.rejectionReason && (
                          <div
                            className="text-[11px] text-red-700 max-w-[200px] truncate"
                            title={p.rejectionReason}
                          >
                            {p.rejectionReason}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center gap-2">
                          {p.verificationStatus === 'Pending Verification' && can('payments.verify') && (
                            <>
                              <button
                                type="button"
                                onClick={() => void handleVerify(p.id)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-md font-semibold"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Verify</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setModalError('');
                                  setRejectTarget(p);
                                  setRejectReason('');
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 border border-red-300 text-[#DC2626] hover:bg-red-50 rounded-md font-semibold"
                              >
                                <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                                <span>Reject</span>
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => void openReceipt(p.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-md font-medium"
                          >
                            <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Receipt</span>
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {visiblePayments.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-slate-500">
                      No payment records in this tab.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Installments Tab */}
      {activeTab === 'installments' && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden no-print">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-3 px-4 font-semibold">Patient</th>
                  <th className="py-3 px-4 font-semibold">Service Enrollment</th>
                  <th className="py-3 px-4 font-semibold">Installment #</th>
                  <th className="py-3 px-4 font-semibold">Due Date</th>
                  <th className="py-3 px-4 font-semibold text-right">Amount</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {(data?.installments ?? []).map((ins) => {
                  const enr = data?.serviceEnrollments.find(
                    (se) =>
                      se.id === ins.serviceEnrollmentId ||
                      (ins.treatmentId && se.legacyTreatmentId === ins.treatmentId),
                  );
                  return (
                    <tr key={ins.id}>
                      <td className="py-3 px-4 font-semibold text-slate-900">
                        {ins.patientName} <span className="font-mono text-slate-500">({ins.patientCode})</span>
                      </td>
                      <td className="py-3 px-4">
                        {enr ? (
                          <span
                            className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-semibold ${getServiceBadgeClasses(enr.serviceType)}`}
                          >
                            {enr.enrollmentCode} · {SERVICE_TYPE_LABELS[enr.serviceType]}
                          </span>
                        ) : (
                          <span className="font-mono text-slate-500">{ins.treatmentId || '—'}</span>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono">#{ins.installmentNumber}</td>
                      <td className="py-3 px-4 font-mono tabular-nums">{ins.dueDate}</td>
                      <td className="py-3 px-4 text-right font-mono font-bold tabular-nums">
                        {formatBdt(ins.amountPaisa)}
                      </td>
                      <td className="py-3 px-4">
                        {can('payments.create') ? (
                          <select
                            aria-label={`Installment #${ins.installmentNumber} status`}
                            value={ins.status}
                            onChange={(e) =>
                              void handleInstallmentStatusChange(
                                ins.id,
                                e.target.value as InstallmentPlan['status'],
                              )
                            }
                            className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white font-medium"
                          >
                            <option value="Pending">Pending</option>
                            <option value="Paid">Paid</option>
                            <option value="Overdue">Overdue</option>
                            <option value="Waived">Waived</option>
                          </select>
                        ) : (
                          <span
                            className={`font-semibold ${
                              ins.status === 'Paid'
                                ? 'text-emerald-700'
                                : ins.status === 'Overdue'
                                  ? 'text-[#DC2626]'
                                  : 'text-amber-700'
                            }`}
                          >
                            {ins.status}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-600">{ins.notes || '—'}</td>
                    </tr>
                  );
                })}
                {(data?.installments ?? []).length === 0 && (
                  <tr>
                    <td colSpan={7} className="py-10 text-center text-slate-500">
                      No installment schedules recorded.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Refunds Tab */}
      {activeTab === 'refunds' && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden no-print">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="py-3 px-4 font-semibold">Refund Code</th>
                  <th className="py-3 px-4 font-semibold">Patient</th>
                  <th className="py-3 px-4 font-semibold">Service</th>
                  <th className="py-3 px-4 font-semibold">Date &amp; Method</th>
                  <th className="py-3 px-4 font-semibold">Reason</th>
                  <th className="py-3 px-4 font-semibold text-right">Amount</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRefunds.map((r) => {
                  const svc = r.serviceType ?? 'EECP';
                  return (
                    <tr key={r.id}>
                      <td className="py-3 px-4 font-mono font-bold text-slate-900">{r.refundCode}</td>
                      <td className="py-3 px-4 font-semibold text-slate-900">
                        {r.patientName} <span className="font-mono text-slate-500">({r.patientCode})</span>
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`inline-flex px-2 py-0.5 rounded border text-[11px] font-semibold ${getServiceBadgeClasses(svc)}`}
                        >
                          {SERVICE_TYPE_LABELS[svc]}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        {r.refundDate} · {r.refundMethod}
                      </td>
                      <td className="py-3 px-4 text-slate-600">{r.reason}</td>
                      <td className="py-3 px-4 text-right font-mono font-bold text-[#DC2626] tabular-nums">
                        {formatBdt(r.amountPaisa)}
                      </td>
                      <td className="py-3 px-4">
                        <span
                          className={`font-semibold ${
                            r.verificationStatus === 'Verified'
                              ? 'text-emerald-700'
                              : r.verificationStatus === 'Rejected'
                                ? 'text-[#DC2626]'
                                : 'text-amber-700'
                          }`}
                        >
                          {r.verificationStatus}
                        </span>
                      </td>
                      <td className="py-3 px-4 text-right">
                        {r.verificationStatus === 'Pending Verification' && can('payments.verify') && (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleVerifyRefund(r.id)}
                              className="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-md font-semibold"
                            >
                              Verify Refund
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setModalError('');
                                setRejectRefundTarget(r);
                                setRejectRefundReason('');
                              }}
                              className="px-2.5 py-1 border border-red-300 text-[#DC2626] hover:bg-red-50 rounded-md font-semibold"
                            >
                              Reject
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {filteredRefunds.length === 0 && (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-slate-500">
                      No refund requests recorded.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Record Manual Payment Modal */}
      {showRecordModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-2xl max-w-lg w-full border border-slate-200 shadow-xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900 flex items-center gap-2">
                <CreditCard className="w-4 h-4 text-[#DC2626]" aria-hidden="true" />
                <span>Record Manual Payment</span>
              </h3>
              <button
                type="button"
                onClick={() => {
                  setShowRecordModal(false);
                  setModalError('');
                }}
                className="p-1 text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleRecordPayment} className="p-5 space-y-4 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Patient *</label>
                <select
                  required
                  value={payForm.patientId}
                  onChange={(e) => {
                    const pid = e.target.value;
                    setPayForm((f) => ({
                      ...f,
                      patientId: pid,
                      targetKey: defaultTargetForPatient(pid, data),
                    }));
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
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
                <label className="block font-semibold text-slate-700 mb-1">
                  Service Enrollment or Doctor Consultation *
                </label>
                <select
                  required
                  value={payForm.targetKey}
                  onChange={(e) => {
                    const nextKey = e.target.value;
                    let nextAmount = payForm.amountBdt;
                    if (nextKey.startsWith('APT:')) {
                      const apt = payConsultations.find((c) => c.id === nextKey.slice(4));
                      if (apt && apt.remainingFeePaisa > 0) {
                        nextAmount = String(Math.round(apt.remainingFeePaisa / 100));
                      }
                    }
                    setPayForm((f) => ({ ...f, targetKey: nextKey, amountBdt: nextAmount }));
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Select service package or consultation...</option>
                  {payEnrollments.map((se) => (
                    <option key={se.id} value={`ENR:${se.id}`}>
                      [{SERVICE_TYPE_LABELS[se.serviceType]}] {se.enrollmentCode} — Net{' '}
                      {formatBdt(se.netPackagePaisa)} ({formatEnrollmentTargetLabel(se)} · Due{' '}
                      {formatBdt(se.remainingBalancePaisa)})
                    </option>
                  ))}
                  {payConsultations.map((c) => (
                    <option key={c.id} value={`APT:${c.id}`}>
                      [Doctor Consultation] {c.appointmentCode} ({c.appointmentDate}) — Due{' '}
                      {formatBdt(c.remainingFeePaisa)}
                    </option>
                  ))}
                  {payFallbackTreatments.map((t) => (
                    <option key={t.id} value={`TRT:${t.id}`}>
                      [EECP Therapy] {t.treatmentCode} — Net {formatBdt(t.netPackagePaisa)} (
                      {t.completedSessionsCount}/{t.totalSessionsTarget ?? 36})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Amount (BDT ৳) *</label>
                  <input
                    type="number"
                    required
                    min={1}
                    step="0.01"
                    value={payForm.amountBdt}
                    onChange={(e) => setPayForm((f) => ({ ...f, amountBdt: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Payment Date/Time *</label>
                  <input
                    type="datetime-local"
                    required
                    value={payForm.paymentDatetime}
                    onChange={(e) => setPayForm((f) => ({ ...f, paymentDatetime: e.target.value }))}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Payment Method *</label>
                <select
                  value={payForm.paymentMethod}
                  onChange={(e) => {
                    const method = e.target.value as PaymentMethod;
                    let nextProvider = '';
                    if (method === 'Bank Transfer') nextProvider = data?.activeBanks[0]?.id ?? '';
                    if (method === 'bKash/MFS' || method === 'Nagad/MFS') {
                      nextProvider = data?.activeMfs[0]?.id ?? '';
                    }
                    setPayForm((f) => ({ ...f, paymentMethod: method, providerId: nextProvider }));
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>

              {isBank && (
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Active Clinic Bank Account *
                  </label>
                  <select
                    required
                    value={payForm.providerId}
                    onChange={(e) => setPayForm((f) => ({ ...f, providerId: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Select bank account...</option>
                    {(data?.activeBanks ?? []).map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.bankName} — {b.maskedAccountNumber} ({b.branch})
                      </option>
                    ))}
                  </select>
                  {selectedBank && (
                    <div className="mt-2 p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-700">
                      <div className="font-semibold text-slate-900">
                        {selectedBank.bankName} · {selectedBank.branch}
                      </div>
                      <div>
                        Title: {selectedBank.accountName} · Masked Acct:{' '}
                        <span className="font-mono font-semibold">{selectedBank.maskedAccountNumber}</span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {isMfs && (
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Active MFS Provider *
                  </label>
                  <select
                    required
                    value={payForm.providerId}
                    onChange={(e) => setPayForm((f) => ({ ...f, providerId: e.target.value }))}
                    className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="">Select MFS provider...</option>
                    {(data?.activeMfs ?? []).map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.providerName} — {m.maskedAccountNumber} ({m.accountType})
                      </option>
                    ))}
                  </select>
                  {selectedMfs && (
                    <div className="mt-2 p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-[11px] text-slate-700">
                      <div className="font-semibold text-slate-900">
                        {selectedMfs.providerName} ({selectedMfs.accountType})
                      </div>
                      <div>
                        Holder: {selectedMfs.accountName} · Masked Number:{' '}
                        <span className="font-mono font-semibold">{selectedMfs.maskedAccountNumber}</span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {isCash ? (
                <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
                  <div className="text-slate-700">
                    External TrxID: <strong className="font-mono">N/A — Cash Payment</strong>
                  </div>
                  {can('payments.verify') ? (
                    <label className="flex items-center gap-2 text-slate-800 font-medium cursor-pointer">
                      <input
                        type="checkbox"
                        checked={payForm.confirmCashImmediately}
                        onChange={(e) =>
                          setPayForm((f) => ({ ...f, confirmCashImmediately: e.target.checked }))
                        }
                      />
                      <span>Confirm cash receipt immediately (marks Verified)</span>
                    </label>
                  ) : (
                    <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2.5 py-1.5">
                      Cash payment will be recorded as <strong>Pending Verification</strong> for Manager/Admin
                      confirmation.
                    </div>
                  )}
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">External TrxID *</label>
                    <input
                      type="text"
                      required
                      value={payForm.externalTrxId}
                      onChange={(e) => setPayForm((f) => ({ ...f, externalTrxId: e.target.value }))}
                      placeholder="e.g. BKS992104"
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Sender Account (Masked)
                    </label>
                    <input
                      type="text"
                      value={payForm.maskedSenderAccount}
                      onChange={(e) =>
                        setPayForm((f) => ({ ...f, maskedSenderAccount: e.target.value }))
                      }
                      placeholder="e.g. 017****8812"
                      className="w-full px-3 py-2 border border-slate-300 rounded-lg font-mono"
                    />
                  </div>
                </div>
              )}

              <div>
                <label className="block font-semibold text-slate-700 mb-1">Remarks</label>
                <input
                  type="text"
                  value={payForm.remarks}
                  onChange={(e) => setPayForm((f) => ({ ...f, remarks: e.target.value }))}
                  placeholder="Optional installment or deposit note"
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowRecordModal(false);
                    setModalError('');
                  }}
                  className="px-4 py-2 border border-slate-300 rounded-lg font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[#DC2626] hover:bg-[#b91c1c] text-white rounded-lg font-semibold"
                >
                  Save Payment Entry
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Payment Modal */}
      {rejectTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-xl p-5 space-y-4">
            <h3 className="font-display text-base font-bold text-slate-900">
              Reject Payment {rejectTarget.paymentCode}
            </h3>
            <p className="text-xs text-slate-600">
              Enter the audit reason for rejecting {formatBdt(rejectTarget.amountPaisa)} from{' '}
              {rejectTarget.patientName} (TrxID: {rejectTarget.externalTrxId}).
            </p>
            <form onSubmit={handleRejectSubmit} className="space-y-3 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <textarea
                rows={3}
                required
                minLength={5}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="e.g. TrxID not matched in bKash merchant statement..."
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setRejectTarget(null);
                    setModalError('');
                  }}
                  className="px-4 py-2 border border-slate-300 rounded-lg font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[#DC2626] text-white rounded-lg font-semibold"
                >
                  Confirm Rejection
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reject Refund Modal */}
      {rejectRefundTarget && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-xl p-5 space-y-4">
            <h3 className="font-display text-base font-bold text-slate-900">
              Reject Refund {rejectRefundTarget.refundCode}
            </h3>
            <p className="text-xs text-slate-600">
              Enter the audit reason for rejecting {formatBdt(rejectRefundTarget.amountPaisa)} refund for{' '}
              {rejectRefundTarget.patientName}.
            </p>
            <form onSubmit={handleRejectRefundSubmit} className="space-y-3 text-xs">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <textarea
                rows={3}
                required
                minLength={5}
                value={rejectRefundReason}
                onChange={(e) => setRejectRefundReason(e.target.value)}
                placeholder="Reason for rejecting refund request..."
                className="w-full px-3 py-2 border border-slate-300 rounded-lg"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setRejectRefundTarget(null);
                    setModalError('');
                  }}
                  className="px-4 py-2 border border-slate-300 rounded-lg font-medium text-slate-700"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[#DC2626] text-white rounded-lg font-semibold"
                >
                  Confirm Rejection
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Installment Modal */}
      {showInstallmentModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">Add Installment Plan Item</h3>
              <button
                type="button"
                onClick={() => {
                  setShowInstallmentModal(false);
                  setModalError('');
                }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateInstallment} className="space-y-3">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block font-semibold mb-1">Patient *</label>
                <select
                  required
                  value={insForm.patientId}
                  onChange={(e) => {
                    const pid = e.target.value;
                    const enr = data?.serviceEnrollments.find((se) => se.patientId === pid);
                    const trt = data?.treatments.find((t) => t.patientId === pid);
                    setInsForm((f) => ({
                      ...f,
                      patientId: pid,
                      enrollmentId: enr?.id ?? trt?.id ?? '',
                    }));
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  {(data?.patients ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.patientCode} — {p.fullName}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Service Enrollment *</label>
                <select
                  required
                  value={insForm.enrollmentId}
                  onChange={(e) => setInsForm((f) => ({ ...f, enrollmentId: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Select service enrollment...</option>
                  {insEnrollments.map((se) => (
                    <option key={se.id} value={se.id}>
                      [{SERVICE_TYPE_LABELS[se.serviceType]}] {se.enrollmentCode} — Due{' '}
                      {formatBdt(se.remainingBalancePaisa)}
                    </option>
                  ))}
                  {insFallbackTreatments.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.treatmentCode}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Inst #</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={insForm.installmentNumber}
                    onChange={(e) => setInsForm((f) => ({ ...f, installmentNumber: e.target.value }))}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Due Date</label>
                  <input
                    type="date"
                    required
                    value={insForm.dueDate}
                    onChange={(e) => setInsForm((f) => ({ ...f, dueDate: e.target.value }))}
                    className="w-full px-2 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Amount (BDT)</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={insForm.amountBdt}
                    onChange={(e) => setInsForm((f) => ({ ...f, amountBdt: e.target.value }))}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">Notes</label>
                <input
                  type="text"
                  value={insForm.notes}
                  onChange={(e) => setInsForm((f) => ({ ...f, notes: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowInstallmentModal(false);
                    setModalError('');
                  }}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[#DC2626] text-white rounded-lg font-semibold"
                >
                  Save Installment
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Record Refund Modal */}
      {showRefundModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 no-print">
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-xl p-5 space-y-4 text-xs">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-base font-bold text-slate-900">Record Patient Refund</h3>
              <button
                type="button"
                onClick={() => {
                  setShowRefundModal(false);
                  setModalError('');
                }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleCreateRefund} className="space-y-3">
              {modalError && (
                <div role="alert" className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded-lg text-xs">
                  {modalError}
                </div>
              )}
              <div>
                <label className="block font-semibold mb-1">Patient *</label>
                <select
                  required
                  value={refForm.patientId}
                  onChange={(e) => {
                    const pid = e.target.value;
                    setRefForm((f) => ({
                      ...f,
                      patientId: pid,
                      targetKey: defaultTargetForPatient(pid, data),
                    }));
                  }}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  {(data?.patients ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.patientCode} — {p.fullName}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold mb-1">Service or Consultation *</label>
                <select
                  required
                  value={refForm.targetKey}
                  onChange={(e) => setRefForm((f) => ({ ...f, targetKey: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Select service or consultation...</option>
                  {refEnrollments.map((se) => (
                    <option key={se.id} value={`ENR:${se.id}`}>
                      [{SERVICE_TYPE_LABELS[se.serviceType]}] {se.enrollmentCode} — Verified Paid{' '}
                      {formatBdt(se.verifiedPaidPaisa)}
                    </option>
                  ))}
                  {refConsultations.map((c) => (
                    <option key={c.id} value={`APT:${c.id}`}>
                      [Doctor Consultation] {c.appointmentCode} — Paid {formatBdt(c.verifiedPaidPaisa)}
                    </option>
                  ))}
                  {refFallbackTreatments.map((t) => (
                    <option key={t.id} value={`TRT:${t.id}`}>
                      {t.treatmentCode}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block font-semibold mb-1">Date</label>
                  <input
                    type="date"
                    required
                    value={refForm.refundDate}
                    onChange={(e) => setRefForm((f) => ({ ...f, refundDate: e.target.value }))}
                    className="w-full px-2 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Amount (BDT)</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={refForm.amountBdt}
                    onChange={(e) => setRefForm((f) => ({ ...f, amountBdt: e.target.value }))}
                    className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block font-semibold mb-1">Method</label>
                  <select
                    value={refForm.refundMethod}
                    onChange={(e) =>
                      setRefForm((f) => ({ ...f, refundMethod: e.target.value as PaymentMethod }))
                    }
                    className="w-full px-2 py-2 border border-slate-300 rounded-lg bg-white"
                  >
                    {PAYMENT_METHODS.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block font-semibold mb-1">Reason *</label>
                <textarea
                  rows={2}
                  required
                  minLength={5}
                  value={refForm.reason}
                  onChange={(e) => setRefForm((f) => ({ ...f, reason: e.target.value }))}
                  className="w-full px-3 py-2 border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowRefundModal(false);
                    setModalError('');
                  }}
                  className="px-4 py-2 border border-slate-300 rounded-lg"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 bg-[#DC2626] text-white rounded-lg font-semibold"
                >
                  Submit Refund
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Printable Official Clinic Receipt Modal */}
      {receipt && (
        <div className="fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-2xl w-full border border-slate-200 shadow-2xl overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between no-print">
              <span className="text-xs font-semibold text-slate-600">
                Official Clinic Payment Receipt — {receipt.receiptNumber}
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#DC2626] text-white rounded-lg text-xs font-semibold"
                >
                  <Printer className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Print / Save PDF</span>
                </button>
                <button
                  type="button"
                  onClick={() => setReceipt(null)}
                  className="p-1 text-slate-500 hover:text-slate-900"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            <div className="p-8 space-y-5 text-xs text-slate-900">
              <div className="flex items-center justify-between gap-4 border-b-2 border-[#DC2626] pb-4">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-20 h-20 p-1 rounded-lg border border-slate-200 bg-white flex items-center justify-center shrink-0">
                    <img
                      src={OFFICIAL_CLINIC_LOGO_URL}
                      alt="LID Heart Center Official Logo"
                      className="w-full h-full object-contain select-none"
                    />
                  </div>
                  <div className="min-w-0">
                    <h2 className="font-display text-xl font-bold text-[#DC2626]">{receipt.clinicName}</h2>
                    <p className="text-slate-600 mt-0.5">{receipt.clinicAddress}</p>
                    <p className="text-slate-600">Phone: {receipt.clinicPhone}</p>
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-sm font-bold tracking-wide uppercase text-slate-900">
                    Money Receipt
                  </div>
                  <div className="font-mono font-bold text-[#DC2626] mt-0.5">{receipt.receiptNumber}</div>
                  <div className="text-[11px] text-slate-500 font-mono">{receipt.paymentCode}</div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 bg-slate-50 p-4 rounded-xl border border-slate-200">
                <div>
                  <div className="text-slate-500">Patient Name</div>
                  <div className="font-bold text-sm">{receipt.patientName}</div>
                  <div className="text-slate-600 font-mono">
                    {receipt.patientCode} · {receipt.patientPhone}
                  </div>
                  <div className="text-[11px] text-slate-600 mt-1">
                    Service: <strong>{SERVICE_TYPE_LABELS[receipt.serviceType ?? 'EECP']}</strong>
                  </div>
                </div>
                <div className="text-right">
                  <div className="text-slate-500">Payment Date &amp; Status</div>
                  <div className="font-semibold">
                    {receipt.paymentDatetime.replace('T', ' ').slice(0, 16)}
                  </div>
                  <div className="font-bold text-emerald-700">{receipt.verificationStatus}</div>
                </div>
              </div>

              <table className="w-full border border-slate-200">
                <thead className="bg-slate-100 text-slate-700">
                  <tr>
                    <th className="py-2 px-3 text-left">Payment Channel</th>
                    <th className="py-2 px-3 text-left">External TrxID</th>
                    <th className="py-2 px-3 text-right">Previous Balance</th>
                    <th className="py-2 px-3 text-right">Amount Paid</th>
                    <th className="py-2 px-3 text-right">Remaining Balance</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td className="py-3 px-3">
                      <div className="font-semibold">{receipt.paymentMethod}</div>
                      <div className="text-[11px] text-slate-500">{receipt.providerName}</div>
                    </td>
                    <td className="py-3 px-3 font-mono">{receipt.externalTrxId}</td>
                    <td className="py-3 px-3 text-right font-mono tabular-nums">
                      {formatBdt(receipt.previousBalancePaisa)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono font-bold text-sm tabular-nums">
                      {formatBdt(receipt.amountPaisa)}
                    </td>
                    <td className="py-3 px-3 text-right font-mono font-bold tabular-nums">
                      {formatBdt(receipt.remainingBalancePaisa)}
                    </td>
                  </tr>
                </tbody>
              </table>

              <div className="p-3 border border-slate-200 rounded-lg bg-slate-50/70">
                <span className="text-slate-500">Amount in Words: </span>
                <strong className="text-slate-900">{receipt.amountInWords}</strong>
              </div>

              <div className="grid grid-cols-3 gap-6 pt-8 text-center">
                <div className="border-t border-slate-300 pt-2">
                  <div className="font-semibold">{receipt.receivedByName}</div>
                  <div className="text-[11px] text-slate-500">Received By</div>
                </div>
                <div className="border-t border-slate-300 pt-2">
                  <div className="font-semibold">{receipt.verifiedByName ?? 'Pending'}</div>
                  <div className="text-[11px] text-slate-500">Verified By</div>
                </div>
                <div className="border-t border-slate-300 pt-2">
                  <div className="font-semibold">Authorized Seal</div>
                  <div className="text-[11px] text-slate-500">LID Heart Center</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
