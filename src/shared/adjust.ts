// Changing a roster someone else made (the school's) as little as possible.
//
// The places stay exactly as the school set them; only who is in them changes, by trades: two students swap shifts,
// or three pass them round. What a trade is worth is weighed by the host's order of what matters (requests, fewest
// trades, fairness, the exam week) and, inside "requests", by each person's own order (their days off, exams,
// keeping their own shifts, spacing, their own share of points).

import { examClash, examNear, examPoints, shiftPoints, shiftRuns, shiftSpan } from './calendar.ts'
import { addDays, dayDiff, shortDate, weekday } from './dates.ts'
import { t } from './i18n.ts'
import { avoidLevel, busyOnShift, placeKey, studentResponse } from './students.ts'
import { personalMultipliers, raised } from './priorities.ts'
import {
  coversJob,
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
  keep: 1,
  spacing: 0.75,
  pattern: 0.5,
  companions: 1,
  friends: 0.5,
  places: 0.5,
  weekends: 0.5,
  evenings: 0.5,
  fair: 0.5,
  doctors: 0.5,
}

/** Cost units: a day asked off by level (✕ is never added, only cleared), one trade, one changed shift… */
const DAY_COST = [0, 1, 3, 8]
const UNAVAILABLE_COST = 100
const TRADE_COST = 1.5
const THREE_WAY_COST = 2.5
const KEEP_COST = 0.5
const SPACING_COST = 1
const OWN_FAIR_COST = 0.5
const PATTERN_COST = 0.5
const PLACE_COST = 0.5
const REPEAT_COST = 1
const FRIEND_COST = 1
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
  weekend: boolean
  evening: boolean
  /** Residents and staff on duty then. */
  workers: string[]
  /** Date and shift slot: students in the same room are on duty together. */
  room: string
  tradable: boolean
}

/** Rank weights from an order: the first gets the first weight, and so on. */
function weightsOf<T extends string>(order: T[], weights: number[]): Record<T, number> {
  return Object.fromEntries(order.map((x, i) => [x, weights[i] ?? weights[weights.length - 1]])) as Record<T, number>
}

export function hostWeights(config: SessionConfig): Record<HostPriority, number> {
  return weightsOf(fullOrder(config.priorities, HOST_PRIORITIES), HOST_WEIGHTS)
}

