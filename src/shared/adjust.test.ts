import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adjustRoster, examLoad, needsSchool, rosterDiff, tradeLines, tradesBetween } from './adjust.ts'
import { configFromImport, gridFromText, importCounts, parseDayMonth, parseTimes, readRosterGrid, type Grid } from './importRoster.ts'
import { studentCellIssues, studentResponse } from './students.ts'
import { DEFAULT_RESPONSE, DEFAULT_STUDENTS, type MemberResponse, type SessionConfig } from './types.ts'

const DAYS = ['จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์', 'อาทิตย์']
const NAMES = ['Anong Kaew', 'Boon Chai', 'Chana Dee', 'Duan Fah', 'Ekk Rat', 'Fon Sai']

/**
 * A school-style sheet, two weeks from Mon 7 Dec 2026, six synthetic students: day 08–16 (Thursday split 08–12 /
 * 12–16) and evening 16–24; two places; a class merged down Tuesday day for everyone; SDL; week 1's title is wrong.
 */
function schoolGrid(): Grid {
  const grid: Grid = [['ตาราง Rotation กลุ่มทดสอบ']]
  const dutyFor = (w: number, s: number, col: number): string => {
    // Columns: 0 Mon D, 1 Mon E, 2 Tue D, 3 Tue E, 4 Wed D, 5 Wed E, 6 Thu AM, 7 Thu PM, 8 Thu E, 9 Fri D, 10 Fri E, 11 Sat D, 12 Sat E, 13 Sun D, 14 Sun E
    if (col === 2) return 'เรียน Grand round' // a class, everyone, Tuesday daytime
    const pattern: Record<number, number[]> = {
      // student -> columns on duty, week 1 (week 2 shifts the groups round)
      0: [0, 5, 12],
      1: [0, 5, 12],
      2: [1, 8, 13],
      3: [1, 8, 13],
      4: [6, 7, 10, 14],
      5: [6, 7, 10, 14],
    }
    const who = (s + w * 2) % 6
    if (!pattern[who].includes(col)) return col === 4 && s % 2 ? 'SDL' : ''
    return col === 0 || col === 6 || col === 7 ? 'ER-Trauma' : 'ER-NonT'
  }
  for (let w = 0; w < 2; w++) {
    const d0 = 7 + w * 7
    grid.push([], ['', '', '', '', '', `กลุ่ม T (wk ${w + 1}) (${w === 0 ? '2 - 8' : `${d0} - ${d0 + 6}`} ธ.ค. 69)`])
    const header: string[] = ['ชื่อ-นามสกุล', '', '', '', '']
    const times: string[] = ['', '', '', '', '']
    DAYS.forEach((day, i) => {
      const label = `${day}  ${d0 + i}  ธ.ค.`
      if (i === 3) {
        header.push(label, label, label)
        times.push('8.00-12.00', '12.00-16.00', '16.00-24.00')
      } else {
        header.push(label, label)
        times.push('08.00-16.00', '16.00-24.00')
      }
    })
    grid.push(header, times)
    NAMES.forEach((n, s) => {
      const [first, last] = n.split(' ')
      grid.push([s + 1, `TX${101 + s}`, s % 2 ? 'นางสาว' : 'นาย', first, last, ...Array.from({ length: 15 }, (_, c) => dutyFor(w, s, c))])
    })
  }
  return grid
}

const blank = (): SessionConfig => ({
  title: 'ER',
  rosterMode: 'hospital',
  duty: [],
  presentationOverrides: [],
  startDate: '2026-12-01',
  endDate: '2026-12-01',
  holidays: [],
  jobs: [],
  shifts: [],
  overrides: [],
  members: [],
  students: { ...DEFAULT_STUDENTS, points: { on: true, weekday: 1, weekend: 2 } },
  presentations: [],
  extraConditions: '',
})

const resp = (o: Partial<MemberResponse>): MemberResponse => ({ ...DEFAULT_RESPONSE, ...o })

