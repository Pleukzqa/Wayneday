// Changing a roster someone else made (the school's) as little as possible.
//
// The places stay exactly as the school set them; only who is in them changes, by trades: two students swap shifts,
// or three pass them round. What a trade is worth is weighed by the host's order of what matters (requests, fewest
// trades, fairness, the exam week) and, inside "requests", by each person's own order (their days off, exams,
// keeping their own shifts, spacing, their own share of points).

import { examClash, examNear, examPoints, shiftPoints, shiftRuns, shiftSpan } from './calendar.ts'
import { addDays, dayDiff, shortDate, weekday } from './dates.ts'
import { t } from './i18n.ts'
import { busyOnShift, placeKey, studentResponse } from './students.ts'
import { personalMultipliers, raised } from './priorities.ts'
import {
  CANT,
  cantWork,
  coversJob,
  markOn,
  dutyOf,
  fullOrder,
  HOST_PRIORITIES,
  lockKey,
  PERSONAL_PRIORITIES,
  type HostPriority,
  type MemberResponse,
  type PersonalPriority,
  type SessionConfig,
  type StudentAssignment,
} from './types.ts'

/** Weight of each place in the host's order (most important first) and in a person's own order. */
export const HOST_WEIGHTS = [8, 4, 2, 1]
/** How much each personal wish counts before a person's own order scales it (see personalMultipliers). */
export const PERSONAL_BASE: Record<PersonalPriority, number> = {
  days: 2,
  exams: 1.5,
  spacing: 0.75,
  pattern: 0.5,
  companions: 1,
  doctors: 0.5,
}

/** Cost units: a day asked off by level (✕ is never added, only cleared), one trade, one changed shift… */
const DAY_COST = [0, 1, 3, 8]
const UNAVAILABLE_COST = 100
/** A shift someone wants to trade in, when they get it (counted like a ! request the other way round). */
const WANT_GAIN = 1.5
/** How much "cram my shifts together" counts: they chose it, so it counts without moving it up their order. */
const CRAM_WEIGHT = 2
const TRADE_COST = 1.5
/** A shift on a day of the week someone would rather not work: half a ! (a light wish, not a request to trade). */
const WEEKDAY_COST = 0.5
/** How much a trade that matches what people asked for counts on top (they want out what the other wants in). */
const MATCH_BONUS = { full: 3, partial: 1, none: 0, unknown: 0 }
const THREE_WAY_COST = 2.5
const KEEP_COST = 0.5
const SPACING_COST = 1
const PATTERN_COST = 0.5
const REPEAT_COST = 1

const FAIR_COST = 0.5
const HEAVY_COST = 1
const EXAM_LOAD_COST = 0.25

/** A shift's kind for like-for-like trades: its place, and whether it's daytime on a weekday or out of hours. */
export function shiftKind(config: SessionConfig, x: { date: string; shiftId: string; requirementId?: string }): string {
  const shift = config.shifts.find((s) => s.id === x.shiftId)
  const job = shift?.requirements.find((r) => r.id === x.requirementId)?.jobId ?? ''
  const wd = weekday(x.date)
  const out = wd === 0 || wd === 6 || config.holidays.includes(x.date) || !shift || shift.start >= '16:00' || shift.start < '06:00'
  return `${job}|${out ? 'out' : 'day'}`
}

/** A shift near an exam counts as heavy: within a day before it, or the evening after. */
export const isHeavy = (config: SessionConfig, shiftId: string, date: string) => (examNear(config, shiftId, date)?.share ?? 0) >= 0.5

export interface AdjustSettings {
  /** Trades only between shifts of the same kind (place, daytime / out of hours), so everyone's counts stay as set. */
  likeForLike: boolean
  /** First date that may change (earlier ones stay). */
  from?: string
  /** Most trades to try. */
  most?: number
}

/** One trade: each student in `moves` gives up `from` and takes `to` (two students swap; three pass round). */
export interface Trade {
  moves: { memberId: string; from: StudentAssignment; to: StudentAssignment }[]
}

export interface AdjustOption {
  /** What this option gets you, e.g. "Every ✕ and !!! met". */
  label: string
  students: StudentAssignment[]
  trades: Trade[]
  /** What's still unmet after it: days asked off by level (0 = ✕), heavy exam shifts apart, points apart. */
  left: AdjustStats
}

export interface AdjustStats {
  /** Shifts on days asked off, by level: [✕, !, !!, !!!]. */
  days: [number, number, number, number]
  /** Most minus fewest heavy shifts (right before or after an exam) between students. */
  heavyApart: number
  /** Most minus fewest points. */
  pointsApart: number
  /** Shifts that clash with an exam (only the school can move them: nobody may take them). */
  examClashes: number
}

interface Cell {
  i: number
  date: string
  shiftId: string
  requirementId?: string
  jobId?: string
  day: number
  startMin: number
  endMin: number
  pts: number
  examPts: number
  heavy: boolean
  kind: string
  /** Residents and staff on duty then. */
  workers: string[]
  /** Date and shift slot: students in the same room are on duty together. */
  room: string
  tradable: boolean
  /** In a trade waiting for approval. */
  pending?: boolean
}

/** Rank weights from an order: the first gets the first weight, and so on. */
function weightsOf<T extends string>(order: T[], weights: number[]): Record<T, number> {
  return Object.fromEntries(order.map((x, i) => [x, weights[i] ?? weights[weights.length - 1]])) as Record<T, number>
}

export function hostWeights(config: SessionConfig): Record<HostPriority, number> {
  return weightsOf(fullOrder(config.priorities, HOST_PRIORITIES), HOST_WEIGHTS)
}

/** Wishes that only count for someone who moved them up: the school's roster isn't changed for them otherwise. */
const OPT_IN: PersonalPriority[] = ['pattern', 'doctors']

/**
 * How much each wish counts for one person: its base weight × how far up or down their own order put it (the
 * opt-in ones only by how far they moved them up; different companions not at all).
 */
export function personalWeights(config: SessionConfig, r: MemberResponse | undefined): Record<PersonalPriority, number> {
  const mul = personalMultipliers(config, r)
  const w = Object.fromEntries(PERSONAL_PRIORITIES.map((p) => [p, PERSONAL_BASE[p] * (OPT_IN.includes(p) ? raised(mul[p]) : mul[p])])) as Record<PersonalPriority, number>
  // Different companions each shift is never a reason to swap: it would only mean more swaps.
  w.companions = 0
  return w
}

/** How well a trade fits what the people in it asked for (see tradeModel's matchOf). */
export type Match = 'full' | 'partial' | 'none' | 'unknown'
export const MATCH_ORDER: Record<Match, number> = { full: 0, partial: 1, none: 2, unknown: 3 }

