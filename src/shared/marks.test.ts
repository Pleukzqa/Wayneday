import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adjustRoster } from './adjust.ts'
import { blank, erWeek, schoolGrid } from './fixtures.ts'
import { configFromImport, readRosterGrid } from './importRoster.ts'
import { arrangeStudents, avoidLevel, studentCellIssues, placeKey } from './students.ts'
import { buildAiPrompt } from './ai.ts'
import { CANT, cantWork, DEFAULT_RESPONSE, markOn, marksOn, missingReasons, setMark, type MemberResponse } from './types.ts'

const resp = (o: Partial<MemberResponse>): MemberResponse => ({ ...DEFAULT_RESPONSE, ...o })

test('marks per shift: one shift, the whole day, and one shift of a day that was marked whole', () => {
  let r = resp({})
  r = setMark(r, '2026-12-08', 'eve', CANT)
  assert.ok(cantWork(r, '2026-12-08', 'eve'))
  assert.ok(!cantWork(r, '2026-12-08', 'day'), 'the day shift is still free')
  assert.equal(markOn(r, '2026-12-08'), 0, 'not the whole day')
  r = setMark(r, '2026-12-08', 'day', 2)
  assert.equal(avoidLevel(r, '2026-12-08', 'day'), 2)
  assert.equal(avoidLevel(r, '2026-12-08', 'eve'), 0, '✕ is a rule, not an avoid level')
  assert.deepEqual(missingReasons(r), ['2026-12-08'], 'one reason for the day')
  // The whole day replaces the shifts' marks…
  r = setMark(r, '2026-12-08', undefined, 3)
  assert.deepEqual(marksOn(r, '2026-12-08'), [{ level: 3 }])
  assert.equal(avoidLevel(r, '2026-12-08', 'eve'), 3, 'a whole-day mark counts on every shift')
  // …and marking one shift of it keeps the day's mark on the others.
  r = setMark(r, '2026-12-08', 'eve', 0, ['day', 'eve'])
  assert.equal(markOn(r, '2026-12-08', 'eve'), 0)
  assert.equal(markOn(r, '2026-12-08', 'day'), 3)
  r = setMark(r, '2026-12-08', undefined, 0)
  assert.deepEqual(marksOn(r, '2026-12-08'), [])
})

test('marks per shift: the arranger keeps off a ✕ evening but may use the day shift; the AI prompt says which', () => {
  const c = erWeek()
  c.exams = []
  c.students = { ...c.students, auto: false, shiftsPerStudent: 3 }
  for (const s of c.shifts) s.requirements = s.requirements.map((q) => ({ ...q, min: 0 }))
  const days = ['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-26', '2026-12-27']
  // s0 can't do any evening, and would really rather not do the days.
  let r = resp({ minInterval: 0 })
  for (const d of days) r = setMark(setMark(r, d, 'eve', CANT), d, 'day', 1)
  for (let seed = 1; seed <= 3; seed++) {
    const a = arrangeStudents(c, { s0: r }, [], seed, 4000)
    assert.ok(a.ok)
    if (!a.ok) return
    assert.ok(!a.students.some((x) => x.memberId === 's0' && x.shiftId === 'eve' && days.includes(x.date)))
  }
  const issues = studentCellIssues(c, { s0: r }, [{ date: days[0], shiftId: 'eve', requirementId: 'p', memberId: 's0' }])
  assert.match(issues.get(placeKey({ date: days[0], shiftId: 'eve', requirementId: 'p' }))?.join() ?? '', /can’t do this shift/)
  assert.match(buildAiPrompt(c, { s0: r }), /UNAVAILABLE on 2026-12-21 Evening only/)
})

test('marks per shift: fewest changes trades away just the marked shift', () => {
  const c = configFromImport(blank(), readRosterGrid(schoolGrid()), {}, 'school.xlsx', 1)
  const base = c.baseline!.students
  const me = c.members[0].id
  const x = base.find((s) => s.memberId === me)!
  const opts = adjustRoster(c, { [me]: setMark(resp({}), x.date, x.shiftId, 3) }, { students: base }, { likeForLike: false })
  assert.ok(opts.length > 0)
  assert.ok(!opts[0].students.some((s) => s.memberId === me && s.date === x.date && s.shiftId === x.shiftId))
  assert.equal(opts[0].left.days[3], 0)
})
