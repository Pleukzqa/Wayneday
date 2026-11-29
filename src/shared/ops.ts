// Session changes shared by the API server and the in-browser demo, so both enforce the same rules.
import { followShifts } from './students.ts'
import { shortText, takenBelow } from './minimum.ts'
import { DEFAULT_RESPONSE, FEEDBACK_QUESTIONS, lockKey, missingReasons, STUDENT_SLOT, type AnswerChange, type Concern, type Draft, type Feedback, type HostNote, type JoinRequest, type MemberResponse, type MemberType, type PublicSession, type Roster, type StudentAssignment, type SwapRequest, type TradePost, type TradeProposal, markOn, setMark } from './types.ts'

export interface Actor {
  isHost: boolean
  memberId: string | null
}

export class OpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const newId = () => Math.random().toString(36).slice(2, 10)

// ---------- answers ----------

function summarize(before: MemberResponse | null, after: MemberResponse): string {
  const parts: string[] = []
  // No answers yet = the defaults everyone starts with.
  const b: Pick<MemberResponse, 'unavailable' | 'locks' | 'minInterval' | 'preference' | 'note'> = before ?? DEFAULT_RESPONSE
  const added = after.unavailable.filter((d) => !b.unavailable.includes(d))
  const removed = b.unavailable.filter((d) => !after.unavailable.includes(d))
  if (added.length) parts.push(`marked ${added.length} day(s) unavailable`)
  if (removed.length) parts.push(`cleared ${removed.length} unavailable day(s)`)
  const key = (x: { date: string; shiftId: string }) => `${x.date}|${x.shiftId}`
  const bAdded = (after.blocked ?? []).filter((x) => !(before?.blocked ?? []).some((y) => key(y) === key(x)))
  const bRemoved = (before?.blocked ?? []).filter((x) => !(after.blocked ?? []).some((y) => key(y) === key(x)))
  if (bAdded.length) parts.push(`marked ${bAdded.length} shift(s) unavailable`)
  if (bRemoved.length) parts.push(`cleared ${bRemoved.length} unavailable shift(s)`)
  const lockKey = (l: { date: string; shiftId: string }) => `${l.date}|${l.shiftId}`
  const lAdded = after.locks.filter((l) => !b.locks.some((x) => lockKey(x) === lockKey(l)))
  const lRemoved = b.locks.filter((l) => !after.locks.some((x) => lockKey(x) === lockKey(l)))
  if (lAdded.length) parts.push(`added ${lAdded.length} lock(s)`)
  if (lRemoved.length) parts.push(`removed ${lRemoved.length} lock(s)`)
  if (b.minInterval !== after.minInterval) parts.push(`interval ${b.minInterval}→${after.minInterval} days`)
  if (b.preference !== after.preference) parts.push(`pattern → ${after.preference === 'dense' ? 'grouped' : 'spread out'}`)
  if (b.note !== after.note) parts.push('edited the note')
  if (JSON.stringify(before?.reasons ?? {}) !== JSON.stringify(after.reasons ?? {})) parts.push('edited reasons')
  if (Boolean(before?.ready) !== Boolean(after.ready)) parts.push(after.ready ? 'marked ready' : 'marked not ready')
  return parts.join(', ') || 'no visible change'
}

/** A host changing someone else's answers says why, and who they are (for the note the member gets). */
export type HostEdit = { reason: string } & Pick<HostNote, 'by' | 'role'>

export function saveResponse(s: PublicSession, actor: Actor, memberId: string, r: MemberResponse, hostEdit?: HostEdit) {
  if (!actor.isHost && actor.memberId !== memberId) throw new OpError(403, 'You can only edit your own answers')
  if (!s.config.members.some((m) => m.id === memberId)) throw new OpError(404, 'No such member')
  if (s.schedule?.status === 'final' && !actor.isHost) throw new OpError(409, 'The roster is final')
  const before = s.responses[memberId] ?? null
  const byHostForOther = actor.isHost && actor.memberId !== memberId
  const next: MemberResponse = { ...r, updatedAt: Date.now(), editedByHost: byHostForOther ? Date.now() : before?.editedByHost }
  // ✕, !!! and !! need a reason before "I'm ready!"; a new one without a reason makes them not ready again.
  if (!byHostForOther && next.ready && missingReasons(next).length) {
    if (!before?.ready) throw new OpError(400, 'Write why for each ✕, !!! and !! day first')
    delete next.ready
  }
  if (byHostForOther) {
    // Host edits to the same person within 2 minutes merge into one entry, keeping the original "before".
    const reason = hostEdit?.reason.trim().slice(0, 500) || undefined
    let change: AnswerChange | undefined = s.changes[s.changes.length - 1]
    if (change && change.memberId === memberId && Date.now() - change.at < 120_000) {
      change.at = Date.now()
      change.summary = summarize(change.before, next)
      if (reason) change.reason = reason
    } else {
      change = { id: newId(), memberId, at: Date.now(), before, summary: summarize(before, next), ...(reason ? { reason } : {}) }
      s.changes = [...s.changes.slice(-199), change]
    }
    // With a reason, the member gets a note on every page (one per change, kept up to date as the host goes on editing).
    if (change.reason && hostEdit) {
      const note = (s.notes ?? []).find((n) => n.change?.id === change.id)
      const text = change.reason
      if (note) Object.assign(note, { text, at: Date.now(), readAt: undefined, change: { id: change.id, summary: change.summary } })
      else addNote(s, actor, memberId, text, { by: hostEdit.by, role: hostEdit.role })
      const added = note ?? s.notes[s.notes.length - 1]
      added.change = { id: change.id, summary: change.summary }
    }
  }
  s.responses[memberId] = next
}

// ---------- host notes ----------

