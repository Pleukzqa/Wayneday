import assert from 'node:assert/strict'
import { test } from 'node:test'
import { examClash, examNear, shiftPoints } from './calendar.ts'
import { buildAiPrompt } from './ai.ts'
import { arrangeStudents, placeKey, studentCellIssues, studentOccs } from './students.ts'
import { DEFAULT_STUDENTS, type SessionConfig } from './types.ts'

/** An ER week like a school's: day 08–16 (Thursday split 08–12 / 12–16) and evening 16–24, synthetic students. */
export function erWeek(): SessionConfig {
  const all = [0, 1, 2, 3, 4, 5, 6]
  return {
    title: 'ER',
    rosterMode: 'hospital',
    noDuty: true,
    duty: [],
    presentationOverrides: [],
    startDate: '2026-12-21',
    endDate: '2026-12-27',
    holidays: [],
    jobs: [{ id: 'er', name: 'ER' }],
    shifts: [
      { id: 'day', name: 'Day', start: '08:00', end: '16:00', days: [0, 1, 2, 3, 5, 6], requirements: [{ id: 'p', jobId: 'er', memberType: 'any', count: 2, min: 2 }] },
      { id: 'am', name: 'Thu AM', start: '08:00', end: '12:00', days: [4], requirements: [{ id: 'p', jobId: 'er', memberType: 'any', count: 2, min: 2 }] },
      { id: 'pm', name: 'Thu PM', start: '12:00', end: '16:00', days: [4], requirements: [{ id: 'p', jobId: 'er', memberType: 'any', count: 2, min: 2 }] },
      { id: 'eve', name: 'Evening', start: '16:00', end: '24:00', days: all, requirements: [{ id: 'p', jobId: 'er', memberType: 'any', count: 2, min: 2 }] },
    ],
    overrides: [],
    members: Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, name: `Student ${i}`, type: 'student' as const, jobs: [] })),
    students: { ...DEFAULT_STUDENTS, auto: true, points: { on: true, weekday: 1, weekend: 2 } },
    presentations: [],
    extraConditions: '',
    exams: [
      { id: 'e1', name: 'Written', date: '2026-12-24', start: '08:00', end: '12:00', weight: 2 },
      { id: 'e2', name: 'OSCE', date: '2026-12-25', start: '08:00', end: '16:00', weight: 3 },
      { id: 'e3', name: 'Long case', date: '2026-12-28', start: '08:00', end: '12:00', weight: 2 },
    ],
  }
}

test('exams: shifts that overlap one have no student places; resting hours before one block more', () => {
  const c = erWeek()
  assert.equal(examClash(c, 'am', '2026-12-24')?.id, 'e1')
  assert.equal(examClash(c, 'pm', '2026-12-24'), undefined, 'starts as the exam ends')
  assert.equal(examClash(c, 'day', '2026-12-25')?.id, 'e2')
  assert.equal(examClash(c, 'eve', '2026-12-25'), undefined)
  assert.equal(examClash(c, 'eve', '2026-12-23'), undefined, 'no rest set: the night before is allowed')
  c.examRest = 10
  assert.equal(examClash(c, 'eve', '2026-12-23')?.id, 'e1', 'ends 8 hours before')
  assert.equal(examClash(c, 'eve', '2026-12-27')?.id, 'e3', 'an exam after the roster’s last day still counts')
  assert.equal(examClash(c, 'day', '2026-12-23'), undefined, 'ends 16 hours before')
  const occs = studentOccs(c, [])
  assert.ok(!occs.some((o) => o.shiftId === 'am' && o.date === '2026-12-24'))
  assert.ok(!occs.some((o) => o.shiftId === 'day' && o.date === '2026-12-25'))
  assert.ok(occs.some((o) => o.shiftId === 'pm' && o.date === '2026-12-24'))
})

test('exam points: the night before counts in full, further away less; the heaviest exam counts, not the sum', () => {
  const c = erWeek()
  assert.equal(shiftPoints(c, 'eve', '2026-12-23'), 1 + 2, 'Wed evening, 8 h before the written exam')
  assert.equal(shiftPoints(c, 'day', '2026-12-23'), 1 + 1.2, 'Wed day: 16 h before (0.6 × 2) beats 40 h before the OSCE (0.3 × 3)')
  assert.equal(shiftPoints(c, 'pm', '2026-12-24'), 1 + 1.8, 'right after the written exam (0.5 × 2) but 16 h before the OSCE (0.6 × 3)')
  assert.equal(shiftPoints(c, 'eve', '2026-12-24'), 1 + 3, 'the night before the OSCE')
  assert.equal(shiftPoints(c, 'eve', '2026-12-25'), 1 + 1.5, 'the evening after the all-day OSCE')
  assert.deepEqual(examNear(c, 'eve', '2026-12-25')?.after, true)
  assert.equal(shiftPoints(c, 'eve', '2026-12-27'), 2 + 2, 'Sunday evening before the Monday exam')
  assert.equal(shiftPoints(c, 'eve', '2026-12-21'), 1 + 0.3, '56 h before the written exam')
  assert.equal(shiftPoints(c, 'day', '2026-12-26'), 2 + 0.6, 'Saturday day: 40 h before the Monday exam (0.3 × 2)')
  c.students.points = { on: true, weekday: 1, weekend: 2, fixed: { 'eve|2026-12-23': 5 } }
  assert.equal(shiftPoints(c, 'eve', '2026-12-23'), 5, 'points set by hand win')
  c.students.points = { on: false, weekday: 1, weekend: 2 }
  assert.equal(shiftPoints(c, 'eve', '2026-12-23'), 1, 'points off: 1 each')
})

test('exams: arranging never uses a clashing shift, a hand-placed one is marked, and the AI prompt names them', () => {
  const c = erWeek()
  const r = arrangeStudents(c, {}, [], 1, 4000)
  assert.ok(r.ok)
  if (!r.ok) return
  assert.ok(r.students.length > 0)
  assert.ok(!r.students.some((x) => examClash(c, x.shiftId, x.date)))
  const issues = studentCellIssues(c, {}, [{ date: '2026-12-24', shiftId: 'am', requirementId: 'p', memberId: 's0' }])
  assert.match(issues.get(placeKey({ date: '2026-12-24', shiftId: 'am', requirementId: 'p' }))?.join() ?? '', /Written/)
  const prompt = buildAiPrompt(c, {})
  assert.match(prompt, /"OSCE" 2026-12-25 08:00–16:00 \(difficulty 3\)/)
  assert.match(prompt, /extra points/)
})
