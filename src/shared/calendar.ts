// Which shifts run on a date and how many people each position needs, after per-date overrides.
import { dayDiff, weekday } from './dates.ts'
import { ANY_SHIFT, DEFAULT_POINTS, LAST_NIGHT, type DaysBack, type Exam, type PresentationRule, type PresenterSource, type Requirement, type SessionConfig, type ShiftSlot } from './types.ts'

export function overrideFor(config: SessionConfig, date: string, shiftId: string) {
  return config.overrides.find((o) => o.date === date && o.shiftId === shiftId)
}

export function shiftRuns(config: SessionConfig, shift: ShiftSlot, date: string): boolean {
  return overrideFor(config, date, shift.id)?.active ?? shift.days.includes(weekday(date))
}

export function reqCount(config: SessionConfig, shift: ShiftSlot, req: Requirement, date: string): number {
  if (!shiftRuns(config, shift, date)) return 0
  return overrideFor(config, date, shift.id)?.counts?.[req.id] ?? req.count
}

/** Fewest people a position needs on a date (hospital-mode student places), never above that day's count. */
export function reqMin(config: SessionConfig, shift: ShiftSlot, req: Requirement, date: string): number {
  return Math.min(req.min ?? 0, reqCount(config, shift, req, date))
}

export function shiftsOn(config: SessionConfig, date: string): ShiftSlot[] {
  return config.shifts.filter((s) => shiftRuns(config, s, date))
}

/** Shift slots a member type can be locked into. */
export function shiftsForType(config: SessionConfig, type: string): ShiftSlot[] {
  if (type === 'student') {
    return config.rosterMode === 'hospital'
      ? config.shifts.filter((s) => s.requirements.length > 0)
      : config.shifts.filter((s) => config.students.shiftIds.includes(s.id))
  }
  return config.shifts.filter((s) => s.requirements.some((r) => r.memberType === 'any' || r.memberType === type))
}

/** Presentation numbers on a date after per-date changes, or null when there is none that day. */
/** Does a rule run on this date when nothing was changed for it: one of its weekdays, or one of its dates? */
export const presentationUsually = (rule: PresentationRule, date: string) => rule.days.includes(weekday(date)) || (rule.dates ?? []).includes(date)

/** Who must be among a rule's presenters (rules made before sources had one shift and a count). */
export function ruleSources(rule: PresentationRule): PresenterSource[] {
  return rule.sources ?? (rule.fromCount > 0 ? [{ shiftId: rule.fromShiftId, count: rule.fromCount, when: 'before' }] : [])
}

/** Days before a presentation a source looks at: 0 for a same-day source, else each day in `daysBack`. */
export function sourceOffsets(src: PresenterSource, daysBack: DaysBack): number[] {
  if (src.when === 'same') return [0]
  return Array.from({ length: daysBack[1] - daysBack[0] + 1 }, (_, i) => daysBack[0] + i)
}

/** Was someone on this shift (and place) one of the people a source draws from? */
export function sourceMatches(config: SessionConfig, src: PresenterSource, shiftId: string, placeId?: string) {
  const jobOf = (sid: string, pid?: string) => config.shifts.find((s) => s.id === sid)?.requirements.find((r) => r.id === pid)?.jobId
  if (src.shiftId !== ANY_SHIFT && src.shiftId !== shiftId) {
    // One of the shifts that count the same: the same place there is the one with the same job.
    if (!src.orShiftIds?.includes(shiftId)) return false
    if (src.placeId) return Boolean(jobOf(src.shiftId, src.placeId)) && jobOf(shiftId, placeId) === jobOf(src.shiftId, src.placeId)
    return !src.jobId || jobOf(shiftId, placeId) === src.jobId
  }
  if (src.placeId && src.placeId !== placeId) return false
  if (!src.jobId) return true
  return jobOf(shiftId, placeId) === src.jobId
}

/**
 * A rule on one date, after that date's changes: how many present, and who must be among them.
 * A date's "from" number applies when the rule has a single source.
 */