/** A host's message to one member. Only that member and the hosts ever see it (see visibleNotes). */
export function addNote(s: PublicSession, actor: Actor, memberId: string, text: string, by: Pick<HostNote, 'by' | 'role'>) {
  if (!actor.isHost) throw new OpError(403, 'Only hosts can leave notes')
  if (!s.config.members.some((m) => m.id === memberId)) throw new OpError(404, 'No such member')
  const clean = text.trim().slice(0, 1000)
  if (!clean) throw new OpError(400, 'Write something first')
  s.notes = [...(s.notes ?? []).slice(-499), { id: newId(), memberId, text: clean, ...by, at: Date.now() }]
}

export function removeNote(s: PublicSession, actor: Actor, id: string) {
  if (!actor.isHost) throw new OpError(403, 'Only hosts can delete notes')
  s.notes = (s.notes ?? []).filter((n) => n.id !== id)
}

/** The member says they've seen it. */
export function readNote(s: PublicSession, actor: Actor, id: string) {
  const note = (s.notes ?? []).find((n) => n.id === id)
  if (!note) throw new OpError(404, 'No such note')
  if (actor.memberId !== note.memberId) throw new OpError(403, 'This note is for someone else')
  note.readAt ??= Date.now()
}

/** Everyone's answers, with the reasons for days off kept to the person themselves and the hosts. */
/** Reasons and notes are private: each member gets only their own; hosts get everyone's. */
export const visibleResponses = (s: PublicSession, actor: Actor): Record<string, MemberResponse> =>
  actor.isHost
    ? s.responses
    : Object.fromEntries(Object.entries(s.responses).map(([id, r]) => [id, id === actor.memberId || (!r.reasons && !r.note) ? r : { ...r, reasons: undefined, note: '' }]))

/** The host's change log, without the reasons inside others' earlier answers. */
export const visibleChanges = (s: PublicSession, actor: Actor): AnswerChange[] =>
  actor.isHost
    ? s.changes
    : s.changes.map((c) => (c.memberId === actor.memberId || (!c.before?.reasons && !c.before?.note) ? c : { ...c, before: { ...c.before!, reasons: undefined, note: '' } }))

/** The notes a viewer may see: all for hosts, their own for a member, none for anyone else. */
export const visibleNotes = (s: PublicSession, actor: Actor) => (s.notes ?? []).filter((n) => actor.isHost || n.memberId === actor.memberId)

// ---------- concerns ----------

/** Members post while the roster is in review; hosts any time. */
function concernsOpen(s: PublicSession, actor: Actor) {
  return actor.isHost || (Boolean(s.schedule) && s.schedule!.status === 'review' && Date.now() <= s.schedule!.reviewUntil)
}

function canSee(c: Concern, actor: Actor) {
  return !c.private || actor.isHost || c.memberId === actor.memberId
}

function findConcern(s: PublicSession, actor: Actor, id: string) {
  const c = s.concerns.find((x) => x.id === id)
  if (!c || !canSee(c, actor)) throw new OpError(404, 'No such concern')
  return c
}

export function addConcern(s: PublicSession, actor: Actor, body: { text: string; date?: string; shiftId?: string; private?: boolean }) {
  if (!actor.memberId && !actor.isHost) throw new OpError(401, 'Log in to post a concern')
  if (!concernsOpen(s, actor)) throw new OpError(409, 'The concern period is closed')
  const text = body.text.trim().slice(0, 1000)
  if (!text) throw new OpError(400, 'Write something first')
  const c: Concern = {
    id: newId(),
    memberId: actor.memberId ?? 'host',
    text,
    ...(body.date ? { date: body.date } : {}),
    ...(body.shiftId ? { shiftId: body.shiftId } : {}),
    createdAt: Date.now(),
    resolved: false,
    // Private = to the hosts only; a host's own concern is for everyone.
    ...(body.private && actor.memberId ? { private: true } : {}),
  }
  s.concerns = [...s.concerns.slice(-499), c]
  return c
}

/** The poster takes their concern back (hosts can remove any). */
export function removeConcern(s: PublicSession, actor: Actor, id: string) {
  const c = findConcern(s, actor, id)
  if (!actor.isHost && c.memberId !== actor.memberId) throw new OpError(403, 'Only the person who posted it can delete it')
  s.concerns = s.concerns.filter((x) => x !== c)
}

export function resolveConcern(s: PublicSession, actor: Actor, id: string, resolved: boolean) {
  if (!actor.isHost) throw new OpError(403, 'Only the host can resolve concerns')
  findConcern(s, actor, id).resolved = resolved
}

/** Anyone who can see a concern can reply: hosts any time, members while concerns are open. */
export function replyConcern(s: PublicSession, actor: Actor, id: string, text: string, by?: Pick<HostNote, 'by' | 'role'>) {
  const c = findConcern(s, actor, id)
  if (!actor.memberId && !actor.isHost) throw new OpError(401, 'Log in to reply')
  if (!concernsOpen(s, actor)) throw new OpError(409, 'The concern period is closed')
  const clean = text.trim().slice(0, 1000)
  if (!clean) throw new OpError(400, 'Write something first')
  c.replies = [
    ...(c.replies ?? []).slice(-99),
    { id: newId(), memberId: actor.isHost ? 'host' : actor.memberId!, ...(actor.isHost && by ? { by: by.by, role: by.role } : {}), text: clean, at: Date.now() },
  ]
}

export function removeReply(s: PublicSession, actor: Actor, id: string, replyId: string) {
  const c = findConcern(s, actor, id)
  const r = (c.replies ?? []).find((x) => x.id === replyId)
  if (!r) throw new OpError(404, 'No such reply')
  if (!actor.isHost && r.memberId !== actor.memberId) throw new OpError(403, 'Only the person who wrote it can delete it')
  c.replies = (c.replies ?? []).filter((x) => x !== r)
}

