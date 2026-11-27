// Setup: start from a roster someone else made (the school's), and what matters most when changing it.
import { useState } from 'react'
import { examNear } from '../shared/calendar.ts'
import { dateRange, shortDate } from '../shared/dates.ts'
import { t } from '../shared/i18n.ts'
import { configFromImport, gridFromText, importCounts, importDays, readRosterGrid, type Grid, type ImportedRoster, type ValueKind } from '../shared/importRoster.ts'
import { placeKey } from '../shared/students.ts'
import { personalOrder } from '../shared/priorities.ts'
import { needsSchool, tradeLines, tradesBetween, type AdjustOption } from '../shared/adjust.ts'
import { adjustInBackground } from '../runSolver.ts'
import { exportSchoolXlsx } from '../export.ts'
import { fullOrder, HOST_PRIORITIES, PERSONAL_PRIORITIES, type AvoidLevel, type HostPriority, type MemberResponse, type PersonalPriority, type SessionConfig, type StudentAssignment } from '../shared/types.ts'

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
    keep: t('Keep my shifts as the school set them'),
    spacing: t('Days between my shifts (never every other day)'),
    pattern: t('Spread out or grouped, as I chose above'),
    companions: t('Different friends on each shift'),
    friends: t('Shifts with the friends I pick'),
    places: t('The places I’d like'),
    weekends: t('Not more weekends than my share'),
    evenings: t('Not more evening / night shifts than my share'),
    fair: t('Not more points than my share'),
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
 * A student's page when the school's roster is the start: their own shifts from it, each with how much they need it
 * changed (the same marks as the calendar), the days they'd happily take a shift, and their own order of what matters.
 */