test('reading a school roster: Thai dates and times, merged classes, split Thursday joined, wrong week title noticed', () => {
  assert.deepEqual(parseDayMonth('พฤหัสบดีที่  10  ธ.ค.'), { day: 10, month: 11 })
  assert.deepEqual(parseDayMonth('Mon 30 Nov'), { day: 30, month: 10 })
  assert.equal(parseDayMonth('08.00-16.00'), null)
  assert.deepEqual(parseTimes('16.00-24.00'), ['16:00', '00:00'])
  assert.deepEqual(parseTimes('8:00 – 12:00'), ['08:00', '12:00'])
  const imp = readRosterGrid(schoolGrid(), 2020)
  assert.equal(imp.people.length, 6)
  assert.deepEqual(imp.people[0], { key: 'TX101', code: 'TX101', name: 'Anong Kaew' }, 'titles and row numbers left out')
  assert.equal(imp.columns[0].date, '2026-12-07', 'the year comes from “ธ.ค. 69” (Buddhist era), not the fallback')
  // Thursday 08–12 and 12–16 always hold the same: one 08–16 column.
  assert.ok(imp.columns.some((c) => c.date === '2026-12-10' && c.start === '08:00' && c.end === '16:00'))
  assert.ok(!imp.columns.some((c) => c.start === '12:00'))
  assert.equal(imp.columns.length, 28)
  const kind = Object.fromEntries(imp.values.map((v) => [v.value, v.kind]))
  assert.deepEqual(kind, { 'ER-NonT': 'duty', 'ER-Trauma': 'duty', 'เรียน Grand round': 'busy', SDL: 'free' })
  assert.equal(imp.warnings.length, 1)
  assert.match(imp.warnings[0], /2 - 8 ธ\.ค\..*2026-12-07/)
  // Pasted from a spreadsheet (tabs) reads the same.
  const pasted = gridFromText(schoolGrid().map((r) => r.map((x) => x ?? '').join('\t')).join('\n'))
  assert.equal(readRosterGrid(pasted).cells.length, imp.cells.length)
  const counts = importCounts(imp, {})
  assert.equal(counts[0].total, 6)
  assert.equal(counts[0].byPlace['ER-Trauma'] + counts[0].byPlace['ER-NonT'] + counts[0].outOfHours, 6)
})

test('an imported roster becomes the setup and the baseline: exact numbers per date, busy times, no rule broken', () => {
  const imp = readRosterGrid(schoolGrid())
  const c = configFromImport(blank(), imp, {}, 'school.xlsx', 1)
  assert.equal(c.startDate, '2026-12-07')
  assert.equal(c.endDate, '2026-12-20')
  assert.deepEqual(c.jobs.map((j) => j.name).sort(), ['ER-NonT', 'ER-Trauma'])
  assert.deepEqual(c.shifts.map((s) => s.name), ['08:00–16:00', '16:00–24:00'])
  assert.equal(c.baseline?.students.length, imp.cells.filter((x) => x.value.startsWith('ER')).length)
  assert.equal(c.members.filter((m) => m.type === 'student').length, 6)
  assert.ok(c.members[0].busy?.some((b) => b.label === 'เรียน Grand round' && b.date === '2026-12-08'))
  assert.equal(c.noDuty, true)
  // The school's own roster breaks nothing: its gaps are allowed (never closer than the school put them).
  assert.deepEqual([...studentCellIssues(c, {}, c.baseline!.students)], [])
  assert.equal(studentResponse(c, {}, c.members[0].id).minInterval <= 2, true)
  // Exams: the shift during one has to go back to the school.
  c.exams = [{ id: 'e', name: 'MCQ', date: '2026-12-10', start: '08:00', end: '12:00', weight: 2 }]
  const school = needsSchool(c, c.baseline!.students)
  assert.equal(school.length, 1)
  assert.equal(school[0].names.length, 2)
})

