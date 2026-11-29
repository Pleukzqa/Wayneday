// Hosts, premade roster: an AI reads everyone's notes and fixes answers that don't match them (and records trades made
// in person). The prompt carries each person's answers in a simple JSON shape; the reply gives back only what changes.

import { answerConflicts } from './conflicts.ts'
import { placeKey } from './students.ts'
import { CANT, markOn, type MemberResponse, type SessionConfig, type StudentAssignment, type TradeProposal } from './types.ts'

export const ANSWERS_FORMAT = 'wayneday-answers'
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

type Spot = { date: string; shift: string }
/** A person's answers as the AI sees and edits them. */
export interface AnswerSet {
  /** grouped = two shifts back to back in a day are fine; spread = evenly apart; either = no preference. */
  pattern?: 'grouped' | 'either' | 'spread'
  /** Days of the week they'd rather not work: a light wish. */
  avoidDays?: string[]
  /** Can't work at all: a whole day (shift omitted) or one shift. */
  cant?: { date: string; shift?: string }[]
  /** Would rather not / important / really need off: level 1–3, a whole day or one shift. */
  avoid?: { date: string; shift?: string; level: 1 | 2 | 3 }[]
  /** Their own shifts to keep, not to be traded. */
  keep?: Spot[]
  /** Shifts they'd like to trade in. */
  wants?: Spot[]
  /** Days they're happy to take a shift. */
  offer?: string[]
}

const shiftName = (config: SessionConfig, id: string) => config.shifts.find((s) => s.id === id)?.name ?? id

/** Someone's answers in the AI's shape. */
export function answerSetOf(config: SessionConfig, r: MemberResponse, held: Set<string>): AnswerSet {
  const name = (id?: string) => (id ? shiftName(config, id) : undefined)
  return {
    pattern: r.preference === 'dense' ? 'grouped' : r.spread ? 'spread' : 'either',
    ...(r.avoidDays?.length ? { avoidDays: r.avoidDays.map((d) => DAY_NAMES[d]) } : {}),
    cant: [...r.unavailable.map((date) => ({ date })), ...(r.blocked ?? []).map((b) => ({ date: b.date, shift: name(b.shiftId) }))],
    avoid: (r.avoid ?? []).map((a) => ({ date: a.date, ...(a.shiftId ? { shift: name(a.shiftId) } : {}), level: a.level })),
    keep: r.locks.filter((l) => held.has(`${l.date}|${l.shiftId}`)).map((l) => ({ date: l.date, shift: shiftName(config, l.shiftId) })),
    wants: [...(r.wants ?? []), ...r.locks.filter((l) => !held.has(`${l.date}|${l.shiftId}`))].map((w) => ({ date: w.date, shift: shiftName(config, w.shiftId) })),
    offer: r.offer ?? [],
  }
}

