// A premade roster as plain tables for a Google Sheet to pull in live (=IMPORTDATA of the session's sheet.csv):
// the roster in the school's layout, each person's view, and the trades. In Thai, like the school's sheets.

import { schoolTable, tradeMatch, tradesBetween, type Trade } from './adjust.ts'
import { shiftPoints } from './calendar.ts'
import { markOn, CANT, type PublicSession, type SessionConfig, type StudentAssignment } from './types.ts'
import { plannedStudents, postDone, projectedStudents, workingStudents } from './ops.ts'
import { placeKey } from './students.ts'

const DAYS = ['อาทิตย์', 'จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์']
const MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']
const at = (date: string) => new Date(`${date}T00:00:00Z`)
/** "จันทร์ 30 พ.ย." */
export const thaiDay = (date: string) => `${DAYS[at(date).getUTCDay()]} ${at(date).getUTCDate()} ${MONTHS[at(date).getUTCMonth()]}`
/** "30/11" */
const dm = (date: string) => `${at(date).getUTCDate()}/${at(date).getUTCMonth() + 1}`
/** "08.00-16.00", "16.00-24.00", like the school's sheets. */
const times = (start: string, end: string) => `${start.replace(':', '.')}-${(end === '00:00' ? '24:00' : end).replace(':', '.')}`
/** A mark a cell carries when it isn't what the school set (a conditional format colours it). */
export const CHANGED = '↺'

type Sess = Pick<PublicSession, 'config' | 'schedule' | 'trades' | 'responses' | 'posts'>

function people(s: Sess) {
  return s.config.members
    .filter((m) => m.type === 'student')
    .map((m, i) => {
      const [first, ...rest] = m.name.trim().split(/\s+/)
      return { m, n: i + 1, code: /^[a-z]{1,4}\d{2,}$/i.test(m.id) ? m.id.toUpperCase() : '', first, last: rest.join(' ') }
    })
}

const where = (s: Sess, x: StudentAssignment) => {
  const shift = s.config.shifts.find((sh) => sh.id === x.shiftId)
  const job = s.config.jobs.find((j) => j.id === shift?.requirements.find((r) => r.id === x.requirementId)?.jobId)?.name
  return `${dm(x.date)} ${shift ? times(shift.start, shift.end) : ''}${job ? ` ${job}` : ''}`
}
const name = (s: Sess, id: string) => s.config.members.find((m) => m.id === id)?.name ?? '?'

/**
 * The roster as it stands (the school's with approved trades), week by week in the school's layout; or, `projected`,
 * as it would be if every open trade went through.
 */
export function rosterSheet(s: Sess, projected = false): string[][] {
  const c = s.config
  const students = projected ? projectedStudents(s) : workingStudents(s)
  const ps = people(s)
  const weeks = schoolTable(c, students)
  const width = 4 + Math.max(0, ...weeks.map((w) => w.cols.length))
  const pad = (row: string[]) => [...row, ...Array(Math.max(0, width - row.length)).fill('')]
  const out: string[][] = [pad(['', '', '', '', `Rotation ${c.title}`])]
  if (c.exams?.length) out.push(pad(['', '', '', '', `สอบ: ${c.exams.map((e) => `${e.name} ${dm(e.date)} ${times(e.start, e.end)}`).join(' · ')}`]))
  out.push(
    pad([
      '',
      '',
      '',
      '',
      projected
        ? `ตารางที่คาดไว้ ถ้าการแลกที่เสนอทั้งหมดผ่าน (${(s.trades ?? []).filter((x) => x.status === 'suggested' || x.status === 'agreed').length} รายการรออยู่) · ${CHANGED} = ไม่ตรงกับตารางของคณะ`
        : `${CHANGED} = ไม่ตรงกับตารางของคณะ (แลกแล้ว) · อัปเดตจาก Wayneday อัตโนมัติ`,
    ]),
  )
  weeks.forEach((w, k) => {
    out.push(pad([]))
    out.push(pad(['', '', '', '', `สัปดาห์ที่ ${k + 1} (${dm(w.dates[0])} – ${dm(w.dates[w.dates.length - 1])})`]))
    out.push(pad(['#', 'รหัส', 'ชื่อ', 'นามสกุล', ...w.cols.map((col, i) => (i === 0 || w.cols[i - 1].date !== col.date ? thaiDay(col.date) : ''))]))
    out.push(pad(['', '', '', '', ...w.cols.map((col) => times(col.start, col.end))]))
    w.rows.forEach((r, i) => {
      const p = ps[i]
      out.push(pad([String(p.n), p.code, p.first, p.last, ...r.cells.map((v, j) => (r.changed[j] ? (v ? `${v} ${CHANGED}` : CHANGED) : v))]))
    })
  })
  return out
}

