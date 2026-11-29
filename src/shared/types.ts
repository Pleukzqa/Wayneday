// Data model shared by the browser app and the API server.

/** Students are never placed by the main roster; they're arranged afterwards around the residents/staff. */
export type MemberType = 'resident' | 'staff' | 'student'
export type WorkerType = 'resident' | 'staff'

export interface Member {
  id: string
  name: string
  type: MemberType
  /** Job ids this member may cover. Empty = any job. */
  jobs: string[]
  /** Optional hard cap on the number of shifts for this member. */
  maxShifts?: number
  /** Dated places, e.g. Ward A 1–15 Nov then Ward B 16–30 Nov; on those dates they replace `jobs`. */
  periods?: PlacePeriod[]
  /** Times they're busy elsewhere (a class, another ward), so no shift may overlap them: from a school's roster. */
  busy?: BusyTime[]
}

/** "Busy with `label` on `date` from `start` to `end`" (an end at or before the start is the next day). */
export interface BusyTime {
  date: string
  start: string
  end: string
  label: string
}

/** "Covers this place (job) only, from `from` to `to`" (both dates included). */
export interface PlacePeriod {
  jobId: string
  from: string
  to: string
}

/** Job ids a member may cover on a date: their dated places if one covers it, else `jobs` (empty = any). */
export function jobsOn(m: Member, date: string): string[] {
  const dated = (m.periods ?? []).filter((p) => p.from <= date && date <= p.to)
  return dated.length ? dated.map((p) => p.jobId) : m.jobs
}

/** May this member cover a place with this job on this date? A place with no job takes anyone. */
export function coversJob(m: Member, jobId: string | undefined, date: string) {
  if (!jobId) return true
  const jobs = jobsOn(m, date)
  return jobs.length === 0 || jobs.includes(jobId)
}

export interface Job {
  id: string
  name: string
}

/** One position inside a shift: e.g. "ER, 1 resident". 'any' = resident or staff. */
export interface Requirement {
  id: string
  jobId: string
  memberType: WorkerType | 'any'
  count: number
  /** Hospital mode: fewest students this place must have (count is the most). */
  min?: number
}

export interface ShiftSlot {
  id: string
  name: string
  start: string // "08:00"
  end: string // "16:00"
  /**
   * Days after the start day that the shift ends: 0 same day, 1 next day (08:00 → 20:00 tomorrow is 1).
   * Missing = worked out from the times (an end at or before the start is the next day).
   */
  endDays?: number
  /** Weekdays this shift runs (0 = Sunday). */
  days: number[]
  requirements: Requirement[]
}

/** A one-off change to the weekly pattern on a single date. */
export interface DateOverride {
  date: string
  shiftId: string
  /** Whether the shift runs that day (can switch on a shift that normally doesn't run). */
  active: boolean
  /** Requirement id -> how many people that day. Missing = the usual count. */
  counts?: Record<string, number>
}

export interface StudentSettings {
  /** Shift slots students join. */
  shiftIds: string[]
  /** Most students on one shift at once. */
  maxPerShift: number
  /** Shifts each student must do (unless `auto`). */
  shiftsPerStudent: number
  /** Share equally: fill every student place (up to its "at most") and split them evenly, ±1 shift. */
  auto?: boolean
  /** Points per shift (e.g. weekday 1, weekend 2), kept about equal between students. */
  points?: PointSettings
  /** Keep a student from working with the same resident twice. */
  avoidRepeatResident?: boolean
  /** Keep a student from working with the same staff member (อาจารย์) twice. */
  avoidRepeatStaff?: boolean
  /** Never put the same two students together twice. */
  avoidRepeatPartner?: boolean
  /** Try to give every student a fellow student on at least one shift. */
  wantPartner?: boolean
  /** Shift slot id -> exactly how many of that slot each student does (replaces the single total when set). */
  perSlot?: Record<string, number>
  /** Fewest days between two shifts of the same student, whatever they asked for themselves. */
  minGap?: number
  /** Shift slots that must be shared evenly (at most 1 apart in a group) — points can't make up for fewer of them. */
  evenSlots?: string[]
}

/** `fromShiftId` meaning "on any shift the day before". */
export const ANY_SHIFT = '*'

