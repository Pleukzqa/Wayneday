import { getLang, t, weekdayShort } from './i18n.ts'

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

const locale = () => (getLang() === 'th' ? 'th-TH' : 'en-GB')

/** A period in words, e.g. "1 – 31 Dec 2026" (Thai: "1–31 ธ.ค. 2569"). Falls back to the raw dates. */
export function periodText(start: string, end: string): string {
  if (!isDate(start) || !isDate(end)) return `${start} – ${end}`
  try {
    const f = new Intl.DateTimeFormat(locale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
    return f.formatRange(parseDate(start), parseDate(end))
  } catch {
    return `${start} – ${end}`
  }
}

/**
 * When something happened, in the app's language and short: "just now", "5 min ago", "today 14:05",
 * "28 Nov, 14:05", or with the year when it isn't this year. `now` is for tests.
 */
export function whenText(ms: number, now = Date.now()): string {
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  const ago = now - ms
  if (ago >= 0 && ago < 60_000) return t('just now')
  if (ago >= 0 && ago < 3_600_000) return t('{n} min ago', { n: Math.floor(ago / 60_000) })
  const time = d.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' })
  const today = new Date(now)
  if (d.toDateString() === today.toDateString()) return t('today {time}', { time })
  const sameYear = d.getFullYear() === today.getFullYear()
  const day = d.toLocaleDateString(locale(), { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) })
  return `${day}, ${time}`
}

/** 1st, 2nd, 3rd, 4th … 11th, 12th, 13th, 21st (English only; Thai just uses the number). */
export function ordinal(n: number): string {
  if (getLang() === 'th') return String(n)
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return `${n}th`
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' } as Record<number, string>)[n % 10] ?? 'th'}`
}

/**
 * The first date fixes and suggested swaps may change: never today or before, and not tomorrow either unless
 * `keepTomorrow` is false (too late to tell anyone).
 */
export function changeableFrom(keepTomorrow = true): string {
  return addDays(new Date().toLocaleDateString('en-CA'), keepTomorrow ? 2 : 1)
}
