import assert from 'node:assert/strict'
import { test } from 'node:test'
import { adjustRoster, tradesBetween } from './adjust.ts'
import { blank, schoolGrid } from './fixtures.ts'
import { configFromImport, readRosterGrid } from './importRoster.ts'
import { actOnTrade, OpError, suggestTrades, visibleResponses, workingStudents } from './ops.ts'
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

test('trades: hosts suggest, everyone in it agrees, the trade is made at once; clashing trades go stale; a host can undo it', () => {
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
  assert.throws(() => actOnTrade(s, host, t1.id, 'undo'), OpError, 'not made yet')
  actOnTrade(s, as(b.memberId), t1.id, 'agree')
  assert.equal(t1.status, 'done', 'everyone approved: made without a host')
  assert.equal(t1.auto, true)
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
  // A host overrides it: everyone gets back what they gave.
  assert.throws(() => actOnTrade(s, as(a.memberId), t1.id, 'undo'), OpError, 'only hosts undo')
  actOnTrade(s, host, t1.id, 'undo')
  assert.equal(t1.status, 'undone')
  const key = (x: StudentAssignment) => `${x.memberId}|${x.date}|${x.shiftId}|${x.requirementId}`
  assert.deepEqual(s.schedule!.students.map(key).sort(), st.map(key).sort())
  assert.deepEqual(workingStudents(s).map(key).sort(), st.map(key).sort())
  assert.throws(() => actOnTrade(s, host, t1.id, 'undo'), OpError, 'already undone')
})

test('undoing a trade: refused once its shifts were traded on, until the later trade is undone', () => {
  const s = school()
  const st = s.schedule!.students
  const a = st[0]
  const on = (id: string, date: string) => st.some((x) => x.memberId === id && x.date === date)
  const b = st.find((x) => x.memberId !== a.memberId && x.date !== a.date && !on(x.memberId, a.date) && !on(a.memberId, x.date))!
  const [t1] = suggestTrades(s, host, [swap(a, b)])
  actOnTrade(s, as(a.memberId), t1.id, 'agree')
  actOnTrade(s, as(b.memberId), t1.id, 'agree')
  assert.equal(t1.status, 'done')
  // b now holds a's shift and trades it on to c.
  const got = workingStudents(s).find((x) => x.memberId === b.memberId && x.date === a.date && x.shiftId === a.shiftId)!
  const mine = workingStudents(s).filter((x) => x.memberId === b.memberId).map((x) => x.date)
  const c = workingStudents(s).find((x) => x.memberId !== a.memberId && x.memberId !== b.memberId && !mine.includes(x.date) && !on(x.memberId, got.date))!
  const [t2] = suggestTrades(s, host, [swap(got, c)])
  actOnTrade(s, as(b.memberId), t2.id, 'agree')
  actOnTrade(s, as(c.memberId), t2.id, 'agree')
  assert.equal(t2.status, 'done')
  assert.throws(() => actOnTrade(s, host, t1.id, 'undo'), OpError, 'traded on since')
  actOnTrade(s, host, t2.id, 'undo')
  actOnTrade(s, host, t1.id, 'undo')
  const key = (x: StudentAssignment) => `${x.memberId}|${x.date}|${x.shiftId}|${x.requirementId}`
  assert.deepEqual(workingStudents(s).map(key).sort(), st.map(key).sort())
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
  assert.equal(tr2.status, 'done')
  assert.ok(workingStudents(s).some((x) => x.memberId === p.memberId && x.date === d.date && x.shiftId === d.shiftId))
  assert.equal(s.schedule, null, 'nothing was published')
})