/** A member agrees (1), disagrees (-1) or takes their vote back (0). Private concerns have no votes. */
export function voteConcern(s: PublicSession, actor: Actor, id: string, vote: 1 | -1 | 0) {
  const c = findConcern(s, actor, id)
  if (!actor.memberId) throw new OpError(401, 'Log in to vote')
  if (c.private) throw new OpError(400, 'Private concerns have no votes')
  if (!concernsOpen(s, actor)) throw new OpError(409, 'The concern period is closed')
  const votes = { ...(c.votes ?? {}) }
  if (vote === 0) delete votes[actor.memberId]
  else votes[actor.memberId] = vote
  c.votes = votes
}

/** What a viewer gets: others' private concerns left out, and votes as counts plus their own. */
export function visibleConcerns(s: PublicSession, actor: Actor): Concern[] {
  return s.concerns
    .filter((c) => canSee(c, actor))
    .map(({ votes, ...c }) => {
      const all = Object.entries(votes ?? {})
      const mine = actor.memberId ? votes?.[actor.memberId] : undefined
      return { ...c, up: all.filter(([, v]) => v === 1).length, down: all.filter(([, v]) => v === -1).length, ...(mine ? { votes: { [actor.memberId!]: mine } } : {}) }
    })
}

// ---------- saved arrangements ----------

export const MOST_SAVED = 10

/** Hosts keep an arrangement to look at again later. */
export function saveArrangement(s: PublicSession, actor: Actor, name: string, d: Omit<Draft, 'savedAt'>) {
  if (!actor.isHost) throw new OpError(403, 'Only hosts can save arrangements')
  const saved = s.saved ?? []
  if (saved.length >= MOST_SAVED) throw new OpError(409, `You can keep up to ${MOST_SAVED} — delete one first`)
  const n = saved.length + 1
  s.saved = [...saved, { ...d, id: newId(), name: name.trim().slice(0, 80) || `Arrangement ${n}`, savedAt: Date.now() }]
}

export function removeArrangement(s: PublicSession, actor: Actor, id: string) {
  if (!actor.isHost) throw new OpError(403, 'Only hosts can delete saved arrangements')
  s.saved = (s.saved ?? []).filter((x) => x.id !== id)
}

// ---------- feedback ----------

/** A member's feedback once the roster is final; saving again replaces it. */
export function saveFeedback(s: PublicSession, actor: Actor, f: Pick<Feedback, 'ratings' | 'text' | 'hostText' | 'anonymous'>) {
  if (!actor.memberId) throw new OpError(401, 'Log in to give feedback')
  if (s.schedule?.status !== 'final') throw new OpError(409, 'Feedback opens once the roster is final')
  const ids = new Set<string>(FEEDBACK_QUESTIONS.map((q) => q.id))
  const ratings = Object.fromEntries(
    Object.entries(f.ratings).filter(([k, v]) => ids.has(k) && Number.isInteger(v) && v >= 1 && v <= 5),
  )
  const text = f.text.trim().slice(0, 2000)
  const hostText = (f.hostText ?? '').trim().slice(0, 2000)
  if (!Object.keys(ratings).length && !text && !hostText) throw new OpError(400, 'Rate something or write a comment first')
  const entry: Feedback = { memberId: actor.memberId, ratings, text, ...(hostText ? { hostText } : {}), ...(f.anonymous ? { anonymous: true } : {}), at: Date.now() }
  s.feedback = [...(s.feedback ?? []).filter((x) => x.memberId !== actor.memberId), entry]
}

/** Hosts see everyone's (anonymous ones without the name); a member sees only their own. */
export const visibleFeedback = (s: PublicSession, actor: Actor): Feedback[] =>
  (s.feedback ?? []).flatMap((f) =>
    actor.memberId === f.memberId ? [f] : actor.isHost ? [f.anonymous ? { ...f, memberId: '' } : f] : [],
  )

// ---------- swaps ----------

type Place = { date: string; shiftId: string; requirementId: string }

/** Where a member's place sits in a roster: a position, or (requirementId = STUDENT_SLOT) a student spot. */
function findPlace(r: Roster, memberId: string, x: Place, skip?: { list: 'a' | 's'; i: number }) {
  if (x.requirementId === STUDENT_SLOT) {
    const i = r.students.findIndex((a, k) => !(skip?.list === 's' && skip.i === k) && a.memberId === memberId && a.date === x.date && a.shiftId === x.shiftId)
    return i < 0 ? null : { list: 's' as const, i }
  }
  const i = r.assignments.findIndex(
    (a, k) => !(skip?.list === 'a' && skip.i === k) && a.memberId === memberId && a.date === x.date && a.shiftId === x.shiftId && a.requirementId === x.requirementId,
  )
  return i < 0 ? null : { list: 'a' as const, i }
}

function ownsShift(s: PublicSession, memberId: string, x: Place) {
  return Boolean(s.schedule && findPlace(s.schedule, memberId, x))
}

/** The roster with a swap applied (the asker's place goes to the offerer, and the offered place, if any, to the asker). */
export function applySwapPreview<R extends Roster>(roster: R, swap: SwapRequest, offerId: string): R {
  const offer = swap.offers.find((o) => o.id === offerId)
  if (!offer) return roster
  const out = { ...roster, assignments: roster.assignments.map((a) => ({ ...a })), students: roster.students.map((a) => ({ ...a })) }
  const set = (p: { list: 'a' | 's'; i: number }, memberId: string) => {
    if (p.list === 'a') out.assignments[p.i].memberId = memberId
    else out.students[p.i].memberId = memberId
  }
  const take = findPlace(roster, swap.memberId, swap)
  const give = offer.give ? findPlace(roster, offer.memberId, offer.give, take ?? undefined) : null
  if (take) set(take, offer.memberId)
  if (give) set(give, swap.memberId)
  return out
}

