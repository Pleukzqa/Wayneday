import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { createApi, type ApiOptions } from './api.ts'
import { fileStore, postgresStore, type Store } from './store.ts'

// A fake Google: the "credential" is just the email address.
const fakeGoogle: ApiOptions['verifyGoogle'] = async (credential) => {
  if (!credential.includes('@')) throw new Error('bad token')
  return { email: credential.toLowerCase(), name: credential.split('@')[0] }
}

/** The Google Sheet hooks Wayneday called (tests never reach out). */
const hooked: string[] = []

async function serve(store: Store, googleClientId = 'test-client') {
  const app = express()
  app.use('/api', createApi({ store, googleClientId, verifyGoogle: fakeGoogle, secret: 'test-secret-0123456789', callHook: async (url) => void hooked.push(url) }))
  const server = app.listen(0)
  await new Promise((r) => server.once('listening', r))
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
  const call = async (method: string, path: string, opts: { body?: unknown; account?: string; bearer?: string } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(opts.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...(opts.account ? { 'X-Wayneday-Account': opts.account } : {}),
        ...(opts.bearer ? { Authorization: `Bearer ${opts.bearer}` } : {}),
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    })
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (await res.json()) as any }
  }
  const signIn = async (email: string) => (await call('POST', '/auth/google', { body: { credential: email } })).body.token as string
  return { call, signIn, base, close: () => server.close() }
}

const stores: [string, () => Promise<Store>][] = [
  [
    'files',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'wayneday-'))
      after(() => rmSync(dir, { recursive: true, force: true }))
      return fileStore(dir)
    },
  ],
]
if (process.env.TEST_DATABASE_URL) stores.push(['postgres', () => postgresStore(process.env.TEST_DATABASE_URL!)])