test('trade finder: for a shift someone gives up, the swap that suits the other person comes first, with why', async () => {
  const { findTradesFor } = await import('./adjust.ts')
  const s = school()
  s.config.anyKind = true
  const base = s.config.baseline!.students
  const me = s.config.members[0].id
  const give = base.find((x) => x.memberId === me)!
  // With nobody's answers: swaps that nobody minds.
  const plain = findTradesFor(s.config, {}, base, me, give)
  assert.equal(plain.stuck, undefined)
  assert.ok(plain.ideas.length > 0)
  assert.ok(plain.ideas.every((x) => x.moves[0].memberId === me && x.moves[0].from.date === give.date))
  // Someone who can take it wants it, and would rather trade out a shift of theirs: they come first.
  const pick = plain.ideas.find((x) => x.moves.length === 2)!
  const other = pick.moves[1]
  const answers = {
    [me]: setMark(resp({}), give.date, give.shiftId, 2),
    [other.memberId]: setMark(resp({ wants: [{ date: give.date, shiftId: give.shiftId }] }), other.from.date, other.from.shiftId, 2),
  }
  const found = findTradesFor(s.config, answers, base, me, give)
  const top = found.ideas[0]
  assert.equal(top.moves.length, 2)
  assert.equal(top.moves[1].memberId, other.memberId)
  assert.equal(top.fits[1].fit, 'good')
  assert.ok(top.fits[1].reasons.includes('a shift they wanted'), top.fits[1].reasons.join())
  assert.ok(top.fits[1].reasons.includes('frees a !! shift'))
  assert.ok(top.fits[0].reasons.includes('frees a !! shift'), 'and for me')
})

test('trade finder: the shift I’d like instead — a straight swap against their answers, so a three-way trade', async () => {
  const { findTradesFor } = await import('./adjust.ts')
  const s = school()
  s.config.anyKind = true
  const base = s.config.baseline!.students
  const me = s.config.members[0].id
  const give = base.find((x) => x.memberId === me)!
  const pick = findTradesFor(s.config, {}, base, me, give).ideas.find((x) => x.moves.length === 2)!
  const want = pick.moves[0].to
  const holder = pick.moves[1].memberId
  // Everyone on it really doesn’t want my shift.
  const onIt = base.filter((x) => x.date === want.date && x.shiftId === want.shiftId).map((x) => x.memberId)
  const answers = Object.fromEntries(onIt.map((id) => [id, setMark(resp({}), give.date, give.shiftId, 3)]))
  const found = findTradesFor(s.config, answers, base, me, give, { date: want.date, shiftId: want.shiftId })
  const asked = found.asked!.find((x) => x.memberId === holder)!
  assert.equal(asked.idea?.fits[1].fit, 'against')
  assert.ok(asked.idea?.fits[1].reasons.some((r) => r.includes('!!!')))
  const three = found.ideas[0]
  assert.equal(three.moves.length, 3, 'a three-way trade comes first')
  assert.ok(three.fits.slice(1).every((f) => f.fit !== 'against'))
  assert.equal(three.moves[0].to.date, want.date, 'I still get the shift I asked for')
  assert.equal(three.moves[1].memberId, holder)
  assert.notEqual(three.moves[1].to.date, give.date, 'they don’t get my shift')
  // Someone who can't work my shift at all is told why.
  const cant = { [holder]: setMark(resp({}), give.date, give.shiftId, 4) }
  const why = findTradesFor(s.config, cant, base, me, give, { date: want.date, shiftId: want.shiftId }).asked!.find((x) => x.memberId === holder)!
  assert.match(why.why ?? '', /✕/)
})

test('proposing a trade: the person proposing has agreed, the others answer, then it’s made; Wayneday’s resend keeps it', async () => {
  const { findTradesFor } = await import('./adjust.ts')
  const { proposeTrade } = await import('./ops.ts')
  const s = school()
  s.config.anyKind = true
  const base = s.config.baseline!.students
  const me = s.config.members[0].id
  const idea = findTradesFor(s.config, {}, base, me, base.find((x) => x.memberId === me)!).ideas.find((x) => x.moves.length === 2)!
  const other = idea.moves[1].memberId
  const outsider = s.config.members.find((m) => m.id !== me && m.id !== other)!.id
  assert.throws(() => proposeTrade(s, as(outsider), idea.moves), OpError, 'only someone in it')
  const tr = proposeTrade(s, as(me), idea.moves)
  assert.deepEqual(tr.agreed, [me])
  assert.equal(tr.status, 'suggested')
  assert.equal(tr.by, me)
  assert.equal(proposeTrade(s, as(me), idea.moves).id, tr.id, 'the same trade twice is one')
  suggestTrades(s, host, [])
  assert.ok(s.trades!.includes(tr), 'a resend of Wayneday’s suggestions keeps proposals')
  actOnTrade(s, as(other), tr.id, 'agree')
  assert.equal(tr.status, 'done', 'made once the other approves')
})

