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
  // Starting from the school's roster: no personal order at all, and one saved earlier changes nothing.
  c.baseline = { students: [], source: 'x', importedAt: 0 }
  assert.deepEqual(personalCriteria(c), [])
  assert.deepEqual(personalOrder(c, resp({ priorities: ['pattern'] })), [])
  assert.ok(Object.values(personalMultipliers(c, resp({ priorities: ['pattern', 'spacing'] }))).every((x) => x === 1))
})

test('school roster: a personal order saved earlier doesn’t change the trades', () => {
  const c = configFromImport(blank(), readRosterGrid(schoolGrid()), {}, 'school.xlsx', 1)
  const base = c.baseline!.students
  const [a, b] = c.members
  const day = base.filter((x) => x.memberId === a.id)[2].date
  const asked = { [a.id]: resp({ unavailable: [day] }) }
  const withOrder = { [a.id]: resp({ unavailable: [day], priorities: ['spacing', 'pattern', 'exams', 'days'] }), [b.id]: resp({ priorities: ['pattern'] }) }
  const trades = (rs: Record<string, MemberResponse>) => adjustRoster(c, rs, { students: base }, { likeForLike: false }).map((o) => JSON.stringify(o.students))
  assert.ok(trades(asked).length > 0, 'the ✕ day needs a trade')
  assert.deepEqual(trades(withOrder), trades(asked))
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

test('shifts are the unit: someone who allows 0 days and wants grouped shifts can do 08–16 then 16–24 the same day', () => {
  const c = erWeek()
  c.exams = []
  c.students = { ...c.students, auto: false, shiftsPerStudent: 3 }
  for (const s of c.shifts) s.requirements = s.requirements.map((r) => ({ ...r, min: 0 }))
  const sameDay = (xs: StudentAssignment[], id: string) => {
    const ds = xs.filter((x) => x.memberId === id).map((x) => x.date)
    return ds.length - new Set(ds).size
  }
  let crammed = 0
  for (let seed = 1; seed <= 3; seed++) {
    const r = arrangeStudents(c, { s0: resp({ minInterval: 0, preference: 'dense' }) }, [], seed, 6000)
    assert.ok(r.ok)
    if (!r.ok) return
    crammed += sameDay(r.students, 's0')
    // Nobody else asked: never two shifts the same day, and no shifts overlap.
    for (const m of c.members.filter((x) => x.id !== 's0')) assert.equal(sameDay(r.students, m.id), 0)
    const mine = r.students.filter((x) => x.memberId === 's0')
    for (const a of mine) for (const b of mine) if (a !== b && a.date === b.date) assert.notEqual(a.shiftId, b.shiftId)
  }
  assert.ok(crammed > 0, 'two shifts on one day at least once')
})