export function MySchoolShifts({
  config,
  memberId,
  r,
  editable,
  set,
}: {
  config: SessionConfig
  memberId: string
  r: MemberResponse
  editable: boolean
  set: (fn: (r: MemberResponse) => MemberResponse) => void
}) {
  const base = config.baseline
  if (!base) return null
  const mineNow = base.students.filter((x) => x.memberId === memberId).sort((a, b) => (a.date + a.shiftId).localeCompare(b.date + b.shiftId))
  const myDates = new Set(mineNow.map((x) => x.date))
  const levelOf = (date: string): number => (r.unavailable.includes(date) ? 4 : (r.avoid?.find((a) => a.date === date)?.level ?? 0))
  const mark = (date: string, level: number) =>
    set((x) => {
      const unavailable = x.unavailable.filter((d) => d !== date)
      const avoid = (x.avoid ?? []).filter((a) => a.date !== date)
      if (level === 4) unavailable.push(date)
      else if (level > 0) avoid.push({ date, level: level as AvoidLevel })
      return { ...x, unavailable, avoid }
    })
  const shiftName = (id: string) => config.shifts.find((s) => s.id === id)?.name ?? ''
  const placeName = (x: StudentAssignment) => config.jobs.find((j) => j.id === config.shifts.find((s) => s.id === x.shiftId)?.requirements.find((q) => q.id === x.requirementId)?.jobId)?.name ?? ''
  const LEVELS: [number, string, string][] = [
    [0, '✓', t('Fine')],
    [1, '!', t('Would rather not')],
    [2, '!!', t('Important')],
    [3, '!!!', t('Really need it changed')],
    [4, '✕', t('Can’t do it at all')],
  ]
  const free = dateRange(config.startDate, config.endDate).filter((d) => !myDates.has(d))
  const offer = new Set(r.offer ?? [])
  return (
    <section className="card">
      <h2>🏫 {t('My shifts from the school')}</h2>
      <p className="muted small">{t('Mark any shift you need changed — the mark is for the whole day, as in the calendar below. Wayneday then looks for the fewest trades with friends.')}</p>
      <table className="mini my-school">
        <tbody>
          {mineNow.map((x) => {
            const lv = levelOf(x.date)
            return (
              <tr key={placeKey(x)}>
                <td className="nowrap">{shortDate(x.date)}</td>
                <td>
                  {shiftName(x.shiftId)} <span className="muted">{placeName(x)}</span>
                  {examNear(config, x.shiftId, x.date) && <span title={t('Close to an exam')}> 📝</span>}
                </td>
                <td>
                  <div className="segmented small" role="radiogroup" aria-label={shortDate(x.date)}>
                    {LEVELS.map(([v, label, hint]) => (
                      <button key={v} type="button" role="radio" aria-checked={lv === v} className={lv === v ? 'on' : ''} title={hint} disabled={!editable} onClick={() => mark(x.date, v)}>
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
      <h3>✋ {t('Days I’d happily take a shift')}</h3>
      <p className="muted small">{t('Trades go to people who offered first, before anyone who said nothing.')}</p>
      <div className="chips">
        {free.map((d) => (
          <button
            key={d}
            type="button"
            className={`chip-btn ${offer.has(d) ? 'swap-ok' : ''}`}
            aria-pressed={offer.has(d)}
            disabled={!editable}
            onClick={() => set((x) => ({ ...x, offer: offer.has(d) ? (x.offer ?? []).filter((y) => y !== d) : [...(x.offer ?? []), d].sort() }))}
          >
            {shortDate(d)}
          </button>
        ))}
      </div>
    </section>
  )
}

/** Host, Roster tab: the school's roster as it is, and the fewest-trade ways to change it. */
export function SchoolOptions({
  config,
  responses,
  pickedName,
  onPick,
}: {
  config: SessionConfig
  responses: Record<string, MemberResponse>
  pickedName?: string
  onPick: (students: StudentAssignment[], name: string) => void
}) {
  const [options, setOptions] = useState<AdjustOption[] | null>(null)
  const [running, setRunning] = useState(false)
  const base = config.baseline
  if (!base) return null
  const school = needsSchool(config, base.students)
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
      <div className="row wrap">
        <button type="button" onClick={() => onPick(base.students, t('School roster'))}>
          🏫 {t('The school’s roster as it is')}
        </button>
        <button
          type="button"
          className="primary"
          disabled={running}
          onClick={async () => {
            setRunning(true)
            try {
              const found = await adjustInBackground(config, responses, base.students)
              setOptions(found)
              if (found[0]) onPick(found[0].students, found[0].label)
            } finally {
              setRunning(false)
            }
          }}
        >
          {running ? `⏳ ${t('Looking for the fewest trades…')}` : `🔁 ${t('Fewest changes from the school’s roster')}`}
        </button>
      </div>
      {options && options.length === 0 && <p className="small muted">{t('No trade helps: the school’s roster already fits everyone’s marks as well as it can.')}</p>}
      {options && options.length > 0 && (
        <div className="options" role="radiogroup" aria-label={t('Ways to change the school’s roster')}>
          {options.map((o) => (
            <button key={o.label} type="button" role="radio" aria-checked={pickedName === o.label} className={`option ${pickedName === o.label ? 'on' : ''}`} onClick={() => onPick(o.students, o.label)}>
              <strong>{t('{n} trade(s)', { n: o.trades.length })}</strong>
              <span className="small">{o.label}</span>
              <span className="small muted">{leftText(o)}</span>
            </button>
          ))}
        </div>
      )}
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

/** Everyone: how the roster on screen differs from the school's, as trades to send to the coordinator. */
export function SchoolChanges({ config, students }: { config: SessionConfig; students: StudentAssignment[] }) {
  const [copied, setCopied] = useState(false)
  const base = config.baseline
  if (!base) return null
  const trades = tradesBetween(base.students, students)
  const lines = tradeLines(config, trades)
  return (
    <section className="card">
      <h2>🏫 {t('Changes from the school’s roster')}</h2>
      {trades.length === 0 ? (
        <p className="small muted">{t('None — this is the school’s roster as it is.')}</p>
      ) : (
        <>
          <p className="small">{t('{n} trade(s), {people} people:', { n: trades.length, people: new Set(trades.flatMap((x) => x.moves.map((m) => m.memberId))).size })}</p>
          <ol className="small">
            {lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ol>
        </>
      )}
      <div className="row wrap">
        {trades.length > 0 && (
          <button
            type="button"
            onClick={() => {
              const text = [t('Changes from the school’s roster ({title}):', { title: config.title }), ...lines.map((l, i) => `${i + 1}. ${l}`)].join('\n')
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
 * A student's own order of what matters to them, for arranging from scratch and for changing the school's roster:
 * only what applies to this roster, with the friends they'd like to share shifts with and the places they'd like.
 */
export function MyPriorities({
  config,
  memberId,
  r,
  editable,
  set,
}: {
  config: SessionConfig
  memberId: string
  r: MemberResponse
  editable: boolean
  set: (fn: (r: MemberResponse) => MemberResponse) => void
}) {
  const order = personalOrder(config, r)
  if (order.length < 2) return null
  const others = config.members.filter((m) => m.type === 'student' && m.id !== memberId)
  const friends = new Set(r.friends ?? [])
  const jobIds = new Set(config.shifts.flatMap((s) => s.requirements.map((q) => q.jobId)).filter(Boolean))
  const places = config.jobs.filter((j) => jobIds.has(j.id))
  const likes = new Set(r.likes ?? [])
  const toggle = (list: string[] | undefined, id: string) => {
    const now = new Set(list ?? [])
    if (now.has(id)) now.delete(id)
    else now.add(id)
    return [...now]
  }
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
      {order.includes('friends') && (
        <>
          <h3>🤝 {t('Friends I’d like to share shifts with')}</h3>
          <div className="chips">
            {others.map((m) => (
              <button
                key={m.id}
                type="button"
                className="chip-btn"
                aria-pressed={friends.has(m.id)}
                disabled={!editable || (!friends.has(m.id) && friends.size >= 5)}
                onClick={() => set((x) => ({ ...x, friends: toggle(x.friends, m.id) }))}
              >
                {m.name}
              </button>
            ))}
          </div>
          <p className="muted small">{t('Up to 5. Everyone sees who picked whom, like the rest of the answers.')}</p>
        </>
      )}
      {order.includes('places') && (
        <>
          <h3>📍 {t('Places I’d like')}</h3>
          <div className="chips">
            {places.map((j) => (
              <button key={j.id} type="button" className="chip-btn" aria-pressed={likes.has(j.id)} disabled={!editable} onClick={() => set((x) => ({ ...x, likes: toggle(x.likes, j.id) }))}>
                {j.name}
              </button>
            ))}
          </div>
          <p className="muted small">{t('None picked = no preference.')}</p>
        </>
      )}
    </section>
  )
}