/** "At least `count` presenters from people on this shift (and place) the day before / the same day." */
export interface PresenterSource {
  /** A shift slot id, or ANY_SHIFT. */
  shiftId: string
  /** One place (requirement) of that shift; missing = any of its places. */
  placeId?: string
  /** A place by name (job), e.g. ward 17C, on whichever shift has it (with ANY_SHIFT). */
  jobId?: string
  /**
   * Other shifts that count the same, e.g. the weekend version of a weekday night: someone on any of them
   * qualifies. A place picked on the main shift means the same place (job) on these.
   */
  orShiftIds?: string[]
  count: number
  /** 'before' (default): on that shift the day before, e.g. post-call. 'same': on it that same day. */
  when?: 'before' | 'same'
}

/** "On these days, `count` presentations; at least `fromCount` by people who were on `fromShiftId` the day before." */
export interface PresentationRule {
  id: string
  name: string
  days: number[]
  count: number
  /** A shift slot id, or ANY_SHIFT. */
  fromShiftId: string
  fromCount: number
  /** Who may present (generate mode). With a hospital roster, presenters are always students. */
  types: MemberType[]
  /** Who must be among the presenters; replaces fromShiftId/fromCount when set (those mirror the first source). */
  sources?: PresenterSource[]
  /** Single dates it runs on besides its weekdays. A one-day presentation has no weekdays and one date. */
  dates?: string[]
  /** How far back "the day before" sources look, in days: [2, 3] = on that shift 2 or 3 days before. Missing = [1, 1]. */
  daysBack?: DaysBack
  /** How much one presentation counts when sharing them out (and towards points): missing = 1 weekly, 2 one-day. */
  points?: number
}

/** [nearest, farthest] days before a presentation, each 1–7. */
export type DaysBack = [number, number]
export const LAST_NIGHT: DaysBack = [1, 1]

/** A presentation that happens on one date only (e.g. a case discussion), rather than every week. */
export const isOneDay = (rule: PresentationRule) => rule.days.length === 0 && (rule.dates?.length ?? 0) > 0

/** How much presenting once at this presentation counts (a one-day one is more work than a weekly one). */
export const presentationPoints = (rule: PresentationRule) => rule.points ?? (isOneDay(rule) ? 2 : 1)

/** Was someone on `shiftId` the shift this rule takes presenters from? */
export const fromRuleShift = (rule: PresentationRule, shiftId: string) => rule.fromShiftId === ANY_SHIFT || rule.fromShiftId === shiftId

/** Who may present: with a hospital roster only students are arranged, so only students present. */
export const presenterTypes = (config: SessionConfig, rule: PresentationRule): MemberType[] =>
  config.rosterMode === 'hospital' ? ['student'] : rule.types

/** A one-off change to a presentation rule on a single date. */
export interface PresentationOverride {
  date: string
  ruleId: string
  active: boolean
  count?: number
  fromCount?: number
  /** This date's own "days before" for the rule's sources. */
  daysBack?: DaysBack
}

/**
 * 'hospital': residents and staff come from the hospital's roster (typed or pasted into `duty`);
 * Wayneday only arranges students and presenters.
 * 'generate': Wayneday also schedules residents and staff.
 */
export type RosterMode = 'hospital' | 'generate'

/** Requirement id used when a swap or edit refers to a student's place on a shift. */
export const STUDENT_SLOT = 'student'

/** A shift's points = its day's points (weekday, weekend/holiday, or that date's own) × its slot's multiplier. */
export interface PointSettings {
  on: boolean
  weekday: number
  weekend: number
  /** Shift slot id -> multiplier; missing = 1. */
  shifts?: Record<string, number>
  /**
   * Final points set by hand for one shift slot, replacing the calculation: `slotId|weekday`, `slotId|weekend`
   * (weekends and holidays) or `slotId|YYYY-MM-DD` (that date only).
   */
  fixed?: Record<string, number>
  /** Most students' points may differ, as a percentage of the average (e.g. 20); missing = no limit. */
  maxDiff?: number
  /** Presenting counts towards points too: whoever presents less gets heavier shifts, and the other way round. */
  presentations?: boolean
}

