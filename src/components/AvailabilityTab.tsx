import { Fragment, useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { api } from '../api.ts'
import { useUnsaved } from '../unsaved.ts'
import { shiftRuns, shiftsForType, shiftsOn } from '../shared/calendar.ts'
import { t, typeName } from '../shared/i18n.ts'
import { dateRange, ordinal, shortDate, weekday } from '../shared/dates.ts'
import { responseFor } from '../shared/solver.ts'
import { CANT, DEFAULT_RESPONSE, marksOn, missingReasons, setMark, type MarkLevel as Mark, type AnswerChange, type AvoidLevel, type HostNote, type MemberResponse } from '../shared/types.ts'
import type { SessionProps } from './props.ts'
import Expandable from './Expandable.tsx'
import { MyPriorities, MySchoolShifts } from './SchoolRoster.tsx'
import { workingStudents } from '../shared/ops.ts'
import { answerConflicts } from '../shared/conflicts.ts'
import { answerChanges, buildAnswersPrompt, importAnswersReply, type AnswersImport } from '../shared/answersAi.ts'
import { tradeLines } from '../shared/adjust.ts'

// 'mark' = can't work / would rather not, at the chosen level (0 = can't at all).
type Tool = 'mark' | 'lock' | 'clear'
type MarkLevel = 0 | AvoidLevel

const AVOID_LABEL = ['', 'Rather not', 'Important', 'Really need it off']
const MARK_LABEL = ['Can’t', ...AVOID_LABEL.slice(1)]

const STATUS = {
  ready: { icon: '✅', label: '{n} ready' },
  filling: { icon: '⏳', label: '{n} filling in' },
  away: { icon: '💤', label: '{n} not logged in yet' },
} as const

export default function AvailabilityTab({ code, session, me, mutate }: SessionProps) {
  const { config } = session
  const [pending, setPending] = useState<Record<string, MemberResponse>>({})
  useUnsaved('answers', Object.keys(pending).length > 0)
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'error'>('idle')
  const [tool, setTool] = useState<Tool>('mark')
  const [editOthers, setEditOthers] = useState(false)
  // Host editing someone else's answers says why; they're sent it as a note.
  const [reason, setReason] = useState('')
  const reasonRef = useRef('')
  useEffect(() => {
    reasonRef.current = editOthers ? reason.trim() : ''
  })
  // Host: whose notes are open in Everyone's answers.
  const [notesFor, setNotesFor] = useState<string | null>(null)
  // Host, premade roster: whose shifts and trades are open to change.
  const [editWho, setEditWho] = useState('')
  const [markLvl, setMarkLvl] = useState<MarkLevel>(0)
  const [notice, setNotice] = useState<string | null>(null)
  const myType = config.members.find((m) => m.id === me.memberId)?.type
  // A member only sees shift slots they can actually work; the host sees all.
  const lockChoices = me.isHost || !myType ? config.shifts : shiftsForType(config, myType)
  const [chosenLockShift, setLockShift] = useState('')
  // Marks for the whole day ('') or one shift slot (students' shifts are the unit, e.g. only the evening).
  const markChoices = config.rosterMode === 'hospital' ? lockChoices : []
  const [chosenMarkShift, setMarkShift] = useState('')
  const markShift = markChoices.some((s) => s.id === chosenMarkShift) ? chosenMarkShift : ''
  const lockShift = lockChoices.some((s) => s.id === chosenLockShift) ? chosenLockShift : (lockChoices[0]?.id ?? '')
  // Undo: each tap/drag or preference change is one step; a step remembers everyone it touched.
  const undoStack = useRef<Map<string, MemberResponse>[]>([])
  const stroke = useRef<Map<string, MemberResponse> | null>(null)
  const [undoCount, setUndoCount] = useState(0)
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({})
  const latest = useRef(pending)
  useEffect(() => {
    latest.current = pending
  })

  const respOf = useCallback(
    (memberId: string) => pending[memberId] ?? responseFor(session.responses, memberId),
    [pending, session.responses],
  )
  const canEdit = (memberId: string) =>
    // A school's roster keeps changing by trades, so answers stay open after it's published.
    (me.memberId === memberId || (me.isHost && editOthers)) && (me.isHost || Boolean(config.baseline) || session.schedule?.status !== 'final')

  function remember(memberId: string) {
    const target = stroke.current ?? new Map<string, MemberResponse>()
    if (!target.has(memberId)) target.set(memberId, respOf(memberId))
    if (!stroke.current) {
      undoStack.current.push(target)
      setUndoCount(undoStack.current.length)
    }
  }

  const update = useCallback(
    (memberId: string, fn: (r: MemberResponse) => MemberResponse) => {
      setPending((p) => ({ ...p, [memberId]: fn(p[memberId] ?? responseFor(session.responses, memberId)) }))
      clearTimeout(timers.current[memberId])
      timers.current[memberId] = setTimeout(async () => {
        const r = latest.current[memberId]
        if (!r) return
        setSaveState('saving')
        try {
          const why = me.isHost && memberId !== me.memberId ? reasonRef.current : ''
          await mutate(() => api.saveResponse(code, memberId, r, why || undefined))
          setPending((p) => {
            if (p[memberId] !== r) return p // edited again meanwhile
            const { [memberId]: _done, ...rest } = p
            return rest
          })
          setSaveState('idle')
        } catch {
          setSaveState('error')
        }
      }, 700)
    },
    [code, mutate, session.responses, me.isHost, me.memberId],
  )

  // ---- painting ----
  const paint = useRef<{ mode: Tool } | null>(null)

  /** What a cell shows: a whole-day ✕, a lock, or the strongest mark (with the shifts it's on when not the whole day). */
  function cellState(r: MemberResponse, date: string) {
    if (r.unavailable.includes(date)) return { kind: 'unavailable' as const, shifts: [] as string[] }
    const lock = r.locks.find((l) => l.date === date)
    if (lock) return { kind: 'lock' as const, shiftId: lock.shiftId }
    const all = marksOn(r, date)
    if (!all.length) return { kind: 'free' as const }
    const top = Math.max(...all.map((x) => x.level))
    // Marked shifts only (a whole-day mark shows no shift names).
    const shifts = all.some((x) => !x.shiftId && x.level === top) ? [] : all.filter((x) => x.level === top).map((x) => x.shiftId!)
    return top === CANT ? { kind: 'unavailable' as const, shifts } : { kind: 'avoid' as const, level: top as AvoidLevel, shifts }
  }
  /** The mark the current tool would set: ✕ (4) or !!! / !! / !. */
  const toolLevel = (): Mark => (markLvl === 0 ? CANT : markLvl)
  /** The mark already there for the chosen scope (the whole day, or the chosen shift). */
  const markHere = (r: MemberResponse, date: string) =>
    markShift ? (marksOn(r, date).find((x) => x.shiftId === markShift)?.level ?? 0) : (marksOn(r, date).find((x) => !x.shiftId)?.level ?? 0)

  /** A host changing someone else's answers must give a reason first. */
  const needsReason = (memberId: string) => me.isHost && memberId !== me.memberId && !reason.trim()
  const reasonFirst = () => setNotice(t('Write why you’re changing their answers first — they’ll see it.'))

  function apply(memberId: string, date: string, mode: Tool) {
    if (!canEdit(memberId)) return
    if (needsReason(memberId)) return reasonFirst()
    const shift = config.shifts.find((s) => s.id === lockShift)
    if (mode === 'lock') {
      const member = config.members.find((m) => m.id === memberId)!
      if (!shift || !shiftRuns(config, shift, date)) return setNotice(t('{shift} doesn’t run on {date}.', { shift: shift?.name ?? t('That shift'), date: shortDate(date) }))
      if (!shiftsForType(config, member.type).some((s) => s.id === shift.id)) {
        return setNotice(t('{name} can’t be locked into {shift} — it has no places for them.', { name: member.name, shift: shift.name }))
      }
    }
    setNotice(null)
    remember(memberId)
    const others = shiftsOn(config, date).map((s) => s.id)
    update(memberId, (r) => {
      // One shift: only that shift's mark (and a lock on it) changes; the whole day: everything that day.
      if (markShift && mode !== 'lock') {
        const next = setMark(r, date, markShift, mode === 'mark' ? toolLevel() : 0, others)
        return mode === 'clear' ? { ...next, locks: r.locks.filter((l) => !(l.date === date && l.shiftId === markShift)) } : next
      }
      const next = setMark(r, date, undefined, mode === 'mark' ? toolLevel() : 0)
      const locks = r.locks.filter((l) => l.date !== date)
      if (mode === 'lock') locks.push({ date, shiftId: lockShift })
      return { ...next, locks }
    })
  }

  function cellAt(x: number, y: number) {
    const td = document.elementFromPoint(x, y)?.closest<HTMLElement>('td[data-date]')
    return td ? { date: td.dataset.date!, memberId: td.dataset.member! } : null
  }

  function onDown(e: ReactPointerEvent) {
    const c = cellAt(e.clientX, e.clientY)
    if (!c || !canEdit(c.memberId)) return
    const st = cellState(respOf(c.memberId), c.date)
    // Pressing on a cell that already has this state erases instead.
    const same = (tool === 'mark' && markHere(respOf(c.memberId), c.date) === toolLevel()) || (tool === 'lock' && st.kind === 'lock' && st.shiftId === lockShift)
    const mode: Tool = same ? 'clear' : tool
    paint.current = { mode }
    stroke.current = new Map()
    apply(c.memberId, c.date, mode)
    e.preventDefault()
  }
  function onMove(e: ReactPointerEvent) {
    if (!paint.current || e.pointerType === 'touch') return
    const c = cellAt(e.clientX, e.clientY)
    if (c) {
      const st = cellState(respOf(c.memberId), c.date)
      const want = paint.current.mode
      const already =
        (want === 'clear' && (markShift ? markHere(respOf(c.memberId), c.date) === 0 : st.kind === 'free')) ||
        (want === 'lock' && st.kind === 'lock' && st.shiftId === lockShift) ||
        (want === 'mark' && markHere(respOf(c.memberId), c.date) === toolLevel())
      if (!already) apply(c.memberId, c.date, want)
    }
  }
  useEffect(() => {
    const up = () => {
      paint.current = null
      if (stroke.current?.size) {
        undoStack.current.push(stroke.current)
        setUndoCount(undoStack.current.length)
      }
      stroke.current = null
    }
    addEventListener('pointerup', up)
    return () => removeEventListener('pointerup', up)
  }, [])

  const days = dateRange(config.startDate, config.endDate)
  // In hospital mode residents/staff come from the hospital's roster; only students answer here.
  const hospital = config.rosterMode === 'hospital'
  const answering = config.members.filter((m) => !hospital || m.type === 'student')
  // Ready, logged in and still filling in, or not logged in yet (an answer the host filled in counts as filling in).
  const statusOf = (id: string): keyof typeof STATUS =>
    respOf(id).ready ? 'ready' : session.claimed.includes(id) || session.responses[id] ? 'filling' : 'away'
  const statusIcon = (id: string) => {
    const status = statusOf(id)
    const title =
      status === 'ready'
        ? t('Ready since {time}', { time: new Date(respOf(id).ready!).toLocaleString() })
        : status === 'filling'
          ? t('Logged in, not ready yet')
          : t('Hasn’t logged in yet')
    return <span title={title}>{STATUS[status].icon} </span>
  }
  const members = [...answering].sort((a, b) => Number(b.id === me.memberId) - Number(a.id === me.memberId))
  const iAnswer = Boolean(me.memberId && answering.some((m) => m.id === me.memberId))
  const mine = me.memberId && iAnswer ? respOf(me.memberId) : null
  const holidays = new Set(config.holidays)
  // Students' shifts are the unit, not days: two on the same day (08–16 then 16–24) can be fine. Residents and staff
  // that Wayneday schedules work one shift a day.
  const minGapAllowed = hospital ? 0 : 1
  const gapText = (n: number) =>
    n === 0
      ? t('Two shifts on the same day are OK, back to back (e.g. 08–16 then 16–24).')
      : n === 1
        ? t('Consecutive days are OK.')
        : t('e.g. a shift on the 1st means the next is on the {day} at the earliest.', { day: ordinal(n + 1) })
  // A short label for a shift in a cell: its name when short, else its start time (e.g. 16:00).
  const shiftShort = (id: string) => {
    const s = config.shifts.find((x) => x.id === id)
    return !s ? '?' : s.name.length <= 6 ? s.name : s.start
  }

  function undo() {
    const step = undoStack.current.pop()
    setUndoCount(undoStack.current.length)
    if (!step) return
    for (const [memberId, before] of step) update(memberId, () => before)
  }
  const hostEditing = (memberId: string) => me.isHost && editOthers && memberId !== me.memberId
  /** Host changing someone else's pattern or interval in Everyone's answers. */
  const editAnswer = (memberId: string, fn: (r: MemberResponse) => MemberResponse) => {
    if (needsReason(memberId)) return reasonFirst()
    remember(memberId)
    update(memberId, fn)
  }
  const setPref = (fn: (r: MemberResponse) => MemberResponse) => {
    remember(me.memberId!)
    update(me.memberId!, fn)
  }

  // Latest host change to my answers that I haven't acknowledged.
  const ackKey = `wayneday:ack:${code}:${me.memberId}`
  const [ack, setAck] = useState(() => {
    try {
      return Number(localStorage.getItem(ackKey) ?? 0)
    } catch {
      return 0
    }
  })
  const acknowledge = (at: number) => {
    setAck(at)
    try {
      localStorage.setItem(ackKey, String(at))
    } catch {
      // per-tab only
    }
  }
  const hostChange = me.memberId
    ? [...session.changes].reverse().find((c) => c.memberId === me.memberId && c.at > ack && !me.isHost && !c.reason)
    : undefined
  const nameOf = (id: string) => config.members.find((m) => m.id === id)?.name ?? '?'

  if (config.members.length === 0) {
    return <p className="muted">{t("The host hasn't added anyone yet.")}</p>;
  }
  if (members.length === 0) {
    return (
      <p className="muted">{t(
        "No students yet. Residents and staff come from the hospital roster, so only students fill in this page."
      )}</p>
    );
  }

  return (
    <div className="stack">
      {hostChange && (
        <div className="alert warn" role="status">
          <strong>{t("The host changed your answers")}</strong> ({new Date(hostChange.at).toLocaleString()}): {hostChange.summary}.
          <div className="row wrap">
            <button
              onClick={() => {
                update(me.memberId!, () => hostChange.before ?? DEFAULT_RESPONSE)
                acknowledge(hostChange.at)
              }}
            >{t("Restore my previous answers")}</button>
            <button className="link" onClick={() => acknowledge(hostChange.at)}>{t("Keep the change")}</button>
          </div>
        </div>
      )}
      {hospital && me.memberId && !iAnswer && (
        <p className="muted small">{t(
          "Your shifts come from the hospital roster, so there’s nothing for you to fill in here. Students’ answers are below."
        )}</p>
      )}
      <section className="card">
        <div className="row wrap between">
          <h2>{t("🗓️ Availability")}</h2>
          {(me.isHost || iAnswer) && <span className={`small ${saveState === 'error' ? 'error' : 'muted'}`}>
            {saveState === 'saving' || Object.keys(pending).length ? t('Saving…') : saveState === 'error' ? t('Couldn’t save — retrying on next change') : `✓ ${t('Saved')}`}
          </span>}
        </div>
        <p className="muted small">
          {iAnswer
            ? `${t('Edit your own column; everyone’s answers are visible.')} ${t('Pick a tool, then tap or drag over cells.')}`
            : me.isHost
              ? `${t('Everyone’s answers are visible.')} ${t('Pick a tool, then tap or drag over cells.')}`
              : me.memberId
                ? t('Everyone’s answers are visible.')
                : t('Log in above to fill in your column.')}
        </p>
        {(me.isHost || iAnswer) && (<>
        <ul className="howto small">
          <li>
            {t('🚫 Can’t / avoid — ✕ means you can’t work that day; !!! / !! / ! mean you’d rather not (Wayneday tries hardest for !!!).')}
            {markChoices.length > 1 ? ` ${t('Pick “only …” to mark one shift instead of the whole day (e.g. only the evening).')}` : ''}
          </li>
          <li>
            {t('🔒 Lock in — you must work that day, on the shift slot you pick.')}
            {lockChoices.length > 1 ? ` (${lockChoices.map((s) => s.name).join(' / ')})` : ''}
          </li>
        </ul>
        {me.isHost && (
          <label className="check host-toggle">
            <input type="checkbox" checked={editOthers} onChange={(e) => setEditOthers(e.target.checked)} /> {t("Let me edit other people’s columns")} <span className="muted small">{t('(they’ll get a message with your reason)')}</span>
          </label>
        )}
        {me.isHost && editOthers && (
          <label className="host-reason">
            {t('Why are you changing their answers? (they’ll see this)')}
            <input
              value={reason}
              maxLength={500}
              onChange={(e) => {
                setReason(e.target.value)
                setNotice(null)
              }}
              placeholder={t('e.g. Too many people asked for the 14th off — I had to give you that night')}
              className={reason.trim() ? '' : 'needs'}
            />
          </label>
        )}
        <div className="row wrap toolbar">
          <div className="segmented" role="radiogroup" aria-label={t("Tool")}>
            <button role="radio" aria-checked={tool === 'mark'} className={tool === 'mark' ? 'on' : ''} onClick={() => setTool('mark')}>{t("🚫 Can’t / avoid")}</button>
            <button role="radio" aria-checked={tool === 'lock'} className={tool === 'lock' ? 'on' : ''} onClick={() => setTool('lock')}>{t("🔒 Lock in")}</button>
            <button role="radio" aria-checked={tool === 'clear'} className={tool === 'clear' ? 'on' : ''} onClick={() => setTool('clear')}>{t("🧽 Clear")}</button>
          </div>
          <button onClick={undo} disabled={undoCount === 0} title={t("Undo your last change")}>{t("↶ Undo")}</button>
          {tool === 'mark' && (
            <div className="segmented levels" role="radiogroup" aria-label={t("How much it matters")}>
              {([0, 3, 2, 1] as const).map((l) => (
                <button key={l} role="radio" aria-checked={markLvl === l} className={`${markLvl === l ? 'on' : ''} lvl-${l}`} onClick={() => setMarkLvl(l)}>
                  {l === 0 ? '✕' : '!'.repeat(l)} {t(MARK_LABEL[l])}
                </button>
              ))}
            </div>
          )}
          {tool !== 'lock' && markChoices.length > 1 && (
            <label className="inline">
              {t('on')}{' '}
              <select aria-label={t('Which shift')} value={markShift} onChange={(e) => setMarkShift(e.target.value)}>
                <option value="">{t('the whole day')}</option>
                {markChoices.map((s) => (
                  <option key={s.id} value={s.id}>
                    {t('only {shift}', { shift: s.name })}
                  </option>
                ))}
              </select>
            </label>
          )}
          {tool === 'lock' && lockChoices.length > 1 && (
            <label className="inline">{t("into")} <select value={lockShift} onChange={(e) => setLockShift(e.target.value)}>
                {lockChoices.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        </>)}
        {notice && <p className="small warn-text">{notice}</p>}
        <Expandable title={t("🗓️ Availability")}>
        <div className="scroll-x grid-wrap">
          <table className="grid" onPointerDown={onDown} onPointerMove={onMove}>
            <thead>
              <tr>
                <th className="sticky">{t("Date")}</th>
                {members.map((m) => (
                  <th key={m.id} className={m.id === me.memberId ? 'me' : ''}>
                    <div className="colname">
                      {statusIcon(m.id)}
                      {m.name}
                    </div>
                    <div className="muted tiny">
                      {typeName(m.type)}
                      {session.responses[m.id]?.editedByHost ? t(" · host edited") : ''}
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {days.map((date) => {
                const wd = weekday(date)
                const off = shiftsOn(config, date).length === 0
                const weekend = wd === 0 || wd === 6 || holidays.has(date)
                return (
                  <tr key={date} className={weekend ? 'weekend' : ''}>
                    <th className="sticky nowrap">
                      {shortDate(date)}
                      {holidays.has(date) && <span className="tiny"> ★</span>}
                    </th>
                    {members.map((m) => {
                      const r = respOf(m.id)
                      const st = cellState(r, date)
                      const editable = canEdit(m.id)
                      const why = r.reasons?.[date]?.trim()
                      const needsWhy = m.id === me.memberId && !why && (st.kind === 'unavailable' || (st.kind === 'avoid' && st.level >= 2))
                      return (
                        <td
                          key={m.id}
                          data-date={date}
                          data-member={m.id}
                          className={`cell ${st.kind} ${st.kind === 'avoid' ? `avoid-${st.level}` : ''} ${editable ? 'editable' : ''} ${off ? 'off' : ''} ${m.id === me.memberId ? 'me' : ''} ${needsWhy ? 'no-reason' : ''}`}
                          title={`${m.name} · ${date}${
                            st.kind === 'lock'
                              ? ` · ${t('locked to {shift}', { shift: config.shifts.find((s) => s.id === st.shiftId)?.name ?? '' })}`
                              : st.kind === 'unavailable' || st.kind === 'avoid'
                                ? ` · ${marksOn(r, date)
                                    .map((x) => `${x.level === CANT ? t('Unavailable') : t(AVOID_LABEL[x.level as AvoidLevel])}${x.shiftId ? ` (${config.shifts.find((s) => s.id === x.shiftId)?.name ?? ''})` : ''}`)
                                    .join(', ')}`
                                : ''
                          }${why ? ` · ${why}` : needsWhy ? ` · ${t('Why? (required)')}` : ''}`}
                        >
                          {st.kind === 'unavailable'
                            ? `✕${st.shifts.length ? ` ${st.shifts.map(shiftShort).join(' ')}` : ''}`
                            : st.kind === 'lock'
                              ? `🔒${config.shifts.length > 1 ? shiftShort(st.shiftId) : ''}`
                              : st.kind === 'avoid'
                                ? `${'!'.repeat(st.level)}${st.shifts.length ? ` ${st.shifts.map(shiftShort).join(' ')}` : ''}`
                                : ''}
                        </td>
                      )
                    })}
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
        </Expandable>
      </section>
      {mine && me.memberId && (
        <ReasonsCard
          r={mine}
          editable={canEdit(me.memberId)}
          set={(date, text) => update(me.memberId!, (r) => ({ ...r, reasons: { ...r.reasons, [date]: text } }))}
        />
      )}
      {/* With a premade roster, grouped or spread out is chosen on "My shifts and trades". */}
      {mine && me.memberId && !config.baseline && (
        <section className="card">
          <h2>🙋 {t('My preferences')}</h2>
          <div className="row wrap">
            <div className="segmented" role="radiogroup" aria-label={t("Shift pattern")}>
              {(
                [
                  ['distributed', 'Spread out', 'Shifts evenly spaced across the period'],
                  ['dense', 'Grouped', 'Shifts close together, at your minimum interval'],
                ] as const
              ).map(([v, label, hint]) => (
                <button
                  key={v}
                  role="radio"
                  aria-checked={mine.preference === v}
                  className={mine.preference === v ? 'on' : ''}
                  title={t(hint)}
                  disabled={!canEdit(me.memberId!)}
                  onClick={() => setPref((r) => ({ ...r, preference: v }))}
                >
                  {v === 'distributed' ? '🌤️' : '📦'} {t(label)}
                </button>
              ))}
            </div>
            <label className="inline">{t("At least")} <input
                type="number"
                min={minGapAllowed}
                max={60}
                value={mine.minInterval}
                disabled={!canEdit(me.memberId)}
                onChange={(e) => setPref((r) => ({ ...r, minInterval: Math.max(minGapAllowed, Math.floor(Number(e.target.value)) || 0) }))}
              /> {t("days between shifts")}</label>
          </div>
          <p className="muted small">
            {gapText(mine.minInterval)}{' '}
            {t('Spread-out preferences are given priority; grouped shifts are packed as close as your interval allows.')}
          </p>
        </section>
      )}
      {mine && me.memberId && config.baseline && (
        <MySchoolShifts config={config} memberId={me.memberId} current={workingStudents(session)} r={mine} editable={canEdit(me.memberId)} set={setPref} />
      )}
      {me.isHost && config.baseline && (
        <HostAnswersCard
          code={code}
          mutate={mutate}
          session={session}
          respOf={respOf}
          who={editWho}
          setWho={setEditWho}
          editOthers={editOthers}
          canEdit={canEdit}
          edit={editAnswer}
        />
      )}
      {mine && me.memberId && myType === 'student' && <MyPriorities config={config} r={mine} editable={canEdit(me.memberId)} set={setPref} />}
      {mine && me.memberId && (
        <section className="card">
          <h2>💬 {t('Anything else?')}</h2>
          <label>
            <span className="muted small">{t('Needs or concerns the options above don’t cover. Only you and the hosts see it; the hosts see it beside your trades, and the AI hand-off includes it.')}</span>
            <textarea
              rows={3}
              maxLength={1000}
              value={mine.note}
              disabled={!canEdit(me.memberId)}
              placeholder={t('e.g. I’d like 24/12 evening off to travel home; I’m happy to do two shifts in a row on weekends; please not with the same group every time')}
              onChange={(e) => update(me.memberId!, (r) => ({ ...r, note: e.target.value }))}
            />
          </label>
        </section>
      )}
      {mine && me.memberId && (
        <section className={`card ready-card ${mine.ready ? 'is-ready' : ''}`}>
          {mine.ready ? (
            <>
              <h2>✅ {t('You’re ready!')}</h2>
              <p className="muted small">
                {t('The host can see you’ve finished ({time}). You can still change your answers until the roster is made.', {
                  time: new Date(mine.ready).toLocaleString(),
                })}
              </p>
              <button type="button" className="link" disabled={!canEdit(me.memberId)} onClick={() => setPref((r) => ({ ...r, ready: undefined }))}>
                {t('Not ready yet — I’m still filling in')}
              </button>
            </>
          ) : (
            <>
              <h2>🏁 {t('Finished?')}</h2>
              <p className="muted small">{t('Mark the days you can’t do or would rather avoid above, then press this so the host knows you’re done.')}</p>
              <button
                type="button"
                className="primary big"
                disabled={!canEdit(me.memberId) || missingReasons(mine).length > 0}
                onClick={() => setPref((r) => ({ ...r, ready: Date.now() }))}
              >
                ✅ {t('I’m ready!')}
              </button>
              {missingReasons(mine).length > 0 && (
                <p className="small warn-text">
                  {t('First write why for {n} day(s) in “Why these days?” above.', { n: missingReasons(mine).length })}{' '}
                  <a href="#reasons">{t('Go there')}</a>
                </p>
              )}
            </>
          )}
        </section>
      )}
      <section className="card">
        <div className="row wrap between">
          <h2>👥 {t('Everyone’s answers')}</h2>
          <span className="small status-legend">
            {(['ready', 'filling', 'away'] as const).map((k) => (
              <span key={k}>
                {STATUS[k].icon} {t(STATUS[k].label, { n: answering.filter((m) => statusOf(m.id) === k).length })}
              </span>
            ))}
          </span>
        </div>
        {me.isHost && editOthers && !reason.trim() && <p className="small warn-text">{t('To change someone’s pattern or interval here, write your reason above the calendar first.')}</p>}
        <div className="scroll-x table-wrap first-sticky">
          <table className="mini">
            <thead>
              <tr>
                <th>{t("Name")}</th>
                <th>{t("Pattern")}</th>
                <th>{t("Min interval")}</th>
                <th>{t("Unavailable")}</th>
                <th>{t("Avoid")}</th>
                <th>{t("Locked")}</th>
                <th>{t("Note")}</th>
                <th>{t("Why")}</th>
                <th>{t("Updated")}</th>
                {me.isHost && <th>{t('Notes')}</th>}
              </tr>
            </thead>
            <tbody>
              {answering.map((m) => {
                const answered = Boolean(session.responses[m.id])
                const r = respOf(m.id)
                const notes = session.notes.filter((n) => n.memberId === m.id)
                return (
                  <Fragment key={m.id}>
                  <tr className={m.id === me.memberId ? 'me' : ''}>
                    <td className="nowrap">
                      {statusIcon(m.id)}
                      {m.name} <span className="muted tiny">{typeName(m.type)}</span>
                    </td>
                    {answered || pending[m.id] || hostEditing(m.id) ? (
                      <>
                        {hostEditing(m.id) ? (
                          <>
                            <td>
                              <select
                                aria-label={t('Shift pattern')}
                                value={r.preference}
                                onChange={(e) => editAnswer(m.id, (x) => ({ ...x, preference: e.target.value as MemberResponse['preference'] }))}
                              >
                                <option value="distributed">{t('Spread out')}</option>
                                <option value="dense">{t('Grouped')}</option>
                              </select>
                            </td>
                            <td>
                              <input
                                type="number"
                                min={minGapAllowed}
                                max={60}
                                aria-label={t('Min interval')}
                                value={r.minInterval}
                                onChange={(e) => editAnswer(m.id, (x) => ({ ...x, minInterval: Math.max(minGapAllowed, Math.floor(Number(e.target.value)) || 0) }))}
                              />
                            </td>
                          </>
                        ) : (
                          <>
                            <td>{r.preference === 'distributed' ? t("Spread out") : t("Grouped")}</td>
                            <td>{t("{n} d", { n: r.minInterval })}</td>
                          </>
                        )}
                        <td>{r.unavailable.length + (r.blocked?.length ?? 0)}</td>
                        <td>{r.avoid?.length ?? 0}</td>
                        <td>{r.locks.length}</td>
                        <td className="note">{r.note}</td>
                        <td className="note small">
                          <Reasons r={r} />
                          {(me.isHost || m.id === me.memberId) && missingReasons(r).length > 0 && (
                            <span className="warn-text"> ⚠️ {t('{n} without a reason', { n: missingReasons(r).length })}</span>
                          )}
                        </td>
                        <td className="muted small nowrap">{r.updatedAt ? new Date(r.updatedAt).toLocaleString() : t("now")}</td>
                      </>
                    ) : (
                      <td colSpan={8} className="muted small">{t("No answer yet — defaults: spread out,")} {r.minInterval}{t("-day interval")}</td>
                    )}
                    {me.isHost && (
                      <td>
                        <button
                          type="button"
                          className="link nowrap"
                          aria-expanded={notesFor === m.id}
                          title={t('Leave {name} a note — only they and the hosts can see it', { name: m.name })}
                          onClick={() => setNotesFor(notesFor === m.id ? null : m.id)}
                        >
                          💬 {notes.length || ''}
                          {notes.some((n) => !n.readAt) && <span className="muted small"> {t('({n} unseen)', { n: notes.filter((n) => !n.readAt).length })}</span>}
                        </button>
                      </td>
                    )}
                  </tr>
                  {me.isHost && notesFor === m.id && (
                    <tr className="notes-row">
                      <td colSpan={11}>
                        <HostNotes
                          name={m.name}
                          notes={notes}
                          send={(text) => mutate(() => api.addNote(code, m.id, text))}
                          remove={(id) => void mutate(() => api.removeNote(code, id))}
                        />
                      </td>
                    </tr>
                  )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
        {session.changes.length > 0 && <ChangeLog changes={session.changes} nameOf={nameOf} canRevert={me.isHost} revert={(c) => update(c.memberId, () => c.before ?? DEFAULT_RESPONSE)} />}
      </section>
    </div>
  );
}

/** Every marked day with its strongest mark (a day or any shift that day), in date order: one reason per day. */
function marks(r: MemberResponse) {
  const dates = [...new Set([...r.unavailable, ...(r.blocked ?? []).map((b) => b.date), ...(r.avoid ?? []).map((a) => a.date)])].sort()
  return dates.map((date) => {
    const top = Math.max(...marksOn(r, date).map((x) => x.level))
    return { date, mark: top === CANT ? '✕' : '!'.repeat(top), required: top >= 2 }
  })
}

/** The reasons someone gave (only they and the hosts get them), e.g. "12 Nov ✕ exam". */
function Reasons({ r }: { r: MemberResponse }) {
  const given = marks(r).filter((x) => r.reasons?.[x.date]?.trim())
  return given.map((x, i) => (
    <span key={x.date}>
      {i > 0 && ' · '}
      {shortDate(x.date)} <b>{x.mark}</b> {r.reasons![x.date]}
    </span>
  ))
}

/** A member writes why for each day they marked: required for ✕, !!! and !!, optional for !. */
function ReasonsCard({ r, editable, set }: { r: MemberResponse; editable: boolean; set: (date: string, text: string) => void }) {
  const list = marks(r)
  if (!list.length) return null
  const missing = missingReasons(r).length
  return (
    <section className="card reasons" id="reasons">
      <h2>
        📝 {t('Why these days?')} {missing > 0 && <span className="badge warn">{t('{n} to fill in', { n: missing })}</span>}
      </h2>
      <p className="muted small">{t('Write a short reason for each ✕, !!! and !! day. Only you and the hosts see it. For ! it’s optional.')}</p>
      <ul className="reason-list">
        {list.map((x) => (
          <li key={x.date} className={x.required && !r.reasons?.[x.date]?.trim() ? 'missing' : ''}>
            <span className="nowrap">
              <b className="reason-mark">{x.mark}</b> {shortDate(x.date)}
            </span>
            <input
              value={r.reasons?.[x.date] ?? ''}
              maxLength={300}
              disabled={!editable}
              placeholder={x.required ? t('Why? (required)') : t('Why? (optional)')}
              aria-label={t('Why {date}', { date: shortDate(x.date) })}
              onChange={(e) => set(x.date, e.target.value)}
            />
          </li>
        ))}
      </ul>
    </section>
  )
}

/** A host's notes to one member: what was sent and whether they've seen it, and a box for a new one. */
function HostNotes({ name, notes, send, remove }: { name: string; notes: HostNote[]; send: (text: string) => Promise<unknown>; remove: (id: string) => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <div className="host-notes stack-tight">
      {notes.map((n) => (
        <div key={n.id} className="host-note small">
          <span className="note-text">{n.text}</span>{' '}
          <span className="muted">
            · {new Date(n.at).toLocaleString()} · {n.readAt ? t('✓ seen') : t('not seen yet')}
          </span>{' '}
          <button type="button" className="x" aria-label={t('Delete')} onClick={() => remove(n.id)}>
            ×
          </button>
        </div>
      ))}
      <div className="row wrap align-end">
        <label className="grow small">
          {t('Note to {name} (only they and the hosts see it)', { name })}
          <textarea rows={2} value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} placeholder={t('e.g. Please mark your exam dates too')} />
        </label>
        <button
          type="button"
          className="primary"
          disabled={!text.trim() || busy}
          onClick={async () => {
            setBusy(true)
            try {
              await send(text)
              setText('')
            } finally {
              setBusy(false)
            }
          }}
        >
          {t('Send')}
        </button>
      </div>
    </div>
  )
}

function ChangeLog({
  changes,
  nameOf,
  canRevert,
  revert,
}: {
  changes: AnswerChange[]
  nameOf: (id: string) => string
  canRevert: boolean
  revert: (c: AnswerChange) => void
}) {
  return (
    <details className="history">
      <summary className="small">{t("Host edits to people’s answers (")}{changes.length})</summary>
      <ul>
        {[...changes].reverse().slice(0, 30).map((c) => (
          <li key={c.id} className="small">
            <span className="muted">{new Date(c.at).toLocaleString()}</span> · {nameOf(c.memberId)}: {c.summary}
            {c.reason && <span className="muted"> — “{c.reason}”</span>}{' '}
            {canRevert && (
              <button className="link" onClick={() => revert(c)}>{t("revert")}</button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * Hosts, premade roster: answers that contradict each other beside each person's note, and anyone's shifts and trades
 * to change by hand (keeps, trade-outs, trade-ins, grouped or spread out); they get a message with the reason.
 */
function HostAnswersCard({
  code,
  mutate,
  session,
  respOf,
  who,
  setWho,
  editOthers,
  canEdit,
  edit,
}: Pick<SessionProps, 'code' | 'mutate'> & {
  session: SessionProps['session']
  respOf: (memberId: string) => MemberResponse
  who: string
  setWho: (id: string) => void
  editOthers: boolean
  canEdit: (memberId: string) => boolean
  edit: (memberId: string, fn: (r: MemberResponse) => MemberResponse) => void
}) {
  const { config } = session
  const current = workingStudents(session)
  const studs = config.members.filter((m) => m.type === 'student')
  const conflicts = answerConflicts(config, session.responses, current)
  const people = studs.filter((m) => conflicts.some((c) => c.memberId === m.id) || session.responses[m.id]?.note?.trim())
  const picked = studs.find((m) => m.id === who)
  const pick = (id: string) => {
    setWho(id)
    setTimeout(() => document.getElementById('host-edit-shifts')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 50)
  }
  return (
    <section className="card" id="host-edit">
      <h2>✏️ {t('Check and change someone’s answers')}</h2>
      <p className="muted small">
        {t('Answers that don’t fit together, beside each person’s note. Pick someone to change their keeps, trade-outs, trade-ins and grouping by hand; they get a message with your reason.')}
      </p>
      {people.length === 0 ? (
        <p className="small muted">{t('No answers contradict each other, and nobody wrote a note.')}</p>
      ) : (
        <ul className="small host-check">
          {people.map((m) => (
            <li key={m.id}>
              <button type="button" className="link" onClick={() => pick(m.id)}>
                <strong>{m.name}</strong>
              </button>
              {conflicts
                .filter((c) => c.memberId === m.id)
                .map((c) => (
                  <div key={c.text}>⚠️ {c.text}</div>
                ))}
              {session.responses[m.id]?.note?.trim() && <div className="muted pre-line">💬 {session.responses[m.id]!.note}</div>}
            </li>
          ))}
        </ul>
      )}
      <AnswersFromNotes code={code} mutate={mutate} session={session} />
      <label className="inline">
        {t('Change the answers of')}{' '}
        <select value={who} onChange={(e) => setWho(e.target.value)}>
          <option value="">—</option>
          {studs.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      {picked && !editOthers && <p className="small warn-text">{t('Tick “Let me edit other people’s columns” above the calendar and write why first.')}</p>}
      {picked && (
        <div id="host-edit-shifts">
          <MySchoolShifts
            config={config}
            memberId={picked.id}
            title={t('{name}’s shifts and trades', { name: picked.name })}
            current={current}
            r={respOf(picked.id)}
            editable={canEdit(picked.id)}
            set={(fn) => edit(picked.id, fn)}
          />
        </div>
      )}
    </section>
  )
}

/**
 * Hosts: an AI reads everyone's notes and fixes the answers that don't match them, and lists trades made in person.
 * Copy the prompt, paste the reply, check each change, then apply: each person gets the AI's reason as a message.
 */
function AnswersFromNotes({ code, mutate, session }: Pick<SessionProps, 'code' | 'mutate'> & { session: SessionProps['session'] }) {
  const { config } = session
  const [reply, setReply] = useState('')
  const [read, setRead] = useState<AnswersImport | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const current = workingStudents(session)
  const prompt = buildAnswersPrompt(config, session.responses, current)
  const held = (id: string) => new Set(current.filter((x) => x.memberId === id).map((x) => `${x.date}|${x.shiftId}`))
  return (
    <details className="ai">
      <summary>🤖 {t('Fix answers from the notes with an AI')}</summary>
      <p className="small muted">
        {t('Copy the prompt into Claude, ChatGPT or Gemini: it has everyone’s answers and notes (keep it private). Paste the reply, check each change, then apply. Each person gets the reason as a message; trades made in person are recorded as done.')}
      </p>
      <button
        type="button"
        onClick={() =>
          void navigator.clipboard
            ?.writeText(prompt)
            .then(() => setMsg(t('Prompt copied.')))
            .catch(() => setMsg(t('Select the text below and copy it.')))
        }
      >
        {t('🤖 Copy AI prompt')}
      </button>{' '}
      <span className="muted small">{msg}</span>
      <label>
        {t('Paste the AI’s reply')}
        <textarea rows={4} value={reply} onChange={(e) => setReply(e.target.value)} />
      </label>
      <button
        type="button"
        disabled={!reply.trim()}
        onClick={() => {
          const r = importAnswersReply(reply, config, session.responses, current)
          if (!r.ok) {
            setMsg(r.error)
            setRead(null)
          } else {
            setRead(r.result)
            setMsg(null)
          }
        }}
      >
        📥 {t('Read the reply')}
      </button>
      {read && (
        <div className="stack-tight">
          <ul className="small host-check">
            {read.people.map((p) => (
              <li key={p.memberId}>
                <strong>{p.name}</strong> <span className="muted">— {p.why}</span>
                {answerChanges(config, p.before, p.after, held(p.memberId)).map((line) => (
                  <div key={line} className="mono tiny">
                    {line}
                  </div>
                ))}
              </li>
            ))}
          </ul>
          {read.trades.length > 0 && (
            <>
              <p className="small">
                <strong>🤝 {t('Trades made in person ({n})', { n: read.trades.length })}</strong>
              </p>
              <ul className="small">
                {tradeLines(config, read.trades.map((moves) => ({ moves }))).map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </>
          )}
          {read.skipped.length > 0 && <p className="small warn-text">{t('Skipped: {list}', { list: read.skipped.join('; ') })}</p>}
          <button
            type="button"
            className="primary"
            disabled={busy || (!read.people.length && !read.trades.length)}
            onClick={async () => {
              setBusy(true)
              try {
                for (const p of read.people) await mutate(() => api.saveResponse(code, p.memberId, p.after, p.why || undefined))
                for (const moves of read.trades) await mutate(() => api.recordTrade(code, moves))
                setMsg(t('Applied: {a} people’s answers, {b} trades made in person.', { a: read.people.length, b: read.trades.length }))
                setRead(null)
                setReply('')
              } catch (e) {
                setMsg((e as Error).message)
              } finally {
                setBusy(false)
              }
            }}
          >
            ✅ {t('Apply all')}
          </button>
        </div>
      )}
    </details>
  )
}