/** The prompt: what to do, the format, and each person's note, shifts and answers (and what already contradicts). */
export function buildAnswersPrompt(config: SessionConfig, responses: Record<string, MemberResponse>, students: StudentAssignment[]): string {
  const job = (x: StudentAssignment) => config.jobs.find((j) => j.id === config.shifts.find((s) => s.id === x.shiftId)?.requirements.find((q) => q.id === x.requirementId)?.jobId)?.name ?? ''
  const conflicts = answerConflicts(config, responses, students)
  const people = config.members
    .filter((m) => m.type === 'student')
    .map((m) => {
      const r = responses[m.id]
      if (!r) return `### ${m.name}\n(no answers yet: leave them out)`
      const mine = students.filter((x) => x.memberId === m.id).sort((a, b) => (a.date + a.shiftId).localeCompare(b.date + b.shiftId))
      const held = new Set(mine.map((x) => `${x.date}|${x.shiftId}`))
      const lines = [
        `### ${m.name}`,
        `Note: ${r.note?.trim() ? r.note.trim().replace(/\n/g, ' / ') : '(none)'}`,
        `Shifts now: ${mine.map((x) => `${x.date} ${shiftName(config, x.shiftId)} ${job(x)}`).join('; ')}`,
        `Answers: ${JSON.stringify(answerSetOf(config, r, held))}`,
      ]
      const own = conflicts.filter((c) => c.memberId === m.id)
      if (own.length) lines.push(`Contradictions: ${own.map((c) => c.text).join('; ')}`)
      return lines.join('\n')
    })
  return [
    `You help the host of a medical students' duty roster (${config.title}, ${config.startDate} to ${config.endDate}). The school made the roster; students change it only by trading shifts. Shifts: ${config.shifts.map((s) => s.name).join(', ')}.`,
    'Each student answered with marks and also wrote a free-text note (often in Thai). Some answers contradict their own note. Fix the answers so they say what the note says:',
    '- Where the note and the answers disagree, the note wins. Where the note says nothing, keep the answers as they are. Never invent wishes.',
    '- "Cram / two shifts in one day / 08–24 / 16 hours in a row" → pattern "grouped". "Spread out" → "spread".',
    '- A day of the week they would rather not work in general (e.g. "not Mondays") → avoidDays (Sun…Sat), not marks on each date.',
    '- A trade already made in person (the note says they traded with someone) → add it to "tradesDone" (each side gives the shift named), and remove ✕/avoid marks that were only there because of it; add the shift they now hold to "keep".',
    '- A shift they want but also marked ✕: decide from the note which is right (e.g. off only the morning → make the ✕ that shift only and keep the want).',
    '- "If possible / only if needed / last resort" → a light mark (avoid level 1) or nothing, never "wants".',
    '- Only list people whose answers change, and in "set" only the fields that change (each field you give replaces that field entirely, so give the full new list). Dates are YYYY-MM-DD; shift is the shift name exactly as above.',
    '- "why": one short sentence in Thai the student will read, saying what changed and why (it is sent to them).',
    '',
    'Reply with only this JSON:',
    '```json',
    JSON.stringify(
      {
        format: ANSWERS_FORMAT,
        people: [{ member: 'Full name', why: 'แก้ให้ตรงกับโน้ต: …', set: { pattern: 'grouped', avoidDays: ['Mon'], cant: [{ date: 'YYYY-MM-DD', shift: 'optional' }], avoid: [{ date: 'YYYY-MM-DD', level: 1 }], keep: [{ date: 'YYYY-MM-DD', shift: '…' }], wants: [], offer: [] } }],
        tradesDone: [{ a: 'Full name', aGives: { date: 'YYYY-MM-DD', shift: '…' }, b: 'Full name', bGives: { date: 'YYYY-MM-DD', shift: '…' } }],
      },
      null,
      1,
    ),
    '```',
    '',
    '## Students',
    ...people,
  ].join('\n')
}

export interface AnswersImport {
  people: { memberId: string; name: string; why: string; before: MemberResponse; after: MemberResponse }[]
  trades: TradeProposal['moves'][]
  skipped: string[]
}

