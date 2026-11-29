import { useState } from 'react'
import { t } from '../shared/i18n.ts'
import type { SessionProps } from './props.ts'

export type GuideTab = 'setup' | 'availability' | 'roster'
type Role = 'host' | 'member'
type Mode = 'school' | 'new'
type Guide = { title: string; does: string; you: string[] }

/**
 * What each tab is for: what Wayneday does there and what the person needs to do. Two versions, starting from the
 * school's roster (only trades change it) or making a new one, each for hosts and for the people who answer.
 */
function guideFor(tab: GuideTab, role: Role, mode: Mode, hospital: boolean, published: boolean): Guide {
  const school = mode === 'school'
  if (role === 'host') {
    if (tab === 'setup')
      return school
        ? {
            title: t('Setup: start from the school’s roster'),
            does: t('Wayneday keeps the school’s roster as the starting point. Places never change: it only changes who works which shift, by trades between students.'),
            you: [
              t('Import the school’s sheet in “Start from the school’s roster” (or paste it).'),
              t('Check the shifts and students it found.'),
              t('Press “Copy invite” and send it to the students.'),
            ],
          }
        : {
            title: t('Setup: describe the roster'),
            does: t('Wayneday checks that the setup adds up: enough student places for everyone, shift times, and holidays counted as weekends.'),
            you: [
              t('Set the period and the holidays.'),
              t('Add the shift slots and how many students each one takes.'),
              hospital ? t('Type or paste the hospital roster (who’s on duty each day), or leave it blank.') : t('Add the residents and staff for Wayneday to arrange too.'),
              hospital ? t('Add the students, then press “Copy invite” and send it to them.') : t('Add everyone, then press “Copy invite” and send it to them.'),
            ],
          }
    if (tab === 'availability')
      return {
        title: t('Availability: everyone answers'),
        does: school
          ? t('Each student says which of their school shifts to keep or trade out, which shifts they’d like to trade in, and which days they can’t do. Wayneday shows who has finished.')
          : t('Everyone marks the days they can’t do or would rather avoid. Wayneday shows who has finished and who hasn’t logged in yet.'),
        you: [
          t('Send the invite again to anyone still 💤 not logged in.'),
          t('Wait until everyone is ✅ ready, or until your deadline.'),
          t('To change someone’s answers, tick “Let me edit other people’s columns” and write why: they’re told.'),
        ],
      }
    if (school && published)
      return {
        title: t('Roster: published — trades keep going'),
        does: t('Everyone sees the published roster. Shifts still change, but only by trades: Wayneday recommends them, and anyone can find a trade for one of their shifts and propose it. A trade is made as soon as everyone in it approves it: you’re told, and you can undo one if needed.'),
        you: [
          t('In “Trades”, see the trades made (🎉 tells you about new ones). Undo one if it shouldn’t stand, or decline an open one that doesn’t work.'),
          t('When people change their answers, press “Make the roster” again and send the new trades.'),
          t('“Find a trade for a shift” finds trades for anyone’s shift (pick “Whose shift”).'),
          t('📣 The trade board shows shifts people want out or in; you can announce for someone or take a post down.'),
          t('Send the changes to the school: “Copy for the coordinator”, or the Excel in the school’s layout.'),
        ],
      }
    return school
      ? {
          title: t('Roster: the fewest trades'),
          does: t('Wayneday finds the fewest trades that meet everyone’s trade-outs, trade-ins, keeps and grouped or spread-out shifts. Everyone answers on the school’s roster with approved trades made: nothing needs publishing.'),
          you: [
            t('Press “Make the roster” and look at the roster it makes: “Changes from the school’s roster” shows how each person trades.'),
            t('Recommend the trades to the people in them. Each person approves or says no thanks; a trade is made as soon as everyone in it approves (you can undo it).'),
            t('“Find a trade for a shift” finds trades for one person’s shift.'),
            t('Publish the roster when you want everyone to see it as a table; trades keep working after that.'),
            t('Export: “Copy for the coordinator” lists every change.'),
          ],
        }
      : {
          title: t('Roster: make it, check it, finalize it'),
          does: t('Wayneday builds fair rosters from scratch: every ✕ day is kept free, !!! days are tried hardest, and shifts are shared evenly.'),
          you: [
            t('Press “Find arrangements” and compare the options.'),
            t('Publish one for review: everyone can check it, raise concerns and ask for swaps.'),
            t('Handle the concerns and swaps, then finalize and export.'),
          ],
        }
  }
  if (tab === 'setup')
    return {
      title: t('Setup: how the host set it up'),
      does: school ? t('The school’s roster the host imported: the period, the shifts and who’s on it.') : t('The period, the shifts and who’s on the roster, as the host set them up.'),
      you: [t('Nothing to do here: your part is on the Availability tab.')],
    }
  if (tab === 'availability')
    return school
      ? {
          title: t('Availability: your shifts and trades'),
          does: t('Your shifts come from the school’s roster. Wayneday only changes them by trading with other students, as few trades as possible.'),
          you: [
            t('In “My shifts and trades”, mark each shift: 🔒 keep, ✓ either way, ! / !! / !!! want to trade it out, ✕ can’t do it.'),
            t('Pick the shifts you’d like to trade in, if any, and whether you want your shifts grouped or spread out.'),
            t('Mark any other days you can’t do on the calendar, and write why for ✕, !!! and !! days.'),
            t('Press “I’m ready!” at the bottom.'),
          ],
        }
      : {
          title: t('Availability: tell Wayneday your days'),
          does: t('Wayneday arranges the roster around your answers: ✕ days are always kept free, !!! days it tries hardest to keep free, and your shifts are spaced the way you choose.'),
          you: [
            t('Pick “🚫 Can’t / avoid”, then tap your days in your column: ✕ can’t, !!! / !! / ! rather not.'),
            t('Write why for each ✕, !!! and !! day. Only you and the hosts see it.'),
            t('Choose spread out or grouped, and how many days between shifts.'),
            t('Press “I’m ready!” at the bottom.'),
          ],
        }
  if (school && published)
    return {
      title: t('Roster: published — how to trade'),
      does: t('The roster is out. Your shifts can still change, but only by a trade: it’s made as soon as everyone in it approves.'),
      you: [
        t('To trade a shift, tap it in the roster (or pick it in “Find a trade for a shift”). Wayneday lists who to swap with, best fit first, and why.'),
        t('Want a particular shift? Pick it under “Instead”: Wayneday says whether the people on it would mind, and finds a three-way trade if they would.'),
        t('Press “Propose in Wayneday”: the others see it under “Your trades to approve” and approve or say no thanks. Or copy it and arrange it in person.'),
        t('📣 Nobody suits? Announce the shift on the trade board (“I want to trade out” or “I want this shift”). Others tap 🔎 on your post to find the trade.'),
        t('Once everyone approves, the trade is made at once: the roster, your shifts and the Google Sheet change. Hosts are told and can undo a trade if needed. A trade that no longer fits (one of its shifts moved) closes.'),
        t('Once your trades are done, add your shifts to your calendar.'),
      ],
    }
  return school
    ? {
        title: t('Roster: your shifts and trades'),
        does: t('Your trades are here: the ones suggested for you, and how each person trades compared with the school’s roster.'),
        you: [
          t('Wayneday’s ⭐ recommended trades are only recommendations: press Approve for the ones you want, or No thanks. A trade is made as soon as everyone in it approves.'),
          t('Want to trade a shift? In “Find a trade for a shift”, pick it: Wayneday suggests who to trade with. Propose it in Wayneday or arrange it in person.'),
          t('📣 Announce a shift on the trade board for everyone to see, or tap 🔎 on someone’s post to trade with them.'),
          t('When the host publishes the roster, it shows here as a table; trading works the same way.'),
        ],
      }
    : {
        title: t('Roster: check your shifts'),
        does: t('Your shifts appear here once the host publishes the roster. Until it’s final you can still raise concerns and swap.'),
        you: [
          t('Check your shifts, and tap a date in the roster to raise a concern.'),
          t('Need a different day? Ask for a swap, or offer to take someone else’s.'),
          t('When it’s final, add your shifts to your calendar.'),
        ],
      }
}