/** A person's own wishes on the shifts they'd hold, before weighing: what `personCost` adds up. */
export interface WishParts {
  /** ✕ shifts × UNAVAILABLE_COST (a rule, counted in full). */
  hard: number
  /** Marked shifts by level (DAY_COST), ✕ included. */
  days: number
  /** Shifts they asked to trade in that they hold (not the school's). */
  wanted: number
  exams: number
  /** Shifts that aren't the school's, not wanted or offered. */
  keep: number
  spacing: number
  pattern: number
  doctors: number
  /** Shifts on days of the week they'd rather not work. */
  weekdays: number
  /** Below a host's minimum of a kind of shift (config.minShifts): UNAVAILABLE_COST per shift short, a rule. */
  short: number
}

/**
 * Everything trading on a roster needs: the student places as they stand (cells, who holds each), what each person
 * asked for and how much it counts, and who may take which shift. Used to find the fewest trades (adjustRoster) and
 * the trades for one shift (findTradesFor).
 */
export function tradeModel(
  config: SessionConfig,
  responses: Record<string, MemberResponse>,
  students: StudentAssignment[],
  settings: { likeForLike: boolean; from?: string; pinned?: string[]; pending?: string[] },
) {
  const studs = config.members.filter((m) => m.type === 'student')
  const pIndex = new Map(studs.map((m, i) => [m.id, i]))
  const baseline = config.baseline?.students ?? students
  const from = settings.from ?? ''
  const pinned = new Set(settings.pinned ?? [])
  // Shifts in trades waiting for approval: they can't go into another trade meanwhile.
  const pending = new Set(settings.pending ?? [])
  const resp = studs.map((m) => studentResponse(config, responses, m.id))
  const own = studs.map((m) => {
    const w = personalWeights(config, responses[m.id])
    const mul = personalMultipliers(config, responses[m.id])
    // Grouped (e.g. two shifts back to back) or spread out: they asked for it, so it counts.
    if (responses[m.id]?.preference === 'dense') w.pattern = CRAM_WEIGHT * mul.pattern
    else if (responses[m.id]?.spread) {
      w.pattern = CRAM_WEIGHT * mul.pattern
      w.spacing *= 2
    }
    return w
  })
  const duty = dutyOf(config)
  const period = dayDiff(config.startDate, config.endDate) + 1

  // The cells: every student place as it stands; only their owners change.
  const cells: Cell[] = students.map((x, i) => {
    const shift = config.shifts.find((s) => s.id === x.shiftId)
    const span = shift ? shiftSpan(shift) : { start: 0, end: 0 }
    const day = dayDiff(config.startDate, x.date)
    const clash = Boolean(examClash(config, x.shiftId, x.date))
    return {
      i,
      date: x.date,
      shiftId: x.shiftId,
      requirementId: x.requirementId,
      jobId: shift?.requirements.find((r) => r.id === x.requirementId)?.jobId,
      day,
      startMin: day * 1440 + span.start,
      endMin: day * 1440 + span.end,
      pts: shiftPoints(config, x.shiftId, x.date),
      examPts: examPoints(config, x.shiftId, x.date),
      heavy: isHeavy(config, x.shiftId, x.date),
      kind: shiftKind(config, x),
      workers: duty.filter((a) => a.date === x.date && a.shiftId === x.shiftId).map((a) => a.memberId),
      room: `${x.date}|${x.shiftId}`,
      tradable: Boolean(shift) && !clash && x.date >= from && !pinned.has(lockKey.student(x)) && !pending.has(lockKey.student(x)) && shiftRuns(config, shift!, x.date),
      pending: pending.has(lockKey.student(x)),
    }
  })
  const owner = students.map((x) => pIndex.get(x.memberId) ?? -1)
  // What each person had in the school's roster, by place.
  const basePlaces = studs.map(() => new Map<string, number>())
  for (const x of baseline) {
    const p = pIndex.get(x.memberId)
    if (p === undefined) continue
    basePlaces[p].set(placeKey(x), (basePlaces[p].get(placeKey(x)) ?? 0) + 1)
  }
  const offer = resp.map((r) => new Set(r.offer ?? []))
  // Shifts to trade in: picked as such, or 🔒 on a shift they don't hold (on the grid 🔒 means "put me on it").
  const holds = studs.map((m) => new Set(baseline.filter((x) => x.memberId === m.id).map((x) => `${x.date}|${x.shiftId}`)))
  const wants = resp.map((r, p) => new Set([...(r.wants ?? []), ...r.locks.filter((l) => !holds[p].has(`${l.date}|${l.shiftId}`))].map((x) => `${x.date}|${x.shiftId}`)))
  /** A person's mark on a cell: -1 = ✕ can't, else how much they asked to avoid it (0 = not at all). */
  const levelOf = (p: number, ci: number) => {
    const lvl = markOn(resp[p], cells[ci].date, cells[ci].shiftId)
    return lvl === CANT ? -1 : lvl
  }
  const locked = resp.map((r) => new Set(r.locks.map((l) => `${l.date}|${l.shiftId}`)))
  const avoidDays = studs.map((m) => new Set(responses[m.id]?.avoidDays ?? []))
  const answered = studs.map((m) => Boolean(responses[m.id]))
  // The hosts' minimums of a kind of shift (e.g. at least 1 ER-Trauma): which cells count for each.
  const minRules = (config.minShifts ?? []).filter((r) => r.min > 0)
  const countsIn = minRules.map((r) => cells.map((c) => (!r.jobId || c.jobId === r.jobId) && (!r.shiftId || c.shiftId === r.shiftId)))
  /** A rule person p would go below (or further below) giving `give` for `to`, else -1. */
  const breaksMin = (list: number[], to: number, give: number) =>
    minRules.findIndex((r, k) => {
      if (!countsIn[k][give] || countsIn[k][to]) return false
      return list.filter((ci) => countsIn[k][ci]).length - 1 < r.min
    })

  /** The cells each person holds, for an owner per cell. */
  const mine = (own: number[]) => {
    const out: number[][] = studs.map(() => [])
    own.forEach((p, ci) => p >= 0 && out[p].push(ci))
    return out
  }

  /**
   * One person's wishes on the cells they'd hold: their days off, exams, spacing, pattern and the residents/staff
   * they meet, and every shift of theirs that isn't the school's.
   */
  const parts = (p: number, list: number[]): WishParts => {
    let days = 0
    let wanted = 0
    let exams = 0
    let keep = 0
    let doctors = 0
    let hard = 0
    let weekdays = 0
    const seen = new Set<string>()
    const left = new Map(basePlaces[p])
    for (const ci of list) {
      const c = cells[ci]
      const lv = levelOf(p, ci)
      days += lv < 0 ? UNAVAILABLE_COST : DAY_COST[lv]
      if (lv < 0) hard += UNAVAILABLE_COST
      exams += c.examPts
      if (avoidDays[p].has(weekday(c.date))) weekdays++
      for (const d of c.workers) {
        if (seen.has(d)) doctors++
        seen.add(d)
      }
      const k = placeKey(c)
      const n = left.get(k) ?? 0
      if (n > 0) left.set(k, n - 1)
      else if (wants[p].has(`${c.date}|${c.shiftId}`)) wanted++
      else if (!offer[p].has(c.date)) keep += KEEP_COST
    }
    let short = 0
    minRules.forEach((r, k) => {
      short += Math.max(0, r.min - list.filter((ci) => countsIn[k][ci]).length) * UNAVAILABLE_COST
    })
    const ds = list.map((ci) => cells[ci].day).sort((a, b) => a - b)
    let spacing = 0
    // Shifts on the same or the next day: hard going, unless they asked for grouped shifts.
    if (resp[p].preference !== 'dense') for (let i = 1; i < ds.length; i++) if (ds[i] - ds[i - 1] <= 1) spacing += SPACING_COST
    for (let i = 2; i < ds.length; i++) if (ds[i] - ds[i - 1] === 2 && ds[i - 1] - ds[i - 2] === 2) spacing += SPACING_COST / 2
    // Spread out: no gap much longer than an even spread; grouped: shifts in pairs at their shortest gap.
    let pattern = 0
    if (ds.length > 1) {
      const gaps = ds.slice(1).map((d, i) => d - ds[i])
      if (resp[p].preference === 'dense') pattern = ds.filter((_, i) => gaps[i - 1] !== resp[p].minInterval && gaps[i] !== resp[p].minInterval).length * PATTERN_COST
      else pattern = gaps.filter((g) => g > (2 * period) / ds.length).length * PATTERN_COST
    }
    return { hard, days, wanted, exams, keep, spacing, pattern, doctors, weekdays, short }
  }
  /** What a person's wishes cost, weighed by their own order (✕ is a rule: it counts in full whatever their order). */
  const weigh = (p: number, x: WishParts, withKeep = true) => {
    const w = own[p]
    return (
      x.hard +
      x.short +
      w.days * (x.days - x.hard - WANT_GAIN * x.wanted + WEEKDAY_COST * x.weekdays) +
      w.exams * x.exams +
      (withKeep ? x.keep : 0) +
      w.spacing * x.spacing +
      w.pattern * x.pattern +
      w.doctors * x.doctors * REPEAT_COST
    )
  }
  const personCost = (p: number, list: number[]) => weigh(p, parts(p, list))

  // Whether each person may ever hold each cell (their ✕ days, places and busy times), worked out once.
  const mayHold = studs.map((m, p) => cells.map((c) => !cantWork(resp[p], c.date, c.shiftId) && coversJob(m, c.jobId, c.date) && !busyOnShift(config, m, c.shiftId, c.date)))
  /** May person p take cell `to`, giving up cell `give` (and holding `list` otherwise)? */
  const canTake = (p: number, to: number, give: number, list: number[]) => {
    const c = cells[to]
    if (!mayHold[p][to]) return false
    const g = cells[give]
    if (locked[p].has(`${g.date}|${g.shiftId}`) && !(g.date === c.date && g.shiftId === c.shiftId)) return false
    if (settings.likeForLike && g.kind !== c.kind) return false
    if (breaksMin(list, to, give) >= 0) return false
    const gap = resp[p].minInterval
    for (const ci of list) {
      if (ci === give) continue
      const o = cells[ci]
      if (o.startMin < c.endMin && c.startMin < o.endMin) return false
      if (Math.abs(o.day - c.day) < gap) return false
    }
    return true
  }
  const nameOf = (p: number) => studs[p].name
  const shiftLabel = (ci: number) => `${shortDate(cells[ci].date)} ${config.shifts.find((s) => s.id === cells[ci].shiftId)?.name ?? ''}`.trim()
  /**
   * Why person p can't take cell `to` for `give` (the same checks as canTake, in words), or null when they can. Not
   * `strict`: only what makes it impossible (✕, places, busy times, overlaps, the host's like-for-like), not their 🔒
   * or the gap they asked for (someone can still be asked for a trade against those).
   */
  const whyNot = (p: number, to: number, give: number, list: number[], strict = true): string | null => {
    const c = cells[to]
    const m = studs[p]
    const name = nameOf(p)
    if (cantWork(resp[p], c.date, c.shiftId)) return t('{name} can’t work {shift} (✕)', { name, shift: shiftLabel(to) })
    if (!coversJob(m, c.jobId, c.date)) return t('{name} doesn’t work at {place}', { name, place: config.jobs.find((j) => j.id === c.jobId)?.name ?? '' })
    const busy = busyOnShift(config, m, c.shiftId, c.date)
    if (busy) return t('{name} has {what} then', { name, what: busy.label || t('class') })
    const g = cells[give]
    if (strict && locked[p].has(`${g.date}|${g.shiftId}`) && !(g.date === c.date && g.shiftId === c.shiftId)) return t('{name} wants to keep {shift} 🔒', { name, shift: shiftLabel(give) })
    if (settings.likeForLike && g.kind !== c.kind) return t('Different kinds of shift: the host allows only like-for-like trades (same place, daytime or out of hours)')
    const k = breaksMin(list, to, give)
    if (k >= 0) {
      const r = minRules[k]
      const kind = [r.jobId ? config.jobs.find((j) => j.id === r.jobId)?.name : '', r.shiftId ? config.shifts.find((s) => s.id === r.shiftId)?.name : ''].filter(Boolean).join(' ')
      return t('{name} must keep at least {min} {kind} shift(s)', { name, min: r.min, kind })
    }
    const gap = resp[p].minInterval
    for (const ci of list) {
      if (ci === give) continue
      const o = cells[ci]
      if (o.startMin < c.endMin && c.startMin < o.endMin) return t('It overlaps {name}’s {shift}', { name, shift: shiftLabel(ci) })
      if (strict && Math.abs(o.day - c.day) < gap) return t('Too close to {name}’s {shift}', { name, shift: shiftLabel(ci) })
    }
    return null
  }
  /** Why a cell can't change hands at all, or null. */
  const fixedWhy = (ci: number): string | null => {
    const c = cells[ci]
    if (c.tradable) return null
    const e = examClash(config, c.shiftId, c.date)
    if (e) return t('It clashes with {exam}: only the school can move it', { exam: e.name })
    if (c.pending) return `⏳ ${t('You approved a trade with this shift that’s waiting for the others: take that approval back first')}`
    if (c.date < from) return t('It’s too soon to trade')
    return t('A host has locked it 📌')
  }
  const asAssignment = (ci: number, p: number): StudentAssignment => {
    const c = cells[ci]
    return { date: c.date, shiftId: c.shiftId, ...(c.requirementId !== undefined ? { requirementId: c.requirementId } : {}), memberId: studs[p].id }
  }
  /**
   * How well a cycle of cells (the owner of each takes the next) matches what people asked for: full when every shift
   * goes from someone who wants it out to someone who wants it in; partial when at least one does, or everyone in it
   * gets something they asked for; unknown when someone in it hasn't answered.
   */
  const matchOf = (cycle: number[]): Match => {
    const owners = cycle.map((ci) => owner[ci])
    if (owners.some((p) => p < 0 || !answered[p])) return 'unknown'
    // Shift cycle[k] goes from owners[k] to owners[k-1] (who takes the next cell).
    const dirs = cycle.map((ci, k) => {
      const giver = owners[k]
      const taker = owners[(k - 1 + cycle.length) % cycle.length]
      return { out: levelOf(giver, ci) !== 0, in: wants[taker].has(`${cells[ci].date}|${cells[ci].shiftId}`) }
    })
    if (dirs.every((d) => d.out && d.in)) return 'full'
    if (dirs.some((d) => d.out && d.in)) return 'partial'
    // Everyone gains: what they give is marked, or what they take is wanted.
    const gains = owners.every((_, k) => dirs[k].out || dirs[(k + 1) % cycle.length].in)
    return gains ? 'partial' : 'none'
  }
  return { studs, pIndex, resp, own, cells, owner, mine, levelOf, wants, locked, parts, weigh, personCost, canTake, whyNot, fixedWhy, asAssignment, period, matchOf }
}

