import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adjustRoster, tradesBetween } from './adjust.ts'
import { blank, schoolGrid } from './fixtures.ts'
import { configFromImport, readRosterGrid } from './importRoster.ts'
import { actOnTrade, OpError, suggestTrades, visibleResponses } from './ops.ts'
import { DEFAULT_RESPONSE, setMark, type MemberResponse, type PublicSession, type StudentAssignment } from './types.ts'

const resp = (o: Partial<MemberResponse>): MemberResponse => ({ ...DEFAULT_RESPONSE, ...o })

/** A session on the school's roster, published as it is. */
function school(): PublicSession {
  const config = configFromImport(blank(), readRosterGrid(schoolGrid()), {}, 'school.xlsx', 1)
  return {
    code: 'a-b-c',
    createdAt: 0,
    version: 0,
    config,
    claimed: [],
    responses: {},
    schedule: { status: 'review', assignments: [], students: config.baseline!.students.map((x) => ({ ...x })), presenters: [], generatedAt: 0, reviewUntil: Date.now() + 1e6, source: 'manual' },
    concerns: [],
    swaps: [],
    trades: [],
    joinRequests: [],
    changes: [],
    notes: [],
    feedback: [],
  }
}
const host = { isHost: true, memberId: null }
const as = (memberId: string) => ({ isHost: false, memberId })
const swap = (a: StudentAssignment, b: StudentAssignment) => [
  { memberId: a.memberId, from: a, to: { ...b, memberId: a.memberId } },
  { memberId: b.memberId, from: b, to: { ...a, memberId: b.memberId } },
]

test('trades: hosts suggest, everyone in it agrees, a host approves and the roster changes; clashing trades go stale', () => {
  const s = school()
  const st = s.schedule!.students
  const [a, b] = [st[0], st.find((x) => x.memberId !== st[0].memberId && x.date !== st[0].date)!]
  const c = st.find((x) => x.memberId !== a.memberId && x.memberId !== b.memberId && x.date !== a.date && x.date !== b.date)!
  assert.throws(() => suggestTrades(s, as(a.memberId), [swap(a, b)]), OpError, 'only hosts suggest')
  assert.throws(() => suggestTrades(s, host, [[...swap(a, b)].map((m) => ({ ...m, from: { ...m.from, date: '2026-01-01' } }))]), OpError, 'must fit the roster')
  const [t1, t2] = suggestTrades(s, host, [swap(a, b), swap(a, c)])
  assert.throws(() => actOnTrade(s, host, t1.id, 'approve'), OpError, 'not agreed yet')
  assert.throws(() => actOnTrade(s, as(c.memberId), t1.id, 'agree'), OpError, 'not in it')
  actOnTrade(s, as(a.memberId), t1.id, 'agree')
  assert.equal(t1.status, 'suggested')
  actOnTrade(s, as(b.memberId), t1.id, 'agree')
  assert.equal(t1.status, 'agreed')
  actOnTrade(s, host, t1.id, 'approve')
  assert.equal(t1.status, 'done')
  const now = s.schedule!.students
  assert.ok(now.some((x) => x.memberId === a.memberId && x.date === b.date && x.shiftId === b.shiftId))
  assert.ok(now.some((x) => x.memberId === b.memberId && x.date === a.date && x.shiftId === a.shiftId))
  assert.equal(now.length, st.length, 'places unchanged')
  assert.equal(t2.status, 'stale', 'a gave that shift away already')
  // Suggesting again replaces what nobody answered, keeps what's done.
  const [t3] = suggestTrades(s, host, [swap(now.find((x) => x.memberId === c.memberId)!, now.find((x) => x.memberId === b.memberId && x.date !== a.date)!)])
  actOnTrade(s, as(c.memberId), t3.id, 'decline')
  assert.equal(t3.status, 'declined')
  assert.deepEqual(s.trades!.map((x) => x.status).sort(), ['declined', 'done', 'stale'])
})

test('notes are private to the person and the hosts', () => {
  const s = school()
  const [m1, m2] = s.config.members
  s.responses[m1.id] = resp({ note: 'Please not 24/12 evening' })
  assert.equal(visibleResponses(s, as(m2.id))[m1.id].note, '')
  assert.equal(visibleResponses(s, as(m1.id))[m1.id].note, 'Please not 24/12 evening')
  assert.equal(visibleResponses(s, host)[m1.id].note, 'Please not 24/12 evening')
})

