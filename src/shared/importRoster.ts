// Reading a roster someone else made (e.g. the school's spreadsheet) so Wayneday can change it as little as possible.
//
// The layout it reads: one block per week, each with a row of dates ("จันทร์ 30 พ.ย.", "Mon 30 Nov"), a row of times
// under them ("08.00-16.00"), then one row per person (code, title, names) with what they do in each column
// ("ER-Trauma", "SDL", a class…). Merged cells are read as filled in (a class merged down a column is everyone's).

import { addDays, dayDiff, weekday } from './dates.ts'
import { t } from './i18n.ts'
import type { Baseline, BusyTime, DateOverride, Job, Member, SessionConfig, ShiftSlot, StudentAssignment } from './types.ts'

export type Grid = (string | number | null | undefined)[][]

/** A cell's kind: a duty place (a shift), busy with something else (a class, an exam), or free time (e.g. SDL). */
export type ValueKind = 'duty' | 'busy' | 'free'

export interface ImportedRoster {
  people: { key: string; code: string; name: string }[]
  /** One column per date and time range, after joining split columns that never differ (08–12 + 12–16). */
  columns: { date: string; start: string; end: string }[]
  /** What each person does in each column (empty cells left out). */
  cells: { person: number; col: number; value: string }[]
  /** Every distinct value, how often it appears, and a guess at its kind. */
  values: { value: string; count: number; kind: ValueKind }[]
  warnings: string[]
}

const TH_MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']
const TH_FULL = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม']
const EN_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const TITLES = new Set(['นาย', 'นางสาว', 'นาง', 'น.ส.', 'ด.ช.', 'ด.ญ.', 'mr', 'mr.', 'ms', 'ms.', 'mrs', 'mrs.', 'miss', 'dr', 'dr.'])

const text = (v: unknown) => (v === null || v === undefined ? '' : String(v)).replace(/\s+/g, ' ').trim()
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const MONTH_RE = new RegExp(`(${[...TH_FULL, ...TH_MONTHS].map(esc).join('|')}|${EN_MONTHS.join('|')})[a-z]*\\.?`, 'i')

function monthOf(token: string): number {
  const lower = token.toLowerCase()
  let i = TH_FULL.findIndex((m) => token.startsWith(m))
  if (i < 0) i = TH_MONTHS.findIndex((m) => token.startsWith(m))
  if (i < 0) i = EN_MONTHS.findIndex((m) => lower.startsWith(m))
  return i
}

/** "จันทร์ 30 พ.ย." / "Mon 30 Nov" / "30 Nov" → day and month (0–11); null when it isn't a date. */
export function parseDayMonth(s: string): { day: number; month: number } | null {
  const m = new RegExp(`(\\d{1,2})\\s*${MONTH_RE.source}`, 'i').exec(s)
  if (!m) return null
  const day = Number(m[1])
  const month = monthOf(m[2])
  return day >= 1 && day <= 31 && month >= 0 ? { day, month } : null
}

/** "08.00-16.00", "8:00 – 12:00" → ["08:00", "16:00"]; 24:00 becomes 00:00 (midnight, the next day). */
export function parseTimes(s: string): [string, string] | null {
  const m = /(\d{1,2})[.:](\d{2})\s*[-–—]\s*(\d{1,2})[.:](\d{2})/.exec(s)
  if (!m) return null
  const hm = (h: string, mm: string) => `${String(Number(h) % 24).padStart(2, '0')}:${mm}`
  return [hm(m[1], m[2]), hm(m[3], m[4])]
}

/** The year the sheet's dates are in: from a "พ.ย. 69" / "Nov 2026" anywhere in it (Buddhist years converted). */
function sheetYear(grid: Grid, fallback: number): number {
  for (const row of grid) {
    for (const cell of row) {
      const m = new RegExp(`${MONTH_RE.source}\\s*(\\d{2,4})\\b`, 'i').exec(text(cell))
      if (!m) continue
      const y = Number(m[2])
      if (y < 100) return y >= 40 ? 2500 + y - 543 : 2000 + y
      return y > 2400 ? y - 543 : y
    }
  }
  return fallback
}

