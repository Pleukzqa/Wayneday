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
  assert.deepEqual(personalCriteria(c), ['days', 'exams', 'spacing', 'pattern', 'companions', 'friends', 'fair'])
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
  // Starting from the school's roster: keeping one's shifts is offered, different companions isn't.
  c.baseline = { students: [], source: 'x', importedAt: 0 }
  assert.ok(personalCriteria(c).includes('keep'))
  assert.ok(!personalCriteria(c).includes('companions'))
  assert.deepEqual(personalOrder(c, resp({ priorities: ['doctors', 'friends'] })).slice(0, 2), ['friends', 'days'])
})

test('arranging from scratch: friends who pick each other share shifts; liked places are used', () => {
  const c = erWeek()
  c.exams = []
  // Room to move: two shifts each, places may stay empty.
  c.students = { ...c.students, auto: false, shiftsPerStudent: 2 }
  c.jobs.push({ id: 'ward', name: 'Ward' })
  for (const s of c.shifts) s.requirements = [{ id: 'p', jobId: 'er', memberType: 'any', count: 1, min: 0 }, { id: 'w', jobId: 'ward', memberType: 'any', count: 1, min: 0 }]
  const together = (xs: StudentAssignment[], a: string, b: string) =>
    xs.filter((x) => x.memberId === a).filter((x) => xs.some((y) => y.memberId === b && y.date === x.date && y.shiftId === x.shiftId)).length
  let alone = 0
  let paired = 0
  for (let seed = 1; seed <= 4; seed++) {
    const base = arrangeStudents(c, {}, [], seed, 6000)
    const friends = arrangeStudents(c, { s0: resp({ friends: ['s1'], priorities: ['friends'] }), s1: resp({ friends: ['s0'] }) }, [], seed, 6000)
    assert.ok(base.ok && friends.ok)
    if (!base.ok || !friends.ok) return
    alone += together(base.students, 's0', 's1') ? 1 : 0
    paired += together(friends.students, 's0', 's1') ? 1 : 0
  }
  assert.equal(paired, 4, `friends together in every option (${paired}/4; ${alone}/4 without asking)`)
  const likes = arrangeStudents(c, { s2: resp({ likes: ['ward'], priorities: ['places'] }) }, [], 3, 6000)
  assert.ok(likes.ok)
  if (likes.ok) {
    const mine = likes.students.filter((x) => x.memberId === 's2')
    assert.ok(mine.filter((x) => x.requirementId === 'w').length >= mine.length - 1, 'nearly all in the ward they like')
  }
})

test('fewest changes: friends who both put each other first are traded together', () => {
  const c = configFromImport(blank(), readRosterGrid(schoolGrid()), {}, 'school.xlsx', 1)
  c.anyKind = true
  const base = c.baseline!.students
  const ids = c.members.map((m) => m.id)
  const shared = (xs: StudentAssignment[], a: string, b: string) => xs.some((x) => x.memberId === a && xs.some((y) => y.memberId === b && y.date === x.date && y.shiftId === x.shiftId))
  // Two students who never share a shift in the school's roster.
  const pair = ids.flatMap((a, i) => ids.slice(i + 1).map((b) => [a, b])).find(([a, b]) => !shared(base, a, b))!
  assert.ok(pair, 'some pair never shares a shift')
  const answers = { [pair[0]]: resp({ friends: [pair[1]], priorities: ['friends'] }), [pair[1]]: resp({ friends: [pair[0]], priorities: ['friends'] }) }
  const opts = adjustRoster(c, answers, { students: base }, { likeForLike: false })
  assert.ok(opts.length > 0)
  assert.ok(shared(opts[opts.length - 1].students, pair[0], pair[1]))
  assert.equal(adjustRoster(c, {}, { students: base }, { likeForLike: false }).length, 0, 'nobody asked for anything: no trades')
})

test('fewest changes: different companions is never a reason to swap, not even when everyone asks', () => {
  const c = configFromImport(blank(), readRosterGrid(schoolGrid()), {}, 'school.xlsx', 1)
  c.anyKind = true
  const base = c.baseline!.students
  const me = c.members[0].id
  const companions = (xs: StudentAssignment[]) => {
    const mine = xs.filter((x) => x.memberId === me)
    const met = mine.flatMap((x) => xs.filter((y) => y.memberId !== me && y.date === x.date && y.shiftId === x.shiftId).map((y) => y.memberId))
    return { met: met.length, different: new Set(met).size }
  }
  const before = companions(base)
  assert.ok(before.met > before.different, 'the school’s groups meet the same people again')
  assert.ok(!personalCriteria(c).includes('companions'), 'not offered with a school roster')
  const variety = resp({ priorities: ['companions', 'days', 'exams', 'spacing', 'pattern', 'friends', 'places', 'fair', 'doctors', 'keep'] })
  assert.equal(adjustRoster(c, Object.fromEntries(c.members.map((m) => [m.id, variety])), { students: base }, { likeForLike: false }).length, 0)
})
