import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { forgetMember, setTokens, api } from '../api.ts'
import { invitedMemberFromHash, IS_DEMO, sessionHash } from '../routes.ts'
import { dateSpan, shortDate } from '../shared/dates.ts'
import { t } from '../shared/i18n.ts'
import type { Organizer } from '../apiTypes.ts'
import type { HostNote } from '../shared/types.ts'
import type { MemberType } from '../shared/types.ts'
import { useSession, type Changed } from '../useSession.ts'
import SetupTab from '../components/SetupTab.tsx'
import AvailabilityTab from '../components/AvailabilityTab.tsx'
import RosterTab from '../components/RosterTab.tsx'
import type { SessionProps } from '../components/props.ts'
import { HostsCard, HostSignIn } from '../components/Hosts.tsx'
import TabGuide from '../components/TabGuide.tsx'
import { TradeGuide } from '../components/TradeGuide.tsx'
import { SheetCard } from '../components/SheetCard.tsx'
import { googleClientId } from '../google.ts'
import { rosterAlerts } from '../shared/students.ts'
import { openPosts } from '../shared/ops.ts'

type Tab = 'setup' | 'availability' | 'roster'

export default function SessionPage({ code }: { code: string }) {
  const { view, error, mutate, refresh, changed, clearChanged } = useSession(code)
  const [tab, setTab] = useState<Tab | null>(null)
  const [hostLogin, setHostLogin] = useState(false)
  // Hosts: how many rules the published roster breaks, on the Roster tab.
  const broken = useMemo(() => {
    const s = view?.session
    if (!view?.me.isHost || !s?.schedule || !s.config.members.some((m) => m.type === 'student')) return 0
    return rosterAlerts(s.config, s.responses, s.schedule).filter((a) => a.level === 'rule').length
  }, [view])

  if (!view) {
    return <p className={error ? 'error' : 'muted'}>{error ?? t("Loading session…")}</p>;
  }
  const { session, me, hosts, keys, sheetHook, organizers = [] } = view
  const google = !IS_DEMO && Boolean(googleClientId())
  // Default tab comes from the state at first load only, so saving doesn't yank the user elsewhere.
  const current: Tab = tab ?? initialTab(view)
  if (tab === null) setTab(current)
  const props: SessionProps = { code, session, me, mutate }
  const myName = session.config.members.find((m) => m.id === me.memberId)?.name

  return (
    <div className="session">
      <div className="session-head">
        <div>
          <h1>{session.config.title}</h1>
          <p className="muted small">
            {dateSpan(session.config.startDate, session.config.endDate)} · {session.config.members.length} {t("people ·")}{' '}
            {statusText(session)}
          </p>
          <Organizers list={organizers} />
        </div>
        <div className="who">
          {me.isHost && <span className="badge host">{me.hostRole === 'cohost' ? t('Co-host') : t('Host')}</span>}
          {IS_DEMO ? null : myName ? (
            <>
              <span className="badge">{t("Logged in as")} {myName}</span>
              <button
                className="link"
                onClick={() => {
                  forgetMember(code)
                  void refresh()
                }}
              >{t("Log out")}</button>
            </>
          ) : null}
          {!IS_DEMO && <span className="code-pill session-code">{code}</span>}
          {!IS_DEMO && <ShareButton code={code} />}
        </div>
      </div>
      {!IS_DEMO && !me.memberId && (session.config.members.length > 0 || me.pendingJoinId) &&
        (me.isHost && !hostLogin && !me.pendingJoinId ? (
          <button className="link host-login" onClick={() => setHostLogin(true)}>{t("I’m also on this roster — log in as myself")}</button>
        ) : (
          <LoginCard {...props} onDone={() => void refresh()} />
        ))}
      {error && <p className="error small">{t("Connection problem:")} {error}</p>}
      {changed && <ChangedToast changed={changed} clear={clearChanged} go={() => setTab(changed.what === 'roster' ? 'roster' : 'setup')} />}
      <Announcements session={session} me={me} go={setTab} />
      {me.memberId && <MemberNotes notes={session.notes.filter((n) => n.memberId === me.memberId)} read={(id) => void mutate(() => api.readNote(code, id))} />}
      <nav className="tabs" role="tablist">
        {(
          [
            ['setup', `⚙️ ${t('Setup')}`],
            ['availability', `🗓️ ${t('Availability')}`],
            ['roster', `📋 ${t('Roster')}`],
          ] as const
        ).map(([key, text]) => (
          <button key={key} role="tab" aria-selected={current === key} className={current === key ? 'tab active' : 'tab'} onClick={() => setTab(key)}>
            {text}
            {key === 'roster' && broken > 0 && (
              <span className="badge warn" title={t('{n} rule(s) the published roster breaks', { n: broken })}>
                🚨 {broken}
              </span>
            )}
          </button>
        ))}
      </nav>
      {me.isHost && <NextSteps session={session} go={setTab} />}
      <TradeGuide session={session} me={me} go={setTab} />
      <TabGuide key={current} tab={current} session={session} me={me} />
      {current === 'setup' && google && me.isHost && <HostsCard code={code} me={me} mutate={mutate} hosts={hosts ?? []} keys={keys ?? []} />}
      {current === 'setup' && me.isHost && session.config.baseline && <SheetCard code={code} mutate={mutate} hook={sheetHook ?? ''} />}
      {current === 'setup' && <SetupTab {...props} />}
      {current === 'availability' && <AvailabilityTab {...props} />}
      {current === 'roster' && <RosterTab {...props} />}
      {google && <HostSignIn isHost={me.isHost} />}
    </div>
  );
}

