// A pop-up, step-by-step guide to trading shifts on a school's roster (with hosts' tools for hosts). It opens by itself
// the first time on each device, and again from the "How to trade" button.
import { useEffect, useRef, useState } from 'react'
import { t } from '../shared/i18n.ts'
import type { SessionProps } from './props.ts'

type Tab = 'setup' | 'availability' | 'roster'
type Page = { icon: string; title: string; intro?: string; lines: [string, string][]; go?: { tab: Tab; label: string } }

const KEY = 'wayneday:trade-guide:v5'

function pages(host: boolean): Page[] {
  const student: Page[] = [
    {
      icon: '👋',
      title: t('Trading shifts in 5 steps'),
      intro: t('Your shifts start as the school’s roster. They change only by trades that everyone in them approves.'),
      lines: [
        ['📝', t('Tell Wayneday which shifts you want out, in, or to keep')],
        ['⭐', t('Approve the trades Wayneday recommends, or say no thanks')],
        ['📣', t('Announce a shift on the trade board for everyone to see')],
        ['🔎', t('Find a trade yourself for any shift')],
        ['🎉', t('Everyone approves: the trade is made at once')],
      ],
    },
    {
      icon: '📝',
      title: t('Step 1 · Tell Wayneday what you want'),
      intro: t('Availability tab → “My shifts and trades”'),
      lines: [
        ['🔒', t('Keep: don’t trade this shift')],
        ['✓', t('Either way: fine to keep or trade')],
        ['❗', t('! / !! / !!! Want to trade it out (more ! = more important)')],
        ['✕', t('Can’t do it at all')],
        ['⬇️', t('Tap shifts you’d like to trade in')],
        ['🧱', t('Grouped (08–24 in one day is fine) · ⚖️ either way · 🌤️ spread out')],
        ['📅', t('Days of the week you’d rather not work (a light wish)')],
        ['💬', t('Anything else? Write it for the hosts')],
        ['🙋', t('Press “I’m ready!”')],
      ],
      go: { tab: 'availability', label: t('Open Availability') },
    },
    {
      icon: '⭐',
      title: t('Step 2 · Approve Wayneday’s recommendations'),
      intro: t('Roster tab → “Your trades to approve”'),
      lines: [
        ['⭐', t('Wayneday recommends trades that suit everyone, changing as little as possible')],
        ['🟢', t('Full match: each of you gives a shift you want out that the other wants in')],
        ['🟡', t('Partial match · ⚪ no match · ❔ someone hasn’t answered')],
        ['✅', t('Approve trade if you want it')],
        ['🙅', t('No thanks if you don’t: nothing changes without your approval')],
      ],
      go: { tab: 'roster', label: t('Open Roster') },
    },
    {
      icon: '📣',
      title: t('Step 3 · Announce it on the trade board'),
      intro: t('Roster tab → “Trade board”'),
      lines: [
        ['⬆️', t('“I want to trade out”: one of your shifts, up for grabs')],
        ['⬇️', t('“I want this shift”: someone else’s shift you’d like')],
        ['💬', t('Add a line if you like, e.g. “any weekend instead”')],
        ['🔔', t('Everyone sees it on the board and at the top of Wayneday')],
        ['🔎', t('See a post that suits you? Tap 🔎 Take it / Give them mine to find the trade')],
        ['✅', t('It closes by itself once the shift changes hands; ✕ Take down any time')],
      ],
      go: { tab: 'roster', label: t('Open Roster') },
    },
    {
      icon: '🔎',
      title: t('Step 4 · Find a trade yourself'),
      intro: t('Roster tab → “Find a trade for a shift”'),
      lines: [
        ['👆', t('Tap one of your shifts in the roster to trade it out')],
        ['👉', t('Tap someone else’s shift to get it: Wayneday says which of yours to give and who to swap with')],
        ['✅', t('Suits them · 🙂 nothing against it · ⚠️ against their answers')],
        ['🔺', t('No straight swap? It finds a three-way trade')],
        ['🤝', t('Want to trade with someone in particular? Pick them under “Trade with”: you see every shift of theirs you could swap for (they decide)')],
        ['💡', t('If the shift you picked can’t work, Wayneday shows which of yours can')],
        ['🔄', t('Swap places on the same shift, e.g. Trauma for NonT the same day: pick it under “Instead” (same shift, other place)')],
        ['⏳', t('A shift you approved in a trade waiting for others is locked for you; if they’re asked for theirs, they choose 🔁')],
        ['📨', t('Propose in Wayneday, or 📋 copy it to arrange in LINE')],
        ['📣', t('No one suits? Announce it on the trade board')],
      ],
      go: { tab: 'roster', label: t('Open Roster') },
    },
    {
      icon: '✅',
      title: t('Step 5 · The trade happens'),
      lines: [
        ['👍', t('Everyone in the trade approves it')],
        ['🎉', t('It’s made at once: the roster, your shifts and the Google Sheet change (↺ marks what changed)')],
        ['👑', t('Hosts are told, and can undo a trade if it can’t stand')],
        ['🚫', t('A trade that no longer fits (one of its shifts moved) closes by itself')],
        ['🔔', t('You’re told when a trade of yours goes through')],
        ['📅', t('When you’re done, add your shifts to your calendar')],
      ],
    },
  ]
  if (!host) return student
  const hostPages: Page[] = [
    {
      icon: '👑',
      title: t('For hosts · Make the roster'),
      lines: [
        ['🏫', t('Setup: import the school’s roster')],
        ['✏️', t('Availability: check answers that contradict their notes; fix them by hand or 🤖 with an AI')],
        ['🤝', t('Record trades people already made in person')],
        ['🔁', t('Roster: “Make the roster” finds the fewest trades, full matches first')],
        ['⭐', t('Recommend the trades to the people in them')],
        ['🎉', t('Trades are made as soon as everyone approves; you’re told, and ↩️ can undo one')],
      ],
      go: { tab: 'roster', label: t('Open Roster') },
    },
    {
      icon: '🧰',
      title: t('For hosts · More tools'),
      lines: [
        ['📢', t('Publish: everyone sees the roster as a table (no review period needed)')],
        ['🔎', t('“Find a trade for a shift” works for anyone’s shift: pick “Whose shift”')],
        ['📣', t('Trade board: announce for someone, or take a post down')],
        ['📊', t('Google Sheet: the roster, each person, the trades and the trade board, kept up to date by itself')],
        ['📋', t('Copy the changes for the coordinator, or 📊 Excel in the school’s layout')],
        ['🎯', t('Setup → Minimum shifts of a kind (e.g. at least 1 ER-Trauma each): no trade can go below it')],
        ['🔑', t('Access keys (Setup → Hosts) let a tool like Claude help as a co-host')],
      ],
      go: { tab: 'setup', label: t('Open Setup') },
    },
  ]
  return [...student, ...hostPages]
}