/**
 * Ways to change `start` (by default the school's roster) with as few trades as possible: the first that meets every
 * ✕ and !!! it can, then also every !!, then the best overall. Places never change, only who is in them.
 */
export function adjustRoster(
  config: SessionConfig,
  responses: Record<string, MemberResponse>,
  start: { students: StudentAssignment[]; pinned?: string[] },
  settings: AdjustSettings,
): AdjustOption[] {
  const model = tradeModel(config, responses, start.students, { likeForLike: settings.likeForLike, from: settings.from, pinned: start.pinned })
  const { studs, cells, owner, levelOf, personCost, canTake, asAssignment } = model
  const P = studs.length
  const host = hostWeights(config)
  const mine = () => model.mine(owner)
  let held = mine()

  const totals = (lists: number[][]) => {
    const pts = lists.map((l) => l.reduce((n, ci) => n + cells[ci].pts, 0))
    const heavy = lists.map((l) => l.filter((ci) => cells[ci].heavy).length)
    const examLoad = lists.map((l) => l.reduce((n, ci) => n + cells[ci].examPts, 0))
    return { pts, heavy, examLoad }
  }
  const variance = (xs: number[]) => {
    const m = xs.reduce((a, b) => a + b, 0) / (xs.length || 1)
    return xs.reduce((n, x) => n + (x - m) ** 2, 0)
  }

  const globalCost = (v: { pts: number[]; heavy: number[]; examLoad: number[] }) =>
    host.fair * FAIR_COST * variance(v.pts) + host.examWeek * (HEAVY_COST * variance(v.heavy) + EXAM_LOAD_COST * variance(v.examLoad))
  let personal = held.map((l, p) => personCost(p, l))
  let vectors = totals(held)
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
  /** Everything weighed together (trades are counted as they're made). */
  const costNow = () => host.requests * sum(personal) + globalCost(vectors)

  const states: { trades: Trade[]; owner: number[] }[] = [{ trades: [], owner: [...owner] }]
  const trades: Trade[] = []
  let current = costNow()
  const most = settings.most ?? 60
  // A shift that has changed hands once stays put: each trade then reads as itself (a matched swap stays a swap of its
  // own, not one link of a longer chain), and nobody has to pass a shift on twice.
  let tradable = cells.filter((c) => c.tradable).map((c) => c.i)
  const settle = (cycle: number[]) => {
    tradable = tradable.filter((ci) => !cycle.includes(ci))
  }

  const apply = (cycle: number[]) => {
    // cycle = cells [c0, c1, (c2)]: the owner of each takes the next cell; the last owner takes the first.
    const owners = cycle.map((ci) => owner[ci])
    const moves = cycle.map((ci, k) => {
      const next = cycle[(k + 1) % cycle.length]
      return { memberId: studs[owners[k]].id, from: asAssignment(ci, owners[k]), to: asAssignment(next, owners[k]) }
    })
    cycle.forEach((ci, k) => {
      owner[ci] = owners[(k - 1 + cycle.length) % cycle.length]
    })
    held = mine()
    trades.push({ moves })
  }
  /** The cost after moving owners round a cycle, without making the move: only the people in it are worked out again. */
  const costAfter = (cycle: number[]) => {
    const owners = cycle.map((ci) => owner[ci])
    const lists = new Map<number, number[]>()
    for (const p of owners) lists.set(p, held[p].filter((ci) => !cycle.includes(ci)))
    cycle.forEach((ci, k) => lists.get(owners[(k - 1 + cycle.length) % cycle.length])!.push(ci))
    let req = sum(personal)
    const v = { pts: [...vectors.pts], heavy: [...vectors.heavy], examLoad: [...vectors.examLoad] }
    for (const [p, l] of lists) {
      req += personCost(p, l) - personal[p]
      v.pts[p] = l.reduce((n, ci) => n + cells[ci].pts, 0)
      v.heavy[p] = l.filter((ci) => cells[ci].heavy).length
      v.examLoad[p] = l.reduce((n, ci) => n + cells[ci].examPts, 0)
    }
    return host.requests * req + globalCost(v)
  }

  for (let n = 0; n < most; n++) {
    let best: { cycle: number[]; gain: number; full: boolean } | null = null
    // Two students swap; a full match (each gives what they want out, which the other wants in) beats any other.
    for (let x = 0; x < tradable.length; x++) {
      const a = tradable[x]
      const pa = owner[a]
      if (pa < 0) continue
      for (let y = x + 1; y < tradable.length; y++) {
        const b = tradable[y]
        const pb = owner[b]
        if (pb < 0 || pb === pa) continue
        if (cells[a].date === cells[b].date && cells[a].shiftId === cells[b].shiftId && cells[a].requirementId === cells[b].requirementId) continue
        if (!canTake(pa, b, a, held[pa]) || !canTake(pb, a, b, held[pb])) continue
        const match = model.matchOf([a, b])
        const full = match === 'full'
        const gain = current - costAfter([a, b]) - host.trades * TRADE_COST + host.requests * MATCH_BONUS[match]
        if (gain > 1e-9 && (!best || (full && !best.full) || (full === best.full && gain > best.gain))) best = { cycle: [a, b], gain, full }
      }
    }
    // Nobody can swap usefully: three students passing shifts round, starting from a shift on a day asked off.
    if (!best) {
      const bad = tradable.filter((ci) => owner[ci] >= 0 && levelOf(owner[ci], ci) !== 0)
      for (const a of bad) {
        const pa = owner[a]
        for (const b of tradable) {
          const pb = owner[b]
          if (pb < 0 || pb === pa || !canTake(pa, b, a, held[pa])) continue
          for (const c of tradable) {
            const pc = owner[c]
            if (pc < 0 || pc === pa || pc === pb) continue
            // a's owner takes b, b's takes c, c's takes a.
            if (!canTake(pb, c, b, held[pb]) || !canTake(pc, a, c, held[pc])) continue
            const gain = current - costAfter([a, b, c]) - host.trades * THREE_WAY_COST + host.requests * MATCH_BONUS[model.matchOf([a, b, c])]
            if (gain > 1e-9 && (!best || gain > best.gain)) best = { cycle: [a, b, c], gain, full: false }
          }
        }
      }
    }
    if (!best) break
    apply(best.cycle)
    settle(best.cycle)
    personal = held.map((l, p) => personCost(p, l))
    vectors = totals(held)
    current = costNow()
    states.push({ trades: [...trades], owner: [...owner] })
  }

  const stats = (own: number[]): AdjustStats => {
    const lists: number[][] = studs.map(() => [])
    own.forEach((p, ci) => p >= 0 && lists[p].push(ci))
    const days: [number, number, number, number] = [0, 0, 0, 0]
    own.forEach((p, ci) => {
      if (p < 0) return
      const lv = levelOf(p, ci)
      if (lv < 0) days[0]++
      else if (lv > 0) days[lv as 1 | 2 | 3]++
    })
    const { pts, heavy } = totals(lists)
    return {
      days,
      heavyApart: P ? Math.max(...heavy) - Math.min(...heavy) : 0,
      pointsApart: P ? Math.round((Math.max(...pts) - Math.min(...pts)) * 100) / 100 : 0,
      examClashes: cells.filter((c) => examClash(config, c.shiftId, c.date) && own[c.i] >= 0).length,
    }
  }
  const optionOf = (s: (typeof states)[number], label: string): AdjustOption => ({
    label,
    students: s.owner.map((p, ci) => (p >= 0 ? asAssignment(ci, p) : start.students[ci])),
    trades: s.trades,
    left: stats(s.owner),
  })
  // Checkpoints along the way: the first state where ✕ and !!! are as met as they'll get, then !!, then the end.
  const all = states.map((s) => ({ s, st: stats(s.owner) }))
  const last = all[all.length - 1]
  const firstWhere = (ok: (st: AdjustStats) => boolean) => all.find((x) => ok(x.st)) ?? last
  const urgent = firstWhere((st) => st.days[0] <= last.st.days[0] && st.days[3] <= last.st.days[3])
  const important = firstWhere((st) => st.days[0] <= last.st.days[0] && st.days[3] <= last.st.days[3] && st.days[2] <= last.st.days[2])
  const out: AdjustOption[] = []
  const add = (x: (typeof all)[number], label: string) => {
    if (out.some((o) => o.trades.length === x.s.trades.length)) return
    out.push(optionOf(x.s, label))
  }
  if (urgent.s.trades.length) add(urgent, t('Fewest trades: every ✕ and !!! that can be met'))
  if (important.s.trades.length) add(important, t('Also every !! that can be met'))
  if (last.s.trades.length) add(last, t('Best overall, by your order of what matters'))
  return out
}