test('spread out: with a premade roster it counts only for someone who chose it', async () => {
  const { tradeModel } = await import('./adjust.ts')
  const s = school()
  const [a, b] = s.config.members
  const m = tradeModel(s.config, { [a.id]: resp({ spread: true }), [b.id]: resp({}) }, s.config.baseline!.students, { likeForLike: true })
  assert.ok(m.own[0].pattern > 0)
  assert.equal(m.own[1].pattern, 0)
  assert.ok(m.own[0].spacing > m.own[1].spacing)
})

test('trades to send: two-person swaps are found first, even when the changes could be read as one long chain', () => {
  const at = (date: string, memberId: string): StudentAssignment => ({ date, shiftId: 'd', requirementId: 'p', memberId })
  // x and y swap days 1 and 2; x and z swap days 3 and 4. Read greedily from x's first shift it could be one chain.
  const before = [at('2026-12-01', 'x'), at('2026-12-02', 'y'), at('2026-12-03', 'x'), at('2026-12-04', 'z')]
  const after = [at('2026-12-01', 'y'), at('2026-12-02', 'x'), at('2026-12-03', 'z'), at('2026-12-04', 'x')]
  const trades = tradesBetween(before, after)
  assert.deepEqual(trades.map((tr) => tr.moves.length), [2, 2])
})

test('🔒 on a shift someone doesn’t hold (the grid’s “put me on it”) counts as a shift to trade in', () => {
  const s = school()
  s.config.anyKind = true
  const base = s.config.baseline!.students
  const me = s.config.members[0].id
  const mine = base.filter((x) => x.memberId === me).map((x) => Date.parse(x.date))
  const theirs = base.find((x) => x.memberId !== me && mine.every((d) => Math.abs(d - Date.parse(x.date)) >= 86_400_000))!
  const answers = {
    [me]: resp({ minInterval: 1, locks: [{ date: theirs.date, shiftId: theirs.shiftId }] }),
    [theirs.memberId]: setMark(resp({}), theirs.date, theirs.shiftId, 1),
  }
  const opts = adjustRoster(s.config, answers, { students: base }, { likeForLike: false })
  assert.ok(opts.length > 0)
  assert.ok(opts[opts.length - 1].students.some((x) => x.memberId === me && x.date === theirs.date && x.shiftId === theirs.shiftId))
})

test('the sheet for Google Sheets: the school’s layout week by week, traded cells marked, a row per person, CSV quoted', async () => {
  const { rosterSheet, peopleSheet, tradesSheet, toCsv, CHANGED } = await import('./sheet.ts')
  const s = school()
  s.schedule = null
  const base = s.config.baseline!.students
  const [a, b] = [base[0], base.find((x) => x.memberId !== base[0].memberId && x.date !== base[0].date)!]
  const [tr] = suggestTrades(s, host, [swap(a, b)])
  const before = rosterSheet(s)
  const marked = (rows: string[][]) => rows.flat().filter((v) => v === CHANGED || v.endsWith(` ${CHANGED}`)).length
  assert.equal(before.filter((r) => r[0] === '#').length, 2, 'two weeks')
  assert.equal(marked(before), 0, 'nothing traded yet')
  actOnTrade(s, as(a.memberId), tr.id, 'agree')
  actOnTrade(s, as(b.memberId), tr.id, 'agree')
  const after = rosterSheet(s)
  assert.equal(marked(after), 4, 'two cells each for the two people')
  const people = peopleSheet(s)
  assert.equal(people.length, 1 + 6)
  assert.match(people.find((r) => r[2] === s.config.members.find((m) => m.id === a.memberId)!.name)![10], /แลก/)
  assert.match(tradesSheet(s)[1][1], /แลกแล้ว/)
  // One row per shift, with a numeric date key; the traded ones marked.
  const { shiftsSheet } = await import('./sheet.ts')
  const rows = shiftsSheet(s)
  assert.equal(rows.length, 1 + base.length)
  assert.match(rows[1][0], /^\d{8}$/)
  assert.equal(rows.filter((r) => r[5] === CHANGED).length, 2)
  assert.equal(toCsv([['a,b', 'say "hi"', 'x\ny']]), '"a,b","say ""hi""","x\ny"\r\n')
})