/** Remembered per tab, role and kind of roster; school-roster cards were rewritten for trading, and differ once published. */
const keyOf = (tab: GuideTab, role: Role, mode: Mode, published: boolean) =>
  mode === 'school' ? `wayneday:guide:school6${published && tab === 'roster' ? '-published' : ''}:${role}:${tab}` : `wayneday:guide:${mode}:${role}:${tab}`
function seen(key: string) {
  try {
    return localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}

/**
 * A short "how this tab works" card at the top of each tab. It shows until the person presses "Got it" (remembered on
 * this device, per tab, role and kind of roster); after that a small link brings it back.
 */
export default function TabGuide({ tab, session, me }: { tab: GuideTab } & Pick<SessionProps, 'session' | 'me'>) {
  const c = session.config
  const hospital = c.rosterMode === 'hospital'
  const member = c.members.find((m) => m.id === me.memberId)
  const answers = Boolean(member && (!hospital || member.type === 'student'))
  const role: Role | null = me.isHost ? 'host' : answers ? 'member' : null
  const mode: Mode = c.baseline ? 'school' : 'new'
  const [hidden, setHidden] = useState<Record<string, boolean>>({})
  if (!role) return null
  // Before the roster is out, the Roster tab already says what happens next.
  if (role === 'member' && tab === 'roster' && !session.schedule && !c.baseline) return null
  const published = Boolean(session.schedule)
  const key = keyOf(tab, role, mode, published)
  const closed = hidden[key] ?? seen(key)
  const set = (v: boolean) => {
    setHidden((h) => ({ ...h, [key]: v }))
    try {
      if (v) localStorage.setItem(key, '1')
      else localStorage.removeItem(key)
    } catch {
      // this tab only
    }
  }
  if (closed)
    return (
      <div className="guide-reopen">
        <button type="button" className="link small" onClick={() => set(false)}>
          ⓘ {t('How this tab works')}
        </button>
      </div>
    )
  const g = guideFor(tab, role, mode, hospital, published)
  return (
    <section className="card guide" aria-label={t('How this tab works')}>
      <div className="row between guide-head">
        <h2>💡 {g.title}</h2>
        <span className="badge">{mode === 'school' ? t('School roster') : t('New roster')}</span>
      </div>
      <p className="small">
        <strong>{t('What Wayneday does:')}</strong> {g.does}
      </p>
      <div className="small">
        <strong>{t('What you do:')}</strong>
        <ol>
          {g.you.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ol>
      </div>
      <button type="button" className="primary guide-ok" onClick={() => set(true)}>
        {t('Got it')}
      </button>
    </section>
  )
}