for (const [kind, makeStore] of stores) {
  describe(`API with ${kind} storage`, async () => {
    const store = await makeStore()
    const { call, signIn, base, close } = await serve(store)
    after(close)

    test('hosting needs Google sign-in; the creator becomes the owner', async () => {
      assert.equal((await call('GET', '/config')).body.googleClientId, 'test-client')
      assert.equal((await call('POST', '/sessions', { body: { title: 'Ward' } })).status, 401)
      assert.equal((await call('POST', '/auth/google', { body: { credential: 'nope' } })).status, 401)
      const alice = await signIn('Alice@Example.com')
      const created = await call('POST', '/sessions', { body: { title: 'Ward' }, account: alice })
      assert.equal(created.status, 200)
      const v = (await call('GET', `/sessions/${created.body.code}`, { account: alice })).body
      assert.equal(v.me.hostRole, 'owner')
      assert.deepEqual(v.hosts.map((h: { email: string }) => h.email), ['alice@example.com'])
      const anon = (await call('GET', `/sessions/${created.body.code}`)).body
      assert.equal(anon.me.isHost, false)
      assert.equal(anon.hosts, undefined, 'host emails are hidden from members')
      assert.equal(JSON.stringify(anon).includes('alice@example.com'), false)
    })

    test('the owner adds and removes co-hosts; co-hosts can leave but not add', async () => {
      const alice = await signIn('alice@example.com')
      const bob = await signIn('bob@example.com')
      const { code } = (await call('POST', '/sessions', { body: { title: 'Nights' }, account: alice })).body
      assert.equal((await call('GET', `/sessions/${code}`, { account: bob })).body.me.isHost, false)
      assert.equal((await call('PUT', `/sessions/${code}/config`, { body: { title: 'x' }, account: bob })).status, 403)

      assert.equal((await call('POST', `/sessions/${code}/hosts`, { body: { action: 'add', email: 'not-an-email' }, account: alice })).status, 400)
      assert.equal((await call('POST', `/sessions/${code}/hosts`, { body: { action: 'add', email: ' Bob@Example.com ' }, account: alice })).status, 200)
      // Members see who runs it by name only; a co-host who hasn't signed in yet has no name to show.
      const member = (await call('GET', `/sessions/${code}`)).body
      assert.deepEqual(member.organizers, [{ name: 'alice', role: 'owner' }, { name: '', role: 'cohost' }])
      assert.equal(JSON.stringify(member).includes('@example.com'), false)
      const asBob = (await call('GET', `/sessions/${code}`, { account: bob })).body
      assert.equal(asBob.me.hostRole, 'cohost')
      assert.equal(asBob.hosts.find((h: { email: string }) => h.email === 'bob@example.com').name, 'bob', 'their Google name replaces the email')
      assert.deepEqual((await call('GET', `/sessions/${code}`)).body.organizers, [{ name: 'alice', role: 'owner' }, { name: 'bob', role: 'cohost' }])
      assert.equal((await call('PUT', `/sessions/${code}/config`, { body: { title: 'Nights v2' }, account: bob })).status, 200)
      assert.equal((await call('POST', `/sessions/${code}/hosts`, { body: { action: 'add', email: 'carol@example.com' }, account: bob })).status, 403)
      assert.equal((await call('POST', `/sessions/${code}/hosts`, { body: { action: 'remove', email: 'alice@example.com' }, account: bob })).status, 400)

      const mine = (await call('GET', '/me', { account: bob })).body.sessions
      assert.ok(mine.some((s: { code: string; role: string; title: string }) => s.code === code && s.role === 'cohost' && s.title === 'Nights v2'))

      assert.equal((await call('POST', `/sessions/${code}/hosts`, { body: { action: 'remove', email: 'bob@example.com' }, account: bob })).status, 200)
      assert.equal((await call('GET', `/sessions/${code}`, { account: bob })).body.me.isHost, false)
      assert.equal((await call('GET', '/me')).status, 401)
    })

    test('a forged account token is ignored', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      const [body] = alice.split('.')
      const forged = `${Buffer.from(JSON.stringify({ email: 'alice@example.com', name: 'x', exp: Date.now() + 1e9 })).toString('base64url')}.${body}`
      assert.equal((await call('GET', `/sessions/${code}`, { account: forged })).body.me.isHost, false)
    })

    test('parallel saves are all kept, and polling skips unchanged sessions', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      const members = ['a', 'b', 'c', 'd'].map((n) => ({ id: n, name: n, type: 'student', jobs: [] }))
      await call('PUT', `/sessions/${code}/config`, { body: { members }, account: alice })
      const tokens = await Promise.all(
        members.map(async (m) => (await call('POST', `/sessions/${code}/claim`, { body: { memberId: m.id, pin: '1234' } })).body.memberToken as string),
      )
      await Promise.all(
        members.map((m, i) => call('PUT', `/sessions/${code}/responses/${m.id}`, { body: { minInterval: i + 2 }, bearer: tokens[i] })),
      )
      const v = (await call('GET', `/sessions/${code}`)).body
      assert.deepEqual(members.map((m) => v.session.responses[m.id]?.minInterval), [2, 3, 4, 5])
      assert.deepEqual((await call('GET', `/sessions/${code}?since=${v.session.version}`)).body, { unchanged: true })
      assert.ok((await call('GET', `/sessions/${code}?since=${v.session.version - 1}`)).body.session)
    })

    test('point settings and per-date points are kept (and cleaned)', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      const shifts = [{ id: 'oc', name: 'On call', start: '16:00', end: '08:00', days: [0, 1, 2, 3, 4, 5, 6], requirements: [] }]
      const v = (
        await call('PUT', `/sessions/${code}/config`, {
          account: alice,
          body: {
            shifts,
            students: {
              points: {
                on: true, weekday: 1, weekend: '2.5', shifts: { oc: 1.5, gone: 3 },
                fixed: { 'oc|weekend': 4, 'oc|2025-12-24': '6', 'oc|someday': 1, 'gone|weekday': 2 }, maxDiff: '20', presentations: true,
              },
            },
            datePoints: { '2025-12-03': 3, nope: 9 },
          },
        })
      ).body
      assert.deepEqual(v.session.config.students.points, { on: true, weekday: 1, weekend: 2.5, shifts: { oc: 1.5 }, fixed: { 'oc|weekend': 4, 'oc|2025-12-24': 6 }, maxDiff: 20, presentations: true })
      assert.deepEqual(v.session.config.datePoints, { '2025-12-03': 3 })
    })

    test('exams are kept (and cleaned), sorted by time', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      const v = (
        await call('PUT', `/sessions/${code}/config`, {
          account: alice,
          body: {
            exams: [
              { id: 'b', name: 'OSCE', date: '2026-12-25', start: '08:00', end: '16:00', weight: '3' },
              { id: 'a', name: '', date: '2026-12-24', start: '8am', end: 'noon', weight: 99 },
              { id: 'c', name: 'No date', date: 'soon', start: '08:00', end: '12:00', weight: 1 },
            ],
            examRest: '10',
          },
        })
      ).body
      assert.deepEqual(v.session.config.exams, [
        { id: 'a', name: 'Exam', date: '2026-12-24', start: '08:00', end: '16:00', weight: 20 },
        { id: 'b', name: 'OSCE', date: '2026-12-25', start: '08:00', end: '16:00', weight: 3 },
      ])
      assert.equal(v.session.config.examRest, 10)
    })

    test('long shifts, presenter sources and one-day presentations are kept (and cleaned)', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      const shifts = [
        { id: 'n', name: 'Night', start: '16:00', end: '08:00', days: [1], requirements: [{ id: 'wa', jobId: '', count: 1 }, { id: 'wb', jobId: '', count: 1 }] },
        { id: 'l', name: 'Long', start: '08:00', end: '20:00', endDays: 1, days: [6], requirements: [] },
      ]
      const presentations = [
        { id: 'case', name: 'Case', days: [], dates: ['2026-11-10', 'bad'], count: 2, fromShiftId: 'n', fromCount: 1, types: ['student'],
          sources: [{ shiftId: 'n', placeId: 'wa', count: 1 }, { shiftId: 'n', placeId: 'nope', count: 1, when: 'same' }, { shiftId: 'gone', count: 1 }] },
      ]
      const jobs = [{ id: 'j17', name: '17C' }]
      ;(presentations[0].sources as object[]).push({ shiftId: '*', jobId: 'j17', count: 1 }, { shiftId: '*', jobId: 'gone', count: 1 })
      ;(presentations[0].sources[0] as Record<string, unknown>).orShiftIds = ['l', 'n', 'gone']
      ;(presentations[0] as Record<string, unknown>).daysBack = [3, '2']
      ;(presentations[0] as Record<string, unknown>).points = '1.5'
      const presentationOverrides = [
        { date: '2026-11-10', ruleId: 'case', active: true, daysBack: [1, 1] },
        { date: '2026-11-11', ruleId: 'case', active: true, daysBack: [9] },
      ]
      const v = (await call('PUT', `/sessions/${code}/config`, { account: alice, body: { jobs, shifts, presentations, presentationOverrides } })).body
      assert.equal(v.session.config.shifts[1].endDays, 1)
      assert.equal(v.session.config.shifts[0].endDays, undefined)
      const r = v.session.config.presentations[0]
      assert.deepEqual(r.dates, ['2026-11-10'])
      assert.deepEqual(r.daysBack, [2, 3])
      assert.equal(r.points, 1.5)
      assert.deepEqual(v.session.config.presentationOverrides.map((o: { daysBack?: number[] }) => o.daysBack), [[1, 1], undefined])
      assert.deepEqual(r.sources, [
        { shiftId: 'n', placeId: 'wa', orShiftIds: ['l'], count: 1, when: 'before' },
        { shiftId: 'n', count: 1, when: 'same' },
        { shiftId: '*', jobId: 'j17', count: 1, when: 'before' },
        { shiftId: '*', count: 1, when: 'before' },
      ])
    })

    test('dated places are kept (and cleaned)', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      const jobs = [{ id: 'a', name: 'Ward A' }, { id: 'b', name: 'Ward B' }]
      const periods = [
        { jobId: 'a', from: '2026-11-01', to: '2026-11-15' },
        { jobId: 'b', from: '2026-11-30', to: '2026-11-16' },
        { jobId: 'gone', from: '2026-11-01', to: '2026-11-02' },
        { jobId: 'a', from: 'bad', to: '2026-11-02' },
      ]
      const members = [{ id: 'm', name: 'M', type: 'student', jobs: [], periods }, { id: 'n', name: 'N', type: 'student', jobs: [], periods: [] }]
      const v = (await call('PUT', `/sessions/${code}/config`, { account: alice, body: { jobs, members } })).body
      assert.deepEqual(v.session.config.members[0].periods, [
        { jobId: 'a', from: '2026-11-01', to: '2026-11-15' },
        { jobId: 'b', from: '2026-11-16', to: '2026-11-30' },
      ])
      assert.equal(v.session.config.members[1].periods, undefined)
    })

    test('a school roster: busy times, the baseline, priority orders and offered days are kept (and cleaned)', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      const shifts = [{ id: 'd', name: 'Day', start: '08:00', end: '16:00', days: [1], requirements: [{ id: 'er', jobId: 'er', memberType: 'any', count: 2 }] }]
      const busy = [{ date: '2026-12-08', start: '08:00', end: '12:00', label: 'Class' }, { date: 'never', start: '08:00', end: '12:00', label: 'x' }]
      const members = [{ id: 'm', name: 'M', type: 'student', busy }, { id: 'n', name: 'N', type: 'student' }]
      const baseline = {
        students: [
          { date: '2026-12-07', shiftId: 'd', requirementId: 'er', memberId: 'm' },
          { date: '2026-12-07', shiftId: 'd', requirementId: 'gone', memberId: 'n' },
          { date: '2026-12-07', shiftId: 'd', requirementId: 'er', memberId: 'ghost' },
        ],
        source: 'school.xlsx',
        importedAt: 5,
      }
      const body = { jobs: [{ id: 'er', name: 'ER' }], shifts, members, baseline, priorities: ['trades', 'nonsense', 'trades', 'fair'] }
      const v = (await call('PUT', `/sessions/${code}/config`, { account: alice, body })).body
      assert.deepEqual(v.session.config.members[0].busy, [busy[0]])
      assert.equal(v.session.config.members[1].busy, undefined)
      assert.deepEqual(v.session.config.baseline, { students: [baseline.students[0]], source: 'school.xlsx', importedAt: 5 })
      assert.deepEqual(v.session.config.priorities, ['trades', 'fair', 'requests', 'examWeek'])
      const m = (await call('POST', `/sessions/${code}/claim`, { body: { memberId: 'm', pin: '1234' } })).body.memberToken as string
      await call('PUT', `/sessions/${code}/responses/m`, { body: { offer: ['2026-12-09', 'x', '2026-12-08'], priorities: ['pattern', 'keep'] }, bearer: m })
      const r = (await call('GET', `/sessions/${code}`)).body.session.responses.m
      assert.deepEqual(r.offer, ['2026-12-08', '2026-12-09'])
      await call('PUT', `/sessions/${code}/responses/m`, { body: { minInterval: 0, note: 'Two in a row is fine' }, bearer: m })
      const again = (await call('GET', `/sessions/${code}`, { bearer: m })).body.session.responses.m
      assert.equal(again.minInterval, 0, 'same-day shifts allowed')
      assert.equal(again.note, 'Two in a row is fine')
      assert.equal((await call('GET', `/sessions/${code}`)).body.session.responses.m.note, '', 'notes are private to them and the hosts')
      assert.equal((await call('GET', `/sessions/${code}`, { account: alice })).body.session.responses.m.note, 'Two in a row is fine')
      const marks = {
        unavailable: ['2026-12-07'],
        blocked: [{ date: '2026-12-08', shiftId: 'd' }, { date: '2026-12-08', shiftId: 'd' }, { date: 'x', shiftId: 'd' }, { date: '2026-12-09' }],
        avoid: [{ date: '2026-12-10', level: 2, shiftId: 'd' }, { date: '2026-12-10', level: 1 }, { date: '2026-12-10', level: 3, shiftId: 'd' }],
        reasons: { '2026-12-08': 'class', '2026-12-10': 'travel', '2026-12-11': 'unmarked' },
      }
      await call('PUT', `/sessions/${code}/responses/m`, { body: marks, bearer: m })
      // Reasons are private: read as the student.
      const marked = (await call('GET', `/sessions/${code}`, { bearer: m })).body.session.responses.m
      assert.deepEqual(marked.blocked, [{ date: '2026-12-08', shiftId: 'd' }])
      assert.deepEqual(marked.avoid, [{ date: '2026-12-10', level: 2, shiftId: 'd' }, { date: '2026-12-10', level: 1 }])
      assert.deepEqual(marked.reasons, { '2026-12-08': 'class', '2026-12-10': 'travel' })
      assert.deepEqual(r.priorities, ['pattern', 'days', 'exams', 'spacing', 'companions', 'doctors'], 'unknown wishes dropped')
    })

    test('proposing a trade: someone in it proposes, the other agrees and it’s made; a host can undo it; the trade board; spread out is kept', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      const shifts = [{ id: 'd', name: 'Day', start: '08:00', end: '16:00', days: [1], requirements: [{ id: 'er', jobId: 'er', memberType: 'any', count: 1 }] }]
      const members = [{ id: 'm', name: 'M', type: 'student' }, { id: 'n', name: 'N', type: 'student' }, { id: 'o', name: 'O', type: 'student' }]
      const at = (date: string, memberId: string) => ({ date, shiftId: 'd', requirementId: 'er', memberId })
      const baseline = { students: [at('2026-12-07', 'm'), at('2026-12-14', 'n')], source: 'school.xlsx', importedAt: 5 }
      await call('PUT', `/sessions/${code}/config`, { account: alice, body: { jobs: [{ id: 'er', name: 'ER' }], shifts, members, baseline } })
      const claim = async (id: string) => (await call('POST', `/sessions/${code}/claim`, { body: { memberId: id, pin: '1234' } })).body.memberToken as string
      const [m, n, o] = [await claim('m'), await claim('n'), await claim('o')]
      const moves = [
        { memberId: 'm', from: at('2026-12-07', 'm'), to: at('2026-12-14', 'm') },
        { memberId: 'n', from: at('2026-12-14', 'n'), to: at('2026-12-07', 'n') },
      ]
      assert.equal((await call('POST', `/sessions/${code}/propose-trade`, { body: { moves }, bearer: o })).status, 403, 'not in it')
      const v = (await call('POST', `/sessions/${code}/propose-trade`, { body: { moves }, bearer: m })).body
      const [tr] = v.session.trades
      assert.deepEqual([tr.by, tr.agreed, tr.status], ['m', ['m'], 'suggested'])
      const agreed = (await call('POST', `/sessions/${code}/trades/${tr.id}`, { body: { action: 'agree' }, bearer: n })).body
      assert.equal(agreed.session.trades[0].status, 'done', 'everyone approved: made at once')
      assert.equal(agreed.session.trades[0].auto, true)
      assert.equal((await call('POST', `/sessions/${code}/trades/${tr.id}`, { body: { action: 'undo' }, bearer: m })).status, 403, 'only hosts undo')
      // A linked Google Sheet is refreshed whenever trades change; the link is only shown to hosts.
      const hook = 'https://script.google.com/macros/s/AKfycbx0123456789abcdefghijKLMNOP/exec'
      assert.equal((await call('POST', `/sessions/${code}/sheet-hook`, { body: { url: 'https://example.com/x' }, account: alice })).status, 400, 'only an Apps Script web app')
      assert.equal((await call('POST', `/sessions/${code}/sheet-hook`, { body: { url: hook }, bearer: m })).status, 403, 'hosts only')
      const linked = (await call('POST', `/sessions/${code}/sheet-hook`, { body: { url: hook }, account: alice })).body
      assert.equal(linked.sheetHook, hook)
      assert.equal((await call('GET', `/sessions/${code}`, { bearer: m })).body.sheetHook, undefined, 'members don’t see it')
      assert.equal((await call('GET', `/sessions/${code}`, { bearer: m })).body.session.sheetHook, undefined)
      const calls = hooked.length
      const undone = (await call('POST', `/sessions/${code}/trades/${tr.id}`, { body: { action: 'undo' }, account: alice })).body
      assert.equal(undone.session.trades[0].status, 'undone')
      await new Promise((r) => setTimeout(r, 20))
      assert.deepEqual(hooked.slice(calls), [hook], 'the trade changed: the Sheet is told')
      // The trade board: announce, see it in the sheet, take it down.
      const posted = await call('POST', `/sessions/${code}/posts`, { body: { action: 'add', memberId: 'm', kind: 'out', date: '2026-12-07', shiftId: 'd', text: 'any Monday' }, bearer: m })
      assert.equal(posted.status, 200)
      const [post] = posted.body.session.posts
      assert.deepEqual([post.memberId, post.kind, post.text], ['m', 'out', 'any Monday'])
      assert.equal((await call('POST', `/sessions/${code}/posts`, { body: { action: 'add', memberId: 'm', kind: 'out', date: '2026-12-07', shiftId: 'd' }, bearer: n })).status, 403, 'not their shift to announce')
      assert.equal((await call('POST', `/sessions/${code}/posts`, { body: { action: 'close', id: post.id }, bearer: n })).status, 403)
      assert.match(await (await fetch(`${base}/sessions/${code}/sheet.csv?tab=board`)).text(), /any Monday/)
      const closed = (await call('POST', `/sessions/${code}/posts`, { body: { action: 'close', id: post.id }, bearer: m })).body
      assert.ok(closed.session.posts[0].closedAt)
      await call('PUT', `/sessions/${code}/responses/m`, { body: { spread: true }, bearer: m })
      await call('PUT', `/sessions/${code}/responses/n`, { body: { spread: true, preference: 'dense' }, bearer: n })
      const rs = (await call('GET', `/sessions/${code}`)).body.session.responses
      assert.equal(rs.m.spread, true)
      assert.equal(rs.n.spread, undefined, 'grouped and spread out at once: grouped')
    })

    test('the sheet.csv a Google Sheet pulls in: the school roster as CSV, never anyone’s note', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      const shifts = [{ id: 'd', name: 'Day', start: '08:00', end: '16:00', days: [1], requirements: [{ id: 'er', jobId: 'er', memberType: 'any', count: 1 }] }]
      const members = [{ id: 'm', name: 'Mali Dee', type: 'student' }, { id: 'n', name: 'Nok Sai', type: 'student' }]
      const at = (date: string, memberId: string) => ({ date, shiftId: 'd', requirementId: 'er', memberId })
      const baseline = { students: [at('2026-12-07', 'm'), at('2026-12-14', 'n')], source: 'school.xlsx', importedAt: 5 }
      const minShifts = [{ jobId: 'er', min: 1 }, { jobId: 'nope', min: 1 }, { min: 2 }, { shiftId: 'd', jobId: 'er', min: 99 }]
      const saved = (await call('PUT', `/sessions/${code}/config`, { account: alice, body: { startDate: '2026-12-07', endDate: '2026-12-20', jobs: [{ id: 'er', name: 'ER' }], shifts, members, baseline, minShifts } })).body
      assert.deepEqual(saved.session.config.minShifts, [{ jobId: 'er', min: 1 }, { jobId: 'er', shiftId: 'd', min: 50 }], 'unknown places and empty kinds dropped, capped')
      const m = (await call('POST', `/sessions/${code}/claim`, { body: { memberId: 'm', pin: '1234' } })).body.memberToken as string
      await call('PUT', `/sessions/${code}/responses/m`, { body: { note: 'secret note' }, bearer: m })
      for (const tab of ['roster', 'people', 'trades', 'board', 'shifts', 'school']) {
        const res = await fetch(`${base}/sessions/${code}/sheet.csv?tab=${tab}`)
        assert.equal(res.status, 200)
        assert.match(res.headers.get('content-type') ?? '', /text\/csv/)
        const text = await res.text()
        assert.ok(!text.includes('secret note'))
        if (tab === 'roster') assert.match(text, /Mali,Dee,ER/)
      }
    })

    test('access keys: the owner makes one (shown once), it runs the session as a co-host, and stops when removed', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      await call('PUT', `/sessions/${code}/config`, { body: { members: [{ id: 'm', name: 'M', type: 'student' }] }, account: alice })
      const m = (await call('POST', `/sessions/${code}/claim`, { body: { memberId: 'm', pin: '1234' } })).body.memberToken as string
      await call('PUT', `/sessions/${code}/responses/m`, { body: { note: 'private' }, bearer: m })
      assert.equal((await call('POST', `/sessions/${code}/keys`, { body: { action: 'add', name: 'Claude' }, bearer: m })).status, 403)
      const made = (await call('POST', `/sessions/${code}/keys`, { body: { action: 'add', name: 'Claude' }, account: alice })).body
      assert.match(made.newKey, /^wk_/)
      assert.deepEqual(made.keys.map((k: { name: string }) => k.name), ['Claude'])
      const asKey = (await call('GET', `/sessions/${code}`, { bearer: made.newKey })).body
      assert.equal(asKey.me.isHost, true)
      assert.equal(asKey.me.hostRole, 'cohost')
      assert.equal(asKey.session.responses.m.note, 'private', 'a host sees notes')
      assert.equal(asKey.newKey, undefined, 'never shown again')
      assert.equal((await call('GET', `/sessions/${code}`, { bearer: 'wk_wrong' })).body.me.isHost, false)
      await call('POST', `/sessions/${code}/keys`, { body: { action: 'remove', id: made.keys[0].id }, account: alice })
      assert.equal((await call('GET', `/sessions/${code}`, { bearer: made.newKey })).body.me.isHost, false)
    })

    test('"I’m ready!" is kept with the answers, and can be taken back', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      await call('PUT', `/sessions/${code}/config`, { body: { members: [{ id: 'm', name: 'M', type: 'student' }, { id: 'n', name: 'N', type: 'student' }] }, account: alice })
      const claim = async (id: string) => (await call('POST', `/sessions/${code}/claim`, { body: { memberId: id, pin: '1234' } })).body.memberToken as string
      const [m, n] = [await claim('m'), await claim('n')]
      const at = Date.now() - 1000
      await call('PUT', `/sessions/${code}/responses/m`, { body: { minInterval: 3, ready: at }, bearer: m })
      await call('PUT', `/sessions/${code}/responses/n`, { body: { ready: 'soon' }, bearer: n })
      let v = (await call('GET', `/sessions/${code}`)).body
      assert.equal(v.session.responses.m.ready, at)
      assert.equal(v.session.responses.n.ready, undefined)
      await call('PUT', `/sessions/${code}/responses/m`, { body: { minInterval: 3 }, bearer: m })
      v = (await call('GET', `/sessions/${code}`)).body
      assert.equal(v.session.responses.m.ready, undefined)
    })

    test('reasons for days off: kept only for marked days, needed for ✕/!!!/!! before ready, private', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      await call('PUT', `/sessions/${code}/config`, { body: { members: [{ id: 'm', name: 'M', type: 'student' }, { id: 'n', name: 'N', type: 'student' }] }, account: alice })
      const claim = async (id: string) => (await call('POST', `/sessions/${code}/claim`, { body: { memberId: id, pin: '1234' } })).body.memberToken as string
      const [m, n] = [await claim('m'), await claim('n')]
      const answer = { unavailable: ['2026-11-03'], avoid: [{ date: '2026-11-05', level: 2 }], reasons: { '2026-11-03': 'Exam', '2026-11-09': 'not marked' } }
      assert.equal((await call('PUT', `/sessions/${code}/responses/m`, { body: { ...answer, ready: Date.now() - 1000 }, bearer: m })).status, 400)
      const saved = (await call('PUT', `/sessions/${code}/responses/m`, { body: answer, bearer: m })).body
      assert.deepEqual(saved.session.responses.m.reasons, { '2026-11-03': 'Exam' })
      const done = { ...answer, reasons: { ...answer.reasons, '2026-11-05': 'Family' }, ready: Date.now() - 1000 }
      assert.equal((await call('PUT', `/sessions/${code}/responses/m`, { body: done, bearer: m })).status, 200)
      assert.equal((await call('GET', `/sessions/${code}`, { bearer: n })).body.session.responses.m.reasons, undefined)
      assert.equal((await call('GET', `/sessions/${code}`)).body.session.responses.m.reasons, undefined)
      assert.equal((await call('GET', `/sessions/${code}`, { account: alice })).body.session.responses.m.reasons['2026-11-05'], 'Family')
    })

    test('locked slots are kept with the roster; anything that isn’t a lock key is dropped', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      const schedule = { status: 'review', assignments: [], students: [], presenters: [], generatedAt: 1, reviewUntil: Date.now() + 1e6, source: 'manual', pinned: ['s|2026-11-03|n||m', 'p|2026-11-04|mr|m', 'junk', 's|2026-11-03|n||m'] }
      const v = (await call('PUT', `/sessions/${code}/schedule`, { account: alice, body: schedule })).body
      assert.deepEqual(v.session.schedule.pinned, ['s|2026-11-03|n||m', 'p|2026-11-04|mr|m'])
    })

    test('the hospital roster can be left blank', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      let v = (await call('PUT', `/sessions/${code}/config`, { account: alice, body: { noDuty: true } })).body
      assert.equal(v.session.config.noDuty, true)
      v = (await call('PUT', `/sessions/${code}/config`, { account: alice, body: { noDuty: 'yes' } })).body
      assert.equal(v.session.config.noDuty, undefined)
    })

    test('host notes reach only their member; a reasoned edit becomes one', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      const members = [{ id: 'm', name: 'M', type: 'student' }, { id: 'n', name: 'N', type: 'student' }]
      await call('PUT', `/sessions/${code}/config`, { body: { members }, account: alice })
      const claim = async (id: string) => (await call('POST', `/sessions/${code}/claim`, { body: { memberId: id, pin: '1234' } })).body.memberToken as string
      const [m, n] = [await claim('m'), await claim('n')]
      assert.equal((await call('POST', `/sessions/${code}/notes`, { body: { memberId: 'm', text: 'x' }, bearer: n })).status, 403)
      await call('POST', `/sessions/${code}/notes`, { body: { memberId: 'm', text: 'Please add your exam dates' }, account: alice })
      await call('PUT', `/sessions/${code}/responses/n`, { body: { minInterval: 4, hostReason: 'Needed for the roster' }, account: alice })
      const asM = (await call('GET', `/sessions/${code}`, { bearer: m })).body.session.notes
      const asN = (await call('GET', `/sessions/${code}`, { bearer: n })).body.session.notes
      const anon = (await call('GET', `/sessions/${code}`)).body.session.notes
      assert.deepEqual(asM.map((x: { text: string; by: string }) => [x.text, x.by]), [['Please add your exam dates', 'alice']])
      assert.deepEqual(asN.map((x: { text: string; change?: object }) => [x.text, Boolean(x.change)]), [['Needed for the roster', true]])
      assert.deepEqual(anon, [])
      assert.equal((await call('GET', `/sessions/${code}`, { account: alice })).body.session.notes.length, 2)
      assert.equal((await call('POST', `/sessions/${code}/notes/${asM[0].id}/read`, { bearer: n })).status, 403)
      const read = (await call('POST', `/sessions/${code}/notes/${asM[0].id}/read`, { bearer: m })).body
      assert.ok(read.session.notes[0].readAt)
    })

    test('feedback after the roster is final: private to its writer and the hosts', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      await call('PUT', `/sessions/${code}/config`, { body: { members: [{ id: 'm', name: 'M', type: 'student' }, { id: 'n', name: 'N', type: 'student' }] }, account: alice })
      const claim = async (id: string) => (await call('POST', `/sessions/${code}/claim`, { body: { memberId: id, pin: '1234' } })).body.memberToken as string
      const [m, n] = [await claim('m'), await claim('n')]
      const f = { ratings: { fair: 5, overall: 4 }, text: 'Good', anonymous: true }
      assert.equal((await call('PUT', `/sessions/${code}/feedback`, { body: f, bearer: m })).status, 409, 'not before it’s final')
      const schedule = { status: 'final', assignments: [], students: [], presenters: [], generatedAt: Date.now(), reviewUntil: 0, source: 'manual' }
      await call('PUT', `/sessions/${code}/schedule`, { body: schedule, account: alice })
      assert.equal((await call('PUT', `/sessions/${code}/feedback`, { body: f, bearer: m })).status, 200)
      assert.deepEqual((await call('GET', `/sessions/${code}`, { bearer: n })).body.session.feedback, [])
      assert.deepEqual((await call('GET', `/sessions/${code}`)).body.session.feedback, [])
      assert.equal((await call('GET', `/sessions/${code}`, { bearer: m })).body.session.feedback[0].memberId, 'm')
      const asHost = (await call('GET', `/sessions/${code}`, { account: alice })).body.session.feedback
      assert.deepEqual(asHost.map((x: { memberId: string; ratings: object; text: string }) => [x.memberId, x.ratings, x.text]), [['', { fair: 5, overall: 4 }, 'Good']])
    })

    test('the hosts’ draft arrangement is kept for hosts only and cleared on publishing', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      await call('PUT', `/sessions/${code}/config`, { body: { members: [{ id: 'm', name: 'M', type: 'student' }] }, account: alice })
      const m = (await call('POST', `/sessions/${code}/claim`, { body: { memberId: 'm', pin: '1234' } })).body.memberToken as string
      const roster = { assignments: [], students: [{ date: '2026-11-02', shiftId: 'n', memberId: 'm' }], presenters: [] }
      assert.equal((await call('PUT', `/sessions/${code}/draft`, { body: { roster, source: 'solver', notes: [] }, bearer: m })).status, 403)
      await call('PUT', `/sessions/${code}/draft`, { body: { roster, source: 'manual', notes: ['Morning report short once'] }, account: alice })
      const draft = (await call('GET', `/sessions/${code}`, { account: alice })).body.session.draft
      assert.deepEqual([draft.roster.students, draft.source, draft.notes], [roster.students, 'manual', ['Morning report short once']])
      assert.equal((await call('GET', `/sessions/${code}`, { bearer: m })).body.session.draft, null, 'members never get it')
      assert.equal((await call('GET', `/sessions/${code}`)).body.session.draft, null)
      const schedule = { status: 'review', ...roster, generatedAt: Date.now(), reviewUntil: Date.now() + 1e6, source: 'manual' }
      await call('PUT', `/sessions/${code}/schedule`, { body: schedule, account: alice })
      assert.equal((await call('GET', `/sessions/${code}`, { account: alice })).body.session.draft, null, 'published: nothing left to try out')
      // Saved for later: kept for hosts, never sent to members.
      await call('POST', `/sessions/${code}/saved`, { body: { action: 'add', name: 'Plan B', roster, source: 'solver', notes: [] }, account: alice })
      const saved = (await call('GET', `/sessions/${code}`, { account: alice })).body.session.saved
      assert.deepEqual([saved.length, saved[0].name, saved[0].roster.students], [1, 'Plan B', roster.students])
      assert.deepEqual((await call('GET', `/sessions/${code}`, { bearer: m })).body.session.saved, [])
      assert.equal((await call('POST', `/sessions/${code}/saved`, { body: { action: 'add', name: 'x', roster }, bearer: m })).status, 403)
      await call('POST', `/sessions/${code}/saved`, { body: { action: 'remove', id: saved[0].id }, account: alice })
      assert.deepEqual((await call('GET', `/sessions/${code}`, { account: alice })).body.session.saved, [])
    })

    test('PIN guessing is slowed down per name', async () => {
      const alice = await signIn('alice@example.com')
      const { code } = (await call('POST', '/sessions', { body: {}, account: alice })).body
      await call('PUT', `/sessions/${code}/config`, { body: { members: [{ id: 'm', name: 'M', type: 'student' }] }, account: alice })
      assert.equal((await call('POST', `/sessions/${code}/claim`, { body: { memberId: 'm', pin: '1111' } })).status, 200)
      const statuses = []
      for (let i = 0; i < 9; i++) statuses.push((await call('POST', `/sessions/${code}/claim`, { body: { memberId: 'm', pin: '9999' } })).status)
      assert.deepEqual(statuses.slice(0, 7), Array(7).fill(401))
      assert.equal(statuses.at(-1), 429)
    })
  })
}