test('projected roster: every open trade made as if all said yes; and answers that contradict each other are listed', async () => {
  const { projectedStudents, workingStudents } = await import('./ops.ts')
  const { rosterSheet } = await import('./sheet.ts')
  const { answerConflicts } = await import('./conflicts.ts')
  const s = school()
  s.schedule = null
  const base = s.config.baseline!.students
  const [a, b] = [base[0], base.find((x) => x.memberId !== base[0].memberId && x.date !== base[0].date)!]
  suggestTrades(s, host, [swap(a, b)])
  assert.deepEqual(workingStudents(s), base, 'nothing approved yet')
  const p = projectedStudents(s)
  assert.ok(p.some((x) => x.memberId === a.memberId && x.date === b.date && x.shiftId === b.shiftId))
  assert.match(rosterSheet(s, true)[1][4], /ถ้าการแลกที่เสนอทั้งหมดผ่าน/)
  // Wants a shift on a day marked ✕; 🔒 and ✕ on the same shift.
  const me = s.config.members[0].id
  const mine = base.find((x) => x.memberId === me)!
  const r = setMark(resp({ wants: [{ date: b.date, shiftId: b.shiftId }], locks: [{ date: mine.date, shiftId: mine.shiftId }] }), b.date, b.shiftId, 4)
  const found = answerConflicts(s.config, { [me]: setMark(r, mine.date, mine.shiftId, 2) }, base).map((x) => x.text)
  assert.equal(found.length, 2, found.join('; '))
})

test('a trade made in person is recorded as done; match degree: full, partial, none, unknown', async () => {
  const { recordTrade, workingStudents } = await import('./ops.ts')
  const { tradeMatch } = await import('./adjust.ts')
  const s = school()
  s.schedule = null
  const base = s.config.baseline!.students
  const [a, b] = [base[0], base.find((x) => x.memberId !== base[0].memberId && x.date !== base[0].date)!]
  const moves = swap(a, b)
  assert.throws(() => recordTrade(s, as(a.memberId), moves), OpError, 'hosts only')
  const tr = recordTrade(s, host, moves)
  assert.equal(tr.status, 'done')
  assert.equal(tr.inPerson, true)
  assert.ok(workingStudents(s).some((x) => x.memberId === a.memberId && x.date === b.date && x.shiftId === b.shiftId))
  // Match degree of a swap between a and b.
  const r = (o: Partial<MemberResponse>) => resp(o)
  const outA = setMark(r({ wants: [{ date: b.date, shiftId: b.shiftId }] }), a.date, a.shiftId, 2)
  const outB = setMark(r({ wants: [{ date: a.date, shiftId: a.shiftId }] }), b.date, b.shiftId, 1)
  assert.equal(tradeMatch(s.config, { [a.memberId]: outA, [b.memberId]: outB }, moves), 'full')
  assert.equal(tradeMatch(s.config, { [a.memberId]: outA, [b.memberId]: r({ wants: [{ date: a.date, shiftId: a.shiftId }] }) }, moves), 'partial')
  assert.equal(tradeMatch(s.config, { [a.memberId]: r({}), [b.memberId]: r({}) }, moves), 'none')
  assert.equal(tradeMatch(s.config, { [a.memberId]: outA }, moves), 'unknown')
})

test('days of the week someone would rather not work: a light wish the trades weigh', async () => {
  const { tradeModel } = await import('./adjust.ts')
  const s = school()
  const me = s.config.members[0].id
  const base = s.config.baseline!.students
  const mine = base.filter((x) => x.memberId === me)
  const day = new Date(`${mine[0].date}T00:00:00Z`).getUTCDay()
  const m = tradeModel(s.config, { [me]: resp({ avoidDays: [day] }) }, base, { likeForLike: false })
  const list = m.cells.map((_, i) => i).filter((i) => m.owner[i] === 0)
  assert.ok(m.parts(0, list).weekdays >= 1)
  const without = tradeModel(s.config, { [me]: resp({}) }, base, { likeForLike: false })
  assert.ok(m.personCost(0, list) > without.personCost(0, list))
})

