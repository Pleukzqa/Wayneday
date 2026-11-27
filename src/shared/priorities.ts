// Each person's own order of what matters to them, turned into how much each thing counts for them.

import { dutyOf, fullOrder, PERSONAL_PRIORITIES, type MemberResponse, type PersonalPriority, type SessionConfig } from './types.ts'

/** What a person can put in order for this roster: only the things that can differ between its arrangements. */
export function personalCriteria(config: SessionConfig): PersonalPriority[] {
  const students = config.members.filter((m) => m.type === 'student').length
  const slots = config.rosterMode === 'hospital' ? config.shifts.filter((s) => s.requirements.length) : config.shifts.filter((s) => config.students.shiftIds.includes(s.id))
  const places = new Set(slots.flatMap((s) => s.requirements.map((r) => r.jobId)).filter(Boolean))
  const applies: Record<PersonalPriority, boolean> = {
    days: true,
    exams: Boolean(config.exams?.length),
    keep: Boolean(config.baseline),
    spacing: true,
    pattern: true,
    // Changing the school's roster as little as possible: variety isn't worth the extra swaps.
    companions: students >= 3 && !config.baseline,
    friends: students >= 2,
    places: places.size >= 2,
    weekends: true,
    evenings: slots.some((s) => s.start >= '16:00' || s.end <= s.start),
    fair: true,
    doctors: config.rosterMode === 'generate' || (!config.noDuty && dutyOf(config).length > 0),
  }
  return PERSONAL_PRIORITIES.filter((p) => applies[p])
}

/** A person's order of the things that apply here, most important first. */
export const personalOrder = (config: SessionConfig, r?: MemberResponse) => {
  const applies = personalCriteria(config)
  return fullOrder(r?.priorities, PERSONAL_PRIORITIES).filter((p) => applies.includes(p))
}

/** How much each place in an order counts, most important first. */
const RANK = [3, 2.4, 1.9, 1.5, 1.2, 1, 0.85, 0.7, 0.6, 0.5, 0.42, 0.35]

/**
 * How much each thing counts for a person compared with the default order: 1 when they kept it where it was, more
 * when they moved it up, less when they moved it down. Things that don't apply here count 1.
 */
export function personalMultipliers(config: SessionConfig, r?: MemberResponse): Record<PersonalPriority, number> {
  const theirs = personalOrder(config, r)
  const usual = personalOrder(config)
  const out = Object.fromEntries(PERSONAL_PRIORITIES.map((p) => [p, 1])) as Record<PersonalPriority, number>
  theirs.forEach((p, i) => (out[p] = RANK[i] / RANK[usual.indexOf(p)]))
  return out
}

/** Did they put it higher than usual? Then a wish the host hasn't switched on still counts a little for them. */
export const raised = (mul: number) => Math.max(0, mul - 1)