export const DEFAULT_POINTS: PointSettings = { on: false, weekday: 1, weekend: 2 }

export interface SessionConfig {
  title: string
  rosterMode: RosterMode
  /** The hospital's resident/staff roster (hospital mode). */
  duty: Assignment[]
  /** Hospital mode: the hospital roster is left blank (not known); students are arranged without it. */
  noDuty?: boolean
  startDate: string // YYYY-MM-DD
  endDate: string // YYYY-MM-DD
  /** Dates treated like weekends for fairness (public holidays). */
  holidays: string[]
  jobs: Job[]
  shifts: ShiftSlot[]
  overrides: DateOverride[]
  members: Member[]
  students: StudentSettings
  presentations: PresentationRule[]
  presentationOverrides: PresentationOverride[]
  /** Free-text rules the built-in solver can't express. */
  extraConditions: string
  /** Points for a single date (e.g. 3 the day before an exam), replacing its weekday/weekend points. */
  datePoints?: Record<string, number>
  /** Exams the students sit: no shift may overlap one, and shifts just before or after one count extra points. */
  exams?: Exam[]
  /**
   * The least each student must keep of a kind of shift (a place, a shift time, or both), e.g. at least 1 ER-Trauma.
   * With a premade roster no trade may take someone below it (someone already below may only gain).
   */
  minShifts?: MinShifts[]
  /** Hours free before an exam starts: no shift may end closer to it than this. Missing = 0. */
  examRest?: number
  /** Keep shifts that overlap an exam empty. Missing = students sit the exam and come to the shift after it. */
  examBlocks?: boolean
  /**
   * A roster someone else made (e.g. the school's), imported as it was: Wayneday then changes it as little as
   * possible, and every change is counted against it.
   */
  baseline?: Baseline
  /** What matters most when changing the school's roster, most important first (see HOST_PRIORITIES). */
  priorities?: HostPriority[]
  /** Changing the school's roster: trades may also swap different kinds of shift (place, daytime / out of hours). */
  anyKind?: boolean
}

export interface Baseline {
  students: StudentAssignment[]
  /** Where it came from, e.g. the file name. */
  source: string
  importedAt: number
}

/**
 * What the host weighs when changing the school's roster, most important first:
 * 'requests' = what each person asked for (in their own order), 'trades' = as few trades as possible,
 * 'fair' = points and kinds of shift shared evenly, 'examWeek' = the shifts around exams shared evenly.
 */
export const HOST_PRIORITIES = ['requests', 'trades', 'fair', 'examWeek'] as const
export type HostPriority = (typeof HOST_PRIORITIES)[number]

/**
 * What each person weighs for themselves, most important first (only those that apply to a roster are shown):
 * 'days' = the days they asked off (!!!, !!, !), 'exams' = no shifts right before or after exams, 'spacing' = days
 * between their shifts (never every other day), 'pattern' = spread out or grouped as they chose, 'companions' =
 * different fellow students each shift (arranging from scratch only), 'doctors' = different residents and staff
 * each shift (only with the hospital's roster typed in). Fairness, and changing the school's roster as little as
 * possible, are Wayneday's to judge, not anyone's own wish.
 */
export const PERSONAL_PRIORITIES = ['days', 'exams', 'spacing', 'pattern', 'companions', 'doctors'] as const
export type PersonalPriority = (typeof PERSONAL_PRIORITIES)[number]

/** A full order: the given one (unknown or repeated entries dropped) with anything missing added in the default order. */
export function fullOrder<T extends string>(order: readonly T[] | undefined, all: readonly T[]): T[] {
  const given = [...new Set((order ?? []).filter((x) => all.includes(x)))]
  return [...given, ...all.filter((x) => !given.includes(x))]
}

/** An exam every student sits. It may fall outside the roster's dates (e.g. the morning after the last day). */
export interface Exam {
  id: string
  name: string
  date: string
  start: string // "08:00"
  end: string // "12:00"
  /** How hard it is, 1–5: the extra points for a shift right before it (shifts further away get a share of it). */
  weight: number
}

export type Preference = 'distributed' | 'dense'

