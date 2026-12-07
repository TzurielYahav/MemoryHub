/**
 * Routine Scheduler & Multi-Device Slot Evaluation Engine
 *
 * Supports three explicit schedule types:
 * - daily:   every day at HH:mm (local device time)
 * - weekly:  selected day of week (0=Sun..6=Sat) at HH:mm
 * - monthly: selected day of month (1..31, clamped to month's last day) at HH:mm
 *
 * Offline & Catch-Up Semantics:
 * - Computes the single most recent scheduled slot <= now.
 * - Ignores slots strictly older than the routine's baseline (`scheduleUpdatedAt || createdAt`)
 *   so creating or rescheduling a routine never triggers a retroactive past slot.
 * - On-time grace window: <= 15 minutes late counts as on-time (`wasLate: false`).
 * - If > 15 minutes late:
 *   - `missedRunPolicy === 'catch_up_once'`: runs the latest missed slot ONCE and marks `wasLate: true`.
 *   - `missedRunPolicy === 'skip'`: marks the missed slot skipped so it waits for the next occurrence.
 */

import { Routine, RoutineClaim, RoutineScheduleFrequency } from '../types/domain';

export const ON_TIME_GRACE_MINUTES = 15;

export const DAY_OF_WEEK_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export const DAY_OF_WEEK_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const;

export interface ParsedTime {
  hours: number;
  minutes: number;
}

export function parseScheduleTime(timeStr: string): ParsedTime {
  const m = /^(\d{1,2}):(\d{2})$/.exec((timeStr || '').trim());
  if (!m) return { hours: 8, minutes: 0 };
  const hours = Math.min(23, Math.max(0, parseInt(m[1], 10)));
  const minutes = Math.min(59, Math.max(0, parseInt(m[2], 10)));
  return { hours, minutes };
}

export function formatPad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function formatLocalDateKey(d: Date): string {
  return `${d.getFullYear()}-${formatPad2(d.getMonth() + 1)}-${formatPad2(d.getDate())}`;
}

export function formatSlotKey(routineId: string, slotDate: Date): string {
  const datePart = formatLocalDateKey(slotDate);
  const timePart = `${formatPad2(slotDate.getHours())}:${formatPad2(slotDate.getMinutes())}`;
  return `${routineId}_${datePart}_${timePart}`;
}

export function formatScheduledForLabel(slotDate: Date): string {
  const datePart = formatLocalDateKey(slotDate);
  const timePart = `${formatPad2(slotDate.getHours())}:${formatPad2(slotDate.getMinutes())}`;
  return `${datePart} ${timePart}`;
}

export function daysInMonth(year: number, monthIndex0: number): number {
  return new Date(year, monthIndex0 + 1, 0).getDate();
}

function makeMonthlyCandidate(
  year: number,
  monthIndex0: number,
  desiredDay: number,
  hours: number,
  minutes: number
): Date {
  const clampedDay = Math.min(Math.max(1, desiredDay), daysInMonth(year, monthIndex0));
  return new Date(year, monthIndex0, clampedDay, hours, minutes, 0, 0);
}

/**
 * Computes the most recent scheduled slot Date <= `now`, regardless of routine creation time.
 */
export function getMostRecentScheduledDate(routine: Routine, now: Date): Date {
  const { hours, minutes } = parseScheduleTime(routine.scheduleTime);
  const freq: RoutineScheduleFrequency =
    routine.scheduleFrequency === 'weekly' || routine.scheduleFrequency === 'monthly'
      ? routine.scheduleFrequency
      : 'daily';

  if (freq === 'daily') {
    const candidate = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      hours,
      minutes,
      0,
      0
    );
    if (candidate.getTime() > now.getTime()) {
      candidate.setDate(candidate.getDate() - 1);
    }
    return candidate;
  }

  if (freq === 'weekly') {
    const targetDow =
      typeof routine.scheduleDayOfWeek === 'number' &&
      routine.scheduleDayOfWeek >= 0 &&
      routine.scheduleDayOfWeek <= 6
        ? routine.scheduleDayOfWeek
        : 0;
    const todayDow = now.getDay();
    let diffDays = (todayDow - targetDow + 7) % 7;
    const candidate = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - diffDays,
      hours,
      minutes,
      0,
      0
    );
    if (candidate.getTime() > now.getTime()) {
      candidate.setDate(candidate.getDate() - 7);
    }
    return candidate;
  }

  // Monthly
  const desiredDay =
    typeof routine.scheduleDayOfMonth === 'number' &&
    routine.scheduleDayOfMonth >= 1 &&
    routine.scheduleDayOfMonth <= 31
      ? routine.scheduleDayOfMonth
      : 1;

  let candidate = makeMonthlyCandidate(
    now.getFullYear(),
    now.getMonth(),
    desiredDay,
    hours,
    minutes
  );
  if (candidate.getTime() > now.getTime()) {
    const prevMonthDate = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    candidate = makeMonthlyCandidate(
      prevMonthDate.getFullYear(),
      prevMonthDate.getMonth(),
      desiredDay,
      hours,
      minutes
    );
  }
  return candidate;
}