const LEVEL = (l: number) => (l === CANT ? '✕' : '!'.repeat(l))

/** One row per person: whether they've answered, their shifts now, what of theirs is still unmet, their trades. */
export function peopleSheet(s: Sess): string[][] {
  const c = s.config
  const now = workingStudents(s)
  const school = c.baseline?.students ?? now
  const trades = s.trades ?? []
  const out: string[][] = [['#', 'รหัส', 'ชื่อ-นามสกุล', 'ตอบแล้ว', 'เวร', 'แต้ม', 'เวรตอนนี้', 'ยังติดเวรที่ขอแลกออก', 'อยากแลกเข้า (ได้แล้ว ✓)', 'การแลกที่รออยู่', 'แลกแล้ว', 'ประกาศแลกเวร']]
  for (const p of people(s)) {
    const r = s.responses[p.m.id]
    const mine = now.filter((x) => x.memberId === p.m.id).sort((a, b) => (a.date + a.shiftId).localeCompare(b.date + b.shiftId))
    const held = new Set(school.filter((x) => x.memberId === p.m.id).map((x) => `${x.date}|${x.shiftId}`))
    const status = !r ? 'ยังไม่ตอบ' : r.ready ? '✅ พร้อม' : '📝 ยังไม่กดพร้อม'
    const pts = Math.round(mine.reduce((n, x) => n + shiftPoints(c, x.shiftId, x.date), 0) * 10) / 10
    const marked = r ? mine.filter((x) => markOn(r, x.date, x.shiftId)).map((x) => `${where(s, x)} ${LEVEL(markOn(r, x.date, x.shiftId))}`) : []
    const wants = r
      ? [...(r.wants ?? []), ...r.locks.filter((l) => !held.has(`${l.date}|${l.shiftId}`))]
          .filter((w, i, all) => all.findIndex((v) => v.date === w.date && v.shiftId === w.shiftId) === i)
          .map((w) => {
            const shift = c.shifts.find((sh) => sh.id === w.shiftId)
            const got = mine.some((x) => x.date === w.date && x.shiftId === w.shiftId)
            return `${dm(w.date)} ${shift ? times(shift.start, shift.end) : ''}${got ? ' ✓' : ''}`
          })
      : []
    const line = (moves: (typeof trades)[number]['moves']) => {
      const m = moves.find((x) => x.memberId === p.m.id)!
      const to = moves.find((o) => o.memberId !== m.memberId && placeKey(o.to) === placeKey(m.from))
      const from = moves.find((o) => o.memberId !== m.memberId && placeKey(o.from) === placeKey(m.to))
      return to && from && to.memberId === from.memberId
        ? `แลก ${where(s, m.from)} กับ ${name(s, to.memberId)} เป็น ${where(s, m.to)}`
        : `ให้ ${where(s, m.from)} กับ ${to ? name(s, to.memberId) : '?'} · รับ ${where(s, m.to)} จาก ${from ? name(s, from.memberId) : '?'}`
    }
    const mineIn = (st: string[]) => trades.filter((tr) => st.includes(tr.status) && tr.moves.some((m) => m.memberId === p.m.id))
    const open = mineIn(['suggested', 'agreed']).map((tr) => `${line(tr.moves)} (${tr.status === 'agreed' ? 'ทุกคนยืนยันแล้ว รอผู้จัดอนุมัติ' : tr.agreed.includes(p.m.id) ? 'ยืนยันแล้ว รอคนอื่น' : 'รอคุณยืนยัน'})`)
    const done = mineIn(['done']).map((tr) => line(tr.moves))
    const posts = (s.posts ?? [])
      .filter((x) => x.memberId === p.m.id && !x.closedAt && !postDone(s, x, now))
      .map((x) => `${x.kind === 'out' ? '⬆️ ออก' : '⬇️ อยากได้'} ${dm(x.date)} ${(() => { const sh = c.shifts.find((y) => y.id === x.shiftId); return sh ? times(sh.start, sh.end) : '' })()}${x.text ? ` (${x.text})` : ''}`)
    out.push([String(p.n), p.code, p.m.name, status, String(mine.length), String(pts), mine.map((x) => where(s, x)).join('\n'), marked.join('\n'), wants.join('\n'), open.join('\n'), done.join('\n'), posts.join('\n')])
  }
  return out
}