export function presentationOn(
  config: SessionConfig,
  rule: PresentationRule,
  date: string,
): { count: number; fromCount: number; sources: PresenterSource[]; daysBack: DaysBack } | null {
  const o = config.presentationOverrides.find((x) => x.date === date && x.ruleId === rule.id)
  const active = o?.active ?? presentationUsually(rule, date)
  if (!active) return null
  const count = o?.count ?? rule.count
  let sources = ruleSources(rule)
  if (o?.fromCount !== undefined && sources.length === 1) sources = [{ ...sources[0], count: o.fromCount }]
  // Never ask for more than the presentations that day.
  let left = count
  sources = sources.map((s) => {
    const n = Math.max(0, Math.min(s.count, left))
    left -= n
    return { ...s, count: n }
  })
  return { count, fromCount: count - left, sources, daysBack: o?.daysBack ?? rule.daysBack ?? LAST_NIGHT }
}

const isWeekendDay = (config: SessionConfig, date: string) => {
  const wd = weekday(date)
  return wd === 0 || wd === 6 || config.holidays.includes(date)
}

/** Points a date's shifts are worth, before the slot multiplier: that date's own, else weekday or weekend/holiday. */
export function dayPoints(config: SessionConfig, date: string): number {
  const own = config.datePoints?.[date]
  if (own !== undefined) return own
  const p = config.students.points ?? DEFAULT_POINTS
  return isWeekendDay(config, date) ? p.weekend : p.weekday
}

/** Key of a hand-set final point (PointSettings.fixed): a shift slot on weekdays, weekends/holidays, or one date. */
export const fixedKey = (shiftId: string, when: 'weekday' | 'weekend' | string) => `${shiftId}|${when}`

/** The hand-set points that apply to a shift slot on a date, if any: that date's, else (on an ordinary date) its kind of day's. */
export function fixedPoints(config: SessionConfig, shiftId: string, date: string): number | undefined {
  const fixed = config.students.points?.fixed ?? {}
  const onDate = fixed[fixedKey(shiftId, date)]
  if (onDate !== undefined || config.datePoints?.[date] !== undefined) return onDate
  return fixed[fixedKey(shiftId, isWeekendDay(config, date) ? 'weekend' : 'weekday')]
}

/**
 * Points one student earns for a shift slot on a date (1 each when points are off): hand-set, else day points ×
 * multiplier, plus extra points when it's close to an exam.
 */
export function shiftPoints(config: SessionConfig, shiftId: string, date: string): number {
  const p = config.students.points
  if (!p?.on) return 1
  const fixed = fixedPoints(config, shiftId, date)
  if (fixed !== undefined) return fixed
  const base = dayPoints(config, date) * (p.shifts?.[shiftId] ?? 1)
  const extra = examPoints(config, shiftId, date)
  return extra ? Math.round((base + extra) * 100) / 100 : base
}

// ---------- exams ----------

/**
 * Share of an exam's weight a shift earns, by hours from the end of the shift to the start of the exam: the night
 * before counts in full, the day before a little over half, two and three days before less.
 */
export const EXAM_BEFORE: [hours: number, share: number][] = [
  [12, 1],
  [24, 0.6],
  [48, 0.3],
  [72, 0.15],
]
/** Share for a shift that starts within this many hours after an exam ends (e.g. the evening after it). */
export const EXAM_AFTER: [hours: number, share: number] = [12, 0.5]

/** An exam's start and end in minutes from the start of `ref` (an all-day exam ending at 00:00 ends at midnight). */
function examSpan(ref: string, exam: Exam) {
  const day = dayDiff(ref, exam.date) * 1440
  const start = minutes(exam.start)
  const end = minutes(exam.end)
  return { start: day + start, end: day + (end <= start ? end + 1440 : end) }
}

function shiftAt(ref: string, shift: ShiftSlot, date: string) {
  const day = dayDiff(ref, date) * 1440
  const span = shiftSpan(shift)
  return { start: day + span.start, end: day + span.end }
}