test('answers from notes: the AI reply becomes new answers per person and trades made in person', async () => {
  const { buildAnswersPrompt, importAnswersReply } = await import('./answersAi.ts')
  const s = school()
  const c = s.config
  const base = c.baseline!.students
  const [p, q] = c.members
  const pShift = base.find((x) => x.memberId === p.id)!
  const qShift = base.find((x) => x.memberId === q.id && x.date !== pShift.date)!
  const name = (id: string) => c.shifts.find((x) => x.id === id)!.name
  s.responses[p.id] = setMark(resp({ note: 'อยากรวบเวร ไม่อยากอยู่วันจันทร์' }), pShift.date, pShift.shiftId, 4)
  const prompt = buildAnswersPrompt(c, s.responses, base)
  assert.match(prompt, /อยากรวบเวร/)
  assert.match(prompt, /wayneday-answers/)
  const reply = '```json\n' + JSON.stringify({
    format: 'wayneday-answers',
    people: [{ member: p.name, why: 'แก้ตามโน้ต', set: { pattern: 'grouped', avoidDays: ['Mon'], cant: [] } }, { member: 'Nobody', set: {} }],
    tradesDone: [{ a: p.name, aGives: { date: pShift.date, shift: name(pShift.shiftId) }, b: q.name, bGives: { date: qShift.date, shift: name(qShift.shiftId) } }],
  }) + '\n```'
  const r = importAnswersReply(reply, c, s.responses, base)
  assert.ok(r.ok)
  if (!r.ok) return
  const after = r.result.people[0].after
  assert.equal(after.preference, 'dense')
  assert.equal(after.minInterval, 0)
  assert.deepEqual(after.avoidDays, [1])
  assert.deepEqual(after.unavailable, [])
  assert.equal(r.result.trades.length, 1)
  assert.equal(r.result.skipped.length, 1, 'the unknown person')
})

test('fewest changes: a full match (each wants out what the other wants in) comes first and stays a swap of its own', () => {
  const s = school()
  s.config.anyKind = true
  const base = s.config.baseline!.students
  const a = base[0]
  const days = (id: string) => base.filter((x) => x.memberId === id).map((x) => Date.parse(x.date))
  const apart = (ds: number[], d: string) => ds.every((x) => Math.abs(x - Date.parse(d)) >= 86_400_000)
  // Someone else on a day a is free, who is free on a's day: the swap fits both.
  const b = base.find((x) => x.memberId !== a.memberId && apart(days(a.memberId), x.date) && apart(days(x.memberId), a.date))!
  assert.ok(b)
  const answers = {
    [a.memberId]: setMark(resp({ minInterval: 1, wants: [{ date: b.date, shiftId: b.shiftId }] }), a.date, a.shiftId, 1),
    [b.memberId]: setMark(resp({ minInterval: 1, wants: [{ date: a.date, shiftId: a.shiftId }] }), b.date, b.shiftId, 1),
  }
  const opts = adjustRoster(s.config, answers, { students: base }, { likeForLike: false })
  assert.ok(opts.length > 0)
  const trades = tradesBetween(base, opts[0].students)
  assert.ok(
    trades.some((t) => t.moves.length === 2 && t.moves.some((m) => m.memberId === a.memberId && m.to.date === b.date) && t.moves.some((m) => m.memberId === b.memberId && m.to.date === a.date)),
  )
})

test('trade finder from the shift someone wants: Wayneday suggests which of theirs to give for it', async () => {
  const { findTradesForWant } = await import('./adjust.ts')
  const s = school()
  s.config.anyKind = true
  const base = s.config.baseline!.students
  const me = s.config.members[0].id
  const want = base.find((x) => x.memberId !== me && !base.some((y) => y.memberId === me && y.date === x.date))!
  const found = findTradesForWant(s.config, {}, base, me, { date: want.date, shiftId: want.shiftId })
  assert.ok(found.ideas.length > 0)
  for (const idea of found.ideas) {
    assert.equal(idea.moves[0].memberId, me)
    assert.equal(idea.moves[0].to.date, want.date, 'I get the shift I want')
    assert.equal(idea.moves[0].to.shiftId, want.shiftId)
  }
  assert.ok(new Set(found.ideas.map((x) => x.moves[0].from.date)).size >= 1, 'it picks which of mine to give')
})

