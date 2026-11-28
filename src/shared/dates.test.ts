import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ordinal, periodText, whenText } from './dates.ts'
import { setLang } from './i18n.ts'

test('ordinal: English suffixes, Thai plain numbers', () => {
  setLang('en')
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31].map(ordinal), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '23rd', '31st'])
  setLang('th')
  assert.equal(ordinal(3), '3')
  setLang('en')
})

test('periodText: a readable range, raw text if the dates are bad', () => {
  setLang('en')
  const text = periodText('2026-12-01', '2026-12-31')
  assert.match(text, /1/)
  assert.match(text, /31/)
  assert.match(text, /Dec/)
  assert.doesNotMatch(text, /2026-12/)
  assert.equal(periodText('', '2026-12-31'), ' – 2026-12-31')
})

test('whenText: recent times are relative, older ones short, no seconds', () => {
  setLang('en')
  const now = Date.UTC(2026, 10, 28, 12, 0, 0)
  assert.equal(whenText(now - 10_000, now), 'just now')
  assert.equal(whenText(now - 5 * 60_000, now), '5 min ago')
  const older = whenText(Date.UTC(2026, 10, 20, 9, 30, 15), now)
  assert.match(older, /Nov/)
  assert.doesNotMatch(older, /:15/)
  assert.doesNotMatch(older, /2026/)
  assert.match(whenText(Date.UTC(2025, 0, 2, 9, 0), now), /2025/)
  setLang('th')
  assert.equal(whenText(now - 5 * 60_000, now), '5 นาทีที่แล้ว')
  setLang('en')
})