test('with a host list, only listed accounts (or domains) can create sessions; co-hosts still work', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wayneday-'))
  after(() => rmSync(dir, { recursive: true, force: true }))
  const app = express()
  app.use('/api', createApi({ store: fileStore(dir), googleClientId: 'c', verifyGoogle: fakeGoogle, secret: 'x'.repeat(32), hostAllowlist: ['Me@Gmail.com', '@docchula.com'] }))
  const server = app.listen(0)
  await new Promise((r) => server.once('listening', r))
  after(() => server.close())
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
  const post = async (path: string, account: string, body: unknown) =>
    fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Wayneday-Account': account }, body: JSON.stringify(body) })
  const signIn = async (email: string) =>
    ((await (await fetch(`${base}/auth/google`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: email }) })).json()) as { token: string }).token
  const me = await signIn('me@gmail.com')
  const chula = await signIn('friend@docchula.com')
  const stranger = await signIn('stranger@gmail.com')
  assert.equal((await post('/sessions', stranger, {})).status, 403)
  assert.equal((await post('/sessions', chula, {})).status, 200)
  const created = await post('/sessions', me, {})
  assert.equal(created.status, 200)
  const { code } = (await created.json()) as { code: string }
  const meInfo = (await (await fetch(`${base}/me`, { headers: { 'X-Wayneday-Account': stranger } })).json()) as { canHost: boolean }
  assert.equal(meInfo.canHost, false)
  // The stranger can still be a co-host on someone's roster.
  assert.equal((await post(`/sessions/${code}/hosts`, me, { action: 'add', email: 'stranger@gmail.com' })).status, 200)
  const v = (await (await fetch(`${base}/sessions/${code}`, { headers: { 'X-Wayneday-Account': stranger } })).json()) as { me: { hostRole: string } }
  assert.equal(v.me.hostRole, 'cohost')
})

test('a session made before sign-in gets its signed-in host as owner', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'wayneday-'))
  after(() => rmSync(dir, { recursive: true, force: true }))
  const store = fileStore(dir)
  const old = await serve(store, '')
  const { code, hostToken } = (await old.call('POST', '/sessions', { body: { title: 'Old' } })).body
  old.close()
  const now = await serve(store)
  after(now.close)
  const alice = await now.signIn('alice@example.com')
  const v = (await now.call('GET', `/sessions/${code}`, { bearer: hostToken, account: alice })).body
  assert.equal(v.me.hostRole, 'owner')
  assert.equal((await now.call('GET', `/sessions/${code}`, { account: alice })).body.me.hostRole, 'owner', 'works without the device token now')
})