test('shifts in a trade waiting for approval are locked: no contradicting proposal, recommendation or finder idea', async () => {
  const { proposeTrade, pendingKeys } = await import('./ops.ts')
  const { findTradesFor } = await import('./adjust.ts')
  const s = school()
  s.config.anyKind = true
  s.schedule = null
  const base = s.config.baseline!.students
  const me = s.config.members[0].id
  const mine = base.find((x) => x.memberId === me)!
  const ideas = findTradesFor(s.config, {}, base, me, mine).ideas.filter((x) => x.moves.length === 2)
  const [first, second] = [ideas[0], ideas.find((x) => x.moves[1].memberId !== ideas[0].moves[1].memberId)!]
  const tr = proposeTrade(s, as(me), first.moves)
  assert.equal(pendingKeys(s).length, 2)
  // The same shift of mine in another trade contradicts the one waiting.
  assert.throws(() => proposeTrade(s, as(me), second.moves), OpError)
  // Wayneday's recommendations leave it out too.
  const fresh = suggestTrades(s, host, [second.moves])
  assert.equal(fresh.length, 0)
  // The finder says why.
  const found = findTradesFor(s.config, {}, base, me, mine, undefined, { pending: pendingKeys(s) })
  assert.match(found.stuck ?? '', /⏳/)
  // Once it's declined, the shift is free again.
  actOnTrade(s, as(first.moves[1].memberId), tr.id, 'decline')
  assert.equal(pendingKeys(s).length, 0)
  assert.equal(proposeTrade(s, as(me), second.moves).status, 'suggested')
})

test('trade board: announce a shift to trade out or in; it goes into the answers, closes once the shift changes hands, shows in the sheet', async () => {
  const { postTrade, closePost, openPosts } = await import('./ops.ts')
  const { boardSheet, peopleSheet } = await import('./sheet.ts')
  const s = school()
  s.schedule = null
  const base = s.config.baseline!.students
  const a = base[0]
  const on = (id: string, date: string) => base.some((x) => x.memberId === id && x.date === date)
  const b = base.find((x) => x.memberId !== a.memberId && x.date !== a.date && !on(x.memberId, a.date) && !on(a.memberId, x.date))!
  const out = { memberId: a.memberId, kind: 'out' as const, date: a.date, shiftId: a.shiftId, text: 'any weekend instead' }
  assert.throws(() => postTrade(s, as(b.memberId), out), OpError, 'only your own')
  assert.throws(() => postTrade(s, as(a.memberId), { ...out, date: b.date, shiftId: b.shiftId }), OpError, 'not your shift')
  assert.throws(() => postTrade(s, as(b.memberId), { memberId: b.memberId, kind: 'in', date: b.date, shiftId: b.shiftId }), OpError, 'you already have it')
  const p = postTrade(s, as(a.memberId), out)
  assert.equal(postTrade(s, as(a.memberId), { ...out, text: 'or a Monday' }).id, p.id, 'the same shift again only updates the line')
  assert.equal(p.text, 'or a Monday')
  assert.equal(s.responses[a.memberId].avoid?.some((x) => x.date === a.date && x.shiftId === a.shiftId), true, 'marked ! to trade out')
  const q = postTrade(s, as(b.memberId), { memberId: b.memberId, kind: 'in', date: a.date, shiftId: a.shiftId })
  assert.deepEqual(s.responses[b.memberId].wants, [{ date: a.date, shiftId: a.shiftId }], 'a shift to trade in')
  assert.deepEqual(openPosts(s).map((x) => x.id), [p.id, q.id])
  assert.match(boardSheet(s).slice(1).map((r) => r.join('|')).join('\n'), /อยากแลกออก.*or a Monday.*เปิดอยู่/)
  // The swap goes through: both posts are done.
  const [tr] = suggestTrades(s, host, [swap(a, b)])
  actOnTrade(s, as(a.memberId), tr.id, 'agree')
  actOnTrade(s, as(b.memberId), tr.id, 'agree')
  assert.deepEqual(openPosts(s), [])
  assert.match(boardSheet(s)[1][6], /แลกแล้ว/)
  // Taking one down: the author or a host.
  const c = workingStudents(s).find((x) => x.memberId === a.memberId)!
  const r = postTrade(s, as(a.memberId), { memberId: a.memberId, kind: 'out', date: c.date, shiftId: c.shiftId })
  assert.match(peopleSheet(s).find((row) => row[2] === s.config.members.find((m) => m.id === a.memberId)!.name)![11], /ออก/)
  assert.throws(() => closePost(s, as(b.memberId), r.id), OpError, 'not theirs')
  closePost(s, host, r.id)
  assert.deepEqual(openPosts(s), [])
})