/** How a trade sits with one person in it, from their own answers. */
export interface TradeFit {
  memberId: string
  /** good: it gives them something they asked for; ok: nothing in their answers against it; against: it goes against them. */
  fit: 'good' | 'ok' | 'against'
  /** In words: "frees their !! shift", "they marked it !", "the day after another of their shifts"… */
  reasons: string[]
}

/** One trade Wayneday suggests for a shift: the moves (2 people swapping, or 3 passing round) and how each person sees it. */
export interface TradeIdea {
  moves: Trade['moves']
  fits: TradeFit[]
  /** How well it matches what they asked for: full / partial / none / unknown (someone hasn't answered). */
  match: Match
  /** Lower is better: what it costs everyone in it, by their own answers. */
  score: number
}

export interface TradeSearch {
  /** Why the shift can't be traded at all (an exam clash, a host's 📌, too soon), else undefined. */
  stuck?: string
  /** The best trades, those that suit everyone first. */
  ideas: TradeIdea[]
  /** With a shift asked for: each person on it, and whether a straight swap with them works (and why not). */
  asked?: { memberId: string; why?: string; idea?: TradeIdea }[]
}

/**
 * Trades for one shift someone wants to give up, on the roster as it stands: straight swaps that suit the other
 * person, or three-way trades when no swap does. With `want` (a date and shift they'd like instead), only trades that
 * get them that shift: a swap with someone on it if it suits them, else a three-way one.
 */