/** The AI's reply as new answers per person and trades made in person, checked against the roster. */
export function importAnswersReply(
  text: string,
  config: SessionConfig,
  responses: Record<string, MemberResponse>,
  students: StudentAssignment[],
): { ok: true; result: AnswersImport } | { ok: false; error: string } {
  const blocks = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/g)].map((m) => m[1])
  let data: Record<string, unknown> | null = null
  for (const c of [...blocks.reverse(), text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)]) {
    try {
      const obj = JSON.parse(c) as Record<string, unknown>
      if (Array.isArray(obj?.people) || Array.isArray(obj?.tradesDone)) {
        data = obj
        if (obj.format === ANSWERS_FORMAT) break
      }
    } catch {
      // the next block
    }
  }
  if (!data) return { ok: false, error: 'Could not find the answers JSON in the reply. Paste the whole answer, including the ```json block.' }
  const norm = (v: unknown) => String(v ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
  const studs = config.members.filter((m) => m.type === 'student')
  const member = (v: unknown) => studs.find((m) => norm(m.name) === norm(v)) ?? studs.find((m) => norm(m.name).split(' ')[0] === norm(v).split(' ')[0])
  const isDate = (v: unknown) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && v >= config.startDate && v <= config.endDate
  const shift = (v: unknown) => {
    const n = norm(v).replace(/[-–—]/g, '–').replace(/\./g, ':')
    return config.shifts.find((s) => norm(s.name).replace(/[-–—]/g, '–') === n || `${s.start}–${s.end}` === n || `${s.start}–${s.end === '00:00' ? '24:00' : s.end}` === n)
  }
  const skipped: string[] = []
  const people: AnswersImport['people'] = []
  for (const raw of (Array.isArray(data.people) ? data.people : []) as Record<string, unknown>[]) {
    const m = member(raw?.member)
    if (!m) {
      skipped.push(`unknown person “${String(raw?.member ?? '')}”`)
      continue
    }
    const before = responses[m.id]
    if (!before) {
      skipped.push(`${m.name}: hasn’t answered`)
      continue
    }
    const set = (raw.set ?? {}) as AnswerSet
    let r: MemberResponse = { ...before }
    const spots = (xs: unknown, what: string) =>
      (Array.isArray(xs) ? xs : []).flatMap((x: { date?: unknown; shift?: unknown }) => {
        const sh = shift(x?.shift)
        if (!isDate(x?.date) || !sh) {
          skipped.push(`${m.name}: ${what} ${String(x?.date ?? '')} ${String(x?.shift ?? '')}`)
          return []
        }
        return [{ date: x.date as string, shiftId: sh.id }]
      })
    if (set.pattern) {
      if (set.pattern === 'grouped') r = { ...r, preference: 'dense', minInterval: 0, spread: undefined }
      else r = { ...r, preference: 'distributed', minInterval: r.preference === 'dense' ? 2 : r.minInterval, spread: set.pattern === 'spread' ? true : undefined }
    }
    if (set.avoidDays) r.avoidDays = [...new Set(set.avoidDays.map((d) => DAY_NAMES.findIndex((x) => norm(x) === norm(d).slice(0, 3))).filter((d) => d >= 0))].sort()
    if (set.cant) {
      const whole = set.cant.filter((c) => !c.shift && isDate(c.date)).map((c) => c.date)
      r.unavailable = [...new Set(whole)]
      r.blocked = spots(set.cant.filter((c) => c.shift), '✕')
    }
    if (set.avoid) {
      r.avoid = set.avoid.flatMap((a): NonNullable<MemberResponse['avoid']> => {
        if (!isDate(a.date) || ![1, 2, 3].includes(Number(a.level))) {
          skipped.push(`${m.name}: ! ${a.date}`)
          return []
        }
        const level = Number(a.level) as 1 | 2 | 3
        if (!a.shift) return [{ date: a.date, level }]
        const sh = shift(a.shift)
        if (!sh) {
          skipped.push(`${m.name}: ! ${a.date} ${a.shift}`)
          return []
        }
        return [{ date: a.date, shiftId: sh.id, level }]
      })
    }
    // Keeps are locks on their own shifts; shifts they want are wants (a lock on someone else's shift becomes a want).
    const held = new Set(students.filter((x) => x.memberId === m.id).map((x) => `${x.date}|${x.shiftId}`))
    if (set.keep || set.wants) {
      const keep = set.keep ? spots(set.keep, 'keep') : r.locks.filter((l) => held.has(`${l.date}|${l.shiftId}`))
      const oldWants = [...(r.wants ?? []), ...r.locks.filter((l) => !held.has(`${l.date}|${l.shiftId}`))]
      r.locks = keep
      r.wants = set.wants ? spots(set.wants, 'want') : oldWants
    }
    if (set.offer) r.offer = [...new Set(set.offer.filter(isDate))].sort()
    if (r.spread === undefined) delete r.spread
    if (!r.avoidDays?.length) delete r.avoidDays
    people.push({ memberId: m.id, name: m.name, why: String(raw.why ?? '').slice(0, 500), before, after: r })
  }
  // Trades made in person: each gives the shift named, the other takes it.
  const trades: TradeProposal['moves'][] = []
  for (const raw of (Array.isArray(data.tradesDone) ? data.tradesDone : []) as Record<string, unknown>[]) {
    const a = member(raw?.a)
    const b = member(raw?.b)
    const find = (who: typeof a, x: unknown) => {
      const o = (x ?? {}) as { date?: unknown; shift?: unknown }
      const sh = shift(o.shift)
      return who && sh ? students.find((s) => s.memberId === who.id && s.date === o.date && s.shiftId === sh.id) : undefined
    }
    const ag = find(a, raw?.aGives)
    const bg = find(b, raw?.bGives)
    if (!a || !b || !ag || !bg || placeKey(ag) === placeKey(bg)) {
      skipped.push(`trade ${String(raw?.a ?? '')} ⇄ ${String(raw?.b ?? '')}: not on the roster as it stands`)
      continue
    }
    trades.push([
      { memberId: a.id, from: ag, to: { ...bg, memberId: a.id } },
      { memberId: b.id, from: bg, to: { ...ag, memberId: b.id } },
    ])
  }
  return { ok: true, result: { people, trades, skipped } }
}

/** What changed in someone's answers, in short lines for the host to check. */
export function answerChanges(config: SessionConfig, before: MemberResponse, after: MemberResponse, held: Set<string>): string[] {
  const a = answerSetOf(config, before, held)
  const b = answerSetOf(config, after, held)
  const out: string[] = []
  const show = (x: unknown) => JSON.stringify(x).replace(/"/g, '').replace(/,/g, ', ')
  for (const k of ['pattern', 'avoidDays', 'cant', 'avoid', 'keep', 'wants', 'offer'] as const) {
    if (JSON.stringify(a[k] ?? []) !== JSON.stringify(b[k] ?? [])) out.push(`${k}: ${show(a[k] ?? [])} → ${show(b[k] ?? [])}`)
  }
  return out
}

/** Is this a mark on the shift (✕ or !), for tests and previews. */
export const markedOn = (r: MemberResponse, date: string, shiftId: string) => markOn(r, date, shiftId) === CANT || markOn(r, date, shiftId) > 0