export interface MemberResponse {
  preference: Preference
  /** Premade roster: they asked for their shifts spread out (with `preference` 'distributed'); trades weigh it. */
  spread?: boolean
  /** Days of the week they'd rather not work (0 = Sunday … 6 = Saturday): a light wish, weaker than a ! mark. */
  avoidDays?: number[]
  /** Minimum number of days between the dates of two shifts (1 = consecutive days allowed). */
  minInterval: number
  /** Dates (YYYY-MM-DD) the member can't work at all. */
  unavailable: string[]
  /** Cells the member must be assigned to. */
  locks: Lock[]
  note: string
  updatedAt: number
  /** Set when the host last changed this member's answers. */
  editedByHost?: number
  /** Dates they'd rather not work, by how much it matters: 3 = really need it off, 2 = important, 1 = would rather not. */
  avoid?: AvoidDate[]
  /** When they pressed "I'm ready!" (finished filling in); missing = not yet. */
  ready?: number
  /** Why, by date: required for ✕, !!! and !! before "I'm ready!", optional for !. Only they and the hosts see it. */
  reasons?: Record<string, string>
  /** Dates they'd happily take an extra or traded shift (changing the school's roster). */
  offer?: string[]
  /** Shifts they can't work at all, one shift at a time (✕ on a whole day is in `unavailable`). */
  blocked?: ShiftMark[]
  /** Shifts they'd like to trade in (take from someone else), with a premade roster. */
  wants?: ShiftMark[]
  /** What matters most to them, most important first (PERSONAL_PRIORITIES; missing ones follow in the default order). */
  priorities?: PersonalPriority[]
}

/** The ✕, !!! and !! days that still need a reason, in date order. */
export function missingReasons(r: MemberResponse): string[] {
  const need = [...r.unavailable, ...(r.blocked ?? []).map((b) => b.date), ...(r.avoid ?? []).filter((a) => a.level >= 2).map((a) => a.date)]
  return [...new Set(need)].filter((d) => !r.reasons?.[d]?.trim()).sort()
}

export type AvoidLevel = 1 | 2 | 3
export interface AvoidDate {
  date: string
  level: AvoidLevel
  /** Only this shift slot that day (e.g. the evening); missing = the whole day. */
  shiftId?: string
}

/** A shift someone can't work at all (✕ for one shift; ✕ for a whole day is in `unavailable`). */
export interface ShiftMark {
  date: string
  shiftId: string
}

/** How strongly a mark asks: 4 = ✕ can't, 3 / 2 / 1 = !!! / !! / !, 0 = nothing. */
export type MarkLevel = 0 | 1 | 2 | 3 | 4
export const CANT = 4

/**
 * The strongest mark on a shift: a whole-day mark counts for every shift that day. Without a shift, only the
 * whole day's own mark.
 */
export function markOn(r: Pick<MemberResponse, 'unavailable' | 'avoid' | 'blocked'>, date: string, shiftId?: string): MarkLevel {
  if (r.unavailable.includes(date)) return CANT
  if (shiftId && r.blocked?.some((b) => b.date === date && b.shiftId === shiftId)) return CANT
  let lvl = 0
  for (const a of r.avoid ?? []) if (a.date === date && (!a.shiftId || a.shiftId === shiftId) && a.level > lvl) lvl = a.level
  return lvl as MarkLevel
}

/** Can't work this shift (✕ on it, or on the whole day)? */
export const cantWork = (r: Pick<MemberResponse, 'unavailable' | 'avoid' | 'blocked'>, date: string, shiftId: string) => markOn(r, date, shiftId) === CANT

/** Every mark on a date: the whole day's (shiftId undefined) and each shift's. */
export function marksOn(r: Pick<MemberResponse, 'unavailable' | 'avoid' | 'blocked'>, date: string): { shiftId?: string; level: MarkLevel }[] {
  const out: { shiftId?: string; level: MarkLevel }[] = []
  if (r.unavailable.includes(date)) out.push({ level: CANT })
  for (const b of r.blocked ?? []) if (b.date === date) out.push({ shiftId: b.shiftId, level: CANT })
  for (const a of r.avoid ?? []) if (a.date === date) out.push({ ...(a.shiftId ? { shiftId: a.shiftId } : {}), level: a.level })
  return out
}