export function findTradesFor(
  config: SessionConfig,
  responses: Record<string, MemberResponse>,
  students: StudentAssignment[],
  memberId: string,
  give: StudentAssignment,
  want?: { date: string; shiftId: string; requirementId?: string },
  opts: { from?: string; pinned?: string[]; pending?: string[]; most?: number; model?: ReturnType<typeof tradeModel>; withMember?: string } = {},
): TradeSearch {
  const model = opts.model ?? tradeModel(config, responses, students, { likeForLike: !config.anyKind, from: opts.from, pinned: opts.pinned, pending: opts.pending })
  const { studs, cells, owner, levelOf, wants, parts, weigh, canTake, whyNot, fixedWhy, asAssignment, resp } = model
  const most = opts.most ?? 6
  const me = model.pIndex.get(memberId)
  const a = cells.findIndex((c, i) => owner[i] === me && placeKey(c) === placeKey(give))
  if (me === undefined || a < 0) return { stuck: t('That shift isn’t yours any more'), ideas: [] }
  const stuck = fixedWhy(a)
  if (stuck) return { stuck, ideas: [] }
  const held = model.mine(owner)
  const mark = (lv: number) => (lv < 0 ? '✕' : '!'.repeat(lv))

  /** How a person sees giving `gave` and taking `took`. */
  const fitOf = (p: number, gave: number, took: number, asker = false): { fit: TradeFit; cost: number } => {
    const before = parts(p, held[p])
    const list = [...held[p].filter((ci) => ci !== gave), took]
    const after = parts(p, list)
    const cost = weigh(p, after, false) - weigh(p, before, false)
    const good: string[] = []
    const bad: string[] = []
    const notes: string[] = []
    const lvGive = levelOf(p, gave)
    if (lvGive) good.push(t('frees a {mark} shift', { mark: mark(lvGive) }))
    if (after.short < before.short) good.push(t('brings them up to a minimum the hosts set'))
    const lvTake = levelOf(p, took)
    if (lvTake > 0) bad.push(t('marked {shift} {mark}', { shift: shortDate(cells[took].date), mark: mark(lvTake) }))
    // Asked for by name: things they said that a trade can still go against (they decide).
    if (!asker && model.locked[p].has(`${cells[gave].date}|${cells[gave].shiftId}`)) bad.push(t('they want to keep it 🔒'))
    if (held[p].some((ci) => ci !== gave && Math.abs(cells[ci].day - cells[took].day) < resp[p].minInterval)) bad.push(t('closer to another of their shifts than they asked'))
    if (wants[p].has(`${cells[took].date}|${cells[took].shiftId}`)) good.push(t('a shift they wanted'))
    const shape = model.own[p].spacing * (after.spacing - before.spacing) + model.own[p].pattern * (after.pattern - before.pattern)
    const asked = resp[p].preference === 'dense' || Boolean(responses[studs[p].id]?.spread)
    if (shape < -1e-9 && asked) good.push(resp[p].preference === 'dense' ? t('groups their shifts, as they asked') : t('spreads their shifts out, as they asked'))
    else if (shape > 1e-9 && asked) bad.push(resp[p].preference === 'dense' ? t('breaks up their grouped shifts') : t('less spread out than they asked'))
    else if (after.spacing > before.spacing) notes.push(t('the day before or after another of their shifts'))
    if (after.weekdays > before.weekdays) notes.push(t('a day of the week they’d rather not'))
    else if (after.weekdays < before.weekdays) good.push(t('off a day of the week they’d rather not'))
    if (after.exams - before.exams > 0.4) notes.push(t('closer to an exam'))
    else if (before.exams - after.exams > 0.4) good.push(t('further from an exam'))
    const sameDay = list.some((ci) => ci !== took && cells[ci].date === cells[took].date)
    if (sameDay && shape >= 0) notes.push(t('two shifts in one day'))
    const fit: TradeFit['fit'] = bad.length ? 'against' : good.length && cost < 0 ? 'good' : 'ok'
    return { fit: { memberId: studs[p].id, fit, reasons: [...good, ...bad, ...notes] }, cost }
  }
  /** A cycle of cells: the owner of each takes the next; the last takes the first. */
  const ideaOf = (cycle: number[]): TradeIdea => {
    const owners = cycle.map((ci) => owner[ci])
    const moves = cycle.map((ci, k) => ({ memberId: studs[owners[k]].id, from: asAssignment(ci, owners[k]), to: asAssignment(cycle[(k + 1) % cycle.length], owners[k]) }))
    const each = cycle.map((ci, k) => fitOf(owners[k], ci, cycle[(k + 1) % cycle.length], k === 0))
    const against = each.filter((x, k) => k > 0 && x.fit.fit === 'against').length
    // Others' wishes count a little more than the asker's own; going against someone counts most; three-way costs more.
    const score = each.reduce((n, x, k) => n + (k ? 1.2 : 1) * x.cost, 0) + against * 20 + (cycle.length - 2) * 3
    return { moves, fits: each.map((x) => x.fit), score, match: model.matchOf(cycle) }
  }
  const suits = (x: TradeIdea) => x.fits.slice(1).every((f) => f.fit !== 'against')
  // The very same place (date, shift and place): swapping it does nothing. The same time at another place (e.g.
  // Trauma for NonT, same day and shift) is a trade like any other.
  const sameSpot = (x: number, y: number) => cells[x].date === cells[y].date && cells[x].shiftId === cells[y].shiftId && cells[x].requirementId === cells[y].requirementId
  // Shifts others hold that could change hands (only the chosen person's, when someone is picked).
  const withP = opts.withMember ? model.pIndex.get(opts.withMember) : undefined
  const others = cells.map((_, i) => i).filter((i) => cells[i].tradable && owner[i] >= 0 && owner[i] !== me && !sameSpot(i, a) && (withP === undefined || owner[i] === withP))
  /** Possible at all (their 🔒 and gaps aside): a trade with someone picked by name can go against those. */
  const canAsk = (p: number, to: number, give: number) => !whyNot(p, to, give, held[p], false)
  /** The first (best) idea with each set of people. */
  const onePer = (xs: TradeIdea[]) => {
    const seen = new Set<string>()
    return xs.filter((x) => {
      const k = x.moves.map((m) => m.memberId).join()
      if (seen.has(k)) return false
      seen.add(k)
      return true
    })
  }
  // Trades that suit everyone first, best matched first (they want out what the other wants in), then the cheapest.
  const byScore = (x: TradeIdea, y: TradeIdea) => Number(!suits(x)) - Number(!suits(y)) || MATCH_ORDER[x.match] - MATCH_ORDER[y.match] || x.score - y.score

  /** Three-way trades: I take one of `targets` (from q), q takes c (from r), r takes my shift. */
  const threeWay = (targets: number[], keep: number) => {
    // Who could take my shift, for which of theirs: the same whatever I take.
    const takers = others.filter((c) => canTake(owner[c], a, c, held[owner[c]]))
    const out: TradeIdea[] = []
    for (const b of targets) {
      const q = owner[b]
      if (!canTake(me, b, a, held[me])) continue
      for (const c of takers) {
        const r = owner[c]
        if (r === q || sameSpot(c, b) || !canTake(q, c, b, held[q])) continue
        out.push(ideaOf([a, b, c]))
      }
    }
    return onePer(out.sort(byScore)).slice(0, keep)
  }

  if (want) {
    const targets = others.filter((i) => cells[i].date === want.date && cells[i].shiftId === want.shiftId && (!want.requirementId || cells[i].requirementId === want.requirementId))
    const asked = targets.map((b): NonNullable<TradeSearch['asked']>[number] => {
      const q = owner[b]
      const why = whyNot(me, b, a, held[me]) ?? whyNot(q, a, b, held[q]) ?? undefined
      // Their 🔒 or a gap they asked for: the swap can still be asked for (it shows as going against their answers).
      const possible = canAsk(me, b, a) && canAsk(q, a, b)
      return { memberId: studs[q].id, ...(why ? { why } : {}), ...(!why || possible ? { idea: ideaOf([a, b]) } : {}) }
    })
    // People on it whose shift is already in a trade waiting for approval.
    for (const i of cells.map((_, k) => k)) {
      const c = cells[i]
      if (c.pending && owner[i] >= 0 && owner[i] !== me && c.date === want.date && c.shiftId === want.shiftId) {
        asked.push({ memberId: studs[owner[i]].id, why: `⏳ ${t('Their shift is in a trade waiting for approval')}` })
      }
    }
    const direct = asked.flatMap((x) => (x.idea ? [x.idea] : [])).sort(byScore)
    const ideas = direct.some(suits) ? direct : [...threeWay(targets, 3), ...direct]
    return { ideas: ideas.sort(byScore).slice(0, most), asked }
  }
  // The best swap with each person (more with the same person would only crowd the list). With someone picked: each of
  // their shifts that could be swapped at all, even against their answers (they decide).
  if (withP !== undefined) {
    const direct = others.filter((b) => canAsk(me, b, a) && canAsk(withP, a, b)).map((b) => ideaOf([a, b])).sort(byScore)
    return { ideas: (direct.some(suits) ? direct : [...direct, ...threeWay(others, 3)].sort(byScore)).slice(0, Math.max(most, 8)) }
  }
  const swaps = onePer(others.filter((b) => canTake(me, b, a, held[me]) && canTake(owner[b], a, b, held[owner[b]])).map((b) => ideaOf([a, b])).sort(byScore))
  const good = swaps.filter(suits)
  const ideas = good.length >= 3 ? good.slice(0, most) : onePer([...good, ...threeWay(others, 3), ...swaps.filter((x) => !suits(x))].sort(byScore)).slice(0, most)
  return { ideas }
}