const iso = (y: number, month: number, day: number) => `${y}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`

/** Guess what a value is: classes, exams and time off are busy, SDL is free time, anything else is a duty place. */
function guessKind(value: string, wholeColumn: boolean): ValueKind {
  if (/\b(sdl|self[- ]?directed|free)\b|ว่าง/i.test(value)) return 'free'
  if (/เรียน|สอบ|ประชุม|หยุด|ลา\b|\boff\b|class|lecture|exam|conference|meeting|leave|holiday/i.test(value)) return 'busy'
  // Something everyone does at once (merged down the column) isn't a place to share out.
  return wholeColumn ? 'busy' : 'duty'
}

/**
 * Read a roster grid (rows of cells, merged cells filled in). `year` is used when the sheet never says which
 * year its dates are in.
 */
export function readRosterGrid(grid: Grid, year = new Date().getFullYear()): ImportedRoster {
  const warnings: string[] = []
  const y0 = sheetYear(grid, year)
  const people: ImportedRoster['people'] = []
  const personIndex = new Map<string, number>()
  type Col = { date: string; start: string; end: string }
  const rawCols: Col[] = []
  const colIndex = new Map<string, number>()
  const raw: { person: number; col: number; value: string }[] = []
  let lastMonth = -1
  let year_ = y0

  for (let r = 0; r < grid.length - 1; r++) {
    const row = grid[r] ?? []
    // A row of dates, with a row of times under it.
    const dates: { col: number; day: number; month: number }[] = []
    row.forEach((cell, c) => {
      const d = parseDayMonth(text(cell))
      if (d && !parseTimes(text(cell))) dates.push({ col: c, ...d })
    })
    if (dates.length < 2) continue
    const times = (grid[r + 1] ?? []).map((cell) => parseTimes(text(cell)))
    if (times.filter(Boolean).length < 2) continue
    // Each time column belongs to the nearest date at or to the left of it.
    const blockCols = new Map<number, number>()
    let firstTimeCol = Infinity
    const isoOf = (d: { day: number; month: number }) => {
      if (lastMonth >= 0 && d.month < lastMonth && lastMonth - d.month > 6) year_++
      lastMonth = d.month
      return iso(year_, d.month, d.day)
    }
    const dateIso = new Map(dates.map((d) => [d.col, '']))
    for (const d of dates) dateIso.set(d.col, isoOf(d))
    times.forEach((tm, c) => {
      if (!tm) return
      const owner = [...dates].reverse().find((d) => d.col <= c)
      if (!owner) return
      firstTimeCol = Math.min(firstTimeCol, c)
      const col = { date: dateIso.get(owner.col)!, start: tm[0], end: tm[1] }
      const key = `${col.date}|${col.start}|${col.end}`
      if (!colIndex.has(key)) {
        colIndex.set(key, rawCols.length)
        rawCols.push(col)
      }
      blockCols.set(c, colIndex.get(key)!)
    })
    // A week title above it, e.g. "(wk 1) (2 - 8 พ.ย. 69)", that disagrees with the dates.
    const weekDates = [...new Set([...blockCols.values()].map((i) => rawCols[i].date))].sort()
    for (let up = r - 1; up >= Math.max(0, r - 3); up--) {
      for (const cell of grid[up] ?? []) {
        const m = new RegExp(`\\(\\s*(\\d{1,2})\\s*[-–]\\s*(\\d{1,2})\\s*${MONTH_RE.source}`, 'i').exec(text(cell))
        if (!m) continue
        const month = monthOf(m[3])
        const said = Number(m[1])
        const first = weekDates[0]
        if (first && (Number(first.slice(8)) !== said || Number(first.slice(5, 7)) - 1 !== month)) {
          warnings.push(t('A week’s title says “{said}”, but its dates run {from} to {to}; the dates are used.', { said: m[0].replace(/^\(\s*/, ''), from: first, to: weekDates[weekDates.length - 1] }))
        }
      }
    }
    // People: the rows below, until a blank row after them or the next block.
    let found = 0
    for (let p = r + 2; p < grid.length; p++) {
      const pr = grid[p] ?? []
      if (pr.some((cell) => parseDayMonth(text(cell))) && (grid[p + 1] ?? []).some((cell) => parseTimes(text(cell)))) break
      if (pr.every((cell) => !text(cell))) {
        if (found) break
        continue
      }
      const left = pr.slice(0, firstTimeCol).map(text).filter(Boolean)
      const code = left.find((x) => /^[A-Za-z]{1,4}\d{2,}$/.test(x)) ?? ''
      const nameParts = left.filter((x) => x !== code && !/^\d+$/.test(x) && !TITLES.has(x.toLowerCase()))
      const name = nameParts.join(' ')
      if (!name && !code) continue
      found++
      const key = code || name
      if (!personIndex.has(key)) {
        personIndex.set(key, people.length)
        people.push({ key, code, name: name || code })
      }
      const person = personIndex.get(key)!
      for (const [c, col] of blockCols) {
        const value = text(pr[c])
        if (value) raw.push({ person, col, value })
      }
    }
  }
  if (!rawCols.length) return { people, columns: [], cells: [], values: [], warnings: [t('No dates with times under them were found.'), ...warnings] }

  // Join a date's split columns (e.g. 08–12 and 12–16) where nobody's cell differs between them.
  const at = new Map(raw.map((x) => [`${x.person}|${x.col}`, x.value]))
  const order = rawCols.map((_, i) => i).sort((a, b) => (rawCols[a].date + rawCols[a].start).localeCompare(rawCols[b].date + rawCols[b].start))
  const target = new Map<number, number>()
  const columns: Col[] = []
  for (const i of order) {
    const prev = columns.length ? columns[columns.length - 1] : null
    const prevRaw = [...target.entries()].filter(([, ti]) => ti === columns.length - 1).map(([ri]) => ri)
    const same =
      prev &&
      prev.date === rawCols[i].date &&
      prev.end === rawCols[i].start &&
      people.every((_, p) => prevRaw.every((ri) => (at.get(`${p}|${ri}`) ?? '') === (at.get(`${p}|${i}`) ?? ''))) &&
      people.some((_, p) => at.get(`${p}|${i}`))
    if (same) {
      prev.end = rawCols[i].end
      target.set(i, columns.length - 1)
    } else {
      columns.push({ ...rawCols[i] })
      target.set(i, columns.length - 1)
    }
  }
  const seen = new Set<string>()
  const cells: ImportedRoster['cells'] = []
  for (const x of raw) {
    const col = target.get(x.col)!
    const k = `${x.person}|${col}`
    if (seen.has(k)) continue
    seen.add(k)
    cells.push({ person: x.person, col, value: x.value })
  }
  // Values, with whether one ever fills a whole column (everyone at once).
  const counts = new Map<string, number>()
  for (const x of cells) counts.set(x.value, (counts.get(x.value) ?? 0) + 1)
  const whole = new Set<string>()
  columns.forEach((_, ci) => {
    const here = cells.filter((x) => x.col === ci)
    if (here.length === people.length && people.length > 1 && new Set(here.map((x) => x.value)).size === 1) whole.add(here[0].value)
  })
  const values = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([value, count]) => ({ value, count, kind: guessKind(value, whole.has(value)) }))
  return { people, columns, cells, values, warnings: [...new Set(warnings)] }
}

