// Answers that contradict each other (e.g. wanting a shift on a day marked ✕), for hosts to check against the
// person's note and fix by hand.

import { shortDate } from './dates.ts'
import { t } from './i18n.ts'
import { busyOnShift } from './students.ts'
import { CANT, markOn, type MemberResponse, type SessionConfig, type StudentAssignment } from './types.ts'

export interface AnswerConflict {
  memberId: string
  text: string
}

/** Each person's answers that don't fit together, on the roster they answer on (a premade roster's working one). */
export function answerConflicts(config: SessionConfig, responses: Record<string, MemberResponse>, students: StudentAssignment[]): AnswerConflict[] {
  const out: AnswerConflict[] = []
  const shiftName = (id: string) => config.shifts.find((s) => s.id === id)?.name ?? ''
  const at = (x: { date: string; shiftId: string }) => `${shortDate(x.date)} ${shiftName(x.shiftId)}`.trim()
  const mark = (l: number) => (l === CANT ? '✕' : '!'.repeat(l))
  for (const m of config.members) {
    const r = responses[m.id]
    if (!r) continue
    const add = (text: string) => out.push({ memberId: m.id, text })
    const held = new Set(students.filter((x) => x.memberId === m.id).map((x) => `${x.date}|${x.shiftId}`))
    for (const l of r.locks) {
      const lv = markOn(r, l.date, l.shiftId)
      if (lv) add(t('{shift}: 🔒 and also marked {mark}', { shift: at(l), mark: mark(lv) }))
    }
    // Shifts to trade in: picked as such, or 🔒 on a shift they don't hold.
    const wanted = [...(r.wants ?? []), ...(config.baseline ? r.locks.filter((l) => !held.has(`${l.date}|${l.shiftId}`)) : [])]
    const seen = new Set<string>()
    for (const w of wanted) {
      const k = `${w.date}|${w.shiftId}`
      if (seen.has(k)) continue
      seen.add(k)
      const lv = markOn(r, w.date, w.shiftId)
      if (lv) add(t('{shift}: wants it, but marked {mark}', { shift: at(w), mark: mark(lv) }))
      else if ((r.wants ?? []).some((x) => x.date === w.date && x.shiftId === w.shiftId) && held.has(k)) add(t('{shift}: wants it, but already has it', { shift: at(w) }))
      const busy = busyOnShift(config, m, w.shiftId, w.date)
      if (busy) add(t('{shift}: wants it, but has {what} then', { shift: at(w), what: busy.label }))
    }
    for (const d of r.offer ?? []) if (r.unavailable.includes(d)) add(t('{date}: happy to work, but ✕ for the whole day', { date: shortDate(d) }))
  }
  return out
}
