// What a session is doing, read from Claude Code's transcripts: fed line by line, no files and no clock of its own.
// The files of the main conversation and of its agents arrive in any order, so an agent's ends and new starts are
// weighed by their own times, not by when they are read.
import type { Agent, Call, Status, Step, Suggestion } from './types'
import { nameOfAgent, nextNr, progressIn, reportIn, roleOf, stampSteps, suggestionsIn } from './agents'
import { isBookkeeping, nameOf } from './draw'

export type SessionState = { status: Status; calls: Call[]; plan: Step[]; agents: Agent[]; suggestions: Suggestion[]; model: string }
export type Transcript = {
  /** One line of `<projects>/<slug>/<sessionId>.jsonl`. */
  main(line: string): void
  /** One line of `<projects>/<slug>/<sessionId>/subagents/agent-<agentId>.jsonl`. */
  sub(agentId: string, line: string): void
  /** The content of `agent-<agentId>.meta.json`, again whenever it changes. */
  meta(agentId: string, json: string): void
  state(): SessionState
}

type Json = Record<string, unknown>
type Entry = {
  type: string
  at: number
  message: Json
  blocks: Json[]
  text: string
  origin?: string
  isMeta: boolean
  isError: boolean
  isRejected: boolean
  result: Json
}
type Run = {
  agent: Agent
  // The call that started its current run, which the end of that run names.
  callId: string
  isLinked: boolean
  // When each of its runs began, when the one before this ended, and when it last wrote something.
  starts: number[]
  endedBefore: number
  seenAt: number
  said: string
  saidId: unknown
  handedIn?: string
  isFinished: boolean
}

const CALLS = 100
const AGENTS = 30
const OUTCOME: Record<string, string> = {
  end_turn: 'fertig', stop_sequence: 'fertig', max_tokens: 'fertig', model_context_window_exceeded: 'fertig', refusal: 'abgelehnt',
}
const BRIEF = "\n\n---\n(Added by the user's own AgentCenter panel"
const INTERRUPTED = '[Request interrupted by user'
// What the app itself runs, such as /compact: no turn follows. A command for the model has `<command-message>` first.
const LOCAL = /^<(?:command-name|local-command|bash-)/

const isObject = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x)
const objectOf = (x: unknown): Json => (isObject(x) ? x : {})
const str = (x: unknown): string => (typeof x === 'string' ? x : '')
const textOf = (content: unknown): string =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.map(b => str(objectOf(b).text)).filter(Boolean).join('\n') : ''

// One clean line.
const short = (s: string, max: number): string => {
  const one = [...s.slice(0, max * 8).replace(/[\s\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}]+/gu, ' ').trim()]
  return one.length > max ? `${one.slice(0, max - 1).join('')}…` : one.join('')
}

// The one argument of a call that says what it is doing.
const describe = (input: Json): string => {
  const path = str(input.file_path) || str(input.notebook_path)
  if (path) return short(path.split(/[\\/]/).slice(-2).join('/'), 90)
  return short(['description', 'command', 'pattern', 'query', 'url', 'skill', 'title', 'subject'].map(k => str(input[k])).find(Boolean) ?? '', 90)
}

const statusOf = (x: unknown): Step['status'] => (x === 'completed' || x === 'in_progress' ? x : 'pending')
const stepsFrom = (items: unknown[]): Step[] =>
  items.slice(0, 40).map(x => ({ content: short(String(objectOf(x).content ?? ''), 120), status: statusOf(objectOf(x).status) }))

// Keeps the plan in step with the desktop app's task list and the todo tool.
const planFrom = (prev: Step[], tool: string, input: Json): Step[] => {
  if (tool === 'TodoWrite' && Array.isArray(input.todos)) return stepsFrom(input.todos)
  // The app checks its list off when the turn is wrapped up.
  if (tool === 'mcp__ccd_turn__wrap_up') return prev.map(s => ({ ...s, status: 'completed' }))
  if (tool !== 'mcp__ccd_turn__update_plan') return prev
  if (Array.isArray(input.items)) return stepsFrom(input.items)
  const list = prev.map(s => ({ ...s }))
  if (input.advance === true) {
    const current = list.find(s => s.status === 'in_progress')
    if (current) current.status = 'completed'
    const after = list.find(s => s.status === 'pending')
    if (after) after.status = 'in_progress'
  }
  const done: unknown[] = Array.isArray(input.done) ? input.done : []
  list.forEach((s, i) => {
    if (done.includes(i + 1)) s.status = 'completed'
    if (input.start === i + 1) s.status = 'in_progress'
  })
  return list
}

