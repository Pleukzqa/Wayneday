import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adjustRoster } from './adjust.ts'
import { blank, erWeek, schoolGrid } from './fixtures.ts'
import { configFromImport, readRosterGrid } from './importRoster.ts'
import { personalCriteria, personalMultipliers, personalOrder } from './priorities.ts'
import { arrangeStudents } from './students.ts'
import { DEFAULT_RESPONSE, type MemberResponse, type StudentAssignment } from './types.ts'

const resp = (o: Partial<MemberResponse>): MemberResponse => ({ ...DEFAULT_RESPONSE, ...o })

test('personal order: only what applies to the roster, and the usual order changes nothing', () => {
  const c = erWeek()
  assert.deepEqual(personalCriteria(c), ['days', 'exams', 'spacing', 'pattern', 'companions'])
  assert.ok(Object.values(personalMultipliers(c)).every((x) => x === 1), 'no order of their own: everything as usual')
  const m = personalMultipliers(c, resp({ priorities: ['companions', 'days'] }))
  assert.ok(m.companions > 1, 'moved up counts more')
  assert.ok(m.days < 1, 'pushed down counts less')
  assert.equal(m.doctors, 1, 'not on this roster: unchanged')
  assert.ok(!personalCriteria(c).includes('doctors'), 'no hospital roster typed in: no residents or staff to vary')
  c.noDuty = false
  c.duty = [{ date: c.startDate, shiftId: 'day', requirementId: 'resident', memberId: 'r1' }]
  assert.ok(personalCriteria(c).includes('doctors'))
  c.duty = []
  // Starting from the school's roster: different companions isn't offered (it would only mean more swaps).
  c.baseline = { students: [], source: 'x', importedAt: 0 }
  assert.deepEqual(personalCriteria(c), ['days', 'exams', 'spacing', 'pattern'])
  assert.deepEqual(personalOrder(c, resp({ priorities: ['pattern'] })), ['pattern', 'days', 'exams', 'spacing'])
})

test('arranging from scratch: someone who wants different companions meets more of them', () => {
  const c = erWeek()
  c.exams = []
  for (const s of c.shifts) s.requirements = [{ id: 'p', jobId: 'er', memberType: 'any', count: 2, min: 0 }]
  const repeats = (xs: StudentAssignment[], me: string) => {
    const met = xs.filter((x) => x.memberId === me).flatMap((x) => xs.filter((y) => y.memberId !== me && y.date === x.date && y.shiftId === x.shiftId).map((y) => y.memberId))
    return met.length - new Set(met).size
  }
  let usual = 0
  let wanted = 0
  for (let seed = 1; seed <= 4; seed++) {
    const a = arrangeStudents(c, {}, [], seed, 6000)
    const b = arrangeStudents(c, { s0: resp({ priorities: ['companions'] }) }, [], seed, 6000)
    assert.ok(a.ok && b.ok)
    if (!a.ok || !b.ok) return
    usual += repeats(a.students, 's0')
    wanted += repeats(b.students, 's0')
  }
  assert.ok(wanted < usual, `repeats ${usual} → ${wanted}`)
})

test('fewest changes: different companions is never a reason to swap, not even when everyone asks', () => {
  const c = configFromImport(blank(), readRosterGrid(schoolGrid()), {}, 'school.xlsx', 1)
  c.anyKind = true
  const base = c.baseline!.students
  const everyone = resp({ priorities: ['companions', 'pattern'] })
  assert.equal(adjustRoster(c, Object.fromEntries(c.members.map((m) => [m.id, everyone])), { students: base }, { likeForLike: false }).length, 0)
  assert.equal(adjustRoster(c, {}, { students: base }, { likeForLike: false }).length, 0, 'nobody asked for anything: no trades')
})
