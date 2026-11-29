// The least each student must keep of a kind of shift (config.minShifts, e.g. at least 1 ER-Trauma): who is below it,
// and whether a change takes someone below it. With a premade roster, trades may never do that.

import { t } from './i18n.ts'
import type { MinShifts, SessionConfig, StudentAssignment } from './types.ts'

const jobOf = (config: SessionConfig, x: Pick<StudentAssignment, 'shiftId' | 'requirementId'>) =>
  config.shifts.find((s) => s.id === x.shiftId)?.requirements.find((r) => r.id === x.requirementId)?.jobId

/** Is this student place of the kind the rule counts? */
export function countsFor(config: SessionConfig, rule: MinShifts, x: Pick<StudentAssignment, 'shiftId' | 'requirementId'>): boolean {
  return (!rule.jobId || jobOf(config, x) === rule.jobId) && (!rule.shiftId || x.shiftId === rule.shiftId)
}

/** The rule in words: "ER-Trauma", "16:00–24:00", "ER-Trauma 08:00–16:00". */
export function ruleName(config: SessionConfig, rule: MinShifts): string {
  const job = rule.jobId ? config.jobs.find((j) => j.id === rule.jobId)?.name : ''
  const shift = rule.shiftId ? config.shifts.find((s) => s.id === rule.shiftId)?.name : ''
  return [job, shift].filter(Boolean).join(' ')
}

export interface Short {
  memberId: string
  rule: MinShifts
  count: number
}

/** Every student below a minimum on this roster. */
export function belowMinimum(config: SessionConfig, students: StudentAssignment[]): Short[] {
  const out: Short[] = []
  for (const rule of config.minShifts ?? []) {
    for (const m of config.members.filter((x) => x.type === 'student')) {
      const count = students.filter((x) => x.memberId === m.id && countsFor(config, rule, x)).length
      if (count < rule.min) out.push({ memberId: m.id, rule, count })
    }
  }
  return out
}

/** Who a change takes below a minimum (or further below): they'd have fewer than before and fewer than the least. */
export function takenBelow(config: SessionConfig, before: StudentAssignment[], after: StudentAssignment[]): Short[] {
  const was = belowMinimum(config, before)
  return belowMinimum(config, after).filter((s) => {
    const prev = was.find((w) => w.memberId === s.memberId && w.rule === s.rule)
    const had = prev ? prev.count : s.rule.min
    return s.count < had
  })
}

/** "พงศ์พิสุทธิ์ would have 0 ER-Trauma shifts (at least 1)". */
export function shortText(config: SessionConfig, s: Short, would = true): string {
  const name = config.members.find((m) => m.id === s.memberId)?.name ?? '?'
  const vars = { name, n: s.count, kind: ruleName(config, s.rule), min: s.rule.min }
  return would ? t('{name} would have {n} {kind} shift(s) (at least {min})', vars) : t('{name} has {n} {kind} shift(s) (at least {min})', vars)
}