/** Rows of cells from text pasted out of Excel or Google Sheets (tabs), or a CSV. */
export function gridFromText(s: string): Grid {
  const lines = s.replace(/\r\n?/g, '\n').split('\n')
  const tab = lines.some((l) => l.includes('\t'))
  return lines.map((l) => (tab ? l.split('\t') : l.split(',')).map((x) => x.trim()))
}

/** Each person's shifts, counted the way schools tend to: by place in the daytime on weekdays, and out of hours. */
export function importCounts(imp: ImportedRoster, kinds: Record<string, ValueKind>, holidays: string[] = []) {
  const duty = (v: string) => (kinds[v] ?? imp.values.find((x) => x.value === v)?.kind) === 'duty'
  const places = [...new Set(imp.cells.filter((x) => duty(x.value)).map((x) => x.value))]
  return imp.people.map((_, p) => {
    const mine = imp.cells.filter((x) => x.person === p && duty(x.value))
    const byPlace = Object.fromEntries(places.map((v) => [v, 0]))
    let outOfHours = 0
    for (const x of mine) {
      const col = imp.columns[x.col]
      const wd = weekday(col.date)
      if (wd === 0 || wd === 6 || holidays.includes(col.date) || col.start >= '16:00' || col.start < '06:00') outOfHours++
      else byPlace[x.value]++
    }
    return { byPlace, outOfHours, total: mine.length }
  })
}