function initialTab(v: { session: SessionProps['session']; me: SessionProps['me'] }): Tab {
  return v.session.schedule ? 'roster' : v.me.isHost && v.session.config.members.length === 0 ? 'setup' : 'availability'
}

function Announcements({ session, me, go }: { session: SessionProps['session']; me: SessionProps['me']; go: (t: Tab) => void }) {
  const name = (id: string) => session.config.members.find((m) => m.id === id)?.name ?? '?'
  const shift = (id: string) => session.config.shifts.find((s) => s.id === id)?.name ?? ''
  const open = session.swaps.filter((s) => s.status === 'open')
  const agreed = session.swaps.filter((s) => s.status === 'agreed')
  const joins = session.joinRequests.filter((r) => r.status === 'pending')
  const items: { key: string; text: string; tab: Tab; action: string; target?: string; icon?: string; seen?: () => void }[] = []
  // Trades made by themselves (everyone in them approved) since I last looked: hosts see all, others their own.
  const seenKey = `wayneday:trades-seen:${session.code}:${me.memberId ?? 'host'}`
  const [seenAt, setSeenAt] = useState(() => {
    try {
      return Number(localStorage.getItem(seenKey) ?? 0)
    } catch {
      return 0
    }
  })
  const made = (session.trades ?? []).filter(
    (x) => x.status === 'done' && x.auto && (x.resolvedAt ?? 0) > seenAt && (me.isHost || x.moves.some((m) => m.memberId === me.memberId)),
  )
  if (made.length) {
    const last = Math.max(...made.map((x) => x.resolvedAt ?? 0))
    items.push({
      key: 'trades-made',
      icon: '🎉',
      text: me.isHost
        ? t('{n} trade(s) made: everyone in them approved. You can undo one if needed.', { n: made.length })
        : t('{n} of your trades went through: everyone approved', { n: made.length }),
      tab: 'roster',
      action: t('See them'),
      target: 'trades',
      seen: () => {
        setSeenAt(last)
        try {
          localStorage.setItem(seenKey, String(last))
        } catch {
          // this tab only
        }
      },
    })
  }
  // New posts on the trade board from others since I last looked.
  const boardKey = `wayneday:board-seen:${session.code}:${me.memberId ?? 'host'}`
  const [boardAt, setBoardAt] = useState(() => {
    try {
      return Number(localStorage.getItem(boardKey) ?? 0)
    } catch {
      return 0
    }
  })
  const fresh = session.config.baseline ? openPosts(session).filter((p) => p.memberId !== me.memberId && p.createdAt > boardAt) : []
  if (fresh.length) {
    const last = Math.max(...fresh.map((p) => p.createdAt))
    const p = fresh.sort((a, b) => b.createdAt - a.createdAt)[0]
    const what = `${shortDate(p.date)} ${shift(p.shiftId)}`
    items.push({
      key: 'board',
      icon: '📣',
      text: `${p.kind === 'out' ? t('{who} wants to trade out {shift}', { who: name(p.memberId), shift: what }) : t('{who} wants {shift}', { who: name(p.memberId), shift: what })}${fresh.length > 1 ? ` · ${t('+{n} more on the trade board', { n: fresh.length - 1 })}` : ''}`,
      tab: 'roster',
      action: t('See the board'),
      target: 'board',
      seen: () => {
        setBoardAt(last)
        try {
          localStorage.setItem(boardKey, String(last))
        } catch {
          // this tab only
        }
      },
    })
  }
  if (me.memberId && !session.config.baseline && session.schedule?.status === 'final' && !session.feedback.some((f) => f.memberId === me.memberId)) {
    items.push({ key: 'feedback', icon: '⭐', text: t('The roster is final — tell the host how it went'), tab: 'roster', action: t('Give feedback'), target: 'feedback' })
  }
  for (const s of open.slice(0, 3)) {
    items.push({
      key: s.id,
      text: `${t('{who} asked to swap {date} {shift}', { who: s.memberId === me.memberId ? t('You') : name(s.memberId), date: shortDate(s.date), shift: shift(s.shiftId) })}${s.offers.length ? ` · ${t('{n} offer(s)', { n: s.offers.length })}` : ''}`,
      tab: 'roster',
      action: s.memberId === me.memberId ? t('See offers') : t('Offer'),
    })
  }
  if (open.length > 3) items.push({ key: 'more', text: t('+{n} more swap requests', { n: open.length - 3 }), tab: 'roster', action: t('View') })
  if (me.isHost && agreed.length) {
    items.push({ key: 'agreed', text: t('{n} swap(s) agreed and waiting for your approval', { n: agreed.length }), tab: 'roster', action: t('Review') })
  }
  // Trades Wayneday suggested: waiting for my answer, or (hosts) agreed and waiting for approval.
  const trades = session.trades ?? []
  const forMe = trades.filter((x) => x.status === 'suggested' && me.memberId && x.moves.some((m) => m.memberId === me.memberId) && !x.agreed.includes(me.memberId))
  if (forMe.length) items.push({ key: 'trades-me', icon: '🔁', text: t('{n} trade(s) waiting for your approval', { n: forMe.length }), tab: 'roster', action: t('See them'), target: 'trades' })
  const toApprove = trades.filter((x) => x.status === 'agreed')
  if (me.isHost && toApprove.length) {
    items.push({ key: 'trades-host', icon: '🔁', text: t('{n} trade(s) approved by everyone, waiting for you to make them', { n: toApprove.length }), tab: 'roster', action: t('Review'), target: 'trades' })
  }
  if (me.isHost && joins.length) items.push({ key: 'joins', text: t('{names} asked to join', { names: joins.map((j) => j.name).join(', ') }), tab: 'setup', action: t('Review') })
  if (!items.length) return null
  return (
    <ul className="announce" aria-label={t("Announcements")}>
      {items.map((i) => (
        <li key={i.key}>
          <span aria-hidden>{i.icon ?? '⇄'}</span> <span>{i.text}</span>{' '}
          <button
            className="link"
            onClick={() => {
              i.seen?.()
              go(i.tab)
              setTimeout(() => document.getElementById(i.target ?? (i.tab === 'roster' ? 'swaps' : 'root'))?.scrollIntoView({ behavior: 'smooth' }), 50)
            }}
          >
            {i.action}
          </button>
        </li>
      ))}
    </ul>
  );
}