test('asking someone by name: their shift in a trade they approved can still be asked for, and they switch; 🔒 shows as against', async () => {
  const { proposeTrade, committedKeys } = await import('./ops.ts')
  const { findTradesFor, findTradesForWant } = await import('./adjust.ts')
  const s = school()
  s.config.anyKind = true
  s.schedule = null
  const base = s.config.baseline!.students
  const ids = s.config.members.map((m) => m.id)
  // P proposes a swap with Q (P has approved it).
  const p = base.find((x) => x.memberId === ids[1])!
  const pq = findTradesFor(s.config, {}, base, p.memberId, p).ideas.find((x) => x.moves.length === 2)!
  const first = proposeTrade(s, as(p.memberId), pq.moves)
  assert.equal(committedKeys(s, p.memberId).length, 1)
  // Someone else asks P for that same shift: with P picked, the finder offers the swap.
  const want = { date: p.date, shiftId: p.shiftId }
  const search = (id: string) => findTradesForWant(s.config, {}, base, id, want, { withMember: p.memberId, pending: committedKeys(s, id) })
  const me = ids.find((id) => id !== p.memberId && id !== pq.moves[1].memberId && search(id).ideas.some((x) => x.moves.length === 2))!
  assert.ok(me, 'someone can swap with P for it')
  const found = search(me)
  const idea = found.ideas.find((x) => x.moves.length === 2 && x.moves[1].memberId === p.memberId)!
  assert.ok(found.ideas.every((x) => x.moves.some((m) => m.memberId === p.memberId)), 'only trades with P')
  const mineTr = proposeTrade(s, as(me), idea.moves)
  assert.equal(mineTr.status, 'suggested')
  // P can't approve both: approving mine is refused; switching takes the first approval back and makes mine.
  assert.throws(() => actOnTrade(s, as(p.memberId), mineTr.id, 'agree'), OpError)
  actOnTrade(s, as(p.memberId), mineTr.id, 'switch')
  assert.equal(mineTr.status, 'done')
  assert.equal(first.status, 'stale', 'P’s shift has gone, so the first trade no longer fits')
  // A 🔒 shift can be asked for by name: the swap shows as against their answers.
  const s2 = school()
  s2.config.anyKind = true
  const r = { ...DEFAULT_RESPONSE, updatedAt: 1, locks: [{ date: p.date, shiftId: p.shiftId }] }
  const asked = findTradesForWant(s2.config, { [p.memberId]: r }, base, me, want, { withMember: p.memberId })
  const locked = asked.ideas.find((x) => x.moves.length === 2 && x.moves[1].memberId === p.memberId)!
  assert.equal(locked.fits[1].fit, 'against')
  assert.match(locked.fits[1].reasons.join(), /🔒/)
})

test('minimum shifts of a kind: no trade takes anyone below it, Make the roster brings them back up; same-shift place swaps', async () => {
  const { proposeTrade } = await import('./ops.ts')
  const { belowMinimum, takenBelow } = await import('./minimum.ts')
  const { findTradesFor } = await import('./adjust.ts')
  const s = school()
  s.config.anyKind = true
  s.schedule = null
  s.config.minShifts = [{ jobId: 'er-trauma', min: 1 }]
  const base = s.config.baseline!.students
  const at = (id: string, date: string, shiftId: string) => base.find((x) => x.memberId === id && x.date === date && x.shiftId === shiftId)!
  assert.deepEqual(belowMinimum(s.config, base), [])
  // tx101's only Trauma shift for tx103's NonT: refused, and the finder says why.
  const a = at('tx101', '2026-12-07', '0800-1600')
  const b = at('tx103', '2026-12-10', '1600-0000')
  const moves = [
    { memberId: a.memberId, from: a, to: { ...b, memberId: a.memberId } },
    { memberId: b.memberId, from: b, to: { ...a, memberId: b.memberId } },
  ]
  assert.throws(() => proposeTrade(s, as('tx101'), moves), /0 ER-Trauma shift\(s\) \(at least 1\)/)
  const found = findTradesFor(s.config, {}, base, 'tx101', a, { date: b.date, shiftId: b.shiftId })
  assert.match(found.asked?.find((x) => x.memberId === 'tx103')?.why ?? '', /at least 1/)
  assert.equal(takenBelow(s.config, base, base.map((x) => (x === a ? { ...x, memberId: 'tx103' } : x === b ? { ...x, memberId: 'tx101' } : x))).length, 1)
  // Someone already below it: Make the roster recommends a trade that brings them back up.
  const short = base.map((x) => (x === a ? { ...x, memberId: 'tx106' } : x))
  const shortCfg = { ...s.config, baseline: { ...s.config.baseline!, students: short } }
  assert.equal(belowMinimum(shortCfg, short).length, 1)
  const opts = adjustRoster(shortCfg, {}, { students: short }, { likeForLike: false })
  assert.ok(opts.length > 0)
  assert.deepEqual(belowMinimum(shortCfg, opts[opts.length - 1].students), [], 'tx101 has a Trauma shift again')
  // Trauma for NonT, the same day and shift: a trade like any other.
  const same = base.map((x) => (x.memberId === 'tx105' && x.date === '2026-12-14' ? { ...x, date: '2026-12-13', shiftId: '0800-1600' } : x))
  const nont = same.find((x) => x.memberId === 'tx103' && x.date === '2026-12-13' && x.shiftId === '0800-1600')!
  const swap = findTradesFor(s.config, {}, same, 'tx103', nont, { date: '2026-12-13', shiftId: '0800-1600', requirementId: 'er-trauma' })
  const idea = swap.ideas.find((x) => x.moves.length === 2 && x.moves[1].memberId === 'tx105')!
  assert.ok(idea, 'swap places with tx105 the same shift')
  assert.equal(idea.moves[0].to.requirementId, 'er-trauma')
  assert.equal(idea.moves[1].to.requirementId, 'er-nont')
})

