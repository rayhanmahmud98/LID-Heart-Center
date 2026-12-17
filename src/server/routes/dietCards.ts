import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { getDhakaTodayIso } from '../seed/demoData.ts';
import {
  buildAuditLog,
  getClientIp,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import { getRepository } from '../store/index.ts';
import { addCalendarDaysIso, nextSequenceFromCodes } from '../../shared/date.ts';
import { calculatePaymentDeadlineDate } from '../../shared/eecpRules.ts';
import { bdtToPaisa, calculateNetPackagePaisa } from '../../shared/money.ts';
import { hasPermission } from '../../shared/rbac.ts';
import {
  validateDietCardInput,
  validateDietDailyLogInput,
} from '../../shared/serviceRules.ts';
import type { DietCard, DietDailyLog, ServiceEnrollment } from '../../shared/types.ts';
import { dietCardCreateSchema, dietDailyLogSchema } from '../../shared/validation.ts';

const router = Router();

const dietCardUpdateSchema = dietCardCreateSchema
  .omit({ patientId: true, enrollmentId: true })
  .partial()
  .extend({
    status: z.enum(['Planned', 'Active', 'On Hold', 'Completed', 'Discontinued']).optional(),
  });

function buildMealPlanObject(input: {
  mealPlan?: Record<string, unknown>;
  breakfast?: string;
  lunch?: string;
  dinner?: string;
  snacks?: string;
  recommendedFoods?: string;
  foodsToAvoid?: string;
}): Record<string, unknown> {
  const result: Record<string, unknown> = { ...(input.mealPlan ?? {}) };
  if (input.breakfast) result.breakfast = input.breakfast;
  if (input.lunch) result.lunch = input.lunch;
  if (input.dinner) result.dinner = input.dinner;
  if (input.snacks) result.snacks = input.snacks;
  if (input.recommendedFoods) result.recommendedFoods = input.recommendedFoods;
  if (input.foodsToAvoid) result.foodsToAvoid = input.foodsToAvoid;
  return result;
}

function summarizeAdherence(logs: DietDailyLog[]) {
  const total = logs.length;
  const followed = logs.filter((l) => l.adherenceStatus === 'Followed').length;
  const partial = logs.filter((l) => l.adherenceStatus === 'Partial').length;
  const missed = logs.filter((l) => l.adherenceStatus === 'Missed').length;
  const adherenceRatePct =
    total > 0 ? Math.round(((followed + partial * 0.5) / total) * 1000) / 10 : 0;
  return { total, followed, partial, missed, adherenceRatePct };
}

function decorateLogDto(log: DietDailyLog) {
  const review = (log.mealsSummary?.clinicianReview as Record<string, unknown> | undefined) ?? null;
  return {
    ...log,
    weightKg: log.weightKgTenths !== null ? Math.round(log.weightKgTenths) / 10 : null,
    reviewStatus: review?.reviewStatus ?? null,
    reviewNotes: review?.reviewNotes ?? '',
  };
}

router.get('/', requireAuth, requirePermission('diet.view', 'DietCard'), async (req, res) => {
  try {
    const patientId = String(req.query.patientId ?? '').trim();
    const statusFilter = String(req.query.status ?? '').trim();
    const today = getDhakaTodayIso(0);

    const repo = getRepository();
    const data = await repo.withTransaction(async (tx) => {
      const [cards, logs, patients, doctors, enrollments] = await Promise.all([
        tx.listDietCards(patientId || undefined),
        tx.listDietDailyLogs(),
        tx.listPatients(),
        tx.listDoctors(),
        tx.listServiceEnrollments(patientId || undefined),
      ]);

      const patientMap = new Map(patients.map((p) => [p.id, p]));
      const doctorMap = new Map(doctors.map((d) => [d.id, d]));

      const enriched = cards
        .filter((c) => !statusFilter || statusFilter === 'ALL' || c.status === statusFilter)
        .map((c) => {
          const cardLogs = logs.filter((l) => l.dietCardId === c.id);
          const pat = patientMap.get(c.patientId);
          const doc = c.assignedDoctorId ? doctorMap.get(c.assignedDoctorId) : undefined;
          return {
            ...c,
            patientName: pat?.fullName ?? 'Unknown',
            patientCode: pat?.patientCode ?? '',
            assignedDoctorName: doc?.name ?? c.assignedDoctorName ?? null,
            logCount: cardLogs.length,
            latestLogDate: cardLogs[0]?.logDate ?? null,
            adherenceSummary: summarizeAdherence(cardLogs),
            isReviewDue: Boolean(c.status === 'Active' && c.reviewDate && c.reviewDate <= today),
          };
        });

      return {
        dietCards: enriched,
        enrollments: enrollments.filter((se) => se.serviceType === 'DIET_CARD'),
        patients: patients.filter((p) => p.status !== 'Archived'),
        doctors,
      };
    });
    res.json(data);
  } catch (err) {
    console.error('Diet cards list error:', err);
    res.status(500).json({ error: 'Unable to load Diet Cards.' });
  }
});

router.get('/:id', requireAuth, requirePermission('diet.view', 'DietCard'), async (req, res) => {
  try {
    const repo = getRepository();
    const detail = await repo.withTransaction(async (tx) => {
      const card = await tx.findDietCardById(String(req.params.id));
      if (!card) return null;
      const [logs, patient, doctors, enrollment] = await Promise.all([
        tx.listDietDailyLogs(card.id),
        tx.findPatientById(card.patientId),
        tx.listDoctors(),
        tx.findServiceEnrollmentById(card.enrollmentId),
      ]);
      const doc = card.assignedDoctorId
        ? doctors.find((d) => d.id === card.assignedDoctorId)
        : null;
      return {
        dietCard: {
          ...card,
          patientName: patient?.fullName ?? 'Unknown',
          patientCode: patient?.patientCode ?? '',
          assignedDoctorName: doc?.name ?? card.assignedDoctorName ?? null,
        },
        enrollment,
        logs: logs.map(decorateLogDto),
        adherenceSummary: summarizeAdherence(logs),
      };
    });
    if (!detail) {
      res.status(404).json({ error: 'Diet Card not found.' });
      return;
    }
    res.json(detail);
  } catch (err) {
    console.error('Diet card detail error:', err);
    res.status(500).json({ error: 'Unable to load Diet Card.' });
  }
});

router.post('/', requireAuth, requirePermission('diet.create', 'DietCard'), async (req: AuthenticatedRequest, res) => {
  const parsed = dietCardCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid Diet Card input.' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;

  try {
    const result = await repo.withTransaction(async (tx) => {
      const [patient, settings, existingCards, existingEnrollments] = await Promise.all([
        tx.findPatientById(parsed.data.patientId),
        tx.getSettings(),
        tx.listDietCards(),
        tx.listServiceEnrollments(parsed.data.patientId),
      ]);

      const doctor =
        (await tx.findDoctorById(parsed.data.assignedDoctorId)) ??
        (await tx.findDoctorByLegacyStaffId(parsed.data.assignedDoctorId));

      const mealPlan = buildMealPlanObject(parsed.data);

      validateDietCardInput({
        patient,
        doctor,
        title: parsed.data.title,
        startDate: parsed.data.startDate,
        reviewDate: parsed.data.reviewDate ?? null,
        endDate: parsed.data.endDate ?? null,
        mealPlan,
      });

      const now = new Date().toISOString();
      let enrollment: ServiceEnrollment | null = null;
      if (parsed.data.enrollmentId) {
        const foundEnr = await tx.findServiceEnrollmentById(parsed.data.enrollmentId);
        if (!foundEnr || foundEnr.patientId !== patient!.id || foundEnr.serviceType !== 'DIET_CARD') {
          throw new Error('Selected DIET_CARD enrollment does not match this patient.');
        }
        enrollment = foundEnr;
      } else {
        const allEnr = await tx.listServiceEnrollments();
        const seq = nextSequenceFromCodes(
          allEnr.filter((se) => se.serviceType === 'DIET_CARD').map((se) => se.enrollmentCode),
          3001,
        );
        const feePaisa = bdtToPaisa(parsed.data.packageFeeBdt ?? 0);
        const discountPaisa = bdtToPaisa(parsed.data.discountBdt ?? 0);
        const netPackagePaisa = calculateNetPackagePaisa(feePaisa, discountPaisa);
        const deadlineDate = calculatePaymentDeadlineDate(
          parsed.data.startDate,
          settings.paymentDeadlineDays ?? 45,
        );
        enrollment = {
          id: `dcenr-${crypto.randomUUID().slice(0, 8)}`,
          enrollmentCode: `DC-${seq}`,
          patientId: patient!.id,
          serviceType: 'DIET_CARD',
          legacyTreatmentId: null,
          assignedDoctorId: doctor!.id,
          legacyDoctorStaffId: doctor!.legacyStaffId ?? doctor!.staffProfileId ?? null,
          packageFeePaisa: feePaisa,
          discountPaisa,
          netPackagePaisa,
          startDate: parsed.data.startDate,
          expectedCompletionDate:
            parsed.data.endDate ??
            parsed.data.reviewDate ??
            addCalendarDaysIso(parsed.data.startDate, 30),
          paymentDeadlineDate: deadlineDate,
          originalPaymentDeadlineDate: deadlineDate,
          paymentDeadlineExtendedAt: null,
          paymentDeadlineExtensionReason: '',
          paymentDeadlineExtendedBy: null,
          targetSessions: null,
          completedSessionsCount: 0,
          protocolVersion: 2,
          status: 'Active',
          notes: `Diet Card enrollment: ${parsed.data.title}`,
          completedAt: null,
          createdAt: now,
          updatedAt: now,
        };
        await tx.insertServiceEnrollment(enrollment);
      }

      const cardSeq = nextSequenceFromCodes(existingCards.map((c) => c.cardCode), 1001);
      const created: DietCard = {
        id: `dcard-${crypto.randomUUID().slice(0, 8)}`,
        cardCode: `CRD-${cardSeq}`,
        enrollmentId: enrollment.id,
        patientId: patient!.id,
        assignedDoctorId: doctor!.id,
        assignedDoctorName: doctor!.name,
        title: parsed.data.title,
        startDate: parsed.data.startDate,
        reviewDate: parsed.data.reviewDate ?? null,
        endDate: parsed.data.endDate ?? null,
        mealPlan,
        dietaryRestrictions: parsed.data.dietaryRestrictions,
        clinicalGoals: parsed.data.clinicalGoals,
        status: 'Active',
        notes: parsed.data.notes,
        createdAt: now,
        updatedAt: now,
      };

      await tx.insertDietCard(created);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: 'DIET_CARD_CREATE',
          module: 'DietCard',
          recordType: 'DietCard',
          recordId: created.id,
          description: `Created Diet Card ${created.cardCode} (${created.title}) for ${patient!.fullName} assigned to ${doctor!.name}.`,
          newValues: {
            cardCode: created.cardCode,
            enrollmentId: created.enrollmentId,
            assignedDoctorId: doctor!.id,
            startDate: created.startDate,
            reviewDate: created.reviewDate,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      void existingEnrollments;
      return { dietCard: created, enrollment };
    });

    res.status(201).json(result);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create Diet Card.' });
  }
});

router.patch(
  '/:id',
  requireAuth,
  requirePermission('diet.edit_plan', 'DietCard'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = dietCardUpdateSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid Diet Card update.' });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;
    try {
      const result = await repo.withTransaction(async (tx) => {
        const existing = await tx.findDietCardById(String(req.params.id));
        if (!existing) return { status: 404 as const, error: 'Diet Card not found.' };

        const patient = await tx.findPatientById(existing.patientId);
        const targetDoctorId = parsed.data.assignedDoctorId ?? existing.assignedDoctorId;
        const doctor = targetDoctorId
          ? ((await tx.findDoctorById(targetDoctorId)) ??
            (await tx.findDoctorByLegacyStaffId(targetDoctorId)))
          : null;

        const hasStructuredMealInput =
          parsed.data.mealPlan !== undefined ||
          parsed.data.breakfast !== undefined ||
          parsed.data.lunch !== undefined ||
          parsed.data.dinner !== undefined ||
          parsed.data.snacks !== undefined ||
          parsed.data.recommendedFoods !== undefined ||
          parsed.data.foodsToAvoid !== undefined;

        const nextMealPlan = hasStructuredMealInput
          ? buildMealPlanObject({
              mealPlan: parsed.data.mealPlan ?? existing.mealPlan,
              breakfast: parsed.data.breakfast,
              lunch: parsed.data.lunch,
              dinner: parsed.data.dinner,
              snacks: parsed.data.snacks,
              recommendedFoods: parsed.data.recommendedFoods,
              foodsToAvoid: parsed.data.foodsToAvoid,
            })
          : existing.mealPlan;

        const nextTitle = parsed.data.title ?? existing.title;
        const nextStartDate = parsed.data.startDate ?? existing.startDate;
        const nextReviewDate =
          parsed.data.reviewDate !== undefined ? parsed.data.reviewDate : existing.reviewDate;
        const nextEndDate =
          parsed.data.endDate !== undefined ? parsed.data.endDate : existing.endDate;

        validateDietCardInput({
          patient,
          doctor,
          title: nextTitle,
          startDate: nextStartDate,
          reviewDate: nextReviewDate,
          endDate: nextEndDate,
          mealPlan: nextMealPlan,
        });

        const nextStatus = parsed.data.status ?? existing.status;
        const now = new Date().toISOString();
        const updated: DietCard = {
          ...existing,
          assignedDoctorId: doctor!.id,
          assignedDoctorName: doctor!.name,
          title: nextTitle,
          startDate: nextStartDate,
          reviewDate: nextReviewDate,
          endDate: nextEndDate,
          mealPlan: nextMealPlan,
          dietaryRestrictions: parsed.data.dietaryRestrictions ?? existing.dietaryRestrictions,
          clinicalGoals: parsed.data.clinicalGoals ?? existing.clinicalGoals,
          status: nextStatus,
          notes: parsed.data.notes ?? existing.notes,
          updatedAt: now,
        };

        await tx.updateDietCard(updated);

        if (parsed.data.status) {
          const enr = await tx.findServiceEnrollmentById(existing.enrollmentId);
          if (enr && enr.serviceType === 'DIET_CARD') {
            await tx.updateServiceEnrollment({
              ...enr,
              status: nextStatus,
              completedAt: nextStatus === 'Completed' ? (enr.completedAt ?? now) : enr.completedAt,
              updatedAt: now,
            });
          }
        }

        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'DIET_CARD_UPDATE',
            module: 'DietCard',
            recordType: 'DietCard',
            recordId: existing.id,
            description: `Updated Diet Card ${existing.cardCode} (${existing.status} -> ${updated.status}).`,
            previousValues: {
              title: existing.title,
              reviewDate: existing.reviewDate,
              status: existing.status,
            },
            newValues: {
              title: updated.title,
              reviewDate: updated.reviewDate,
              status: updated.status,
            },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );

        return { status: 200 as const, dietCard: updated };
      });
      if (result.status !== 200) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.json({ dietCard: result.dietCard });
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to update Diet Card.' });
    }
  },
);

router.get('/:id/logs', requireAuth, requirePermission('diet.view', 'DietCard'), async (req, res) => {
  try {
    const range = String(req.query.range ?? '').trim().toLowerCase();
    const explicitFrom = String(req.query.from ?? '').trim();
    const explicitTo = String(req.query.to ?? '').trim();
    const today = getDhakaTodayIso(0);

    let fromDate = explicitFrom;
    const toDate = explicitTo || today;
    if (!fromDate && range === 'weekly') {
      fromDate = addCalendarDaysIso(toDate, -6);
    } else if (!fromDate && range === 'monthly') {
      fromDate = addCalendarDaysIso(toDate, -29);
    }

    const repo = getRepository();
    const result = await repo.withTransaction(async (tx) => {
      const card = await tx.findDietCardById(String(req.params.id));
      if (!card) return null;
      const allLogs = await tx.listDietDailyLogs(card.id);
      const filtered = allLogs.filter((l) => {
        if (fromDate && l.logDate < fromDate) return false;
        if (explicitTo && l.logDate > explicitTo) return false;
        if (!explicitTo && range && l.logDate > toDate) return false;
        return true;
      });
      return {
        dietCard: card,
        range: range || 'all',
        period: { fromDate: fromDate || null, toDate },
        logs: filtered.map(decorateLogDto),
        adherenceSummary: summarizeAdherence(filtered),
      };
    });
    if (!result) {
      res.status(404).json({ error: 'Diet Card not found.' });
      return;
    }
    res.json(result);
  } catch (err) {
    console.error('Diet card logs list error:', err);
    res.status(500).json({ error: 'Unable to load Diet Card daily logs.' });
  }
});

router.post(
  '/:id/logs',
  requireAuth,
  requirePermission('diet.record_daily_log', 'DietCard'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = dietDailyLogSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid daily diet log.' });
      return;
    }

    const repo = getRepository();
    const actor = req.authUser!;
    const cardId = String(req.params.id);

    if (
      (parsed.data.reviewStatus !== undefined || parsed.data.reviewNotes !== undefined) &&
      !hasPermission(actor, 'diet.review')
    ) {
      await repo.appendAuditLog(
        buildAuditLog({
          user: actor,
          action: 'ACCESS_DENIED',
          module: 'DietCard',
          recordType: 'Permission',
          recordId: 'diet.review',
          description: `Blocked unauthorized diet review attempt by ${actor.name} (${actor.role}).`,
          success: false,
          reason: 'Missing permission: diet.review',
          ipAddress: getClientIp(req),
        }),
      );
      res.status(403).json({
        error: `Access denied: your role (${actor.role}) does not have permission "diet.review".`,
      });
      return;
    }

    try {
      const result = await repo.withTransaction(async (tx) => {
        const card = await tx.findDietCardById(cardId);
        if (!card) return { status: 404 as const, error: 'Diet Card not found.' };
        if (parsed.data.dietCardId && parsed.data.dietCardId !== card.id) {
          return { status: 400 as const, error: 'dietCardId in body does not match route ID.' };
        }

        const existingLogs = await tx.listDietDailyLogs(card.id);
        const weightKgTenths =
          parsed.data.weightKgTenths !== undefined
            ? parsed.data.weightKgTenths
            : parsed.data.weightKg !== undefined && parsed.data.weightKg !== null
              ? Math.round(parsed.data.weightKg * 10)
              : null;

        validateDietDailyLogInput({
          dietCard: card,
          existingLogs,
          logDate: parsed.data.logDate,
          adherenceStatus: parsed.data.adherenceStatus,
          weightKgTenths,
        });

        const now = new Date().toISOString();
        const mealsSummary: Record<string, unknown> = { ...parsed.data.mealsSummary };
        if (parsed.data.reviewStatus || parsed.data.reviewNotes) {
          mealsSummary.clinicianReview = {
            reviewStatus: parsed.data.reviewStatus ?? 'Reviewed',
            reviewNotes: parsed.data.reviewNotes ?? '',
            reviewedById: actor.id,
            reviewedByName: actor.name,
            reviewedAt: now,
          };
        }

        const created: DietDailyLog = {
          id: `dlog-${crypto.randomUUID().slice(0, 8)}`,
          dietCardId: card.id,
          enrollmentId: card.enrollmentId,
          patientId: card.patientId,
          logDate: parsed.data.logDate,
          adherenceStatus: parsed.data.adherenceStatus,
          mealsSummary,
          weightKgTenths,
          bpReading: parsed.data.bpReading,
          symptomsNotes: parsed.data.symptomsNotes,
          notes: parsed.data.notes,
          recordedById: actor.id,
          recordedByName: actor.name,
          createdAt: now,
          updatedAt: now,
        };

        await tx.insertDietDailyLog(created);
        await tx.insertAuditLog(
          buildAuditLog({
            user: actor,
            action: 'DIET_DAILY_LOG_CREATE',
            module: 'DietCard',
            recordType: 'DietDailyLog',
            recordId: created.id,
            description: `Recorded daily diet log (${created.adherenceStatus}) for ${created.logDate} on ${card.cardCode}.`,
            newValues: {
              logDate: created.logDate,
              adherenceStatus: created.adherenceStatus,
              weightKgTenths: created.weightKgTenths,
            },
            success: true,
            ipAddress: getClientIp(req),
          }),
        );

        return { status: 201 as const, log: decorateLogDto(created) };
      });

      if (result.status !== 201) {
        res.status(result.status).json({ error: result.error });
        return;
      }
      res.status(201).json({ log: result.log });
    } catch (err) {
      res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to record daily diet log.' });
    }
  },
);