/** Every trade with its status, newest first; and, at the end, how the roster on the way differs from the school's. */
export function tradesSheet(s: Sess): string[][] {
  const STATUS = { suggested: 'รอทุกคนยืนยัน', agreed: 'ทุกคนยืนยันแล้ว รอผู้จัดอนุมัติ', done: 'แลกแล้ว', declined: 'ไม่แลก', stale: 'ใช้ไม่ได้แล้ว', undone: 'ผู้จัดยกเลิกการแลกแล้ว' }
  const MATCH = { full: '🟢 ตรงกันเต็ม', partial: '🟡 บางส่วน', none: '⚪ ไม่ตรง', unknown: '❔ ไม่ทราบ' }
  const out: string[][] = [['#', 'สถานะ', 'การแลก', 'ตกลงแล้ว', 'เสนอโดย', 'ตรงกัน']]
  const list = [...(s.trades ?? [])].sort((a, b) => b.createdAt - a.createdAt)
  list.forEach((tr, i) => {
    const text =
      tr.moves.length === 2
        ? `${name(s, tr.moves[0].memberId)} ${where(s, tr.moves[0].from)} ⇄ ${name(s, tr.moves[1].memberId)} ${where(s, tr.moves[1].from)}`
        : tr.moves.map((m) => `${name(s, m.memberId)} ให้ ${where(s, m.from)} รับ ${where(s, m.to)}`).join('; ')
    const by = tr.by ? (tr.by === 'host' ? 'ผู้จัด' : name(s, tr.by)) : '⭐ Wayneday แนะนำ'
    out.push([String(i + 1), STATUS[tr.status], text, tr.agreed.map((id) => name(s, id)).join(', '), tr.inPerson ? 'แลกกันเอง' : by, tr.inPerson ? '' : MATCH[tradeMatch(s.config, s.responses, tr.moves)]])
  })
  if (!list.length) out.push(['', '', 'ยังไม่มีการแลก', '', '', ''])
  // Everything that differs from the school's roster once the agreed trades are made, for the coordinator.
  const school = s.config.baseline?.students ?? []
  const planned = tradesBetween(school, plannedStudents(s))
  out.push(['', '', '', '', '', ''], ['', 'รวมการเปลี่ยนจากตารางของคณะ (แลกแล้ว + ตกลงแล้ว)', '', '', '', ''])
  planned.forEach((tr, i) => out.push([String(i + 1), '', tr.moves.map((m) => `${name(s, m.memberId)} ให้ ${where(s, m.from)} รับ ${where(s, m.to)}`).join('; '), '', '', '']))
  return out
}