export function requestSwap(
  s: PublicSession,
  actor: Actor,
  body: { date: string; shiftId: string; requirementId: string; note: string },
): SwapRequest {
  if (!actor.memberId) throw new OpError(401, 'Log in to ask for a swap')
  if (!s.schedule) throw new OpError(409, 'There is no roster yet')
  if (!ownsShift(s, actor.memberId, body)) throw new OpError(409, 'That shift isn’t yours in the current roster')
  if (s.swaps.some((x) => x.memberId === actor.memberId && x.date === body.date && x.shiftId === body.shiftId && (x.status === 'open' || x.status === 'agreed'))) {
    throw new OpError(409, 'You already asked to swap that shift')
  }
  const req: SwapRequest = {
    id: newId(),
    memberId: actor.memberId,
    date: body.date,
    shiftId: body.shiftId,
    requirementId: body.requirementId,
    note: body.note.slice(0, 500),
    status: 'open',
    offers: [],
    createdAt: Date.now(),
  }
  s.swaps = [...s.swaps.slice(-299), req]
  return req
}

export type SwapAction =
  | { action: 'offer'; give?: { date: string; shiftId: string; requirementId: string } }
  | { action: 'withdraw' }
  | { action: 'accept'; offerId: string }
  | { action: 'approve' }
  | { action: 'decline' }
  | { action: 'cancel' }

export function actOnSwap(s: PublicSession, actor: Actor, swapId: string, a: SwapAction) {
  const swap = s.swaps.find((x) => x.id === swapId)
  if (!swap) throw new OpError(404, 'No such swap request')
  const live = swap.status === 'open' || swap.status === 'agreed'
  switch (a.action) {
    case 'offer': {
      if (!actor.memberId) throw new OpError(401, 'Log in to offer')
      if (actor.memberId === swap.memberId) throw new OpError(409, 'You can’t take your own shift')
      if (swap.status !== 'open') throw new OpError(409, 'This request is no longer open')
      if (a.give && !ownsShift(s, actor.memberId, a.give)) throw new OpError(409, 'The shift you offered isn’t yours')
      swap.offers = [
        ...swap.offers.filter((o) => o.memberId !== actor.memberId),
        { id: newId(), memberId: actor.memberId, ...(a.give ? { give: a.give } : {}), createdAt: Date.now() },
      ]
      return
    }
    case 'withdraw':
      if (swap.status !== 'open') throw new OpError(409, 'This request is no longer open')
      swap.offers = swap.offers.filter((o) => o.memberId !== actor.memberId)
      return
    case 'accept':
      if (actor.memberId !== swap.memberId) throw new OpError(403, 'Only the person who asked can accept')
      if (swap.status !== 'open') throw new OpError(409, 'This request is no longer open')
      if (!swap.offers.some((o) => o.id === a.offerId)) throw new OpError(404, 'No such offer')
      swap.acceptedOfferId = a.offerId
      swap.status = 'agreed'
      return
    case 'approve': {
      if (!actor.isHost) throw new OpError(403, 'Only the host can approve swaps')
      if (swap.status !== 'agreed') throw new OpError(409, 'Both people need to agree first')
      const offer = swap.offers.find((o) => o.id === swap.acceptedOfferId)!
      const sched = s.schedule
      if (!sched || !ownsShift(s, swap.memberId, swap) || (offer.give && !ownsShift(s, offer.memberId, offer.give))) {
        throw new OpError(409, 'The roster changed since this swap was agreed; it can no longer be applied')
      }
      s.schedule = { ...applySwapPreview(sched, swap, offer.id), presenters: sched.presenters.map((p) => ({ ...p })) }
      // A presentation drawn from a traded shift goes with it (e.g. the morning round after that night).
      followShifts(s.config, [...sched.assignments, ...sched.students], [...s.schedule.assignments, ...s.schedule.students], s.schedule.presenters, [swap.memberId, offer.memberId], sched.pinned)
      swap.status = 'approved'
      swap.resolvedAt = Date.now()
      return
    }
    case 'decline':
      if (!actor.isHost) throw new OpError(403, 'Only the host can decline swaps')
      if (!live) throw new OpError(409, 'This request is closed')
      swap.status = 'declined'
      swap.resolvedAt = Date.now()
      return
    case 'cancel':
      if (!actor.isHost && actor.memberId !== swap.memberId) throw new OpError(403, 'Only the person who asked can cancel')
      if (!live) throw new OpError(409, 'This request is closed')
      swap.status = 'cancelled'
      swap.resolvedAt = Date.now()
      return
  }
}

// ---------- trades Wayneday suggests (premade roster) ----------

type Spot = { date: string; shiftId: string; requirementId?: string }
const sameSpot = (a: Spot, b: Spot) => a.date === b.date && a.shiftId === b.shiftId && (a.requirementId ?? '') === (b.requirementId ?? '')
/** Where a member holds this spot in the roster's students (not one of the `skip` indexes). */
const heldAt = (r: Roster, memberId: string, x: Spot, skip: number[] = []) => r.students.findIndex((a, i) => !skip.includes(i) && a.memberId === memberId && sameSpot(a, x))

/** Does each move still fit the roster: every giver holds what they give, and every shift taken is given by someone in it? */
function tradeFits(r: Roster, moves: TradeProposal['moves']) {
  const used: number[] = []
  for (const m of moves) {
    const i = heldAt(r, m.memberId, m.from, used)
    if (i < 0) return null
    used.push(i)
  }
  if (!moves.every((m) => moves.some((o) => o.memberId !== m.memberId && sameSpot(o.from, m.to)))) return null
  return used
}