export function TradeGuide({ session, me, go }: Pick<SessionProps, 'session' | 'me'> & { go: (tab: Tab) => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const role = me.isHost ? 'host' : 'member'
  const key = `${KEY}:${role}`
  const show = Boolean(session.config.baseline) && (me.isHost || Boolean(me.memberId))
  const [open, setOpen] = useState(() => {
    if (!show) return false
    try {
      return localStorage.getItem(key) !== '1'
    } catch {
      return false
    }
  })
  const [page, setPage] = useState(0)
  useEffect(() => {
    const d = ref.current
    if (!d) return
    if (open && !d.open) d.showModal?.()
    if (!open && d.open) d.close()
  }, [open])
  if (!show) return null
  const list = pages(me.isHost)
  const p = list[Math.min(page, list.length - 1)]
  const close = () => {
    setOpen(false)
    try {
      localStorage.setItem(key, '1')
    } catch {
      // this tab only
    }
  }
  return (
    <>
      <div className="trade-guide-open">
        <button
          type="button"
          className="link small"
          onClick={() => {
            setPage(0)
            setOpen(true)
          }}
        >
          ❓ {t('How to trade shifts')}
        </button>
      </div>
      <dialog ref={ref} className="trade-guide" aria-label={t('How to trade shifts')} onClose={close} onCancel={close}>
        <div className="row between">
          <span className="muted small">
            {page + 1} / {list.length}
          </span>
          <button type="button" className="link" aria-label={t('Close')} onClick={close}>
            ✕
          </button>
        </div>
        <div className="tg-icon" aria-hidden>
          {p.icon}
        </div>
        <h2>{p.title}</h2>
        {p.intro && <p className="muted small">{p.intro}</p>}
        <ul className="tg-lines">
          {p.lines.map(([icon, text]) => (
            <li key={text}>
              <span className="tg-emoji" aria-hidden>
                {icon}
              </span>
              <span>{text}</span>
            </li>
          ))}
        </ul>
        {p.go && (
          <button
            type="button"
            className="link small"
            onClick={() => {
              go(p.go!.tab)
              close()
            }}
          >
            ➡️ {p.go.label}
          </button>
        )}
        <div className="tg-dots" aria-hidden>
          {list.map((_, i) => (
            <span key={i} className={i === page ? 'on' : ''} />
          ))}
        </div>
        <div className="row between">
          <button type="button" disabled={page === 0} onClick={() => setPage((n) => Math.max(0, n - 1))}>
            ⬅️ {t('Back')}
          </button>
          {page < list.length - 1 ? (
            <button type="button" className="primary" onClick={() => setPage((n) => n + 1)}>
              {t('Next')} ➡️
            </button>
          ) : (
            <button type="button" className="primary" onClick={close}>
              👍 {t('Got it')}
            </button>
          )}
        </div>
      </dialog>
    </>
  )
}