/**
 * Set the mark on a whole day (no shiftId: replaces every mark that day) or on one shift. Marking one shift of a day
 * that had a whole-day mark keeps that mark on the day's other shifts (`others`). Level 0 clears.
 */
export function setMark<R extends Pick<MemberResponse, 'unavailable' | 'avoid' | 'blocked'>>(r: R, date: string, shiftId: string | undefined, level: MarkLevel, others: string[] = []): R {
  let unavailable = r.unavailable.filter((d) => d !== date)
  let avoid = (r.avoid ?? []).filter((a) => a.date !== date || (shiftId !== undefined && a.shiftId !== undefined && a.shiftId !== shiftId))
  let blocked = (r.blocked ?? []).filter((b) => b.date !== date || (shiftId !== undefined && b.shiftId !== shiftId))
  if (shiftId !== undefined) {
    // The whole day's mark stays on the other shifts that day.
    const day = r.unavailable.includes(date) ? CANT : ((r.avoid ?? []).find((a) => a.date === date && !a.shiftId)?.level ?? 0)
    for (const o of others.filter((o) => o !== shiftId && !blocked.some((b) => b.date === date && b.shiftId === o) && !avoid.some((a) => a.date === date && a.shiftId === o))) {
      if (day === CANT) blocked = [...blocked, { date, shiftId: o }]
      else if (day) avoid = [...avoid, { date, level: day as AvoidLevel, shiftId: o }]
    }
  }
  if (level === CANT) {
    if (shiftId === undefined) unavailable = [...unavailable, date]
    else blocked = [...blocked, { date, shiftId }]
  } else if (level > 0) avoid = [...avoid, { date, level: level as AvoidLevel, ...(shiftId !== undefined ? { shiftId } : {}) }]
  return { ...r, unavailable, avoid, blocked: blocked.length ? blocked : undefined }
}

export interface Lock {
  date: string
  shiftId: string
}

export interface Assignment {
  date: string
  shiftId: string
  requirementId: string
  memberId: string
}

export interface StudentAssignment {
  date: string
  shiftId: string
  /** Hospital mode: which student place (job) on the shift. */
  requirementId?: string
  memberId: string
}

/** Roles in the hospital roster (hospital mode); stored as an Assignment's requirementId. */
export const DUTY_ROLES = ['resident', 'staff'] as const
export type DutyRole = (typeof DUTY_ROLES)[number]

export interface PresenterAssignment {
  date: string
  ruleId: string
  memberId: string
  /** Was on the rule's shift the day before. */
  postCall: boolean
}

/** The hospital roster students are arranged around: none when it's left blank. */
export const dutyOf = (config: SessionConfig): Assignment[] => (config.noDuty ? [] : config.duty)

export type ScheduleStatus = 'review' | 'final'

export interface Schedule {
  status: ScheduleStatus
  assignments: Assignment[]
  students: StudentAssignment[]
  presenters: PresenterAssignment[]
  generatedAt: number
  /** End of the concern period (ms epoch). */
  reviewUntil: number
  source: 'solver' | 'ai' | 'manual'
  /** Locked slots (see lockKey): fixes and evening out leave them as they are. */
  pinned?: string[]
}

/** Everything a roster contains, published or not. */
export interface Roster {
  assignments: Assignment[]
  students: StudentAssignment[]
  presenters: PresenterAssignment[]
  /** Locked slots (see lockKey): fixes and evening out leave them as they are. */
  pinned?: string[]
}

/** A locked slot: this student on this shift place, or this presenter at this presentation, on that date. */
export const lockKey = {
  student: (x: { date: string; shiftId: string; requirementId?: string; memberId: string }) => `s|${x.date}|${x.shiftId}|${x.requirementId ?? ''}|${x.memberId}`,
  presenter: (p: { date: string; ruleId: string; memberId: string }) => `p|${p.date}|${p.ruleId}|${p.memberId}`,
}

export interface Concern {
  id: string
  memberId: string
  text: string
  date?: string
  shiftId?: string
  createdAt: number
  resolved: boolean
  /** Only the poster and the hosts see it. */
  private?: boolean
  replies?: ConcernReply[]
  /** Member id → 1 (agree) or -1 (disagree). Stored in full; a viewer only gets their own (see visibleConcerns). */
  votes?: Record<string, 1 | -1>
  /** Filled in for the viewer: how many agree and disagree. */
  up?: number
  down?: number
}