/** The students with a trade made: each shift given goes to whoever in the trade takes it (null when it doesn't fit). */
function withTrade(students: StudentAssignment[], moves: TradeProposal['moves']): StudentAssignment[] | null {
  const cells = tradeFits({ assignments: [], students, presenters: [] }, moves)
  if (!cells) return null
  const out = students.map((a) => ({ ...a }))
  moves.forEach((m, k) => {
    const taker = moves.find((o) => sameSpot(o.to, m.from) && o.memberId !== m.memberId)!
    out[cells[k]].memberId = taker.memberId
  })
  return out
}

/**
 * The roster everyone answers on and trades from, with a premade roster: the school's roster (as in Setup) with the
 * trades already approved made on it, in the order they were approved. Nothing needs to be published for it.
 */
export function workingStudents(s: Pick<PublicSession, 'config' | 'schedule' | 'trades'>): StudentAssignment[] {
  let cur = (s.config.baseline?.students ?? s.schedule?.students ?? []).map((a) => ({ ...a }))
  const done = (s.trades ?? []).filter((x) => x.status === 'done').sort((a, b) => (a.resolvedAt ?? 0) - (b.resolvedAt ?? 0))
  for (const tr of done) cur = withTrade(cur, tr.moves) ?? cur
  return cur
}

/**
 * The roster as it will be once the trades everyone already agreed to (not yet approved) are made: new trades are
 * found on it, so they don't fight the agreed ones.
 */
export function plannedStudents(s: Pick<PublicSession, 'config' | 'schedule' | 'trades'>): StudentAssignment[] {
  let cur = workingStudents(s)
  for (const tr of (s.trades ?? []).filter((x) => x.status === 'agreed')) cur = withTrade(cur, tr.moves) ?? cur
  return cur
}

/**
 * The roster if every open trade went through too (suggested or agreed, oldest first; one that no longer fits after
 * the others is skipped): what everyone would work if all said yes.
 */
export function projectedStudents(s: Pick<PublicSession, 'config' | 'schedule' | 'trades'>): StudentAssignment[] {
  let cur = plannedStudents(s)
  const open = (s.trades ?? []).filter((x) => x.status === 'suggested').sort((a, b) => a.createdAt - b.createdAt)
  for (const tr of open) cur = withTrade(cur, tr.moves) ?? cur
  return cur
}

/**
 * Shifts in trades still waiting for approval, as lock keys on the roster with the agreed trades made
 * (plannedStudents): a shift in one can't go into another trade until it's done or dropped. `skipReplaceable`
 * leaves out Wayneday's recommendations nobody has approved yet (a new recommendation replaces those).
 */
export function pendingKeys(s: Pick<PublicSession, 'trades'>, opts: { skipReplaceable?: boolean } = {}): string[] {
  const out: string[] = []
  for (const tr of s.trades ?? []) {
    if (tr.status !== 'suggested' && tr.status !== 'agreed') continue
    if (opts.skipReplaceable && replaceable(tr)) continue
    // An agreed trade is already made in plannedStudents: each person now holds what they take.
    for (const m of tr.moves) out.push(lockKey.student({ ...(tr.status === 'agreed' ? m.to : m.from), memberId: m.memberId }))
  }
  return out
}

/**
 * Shifts people have already promised in a trade waiting for others (they approved it): locked ⏳ for them, so they
 * can't contradict themselves. Others can still ask them for one; they then choose which trade to approve.
 */
export function committedKeys(s: Pick<PublicSession, 'trades'>, memberId?: string): string[] {
  const out: string[] = []
  for (const tr of s.trades ?? []) {
    if (tr.status !== 'suggested' && tr.status !== 'agreed') continue
    for (const m of tr.moves) {
      if (memberId && m.memberId !== memberId) continue
      if (tr.agreed.includes(m.memberId)) out.push(lockKey.student({ ...(tr.status === 'agreed' ? m.to : m.from), memberId: m.memberId }))
    }
  }
  return out
}

/** Other open trades this person approved that give away a shift they'd give in this one (approving both contradicts). */
export function approvalClashes(s: Pick<PublicSession, 'trades'>, memberId: string, tr: TradeProposal): TradeProposal[] {
  const mine = tr.moves.find((m) => m.memberId === memberId)
  if (!mine) return []
  return (s.trades ?? []).filter(
    (o) => o.id !== tr.id && o.status === 'suggested' && o.agreed.includes(memberId) && o.moves.some((m) => m.memberId === memberId && sameSpotOf(m.from, mine.from)),
  )
}
const sameSpotOf = (a: StudentAssignment, b: StudentAssignment) => a.date === b.date && a.shiftId === b.shiftId && (a.requirementId ?? '') === (b.requirementId ?? '')

/** Wayneday's recommendation that nobody in it has approved yet: a new recommendation replaces it. */
const replaceable = (tr: TradeProposal) => tr.status === 'suggested' && !tr.by && tr.agreed.length === 0

/** Does a trade fit the roster everyone answers on, or that roster once the agreed trades are made? */
function fitsNowOrPlanned(s: PublicSession, moves: TradeProposal['moves']) {
  const roster = (students: StudentAssignment[]) => ({ assignments: [], students, presenters: [] })
  return Boolean(tradeFits(roster(workingStudents(s)), moves) || tradeFits(roster(plannedStudents(s)), moves))
}

/** The first person a trade takes below a host's minimum of a kind of shift (on the roster as it stands), in words. */
function breaksMinimum(s: PublicSession, moves: TradeProposal['moves']): string | null {
  if (!s.config.minShifts?.length) return null
  const now = workingStudents(s)
  const after = withTrade(now, moves) ?? withTrade(plannedStudents(s), moves)
  if (!after) return null
  const short = takenBelow(s.config, now, after)
  return short.length ? shortText(s.config, short[0]) : null
}

