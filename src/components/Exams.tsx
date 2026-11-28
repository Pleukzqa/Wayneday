// Setup: exams every student sits — no shifts during them, extra points for shifts just before or after.
import { examClash, examNear, fmtPoints, shiftRuns, shiftTimes } from '../shared/calendar.ts'
import { dateRange, shortDate } from '../shared/dates.ts'
import { t } from '../shared/i18n.ts'
import { DEFAULT_POINTS, type Exam, type SessionConfig } from '../shared/types.ts'
import { uid } from './props.ts'

type Edit = (fn: (c: SessionConfig) => SessionConfig) => void

export function ExamsCard({ draft, edit, ro }: { draft: SessionConfig; edit: Edit; ro: boolean }) {
  const exams = draft.exams ?? []
  const set = (id: string, patch: Partial<Exam>) => edit((c) => ({ ...c, exams: (c.exams ?? []).map((e) => (e.id === id ? { ...e, ...patch } : e)) }))
  const pointsOn = Boolean(draft.students.points?.on)
  const slots = draft.shifts.filter((s) => s.requirements.length > 0)
  // Every shift an exam touches: no students (clashes), or its extra points.
  const touched = dateRange(draft.startDate, draft.endDate).flatMap((date) =>
    slots
      .filter((s) => shiftRuns(draft, s, date))
      .map((s) => ({ date, shift: s, clash: examClash(draft, s.id, date), near: examNear(draft, s.id, date) }))
      .filter((x) => x.clash || x.near),
  )
  return (
    <section className="card">
      <h2 id="sec-exams">📝 {t('Exams')}</h2>
      <p className="muted small">
        {t('Exams every student sits. A student on a shift that overlaps an exam sits the exam and comes to the shift after it; shifts just before, during or after an exam count extra points, more for a harder exam. An exam may fall after the last day of the roster.')}
      </p>
      {exams.length > 0 && (
        <table className="mini exams">
          <thead>
            <tr>
              <th>{t('Exam')}</th>
              <th>{t('Date')}</th>
              <th>{t('From')}</th>
              <th>{t('To')}</th>
              <th title={t('1 = easy, 5 = hardest: the extra points for the shift right before it')}>{t('Difficulty')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {exams.map((e) => (
              <tr key={e.id}>
                <td>
                  <input aria-label={t('Exam')} value={e.name} disabled={ro} onChange={(x) => set(e.id, { name: x.target.value })} />
                </td>
                <td>
                  <input type="date" aria-label={t('Date')} value={e.date} disabled={ro} onChange={(x) => x.target.value && set(e.id, { date: x.target.value })} />
                </td>
                <td>
                  <input type="time" aria-label={t('From')} value={e.start} disabled={ro} onChange={(x) => x.target.value && set(e.id, { start: x.target.value })} />
                </td>
                <td>
                  <input type="time" aria-label={t('To')} value={e.end} disabled={ro} onChange={(x) => x.target.value && set(e.id, { end: x.target.value })} />
                </td>
                <td>
                  <input
                    type="number"
                    min={0}
                    max={20}
                    step={0.5}
                    aria-label={t('Difficulty')}
                    value={e.weight}
                    disabled={ro}
                    onChange={(x) => set(e.id, { weight: Math.max(0, Math.min(20, Number(x.target.value) || 0)) })}
                  />
                </td>
                <td>
                  {!ro && (
                    <button type="button" className="x" aria-label={t('Remove')} onClick={() => edit((c) => ({ ...c, exams: (c.exams ?? []).filter((x) => x.id !== e.id) }))}>
                      ×
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {!ro && (
        <button
          type="button"
          className="link"
          onClick={() =>
            edit((c) => ({
              ...c,
              exams: [...(c.exams ?? []), { id: uid(), name: t('Exam {n}', { n: (c.exams?.length ?? 0) + 1 }), date: c.endDate, start: '08:00', end: '12:00', weight: 2 }],
            }))
          }
        >
          ➕ {t('Exam')}
        </button>
      )}
      {exams.length > 0 && (
        <>
          <label className="inline">
            {t('Free for at least')}{' '}
            <input
              type="number"
              min={0}
              max={48}
              disabled={ro}
              aria-label={t('Hours free before an exam')}
              value={draft.examRest ?? 0}
              onChange={(x) => {
                const n = Math.max(0, Math.min(48, Math.round(Number(x.target.value)) || 0))
                edit((c) => ({ ...c, examRest: n || undefined }))
              }}
            />{' '}
            {t('hours before an exam starts')} <span className="muted small">{t('(0 = no limit; 10 rules out a 16–24 shift before an 08:00 exam)')}</span>
          </label>
          <label className="check">
            <input type="checkbox" disabled={ro} checked={Boolean(draft.examBlocks)} onChange={(x) => edit((c) => ({ ...c, examBlocks: x.target.checked || undefined }))} />
            {t('Keep shifts during an exam empty')} <span className="muted small">{t('(off: students come to the shift after the exam)')}</span>
          </label>
          {!pointsOn && (
            <p className="alert small">
              {t('Exam points count only when points are on.')}{' '}
              {!ro && (
                <button
                  type="button"
                  className="link"
                  onClick={() => edit((c) => ({ ...c, students: { ...c.students, points: { ...DEFAULT_POINTS, ...c.students.points, on: true } } }))}
                >
                  🎯 {t('Turn points on')}
                </button>
              )}
            </p>
          )}
          {touched.length > 0 && (
            <details>
              <summary className="small">{t('Shifts near the exams ({n})', { n: touched.length })}</summary>
              <ul className="small exam-shifts">
                {touched.map((x) => (
                  <li key={`${x.date}|${x.shift.id}`}>
                    {shortDate(x.date)} {x.shift.name}
                    {x.shift.name.includes(x.shift.start) ? '' : ` ${shiftTimes(x.shift)}`}:{' '}
                    {x.clash
                      ? `⛔ ${t('no students — {exam}', { exam: x.clash.name })}`
                      : pointsOn && x.near
                        ? t('+{pts} pt ({exam}, {when})', {
                            pts: fmtPoints(x.near.exam.weight * x.near.share),
                            exam: x.near.exam.name,
                            when: x.near.during ? t('during it — they come after') : x.near.after ? t('after it') : t('before it'),
                          })
                        : x.near && t('near {exam}', { exam: x.near.exam.name })}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  )
}