const slug = (s: string, taken: Set<string>) => {
  const base = s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'x'
  let id = base
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`
  taken.add(id)
  return id
}

/**
 * The setup and starting roster from an imported roster: a place for each duty value, a shift slot for each time
 * range that has duty, each date's numbers exactly as the school set them, busy times for classes and the like, and
 * the school's arrangement kept as the baseline. Students already in Setup are matched by name.
 */
export function configFromImport(
  draft: SessionConfig,
  imp: ImportedRoster,
  kinds: Record<string, ValueKind>,
  source: string,
  now = Date.now(),
): SessionConfig {
  const kindOf = (v: string) => kinds[v] ?? imp.values.find((x) => x.value === v)?.kind ?? 'duty'
  const dutyValues = imp.values.filter((v) => kindOf(v.value) === 'duty').map((v) => v.value)
  const ids = new Set<string>()
  const jobs: Job[] = dutyValues.map((v) => {
    const old = draft.jobs.find((j) => j.name === v)
    if (old) {
      ids.add(old.id)
      return old
    }
    return { id: slug(v, ids), name: v }
  })
  const jobOf = new Map(dutyValues.map((v, i) => [v, jobs[i].id]))
  // Shift slots: one per time range that ever has someone on duty.
  const dutyCells = imp.cells.filter((x) => kindOf(x.value) === 'duty')
  const ranges = [...new Set(dutyCells.map((x) => `${imp.columns[x.col].start}|${imp.columns[x.col].end}`))].sort()
  const slotIds = new Set<string>()
  const shifts: ShiftSlot[] = ranges.map((rg) => {
    const [start, end] = rg.split('|')
    const cols = imp.columns.filter((c) => c.start === start && c.end === end)
    // Each place's most students on one date: its count (each date's own number goes in the calendar).
    const most = (job: string) => Math.max(1, ...cols.map((_, i) => dutyCells.filter((x) => imp.columns[x.col] === cols[i] && jobOf.get(x.value) === job).length))
    return {
      id: slug(`${start.replace(':', '')}-${end.replace(':', '')}`, slotIds),
      name: `${start}–${end === '00:00' ? '24:00' : end}`,
      start,
      end,
      days: [...new Set(cols.map((c) => weekday(c.date)))].sort(),
      requirements: jobs
        .filter((j) => dutyCells.some((x) => cols.includes(imp.columns[x.col]) && jobOf.get(x.value) === j.id))
        .map((j) => ({ id: j.id, jobId: j.id, memberType: 'any' as const, count: most(j.id), min: most(j.id) })),
    }
  })
  const dates = imp.columns.map((c) => c.date).sort()
  const [startDate, endDate] = [dates[0], dates[dates.length - 1]]
  // Every date: the slot runs when someone is on duty in it, with exactly as many in each place as the school set.
  const overrides: DateOverride[] = []
  for (let d = startDate; d <= endDate; d = addDays(d, 1)) {
    for (const s of shifts) {
      const col = imp.columns.findIndex((c) => c.date === d && c.start === s.start && c.end === s.end)
      const here = col < 0 ? [] : dutyCells.filter((x) => x.col === col)
      const counts = Object.fromEntries(s.requirements.map((r) => [r.id, here.filter((x) => jobOf.get(x.value) === r.jobId).length]))
      overrides.push({ date: d, shiftId: s.id, active: here.length > 0, counts })
    }
  }
  // Students: matched by name to those already in Setup, else added.
  const memberIds = new Set(draft.members.map((m) => m.id))
  const kept = draft.members.filter((m) => m.type !== 'student')
  const students: Member[] = imp.people.map((p) => {
    const old = draft.members.find((m) => m.type === 'student' && (m.name === p.name || m.name === p.key))
    const busy: BusyTime[] = imp.cells
      .filter((x) => x.person === imp.people.indexOf(p) && kindOf(x.value) === 'busy')
      .map((x) => ({ date: imp.columns[x.col].date, start: imp.columns[x.col].start, end: imp.columns[x.col].end, label: x.value }))
    const m: Member = { ...(old ?? { id: slug(p.code || `s-${p.name}`, memberIds), name: p.name, type: 'student' as const, jobs: [] }), jobs: [] }
    delete m.busy
    delete m.periods
    return busy.length ? { ...m, busy } : m
  })
  const personId = new Map(imp.people.map((_, i) => [i, students[i].id]))
  const slotOf = (col: number) => shifts.find((s) => s.start === imp.columns[col].start && s.end === imp.columns[col].end)!
  const baseline: Baseline = {
    students: dutyCells.map(
      (x): StudentAssignment => ({ date: imp.columns[x.col].date, shiftId: slotOf(x.col).id, requirementId: jobOf.get(x.value)!, memberId: personId.get(x.person)! }),
    ),
    source,
    importedAt: now,
  }
  return {
    ...draft,
    rosterMode: 'hospital',
    noDuty: true,
    startDate,
    endDate,
    jobs,
    shifts,
    overrides,
    members: [...kept, ...students],
    students: { ...draft.students, auto: true },
    baseline,
  }
}

/** How many days an imported roster covers. */
export const importDays = (imp: ImportedRoster) => {
  const ds = imp.columns.map((c) => c.date).sort()
  return ds.length ? dayDiff(ds[0], ds[ds.length - 1]) + 1 : 0
}

/**
 * Replace the school's roster with another version of it (e.g. an updated one, pasted in Wayneday's roster format):
 * it becomes the baseline every change is counted against, and each date's numbers follow it (a shift runs where
 * someone is on it, with exactly as many in each place).
 */
export function setBaseline(config: SessionConfig, students: StudentAssignment[], source: string, now = Date.now()): SessionConfig {
  const shifts = config.shifts.map((s) => {
    const mostOf = (reqId: string) => {
      const byDate = new Map<string, number>()
      for (const x of students) if (x.shiftId === s.id && x.requirementId === reqId) byDate.set(x.date, (byDate.get(x.date) ?? 0) + 1)
      return Math.max(0, ...byDate.values())
    }
    return {
      ...s,
      days: [...new Set([...s.days, ...students.filter((x) => x.shiftId === s.id).map((x) => weekday(x.date))])].sort(),
      requirements: s.requirements.map((r) => {
        const count = Math.max(1, r.count, mostOf(r.id))
        return { ...r, count, min: Math.max(r.min ?? 0, mostOf(r.id)) }
      }),
    }
  })
  const overrides: DateOverride[] = []
  for (let d = config.startDate; d <= config.endDate; d = addDays(d, 1)) {
    for (const s of shifts.filter((x) => x.requirements.length)) {
      const here = students.filter((x) => x.date === d && x.shiftId === s.id)
      overrides.push({ date: d, shiftId: s.id, active: here.length > 0, counts: Object.fromEntries(s.requirements.map((r) => [r.id, here.filter((x) => x.requirementId === r.id).length])) })
    }
  }
  return { ...config, shifts, overrides, baseline: { students: students.map((x) => ({ ...x })), source, importedAt: now } }
}