const doneIn = (list: Step[]): number => list.filter(x => x.status === 'completed').length

/** What the person typed, without what the app wraps around it. */
const promptIn = (text: string): string => {
  const command = /<command-name>([^<]*)<\/command-name>/.exec(text)
  if (command) return `${command[1]} ${/<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? ''}`
  return text.replace(/<(system-reminder|task-notification|ide_\w+)>[\s\S]*?<\/\1>/g, '')
}

/** The line as an entry; nothing for the many kinds that say nothing of the state, which are not even parsed. */
const entryOf = (line: string): Entry | undefined => {
  if (line.startsWith('{"type":"') && !/^\{"type":"(?:user|assistant|attachment)"/.test(line)) return undefined
  if (!line.includes('"type":"assistant"') && !line.includes('"type":"user"') && !line.includes('"type":"queued_command"')) return undefined
  let json: Json
  try {
    json = objectOf(JSON.parse(line))
  } catch {
    return undefined
  }
  const at = Date.parse(str(json.timestamp))
  const attachment = objectOf(json.attachment)
  const isQueued = json.type === 'attachment' && attachment.type === 'queued_command'
  if (Number.isNaN(at) || (!isQueued && json.type !== 'user' && json.type !== 'assistant')) return undefined
  const message = objectOf(json.message)
  const content = isQueued ? attachment.prompt : message.content
  return {
    type: isQueued ? 'queued' : String(json.type),
    at,
    message,
    blocks: Array.isArray(content) ? content.filter(isObject) : [],
    text: textOf(content).trim(),
    origin: str(objectOf(isQueued ? (attachment.origin ?? json.origin) : json.origin).kind) || (attachment.commandMode === 'task-notification' ? 'task-notification' : undefined),
    isMeta: json.isMeta === true || attachment.isMeta === true || json.isCompactSummary === true,
    isError: json.isApiErrorMessage === true,
    isRejected: objectOf(json.permissionDecision).decision === 'reject' || json.toolUseResult === 'User rejected tool use',
    result: objectOf(json.toolUseResult),
  }
}

export const createTranscript = (): Transcript => {
  let status: Status = { phase: 'bereit', prompt: '', turnStartedAt: 0, calls: 0, outcome: '' }
  let calls: Call[] = []
  let plan: Step[] = []
  let suggestions: Suggestion[] = []
  let model = ''
  let messageId: unknown
  let taskAt = 0
  const open = new Map<string, { call: Call; input: Json }>()
  // The steps made with TaskCreate, by the number the tool gave them.
  const tasks = new Map<string, string>()
  // By the call that spawned them, in that order; and by their own id, once that is known.
  const runs = new Map<string, Run>()
  const byId = new Map<string, Run>()
  const metas = new Map<string, Json>()
  const links = new Map<string, string>()
  // What agents wrote whose spawning call has not been read yet.
  const early = new Map<string, Entry[]>()

  const agentsNow = (): Agent[] => [...runs.values()].map(r => r.agent)

  const closeCall = (id: string, at: number, state: Call['state']): void => {
    const entry = open.get(id)
    if (!entry) return
    Object.assign(entry.call, { state, endedAt: at })
    open.delete(id)
  }

  const setPlan = (next: Step[], at: number, isNew = false): void => {
    const before = plan
    plan = stampSteps(before, next, at)
    if (isNew && !before.some(x => plan.some(y => y.content === x.content))) status.stepsBefore = doneIn(plan)
    if (doneIn(plan) !== doneIn(before)) status.stepAt = at
  }

  // --- agents ----------------------------------------------------------------

  const finish = (r: Run, at: number, state: 'fertig' | 'fehler', report = ''): void => {
    const { agent } = r
    // The end of an earlier run, heard late.
    if (at < agent.startedAt) return
    if (agent.state === 'läuft') Object.assign(agent, { state, endedAt: at })
    else {
      agent.endedAt = Math.min(agent.endedAt ?? at, at)
      if (state === 'fehler') agent.state = state
    }
    const line = short(reportIn(report), 160)
    if (line) agent.report = line
    if (agent.endedAt! < taskAt) agent.isPast = true
  }

  // An agent woken by a message starts a new run. Its own file and the main one both tell of it: the earlier time counts.
  const wake = (r: Run, at: number): void => {
    const { agent } = r
    if (r.endedBefore && at > r.endedBefore && at < agent.startedAt) agent.startedAt = r.starts[r.starts.length - 1] = at
    if (agent.state === 'läuft') return
    const { endedAt = 0, percent: _percent, percentAt: _at, doing: _doing, report: _report, isPast, ...rest } = agent
    if (at <= endedAt) return
    r.agent = { ...rest, ...(isPast && { nr: nextNr(agentsNow(), agent) }), startedAt: at, state: 'läuft', last: '' }
    r.starts.push(at)
    r.endedBefore = endedAt
    r.isFinished = false
  }

  const collect = ({ agent, starts }: Run, answer: string, at: number): void => {
    // An earlier run's answer can be read after the next one began.
    const startedAt = starts.filter(x => x <= at).at(-1) ?? agent.startedAt
    const fresh = suggestionsIn(answer)
      .map(s => short(s, 400))
      .filter((s, i, all) => all.indexOf(s) === i)
      .map((s, i): Suggestion => ({ id: `${agent.id}-${startedAt}-${i}`, text: s, from: `${nameOfAgent(agent)} · ${agent.description}`, role: agent.role ?? 'allround', isPicked: false }))
      .filter(s => !suggestions.some(k => k.text === s.text))
    if (fresh.length) suggestions = [...suggestions, ...fresh].slice(-12)
  }

  const link = (agentId: string, callId: string): void => {
    links.set(callId, agentId)
    const r = runs.get(callId)
    if (!r || r.isLinked) return
    r.isLinked = true
    r.agent.id = agentId
    byId.set(agentId, r)
    const waiting = early.get(agentId) ?? []
    early.delete(agentId)
    takeMeta(r, metas.get(agentId))
    for (const e of waiting) hearAgent(r, e)
  }

  const takeMeta = (r: Run, meta: Json = {}): void => {
    r.agent.model ||= str(meta.model)
    r.isFinished = meta.finished === true
  }

  const spawn = (callId: string, input: Json, at: number): void => {
    if (runs.has(callId)) return
    const type = str(input.subagent_type) || 'general-purpose'
    const task = str(input.prompt).split(BRIEF)[0]!
    const description = str(input.description)
    const agent: Agent = {
      id: callId,
      description: short(description || type, 90),
      model: '',
      startedAt: at,
      state: 'läuft',
      last: '',
      type,
      role: roleOf(type, description, task),
      task: short(task, 280),
    }
    agent.nr = nextNr(agentsNow(), agent)
    runs.set(callId, { agent, callId, isLinked: false, starts: [at], endedBefore: 0, seenAt: at, said: '', saidId: undefined, isFinished: false })
    const known = links.get(callId)
    if (known) link(known, callId)
  }

  // Background agents report their end in a message of its own.
  const hearNotice = (text: string, at: number): void => {
    for (const [, notice = ''] of text.matchAll(/<task-notification>([\s\S]*?)<\/task-notification>/g)) {
      const tag = (name: string): string => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(notice)?.[1]?.trim() ?? ''
      const callId = tag('tool-use-id')
      const r = byId.get(tag('task-id')) ?? runs.get(callId)
      const how = tag('status')
      // A notice of the run before can come after the agent was woken again.
      if (!r || !how || how === 'running' || (callId && callId !== r.callId)) continue
      finish(r, at, how === 'completed' ? 'fertig' : 'fehler', r.agent.report ? '' : tag('result'))
    }
  }

  // --- calls -----------------------------------------------------------------

  const startCall = (block: Json, at: number, r?: Run): void => {
    const id = str(block.id)
    const tool = str(block.name)
    const input = objectOf(block.input)
    if (!id || open.has(id)) return
    const call: Call = { id, tool, detail: describe(input), startedAt: at, state: 'läuft', ...(r && { agentId: r.agent.id }) }
    open.set(id, { call, input })
    calls.push(call)
    if (calls.length > 4 * CALLS) calls = newest()
    if (tool === 'Agent' || tool === 'Task') spawn(id, input, at)
    if (r) {
      if (at >= r.agent.startedAt) r.agent.last = [nameOf(tool), call.detail].filter(Boolean).join(' · ')
      if (tool === 'SubagentHandback' && str(input.message)) r.handedIn = str(input.message)
      return
    }
    status.phase = 'tool'
    if (!isBookkeeping(tool)) status.calls++
    const next = planFrom(plan, tool, input)
    if (next !== plan) setPlan(next, at, Array.isArray(input.items ?? input.todos))
    if (tool === 'TaskUpdate') {
      const number = String(input.taskId)
      const old = tasks.get(number)
      if (old === undefined) return
      const content = short(str(input.subject), 120) || old
      tasks.set(number, content)
      setPlan(plan.flatMap(x => (x.content !== old ? [x] : input.status === 'deleted' ? [] : [{ ...x, content, status: statusOf(input.status ?? x.status) }])), at)
    }
  }

  const endCall = (block: Json, e: Entry, isMain: boolean): void => {
    const id = str(block.tool_use_id)
    const entry = open.get(id)
    const { result, at } = e
    const isError = block.is_error === true
    closeCall(id, at, e.isRejected ? 'abgelehnt' : isError ? 'fehler' : 'ok')

    const r = runs.get(id)
    if (r) {
      if (str(result.agentId)) link(str(result.agentId), id)
      r.agent.model ||= str(result.resolvedModel)
      // Refused before it began.
      if (isError && !r.isLinked) runs.delete(id)
      else if (result.isAsync !== true && !/_(?:launched|spawned)$/.test(str(result.status))) finish(r, at, isError ? 'fehler' : 'fertig', r.agent.report ? '' : textOf(result.content))
    }
    const woken = byId.get(str(result.resumedAgentId))
    if (woken) {
      wake(woken, at)
      woken.callId = id
    }
    if (isMain && !isError && entry?.call.tool === 'TaskCreate' && plan.length < 40) {
      const content = short(str(entry.input.subject), 120)
      const number = objectOf(result.task).id ?? /#(\w+)/.exec(textOf(block.content))?.[1]
      if (content && number !== undefined) {
        tasks.set(String(number), content)
        setPlan([...plan, { content, status: 'pending' }], at)
      }
    }
  }

  // --- the main conversation ---------------------------------------------------

  // Of a turn that is over nothing of its own still runs: a call that seems to ended unheard.
  const closeOpen = (at: number): void => {
    for (const [id, { call }] of open) {
      if (call.agentId !== undefined) continue
      closeCall(id, at, 'fehler')
      const r = runs.get(id)
      if (r?.agent.state === 'läuft') finish(r, at, 'fehler')
    }
  }

  const startTurn = (at: number, text: string, isPersons: boolean): void => {
    closeOpen(at)
    if (isPersons) {
      taskAt = at
      for (const { agent } of runs.values()) if (agent.state !== 'läuft' && (agent.endedAt ?? 0) <= at) agent.isPast = true
      // A finished plan goes; of an unfinished one what is left stays.
      plan = plan.every(x => x.status === 'completed') ? [] : plan.map(x => (x.status === 'completed' ? { ...x, isPast: true } : x))
    }
    status = { phase: 'wartet', prompt: short(promptIn(text), 140) || status.prompt, turnStartedAt: at, calls: 0, outcome: '', stepsBefore: doneIn(plan) }
  }

  const endTurn = (at: number, outcome: string): void => {
    closeOpen(at)
    Object.assign(status, { phase: 'bereit', turnEndedAt: at, outcome })
  }

  const isOver = (): boolean => status.turnEndedAt !== undefined || status.turnStartedAt === 0

  const hearMain = (e: Entry): void => {
    const { at, message, text } = e
    if (e.type === 'assistant') {
      if (message.model === '<synthetic>') {
        // An error of the API ends the turn; the other one stands where a session was resumed.
        if (e.isError) endTurn(at, 'API-Fehler')
        else if (!isOver()) endTurn(at, 'abgebrochen')
        return
      }
      const isSame = message.id === messageId
      messageId = message.id
      model = str(message.model) || model
      if (isOver()) {
        // The rest of a message that was interrupted.
        if (isSame && status.outcome === 'abgebrochen') return
        // It goes on without a new prompt, such as after a hook's objection.
        const { turnEndedAt: _ended, ...rest } = status
        if (!isSame) status = { ...rest, turnStartedAt: rest.turnStartedAt || at, outcome: '' }
      }
      for (const b of e.blocks) {
        if (b.type === 'thinking' || b.type === 'redacted_thinking') status.phase = 'denkt'
        else if (b.type === 'text') status.phase = 'schreibt'
        else if (b.type === 'tool_use') startCall(b, at)
      }
      const outcome = OUTCOME[str(message.stop_reason)]
      // Every line of a message carries its stop reason, so the turn is over with the first; the others follow at once.
      if (outcome && !e.blocks.some(b => b.type === 'tool_use')) endTurn(at, outcome)
      return
    }
    const results = e.blocks.filter(b => b.type === 'tool_result')
    if (results.length) {
      for (const b of results) endCall(b, e, true)
      if (!isOver()) status.phase = [...open.values()].some(x => x.call.agentId === undefined) ? 'tool' : 'wartet'
      return
    }
    const isAutomatic = (e.origin !== undefined && e.origin !== 'human') || text.startsWith('<task-notification>')
    if (isAutomatic) {
      hearNotice(text, at)
      // Within a turn it is only one more thing for the model to read.
      if (e.type === 'user' ? !e.isMeta || isOver() : isOver()) startTurn(at, text, false)
    } else if (text.startsWith(INTERRUPTED)) {
      if (!isOver()) endTurn(at, 'abgebrochen')
    } else if (!e.isMeta && !LOCAL.test(text) && (promptIn(text).trim() || e.blocks.some(b => b.type !== 'text'))) startTurn(at, text, true)
  }

  // --- an agent's own conversation -----------------------------------------------

  function hearAgent(r: Run, e: Entry): void {
    const { at, message, text } = e
    r.seenAt = Math.max(r.seenAt, at)
    if (e.type === 'assistant') {
      const isSynthetic = message.model === '<synthetic>'
      if (isSynthetic && !e.isError) return
      if (message.id !== r.saidId) {
        // It went on after what looked like its last answer.
        if (!isSynthetic && r.agent.state === 'fertig' && at > (r.agent.endedAt ?? at)) {
          const { endedAt: _ended, report: _report, isPast: _past, ...rest } = r.agent
          r.agent = { ...rest, state: 'läuft' }
        }
        r.said = ''
      }
      r.saidId = message.id
      if (!isSynthetic) r.agent.model = str(message.model) || r.agent.model
      const said = e.blocks.filter(b => b.type === 'text').map(b => str(b.text)).join('\n')
      if (said) r.said = r.said ? `${r.said}\n${said}` : said
      const told = progressIn(said)
      if (told && at >= r.agent.startedAt) {
        const { agent } = r
        if (agent.percent !== told.percent) agent.percentAt = at
        Object.assign(agent, { percent: told.percent, doing: short(told.doing, 90) })
      }
      for (const b of e.blocks) if (b.type === 'tool_use') startCall(b, at, r)
      const outcome = e.isError ? 'API-Fehler' : OUTCOME[str(message.stop_reason)]
      if (!outcome || e.blocks.some(b => b.type === 'tool_use')) return
      const answer = r.handedIn ?? r.said
      finish(r, at, outcome === 'fertig' ? 'fertig' : 'fehler', answer)
      if (outcome === 'fertig') collect(r, answer, at)
      return
    }
    const results = e.blocks.filter(b => b.type === 'tool_result')
    for (const b of results) endCall(b, e, false)
    if (results.length) return
    if (text.startsWith(INTERRUPTED)) finish(r, at, 'fehler')
    else {
      hearNotice(text, at)
      if (e.type !== 'user' || e.origin === undefined) return
      r.handedIn = undefined
      wake(r, at)
    }
  }

  // By their start: an agent's calls can be read long after the main ones.
  const newest = (): Call[] => calls.sort((a, b) => a.startedAt - b.startedAt).slice(-CALLS)

  return {
    main(line) {
      const e = entryOf(line)
      // Older versions kept an agent's lines here too, without saying whose they are.
      if (e && !line.includes('"isSidechain":true')) hearMain(e)
    },
    sub(agentId, line) {
      const e = entryOf(line)
      if (!e) return
      const r = byId.get(agentId)
      const waiting = early.get(agentId)
      if (r) hearAgent(r, e)
      else if (waiting) waiting.push(e)
      else early.set(agentId, [e])
    },
    meta(agentId, json) {
      let meta: Json
      try {
        meta = objectOf(JSON.parse(json))
      } catch {
        return
      }
      metas.set(agentId, meta)
      const r = byId.get(agentId)
      if (r) takeMeta(r, meta)
      else if (str(meta.toolUseId)) link(agentId, str(meta.toolUseId))
    },
    state() {
      for (const r of runs.values()) if (r.isFinished && r.agent.state === 'läuft') finish(r, Math.max(r.seenAt, r.agent.startedAt), 'fertig', r.agent.report ? '' : (r.handedIn ?? r.said))
      calls = newest()
      return {
        status: { ...status },
        calls: calls.map(c => {
          const agent = c.state === 'läuft' && c.agentId !== undefined ? byId.get(c.agentId)?.agent : undefined
          // An agent that was stopped leaves its last call open.
          return agent && agent.state !== 'läuft' ? { ...c, state: 'fehler', endedAt: agent.endedAt } : { ...c }
        }),
        plan: plan.map(x => ({ ...x })),
        agents: agentsNow().slice(-AGENTS).map(a => ({ ...a })),
        suggestions: suggestions.map(x => ({ ...x })),
        model,
      }
    },
  }
}