/**
 * Computes the next upcoming scheduled slot strictly after `now`.
 */
export function computeNextScheduledRun(routine: Routine, now: Date = new Date()): Date {
  const { hours, minutes } = parseScheduleTime(routine.scheduleTime);
  const freq: RoutineScheduleFrequency =
    routine.scheduleFrequency === 'weekly' || routine.scheduleFrequency === 'monthly'
      ? routine.scheduleFrequency
      : 'daily';

  if (freq === 'daily') {
    const candidate = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate(),
      hours,
      minutes,
      0,
      0
    );
    if (candidate.getTime() <= now.getTime()) {
      candidate.setDate(candidate.getDate() + 1);
    }
    return candidate;
  }

  if (freq === 'weekly') {
    const targetDow =
      typeof routine.scheduleDayOfWeek === 'number' &&
      routine.scheduleDayOfWeek >= 0 &&
      routine.scheduleDayOfWeek <= 6
        ? routine.scheduleDayOfWeek
        : 0;
    const todayDow = now.getDay();
    const diffDays = (targetDow - todayDow + 7) % 7;
    const candidate = new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() + diffDays,
      hours,
      minutes,
      0,
      0
    );
    if (candidate.getTime() <= now.getTime()) {
      candidate.setDate(candidate.getDate() + 7);
    }
    return candidate;
  }

  // Monthly
  const desiredDay =
    typeof routine.scheduleDayOfMonth === 'number' &&
    routine.scheduleDayOfMonth >= 1 &&
    routine.scheduleDayOfMonth <= 31
      ? routine.scheduleDayOfMonth
      : 1;

  let candidate = makeMonthlyCandidate(
    now.getFullYear(),
    now.getMonth(),
    desiredDay,
    hours,
    minutes
  );
  if (candidate.getTime() <= now.getTime()) {
    const nextMonthDate = new Date(now.getFullYear(), now.getMonth() + 1, 1);
    candidate = makeMonthlyCandidate(
      nextMonthDate.getFullYear(),
      nextMonthDate.getMonth(),
      desiredDay,
      hours,
      minutes
    );
  }
  return candidate;
}

export interface DueRoutineEvaluation {
  routine: Routine;
  slotDate: Date;
  slotKey: string;
  scheduledFor: string;
  lateByMinutes: number;
  action: 'run_on_time' | 'run_catch_up' | 'skip_missed';
}

/**
 * Evaluates a single routine at `now` against existing claims.
 * Returns null if the routine is disabled, has no due slot since its baseline, or is already claimed.
 */
export function evaluateRoutineDueStatus(
  routine: Routine,
  claims: RoutineClaim[],
  now: Date = new Date()
): DueRoutineEvaluation | null {
  if (!routine.enabled) return null;

  const slotDate = getMostRecentScheduledDate(routine, now);

  // Never trigger slots that occurred BEFORE the routine was created or had its schedule updated
  const baselineIso = routine.scheduleUpdatedAt || routine.createdAt;
  if (baselineIso) {
    const baselineMs = new Date(baselineIso).getTime();
    if (!Number.isNaN(baselineMs) && slotDate.getTime() < baselineMs) {
      return null;
    }
  }

  const slotKey = formatSlotKey(routine.id, slotDate);

  // Check if this slot was already claimed (by this device or another device)
  if (routine.lastSlotClaimed === slotKey) return null;
  if (claims.some((c) => c.slotKey === slotKey)) return null;

  const lateByMinutes = Math.max(0, Math.floor((now.getTime() - slotDate.getTime()) / 60000));
  const scheduledFor = formatScheduledForLabel(slotDate);

  if (lateByMinutes <= ON_TIME_GRACE_MINUTES) {
    return {
      routine,
      slotDate,
      slotKey,
      scheduledFor,
      lateByMinutes,
      action: 'run_on_time',
    };
  }

  const policy = routine.missedRunPolicy || 'catch_up_once';
  return {
    routine,
    slotDate,
    slotKey,
    scheduledFor,
    lateByMinutes,
    action: policy === 'skip' ? 'skip_missed' : 'run_catch_up',
  };
}

