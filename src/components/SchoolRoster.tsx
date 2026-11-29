// Setup: start from a roster someone else made (the school's), and what matters most when changing it.
import { schoolRequests } from '../shared/sheet.ts'
import { useMemo, useState } from 'react'
import { examNear, shiftsOn } from '../shared/calendar.ts'
import { changeableFrom, dateRange, shortDate } from '../shared/dates.ts'
import { t, weekdayShort } from '../shared/i18n.ts'
import { configFromImport, gridFromText, importCounts, importDays, readRosterGrid, setBaseline, type Grid, type ImportedRoster, type ValueKind } from '../shared/importRoster.ts'
import { placeKey } from '../shared/students.ts'
import { personalOrder } from '../shared/priorities.ts'
import { findTradesFor, findTradesForWant, matchLabel, tradeMatch, needsSchool, rosterDiff, tradeLines, tradesBetween, type AdjustOption, type Trade, type TradeFit, type TradeSearch } from '../shared/adjust.ts'
import { importAiResult } from '../shared/ai.ts'
import { api } from '../api.ts'
import { approvalClashes, committedKeys, pendingKeys, plannedStudents, postDone, sameMoves, workingStudents, type TradeAction } from '../shared/ops.ts'
import type { SessionProps } from './props.ts'
import { adjustInBackground } from '../runSolver.ts'
import { exportSchoolXlsx } from '../export.ts'
import { CANT, DEFAULT_RESPONSE, fullOrder, HOST_PRIORITIES, lockKey, PERSONAL_PRIORITIES, markOn, setMark, type TradeProposal, type HostPriority, type MarkLevel, type MemberResponse, type PersonalPriority, type SessionConfig, type StudentAssignment } from '../shared/types.ts'

type Edit = (fn: (c: SessionConfig) => SessionConfig) => void

const hostPriorityName = (p: HostPriority) =>
  ({
    requests: t('What each person asked for (in their own order)'),
    trades: t('As few trades as possible'),
    fair: t('Points and kinds of shift shared evenly'),
    examWeek: t('Shifts around the exams shared evenly'),
  })[p]

const personalPriorityName = (p: PersonalPriority) =>
  ({
    days: t('The days I asked off (!!!, !!, !)'),
    exams: t('No shifts right before or after an exam'),
    spacing: t('Days between my shifts (never every other day)'),
    pattern: t('Spread out or grouped, as I chose above'),
    companions: t('Different friends on each shift'),
    doctors: t('Different residents and staff each shift'),
  })[p]

/** An order to rearrange with ↑ and ↓, most important first. */
export function PriorityOrder<T extends string>({ order, name, ro, onChange }: { order: T[]; name: (x: T) => string; ro: boolean; onChange: (o: T[]) => void }) {
  const move = (i: number, d: -1 | 1) => {
    const next = [...order]
    ;[next[i], next[i + d]] = [next[i + d], next[i]]
    onChange(next)
  }
  return (
    <ol className="priority-order">
      {order.map((x, i) => (
        <li key={x}>
          <span className="grow">{name(x)}</span>
          {!ro && (
            <>
              <button type="button" className="chip-btn" disabled={i === 0} aria-label={t('Move up')} onClick={() => move(i, -1)}>
                ↑
              </button>
              <button type="button" className="chip-btn" disabled={i === order.length - 1} aria-label={t('Move down')} onClick={() => move(i, 1)}>
                ↓
              </button>
            </>
          )}
        </li>
      ))}
    </ol>
  )
}

/** Rows of cells from a spreadsheet file: the sheet that reads as a roster best (merged cells filled in). */
async function gridFromFile(file: File): Promise<Grid> {
  const { default: ExcelJS } = await import('exceljs')
  const wb = new ExcelJS.Workbook()
  await wb.xlsx.load(await file.arrayBuffer())
  let best: { grid: Grid; score: number } | null = null
  for (const ws of wb.worksheets) {
    const grid: Grid = []
    for (let r = 1; r <= ws.rowCount; r++) {
      const row: string[] = []
      for (let c = 1; c <= ws.columnCount; c++) {
        let v = ''
        try {
          v = ws.getCell(r, c).text ?? ''
        } catch {
          // An empty merged cell: nothing to read.
        }
        row.push(v)
      }
      grid.push(row)
    }
    const imp = readRosterGrid(grid)
    const score = imp.people.length * imp.columns.length
    if (!best || score > best.score) best = { grid, score }
  }
  return best?.grid ?? []
}

const KINDS: { kind: ValueKind; label: () => string }[] = [
  { kind: 'duty', label: () => t('A shift (place)') },
  { kind: 'busy', label: () => t('Busy (class, exam, off)') },
  { kind: 'free', label: () => t('Free time (e.g. SDL)') },
]