const copyMoves = (moves: TradeProposal['moves']) => moves.map((m) => ({ memberId: m.memberId, from: { ...m.from }, to: { ...m.to } }))
const validMoves = (moves: TradeProposal['moves'], most: number) =>
  moves.length >= 2 && moves.length <= most && new Set(moves.map((m) => m.memberId)).size === moves.length

/**
 * Hosts: send Wayneday's suggested trades to the people in them. Its earlier suggestions nobody acted on are
 * replaced; trades someone proposed, and those already agreed or done, stay.
 */
export function suggestTrades(s: PublicSession, actor: Actor, trades: TradeProposal['moves'][]) {
  if (!actor.isHost) throw new OpError(403, 'Only the host can send suggested trades')
  if (!s.config.baseline && !s.schedule) throw new OpError(409, 'Publish the roster first')
  const fresh: TradeProposal[] = []
  // Shifts already in trades someone proposed or approved stay out of new recommendations (they'd contradict them).
  const pending = new Set(pendingKeys(s, { skipReplaceable: true }))
  for (const moves of trades.slice(0, 100)) {
    if (!validMoves(moves, 12)) throw new OpError(400, 'A trade is between 2–12 different people')
    if (!fitsNowOrPlanned(s, moves)) throw new OpError(409, 'A suggested trade no longer fits the roster; suggest again')
    if (breaksMinimum(s, moves)) continue
    if (moves.some((m) => pending.has(lockKey.student({ ...m.from, memberId: m.memberId })))) continue
    fresh.push({ id: newId(), moves: copyMoves(moves), agreed: [], status: 'suggested', createdAt: Date.now() })
  }
  const kept = (s.trades ?? []).filter((x) => !replaceable(x))
  s.trades = [...kept, ...fresh].slice(-300)
  return fresh
}

/** The same trade: the same people giving and taking the same shifts. */
export const sameMoves = (a: TradeProposal['moves'], b: TradeProposal['moves']) => {
  const key = (ms: TradeProposal['moves']) =>
    ms
      .map((m) => `${m.memberId}>${m.from.date}|${m.from.shiftId}|${m.from.requirementId ?? ''}>${m.to.date}|${m.to.shiftId}|${m.to.requirementId ?? ''}`)
      .sort()
      .join(';')
  return key(a) === key(b)
}

/**
 * Anyone in a trade (or a host) proposes it, e.g. one the trade finder found: it goes to the others in it, who agree
 * or say no, and a host approves it like any other. The person proposing has agreed already.
 */
export function proposeTrade(s: PublicSession, actor: Actor, moves: TradeProposal['moves']): TradeProposal {
  if (!s.config.baseline) throw new OpError(409, 'Trades are for a premade roster')
  const mine = Boolean(actor.memberId && moves.some((m) => m.memberId === actor.memberId))
  if (!mine && !actor.isHost) throw new OpError(403, 'You can only propose trades you’re in')
  if (!validMoves(moves, 3)) throw new OpError(400, 'A trade is between 2–3 different people')
  if (!fitsNowOrPlanned(s, moves)) throw new OpError(409, 'This trade no longer fits the roster')
  const below = breaksMinimum(s, moves)
  if (below) throw new OpError(409, below)
  const live = (s.trades ?? []).filter((x) => x.status === 'suggested' || x.status === 'agreed')
  const same = live.find((x) => sameMoves(x.moves, moves))
  // Someone who already approved another trade with their shift can't propose a second one with it (that would
  // contradict it); others in it may be asked all the same: they choose which to approve.
  if (!same && mine) {
    const promised = new Set(committedKeys(s, actor.memberId!))
    if (moves.some((m) => m.memberId === actor.memberId && promised.has(lockKey.student({ ...m.from, memberId: m.memberId })))) {
      throw new OpError(409, 'You’ve approved another trade with this shift: take that approval back first')
    }
  }
  const by = actor.memberId && mine ? actor.memberId : 'host'
  if (!same && live.filter((x) => x.by === by).length >= 30) throw new OpError(429, 'Too many open proposals; wait for answers first')
  const tr = same ?? { id: newId(), moves: copyMoves(moves), agreed: [], status: 'suggested' as const, by, createdAt: Date.now() }
  if (mine) tr.agreed = [...new Set([...tr.agreed, actor.memberId!])]
  tr.status = tr.moves.every((m) => tr.agreed.includes(m.memberId)) ? 'agreed' : 'suggested'
  if (!same) s.trades = [...(s.trades ?? []), tr].slice(-300)
  if (tr.status === 'agreed') {
    tr.auto = true
    makeTrade(s, tr)
  }
  return tr
}

/**
 * Hosts: a trade already made in person (everyone in it agreed outside Wayneday): recorded as done straight away, so
 * everyone answers and trades on the roster with it made. An open trade with the same moves is closed as done.
 */
export function recordTrade(s: PublicSession, actor: Actor, moves: TradeProposal['moves']): TradeProposal {
  if (!actor.isHost) throw new OpError(403, 'Only the host can record a trade made in person')
  if (!s.config.baseline) throw new OpError(409, 'Trades are for a premade roster')
  if (!validMoves(moves, 12)) throw new OpError(400, 'A trade is between 2–12 different people')
  if (!withTrade(workingStudents(s), moves)) throw new OpError(409, 'This trade doesn’t fit the roster as it stands')
  const now = Date.now()
  const open = (s.trades ?? []).find((x) => (x.status === 'suggested' || x.status === 'agreed') && sameMoves(x.moves, moves))
  const tr: TradeProposal = open ?? { id: newId(), moves: copyMoves(moves), agreed: [], status: 'done', by: 'host', createdAt: now }
  tr.agreed = tr.moves.map((m) => m.memberId)
  tr.status = 'done'
  tr.inPerson = true
  tr.resolvedAt = now
  if (!open) s.trades = [...(s.trades ?? []), tr].slice(-300)
  const sched = s.schedule
  const published = sched && withTrade(sched.students, tr.moves)
  if (sched && published) s.schedule = { ...sched, students: published, presenters: sched.presenters.map((p) => ({ ...p })) }
  const fresh = { assignments: [], students: workingStudents(s), presenters: [] }
  for (const o of s.trades ?? []) {
    if ((o.status === 'suggested' || o.status === 'agreed') && !tradeFits(fresh, o.moves)) {
      o.status = 'stale'
      o.resolvedAt = now
    }
  }
  return tr
}

