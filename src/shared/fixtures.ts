// Synthetic rosters for tests (made-up students, no real names).
import type { Grid } from './importRoster.ts'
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

const DAYS = ['จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์', 'อาทิตย์']
const NAMES = ['Anong Kaew', 'Boon Chai', 'Chana Dee', 'Duan Fah', 'Ekk Rat', 'Fon Sai']

/**
 * A school-style sheet, two weeks from Mon 7 Dec 2026, six synthetic students: day 08–16 (Thursday split 08–12 /
 * 12–16) and evening 16–24; two places; a class merged down Tuesday day for everyone; SDL; week 1's title is wrong.
 */
export function schoolGrid(): Grid {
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

export const blank = (): SessionConfig => ({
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