/** The trade board: shifts people announced they want to trade out or in, open ones first, newest first. */
export function boardSheet(s: Sess): string[][] {
  const now = workingStudents(s)
  const shiftOf = (id: string) => s.config.shifts.find((sh) => sh.id === id)
  const out: string[][] = [['#', 'ประกาศ', 'ชื่อ', 'เวร', 'ข้อความ', 'ประกาศเมื่อ', 'สถานะ', 'ตอนนี้ใครอยู่เวรนี้']]
  const rows = (s.posts ?? []).map((p) => ({ p, state: p.closedAt ? 'ปิดแล้ว' : postDone(s, p, now) ? '✅ แลกแล้ว' : '📣 เปิดอยู่' }))
  rows.sort((a, b) => Number(b.state.startsWith('📣')) - Number(a.state.startsWith('📣')) || b.p.createdAt - a.p.createdAt)
  rows.forEach(({ p, state }, i) => {
    const sh = shiftOf(p.shiftId)
    const when = new Date(p.createdAt + 7 * 3600_000)
    const on = now.filter((x) => x.date === p.date && x.shiftId === p.shiftId).map((x) => name(s, x.memberId))
    out.push([
      String(i + 1),
      p.kind === 'out' ? '⬆️ อยากแลกออก' : '⬇️ อยากได้เวรนี้',
      name(s, p.memberId),
      `${thaiDay(p.date)} ${sh ? times(sh.start, sh.end) : ''}`,
      p.text ?? '',
      `${when.getUTCDate()}/${when.getUTCMonth() + 1} ${String(when.getUTCHours()).padStart(2, '0')}.${String(when.getUTCMinutes()).padStart(2, '0')}`,
      state,
      on.join(', '),
    ])
  })
  if (!rows.length) out.push(['', '', 'ยังไม่มีใครประกาศ', '', '', '', '', ''])
  return out
}

/**
 * Every student shift as it stands, one row each (for a Sheet's own views, e.g. a person's calendar next to their
 * lectures): a numeric date key (20261201), the day in Thai, name, time, place, ↺ when it isn't the school's.
 */
export function shiftsSheet(s: Sess): string[][] {
  const now = workingStudents(s)
  // How many of each place each person had in the school's roster (a fixture can hold the same place twice).
  const school = new Map<string, number>()
  for (const x of s.config.baseline?.students ?? []) school.set(`${x.memberId}|${x.date}|${x.shiftId}|${x.requirementId}`, (school.get(`${x.memberId}|${x.date}|${x.shiftId}|${x.requirementId}`) ?? 0) + 1)
  const fromSchool = (k: string) => {
    const n = school.get(k) ?? 0
    if (n > 0) school.set(k, n - 1)
    return n > 0
  }
  const out: string[][] = [['วันที่ (key)', 'วัน', 'ชื่อ', 'เวลา', 'จุด', 'แลกแล้ว']]
  const sorted = [...now].sort((a, b) => (a.date + a.shiftId + name(s, a.memberId)).localeCompare(b.date + b.shiftId + name(s, b.memberId)))
  for (const x of sorted) {
    const shift = s.config.shifts.find((sh) => sh.id === x.shiftId)
    const job = s.config.jobs.find((j) => j.id === shift?.requirements.find((r) => r.id === x.requirementId)?.jobId)?.name ?? ''
    out.push([x.date.replace(/-/g, ''), thaiDay(x.date), name(s, x.memberId), shift ? times(shift.start, shift.end) : '', job, fromSchool(`${x.memberId}|${x.date}|${x.shiftId}|${x.requirementId}`) ? '' : CHANGED])
  }
  return out
}

/**
 * The changes from the school's roster as the school asks for them, one swap per line: "[name] อยู่เวร [place] [day]
 * [time] ขอแลกเวรกับ [name] อยู่เวร …". A trade of three or more people is written as person-to-person swaps made in
 * turn that end the same way (the first person swaps with the second, the second then swaps what they got with the
 * third, and so on), kept together as one numbered set.
 */