export function evaluateAllDueRoutines(
  routines: Routine[],
  claims: RoutineClaim[],
  now: Date = new Date()
): DueRoutineEvaluation[] {
  const results: DueRoutineEvaluation[] = [];
  for (const rt of routines) {
    const evalRes = evaluateRoutineDueStatus(rt, claims, now);
    if (evalRes) results.push(evalRes);
  }
  return results;
}

export function formatOrdinalDay(day: number): string {
  const mod100 = day % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${day}th`;
  switch (day % 10) {
    case 1:
      return `${day}st`;
    case 2:
      return `${day}nd`;
    case 3:
      return `${day}rd`;
    default:
      return `${day}th`;
  }
}

export function formatRoutineSchedule(routine: Routine): string {
  const time = routine.scheduleTime || '08:00';
  if (routine.scheduleFrequency === 'weekly') {
    const dow =
      typeof routine.scheduleDayOfWeek === 'number' &&
      routine.scheduleDayOfWeek >= 0 &&
      routine.scheduleDayOfWeek <= 6
        ? DAY_OF_WEEK_NAMES[routine.scheduleDayOfWeek]
        : 'Sunday';
    return `Weekly · Every ${dow} at ${time}`;
  }
  if (routine.scheduleFrequency === 'monthly') {
    const dom =
      typeof routine.scheduleDayOfMonth === 'number' &&
      routine.scheduleDayOfMonth >= 1 &&
      routine.scheduleDayOfMonth <= 31
        ? routine.scheduleDayOfMonth
        : 1;
    return `Monthly · ${formatOrdinalDay(dom)} of each month at ${time}`;
  }
  return `Daily · Every day at ${time}`;
}

export function formatRelativeCountdown(targetDate: Date, now: Date = new Date()): string {
  const diffMs = targetDate.getTime() - now.getTime();
  if (diffMs <= 0) return 'due now';
  const totalMins = Math.ceil(diffMs / 60000);
  if (totalMins < 60) return `in ${totalMins}m`;
  const totalHours = Math.floor(totalMins / 60);
  const remMins = totalMins % 60;
  if (totalHours < 24) {
    return remMins > 0 ? `in ${totalHours}h ${remMins}m` : `in ${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `in ${days}d ${remHours}h` : `in ${days}d`;
}

export function formatLateDuration(lateByMinutes: number): string {
  if (lateByMinutes < 60) return `${lateByMinutes}m`;
  const hours = Math.floor(lateByMinutes / 60);
  const mins = lateByMinutes % 60;
  if (hours < 24) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

/**
 * Formats a Routine into the prompt sent to `runAgentTurn`.
 */
export function buildRoutineExecutionPrompt(
  routine: Routine,
  context: { scheduledFor?: string; triggerSource: 'scheduled' | 'manual' | 'catch_up'; lateByMinutes?: number }
): string {
  const lines: string[] = [
    `[AUTOMATED ROUTINE EXECUTION: "${routine.name}"]`,
    `Schedule: ${formatRoutineSchedule(routine)}`,
    context.triggerSource === 'catch_up' && context.lateByMinutes
      ? `Trigger: Late catch-up run (+${formatLateDuration(context.lateByMinutes)} after scheduled slot ${context.scheduledFor || ''})`
      : context.triggerSource === 'manual'
      ? `Trigger: Manual run triggered by user`
      : `Trigger: Scheduled run (${context.scheduledFor || ''})`,
    '',
    'Instruction:',
    routine.instruction.trim(),
  ];

  if (routine.referencedItems && routine.referencedItems.length > 0) {
    const refsText = routine.referencedItems
      .map(
        (r) =>
          `${r.type} "${r.name}" (id: ${r.id}${r.projectId ? `, projectId: ${r.projectId}` : ''})`
      )
      .join(', ');
    lines.push('', `[Referenced items: ${refsText}]`);
  }

  lines.push(
    '',
    'Reminder: Follow all Agent safety rules — any Page or Canvas creation/edit will automatically queue in the Review Inbox for user approval; never delete items automatically. Provide a clear, concise summary of what you found and did.'
  );

  return lines.join('\n');
}

/**
 * Fires a graceful desktop / browser Notification when permitted.
 */
export function sendRoutineDesktopNotification(title: string, body: string): void {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
  if (Notification.permission !== 'granted') return;
  try {
    new Notification(title, {
      body,
      silent: false,
    });
  } catch {
    // Ignore environments where Notification constructor is restricted
  }
}