router.patch('/logs/:logId', requireAuth, async (req: AuthenticatedRequest, res) => {
  const parsed = dietDailyLogSchema.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Invalid daily log update.' });
    return;
  }

  const repo = getRepository();
  const actor = req.authUser!;
  const isReviewUpdate =
    parsed.data.reviewStatus !== undefined || parsed.data.reviewNotes !== undefined;
  const requiredPerm = isReviewUpdate ? 'diet.review' : 'diet.record_daily_log';
  if (!hasPermission(actor, requiredPerm)) {
    await repo.appendAuditLog(
      buildAuditLog({
        user: actor,
        action: 'ACCESS_DENIED',
        module: 'DietCard',
        recordType: 'Permission',
        recordId: requiredPerm,
        description: `Unauthorized attempt by ${actor.name} (${actor.role}) requiring ${requiredPerm} on diet daily log.`,
        success: false,
        reason: `Missing permission: ${requiredPerm}`,
        ipAddress: getClientIp(req),
      }),
    );
    res.status(403).json({
      error: `Access denied: your role (${actor.role}) does not have permission "${requiredPerm}".`,
    });
    return;
  }

  try {
    const result = await repo.withTransaction(async (tx) => {
      const existing = await tx.findDietDailyLogById(String(req.params.logId));
      if (!existing) return { status: 404 as const, error: 'Diet daily log not found.' };

      const card = await tx.findDietCardById(existing.dietCardId);
      const allLogs = await tx.listDietDailyLogs(existing.dietCardId);

      const nextWeightKgTenths =
        parsed.data.weightKgTenths !== undefined
          ? parsed.data.weightKgTenths
          : parsed.data.weightKg !== undefined
            ? parsed.data.weightKg === null
              ? null
              : Math.round(parsed.data.weightKg * 10)
            : existing.weightKgTenths;
      const nextAdherence = parsed.data.adherenceStatus ?? existing.adherenceStatus;
      const nextLogDate = parsed.data.logDate ?? existing.logDate;

      validateDietDailyLogInput({
        dietCard: card,
        existingLogs: allLogs,
        targetLogId: existing.id,
        logDate: nextLogDate,
        adherenceStatus: nextAdherence,
        weightKgTenths: nextWeightKgTenths,
      });

      const now = new Date().toISOString();
      const nextMealsSummary: Record<string, unknown> = {
        ...existing.mealsSummary,
        ...(parsed.data.mealsSummary ?? {}),
      };
      if (isReviewUpdate) {
        const prevReview =
          (existing.mealsSummary?.clinicianReview as Record<string, unknown> | undefined) ?? {};
        nextMealsSummary.clinicianReview = {
          reviewStatus: parsed.data.reviewStatus ?? prevReview.reviewStatus ?? 'Reviewed',
          reviewNotes: parsed.data.reviewNotes ?? prevReview.reviewNotes ?? '',
          reviewedById: actor.id,
          reviewedByName: actor.name,
          reviewedAt: now,
        };
      }

      const updated: DietDailyLog = {
        ...existing,
        logDate: nextLogDate,
        adherenceStatus: nextAdherence,
        mealsSummary: nextMealsSummary,
        weightKgTenths: nextWeightKgTenths,
        bpReading: parsed.data.bpReading ?? existing.bpReading,
        symptomsNotes: parsed.data.symptomsNotes ?? existing.symptomsNotes,
        notes: parsed.data.notes ?? existing.notes,
        updatedAt: now,
      };

      await tx.updateDietDailyLog(updated);
      await tx.insertAuditLog(
        buildAuditLog({
          user: actor,
          action: isReviewUpdate ? 'DIET_LOG_REVIEW' : 'DIET_DAILY_LOG_UPDATE',
          module: 'DietCard',
          recordType: 'DietDailyLog',
          recordId: existing.id,
          description: isReviewUpdate
            ? `Clinician reviewed diet log ${updated.logDate}.`
            : `Updated daily diet log ${updated.logDate}.`,
          previousValues: {
            logDate: existing.logDate,
            adherenceStatus: existing.adherenceStatus,
            weightKgTenths: existing.weightKgTenths,
          },
          newValues: {
            logDate: updated.logDate,
            adherenceStatus: updated.adherenceStatus,
            weightKgTenths: updated.weightKgTenths,
          },
          success: true,
          ipAddress: getClientIp(req),
        }),
      );
      return { status: 200 as const, log: decorateLogDto(updated) };
    });

    if (result.status !== 200) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json({ log: result.log });
  } catch (err) {
    res.status(409).json({ error: err instanceof Error ? err.message : 'Unable to update diet daily log.' });
  }
});

export default router;