test('fewest changes: ✕ and !!! met by trades, places untouched, each person’s own order respected', () => {
  const c = configFromImport(blank(), readRosterGrid(schoolGrid()), {}, 'school.xlsx', 1)
  const base = c.baseline!.students
  const id = (i: number) => c.members[i].id
  const datesOf = (i: number) => base.filter((x) => x.memberId === id(i)).map((x) => x.date)
  const responses = {
    [id(0)]: resp({ unavailable: [datesOf(0)[1]] }),
    [id(2)]: resp({ avoid: [{ date: datesOf(2)[0], level: 3 }] }),
  }
  const opts = adjustRoster(c, responses, { students: base }, { likeForLike: false })
  assert.ok(opts.length >= 1)
  const first = opts[0]
  assert.equal(first.left.days[0], 0, 'no ✕ left')
  assert.equal(first.left.days[3], 0, 'no !!! left')
  assert.ok(first.trades.length >= 1 && first.trades.length <= 3, `${first.trades.length} trades`)
  // The places are exactly the school's: same dates, shifts and places, same number in each.
  const places = (xs: typeof base) => xs.map((x) => `${x.date}|${x.shiftId}|${x.requirementId}`).sort().join()
  assert.equal(places(first.students), places(base))
  assert.ok(!first.students.some((x) => x.memberId === id(0) && x.date === datesOf(0)[1]))
  // The diff reads back as trades covering every change (two swaps in a row may read as one three-way trade).
  const read = tradesBetween(base, first.students)
  assert.ok(read.length >= 1 && read.length <= first.trades.length)
  assert.equal(read.reduce((n, tr) => n + tr.moves.length, 0), rosterDiff(base, first.students).left.length)
  assert.match(tradeLines(c, first.trades)[0], /↔|→/)

  // A ! (would rather not) is met when nobody minds…
  const askedOff = datesOf(4)[0]
  const rather = { [id(4)]: resp({ avoid: [{ date: askedOff, level: 1 }] }) }
  const moved = adjustRoster(c, rather, { students: base }, { likeForLike: false })
  assert.ok(moved.length && !moved[0].students.some((x) => x.memberId === id(4) && x.date === askedOff), 'a ! is met when nobody minds')
  // …but not when everyone else puts keeping their own shifts first and the host puts fewest trades first.
  const stubborn = Object.fromEntries(c.members.map((m) => [m.id, resp({ priorities: ['keep', 'days', 'exams', 'spacing', 'fair'] })]))
  stubborn[id(4)] = resp({ avoid: [{ date: askedOff, level: 1 }] })
  const kept = adjustRoster({ ...c, priorities: ['trades', 'requests', 'fair', 'examWeek'] }, stubborn, { students: base }, { likeForLike: false })
  assert.ok(kept.every((o) => o.students.some((x) => x.memberId === id(4) && x.date === askedOff)))
})

test('fewest changes: like-for-like keeps everyone’s counts by kind; exam-week load evens out when the host asks', () => {
  const c = configFromImport(blank(), readRosterGrid(schoolGrid()), {}, 'school.xlsx', 1)
  c.exams = [{ id: 'e', name: 'OSCE', date: '2026-12-21', start: '08:00', end: '16:00', weight: 3 }]
  const base = c.baseline!.students
  const heavyApart = (xs: typeof base) => {
    const load = examLoad(c, xs)
    const hs = c.members.map((m) => load.get(m.id)?.heavy ?? 0)
    return Math.max(...hs) - Math.min(...hs)
  }
  const before = heavyApart(base)
  const opts = adjustRoster({ ...c, priorities: ['examWeek', 'requests', 'trades', 'fair'] }, {}, { students: base }, { likeForLike: false })
  if (before > 1) {
    assert.ok(opts.length > 0)
    assert.ok(heavyApart(opts[opts.length - 1].students) < before)
  }
  // Like for like: every student's number of each kind of shift stays as the school set it.
  const r = resp({ avoid: [{ date: base[0].date, level: 3 }] })
  const like = adjustRoster(c, { [base[0].memberId]: r }, { students: base }, { likeForLike: true })
  const kinds = (xs: typeof base) =>
    c.members
      .map((m) => xs.filter((x) => x.memberId === m.id).map((x) => `${x.requirementId}|${x.shiftId}|${[0, 6].includes(new Date(x.date).getUTCDay())}`).sort().join())
      .join(';')
  for (const o of like) assert.equal(kinds(o.students), kinds(base))
})
