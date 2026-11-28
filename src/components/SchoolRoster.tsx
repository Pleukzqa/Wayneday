// Setup: start from a roster someone else made (the school's), and what matters most when changing it.
import { useState } from 'react'
import { examNear, shiftsOn } from '../shared/calendar.ts'
import { changeableFrom, dateRange, shortDate } from '../shared/dates.ts'
import { t } from '../shared/i18n.ts'
import { configFromImport, gridFromText, importCounts, importDays, readRosterGrid, setBaseline, type Grid, type ImportedRoster, type ValueKind } from '../shared/importRoster.ts'
import { placeKey } from '../shared/students.ts'
import { personalOrder } from '../shared/priorities.ts'
import { needsSchool, rosterDiff, tradeLines, tradesBetween, type AdjustOption, type Trade } from '../shared/adjust.ts'
import { importAiResult } from '../shared/ai.ts'
import { api } from '../api.ts'
import { workingStudents, type TradeAction } from '../shared/ops.ts'
import type { SessionProps } from './props.ts'
import { adjustInBackground } from '../runSolver.ts'
import { exportSchoolXlsx } from '../export.ts'
import { CANT, fullOrder, HOST_PRIORITIES, PERSONAL_PRIORITIES, markOn, setMark, type TradeProposal, type HostPriority, type MarkLevel, type MemberResponse, type PersonalPriority, type SessionConfig, type StudentAssignment } from '../shared/types.ts'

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
}: {
  config: SessionConfig
  memberId: string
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
  const wants = new Set((r.wants ?? []).map((w) => `${w.date}|${w.shiftId}`))
  const onDuty = new Set(mineNow.map((x) => `${x.date}|${x.shiftId}`))
  const takeable = dateRange(config.startDate, config.endDate).map((date) => ({
    date,
    shifts: config.shifts.filter((sh) => current.some((x) => x.date === date && x.shiftId === sh.id && x.memberId !== memberId) && !onDuty.has(`${date}|${sh.id}`)),
  }))
  const toggleWant = (date: string, shiftId: string) =>
    set((x) => {
      const k = `${date}|${shiftId}`
      const list = (x.wants ?? []).filter((w) => `${w.date}|${w.shiftId}` !== k)
      return { ...x, wants: wants.has(k) ? list : [...list, { date, shiftId }] }
    })
  const crammed = r.minInterval === 0 && r.preference === 'dense'
  return (
    <section className="card">
      <h2>🔁 {t('My shifts and trades')}</h2>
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
      <label className="check">
        <input
          type="checkbox"
          disabled={!editable}
          checked={crammed}
          onChange={(e) => set((x) => ({ ...x, ...(e.target.checked ? { minInterval: 0, preference: 'dense' as const } : { minInterval: 2, preference: 'distributed' as const }) }))}
        />
        🧱 {t('Cram my shifts together — two back to back in one day (e.g. 08–16 then 16–24) is fine')}
      </label>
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

/** The roster with the trades everyone already agreed to (not yet applied) made, to build new suggestions on. */
function withAgreed(students: StudentAssignment[], trades: TradeProposal[]) {
  const out = students.map((x) => ({ ...x }))
  for (const tr of trades.filter((x) => x.status === 'agreed')) {
    const used: number[] = []
    const cells = tr.moves.map((m) => {
      const i = out.findIndex((x, k) => !used.includes(k) && x.memberId === m.memberId && placeKey(x) === placeKey(m.from))
      used.push(i)
      return i
    })
    if (cells.some((i) => i < 0)) continue
    tr.moves.forEach((m, k) => {
      const taker = tr.moves.find((o) => o.memberId !== m.memberId && placeKey(o.to) === placeKey(m.from))
      if (taker) out[cells[k]].memberId = taker.memberId
    })
  }
  return out
}

/**
 * Hosts, premade roster published: Wayneday looks at everyone's keeps, trade-outs, trade-ins and cramming and suggests
 * trades with as few changes to the school's roster as possible; the host sends them to the people in them.
 */
export function SuggestTrades({ code, session, mutate }: Pick<SessionProps, 'code' | 'session' | 'mutate'>) {
  const { config, schedule } = session
  const [options, setOptions] = useState<{ label: string; trades: Trade[]; left: AdjustOption['left'] }[] | null>(null)
  const [picked, setPicked] = useState(0)
  const [busy, setBusy] = useState<'find' | 'send' | null>(null)
  const [error, setError] = useState<string | null>(null)
  if (!config.baseline) return null
  // Trades are found on the roster everyone answers on: the school's with approved (and agreed) trades made.
  const start = withAgreed(workingStudents(session), session.trades ?? [])
  const open = (session.trades ?? []).filter((x) => x.status === 'suggested').length
  return (
    <div className="stack-tight suggest-trades">
      <h3>💡 {t('Suggest trades to everyone')}</h3>
      <p className="muted small">
        {t('Wayneday reads everyone’s keeps, trade-outs, trade-ins and cramming, and finds trades that suit them with as few changes to the school’s roster as possible. Each person then sees their trades and agrees or says no; you approve the agreed ones. Nothing needs to be published: everyone answers on the school’s roster with the approved trades made.')}
      </p>
      <div className="row wrap">
        <button
          type="button"
          className="primary"
          disabled={busy !== null}
          onClick={async () => {
            setBusy('find')
            setError(null)
            try {
              const found = await adjustInBackground(config, session.responses, start, schedule?.pinned, changeableFrom())
              // Net trades from the roster as it stands: each person gives and takes once per chain.
              setOptions(found.map((o) => ({ label: o.label, trades: tradesBetween(start, o.students), left: o.left })))
              setPicked(Math.max(0, found.length - 1))
            } catch (e) {
              setError((e as Error).message)
            } finally {
              setBusy(null)
            }
          }}
        >
          {busy === 'find' ? `⏳ ${t('Looking for the fewest trades…')}` : `💡 ${t('Find trades')}`}
        </button>
        {open > 0 && <span className="small muted">{t('{n} suggestion(s) waiting for answers', { n: open })}</span>}
      </div>
      {options && options.length === 0 && <p className="small muted">{t('No trade helps: the roster already fits everyone’s answers as well as it can.')}</p>}
      {options && options.length > 0 && (
        <>
          <div className="options" role="radiogroup" aria-label={t('Ways to trade')}>
            {options.map((o, i) => (
              <button key={o.label} type="button" role="radio" aria-checked={picked === i} className={`option ${picked === i ? 'on' : ''}`} onClick={() => setPicked(i)}>
                <strong>{t('{n} trade(s)', { n: o.trades.length })}</strong>
                <span className="small">{o.label}</span>
              </button>
            ))}
          </div>
          <ol className="small">
            {tradeLines(config, options[picked].trades).map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ol>
          <button
            type="button"
            className="primary"
            disabled={busy !== null || !options[picked].trades.length}
            onClick={async () => {
              setBusy('send')
              setError(null)
              try {
                await mutate(() => api.suggestTrades(code, options[picked].trades.map((x) => x.moves)))
                setOptions(null)
              } catch (e) {
                setError((e as Error).message)
              } finally {
                setBusy(null)
              }
            }}
          >
            📨 {t('Send these trades to the people in them')}
          </button>
          <p className="muted small">{t('Sending replaces earlier suggestions nobody has answered; trades already agreed stay.')}</p>
        </>
      )}
      {error && <p className="error small">{error}</p>}
    </div>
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
    if ((r.wants ?? []).some((w) => w.date === m.to.date && w.shiftId === m.to.shiftId)) out.push(t('a shift they wanted'))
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
  const order = { agreed: 0, suggested: 1, done: 2, declined: 3, stale: 4 }
  const list = [...all].sort((a, b) => order[a.status] - order[b.status] || b.createdAt - a.createdAt)
  const agreed = list.filter((x) => x.status === 'agreed')
  return (
    <section className="card trades" id="trades">
      <h2>🔁 {me.isHost ? t('Suggested trades') : t('Trades suggested for you')}</h2>
      <p className="muted small">{t('Each trade happens when everyone in it agrees and a host approves it. Say no and it’s dropped; Wayneday can suggest another.')}</p>
      {me.isHost && agreed.length > 1 && (
        <button type="button" className="primary" onClick={async () => { for (const x of agreed) await act(x.id, 'approve') }}>
          ✅ {t('Approve all agreed ({n})', { n: agreed.length })}
        </button>
      )}
      <ul className="trade-list">
        {list.map((tr) => {
          const mine = tr.moves.some((m) => m.memberId === me.memberId)
          const iAgreed = Boolean(me.memberId && tr.agreed.includes(me.memberId))
          const live = tr.status === 'suggested' || tr.status === 'agreed'
          return (
            <li key={tr.id} className={`trade ${tr.status}`}>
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
                  ? t('Waiting for {names}', { names: tr.moves.filter((m) => !tr.agreed.includes(m.memberId)).map((m) => name(m.memberId)).join(', ') })
                  : tr.status === 'agreed'
                    ? t('Everyone agreed — waiting for a host to approve')
                    : tr.status === 'done'
                      ? `✅ ${t('Done — the roster has changed')}`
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
              {live && (
                <div className="row wrap">
                  {mine && !iAgreed && (
                    <button type="button" className="primary" onClick={() => void act(tr.id, 'agree')}>
                      👍 {t('Agree')}
                    </button>
                  )}
                  {mine && iAgreed && tr.status === 'suggested' && (
                    <button type="button" onClick={() => void act(tr.id, 'unagree')}>
                      {t('Take back my agreement')}
                    </button>
                  )}
                  {me.isHost && tr.status === 'agreed' && (
                    <button type="button" className="primary" onClick={() => void act(tr.id, 'approve')}>
                      ✅ {t('Approve')}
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