export interface ConcernReply {
  id: string
  /** The member who replied, or 'host'. */
  memberId: string
  /** A host's name and role, when a host replied. */
  by?: string
  role?: 'owner' | 'cohost'
  text: string
  at: number
}

export interface SwapOffer {
  id: string
  memberId: string
  /** The offerer's own shift given in exchange; absent = they simply take the shift. */
  give?: { date: string; shiftId: string; requirementId: string }
  createdAt: number
}

export type SwapStatus = 'open' | 'agreed' | 'approved' | 'declined' | 'cancelled'

export interface SwapRequest {
  id: string
  memberId: string
  date: string
  shiftId: string
  requirementId: string
  note: string
  status: SwapStatus
  offers: SwapOffer[]
  acceptedOfferId?: string
  createdAt: number
  resolvedAt?: number
}

/**
 * A trade Wayneday suggests to the people in it: each gives up one shift and takes another (two swap, or three pass
 * round). It happens when everyone in it agrees and a host approves.
 */
export interface TradeProposal {
  id: string
  moves: { memberId: string; from: StudentAssignment; to: StudentAssignment }[]
  /** Who in it has agreed. */
  agreed: string[]
  /** 'suggested' → made as soon as everyone agreed ('done'; 'agreed' only for trades agreed before that, which a host
   * makes); or someone said no ('declined'), the roster changed so it no longer fits ('stale'), or a host undid it
   * after it was made ('undone'). */
  status: 'suggested' | 'agreed' | 'done' | 'declined' | 'stale' | 'undone'
  declinedBy?: string
  /** Who proposed it (a member id, or 'host'); none = Wayneday's suggestion sent by a host. */
  by?: string
  /** Made in person and recorded by a host (done without anyone agreeing in Wayneday). */
  inPerson?: boolean
  /** Made automatically when the last person in it approved (hosts are told, and can undo it). */
  auto?: boolean
  /** When a host undid it (resolvedAt stays when it was made). */
  undoneAt?: number
  createdAt: number
  resolvedAt?: number
}

export interface JoinRequest {
  id: string
  name: string
  type: MemberType
  status: 'pending' | 'approved' | 'rejected'
  memberId?: string
  createdAt: number
}

/** A host change to someone else's answers, kept so the member can see and undo it. */
export interface AnswerChange {
  id: string
  memberId: string
  at: number
  before: MemberResponse | null
  summary: string
  /** Why the host changed them (e.g. it can't be fitted into the roster); the member sees it. */
  reason?: string
}

/** A host's private message to one member, shown on that member's page until they read it. */
export interface HostNote {
  id: string
  memberId: string
  text: string
  /** The host's name as everyone sees it ('' if unknown), and whether they're the host or a co-host. */
  by: string
  role: 'owner' | 'cohost'
  at: number
  /** When the member pressed "Got it". */
  readAt?: number
  /** Set when the note explains a host change to the member's answers: that change's id and what changed. */
  change?: { id: string; summary: string }
}

/** After the roster is final, everyone rates how it went (1–5 stars) and can write a comment. */
export const FEEDBACK_QUESTIONS = [
  { id: 'vsUsual', group: 'roster', text: 'How satisfied are you with arranging duty through Wayneday, compared with the usual way?' },
  { id: 'fair', group: 'roster', text: 'How fair was your share of shifts?' },
  { id: 'overall', group: 'roster', text: 'Overall, how happy are you with the final roster?' },
  { id: 'easy', group: 'roster', text: 'How easy was Wayneday to use?' },
  // How the host and co-hosts did.
  { id: 'hostOrganised', group: 'host', text: 'How well did the host and co-hosts organise the roster?' },
  { id: 'hostResponsive', group: 'host', text: 'How quickly and clearly did they answer questions, concerns and swap requests?' },
  { id: 'hostFair', group: 'host', text: 'How fair and open were their decisions?' },
] as const