// ---------- the trade board (premade roster) ----------

/** Done by itself: the shift wanted out was traded away, or the shift wanted was traded in. */
export function postDone(s: Pick<PublicSession, 'config' | 'schedule' | 'trades'>, p: TradePost, students = workingStudents(s)): boolean {
  const holds = students.some((x) => x.memberId === p.memberId && x.date === p.date && x.shiftId === p.shiftId && (p.kind === 'in' || !p.requirementId || x.requirementId === p.requirementId))
  return p.kind === 'out' ? !holds : holds
}

/** The posts still up: not taken down and not done by a trade. */
export function openPosts(s: Pick<PublicSession, 'config' | 'schedule' | 'trades' | 'posts'>): TradePost[] {
  const students = workingStudents(s)
  return (s.posts ?? []).filter((p) => !p.closedAt && !postDone(s, p, students))
}

export interface PostInput {
  memberId: string
  kind: 'out' | 'in'
  date: string
  shiftId: string
  text?: string
}

/**
 * Announce a shift on the trade board: one they hold and want to trade out, or one someone else holds that they'd
 * like. It goes into their answers too (marked ! to trade out / a shift to trade in), so Wayneday's trades and the
 * trade finder count it. Announcing the same shift again only updates the line.
 */
export function postTrade(s: PublicSession, actor: Actor, input: PostInput): TradePost {
  if (!s.config.baseline) throw new OpError(409, 'The trade board is for a premade roster')
  const memberId = input.memberId
  if (!actor.isHost && actor.memberId !== memberId) throw new OpError(403, 'You can only announce your own shifts')
  if (!s.config.members.some((m) => m.id === memberId && m.type === 'student')) throw new OpError(404, 'No such student')
  const now = workingStudents(s)
  const mine = now.find((x) => x.memberId === memberId && x.date === input.date && x.shiftId === input.shiftId)
  if (input.kind === 'out' && !mine) throw new OpError(409, 'That isn’t one of your shifts now')
  if (input.kind === 'in' && mine) throw new OpError(409, 'You already have that shift')
  if (input.kind === 'in' && !now.some((x) => x.date === input.date && x.shiftId === input.shiftId)) throw new OpError(409, 'Nobody is on that shift')
  const text = (input.text ?? '').trim().slice(0, 140)
  const open = openPosts(s)
  const same = open.find((p) => p.memberId === memberId && p.kind === input.kind && p.date === input.date && p.shiftId === input.shiftId)
  if (same) {
    same.text = text || undefined
    return same
  }
  if (open.filter((p) => p.memberId === memberId).length >= 20) throw new OpError(429, 'Too many announcements; take some down first')
  const post: TradePost = { id: newId(), memberId, kind: input.kind, date: input.date, shiftId: input.shiftId, ...(mine && input.kind === 'out' ? { requirementId: mine.requirementId } : {}), ...(text ? { text } : {}), createdAt: Date.now() }
  // Keep the board short: posts taken down or done long ago drop off.
  s.posts = [...(s.posts ?? []), post].slice(-300)
  const r = s.responses[memberId] ?? { ...DEFAULT_RESPONSE, updatedAt: 0 }
  let next: MemberResponse = { ...r, locks: r.locks.filter((l) => !(l.date === input.date && l.shiftId === input.shiftId)) }
  if (input.kind === 'out' && !markOn(next, input.date, input.shiftId)) next = setMark(next, input.date, input.shiftId, 1)
  if (input.kind === 'in' && !(next.wants ?? []).some((w) => w.date === input.date && w.shiftId === input.shiftId)) next = { ...next, wants: [...(next.wants ?? []), { date: input.date, shiftId: input.shiftId }] }
  s.responses[memberId] = { ...next, updatedAt: Date.now() }
  return post
}

/** Take a post down (its author or a host). */
export function closePost(s: PublicSession, actor: Actor, id: string) {
  const p = (s.posts ?? []).find((x) => x.id === id)
  if (!p) throw new OpError(404, 'No such announcement')
  if (!actor.isHost && actor.memberId !== p.memberId) throw new OpError(403, 'This announcement isn’t yours')
  p.closedAt = Date.now()
}

export type TradeAction = 'agree' | 'unagree' | 'decline' | 'approve' | 'undo' | 'switch'

/**
 * Make a trade: on the roster everyone answers on (the school's with approved trades) and on the published roster
 * when it fits there; trades that no longer fit go stale. False when the roster changed so it can't be made.
 */
function makeTrade(s: PublicSession, tr: TradeProposal): boolean {
  const below = breaksMinimum(s, tr.moves)
  if (below) throw new OpError(409, below)
  if (!withTrade(workingStudents(s), tr.moves)) {
    tr.status = 'stale'
    tr.resolvedAt = Date.now()
    return false
  }
  tr.status = 'done'
  tr.resolvedAt = Date.now()
  const sched = s.schedule
  const published = sched && withTrade(sched.students, tr.moves)
  if (sched && published) {
    s.schedule = { ...sched, students: published, presenters: sched.presenters.map((p) => ({ ...p })) }
    // A presentation drawn from a traded shift goes with it (between the two in a two-way trade).
    if (tr.moves.length === 2) {
      followShifts(s.config, [...sched.assignments, ...sched.students], [...s.schedule.assignments, ...s.schedule.students], s.schedule.presenters, [tr.moves[0].memberId, tr.moves[1].memberId], sched.pinned)
    }
  }
  staleOthers(s)
  return true
}

