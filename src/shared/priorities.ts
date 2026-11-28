// Each person's own order of what matters to them, turned into how much each thing counts for them.

import { dutyOf, fullOrder, PERSONAL_PRIORITIES, type MemberResponse, type PersonalPriority, type SessionConfig } from './types.ts'

/** What a person can put in order for this roster: only the things that can differ between its arrangements. */
export function personalCriteria(config: SessionConfig): PersonalPriority[] {
  // Changing the school's roster only by trades: the ✕ and !!! days decide which trades are needed, and a personal
  // order would only tip the choice between close ones. Not worth a card on the student's page; everyone counts as usual.
  if (config.baseline) return []
  const students = config.members.filter((m) => m.type === 'student').length
  const applies: Record<PersonalPriority, boolean> = {
    days: true,
    exams: Boolean(config.exams?.length),
    spacing: true,
    pattern: true,
    companions: students >= 3,
    // Only with residents and staff known in advance (the hospital's roster typed in).
    doctors: config.rosterMode === 'hospital' && !config.noDuty && dutyOf(config).length > 0,
  }
  return PERSONAL_PRIORITIES.filter((p) => applies[p])
}

/** A person's order of the things that apply here, most important first. */
export const personalOrder = (config: SessionConfig, r?: MemberResponse) => {
  const applies = personalCriteria(config)
  return fullOrder(r?.priorities, PERSONAL_PRIORITIES).filter((p) => applies.includes(p))
}

/** How much each place in an order counts, most important first. */
const RANK = [3, 2.4, 1.9, 1.5, 1.2, 1]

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