/** The exam a shift on a date can't be worked for: it overlaps the exam, or ends less than `examRest` hours before it. */
/**
 * The exam a shift on a date can't be worked for: one it overlaps, when the host keeps shifts during exams empty
 * (otherwise students sit the exam and come to the shift after), or one it ends less than `examRest` hours before.
 */
export function examClash(config: SessionConfig, shiftId: string, date: string): Exam | undefined {
  const shift = config.shifts.find((s) => s.id === shiftId)
  if (!shift || !config.exams?.length) return undefined
  const sh = shiftAt(date, shift, date)
  const rest = (config.examRest ?? 0) * 60
  return config.exams.find((e) => {
    const ex = examSpan(date, e)
    return (config.examBlocks && sh.start < ex.end && ex.start < sh.end) || (sh.end <= ex.start && ex.start - sh.end < rest)
  })
}

/**
 * The exam that makes a shift heaviest and the share of its weight the shift earns (none when no exam is near). A
 * shift that overlaps an exam (they come after it) counts in full.
 */
export function examNear(config: SessionConfig, shiftId: string, date: string): { exam: Exam; share: number; after: boolean; during?: boolean } | undefined {
  const shift = config.shifts.find((s) => s.id === shiftId)
  if (!shift || !config.exams?.length) return undefined
  const sh = shiftAt(date, shift, date)
  let best: { exam: Exam; share: number; after: boolean; during?: boolean } | undefined
  for (const e of config.exams) {
    const ex = examSpan(date, e)
    let share = 0
    let after = false
    let during = false
    if (sh.end <= ex.start) share = EXAM_BEFORE.find(([h]) => ex.start - sh.end <= h * 60)?.[1] ?? 0
    else if (sh.start >= ex.end) {
      if (sh.start - ex.end < EXAM_AFTER[0] * 60) [share, after] = [EXAM_AFTER[1], true]
    } else [share, during] = [1, true]
    if (share > 0 && (!best || share * e.weight > best.share * best.exam.weight)) best = { exam: e, share, after, ...(during ? { during } : {}) }
  }
  return best
}

/** Extra points a shift earns for being close to an exam: the heaviest exam's weight × its share (exams don't add up). */
export function examPoints(config: SessionConfig, shiftId: string, date: string): number {
  const near = examNear(config, shiftId, date)
  return near ? near.exam.weight * near.share : 0
}

/** Points for display: whole numbers as is, others to one decimal. */
export const fmtPoints = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))

// ---------- shift times ----------

/** Minutes after midnight of a "HH:MM" time. */
export const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(':').map(Number)
  return h * 60 + m
}

/** Days after its start day that a shift ends. */
export function endDays(shift: Pick<ShiftSlot, 'start' | 'end' | 'endDays'>): number {
  return shift.endDays ?? (minutes(shift.end) <= minutes(shift.start) ? 1 : 0)
}

/** Minutes from the start of its first day to its start and end. */
export function shiftSpan(shift: Pick<ShiftSlot, 'start' | 'end' | 'endDays'>) {
  const start = minutes(shift.start)
  return { start, end: endDays(shift) * 1440 + minutes(shift.end) }
}

/** How long a shift is, in hours. */
export function shiftHours(shift: Pick<ShiftSlot, 'start' | 'end' | 'endDays'>): number {
  const { start, end } = shiftSpan(shift)
  return Math.max(0, end - start) / 60
}

/** "16:00–08:00", or "08:00–20:00 (+1)" when the end is a different day than you'd guess from the times. */
export function shiftTimes(shift: Pick<ShiftSlot, 'start' | 'end' | 'endDays'>): string {
  const days = endDays(shift)
  const guessed = minutes(shift.end) <= minutes(shift.start) ? 1 : 0
  return `${shift.start}–${shift.end}${days !== guessed || days > 1 ? ` (+${days})` : ''}`
}