export interface Feedback {
  /** '' when a host is shown an anonymous answer. */
  memberId: string
  /** Question id -> 1–5 stars; a skipped question is missing. */
  ratings: Record<string, number>
  text: string
  /** A comment for the host and co-hosts on how they did. */
  hostText?: string
  /** Hosts see it without the name. */
  anonymous?: boolean
  at: number
}

/**
 * A shift someone announced on the trade board, for everyone to see: one they want to trade out ('out', a shift they
 * hold) or one they'd like ('in', a shift someone else holds). It's done by itself once the shift has changed hands.
 */
export interface TradePost {
  id: string
  memberId: string
  kind: 'out' | 'in'
  date: string
  shiftId: string
  /** The place, for a shift they hold. */
  requirementId?: string
  /** A short public line ("any weekend instead"). */
  text?: string
  createdAt: number
  /** Taken down by them or a host. */
  closedAt?: number
}

/** At least `min` shifts per student of this kind: at a place (`jobId`), at a shift time (`shiftId`), or both. */
export interface MinShifts {
  jobId?: string
  shiftId?: string
  min: number
}

/** What the API returns to every participant (no secrets). */
export interface PublicSession {
  code: string
  createdAt: number
  version: number
  config: SessionConfig
  /** Member ids that have been claimed by someone logging in. */
  claimed: string[]
  responses: Record<string, MemberResponse>
  schedule: Schedule | null
  concerns: Concern[]
  swaps: SwapRequest[]
  /** Trades Wayneday suggested from everyone's answers (premade roster). */
  trades?: TradeProposal[]
  /** The trade board (premade roster): shifts people announced they want to trade out or in. */
  posts?: TradePost[]
  joinRequests: JoinRequest[]
  changes: AnswerChange[]
  /** Host notes this viewer may see: all of them for hosts, their own for a member. */
  notes: HostNote[]
  /** Feedback this viewer may see: everyone's for hosts (anonymous ones without a name), their own for a member. */
  feedback: Feedback[]
  /** The hosts' unpublished arrangement (a practice run or preview), kept for next time. Only sent to hosts. */
  draft?: Draft | null
  /** Arrangements the hosts saved to look at again later (newest last). Only sent to hosts. */
  saved?: SavedArrangement[]
}

export interface SavedArrangement extends Draft {
  id: string
  name: string
}

export interface Draft {
  roster: Roster
  source: Schedule['source']
  /** Which arrangement it is, as shown to the host: "Option 3", a saved arrangement's name, "AI reply"… */
  name?: string
  /** The arranger's notes about it (e.g. presentations short on some days). */
  notes: string[]
  savedAt: number
}

export const DEFAULT_RESPONSE: MemberResponse = {
  preference: 'distributed',
  minInterval: 2,
  unavailable: [],
  locks: [],
  note: '',
  updatedAt: 0,
}

export const DEFAULT_STUDENTS: StudentSettings = { shiftIds: [], maxPerShift: 1, shiftsPerStudent: 4 }

/** Fill fields added after a session was created. */
export function normalizeSession(s: PublicSession): PublicSession {
  return {
    ...s,
    config: {
      ...s.config,
      rosterMode: s.config.rosterMode ?? 'hospital',
      duty: s.config.duty ?? [],
      presentationOverrides: s.config.presentationOverrides ?? [],
      overrides: s.config.overrides ?? [],
      students: { ...DEFAULT_STUDENTS, ...s.config.students },
      presentations: s.config.presentations ?? [],
    },
    schedule: s.schedule ? { ...s.schedule, students: s.schedule.students ?? [], presenters: s.schedule.presenters ?? [] } : null,
    swaps: s.swaps ?? [],
    trades: s.trades ?? [],
    posts: s.posts ?? [],
    joinRequests: s.joinRequests ?? [],
    changes: s.changes ?? [],
    notes: s.notes ?? [],
    feedback: s.feedback ?? [],
  }
}

/** A colour (hue, 0–360) for each person, spread around the wheel in roster order so neighbours differ. */
export function personHue(config: Pick<SessionConfig, 'members'>, id: string): number | null {
  const i = config.members.findIndex((m) => m.id === id)
  return i < 0 ? null : Math.round((i * 137.508) % 360)
}