test('suggesting: a shift someone wants to trade in goes to them from someone who wants it out', () => {
  const s = school()
  const base = s.schedule!.students
  const me = s.config.members[0].id
  // Someone else's shift on a day I'm free (I'm fine with consecutive days), that they'd rather trade out; I want it.
  const mine = base.filter((x) => x.memberId === me).map((x) => Date.parse(x.date))
  const theirs = base.find((x) => x.memberId !== me && mine.every((d) => Math.abs(d - Date.parse(x.date)) >= 86_400_000))!
  assert.ok(theirs, 'a shift I could take')
  const other = theirs.memberId
  const answers = {
    [me]: resp({ minInterval: 1, wants: [{ date: theirs.date, shiftId: theirs.shiftId }] }),
    [other]: setMark(resp({}), theirs.date, theirs.shiftId, 1),
  }
  const opts = adjustRoster(s.config, answers, { students: base }, { likeForLike: false })
  assert.ok(opts.length > 0)
  const best = opts[opts.length - 1].students
  assert.ok(best.some((x) => x.memberId === me && x.date === theirs.date && x.shiftId === theirs.shiftId), 'I get the shift I wanted')
  // As trades to send: each a closed chain, everyone gives one and takes one.
  for (const tr of tradesBetween(base, best)) assert.ok(tr.moves.every((m) => tr.moves.some((o) => o.from.date === m.to.date && o.from.shiftId === m.to.shiftId && o.memberId !== m.memberId)))
})

test('suggesting: cramming puts two shifts back to back on one day for someone who asks', () => {
  const s = school()
  s.config.anyKind = true
  const base = s.schedule!.students
  const me = s.config.members[0].id
  const sameDay = (xs: StudentAssignment[]) => {
    const ds = xs.filter((x) => x.memberId === me).map((x) => x.date)
    return ds.length - new Set(ds).size
  }
  assert.equal(sameDay(base), 0)
  const opts = adjustRoster(s.config, { [me]: resp({ minInterval: 0, preference: 'dense' }) }, { students: base }, { likeForLike: false })
  assert.ok(opts.length > 0)
  assert.ok(sameDay(opts[opts.length - 1].students) > 0)
})

test('trades to send: a chain where someone gives two shifts splits into two trades, each person once', () => {
  const at = (date: string, memberId: string): StudentAssignment => ({ date, shiftId: 'd', requirementId: 'p', memberId })
  const before = [at('2026-12-01', 'x'), at('2026-12-02', 'y'), at('2026-12-03', 'x'), at('2026-12-04', 'z')]
  const after = [at('2026-12-01', 'z'), at('2026-12-02', 'x'), at('2026-12-03', 'y'), at('2026-12-04', 'x')]
  const trades = tradesBetween(before, after)
  assert.equal(trades.reduce((n, tr) => n + tr.moves.length, 0), 4)
  for (const tr of trades) {
    assert.equal(new Set(tr.moves.map((m) => m.memberId)).size, tr.moves.length, 'nobody twice in one trade')
    // Closed: every shift taken is given by someone else in it.
    assert.ok(tr.moves.every((m) => tr.moves.some((o) => o.memberId !== m.memberId && o.from.date === m.to.date)))
  }
  // Applied one after the other, they give the same roster.
  const s = { students: before.map((x) => ({ ...x })) }
  for (const tr of trades) for (const m of tr.moves) s.students.find((x) => x.date === m.to.date)!.memberId = m.memberId
  assert.deepEqual(s.students.map((x) => x.memberId), after.map((x) => x.memberId))
})