export function SchoolRosterCard({ draft, edit, ro }: { draft: SessionConfig; edit: Edit; ro: boolean }) {
  const [imp, setImp] = useState<ImportedRoster | null>(null)
  const [source, setSource] = useState('')
  const [kinds, setKinds] = useState<Record<string, ValueKind>>({})
  const [paste, setPaste] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const base = draft.baseline
  const year = Number(draft.startDate.slice(0, 4))

  const read = (grid: Grid, from: string) => {
    const r = readRosterGrid(grid, year)
    if (!r.people.length || !r.columns.length) {
      setError(r.warnings[0] ?? t('No people with shifts were found in it.'))
      setImp(null)
      return
    }
    setError(null)
    setImp(r)
    setSource(from)
    setKinds(Object.fromEntries(r.values.map((v) => [v.value, v.kind])))
  }
  const kindOf = (v: string) => kinds[v] ?? 'duty'
  const counts = imp ? importCounts(imp, kinds, draft.holidays) : []
  const places = imp ? imp.values.filter((v) => kindOf(v.value) === 'duty').map((v) => v.value) : []
  // The usual total: whoever differs from it is marked.
  const usual = counts.length ? [...counts.map((c) => c.total)].sort((a, b) => counts.filter((c) => c.total === b).length - counts.filter((c) => c.total === a).length)[0] : 0
  const dates = imp ? imp.columns.map((c) => c.date).sort() : []
  const showImport = !base || open || imp

  return (
    <section className="card">
      <h2 id="sec-school">🏫 {t('Start from the school’s roster')}</h2>
      <p className="muted small">
        {t('Already have a roster (e.g. from the school)? Import it and Wayneday changes it as little as possible: friends mark the days they need, and it finds the fewest trades between students. Every change is counted against the school’s roster.')}
      </p>
      {base && (
        <div className="stack-tight">
          <p className="small">
            ✅ {t('School roster: {source}, {n} shifts, imported {when}.', { source: base.source || '—', n: base.students.length, when: new Date(base.importedAt).toLocaleDateString() })}
          </p>
          {!ro && (
            <div className="row wrap">
              {!open && !imp && (
                <button type="button" className="link" onClick={() => setOpen(true)}>
                  📥 {t('Import again')}
                </button>
              )}
              <button
                type="button"
                className="link"
                onClick={() => confirm(t('Stop counting changes against the school’s roster? Setup and the roster stay as they are.')) && edit((c) => ({ ...c, baseline: undefined }))}
              >
                {t('Stop using it')}
              </button>
            </div>
          )}
          {!ro && <ReplaceBaseline draft={draft} edit={edit} />}
        </div>
      )}
      {showImport && !ro && (
        <div className="stack-tight">
          <label className="inline">
            {t('Spreadsheet (.xlsx)')}{' '}
            <input
              type="file"
              accept=".xlsx"
              onChange={async (e) => {
                const f = e.target.files?.[0]
                if (!f) return
                try {
                  read(await gridFromFile(f), f.name)
                } catch (err) {
                  setError((err as Error).message)
                }
              }}
            />
          </label>
          <details className="paste">
            <summary className="small">{t('…or paste it from Excel or Google Sheets')}</summary>
            <textarea rows={4} value={paste} placeholder={t('Paste the whole sheet: dates, times, then one row per person')} onChange={(e) => setPaste(e.target.value)} />
            <button type="button" disabled={!paste.trim()} onClick={() => read(gridFromText(paste), t('pasted'))}>
              {t('Read it')}
            </button>
          </details>
        </div>
      )}
      {error && <p className="alert warn small">{error}</p>}
      {imp && (
        <div className="stack-tight">
          <p className="small">
            {t('{people} people, {days} days ({from} – {to}).', { people: imp.people.length, days: importDays(imp), from: shortDate(dates[0]), to: shortDate(dates[dates.length - 1]) })}
          </p>
          {imp.warnings.map((w) => (
            <p key={w} className="alert warn small">
              ⚠️ {w}
            </p>
          ))}
          <h3>{t('What is in the cells?')}</h3>
          <table className="mini">
            <tbody>
              {imp.values.map((v) => (
                <tr key={v.value}>
                  <td>{v.value}</td>
                  <td className="muted small">× {v.count}</td>
                  <td>
                    <select aria-label={v.value} value={kindOf(v.value)} onChange={(e) => setKinds({ ...kinds, [v.value]: e.target.value as ValueKind })}>
                      {KINDS.map((k) => (
                        <option key={k.kind} value={k.kind}>
                          {k.label()}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <details>
            <summary className="small">{t('Shifts per person, as counted from the sheet')}</summary>
            <table className="mini">
              <thead>
                <tr>
                  <th>{t('Name')}</th>
                  {places.map((p) => (
                    <th key={p}>{t('{place} (weekday daytime)', { place: p })}</th>
                  ))}
                  <th>{t('Out of hours')}</th>
                  <th>{t('Total')}</th>
                </tr>
              </thead>
              <tbody>
                {imp.people.map((p, i) => (
                  <tr key={p.key}>
                    <td>
                      {p.code && <span className="muted">{p.code} </span>}
                      {p.name}
                    </td>
                    {places.map((pl) => (
                      <td key={pl}>{counts[i].byPlace[pl] ?? 0}</td>
                    ))}
                    <td>{counts[i].outOfHours}</td>
                    <td>{counts[i].total !== usual ? <strong title={t('Not the usual {n}', { n: usual })}>{counts[i].total} ⚠️</strong> : counts[i].total}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
          <p className="muted small">{t('Using it replaces the places, shift slots, dates and students in Setup with the sheet’s (exams and other settings stay). Save Setup afterwards.')}</p>
          <div className="row wrap">
            <button
              type="button"
              className="primary"
              disabled={!places.length}
              onClick={() => {
                edit((c) => configFromImport(c, imp, kinds, source))
                setImp(null)
                setOpen(false)
                setPaste('')
              }}
            >
              🏫 {t('Use this roster')}
            </button>
            <button
              type="button"
              className="link"
              onClick={() => {
                setImp(null)
                setOpen(false)
              }}
            >
              {t('Cancel')}
            </button>
          </div>
        </div>
      )}
      {base && (
        <>
          <h3>{t('What matters most when changing it')}</h3>
          <p className="muted small">{t('Most important first. Each person also puts their own requests in order on their page; that order is used where “what each person asked for” comes.')}</p>
          <PriorityOrder order={fullOrder(draft.priorities, HOST_PRIORITIES)} name={hostPriorityName} ro={ro} onChange={(o) => edit((c) => ({ ...c, priorities: o }))} />
          <label className="check">
            <input type="checkbox" disabled={ro} checked={Boolean(draft.anyKind)} onChange={(e) => edit((c) => ({ ...c, anyKind: e.target.checked || undefined }))} />
            {t('Trades may swap different kinds of shift')}{' '}
            <span className="muted small">{t('(off: only like for like — same place, both daytime or both out of hours — so everyone keeps the school’s counts)')}</span>
          </label>
        </>
      )}
    </section>
  )
}

/**
 * With a premade roster, trades are open from tomorrow: everyone in a trade agrees to it, so there's no need to keep
 * tomorrow's shifts fixed (as the hosts' fixes to an arranged roster do).
 */
const tradeFrom = () => changeableFrom(false)

/**
 * A student's page with a premade roster: their shifts as they stand now, each to keep (🔒), leave to Wayneday (✓), or
 * trade out (! → ✕); the shifts they'd like to trade in; and whether they'd like their shifts crammed together.
 */
export function MySchoolShifts({
  config,
  memberId,
  current,
  r,
  editable,
  set,
  title,
}: {
  config: SessionConfig
  memberId: string
  /** Heading when a host is changing someone else's answers. */
  title?: string
  /** The roster as it stands (published), or the school's. */
  current: StudentAssignment[]
  r: MemberResponse
  editable: boolean
  set: (fn: (r: MemberResponse) => MemberResponse) => void
}) {
  if (!config.baseline) return null
  const mineNow = current.filter((x) => x.memberId === memberId).sort((a, b) => (a.date + a.shiftId).localeCompare(b.date + b.shiftId))
  const kept = (x: StudentAssignment) => r.locks.some((l) => l.date === x.date && l.shiftId === x.shiftId)
  // 🔒 keep = a lock on that shift; any other choice is a mark on that shift only.
  const choose = (at: StudentAssignment, v: number) =>
    set((x) => {
      const locks = x.locks.filter((l) => !(l.date === at.date && l.shiftId === at.shiftId))
      const marked = setMark(x, at.date, at.shiftId, (v < 0 ? 0 : v) as MarkLevel, shiftsOn(config, at.date).map((s) => s.id))
      return { ...marked, locks: v < 0 ? [...locks, { date: at.date, shiftId: at.shiftId }] : locks }
    })
  const shiftName = (id: string) => config.shifts.find((s) => s.id === id)?.name ?? ''
  const placeName = (x: StudentAssignment) => config.jobs.find((j) => j.id === config.shifts.find((s) => s.id === x.shiftId)?.requirements.find((q) => q.id === x.requirementId)?.jobId)?.name ?? ''
  const CHOICES: [number, string, string][] = [
    [-1, '🔒', t('Keep it — don’t trade')],
    [0, '✓', t('Either way')],
    [1, '!', t('Would rather trade it out')],
    [2, '!!', t('Important to trade out')],
    [3, '!!!', t('Really need to trade out')],
    [4, '✕', t('Can’t do it at all')],
  ]
  // Shifts I could trade in: every shift with students that I'm not on.
  const onDuty = new Set(mineNow.map((x) => `${x.date}|${x.shiftId}`))
  // 🔒 on a shift they don't hold (from the grid: "put me on it") counts as one to trade in.
  const wants = new Set([...(r.wants ?? []), ...r.locks.filter((l) => !onDuty.has(`${l.date}|${l.shiftId}`))].map((w) => `${w.date}|${w.shiftId}`))
  const takeable = dateRange(config.startDate, config.endDate).filter((date) => date >= tradeFrom()).map((date) => ({
    date,
    shifts: config.shifts.filter((sh) => current.some((x) => x.date === date && x.shiftId === sh.id && x.memberId !== memberId) && !onDuty.has(`${date}|${sh.id}`)),
  }))
  const toggleWant = (date: string, shiftId: string) =>
    set((x) => {
      const k = `${date}|${shiftId}`
      const list = (x.wants ?? []).filter((w) => `${w.date}|${w.shiftId}` !== k)
      if (!wants.has(k)) return { ...x, wants: [...list, { date, shiftId }] }
      return { ...x, wants: list, locks: x.locks.filter((l) => `${l.date}|${l.shiftId}` !== k) }
    })
  // How they'd like their shifts: grouped (two back to back in a day is fine), either way, or spread out.
  const shape = r.preference === 'dense' ? 'grouped' : r.spread ? 'spread' : 'either'
  const setShape = (v: typeof shape) =>
    set((x) => {
      const { spread: _, ...rest } = x
      if (v === 'grouped') return { ...rest, preference: 'dense' as const, minInterval: 0 }
      return { ...rest, preference: 'distributed' as const, minInterval: x.preference === 'dense' ? DEFAULT_RESPONSE.minInterval : x.minInterval, ...(v === 'spread' ? { spread: true } : {}) }
    })
  return (
    <section className="card">
      <h2>🔁 {title ?? t('My shifts and trades')}</h2>
      <p className="muted small">{t('For each of your shifts: keep it, leave it to Wayneday, or say how much you want to trade it out. Then pick shifts you’d like to trade in. Wayneday suggests trades that suit everyone with as few changes to the school’s roster as possible.')}</p>
      <h3>⬆️ {t('Trade out, or keep')}</h3>
      <table className="mini my-school">
        <tbody>
          {mineNow.map((x) => {
            const v = kept(x) ? -1 : markOn(r, x.date, x.shiftId)
            return (
              <tr key={placeKey(x)}>
                <td className="nowrap">{shortDate(x.date)}</td>
                <td>
                  {shiftName(x.shiftId)} <span className="muted">{placeName(x)}</span>
                  {examNear(config, x.shiftId, x.date) && <span title={t('Close to an exam')}> 📝</span>}
                </td>
                <td>
                  <div className="segmented small" role="radiogroup" aria-label={shortDate(x.date)}>
                    {CHOICES.map(([c, label, hint]) => (
                      <button key={c} type="button" role="radio" aria-checked={v === c} className={v === c ? 'on' : ''} title={hint} aria-label={hint} disabled={!editable} onClick={() => choose(x, c)}>
                        {label}
                      </button>
                    ))}
                  </div>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="muted small">{t('🔒 keep · ✓ either way · ! / !! / !!! want to trade it out · ✕ can’t do it at all')}</p>
      <h3>⬇️ {t('Shifts I’d like to trade in')}</h3>
      <div className="want-list">
        {takeable
          .filter((d) => d.shifts.length)
          .map((d) => (
            <div key={d.date} className="row wrap want-day">
              <span className="small nowrap want-date">{shortDate(d.date)}</span>
              {d.shifts.map((sh) => {
                const on = wants.has(`${d.date}|${sh.id}`)
                return (
                  <button key={sh.id} type="button" className="chip-btn" aria-pressed={on} disabled={!editable} onClick={() => toggleWant(d.date, sh.id)}>
                    {sh.name}
                  </button>
                )
              })}
            </div>
          ))}
      </div>
      <h3>🧩 {t('My shifts together or apart')}</h3>
      <div className="segmented small" role="radiogroup" aria-label={t('My shifts together or apart')}>
        {(
          [
            ['grouped', `🧱 ${t('Grouped')}`, t('Two back to back in one day (e.g. 08–16 then 16–24) is fine; more days off in a row')],
            ['either', `⚖️ ${t('Either way')}`, t('Only what I marked above counts')],
            ['spread', `🌤️ ${t('Spread out')}`, t('Evenly across the rotation, not on days next to each other')],
          ] as const
        ).map(([v, label, hint]) => (
          <button key={v} type="button" role="radio" aria-checked={shape === v} className={shape === v ? 'on' : ''} title={hint} disabled={!editable} onClick={() => setShape(v)}>
            {label}
          </button>
        ))}
      </div>
      <p className="muted small">
        {shape === 'grouped'
          ? t('Two back to back in one day (e.g. 08–16 then 16–24) is fine; more days off in a row')
          : shape === 'spread'
            ? t('Evenly across the rotation, not on days next to each other')
            : t('Only what I marked above counts')}
      </p>
      <h3>📅 {t('Days of the week I’d rather not work')}</h3>
      <div className="row wrap">
        {[1, 2, 3, 4, 5, 6, 0].map((d) => {
          const on = (r.avoidDays ?? []).includes(d)
          return (
            <button
              key={d}
              type="button"
              className="chip-btn"
              aria-pressed={on}
              disabled={!editable}
              onClick={() =>
                set((x) => {
                  const days = on ? (x.avoidDays ?? []).filter((y) => y !== d) : [...(x.avoidDays ?? []), d].sort()
                  const { avoidDays: _, ...rest } = x
                  return days.length ? { ...rest, avoidDays: days } : rest
                })
              }
            >
              {weekdayShort()[d]}
            </button>
          )
        })}
      </div>
      <p className="muted small">{t('A light wish: Wayneday avoids giving you new shifts on these days, without trading away the ones you have for it.')}</p>
    </section>
  )
}

/**
 * Host, Roster tab: make the roster. Wayneday starts from the roster as it stands (the school's with approved and
 * agreed trades) and finds the fewest trades that meet everyone's trade-outs, trade-ins, keeps and grouped or
 * spread-out shifts; the host looks at it on screen, then sends the trades to the people in them.
 */
export function SchoolOptions({
  session,
  pickedName,
  onPick,
}: Pick<SessionProps, 'session'> & {
  pickedName?: string
  onPick: (students: StudentAssignment[], name: string) => void
}) {
  const { config, schedule } = session
  const [options, setOptions] = useState<(AdjustOption & { moves: Trade[] })[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const base = config.baseline
  if (!base) return null
  const start = plannedStudents(session)
  const school = needsSchool(config, start)
  const open = (session.trades ?? []).filter((x) => x.status === 'suggested' && !x.by).length
  const leftText = (o: AdjustOption) => {
    const [x, one, two, three] = o.left.days
    const parts = [
      x ? t('✕ {n}', { n: x }) : '',
      three ? t('!!! {n}', { n: three }) : '',
      two ? t('!! {n}', { n: two }) : '',
      one ? t('! {n}', { n: one }) : '',
    ].filter(Boolean)
    return [
      parts.length ? t('still on days asked off: {list}', { list: parts.join(' · ') }) : t('every day asked off is met'),
      config.exams?.length ? t('heavy exam shifts {n} apart', { n: o.left.heavyApart }) : '',
    ]
      .filter(Boolean)
      .join(' · ')
  }
  return (
    <div className="stack-tight school-options">
      <p className="muted small">
        {t('Wayneday reads everyone’s trade-outs, trade-ins, keeps, grouped or spread-out shifts and availability, and finds the fewest trades that suit them. Look at the roster it makes, then send the trades: each person sees how to trade their shifts and agrees in Wayneday, or trades in person.')}
      </p>
      <div className="row wrap">
        <button
          type="button"
          className="primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            setError(null)
            try {
              // Trades someone proposed or approved stay as they are: their shifts don't go into new recommendations.
              const pinned = [...(schedule?.pinned ?? []), ...pendingKeys(session, { skipReplaceable: true })]
              const found = await adjustInBackground(config, session.responses, start, pinned, tradeFrom())
              // Net trades from the roster as it stands: each person gives and takes once per trade.
              const withMoves = found.map((o) => ({ ...o, moves: tradesBetween(start, o.students) }))
              setOptions(withMoves)
              const best = withMoves[withMoves.length - 1]
              if (best) onPick(best.students, best.label)
            } catch (e) {
              setError((e as Error).message)
            } finally {
              setBusy(false)
            }
          }}
        >
          {busy ? `⏳ ${t('Looking for the fewest trades…')}` : `🔁 ${t('Make the roster: fewest trades that suit everyone')}`}
        </button>
        <button type="button" onClick={() => onPick(start, t('The roster as it stands'))}>
          🏫 {t('The roster as it stands')}
        </button>
        {open > 0 && <span className="small muted">{t('{n} recommendation(s) waiting for approval', { n: open })}</span>}
      </div>
      {options && options.length === 0 && <p className="small muted">{t('No trade helps: the roster already fits everyone’s answers as well as it can.')}</p>}
      {options && options.length > 0 && (
        <div className="options" role="radiogroup" aria-label={t('Ways to change the school’s roster')}>
          {options.map((o) => (
            <button key={o.label} type="button" role="radio" aria-checked={pickedName === o.label} className={`option ${pickedName === o.label ? 'on' : ''}`} onClick={() => onPick(o.students, o.label)}>
              <strong>{t('{n} trade(s)', { n: o.moves.length })}</strong>
              <span className="small">{o.label}</span>
              <span className="small muted">{leftText(o)}</span>
            </button>
          ))}
        </div>
      )}
      {error && <p className="error small">{error}</p>}
      {school.length > 0 && (
        <div className="alert warn small">
          <strong>🏫 {t('For the school to sort out')}</strong> — {t('these shifts clash with an exam, so no student may take them:')}
          <ul>
            {school.map((x) => (
              <li key={`${x.date}|${x.shiftId}`}>
                {shortDate(x.date)} {config.shifts.find((s) => s.id === x.shiftId)?.name}: {x.exam} — {x.names.join(', ')}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

/**
 * Host, premade roster: the trades that turn the roster as it stands (with agreed trades) into the roster on screen —
 * one of Wayneday's options, a pasted plan, or one arranged by hand — sent to the people in them.
 */
export function SendPreviewTrades({ code, session, mutate, students }: Pick<SessionProps, 'code' | 'session' | 'mutate'> & { students: StudentAssignment[] }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [sent, setSent] = useState(0)
  if (!session.config.baseline) return null
  const trades = tradesBetween(plannedStudents(session), students)
  if (!trades.length && !sent) return null
  return (
    <div className="stack-tight send-trades">
      {trades.length > 0 && (
        <div className="row wrap">
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              setError(null)
              try {
                await mutate(() => api.suggestTrades(code, trades.map((x) => x.moves)))
                setSent(trades.length)
              } catch (e) {
                setError((e as Error).message)
              } finally {
                setBusy(false)
              }
            }}
          >
            ⭐ {t('Recommend these {n} trade(s) to the people in them', { n: trades.length })}
          </button>
          <span className="muted small">{t('Only recommendations: nothing changes until everyone in a trade approves it and a host confirms. Replaces earlier recommendations nobody has answered; trades people proposed or approved stay.')}</span>
        </div>
      )}
      {sent > 0 && <p className="small">✅ {t('Recommended. Each person sees their trades on the Roster tab and approves or says no thanks; you confirm the ones everyone approved.')}</p>}
      {error && <p className="error small">{error}</p>}
    </div>
  )
}

/**
 * The trade board: anyone announces a shift they want to trade out or one they'd like, everyone sees it, and one tap
 * opens the trade finder on it (to take a shift on offer, or to give the shift someone wants). Posts close by
 * themselves once the shift changes hands.
 */
export function TradeBoard({
  code,
  session,
  me,
  mutate,
  openFinder,
}: Pick<SessionProps, 'code' | 'session' | 'me' | 'mutate'> & { openFinder: (k: { give?: string; want?: string; with?: string }) => void }) {
  const { config } = session
  const studs = config.members.filter((m) => m.type === 'student')
  const iAmStudent = Boolean(me.memberId && studs.some((m) => m.id === me.memberId))
  const [who, setWho] = useState(iAmStudent ? me.memberId! : '')
  const [kind, setKind] = useState<'out' | 'in'>('out')
  const [spot, setSpot] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const now = useMemo(() => workingStudents(session), [session])
  if (!config.baseline || (!iAmStudent && !me.isHost)) return null
  const from = tradeFrom()
  const name = (id: string) => (id === me.memberId ? t('You') : (config.members.find((m) => m.id === id)?.name ?? '?'))
  const shiftName = (id: string) => config.shifts.find((s) => s.id === id)?.name ?? ''
  const posts = session.posts ?? []
  const state = (p: (typeof posts)[number]) => (p.closedAt ? 'closed' : postDone(session, p, now) ? 'done' : 'open')
  const open = posts.filter((p) => state(p) === 'open' && p.date >= from).sort((a, b) => b.createdAt - a.createdAt)
  const past = posts.filter((p) => !open.includes(p)).sort((a, b) => (b.closedAt ?? b.createdAt) - (a.closedAt ?? a.createdAt)).slice(0, 20)
  const mine = now.filter((x) => x.memberId === who && x.date >= from).sort((a, b) => (a.date + a.shiftId).localeCompare(b.date + b.shiftId))
  const held = new Set(now.filter((x) => x.memberId === who).map((x) => `${x.date}|${x.shiftId}`))
  const others = [...new Set(now.filter((x) => x.memberId !== who && x.date >= from).map((x) => `${x.date}|${x.shiftId}`))].filter((k) => !held.has(k)).sort()
  const act = async (body: Parameters<typeof api.post>[1]) => {
    setBusy(true)
    setError(null)
    try {
      await mutate(() => api.post(code, body))
      return true
    } catch (e) {
      setError((e as Error).message)
      return false
    } finally {
      setBusy(false)
    }
  }
  const announce = async () => {
    const [date, shiftId] = spot.split('|')
    if (await act({ action: 'add', memberId: who, kind, date, shiftId, text })) {
      setSpot('')
      setText('')
    }
  }
  const myHeld = (date: string, shiftId: string) => (me.memberId ? now.find((x) => x.memberId === me.memberId && x.date === date && x.shiftId === shiftId) : undefined)
  const line = (p: (typeof posts)[number]) => `${shortDate(p.date)} ${shiftName(p.shiftId)}`
  const row = (p: (typeof posts)[number], live: boolean) => {
    const own = p.memberId === me.memberId
    const mineThere = myHeld(p.date, p.shiftId)
    return (
      <li key={p.id} className={`post ${p.kind}`}>
        <span>
          {p.kind === 'out' ? '⬆️' : '⬇️'} <strong>{name(p.memberId)}</strong>{' '}
          {own
            ? p.kind === 'out'
              ? t('want to trade out {shift}', { shift: line(p) })
              : t('want {shift}', { shift: line(p) })
            : p.kind === 'out'
              ? t('wants to trade out {shift}', { shift: line(p) })
              : t('wants {shift}', { shift: line(p) })}
          {p.text && <span className="muted"> — “{p.text}”</span>}
          {!live && <span className="muted"> · {state(p) === 'done' ? `✅ ${t('traded')}` : t('taken down')}</span>}
        </span>{' '}
        {live && iAmStudent && !own && p.kind === 'out' && !mineThere && (
          <button type="button" className="link" onClick={() => openFinder({ want: `${p.date}|${p.shiftId}`, with: p.memberId })}>
            🔎 {t('Take it')}
          </button>
        )}
        {live && iAmStudent && !own && p.kind === 'in' && mineThere && (
          <button type="button" className="link" onClick={() => openFinder({ give: placeKey(mineThere), with: p.memberId })}>
            🔎 {t('Give them mine')}
          </button>
        )}
        {live && (own || me.isHost) && (
          <button type="button" className="link muted" disabled={busy} onClick={() => void act({ action: 'close', id: p.id })}>
            ✕ {t('Take down')}
          </button>
        )}
      </li>
    )
  }
  const outs = open.filter((p) => p.kind === 'out')
  const ins = open.filter((p) => p.kind === 'in')
  return (
    <section className="card trade-board" id="board">
      <h2>📣 {t('Trade board')}</h2>
      <p className="muted small">{t('Announce a shift you want to trade out, or one you’d like: everyone sees it here. Tap 🔎 on someone’s post to find the trade. A post closes by itself once the shift changes hands.')}</p>
      <h3 className="small">⬆️ {t('Up for trade ({n})', { n: outs.length })}</h3>
      {outs.length ? <ul className="post-list small">{outs.map((p) => row(p, true))}</ul> : <p className="muted small">{t('Nothing yet.')}</p>}
      <h3 className="small">⬇️ {t('Wanted ({n})', { n: ins.length })}</h3>
      {ins.length ? <ul className="post-list small">{ins.map((p) => row(p, true))}</ul> : <p className="muted small">{t('Nothing yet.')}</p>}
      <div className="stack-tight post-form">
        <strong className="small">📣 {t('Announce a shift')}</strong>
        <div className="row wrap">
          {me.isHost && (
            <label className="inline small">
              {t('For')}{' '}
              <select value={who} onChange={(e) => { setWho(e.target.value); setSpot('') }}>
                <option value="">—</option>
                {studs.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="segmented" role="group">
            <button type="button" className={kind === 'out' ? 'on' : ''} aria-pressed={kind === 'out'} onClick={() => { setKind('out'); setSpot('') }}>
              ⬆️ {t('I want to trade out')}
            </button>
            <button type="button" className={kind === 'in' ? 'on' : ''} aria-pressed={kind === 'in'} onClick={() => { setKind('in'); setSpot('') }}>
              ⬇️ {t('I want this shift')}
            </button>
          </div>
          <select value={spot} disabled={!who} onChange={(e) => setSpot(e.target.value)} aria-label={t('Shift')}>
            <option value="">{kind === 'out' ? t('Pick one of your shifts') : t('Pick a shift you want')}</option>
            {kind === 'out'
              ? mine.map((x) => (
                  <option key={placeKey(x)} value={`${x.date}|${x.shiftId}`}>
                    {whereOf(config, x)}
                  </option>
                ))
              : others.map((k) => {
                  const [date, shiftId] = k.split('|')
                  return (
                    <option key={k} value={k}>
                      {shortDate(date)} {shiftName(shiftId)}
                    </option>
                  )
                })}
          </select>
        </div>
        <input type="text" maxLength={140} value={text} placeholder={t('A line for everyone (optional), e.g. “any weekend instead”')} onChange={(e) => setText(e.target.value)} />
        <div>
          <button type="button" className="primary" disabled={!who || !spot || busy} onClick={() => void announce()}>
            📣 {t('Announce')}
          </button>
        </div>
        <p className="muted small">{t('It goes into your answers too (marked ! to trade out, or a shift to trade in), so Wayneday’s recommendations count it.')}</p>
      </div>
      {past.length > 0 && (
        <details>
          <summary className="small">{t('Closed ({n})', { n: past.length })}</summary>
          <ul className="post-list small">{past.map((p) => row(p, false))}</ul>
        </details>
      )}
      {error && <p className="error small">{error}</p>}
    </section>
  )
}

/** Where a shift is, in words: "Mon 7/12 16:00–24:00 ER-NonT". */
function whereOf(config: SessionConfig, x: { date: string; shiftId: string; requirementId?: string }) {
  const shift = config.shifts.find((s) => s.id === x.shiftId)
  const job = config.jobs.find((j) => j.id === shift?.requirements.find((r) => r.id === x.requirementId)?.jobId)?.name
  return `${shortDate(x.date)} ${shift?.name ?? ''}${job ? ` ${job}` : ''}`.trim()
}

/** One person's part in a trade, in words: "swap X with B for Y", or "give X to C · take Y from B". */
function moveLine(config: SessionConfig, moves: Trade['moves'], m: Trade['moves'][number], nameOf: (id: string) => string) {
  const to = moves.find((o) => o.memberId !== m.memberId && placeKey(o.to) === placeKey(m.from))
  const from = moves.find((o) => o.memberId !== m.memberId && placeKey(o.from) === placeKey(m.to))
  return to && from && to.memberId === from.memberId
    ? t('swap {give} with {name} for {take}', { give: whereOf(config, m.from), name: nameOf(to.memberId), take: whereOf(config, m.to) })
    : t('give {give} to {a} · take {take} from {b}', { give: whereOf(config, m.from), a: to ? nameOf(to.memberId) : '?', take: whereOf(config, m.to), b: from ? nameOf(from.memberId) : '?' })
}

/**
 * Everyone: how the roster on screen differs from the school's, as each person's trades (yours first), and as a list
 * for the coordinator.
 */
export function SchoolChanges({ config, students, meId }: { config: SessionConfig; students: StudentAssignment[]; meId?: string | null }) {
  const [copied, setCopied] = useState(false)
  const base = config.baseline
  if (!base) return null
  const trades = tradesBetween(base.students, students)
  // For the school, in its own wording: one swap per line (a trade of three or more as swaps made in turn: 3.1, 3.2 …).
  const lines = schoolRequests(config, trades).flatMap((set) => (set.lines.length === 1 ? [`${set.n}. ${set.lines[0]}`] : set.lines.map((l, k) => `${set.n}.${k + 1} ${l}`)))
  const nameOf = (id: string) => (id === meId ? t('you') : (config.members.find((m) => m.id === id)?.name ?? '?'))
  const byPerson = new Map<string, string[]>()
  for (const tr of trades) for (const m of tr.moves) byPerson.set(m.memberId, [...(byPerson.get(m.memberId) ?? []), moveLine(config, tr.moves, m, nameOf)])
  const mineLines = meId ? (byPerson.get(meId) ?? []) : []
  const people = config.members.filter((m) => byPerson.has(m.id) && m.id !== meId)
  return (
    <section className="card">
      <h2>🏫 {t('Changes from the school’s roster')}</h2>
      {trades.length === 0 ? (
        <p className="small muted">{t('None — this is the school’s roster as it is.')}</p>
      ) : (
        <>
          <p className="small">
            {t('{n} trade(s), {people} people.', { n: trades.length, people: byPerson.size })}{' '}
            <span className="muted">{t('Trade in Wayneday (everyone in a trade agrees, a host approves) or in person with the school’s coordinator.')}</span>
          </p>
          {meId && base.students.some((x) => x.memberId === meId) && (
            <div className="alert small">
              <strong>🙋 {t('Your trades')}</strong>
              {mineLines.length ? (
                <ul>
                  {mineLines.map((l) => (
                    <li key={l}>{l}</li>
                  ))}
                </ul>
              ) : (
                <p>{t('None — your shifts stay as the school set them.')}</p>
              )}
            </div>
          )}
          <details open={!meId}>
            <summary className="small">{t('How each person trades ({n})', { n: people.length })}</summary>
            <ul className="small trade-people">
              {people.map((m) => (
                <li key={m.id}>
                  <strong>{m.name}</strong>
                  <ul>
                    {byPerson.get(m.id)!.map((l) => (
                      <li key={l}>{l}</li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </details>
          <details>
            <summary className="small">{t('As a list for the coordinator')}</summary>
            <ul className="small plain-list">
              {lines.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </details>
        </>
      )}
      <div className="row wrap">
        {trades.length > 0 && (
          <button
            type="button"
            onClick={() => {
              const text = [t('Changes from the school’s roster ({title}):', { title: config.title }), ...lines].join('\n')
              void navigator.clipboard?.writeText(text).then(() => {
                setCopied(true)
                setTimeout(() => setCopied(false), 2000)
              })
            }}
          >
            {copied ? `✓ ${t('Copied')}` : `📋 ${t('Copy for the coordinator')}`}
          </button>
        )}
        <button type="button" onClick={() => void exportSchoolXlsx(config, students)}>
          📊 {t('Excel in the school’s layout (changes in yellow)')}
        </button>
      </div>
    </section>
  )
}

/**
 * Everyone, premade roster (Roster tab): pick a shift to trade out and Wayneday suggests who to trade with, by
 * everyone's answers (their marks, keeps, trade-ins, grouped or spread-out shifts). Pick the shift you'd like instead
 * to see whether it suits the people on it; when it doesn't, a three-way trade. Propose it in Wayneday, or copy it to
 * arrange in person.
 */
export function TradeFinder({
  code,
  session,
  me,
  mutate,
  giveKey,
  setGiveKey,
  wantKey,
  setWantKey,
  withKey,
  setWithKey,
}: SessionProps & { giveKey: string; setGiveKey: (k: string) => void; wantKey: string; setWantKey: (k: string) => void; withKey: string; setWithKey: (k: string) => void }) {
  const { config } = session
  const studs = config.members.filter((m) => m.type === 'student')
  const iAmStudent = Boolean(me.memberId && studs.some((m) => m.id === me.memberId))
  const [who, setWho] = useState(iAmStudent ? me.memberId! : '')
  const [copied, setCopied] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const from = tradeFrom()
  const students = useMemo(() => plannedStudents(session), [session])
  // Shifts in trades waiting for approval (any of them): locked ⏳ so a new trade can't contradict them.
  // Shifts people already approved giving away in a trade waiting for others: locked ⏳ for them (so they don't
  // contradict themselves); others can still ask them, and they choose.
  const promised = useMemo(() => committedKeys(session), [session])
  const pending = useMemo(() => promised.filter((k) => students.some((x) => x.memberId === who && lockKey.student(x) === k)), [promised, students, who])
  const isPending = (x: StudentAssignment) => pending.includes(lockKey.student(x))
  const mineNow = students.filter((x) => x.memberId === who && x.date >= from).sort((a, b) => (a.date + a.shiftId).localeCompare(b.date + b.shiftId))
  const give = mineNow.find((x) => placeKey(x) === giveKey)
  const { responses, schedule } = session
  const result = useMemo(() => {
    const g = students.find((x) => x.memberId === who && x.date >= from && placeKey(x) === giveKey)
    const [date, shiftId, requirementId] = wantKey.split('|')
    const want = wantKey ? { date, shiftId, ...(requirementId ? { requirementId } : {}) } : undefined
    const opts = { from, pinned: schedule?.pinned, pending, withMember: withKey && withKey !== who ? withKey : undefined }
    if (g) {
      const found = findTradesFor(config, responses, students, who, g, want, opts)
      // The shift picked to give doesn't work for the one wanted (e.g. they're already on at that time): which of
      // theirs would, straight swaps that suit everyone.
      const swaps = (x: TradeSearch['ideas']) => x.filter((i) => i.moves.length === 2 && i.fits.slice(1).every((f) => f.fit !== 'against'))
      if (want && !found.stuck && !swaps(found.ideas).length) {
        const other = swaps(findTradesForWant(config, responses, students, who, want, { ...opts, most: 8 }).ideas).filter((i) => placeKey(i.moves[0].from) !== placeKey(g))
        return { ...found, instead: other.slice(0, 5) }
      }
      return found
    }
    // Only the shift they want: Wayneday picks which of theirs to give for it.
    if (want && who) return findTradesForWant(config, responses, students, who, want, opts)
    return null
  }, [giveKey, wantKey, who, withKey, students, config, responses, schedule, from, pending]) as (TradeSearch & { instead?: TradeSearch['ideas'] }) | null
  if (!config.baseline || (!iAmStudent && !me.isHost)) return null
  const shiftName = (id: string) => config.shifts.find((s) => s.id === id)?.name ?? ''
  const titleName = (id: string) => (id === me.memberId ? t('You') : (config.members.find((m) => m.id === id)?.name ?? '?'))
  // Shifts to ask for: others are on them, this person isn't, from the first date that can still change.
  const mySpots = new Set(students.filter((x) => x.memberId === who).map((x) => `${x.date}|${x.shiftId}`))
  // Shifts at times I'm not on ("date|shift"), and at times I am on, the other places ("date|shift|place": e.g.
  // Trauma for my NonT the same shift).
  const theirs = students.filter((x) => x.memberId !== who && x.date >= from && (!withKey || x.memberId === withKey))
  const mine = new Set(students.filter((x) => x.memberId === who).map((x) => placeKey(x)))
  const spots = [
    ...new Set(theirs.map((x) => (mySpots.has(`${x.date}|${x.shiftId}`) ? (mine.has(placeKey(x)) ? '' : `${x.date}|${x.shiftId}|${x.requirementId ?? ''}`) : `${x.date}|${x.shiftId}`)).filter(Boolean)),
  ].sort()
  const jobName = (shiftId: string, requirementId: string) => config.jobs.find((j) => j.id === config.shifts.find((s) => s.id === shiftId)?.requirements.find((r) => r.id === requirementId)?.jobId)?.name ?? ''
  const live = (session.trades ?? []).filter((x) => x.status === 'suggested' || x.status === 'agreed')
  const proposed = (moves: Trade['moves']) => live.find((x) => sameMoves(x.moves, moves))
  const badge = { good: '✅', ok: '🙂', against: '⚠️' }
  const fitText = (f: TradeFit) =>
    f.fit === 'good' ? t('suits {name}', { name: titleName(f.memberId) }) : f.fit === 'ok' ? t('{name}: nothing against it', { name: titleName(f.memberId) }) : t('against {name}’s answers', { name: titleName(f.memberId) })
  const act = async (id: string, action: TradeAction) => {
    setBusy(true)
    setError(null)
    try {
      await mutate(() => api.actOnTrade(code, id, action))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const propose = async (moves: Trade['moves']) => {
    setBusy(true)
    setError(null)
    try {
      await mutate(() => api.proposeTrade(code, moves))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="card trade-finder" id="trade-finder">
      <h2>🔎 {t('Find a trade for a shift')}</h2>
      <p className="muted small">
        {t('Pick a shift to trade out, a shift you want, or both (or tap one in the roster). Wayneday suggests who to trade with and, for a shift you want, which of yours to give, by everyone’s answers; a three-way trade when no swap suits.')}
      </p>
      <div className="row wrap">
        {me.isHost && (
          <label className="inline">
            {t('Whose shift')}{' '}
            <select
              value={who}
              onChange={(e) => {
                setWho(e.target.value)
                setGiveKey('')
                setWantKey('')
                setWithKey('')
              }}
            >
              <option value="">—</option>
              {studs.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="inline">
          🤝 {t('Trade with')}{' '}
          <select
            value={withKey}
            disabled={!who}
            onChange={(e) => {
              setWithKey(e.target.value)
              // A shift they don't hold can't be asked of them.
              const [d, sh, req] = wantKey.split('|')
              if (e.target.value && wantKey && !students.some((x) => x.memberId === e.target.value && x.date === d && x.shiftId === sh && (!req || x.requirementId === req))) setWantKey('')
            }}
          >
            <option value="">{t('Anyone — suggest')}</option>
            {studs
              .filter((m) => m.id !== who)
              .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
          </select>
        </label>
        <label className="inline">
          ⬆️ {t('Trade out')}{' '}
          <select value={giveKey} disabled={!who} onChange={(e) => setGiveKey(e.target.value)}>
            <option value="">{wantKey ? t('Any — suggest') : t('Pick a shift')}</option>
            {mineNow.map((x) => (
              <option key={placeKey(x)} value={placeKey(x)}>
                {isPending(x) ? '⏳ ' : ''}
                {whereOf(config, x)}
                {isPending(x) ? ` (${t('approved in a trade waiting for others')})` : ''}
              </option>
            ))}
          </select>
        </label>
        <label className="inline">
          ⬇️ {give ? t('Instead') : t('Trade in')}{' '}
          <select value={wantKey} disabled={!who} onChange={(e) => setWantKey(e.target.value)}>
            <option value="">{give ? t('Any — suggest') : t('Pick a shift you want')}</option>
            {spots.map((k) => {
              const [date, shiftId, requirementId] = k.split('|')
              return (
                <option key={k} value={k}>
                  {shortDate(date)} {shiftName(shiftId)}
                  {requirementId !== undefined && ` ${jobName(shiftId, requirementId)} (${t('same shift, other place')})`}
                </option>
              )
            })}
          </select>
        </label>
      </div>
      {who && !mineNow.length && <p className="small muted">{t('No shifts left that can still be traded.')}</p>}
      {who && withKey && !give && !wantKey && <p className="small muted">{t('Pick your shift to give, one of {name}’s shifts to take, or both.', { name: titleName(withKey) })}</p>}
      {who && (give || wantKey) && !(give && wantKey) && wantKey.split('|').length < 3 && (() => {
        // Nobody suits? Announce it on the trade board for everyone to see.
        const kind = give ? 'out' : 'in'
        const [date, shiftId] = give ? [give.date, give.shiftId] : wantKey.split('|')
        const posted = (session.posts ?? []).some((p) => p.memberId === who && p.kind === kind && p.date === date && p.shiftId === shiftId && !p.closedAt && !postDone(session, p))
        return posted ? (
          <p className="small muted">📣 {t('On the trade board')}</p>
        ) : (
          <div>
            <button
              type="button"
              className="link small"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                setError(null)
                try {
                  await mutate(() => api.post(code, { action: 'add', memberId: who, kind, date, shiftId }))
                } catch (e) {
                  setError((e as Error).message)
                } finally {
                  setBusy(false)
                }
              }}
            >
              📣 {kind === 'out' ? t('Announce on the trade board: I want to trade this out') : t('Announce on the trade board: I want this shift')}
            </button>
          </div>
        )
      })()}
      {result?.stuck && <p className="alert small">{result.stuck}</p>}
      {give &&
        live
          .filter((tr) => tr.moves.some((m) => m.memberId === who && placeKey(tr.status === 'agreed' ? m.to : m.from) === placeKey(give)))
          .map((tr) => (
            <div key={tr.id} className="trade-idea small">
              <ul>
                {tr.moves.map((m) => (
                  <li key={m.memberId}>
                    <strong>{titleName(m.memberId)}</strong>: {t('give {from}, take {to}', { from: whereOf(config, m.from), to: whereOf(config, m.to) })}
                  </li>
                ))}
              </ul>
              <TradeStatus all={session.trades ?? []} trade={tr} me={me} names={titleName} act={(action) => void act(tr.id, action)} busy={busy} />
            </div>
          ))}
      {result?.asked && result.asked.length === 0 && <p className="small muted">{t('Nobody is on that shift.')}</p>}
      {result?.asked && (
        <ul className="small">
          {/* Swaps that work are listed below as trades; here, who a straight swap doesn't work with, and why. */}
          {result.asked.filter((x) => !x.idea || x.idea.fits[1].fit === 'against').map((x) => (
            <li key={x.memberId}>
              <strong>{titleName(x.memberId)}</strong>:{' '}
              {x.why
                ? `✕ ${x.why}`
                : `⚠️ ${t('a straight swap goes against their answers')}${x.idea ? ` (${x.idea.fits[1].reasons.join(', ')})` : ''}`}
            </li>
          ))}
        </ul>
      )}
      {result?.instead && result.instead.length > 0 && (
        <div className="alert idea small">
          💡 {t('That shift doesn’t work for this one. These of yours do, as a straight swap:')}
          <ul>
            {result.instead.map((i) => (
              <li key={placeKey(i.moves[0].from) + i.moves[1].memberId}>
                <button type="button" className="link" onClick={() => setGiveKey(placeKey(i.moves[0].from))}>
                  {t('Give {shift}', { shift: whereOf(config, i.moves[0].from) })}
                </button>{' '}
                · {t('Swap with {name}', { name: titleName(i.moves[1].memberId) })} <span className="muted">{matchLabel(i.match).split(':')[0]}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {result && !result.stuck && result.ideas.length === 0 && !result.instead?.length && <p className="small muted">{t('No trade fits: nobody who could take this shift has one you can take.')}</p>}
      {result && result.ideas.length > 0 && (
        <ol className="trade-ideas">
          {result.ideas.map((idea, i) => {
            const others = idea.fits.slice(1)
            const ok = others.every((f) => f.fit !== 'against')
            const already = proposed(idea.moves)
            const canPropose = me.isHost || idea.moves.some((m) => m.memberId === me.memberId)
            return (
              <li key={idea.moves.map((m) => `${m.memberId}${placeKey(m.to)}`).join()} className={`trade-idea ${ok ? '' : 'against'}`}>
                <p className="small">
                  <strong>
                    {/* Only the shift wanted was picked: say which of theirs to give, too. */}
                    {!give && `${t('Give {shift}', { shift: whereOf(config, idea.moves[0].from) })} · `}
                    {idea.moves.length === 2
                      ? t('Swap with {name}', { name: titleName(idea.moves[1].memberId) })
                      : t('Three-way with {a} and {b}', { a: titleName(idea.moves[1].memberId), b: titleName(idea.moves[2].memberId) })}
                  </strong>{' '}
                  <span className="fit">{matchLabel(idea.match).split(':')[0]} </span>
                  {others.map((f) => (
                    <span key={f.memberId} className={`fit ${f.fit}`}>
                      {badge[f.fit]} {fitText(f)}{' '}
                    </span>
                  ))}
                </p>
                <ul className="small">
                  {idea.moves.map((m, k) => (
                    <li key={m.memberId}>
                      <strong>{titleName(m.memberId)}</strong>: {t('give {from}, take {to}', { from: whereOf(config, m.from), to: whereOf(config, m.to) })}
                      {idea.fits[k].reasons.length > 0 && <span className="muted"> — {idea.fits[k].reasons.join(', ')}</span>}
                      {k > 0 && promised.includes(lockKey.student(m.from)) && (
                        <span className="muted"> · ⏳ {t('{name} has approved another trade with this shift: they choose which', { name: titleName(m.memberId) })}</span>
                      )}
                    </li>
                  ))}
                </ul>
                <div className="row wrap">
                  {already ? (
                    <TradeStatus all={session.trades ?? []} trade={already} me={me} names={titleName} act={(action) => void act(already.id, action)} busy={busy} />
                  ) : (
                    canPropose && (
                      <button type="button" className={ok ? 'primary' : ''} disabled={busy} onClick={() => void propose(idea.moves)}>
                        📨 {t('Propose in Wayneday')}
                      </button>
                    )
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      const text = [t('Trade suggested by Wayneday ({title}):', { title: config.title }), ...idea.moves.map((m) => `• ${titleName(m.memberId)}: ${moveLine(config, idea.moves, m, (id) => config.members.find((x) => x.id === id)?.name ?? '?')}`)].join('\n')
                      void navigator.clipboard?.writeText(text).then(() => {
                        setCopied(i)
                        setTimeout(() => setCopied(null), 2000)
                      })
                    }}
                  >
                    {copied === i ? `✓ ${t('Copied')}` : `📋 ${t('Copy to arrange in person')}`}
                  </button>
                </div>
              </li>
            )
          })}
        </ol>
      )}
      {error && <p className="error small">{error}</p>}
    </section>
  )
}

/**
 * Where a trade already in Wayneday stands, from one person's side: who sent it (Wayneday's suggestion, or who
 * proposed it), who still has to answer, and Agree / No thanks when it's waiting for them.
 */
function TradeStatus({ trade, all, me, names, act, busy }: { trade: TradeProposal; all: TradeProposal[]; me: SessionProps['me']; names: (id: string) => string; act: (a: TradeAction) => void; busy: boolean }) {
  // I already approved another trade with the shift I'd give here: approving this one switches to it.
  const clash = me.memberId ? approvalClashes({ trades: all }, me.memberId, trade) : []
  const from = !trade.by ? `⭐ ${t('Recommended by Wayneday')}` : trade.by === 'host' ? `📨 ${t('Proposed by {name}', { name: t('a host') })}` : `📨 ${t('Proposed by {name}', { name: names(trade.by) })}`
  const waiting = trade.moves.filter((m) => !trade.agreed.includes(m.memberId)).map((m) => names(m.memberId))
  const mine = Boolean(me.memberId && trade.moves.some((m) => m.memberId === me.memberId))
  const iAgreed = Boolean(me.memberId && trade.agreed.includes(me.memberId))
  return (
    <span className="small row wrap">
      <span>
        {from} · {trade.status === 'agreed' ? t('Everyone approved — waiting for a host to make it') : t('Waiting for {names} to approve', { names: waiting.join(', ') })}
      </span>
      {mine && trade.status === 'suggested' && !iAgreed && (
        <>
          {clash.length > 0 ? (
            <button type="button" className="primary" disabled={busy} title={t('You approved another trade with this shift; that approval is taken back')} onClick={() => act('switch')}>
              🔁 {t('Switch to this trade')}
            </button>
          ) : (
            <button type="button" className="primary" disabled={busy} onClick={() => act('agree')}>
              ✅ {t('Approve trade')}
            </button>
          )}
          <button type="button" className="link" disabled={busy} onClick={() => act('decline')}>
            {t('No thanks')}
          </button>
        </>
      )}
      {mine && iAgreed && trade.status === 'suggested' && (
        <button type="button" className="link" disabled={busy} onClick={() => act('unagree')}>
          {t('Take back my approval')}
        </button>
      )}
    </span>
  )
}

/** A student's own order of what matters to them, for arranging from scratch and for changing the school's roster. */
export function MyPriorities({
  config,
  r,
  editable,
  set,
}: {
  config: SessionConfig
  r: MemberResponse
  editable: boolean
  set: (fn: (r: MemberResponse) => MemberResponse) => void
}) {
  const order = personalOrder(config, r)
  if (order.length < 2) return null
  return (
    <section className="card">
      <h2>⚖️ {t('What matters most to me')}</h2>
      <p className="muted small">{t('Put these in your order, most important first. What you move up counts more for you when shifts are arranged or traded, what you move down counts less. ✕ days always count in full.')}</p>
      <PriorityOrder
        order={order}
        name={personalPriorityName}
        ro={!editable}
        // Things that don't apply to this roster keep their place after the ones shown.
        onChange={(o) => set((x) => ({ ...x, priorities: [...o, ...fullOrder(x.priorities, PERSONAL_PRIORITIES).filter((p) => !o.includes(p))] }))}
      />
    </section>
  )
}

/** Hosts, Roster tab: what people wrote that the options don't cover, to keep in mind (or hand to the AI). */
export function StudentNotes({ config, responses }: { config: SessionConfig; responses: Record<string, MemberResponse> }) {
  const notes = config.members.map((m) => ({ m, note: responses[m.id]?.note?.trim() ?? '' })).filter((x) => x.note)
  if (!notes.length) return null
  return (
    <section className="card">
      <h2>💬 {t('Notes from everyone ({n})', { n: notes.length })}</h2>
      <p className="muted small">{t('Needs the options don’t cover. Wayneday can’t read these: check the roster against them, swap by hand, or use the AI hand-off (it includes them).')}</p>
      <ul className="small">
        {notes.map(({ m, note }) => (
          <li key={m.id}>
            <strong>{m.name}:</strong> <span className="pre-line">{note}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * Everyone, premade roster: the trades Wayneday suggested. People in a trade agree or say no; once all agree, a host
 * approves and the roster changes. Hosts see each person's note beside their trades.
 */
export function TradesCard({ code, session, me, mutate }: SessionProps) {
  const [error, setError] = useState<string | null>(null)
  const { config } = session
  const all = (session.trades ?? []).filter((x) => me.isHost || x.moves.some((m) => m.memberId === me.memberId))
  if (!config.baseline || !all.length) return null
  const name = (id: string) => (id === me.memberId ? t('You') : (config.members.find((m) => m.id === id)?.name ?? '?'))
  const where = (x: StudentAssignment) => {
    const shift = config.shifts.find((s) => s.id === x.shiftId)
    const job = config.jobs.find((j) => j.id === shift?.requirements.find((r) => r.id === x.requirementId)?.jobId)?.name
    return `${shortDate(x.date)} ${shift?.name ?? ''}${job ? ` ${job}` : ''}`
  }
  /** What a move does for the person, from their answers: frees a ✕ / ! shift, gets a wanted one, crams. */
  const why = (m: TradeProposal['moves'][number]) => {
    const r = session.responses[m.memberId]
    if (!r) return ''
    const out: string[] = []
    const lvl = markOn(r, m.from.date, m.from.shiftId)
    if (lvl) out.push(lvl === CANT ? t('frees a ✕ shift') : t('frees a {mark} shift', { mark: '!'.repeat(lvl) }))
    const school = config.baseline?.students ?? []
    const lockedIn = r.locks.some((l) => l.date === m.to.date && l.shiftId === m.to.shiftId && !school.some((x) => x.memberId === m.memberId && x.date === l.date && x.shiftId === l.shiftId))
    if (lockedIn || (r.wants ?? []).some((w) => w.date === m.to.date && w.shiftId === m.to.shiftId)) out.push(t('a shift they wanted'))
    // Asked to cram: the shift taken sits next to another of theirs that day.
    const theirs = workingStudents(session).filter((x) => x.memberId === m.memberId && placeKey(x) !== placeKey(m.from))
    if (r.preference === 'dense' && r.minInterval === 0 && theirs.some((x) => x.date === m.to.date)) out.push(t('two shifts in one day'))
    return out.join(', ')
  }
  const act = async (id: string, action: TradeAction) => {
    setError(null)
    try {
      await mutate(() => api.actOnTrade(code, id, action))
    } catch (e) {
      setError((e as Error).message)
    }
  }
  const order = { agreed: 0, suggested: 1, done: 2, undone: 3, declined: 4, stale: 5 }
  const list = [...all].sort((a, b) => order[a.status] - order[b.status] || b.createdAt - a.createdAt)
  const agreed = list.filter((x) => x.status === 'agreed')
  return (
    <section className="card trades" id="trades">
      <h2>🔁 {me.isHost ? t('Trades') : t('Your trades to approve')}</h2>
      <p className="muted small">{t('A trade is made as soon as everyone in it approves it: the roster, each person’s shifts and the Google Sheet change at once, and hosts are told. ⭐ Wayneday’s are strong recommendations, nothing more: approve the ones you want, say no thanks to the rest.')}</p>
      {me.isHost && agreed.length > 1 && (
        <button type="button" className="primary" onClick={async () => { for (const x of agreed) await act(x.id, 'approve') }}>
          ✅ {t('Make all approved ({n})', { n: agreed.length })}
        </button>
      )}
      <ul className="trade-list">
        {list.map((tr) => {
          const mine = tr.moves.some((m) => m.memberId === me.memberId)
          const iAgreed = Boolean(me.memberId && tr.agreed.includes(me.memberId))
          const live = tr.status === 'suggested' || tr.status === 'agreed'
          return (
            <li key={tr.id} className={`trade ${tr.status}`}>
              <p className="small">
                {tr.inPerson ? `🤝 ${t('Made in person')}` : matchLabel(tradeMatch(config, session.responses, tr.moves))}
                {!tr.inPerson && <span className="muted"> · {tr.by ? t('Proposed by {name}', { name: tr.by === 'host' ? t('a host') : name(tr.by) }) : `⭐ ${t('Recommended by Wayneday')}`}</span>}
              </p>
              <ul className="small">
                {tr.moves.map((m) => (
                  <li key={m.memberId}>
                    <strong>{name(m.memberId)}</strong>: {t('give {from}, take {to}', { from: where(m.from), to: where(m.to) })}
                    {why(m) && <span className="muted"> — {why(m)}</span>}
                    {tr.agreed.includes(m.memberId) && ' ✅'}
                  </li>
                ))}
              </ul>
              <p className="small">
                {tr.status === 'suggested'
                  ? t('Waiting for {names} to approve', { names: tr.moves.filter((m) => !tr.agreed.includes(m.memberId)).map((m) => name(m.memberId)).join(', ') })
                  : tr.status === 'agreed'
                    ? t('Everyone approved — waiting for a host to make it')
                    : tr.status === 'done'
                      ? `✅ ${tr.auto ? t('Made — everyone approved it, the roster has changed') : t('Done — the roster has changed')}`
                      : tr.status === 'undone'
                        ? `↩️ ${t('Undone by a host — everyone has their shifts back')}`
                      : tr.status === 'declined'
                        ? t('Declined by {name}', { name: tr.declinedBy === 'host' ? t('a host') : name(tr.declinedBy ?? '') })
                        : t('No longer fits the roster')}
              </p>
              {me.isHost &&
                tr.moves
                  .map((m) => ({ m, note: session.responses[m.memberId]?.note?.trim() }))
                  .filter((x) => x.note)
                  .map(({ m, note }) => (
                    <p key={m.memberId} className="small muted pre-line">
                      💬 {name(m.memberId)}: {note}
                    </p>
                  ))}
              {me.isHost && tr.status === 'done' && (
                <div className="row wrap">
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      if (window.confirm(t('Undo this trade? Everyone in it gets back the shifts they gave.'))) void act(tr.id, 'undo')
                    }}
                  >
                    ↩️ {t('Undo the trade')}
                  </button>
                </div>
              )}
              {live && (
                <div className="row wrap">
                  {mine && !iAgreed && (approvalClashes(session, me.memberId!, tr).length ? (
                    <button type="button" className="primary" title={t('You approved another trade with this shift; that approval is taken back')} onClick={() => void act(tr.id, 'switch')}>
                      🔁 {t('Switch to this trade')}
                    </button>
                  ) : (
                    <button type="button" className="primary" onClick={() => void act(tr.id, 'agree')}>
                      ✅ {t('Approve trade')}
                    </button>
                  ))}
                  {mine && iAgreed && tr.status === 'suggested' && (
                    <button type="button" onClick={() => void act(tr.id, 'unagree')}>
                      {t('Take back my approval')}
                    </button>
                  )}
                  {me.isHost && tr.status === 'agreed' && (
                    <button type="button" className="primary" onClick={() => void act(tr.id, 'approve')}>
                      ✅ {t('Make the trade')}
                    </button>
                  )}
                  {(mine || me.isHost) && (
                    <button type="button" className="link" onClick={() => void act(tr.id, 'decline')}>
                      {mine ? t('No thanks') : t('Decline')}
                    </button>
                  )}
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {error && <p className="error small">{error}</p>}
    </section>
  )
}

/**
 * Hosts: replace the school's roster with an updated version pasted in Wayneday's roster format (exported, or from
 * the AI hand-off). Shows what it changes first; each date's numbers then follow it.
 */
function ReplaceBaseline({ draft, edit }: { draft: SessionConfig; edit: Edit }) {
  const [text, setText] = useState('')
  const base = draft.baseline!
  const read = text.trim() ? importAiResult(text, draft) : null
  const students = read?.ok ? read.roster.students : null
  const changes = students ? tradesBetween(base.students, students) : []
  const moved = students ? rosterDiff(base.students, students).left.length : 0
  // Does everyone keep as many shifts as before?
  const counts = (xs: StudentAssignment[]) => draft.members.map((m) => xs.filter((x) => x.memberId === m.id).length).join()
  return (
    <details className="paste">
      <summary className="small">✏️ {t('Replace it with an updated version')}</summary>
      <p className="muted small">{t('Paste the roster in Wayneday’s format (the JSON from an export or the AI hand-off). It becomes the school’s roster: changes are counted against it and each date’s numbers follow it.')}</p>
      <textarea rows={5} value={text} placeholder='{ "format": "wayneday-roster", "students": [ … ] }' onChange={(e) => setText(e.target.value)} />
      {read && !read.ok && <p className="alert warn small">{t(read.error)}</p>}
      {students && (
        <div className="stack-tight">
          <p className="small">
            {t('{n} shifts read; {moved} differ from the school’s roster now.', { n: students.length, moved })}
            {read?.ok && read.skipped.length > 0 && ` ${t('{n} row(s) not understood: {rows}', { n: read.skipped.length, rows: read.skipped.slice(0, 5).join('; ') })}`}
          </p>
          {counts(students) !== counts(base.students) && <p className="alert warn small">⚠️ {t('Some people have a different number of shifts than in the school’s roster.')}</p>}
          {changes.length > 0 && (
            <ol className="small">
              {tradeLines(draft, changes).map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ol>
          )}
          <button
            type="button"
            className="primary"
            disabled={!moved}
            onClick={() => {
              edit((c) => setBaseline(c, students, t('updated version')))
              setText('')
            }}
          >
            🏫 {t('Use as the school’s roster')}
          </button>
          <p className="muted small">{t('Then save Setup. If the roster is already published, publish the school’s roster again from the Roster tab so everyone sees the update.')}</p>
        </div>
      )}
    </details>
  )
}