test('the summary for the school: one swap per line; a three-way trade as swaps in turn that end the same way', async () => {
  const { schoolRequests } = await import('./sheet.ts')
  const s = school()
  const base = s.config.baseline!.students
  const [a, b, c] = ['tx101', 'tx103', 'tx105'].map((id) => base.find((x) => x.memberId === id && x.date !== '2026-12-07' && x.date !== '2026-12-10')!)
  const move = (x: StudentAssignment, y: StudentAssignment) => ({ memberId: x.memberId, from: x, to: { ...y, memberId: x.memberId } })
  const sets = schoolRequests(s.config, [{ moves: [move(a, b), move(b, a)] }, { moves: [move(a, b), move(b, c), move(c, a)] }])
  assert.equal(sets[0].lines.length, 1)
  assert.match(sets[0].lines[0], /^.+ อยู่เวร ER-\S+ \S+ \d+ \S+ \d\d\.\d\d-\d\d\.\d\d ขอแลกเวรกับ .+ อยู่เวร /)
  assert.equal(sets[1].lines.length, 2, 'three people: two swaps')
  // Made in turn, the swaps leave everyone with what the three-way trade gives them.
  const name = (id: string) => s.config.members.find((m) => m.id === id)!.name
  const holds = new Map([[a.memberId, 'a'], [b.memberId, 'b'], [c.memberId, 'c']])
  for (const l of sets[1].lines) {
    const [x, y] = [...holds.keys()].filter((id) => l.includes(name(id))).sort((p, q) => l.indexOf(name(p)) - l.indexOf(name(q)))
    const hx = holds.get(x)!
    holds.set(x, holds.get(y)!)
    holds.set(y, hx)
  }
  assert.deepEqual([holds.get(a.memberId), holds.get(b.memberId), holds.get(c.memberId)], ['b', 'c', 'a'])
})

test('the school summary after a list already sent: only trades since then, oldest first, numbered on; an undone sent trade is a cancellation', async () => {
  const { schoolSinceSheet } = await import('./sheet.ts')
  const s = school()
  s.schedule = null
  const base = s.config.baseline!.students
  const on = (id: string, date: string) => base.some((x) => x.memberId === id && x.date === date)
  const a = base[0]
  const b = base.find((x) => x.memberId !== a.memberId && x.date !== a.date && !on(x.memberId, a.date) && !on(a.memberId, x.date))!
  const [t1] = suggestTrades(s, host, [swap(a, b)])
  actOnTrade(s, as(a.memberId), t1.id, 'agree')
  actOnTrade(s, as(b.memberId), t1.id, 'agree')
  t1.resolvedAt = 1000
  assert.deepEqual(schoolSinceSheet(s, 2000, 21).slice(1).map((r) => r[1]), ['ยังไม่มีการแลกใหม่'], 'sent already')
  const later = schoolSinceSheet(s, 500, 21)
  assert.equal(later[1][0], '21')
  assert.match(later[1][1], /ขอแลกเวรกับ/)
  // Undone after the list was sent: a cancellation line.
  actOnTrade(s, host, t1.id, 'undo')
  const undone = schoolSinceSheet(s, 2000, 21)
  assert.match(undone[1][1], /^ยกเลิกการแลก/)
  assert.equal(t1.resolvedAt, 1000, 'when it was made stays')
})