export function schoolRequests(config: SessionConfig, trades: Trade[]): { n: number; lines: string[] }[] {
  const name = (id: string) => config.members.find((m) => m.id === id)?.name ?? '?'
  const at = (x: StudentAssignment) => {
    const shift = config.shifts.find((sh) => sh.id === x.shiftId)
    const job = config.jobs.find((j) => j.id === shift?.requirements.find((r) => r.id === x.requirementId)?.jobId)?.name ?? ''
    return `${job ? `${job} ` : ''}${thaiDay(x.date)} ${shift ? times(shift.start, shift.end) : ''}`.trim()
  }
  const line = (a: string, x: StudentAssignment, b: string, y: StudentAssignment) => `${name(a)} อยู่เวร ${at(x)} ขอแลกเวรกับ ${name(b)} อยู่เวร ${at(y)}`
  return trades.map((tr, i) => {
    // Put the moves in order: each one takes what the next one gives.
    const ordered = [tr.moves[0]]
    while (ordered.length < tr.moves.length) {
      const last = ordered[ordered.length - 1]
      const next = tr.moves.find((m) => !ordered.includes(m) && placeKey(m.from) === placeKey(last.to))
      if (!next) break
      ordered.push(next)
    }
    if (ordered.length !== tr.moves.length) return { n: i + 1, lines: tr.moves.map((m) => `${name(m.memberId)} ให้ ${at(m.from)} รับ ${at(m.to)}`) }
    const first = ordered[0].from
    return { n: i + 1, lines: ordered.slice(0, -1).map((m, k) => line(m.memberId, first, ordered[k + 1].memberId, ordered[k + 1].from)) }
  })
}

/** The swaps to send the school, numbered (a set of swaps for a trade of three or more: 3.1, 3.2 …). */
export function schoolSheet(s: Sess): string[][] {
  const school = s.config.baseline?.students ?? []
  const sets = schoolRequests(s.config, tradesBetween(school, workingStudents(s)))
  const out: string[][] = [['#', `สรุปการแลกเวร ${s.config.title} (เทียบกับตารางของคณะ)`]]
  for (const set of sets) {
    if (set.lines.length === 1) out.push([String(set.n), set.lines[0]])
    else set.lines.forEach((l, k) => out.push([`${set.n}.${k + 1}`, l]))
  }
  if (!sets.length) out.push(['', 'ยังไม่มีการแลก'])
  out.push(['', ''], ['', `รวม ${sets.length} รายการ · ข้อ x.1, x.2 … คือการแลกหลายคนชุดเดียวกัน เขียนเป็นการแลกทีละคู่ตามลำดับ ได้ผลเหมือนกัน`])
  return out
}

/**
 * For the school, after a list already sent: only what changed since `since` (ms), oldest first, numbered from
 * `from` — each trade made since then (a trade of three or more as swaps in turn: 21.1, 21.2 …), and a trade made
 * before that was undone since (so the school can put it back).
 */
export function schoolSinceSheet(s: Sess, since: number, from = 1): string[][] {
  const bkk = (ms: number) => {
    const d = new Date(ms + 7 * 3600_000)
    return `${d.getUTCDate()}/${d.getUTCMonth() + 1} ${String(d.getUTCHours()).padStart(2, '0')}.${String(d.getUTCMinutes()).padStart(2, '0')}`
  }
  type Ev = { at: number; lines: string[] }
  const events: Ev[] = []
  for (const tr of s.trades ?? []) {
    const made = tr.resolvedAt ?? 0
    if (tr.status === 'done' && made > since) {
      events.push({ at: made, lines: schoolRequests(s.config, [{ moves: tr.moves }])[0].lines })
    }
    // Sent already (made before), undone since: ask the school to put it back.
    if (tr.status === 'undone' && made <= since && (tr.undoneAt ?? 0) > since) {
      events.push({ at: tr.undoneAt!, lines: schoolRequests(s.config, [{ moves: tr.moves }])[0].lines.map((l) => `ยกเลิกการแลก (กลับเป็นเหมือนเดิม): ${l}`) })
    }
  }
  events.sort((a, b) => a.at - b.at)
  const out: string[][] = [['#', `การแลกใหม่หลัง ${bkk(since)} (ยังไม่ได้ส่งคณะ) เรียงตามเวลา`, 'แลกเมื่อ']]
  events.forEach((e, i) => {
    const n = from + i
    if (e.lines.length === 1) out.push([String(n), e.lines[0], bkk(e.at)])
    else e.lines.forEach((l, k) => out.push([`${n}.${k + 1}`, l, k === 0 ? bkk(e.at) : '']))
  })
  if (!events.length) out.push(['', 'ยังไม่มีการแลกใหม่', ''])
  return out
}

/** Rows as CSV (quoted where needed). */
export function toCsv(rows: string[][]): string {
  const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)
  return rows.map((r) => r.map(cell).join(',')).join('\r\n') + '\r\n'
}
