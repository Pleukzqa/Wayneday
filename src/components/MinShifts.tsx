// Setup (premade roster): the least each student must keep of a kind of shift (e.g. at least 1 ER-Trauma), and who
// is below it now. Trades can't take anyone below it; "Make the roster" recommends trades that bring them back up.
import { t } from '../shared/i18n.ts'
import { belowMinimum, ruleName, shortText } from '../shared/minimum.ts'
import type { MinShifts, SessionConfig, StudentAssignment } from '../shared/types.ts'

type Edit = (fn: (c: SessionConfig) => SessionConfig) => void

export function MinShiftsCard({ draft, edit, ro, students }: { draft: SessionConfig; edit: Edit; ro: boolean; students: StudentAssignment[] }) {
  const rules = draft.minShifts ?? []
  const set = (i: number, patch: Partial<MinShifts>) =>
    edit((c) => ({
      ...c,
      minShifts: (c.minShifts ?? []).map((r, k) => {
        if (k !== i) return r
        const next = { ...r, ...patch }
        if (!next.jobId) delete next.jobId
        if (!next.shiftId) delete next.shiftId
        return next
      }),
    }))
  const remove = (i: number) => edit((c) => ({ ...c, minShifts: (c.minShifts ?? []).filter((_, k) => k !== i) }))
  const add = () => edit((c) => ({ ...c, minShifts: [...(c.minShifts ?? []), { ...(c.jobs[0] ? { jobId: c.jobs[0].id } : { shiftId: c.shifts[0]?.id }), min: 1 }] }))
  const short = belowMinimum(draft, students)
  const valid = rules.filter((r) => r.jobId || r.shiftId)
  return (
    <section className="card">
      <h2 id="sec-min">🎯 {t('Minimum shifts of a kind')}</h2>
      <p className="muted small">{t('The least each student must keep of a kind of shift, e.g. at least 1 ER-Trauma. No trade can take anyone below it, and “Make the roster” recommends trades that bring anyone below it back up.')}</p>
      {rules.length > 0 && (
        <table className="mini">
          <tbody>
            {rules.map((r, i) => (
              <tr key={i}>
                <td>{t('Each student at least')}</td>
                <td>
                  <input type="number" min={1} max={50} value={r.min} disabled={ro} style={{ width: '4rem' }} onChange={(e) => set(i, { min: Math.max(1, Math.min(50, Number(e.target.value) || 1)) })} />
                </td>
                <td>
                  <select value={r.jobId ?? ''} disabled={ro} aria-label={t('Place')} onChange={(e) => set(i, { jobId: e.target.value || undefined })}>
                    <option value="">{t('Any place')}</option>
                    {draft.jobs.map((j) => (
                      <option key={j.id} value={j.id}>
                        {j.name}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <select value={r.shiftId ?? ''} disabled={ro} aria-label={t('Shift')} onChange={(e) => set(i, { shiftId: e.target.value || undefined })}>
                    <option value="">{t('Any shift time')}</option>
                    {draft.shifts.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                </td>
                <td>{t('shift(s) each')}</td>
                <td>
                  {!ro && (
                    <button type="button" className="link" aria-label={t('Remove')} onClick={() => remove(i)}>
                      ✕
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {!ro && (
        <button type="button" onClick={add}>
          + {t('Add a minimum')}
        </button>
      )}
      {valid.length > 0 &&
        (short.length ? (
          <div className="alert warn small">
            ⚠️ {t('Below it on the roster as it stands:')}
            <ul>
              {short.map((s) => (
                <li key={s.memberId + ruleName(draft, s.rule)}>{shortText(draft, s, false)}</li>
              ))}
            </ul>
            {t('Roster tab → “Make the roster” recommends a trade to fix it, or find one in “Find a trade for a shift”.')}
          </div>
        ) : (
          <p className="small">✅ {t('Everyone has at least: {rules}', { rules: valid.map((r) => `${r.min} ${ruleName(draft, r)}`).join(', ') })}</p>
        ))}
    </section>
  )
}