/**
 * Trades that get someone a shift they want, when they haven't said which of theirs to give: each of their shifts that
 * can change hands is tried for it (straight swaps with the people on it, else three-way), best first.
 */
export function findTradesForWant(
  config: SessionConfig,
  responses: Record<string, MemberResponse>,
  students: StudentAssignment[],
  memberId: string,
  want: { date: string; shiftId: string; requirementId?: string },
  opts: { from?: string; pinned?: string[]; pending?: string[]; most?: number; withMember?: string } = {},
): TradeSearch {
  // Not the shift wanted itself; at the same time but another place (Trauma for NonT the same shift), yes.
  const mine = students.filter(
    (x) => x.memberId === memberId && x.date >= (opts.from ?? '') && !(x.date === want.date && x.shiftId === want.shiftId && (!want.requirementId || x.requirementId === want.requirementId)),
  )
  // One model for every shift tried (it doesn't change between them).
  const model = tradeModel(config, responses, students, { likeForLike: !config.anyKind, from: opts.from, pinned: opts.pinned, pending: opts.pending })
  const ideas: TradeIdea[] = []
  const asked = new Map<string, NonNullable<TradeSearch['asked']>[number]>()
  for (const give of mine) {
    const r = findTradesFor(config, responses, students, memberId, give, want, { ...opts, most: 3, model })
    if (r.stuck) continue
    ideas.push(...r.ideas)
    // Why a straight swap with someone on it doesn't work: kept only when no shift of theirs works with them.
    for (const a of r.asked ?? []) if (!asked.has(a.memberId) || (a.idea && !asked.get(a.memberId)!.idea)) asked.set(a.memberId, a)
  }
  const suits = (x: TradeIdea) => x.fits.slice(1).every((f) => f.fit !== 'against')
  ideas.sort((x, y) => Number(!suits(x)) - Number(!suits(y)) || MATCH_ORDER[x.match] - MATCH_ORDER[y.match] || x.score - y.score)
  // One idea per shift given and set of people: the list shows real choices.
  const seen = new Set<string>()
  const best = ideas.filter((x) => {
    const k = `${placeKey(x.moves[0].from)}|${x.moves.map((m) => m.memberId).join()}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
  return { ideas: best.slice(0, opts.most ?? 6), asked: [...asked.values()] }
}

/**
 * How well a trade matches what the people in it asked for: full when every shift goes from someone who wants it out
 * (marked ✕ or !) to someone who wants it in; partial when at least one does, or everyone gets something they asked
 * for; none when it only fits; unknown when someone in it hasn't answered.
 */
export function tradeMatch(config: SessionConfig, responses: Record<string, MemberResponse>, moves: Trade['moves']): Match {
  if (moves.some((m) => !responses[m.memberId])) return 'unknown'
  const key = (x: { date: string; shiftId: string }) => `${x.date}|${x.shiftId}`
  const school = config.baseline?.students ?? []
  const wantsOf = (id: string) => {
    const r = responses[id]!
    const held = new Set(school.filter((x) => x.memberId === id).map(key))
    return new Set([...(r.wants ?? []), ...r.locks.filter((l) => !held.has(key(l)))].map(key))
  }
  const dirs = moves.map((m) => {
    const taker = moves.find((o) => o.memberId !== m.memberId && placeKey(o.to) === placeKey(m.from))
    return { giver: m.memberId, taker: taker?.memberId, out: markOn(responses[m.memberId]!, m.from.date, m.from.shiftId) > 0, in: Boolean(taker && wantsOf(taker.memberId).has(key(m.from))) }
  })
  if (dirs.every((d) => d.out && d.in)) return 'full'
  if (dirs.some((d) => d.out && d.in)) return 'partial'
  const gains = moves.every((m) => dirs.some((d) => (d.giver === m.memberId && d.out) || (d.taker === m.memberId && d.in)))
  return gains ? 'partial' : 'none'
}

/** The match in words, with its mark: 🟢 full, 🟡 partial, ⚪ none, ❔ unknown. */
export function matchLabel(m: Match): string {
  return {
    full: `🟢 ${t('Full match: each gives a shift they want out that the other wants in')}`,
    partial: `🟡 ${t('Partial match: it helps, but not both ways')}`,
    none: `⚪ ${t('No match: nobody minds, nobody asked for it')}`,
    unknown: `❔ ${t('Unknown: someone in it hasn’t answered')}`,
  }[m]
}

/** How a roster differs from another (e.g. the school's): who left and who joined each place. */
export function rosterDiff(before: StudentAssignment[], after: StudentAssignment[]) {
  const count = (xs: StudentAssignment[]) => {
    const m = new Map<string, number>()
    for (const x of xs) m.set(`${placeKey(x)}|${x.memberId}`, (m.get(`${placeKey(x)}|${x.memberId}`) ?? 0) + 1)
    return m
  }
  const [b, a] = [count(before), count(after)]
  const left: StudentAssignment[] = []
  const joined: StudentAssignment[] = []
  const split = (k: string): StudentAssignment => {
    const [date, shiftId, requirementId, memberId] = k.split('|')
    return { date, shiftId, ...(requirementId ? { requirementId } : {}), memberId }
  }
  for (const [k, n] of b) for (let i = 0; i < n - (a.get(k) ?? 0); i++) left.push(split(k))
  for (const [k, n] of a) for (let i = 0; i < n - (b.get(k) ?? 0); i++) joined.push(split(k))
  return { left, joined }
}

/**
 * The changes from one roster to another as trades: two people swapping first, then three passing shifts round, then
 * longer chains of people each giving up one shift and taking another. Anything that isn't a full chain is listed on
 * its own. (Who gives which of their shifts for which is free when someone gives several, so short trades are found
 * first: they're easier to agree to.)
 */
export function tradesBetween(before: StudentAssignment[], after: StudentAssignment[]): Trade[] {
  const { left, joined } = rosterDiff(before, after)
  const used = new Set<StudentAssignment>()
  const out: Trade[] = []
  const free = (xs: StudentAssignment[], f: (x: StudentAssignment) => boolean) => xs.filter((x) => !used.has(x) && f(x))
  /** Closed chains of exactly `size` different people, starting from `start`: each takes what the next gives. */
  const cycle = (start: StudentAssignment, size: number): Trade['moves'] | null => {
    const go = (chain: Trade['moves'], give: StudentAssignment): Trade['moves'] | null => {
      for (const took of free(joined, (j) => j.memberId === give.memberId && !chain.some((m) => m.to === j))) {
        const moves = [...chain, { memberId: give.memberId, from: give, to: took }]
        if (moves.length === size) {
          if (placeKey(took) === placeKey(start)) return moves
          continue
        }
        for (const next of free(left, (l) => placeKey(l) === placeKey(took) && !moves.some((m) => m.memberId === l.memberId))) {
          const done = go(moves, next)
          if (done) return done
        }
      }
      return null
    }
    return go([], start)
  }
  for (const size of [2, 3, 4, 5, 6]) {
    for (const start of left) {
      if (used.has(start)) continue
      const moves = cycle(start, size)
      if (!moves) continue
      for (const m of moves) used.add(m.from).add(m.to)
      out.push({ moves })
    }
  }
  for (const start of left) {
    if (used.has(start)) continue
    // Follow: who took the shift this person left, then what that person left, until back at the start.
    const chain: { memberId: string; from: StudentAssignment; to: StudentAssignment }[] = []
    let cur = start
    for (let guard = 0; guard < 40; guard++) {
      used.add(cur)
      const took = joined.find((j) => !used.has(j) && j.memberId === cur.memberId)
      if (!took) break
      used.add(took)
      chain.push({ memberId: cur.memberId, from: cur, to: took })
      // Whoever had the place this person took gave it up.
      const next = left.find((l) => !used.has(l) && placeKey(l) === placeKey(took))
      if (!next) break
      cur = next
    }
    if (chain.length) out.push(...splitRepeats(chain))
  }
  return out
}

/**
 * A chain where someone appears twice (they give two shifts) splits into two smaller chains with the same result:
 * each person in a trade then gives one shift and takes one.
 */
function splitRepeats(chain: Trade['moves']): Trade[] {
  for (let i = 0; i < chain.length; i++) {
    const j = chain.findIndex((m, k) => k > i && m.memberId === chain[i].memberId)
    if (j < 0) continue
    const x = chain[i].memberId
    // Between their two moves: they give their second shift and take what their first move took.
    const inner = [{ memberId: x, from: chain[j].from, to: chain[i].to }, ...chain.slice(i + 1, j)]
    // Around them: they give their first shift and take what their second move took.
    const outer = [...chain.slice(0, i), { memberId: x, from: chain[i].from, to: chain[j].to }, ...chain.slice(j + 1)]
    return [...splitRepeats(inner), ...splitRepeats(outer)].filter((t) => !(t.moves.length === 1 && placeKey(t.moves[0].from) === placeKey(t.moves[0].to)))
  }
  return [{ moves: chain }]
}

/** One line per trade, for the school's coordinator: "A ↔ B: Mon 7/12 16:00–24:00 ⇄ Wed 9/12 16:00–24:00". */
export function tradeLines(config: SessionConfig, trades: Trade[]): string[] {
  const name = (id: string) => config.members.find((m) => m.id === id)?.name ?? '?'
  const where = (x: StudentAssignment) => {
    const shift = config.shifts.find((s) => s.id === x.shiftId)
    const job = config.jobs.find((j) => j.id === shift?.requirements.find((r) => r.id === x.requirementId)?.jobId)?.name
    return `${shortDate(x.date)} ${shift?.name ?? ''}${job ? ` ${job}` : ''}`.trim()
  }
  return trades.map((tr) => {
    if (tr.moves.length === 2 && placeKey(tr.moves[0].to) === placeKey(tr.moves[1].from) && placeKey(tr.moves[1].to) === placeKey(tr.moves[0].from)) {
      const [a, b] = tr.moves
      return t('{a} ↔ {b}: {x} ⇄ {y}', { a: name(a.memberId), b: name(b.memberId), x: where(a.from), y: where(b.from) })
    }
    return tr.moves.map((m) => t('{name}: {from} → {to}', { name: name(m.memberId), from: where(m.from), to: where(m.to) })).join('; ')
  })
}

/** What the school has to sort out itself: shifts students hold that clash with an exam (nobody may take them). */
export function needsSchool(config: SessionConfig, students: StudentAssignment[]) {
  const name = (id: string) => config.members.find((m) => m.id === id)?.name ?? '?'
  const by = new Map<string, { date: string; shiftId: string; exam: string; names: string[] }>()
  for (const x of students) {
    const e = examClash(config, x.shiftId, x.date)
    if (!e) continue
    const k = `${x.date}|${x.shiftId}`
    const v = by.get(k) ?? { date: x.date, shiftId: x.shiftId, exam: e.name, names: [] }
    v.names.push(name(x.memberId))
    by.set(k, v)
  }
  return [...by.values()].sort((a, b) => (a.date + a.shiftId).localeCompare(b.date + b.shiftId))
}

/** Per student: heavy shifts (right before or after an exam) and exam points, now and in the school's roster. */
export function examLoad(config: SessionConfig, students: StudentAssignment[]) {
  const load = new Map<string, { heavy: number; points: number }>()
  for (const x of students) {
    const v = load.get(x.memberId) ?? { heavy: 0, points: 0 }
    if (isHeavy(config, x.shiftId, x.date)) v.heavy++
    v.points += examPoints(config, x.shiftId, x.date)
    load.set(x.memberId, v)
  }
  return load
}

/**
 * The roster laid out like a school's sheet: one block per week (Monday first), a column per date and time (each
 * shift slot, and the times people are busy), a row per student; each cell what they do then, and whether it differs
 * from the school's roster.
 */
export function schoolTable(config: SessionConfig, students: StudentAssignment[]) {
  const studs = config.members.filter((m) => m.type === 'student')
  const placeName = (x: StudentAssignment) =>
    config.jobs.find((j) => j.id === config.shifts.find((s) => s.id === x.shiftId)?.requirements.find((r) => r.id === x.requirementId)?.jobId)?.name ??
    config.shifts.find((s) => s.id === x.shiftId)?.name ??
    ''
  const dates: string[] = []
  for (let d = config.startDate; d <= config.endDate && dates.length < 400; d = addDays(d, 1)) dates.push(d)
  const cols = dates.flatMap((date) => {
    const ranges = new Map<string, { date: string; start: string; end: string }>()
    for (const s of config.shifts.filter((s) => shiftRuns(config, s, date))) ranges.set(`${s.start}|${s.end}`, { date, start: s.start, end: s.end })
    for (const m of studs) for (const b of m.busy ?? []) if (b.date === date) ranges.set(`${b.start}|${b.end}`, { date, start: b.start, end: b.end })
    return [...ranges.values()].sort((a, b) => a.start.localeCompare(b.start))
  })
  const valueAt = (xs: StudentAssignment[], m: (typeof studs)[number], c: (typeof cols)[number]) => {
    const on = xs.filter((x) => x.memberId === m.id && x.date === c.date && config.shifts.find((s) => s.id === x.shiftId && s.start === c.start && s.end === c.end))
    if (on.length) return on.map(placeName).join(', ')
    return m.busy?.find((b) => b.date === c.date && b.start === c.start && b.end === c.end)?.label ?? ''
  }
  const base = config.baseline?.students ?? students
  const weeks: { dates: string[]; cols: typeof cols }[] = []
  for (const c of cols) {
    const monday = addDays(c.date, -((weekday(c.date) + 6) % 7))
    let w = weeks[weeks.length - 1]
    if (!w || addDays(w.dates[0], -((weekday(w.dates[0]) + 6) % 7)) !== monday) weeks.push((w = { dates: [], cols: [] }))
    if (!w.dates.includes(c.date)) w.dates.push(c.date)
    w.cols.push(c)
  }
  return weeks.map((w) => ({
    dates: w.dates,
    cols: w.cols.map((c) => ({ ...c, label: `${c.start}–${c.end === '00:00' ? '24:00' : c.end}` })),
    rows: studs.map((m) => {
      const cells = w.cols.map((c) => valueAt(students, m, c))
      const was = w.cols.map((c) => valueAt(base, m, c))
      return { name: m.name, cells, changed: cells.map((v, i) => v !== was[i]) }
    }),
  }))
}