/** Wishes that only count for someone who moved them up: the school's roster isn't changed for them otherwise. */
const OPT_IN: PersonalPriority[] = ['pattern', 'weekends', 'evenings', 'doctors']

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
  const studs = config.members.filter((m) => m.type === 'student')
  const P = studs.length
  const pIndex = new Map(studs.map((m, i) => [m.id, i]))
  const baseline = config.baseline?.students ?? start.students
  const from = settings.from ?? ''
  const pinned = new Set(start.pinned ?? [])
  const resp = studs.map((m) => studentResponse(config, responses, m.id))
  const own = studs.map((m) => personalWeights(config, responses[m.id]))
  const duty = dutyOf(config)
  const period = dayDiff(config.startDate, config.endDate) + 1
  const host = hostWeights(config)

  // The cells: every student place as it stands; only their owners change.
  const cells: Cell[] = start.students.map((x, i) => {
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
      weekend: [0, 6].includes(weekday(x.date)) || config.holidays.includes(x.date),
      evening: Boolean(shift) && (shift!.start >= '16:00' || span.end > 1440),
      workers: duty.filter((a) => a.date === x.date && a.shiftId === x.shiftId).map((a) => a.memberId),
      room: `${x.date}|${x.shiftId}`,
      tradable: Boolean(shift) && !clash && x.date >= from && !pinned.has(lockKey.student(x)) && shiftRuns(config, shift!, x.date),
    }
  })
  const owner = start.students.map((x) => pIndex.get(x.memberId) ?? -1)
  // What each person had in the school's roster, by place.
  const basePlaces = studs.map(() => new Map<string, number>())
  for (const x of baseline) {
    const p = pIndex.get(x.memberId)
    if (p === undefined) continue
    basePlaces[p].set(placeKey(x), (basePlaces[p].get(placeKey(x)) ?? 0) + 1)
  }
  const offer = resp.map((r) => new Set(r.offer ?? []))
  const unavailable = resp.map((r) => new Set(r.unavailable))
  const level = (p: number, date: string) => (unavailable[p].has(date) ? -1 : avoidLevel(resp[p], date))
  const locked = resp.map((r) => new Set(r.locks.map((l) => `${l.date}|${l.shiftId}`)))

  /** The cells each person holds now. */
  const mine = () => {
    const out: number[][] = studs.map(() => [])
    owner.forEach((p, ci) => p >= 0 && out[p].push(ci))
    return out
  }
  let held = mine()

  const likes = studs.map((m) => new Set(responses[m.id]?.likes ?? []))
  // Weekend and evening shifts in all never change (the places don't): neither does each person's fair share.
  const studentsWith = held.filter((l) => l.length).length || 1
  const meanWeekend = cells.filter((c) => c.weekend && owner[c.i] >= 0).length / studentsWith
  const meanEvening = cells.filter((c) => c.evening && owner[c.i] >= 0).length / studentsWith

  /**
   * One person's own cost from the cells they'd hold: their days off, exams, kept shifts, spacing, pattern, places,
   * weekends, evenings, share of points and the residents/staff they meet (companions and friends are by pairs).
   */
  const personCost = (p: number, list: number[], meanPts: number) => {
    const w = own[p]
    let days = 0
    let exams = 0
    let keep = 0
    let pts = 0
    let places = 0
    let weekends = 0
    let evenings = 0
    let doctors = 0
    const seen = new Set<string>()
    const left = new Map(basePlaces[p])
    for (const ci of list) {
      const c = cells[ci]
      const lv = level(p, c.date)
      days += lv < 0 ? UNAVAILABLE_COST : DAY_COST[lv]
      exams += c.examPts
      pts += c.pts
      if (likes[p].size && !likes[p].has(c.jobId ?? '')) places += PLACE_COST
      if (c.weekend) weekends++
      if (c.evening) evenings++
      for (const d of c.workers) {
        if (seen.has(d)) doctors++
        seen.add(d)
      }
      const k = placeKey(c)
      const n = left.get(k) ?? 0
      if (n > 0) left.set(k, n - 1)
      else if (!offer[p].has(c.date)) keep += KEEP_COST
    }
    const ds = list.map((ci) => cells[ci].day).sort((a, b) => a - b)
    let spacing = 0
    for (let i = 1; i < ds.length; i++) if (ds[i] - ds[i - 1] <= 1) spacing += SPACING_COST
    for (let i = 2; i < ds.length; i++) if (ds[i] - ds[i - 1] === 2 && ds[i - 1] - ds[i - 2] === 2) spacing += SPACING_COST / 2
    // Spread out: no gap much longer than an even spread; grouped: shifts in pairs at their shortest gap.
    let pattern = 0
    if (ds.length > 1) {
      const gaps = ds.slice(1).map((d, i) => d - ds[i])
      if (resp[p].preference === 'dense') pattern = ds.filter((_, i) => gaps[i - 1] !== resp[p].minInterval && gaps[i] !== resp[p].minInterval).length * PATTERN_COST
      else pattern = gaps.filter((g) => g > (2 * period) / ds.length).length * PATTERN_COST
    }
    const fair = Math.max(0, pts - meanPts) * OWN_FAIR_COST
    const share = Math.max(0, weekends - meanWeekend) * w.weekends + Math.max(0, evenings - meanEvening) * w.evenings
    // ✕ is a rule, not a preference: it counts in full whatever their order.
    const hard = list.reduce((n, ci) => n + (level(p, cells[ci].date) < 0 ? UNAVAILABLE_COST : 0), 0)
    return (
      hard +
      w.days * (days - hard) +
      w.exams * exams +
      w.keep * keep +
      w.spacing * spacing +
      w.pattern * pattern +
      w.places * places +
      share +
      w.fair * fair +
      w.doctors * doctors * REPEAT_COST
    )
  }

  // Students on duty together, by pairs: the same companion again costs those who want different ones; a friend
  // never met costs those who picked them.
  const friendOf = studs.map((m) => new Set((responses[m.id]?.friends ?? []).map((id) => pIndex.get(id)).filter((x): x is number => x !== undefined)))
  const pairKey = (p: number, q: number) => (p < q ? p * P + q : q * P + p)
  const pairCost = (p: number, q: number, n: number) =>
    (own[p].companions + own[q].companions) * Math.max(0, n - 1) * REPEAT_COST +
    (friendOf[p].has(q) && n === 0 ? own[p].friends * FRIEND_COST : 0) +
    (friendOf[q].has(p) && n === 0 ? own[q].friends * FRIEND_COST : 0)
  let rooms = new Map<string, number[]>()
  let together = new Map<number, number>()
  const countPairs = () => {
    if (!own.some((w) => w.companions > 0) && !friendOf.some((f) => f.size > 0)) return 0
    rooms = new Map()
    owner.forEach((p, ci) => p >= 0 && rooms.set(cells[ci].room, [...(rooms.get(cells[ci].room) ?? []), p]))
    together = new Map()
    for (const ps of rooms.values()) for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) together.set(pairKey(ps[i], ps[j]), (together.get(pairKey(ps[i], ps[j])) ?? 0) + 1)
    let total = 0
    for (const [k, n] of together) total += pairCost(Math.floor(k / P), k % P, n)
    // Friends who are never together.
    friendOf.forEach((fs, p) => fs.forEach((q) => !together.has(pairKey(p, q)) && (total += own[p].friends * FRIEND_COST)))
    return total
  }
  let pairsTotal = countPairs()
  /** How the pair cost changes when owners move round a cycle of cells. */
  const pairsOn = own.some((w) => w.companions > 0) || friendOf.some((f) => f.size > 0)
  const pairsDelta = (cycle: number[], owners: number[]) => {
    if (!pairsOn) return 0
    const change = new Map<number, number>()
    const affected = new Set(cycle.map((ci) => cells[ci].room))
    for (const room of affected) {
      const before = rooms.get(room) ?? []
      // Who is in the room afterwards: each cell of the cycle in this room gets its new owner.
      const after = [...before]
      cycle.forEach((ci, k) => {
        if (cells[ci].room !== room) return
        after.splice(after.indexOf(owners[k]), 1, owners[(k - 1 + cycle.length) % cycle.length])
      })
      const bump = (ps: number[], d: number) => {
        for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) if (ps[i] !== ps[j]) change.set(pairKey(ps[i], ps[j]), (change.get(pairKey(ps[i], ps[j])) ?? 0) + d)
      }
      bump(before, -1)
      bump(after, 1)
    }
    let d = 0
    for (const [k, dn] of change) {
      if (!dn) continue
      const n = together.get(k) ?? 0
      d += pairCost(Math.floor(k / P), k % P, n + dn) - pairCost(Math.floor(k / P), k % P, n)
    }
    return d
  }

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
  const meanOf = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1)

  // Points in total never change (the places don't), so neither does the average.
  const meanPts = meanOf(totals(held).pts)
  const globalCost = (v: { pts: number[]; heavy: number[]; examLoad: number[] }) =>
    host.fair * FAIR_COST * variance(v.pts) + host.examWeek * (HEAVY_COST * variance(v.heavy) + EXAM_LOAD_COST * variance(v.examLoad))
  let personal = held.map((l, p) => personCost(p, l, meanPts))
  let vectors = totals(held)
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0)
  /** Everything weighed together (trades are counted as they're made). */
  const costNow = () => host.requests * (sum(personal) + pairsTotal) + globalCost(vectors)

  /** May person p take cell `to`, giving up cell `give` (and holding `list` otherwise)? */
  // Whether each person may ever hold each cell (their ✕ days, places and busy times), worked out once.
  const mayHold = studs.map((m, p) => cells.map((c) => !unavailable[p].has(c.date) && coversJob(m, c.jobId, c.date) && !busyOnShift(config, m, c.shiftId, c.date)))
  const canTake = (p: number, to: number, give: number, list: number[]) => {
    const c = cells[to]
    if (!mayHold[p][to]) return false
    const g = cells[give]
    if (locked[p].has(`${g.date}|${g.shiftId}`) && !(g.date === c.date && g.shiftId === c.shiftId)) return false
    if (settings.likeForLike && g.kind !== c.kind) return false
    const gap = resp[p].minInterval
    for (const ci of list) {
      if (ci === give) continue
      const o = cells[ci]
      if (o.startMin < c.endMin && c.startMin < o.endMin) return false
      if (Math.abs(o.day - c.day) < gap) return false
    }
    return true
  }

  const states: { trades: Trade[]; owner: number[] }[] = [{ trades: [], owner: [...owner] }]
  const trades: Trade[] = []
  let current = costNow()
  const most = settings.most ?? 60
  const tradable = cells.filter((c) => c.tradable).map((c) => c.i)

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
  const asAssignment = (ci: number, p: number): StudentAssignment => {
    const c = cells[ci]
    return { date: c.date, shiftId: c.shiftId, ...(c.requirementId !== undefined ? { requirementId: c.requirementId } : {}), memberId: studs[p].id }
  }
  /** The cost after moving owners round a cycle, without making the move: only the people in it are worked out again. */
  const costAfter = (cycle: number[]) => {
    const owners = cycle.map((ci) => owner[ci])
    const lists = new Map<number, number[]>()
    for (const p of owners) lists.set(p, held[p].filter((ci) => !cycle.includes(ci)))
    cycle.forEach((ci, k) => lists.get(owners[(k - 1 + cycle.length) % cycle.length])!.push(ci))
    let req = sum(personal) + pairsTotal + pairsDelta(cycle, owners)
    const v = { pts: [...vectors.pts], heavy: [...vectors.heavy], examLoad: [...vectors.examLoad] }
    for (const [p, l] of lists) {
      req += personCost(p, l, meanPts) - personal[p]
      v.pts[p] = l.reduce((n, ci) => n + cells[ci].pts, 0)
      v.heavy[p] = l.filter((ci) => cells[ci].heavy).length
      v.examLoad[p] = l.reduce((n, ci) => n + cells[ci].examPts, 0)
    }
    return host.requests * req + globalCost(v)
  }

  for (let n = 0; n < most; n++) {
    let best: { cycle: number[]; gain: number } | null = null
    // Two students swap.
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
        const gain = current - costAfter([a, b]) - host.trades * TRADE_COST
        if (gain > 1e-9 && (!best || gain > best.gain)) best = { cycle: [a, b], gain }
      }
    }
    // Nobody can swap usefully: three students passing shifts round, starting from a shift on a day asked off.
    if (!best) {
      const bad = tradable.filter((ci) => owner[ci] >= 0 && level(owner[ci], cells[ci].date) !== 0)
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
            const gain = current - costAfter([a, b, c]) - host.trades * THREE_WAY_COST
            if (gain > 1e-9 && (!best || gain > best.gain)) best = { cycle: [a, b, c], gain }
          }
        }
      }
    }
    if (!best) break
    apply(best.cycle)
    personal = held.map((l, p) => personCost(p, l, meanPts))
    vectors = totals(held)
    pairsTotal = countPairs()
    current = costNow()
    states.push({ trades: [...trades], owner: [...owner] })
  }

  const stats = (own: number[]): AdjustStats => {
    const lists: number[][] = studs.map(() => [])
    own.forEach((p, ci) => p >= 0 && lists[p].push(ci))
    const days: [number, number, number, number] = [0, 0, 0, 0]
    own.forEach((p, ci) => {
      if (p < 0) return
      const lv = level(p, cells[ci].date)
      if (lv < 0) days[0]++
      else if (lv > 0) days[lv]++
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
 * The changes from one roster to another as trades: chains of people each giving up one shift and taking another
 * (two people swapping is the usual one). Anything that isn't a full chain is listed on its own.
 */
export function tradesBetween(before: StudentAssignment[], after: StudentAssignment[]): Trade[] {
  const { left, joined } = rosterDiff(before, after)
  const used = new Set<StudentAssignment>()
  const out: Trade[] = []
  for (const start of left) {
    if (used.has(start)) continue
    // Follow: who took the shift this person left, then what that person left, until back at the start.
    const chain: { memberId: string; from: StudentAssignment; to: StudentAssignment }[] = []
    let cur = start
    for (let guard = 0; guard < 10; guard++) {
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
    if (chain.length) out.push({ moves: chain })
  }
  return out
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
