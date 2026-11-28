import { getLang, weekdayShort } from './i18n.ts'

// Calendar helpers on plain YYYY-MM-DD strings, computed in UTC so time zones never shift a date.

const DAY_MS = 86_400_000

export function parseDate(s: string): number {
  const [y, m, d] = s.split('-').map(Number)
  return Date.UTC(y, m - 1, d)
}

export function formatDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

export function addDays(s: string, n: number): string {
  return formatDate(parseDate(s) + n * DAY_MS)
}

/** Whole days from a to b (b - a). */
export function dayDiff(a: string, b: string): number {
  return Math.round((parseDate(b) - parseDate(a)) / DAY_MS)
}

export function dateRange(start: string, end: string): string[] {
  if (!isDate(start) || !isDate(end)) return []
  const out: string[] = []
  for (let d = start; d <= end && out.length < 400; d = addDays(d, 1)) out.push(d)
  return out
}

export function weekday(s: string): number {
  return new Date(parseDate(s)).getUTCDay()
}

export function isDate(s: unknown): s is string {
  return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(parseDate(s))
}

export const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

export function shortDate(s: string): string {
  const d = new Date(parseDate(s))
  return `${weekdayShort()[d.getUTCDay()]} ${d.getUTCDate()}/${d.getUTCMonth() + 1}`
}

/** "1 Dec 2026" / "1 ธ.ค. 2569", or without the year. */
export function mediumDate(s: string, year = true): string {
  if (!isDate(s)) return s
  return new Date(parseDate(s)).toLocaleDateString(getLang() === 'th' ? 'th-TH' : 'en-GB', {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'short',
    ...(year ? { year: 'numeric' } : {}),
  })
}

/** A period for people to read: "1 – 31 Dec 2026" style, the year once when both ends share it. */
export function dateSpan(start: string, end: string): string {
  if (!isDate(start) || !isDate(end)) return `${start} – ${end}`
  return `${mediumDate(start, start.slice(0, 4) !== end.slice(0, 4))} – ${mediumDate(end)}`
}

/** 1st, 2nd, 3rd, 4th, 11th, 21st… in English; the plain number in Thai. */
export function ordinal(n: number): string {
  if (getLang() === 'th') return String(n)
  const tens = n % 100
  const suffix = tens >= 11 && tens <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'
  return `${n}${suffix}`
}

/**
 * The first date fixes and suggested swaps may change: never today or before, and not tomorrow either unless
 * `keepTomorrow` is false (too late to tell anyone).
 */
export function changeableFrom(keepTomorrow = true): string {
  return addDays(new Date().toLocaleDateString('en-CA'), keepTomorrow ? 2 : 1)
}