/** Open trades that touch a shift that just moved no longer fit. */
function staleOthers(s: PublicSession) {
  const now = { assignments: [], students: workingStudents(s), presenters: [] }
  for (const o of s.trades ?? []) {
    if ((o.status === 'suggested' || o.status === 'agreed') && !tradeFits(now, o.moves)) {
      o.status = 'stale'
      o.resolvedAt = Date.now()
    }
  }
}

/** The moves that undo a trade: everyone gives back what they took and takes back what they gave. */
const reverse = (moves: TradeProposal['moves']) => moves.map((m) => ({ memberId: m.memberId, from: { ...m.to, memberId: m.memberId }, to: { ...m.from, memberId: m.memberId } }))

export function actOnTrade(s: PublicSession, actor: Actor, id: string, action: TradeAction) {
  const tr = (s.trades ?? []).find((x) => x.id === id)
  if (!tr) throw new OpError(404, 'No such trade')
  const mine = Boolean(actor.memberId && tr.moves.some((m) => m.memberId === actor.memberId))
  const live = tr.status === 'suggested' || tr.status === 'agreed'
  switch (action) {
    case 'switch':
    case 'agree':
    case 'unagree':
      if (!mine) throw new OpError(403, 'This trade isn’t yours')
      if (!live) throw new OpError(409, 'This trade is closed')
      if (action !== 'unagree') {
        // Approving two trades that give away the same shift contradicts: switch takes the other approval back.
        const clash = approvalClashes(s, actor.memberId!, tr)
        if (clash.length && action === 'agree') throw new OpError(409, 'You’ve approved another trade with this shift: switch to this one, or take that approval back first')
        for (const o of clash) o.agreed = o.agreed.filter((x) => x !== actor.memberId)
      }
      tr.agreed = action !== 'unagree' ? [...new Set([...tr.agreed, actor.memberId!])] : tr.agreed.filter((x) => x !== actor.memberId)
      tr.status = tr.moves.every((m) => tr.agreed.includes(m.memberId)) ? 'agreed' : 'suggested'
      // Everyone in it approved: it's made at once (hosts are told, and can undo it).
      if (tr.status === 'agreed') {
        tr.auto = true
        if (!makeTrade(s, tr)) throw new OpError(409, 'The roster changed since this trade was suggested; it can no longer be made')
      }
      return
    case 'decline':
      if (!mine && !actor.isHost) throw new OpError(403, 'This trade isn’t yours')
      if (!live) throw new OpError(409, 'This trade is closed')
      tr.status = 'declined'
      tr.declinedBy = actor.memberId && mine ? actor.memberId : 'host'
      tr.resolvedAt = Date.now()
      return
    case 'approve': {
      // Trades agreed before they were made automatically (or by everyone at once): a host makes them.
      if (!actor.isHost) throw new OpError(403, 'Only the host can approve trades')
      if (tr.status !== 'agreed') throw new OpError(409, 'Everyone in the trade needs to agree first')
      if (!makeTrade(s, tr)) throw new OpError(409, 'The roster changed since this trade was agreed; it can no longer be applied')
      return
    }
    case 'undo': {
      // A host overrides a trade that was made: everyone gets back what they gave, if nobody traded those shifts on.
      if (!actor.isHost) throw new OpError(403, 'Only a host can undo a trade')
      if (tr.status !== 'done') throw new OpError(409, 'Only a trade that was made can be undone')
      const back = reverse(tr.moves)
      if (!withTrade(workingStudents(s), back)) throw new OpError(409, 'Someone has traded these shifts on since; undo that trade first')
      tr.status = 'undone'
      tr.resolvedAt = Date.now()
      const sched = s.schedule
      const published = sched && withTrade(sched.students, back)
      if (sched && published) s.schedule = { ...sched, students: published, presenters: sched.presenters.map((p) => ({ ...p })) }
      staleOthers(s)
      return
    }
  }
}

/** The roster as it would be if this swap (with this offer) were applied. */
// ---------- joining ----------

export function createJoin(s: PublicSession, name: string, type: MemberType): JoinRequest {
  const clean = name.trim().slice(0, 60)
  if (!clean) throw new OpError(400, 'Enter your name')
  const req: JoinRequest = { id: newId(), name: clean, type, status: 'pending', createdAt: Date.now() }
  s.joinRequests = [...s.joinRequests.slice(-99), req]
  return req
}

/** Approve by linking to an existing person (`memberId`) or adding a new one. Returns the member id. */
export function decideJoin(s: PublicSession, actor: Actor, id: string, approve: boolean, memberId?: string): string | null {
  if (!actor.isHost) throw new OpError(403, 'Only the host can approve people')
  const req = s.joinRequests.find((r) => r.id === id)
  if (!req || req.status !== 'pending') throw new OpError(404, 'No pending request')
  if (!approve) {
    req.status = 'rejected'
    return null
  }
  let target = memberId
  if (target) {
    if (!s.config.members.some((m) => m.id === target)) throw new OpError(404, 'No such person')
  } else {
    target = newId()
    s.config.members = [...s.config.members, { id: target, name: req.name, type: req.type, jobs: [] }]
  }
  req.status = 'approved'
  req.memberId = target
  if (!s.claimed.includes(target)) s.claimed = [...s.claimed, target]
  return target
}
