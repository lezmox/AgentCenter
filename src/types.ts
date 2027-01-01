/** A picture of the project: its file, when it was made, and its own size. */
export type Photo = { path: string; at: number; width: number; height: number }

/** One stretch of the project's road map, with the hours of work it is estimated at. */
export type Stretch = {
  name: string
  state: 'fertig' | 'läuft' | 'abnahme' | 'offen'
  hours?: [number, number]
  steps: { name: string; isDone: boolean }[]
}
export type Roadmap = { goal: string; stretches: Stretch[] }

/** The cards of the panel, by what they show. */
export type CardId = 'live' | 'ask' | 'agents' | 'photo' | 'way'

export type Phase = 'bereit' | 'wartet' | 'denkt' | 'schreibt' | 'tool' | 'freigabe'

export type Call = {
  id: string
  tool: string
  detail: string
  agentId?: string
  startedAt: number
  endedAt?: number
  state: 'läuft' | 'ok' | 'fehler' | 'abgelehnt'
}

export type Step = {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
  startedAt?: number
  endedAt?: number
  // Finished before the person's newest task: no longer listed.
  isPast?: true
  // What the agent's own table says of it, such as '127 passed, 10 failed', and whether that is bad news.
  result?: string
  isBad?: true
}

/** A command that runs on while the agent does something else. */
export type Job = { id: string; title: string; startedAt: number; endedAt?: number; state: 'läuft' | 'ok' | 'fehler' }

/** The subject an agent works in, which dresses its figure. */
export type Role =
  | 'chef' | 'suche' | 'code' | 'test' | 'plan' | 'design' | 'grafik' | 'ton' | 'text' | 'daten' | 'spiel' | 'technik' | 'allround'

// The optional fields are absent in what an earlier version stored.
export type Agent = {
  id: string
  description: string
  model: string
  startedAt: number
  endedAt?: number
  state: 'läuft' | 'fertig' | 'fehler'
  last: string
  type?: string
  role?: Role
  // Its number among those of the same trade in this task, from 1.
  nr?: number
  // The newest thing it wrote, in one line.
  said?: string
  // The task as given, and the first line of the report it handed in.
  task?: string
  report?: string
  // Finished before the person's newest task: no longer listed.
  isPast?: true
}

export type Mood = 'arbeitet' | 'denkt' | 'kaffee' | 'fragt' | 'fertig' | 'fehler' | 'schläft'

/** One line of the panel: somebody at work, with what is drawn of them. */
export type Row = {
  id: string
  role: Role
  mood: Mood
  // Its trade, what it is doing right now, and what that is for.
  name: string
  doing: string
  note: string
  clock: string
  // How long it has been at it, in milliseconds, while its clock runs.
  ticks?: number
  rest: { ms?: number; share?: number }
}

/** A line beneath those at work: an agent or a step of the plan, through or still to come. */
export type Item = {
  id: string
  title: string
  state: 'fertig' | 'fehler' | 'offen'
  clock: string
  // Set where a click has something to show.
  agentId?: string
}

export type Status = {
  phase: Phase
  prompt: string
  // The newest thing the agent wrote in this turn, in one line.
  said?: string
  // All it wrote on the way to this task's end, one line each: its steps, where it keeps no list.
  story?: { text: string; at: number }[]
  turnStartedAt: number
  turnEndedAt?: number
  calls: number
  outcome: string
  // The plan's finished steps as the turn began, and when one was last finished.
  stepsBefore?: number
  stepAt?: number
  // The agent whose call waits for approval; absent for the main conversation's.
  askedBy?: string
}
