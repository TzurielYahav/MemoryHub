import { describe, expect, it } from 'vitest';
import { Routine, RoutineClaim } from '../../types/domain';
import {
  buildRoutineExecutionPrompt,
  computeNextScheduledRun,
  evaluateAllDueRoutines,
  evaluateRoutineDueStatus,
  formatRoutineSchedule,
  formatSlotKey,
} from '../routineSchedulerService';

function makeRoutine(overrides: Partial<Routine> = {}): Routine {
  return {
    id: 'rt-1',
    name: 'Morning Digest',
    instruction: 'Summarize open tasks and propose roadmap updates.',
    targetProjectId: null,
    enabled: true,
    scheduleFrequency: 'daily',
    scheduleTime: '08:00',
    missedRunPolicy: 'catch_up_once',
    notifyOnComplete: true,
    createdAt: new Date(2026, 0, 1, 0, 0, 0).toISOString(),
    updatedAt: new Date(2026, 0, 1, 0, 0, 0).toISOString(),
    ...overrides,
  };
}

describe('Routine Scheduler Engine (Daily / Weekly / Monthly + Offline Catch-Up)', () => {
  it('evaluates daily routines on time within the 15-minute grace window and catches up once when late', () => {
    const routine = makeRoutine({ scheduleFrequency: 'daily', scheduleTime: '08:00' });

    // 08:07 -> on time (7m late <= 15m grace)
    const onTimeNow = new Date(2026, 11, 6, 8, 7, 0);
    const onTimeEval = evaluateRoutineDueStatus(routine, [], onTimeNow);
    expect(onTimeEval).not.toBeNull();
    expect(onTimeEval!.action).toBe('run_on_time');
    expect(onTimeEval!.lateByMinutes).toBe(7);
    expect(onTimeEval!.slotKey).toBe('rt-1_2026-12-06_08:00');

    // 11:30 -> 210m late -> catch_up_once runs latest missed slot ONCE
    const lateNow = new Date(2026, 11, 6, 11, 30, 0);
    const lateEval = evaluateRoutineDueStatus(routine, [], lateNow);
    expect(lateEval).not.toBeNull();
    expect(lateEval!.action).toBe('run_catch_up');
    expect(lateEval!.lateByMinutes).toBe(210);
    expect(lateEval!.slotKey).toBe('rt-1_2026-12-06_08:00');

    // With policy === 'skip', >15m late yields skip_missed instead of executing
    const skipRoutine = makeRoutine({
      scheduleFrequency: 'daily',
      scheduleTime: '08:00',
      missedRunPolicy: 'skip',
    });
    const skipEval = evaluateRoutineDueStatus(skipRoutine, [], lateNow);
    expect(skipEval).not.toBeNull();
    expect(skipEval!.action).toBe('skip_missed');
  });

  it('does NOT retroactively fire a past slot when a routine is newly created or rescheduled after that hour', () => {
    // Created at 18:30, scheduled for 08:00 daily -> should wait until tomorrow 08:00!
    const createdAt = new Date(2026, 11, 6, 18, 30, 0);
    const routine = makeRoutine({
      scheduleFrequency: 'daily',
      scheduleTime: '08:00',
      createdAt: createdAt.toISOString(),
      scheduleUpdatedAt: createdAt.toISOString(),
    });

    const evalSameEvening = evaluateRoutineDueStatus(
      routine,
      [],
      new Date(2026, 11, 6, 18, 35, 0)
    );
    expect(evalSameEvening).toBeNull();

    const nextRun = computeNextScheduledRun(routine, createdAt);
    expect(nextRun.getFullYear()).toBe(2026);
    expect(nextRun.getMonth()).toBe(11);
    expect(nextRun.getDate()).toBe(7);
    expect(nextRun.getHours()).toBe(8);
    expect(nextRun.getMinutes()).toBe(0);
  });

  it('skips execution when another device has already claimed the slot', () => {
    const routine = makeRoutine({ scheduleFrequency: 'daily', scheduleTime: '08:00' });
    const now = new Date(2026, 11, 6, 8, 5, 0);
    const slotKey = formatSlotKey(routine.id, new Date(2026, 11, 6, 8, 0, 0));

    const claims: RoutineClaim[] = [
      {
        slotKey,
        routineId: routine.id,
        claimedByDeviceId: 'android-phone',
        claimedByDeviceName: 'Pixel 9 Pro',
        claimedAt: new Date(2026, 11, 6, 8, 0, 3).toISOString(),
      },
    ];

    expect(evaluateRoutineDueStatus(routine, claims, now)).toBeNull();
    expect(evaluateAllDueRoutines([routine], claims, now)).toHaveLength(0);
  });

  it('schedules weekly routines on the exact chosen day of week and hour', () => {
    // Dec 6, 2026 is a Sunday (day 0). Schedule for Wednesday (day 3) at 14:15.
    const routine = makeRoutine({
      id: 'rt-weekly',
      scheduleFrequency: 'weekly',
      scheduleDayOfWeek: 3,
      scheduleTime: '14:15',
    });

    expect(formatRoutineSchedule(routine)).toBe('Weekly · Every Wednesday at 14:15');

    const sundayNow = new Date(2026, 11, 6, 10, 0, 0);
    const nextRun = computeNextScheduledRun(routine, sundayNow);
    expect(nextRun.getDay()).toBe(3); // Wednesday
    expect(nextRun.getDate()).toBe(9); // Dec 9, 2026
    expect(nextRun.getHours()).toBe(14);
    expect(nextRun.getMinutes()).toBe(15);

    // On Wednesday Dec 9 at 14:20 -> on-time due
    const wedNow = new Date(2026, 11, 9, 14, 20, 0);
    const evalWed = evaluateRoutineDueStatus(routine, [], wedNow);
    expect(evalWed).not.toBeNull();
    expect(evalWed!.action).toBe('run_on_time');
    expect(evalWed!.slotKey).toBe('rt-weekly_2026-12-09_14:15');
  });

  it('schedules monthly routines and clamps day 31 cleanly on shorter months (Feb & Apr)', () => {
    const routine = makeRoutine({
      id: 'rt-monthly',
      scheduleFrequency: 'monthly',
      scheduleDayOfMonth: 31,
      scheduleTime: '09:00',
    });

    expect(formatRoutineSchedule(routine)).toBe('Monthly · 31st of each month at 09:00');

    // On Feb 10, 2026 (non-leap year) -> next run clamps to Feb 28, 2026 09:00
    const nextFeb = computeNextScheduledRun(routine, new Date(2026, 1, 10, 12, 0, 0));
    expect(nextFeb.getFullYear()).toBe(2026);
    expect(nextFeb.getMonth()).toBe(1);
    expect(nextFeb.getDate()).toBe(28);
    expect(nextFeb.getHours()).toBe(9);

    // On Feb 10, 2028 (leap year) -> next run clamps to Feb 29, 2028 09:00
    const nextLeapFeb = computeNextScheduledRun(routine, new Date(2028, 1, 10, 12, 0, 0));
    expect(nextLeapFeb.getFullYear()).toBe(2028);
    expect(nextLeapFeb.getMonth()).toBe(1);
    expect(nextLeapFeb.getDate()).toBe(29);

    // On Apr 30, 2026 at 09:05 -> due on time (31st clamped to Apr 30)
    const evalApr = evaluateRoutineDueStatus(routine, [], new Date(2026, 3, 30, 9, 5, 0));
    expect(evalApr).not.toBeNull();
    expect(evalApr!.action).toBe('run_on_time');
    expect(evalApr!.slotKey).toBe('rt-monthly_2026-04-30_09:00');
  });

  it('builds a routine execution prompt including referenced "/" items and late catch-up metadata', () => {
    const routine = makeRoutine({
      name: 'Monthly Architecture Review',
      scheduleFrequency: 'monthly',
      scheduleDayOfMonth: 1,
      scheduleTime: '10:00',
      referencedItems: [
        { type: 'page', id: 'page-arch', name: 'Architecture Overview', projectId: 'proj-1' },
      ],
    });

    const prompt = buildRoutineExecutionPrompt(routine, {
      triggerSource: 'catch_up',
      scheduledFor: '2026-12-01 10:00',
      lateByMinutes: 95,
    });

    expect(prompt).toContain('Monthly Architecture Review');
    expect(prompt).toContain('Late catch-up run (+1h 35m');
    expect(prompt).toContain('page "Architecture Overview" (id: page-arch, projectId: proj-1)');
    expect(prompt).toContain('Review Inbox');
  });
});