test('an updated version of the school’s roster, pasted in Wayneday’s format, becomes the baseline; each date’s numbers follow it', async () => {
  const { importAiResult } = await import('./ai.ts')
  const { setBaseline } = await import('./importRoster.ts')
  const { studentCellIssues } = await import('./students.ts')
  const s = school()
  const c = s.config
  const base = c.baseline!.students
  // Move one person from one shift to a date/shift where nobody is (a new place that day).
  const x = base[0]
  const empty = c.shifts.flatMap((sh) => ['2026-12-09', '2026-12-16'].map((date) => ({ date, shiftId: sh.id }))).find((p) => !base.some((y) => y.date === p.date && y.shiftId === p.shiftId))!
  const moved = base.map((y) => (y === x ? { ...y, date: empty.date, shiftId: empty.shiftId } : y))
  const name = (id: string) => c.members.find((m) => m.id === id)!.name
  const json = JSON.stringify({
    format: 'wayneday-roster',
    students: moved.map((y) => ({ date: y.date, shift: c.shifts.find((sh) => sh.id === y.shiftId)!.name, job: c.jobs.find((j) => j.id === y.requirementId)!.name, member: name(y.memberId) })),
  })
  const r = importAiResult(json, c)
  assert.ok(r.ok)
  if (!r.ok) return
  const next = setBaseline(c, r.roster.students, 'updated', 2)
  assert.equal(next.baseline!.students.length, base.length)
  assert.equal(next.baseline!.source, 'updated')
  assert.ok(next.overrides.some((o) => o.date === empty.date && o.shiftId === empty.shiftId && o.active), 'the new place runs that day')
  assert.deepEqual([...studentCellIssues(next, {}, next.baseline!.students)], [], 'its own numbers: nothing broken')
})

test('a premade roster sets its own numbers: no count is a broken rule, and people’s marks against it are requests', async () => {
  const { validateStudents, rosterAlerts } = await import('./students.ts')
  const s = school()
  const c = s.config
  // The published roster has one more on a shift than Setup says (e.g. an updated version from the school).
  const st = s.schedule!.students
  const extra = { ...st[0], memberId: st.find((x) => x.memberId !== st[0].memberId && x.date !== st[0].date)!.memberId }
  const roster = [...st, extra]
  const responses = { [st[0].memberId]: setMark(resp({}), st[0].date, st[0].shiftId, 4) }
  assert.deepEqual(validateStudents(c, responses, roster), [])
  const alerts = rosterAlerts(c, responses, { assignments: [], students: roster, presenters: [] })
  assert.ok(!alerts.some((a) => a.level === 'rule'), alerts.filter((a) => a.level === 'rule').map((a) => a.text).join('; '))
  assert.ok(alerts.some((a) => a.kind === 'request'), 'the ✕ shows as a request')
})

test('everyone answers and trades on the school’s roster in Setup (with approved trades), whatever is published', async () => {
  const { workingStudents } = await import('./ops.ts')
  const s = school()
  const base = s.config.baseline!.students
  // An older version is published; the school's roster in Setup is the one that counts.
  const [p, q] = [base[0], base.find((x) => x.memberId !== base[0].memberId && x.date !== base[0].date && x.shiftId === base[0].shiftId)!]
  s.schedule!.students = base.map((x) => (x === p ? { ...x, memberId: q.memberId } : x === q ? { ...x, memberId: p.memberId } : x))
  assert.deepEqual(workingStudents(s), base)
  // A trade between two others, made on the school's roster: it's on the published one too when it fits there.
  const a = base.find((x) => x.memberId !== p.memberId && x.memberId !== q.memberId)!
  const b = base.find((x) => ![p.memberId, q.memberId, a.memberId].includes(x.memberId) && x.date !== a.date)!
  const [tr] = suggestTrades(s, host, [swap(a, b)])
  actOnTrade(s, as(a.memberId), tr.id, 'agree')
  actOnTrade(s, as(b.memberId), tr.id, 'agree')
  actOnTrade(s, host, tr.id, 'approve')
  const now = workingStudents(s)
  assert.ok(now.some((x) => x.memberId === a.memberId && x.date === b.date && x.shiftId === b.shiftId))
  assert.ok(s.schedule!.students.some((x) => x.memberId === a.memberId && x.date === b.date && x.shiftId === b.shiftId))
  // A trade on a shift that only the school's roster has works without publishing anything.
  s.schedule = null
  const c = now.find((x) => x.memberId === p.memberId)!
  const d = now.find((x) => ![p.memberId, a.memberId, b.memberId].includes(x.memberId) && x.date !== c.date)!
  const [tr2] = suggestTrades(s, host, [swap(c, d)])
  actOnTrade(s, as(c.memberId), tr2.id, 'agree')
  actOnTrade(s, as(d.memberId), tr2.id, 'agree')
  actOnTrade(s, host, tr2.id, 'approve')
  assert.equal(tr2.status, 'done')
  assert.ok(workingStudents(s).some((x) => x.memberId === p.memberId && x.date === d.date && x.shiftId === d.shiftId))
  assert.equal(s.schedule, null, 'nothing was published')
})