function statusText(s: SessionProps['session']) {
  if (!s.schedule) return `📝 ${t('collecting answers')}`
  if (s.config.baseline) return `📢 ${t('roster published')}`
  if (s.schedule.status === 'final') return `✅ ${t('roster final')}`
  return Date.now() < s.schedule.reviewUntil ? `👀 ${t('roster in review')}` : `⏰ ${t('review period ended')}`
}

/** Notes the hosts left for me: unread ones stand out until I press "Got it"; earlier ones fold away. */
function MemberNotes({ notes, read }: { notes: HostNote[]; read: (id: string) => void }) {
  const unread = notes.filter((n) => !n.readAt)
  const seen = notes.filter((n) => n.readAt)
  if (!notes.length) return null
  const from = (n: HostNote) => `${n.role === 'owner' ? t('Host') : t('Co-host')}${n.by ? ` ${n.by}` : ''}`
  return (
    <div className="member-notes stack-tight">
      {unread.map((n) => (
        <div key={n.id} className="member-note" role="status">
          <div>
            <strong>{n.change ? `✏️ ${t('{who} changed your answers', { who: from(n) })}` : `💬 ${t('Message from {who}', { who: from(n) })}`}</strong>{' '}
            <span className="muted small">· {new Date(n.at).toLocaleString()}</span>
            {n.change && <p className="small">{n.change.summary}.</p>}
            <p className="note-text">
              {n.change && <b>{t('Why:')} </b>}
              {n.text}
            </p>
          </div>
          <button type="button" className="primary" onClick={() => read(n.id)}>
            {t('Got it')}
          </button>
        </div>
      ))}
      {seen.length > 0 && (
        <details className="small">
          <summary className="muted">{t('Earlier messages from the hosts ({n})', { n: seen.length })}</summary>
          <ul>
            {[...seen].reverse().map((n) => (
              <li key={n.id}>
                <span className="muted">{new Date(n.at).toLocaleString()} · {from(n)}:</span> {n.change ? `${n.change.summary} — ${n.text}` : n.text}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  )
}

/** Who runs this roster, for everyone: the host (owner) and co-hosts, by name. */
function Organizers({ list }: { list: Organizer[] }) {
  if (!list.length) return null
  const names = (xs: Organizer[]) => {
    const named = xs.filter((x) => x.name).map((x) => x.name)
    const more = xs.length - named.length
    return [...named, ...(more ? [named.length ? t('+{n} more', { n: more }) : String(more)] : [])].join(', ')
  }
  const owner = list.filter((o) => o.role === 'owner')
  const cohosts = list.filter((o) => o.role === 'cohost')
  return (
    <p className="small organizers">
      {owner.length > 0 && (
        <span>
          👑 {t('Host')}: <b>{names(owner)}</b>
        </span>
      )}
      {cohosts.length > 0 && (
        <span>
          🤝 {t('Co-host')}: <b>{names(cohosts)}</b>
        </span>
      )}
    </p>
  )
}

/** The host's checklist: what's done and what to do next, each step one tap away. */
function NextSteps({ session, go }: { session: SessionProps['session']; go: (t: Tab) => void }) {
  // Remembered on this device: once a host folds the checklist away it stays a single line on every tab.
  const [open, setOpenState] = useState(() => {
    try {
      return localStorage.getItem('wayneday:steps') !== 'closed'
    } catch {
      return true
    }
  })
  const setOpen = (o: boolean) => {
    setOpenState(o)
    try {
      localStorage.setItem('wayneday:steps', o ? 'open' : 'closed')
    } catch {
      // this tab only
    }
  }
  const c = session.config
  const hospital = c.rosterMode === 'hospital'
  const students = c.members.filter((m) => m.type === 'student')
  const answering = hospital ? students : c.members
  const ready = answering.filter((m) => session.responses[m.id]?.ready).length
  const dutyDays = new Set(c.duty.map((a) => a.date)).size
  const trades = session.trades ?? []
  const waiting = trades.filter((x) => x.status === 'agreed').length
  // Starting from the school's roster: import it, everyone answers, then trades (publishing shows it as a table).
  const school: { done: boolean; text: string; tab: Tab }[] = [
    { done: Boolean(c.baseline), text: t('Import the school’s roster'), tab: 'setup' },
    { done: students.length > 0 && ready === students.length, text: t('Everyone marks their shifts to keep or trade and presses “I’m ready!” ({a}/{n} ready)', { a: ready, n: students.length }), tab: 'availability' },
    { done: trades.length > 0, text: t('Make the roster and recommend the trades'), tab: 'roster' },
    {
      done: trades.some((x) => x.status === 'done') && waiting === 0,
      text: waiting ? t('Make the trades everyone approved ({n} waiting)', { n: waiting }) : t('Trades are made as soon as everyone approves: check them, undo one if needed'),
      tab: 'roster',
    },
    { done: Boolean(session.schedule), text: t('Publish the roster for everyone to see'), tab: 'roster' },
  ]
  const steps: { done: boolean; text: string; tab: Tab }[] = c.baseline ? school : [
    { done: c.shifts.length > 0 && c.shifts.some((s) => s.requirements.length), text: t('Set the period and shift slots'), tab: 'setup' },
    ...(hospital
      ? [
          {
            done: dutyDays > 0 || Boolean(c.noDuty),
            text: c.noDuty ? t('Hospital roster: left blank') : t('Enter the hospital roster ({n} days so far)', { n: dutyDays }),
            tab: 'setup' as Tab,
          },
        ]
      : []),
    { done: answering.length > 0, text: hospital ? t('Add students ({n})', { n: students.length }) : t('Add people ({n})', { n: c.members.length }), tab: 'setup' },
    { done: answering.length > 0 && ready === answering.length, text: t('Everyone fills in availability and presses “I’m ready!” ({a}/{n} ready)', { a: ready, n: answering.length }), tab: 'availability' },
    { done: Boolean(session.schedule), text: t('Find arrangements and publish for review'), tab: 'roster' },
    { done: session.schedule?.status === 'final', text: t('Handle concerns and swaps, then finalize'), tab: 'roster' },
  ]
  const next = steps.findIndex((s) => !s.done)
  if (next === -1 && !open) return null
  return (
    <details className="next-steps" open={open} onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>
        🧭 {t('Next steps')} <span className="muted small">{steps.filter((s) => s.done).length}/{steps.length}</span>
        {!open && next !== -1 && <span className="next-now small"> · 👉 {steps[next].text}</span>}
      </summary>
      <ol>
        {steps.map((s, i) => (
          <li key={s.text} className={s.done ? 'done' : i === next ? 'now' : ''}>
            <span aria-hidden>{s.done ? '✅' : i === next ? '👉' : '⬜'}</span>
            <button className="link" onClick={() => go(s.tab)}>
              {s.text}
            </button>
          </li>
        ))}
      </ol>
    </details>
  )
}

function ShareButton({ code }: { code: string }) {
  const [copied, setCopied] = useState(false)
  const url = `${location.origin}${location.pathname}${sessionHash(code)}`
  const [show, setShow] = useState(false)
  return (
    <>
      <button
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(t('Join "{code}" on Wayneday: {url}', { code, url }))
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          } catch {
            setShow(true)
          }
        }}
      >
        {copied ? t("Copied!") : t("Copy invite")}
      </button>
      {show && <input readOnly className="invite-url" value={url} onFocus={(e) => e.target.select()} autoFocus />}
    </>
  );
}

function LoginCard({ code, session, me, onDone }: SessionProps & { onDone: () => void }) {
  const invited = invitedMemberFromHash(location.hash)
  const [memberId, setMemberId] = useState(invited && session.config.members.some((m) => m.id === invited) ? invited : '')
  const [mode, setMode] = useState<'claim' | 'join'>('claim')
  const [name, setName] = useState('')
  const [type, setType] = useState<MemberType>(session.config.rosterMode === 'hospital' ? 'student' : 'resident')
  const [pin, setPin] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const claimed = session.claimed.includes(memberId)

  if (me.pendingJoinId) {
    const req = session.joinRequests.find((r) => r.id === me.pendingJoinId)
    return (
      <div className="card login">
        <strong>{t("Waiting for the host")}</strong>
        <span className="small">{t("You asked to join as")} {req?.name ?? t("a new person")}{t(". You’ll be logged in here as soon as the host approves.")}</span>
        <button
          className="link"
          onClick={() => {
            forgetMember(code)
            onDone()
          }}
        >{t("Cancel")}</button>
      </div>
    );
  }

  const run = (fn: () => Promise<void>) => async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      await fn()
      onDone()
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const pinInput = (
    <input
      inputMode="numeric"
      pattern="\d{4,8}"
      aria-label={t("PIN")}
      placeholder={mode === 'claim' && claimed ? t('Your PIN') : t('Choose a 4–8 digit PIN')}
      value={pin}
      onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
      required
    />
  )

  if (mode === 'join') {
    return (
      <form
        className="card login"
        onSubmit={run(async () => {
          const r = await api.requestJoin(code, name, type, pin)
          setTokens(code, { requestToken: r.requestToken })
        })}
      >
        <strong>{t("Ask to join")}</strong>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder={t("Your name")} aria-label={t("Your name")} required />
        <select value={type} onChange={(e) => setType(e.target.value as MemberType)} aria-label={t("I am a")}>
          <option value="resident">{t("Resident")}</option>
          <option value="staff">{t("Staff")}</option>
          <option value="student">{t("Student")}</option>
        </select>
        {pinInput}
        <button className="primary" disabled={busy}>{t("📨 Send request")}</button>
        <button type="button" className="link" onClick={() => setMode('claim')}>{t("Back")}</button>
        {error && <span className="error small">{error}</span>}
      </form>
    );
  }

  return (
    <form
      className="card login"
      onSubmit={run(async () => {
        const r = await api.claim(code, memberId, pin)
        setTokens(code, { memberToken: r.memberToken })
      })}
    >
      <strong>{t("Who are you?")}</strong>
      <select value={memberId} onChange={(e) => setMemberId(e.target.value)} required aria-label={t("Your name")}>
        <option value="">{t("Choose your name…")}</option>
        {session.config.members
          // Hospital mode: residents and staff only appear in the hospital's roster; students are the ones who log in.
          .filter((m) => session.config.rosterMode !== 'hospital' || m.type === 'student')
          .map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} {session.claimed.includes(m.id) ? t("(has PIN)") : ''}
            </option>
          ))}
      </select>
      {pinInput}
      <button className="primary" disabled={busy || !memberId}>
        {claimed ? t("Log in") : t("Claim & log in")}
      </button>
      <button type="button" className="link" onClick={() => setMode('join')}>{t("I’m not on the list")}</button>
      {error && <span className="error small">{error}</span>}
    </form>
  );
}

/** Someone else just changed the roster or the setup: a short notice, gone after a few seconds. */
function ChangedToast({ changed, clear, go }: { changed: Changed; clear: () => void; go: () => void }) {
  useEffect(() => {
    const t = setTimeout(clear, 8000)
    return () => clearTimeout(t)
  }, [changed, clear])
  return (
    <div className="changed-toast" role="status">
      🔄 {changed.what === 'roster' ? t('The roster was just updated.') : t('The setup was just changed.')}{' '}
      <button type="button" className="link" onClick={() => (go(), clear())}>
        {t('Show me')}
      </button>
      <button type="button" className="link" aria-label={t('Close')} onClick={clear}>
        ✕
      </button>
    </div>
  )
}
