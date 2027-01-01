// What an Antigravity session is doing, read from its transcript.jsonl: fed line by line, no files and no clock.
import type { Agent, Call, Status, Step } from './types'
import type { SessionState } from './transcript'
import { nextNr, reportIn, roleOf, stampSteps } from './agents'
import { createMeter } from './live'
import { pointsIn, saidIn, toldOn } from './points'

type Json = Record<string, unknown>
type Seen = { status: string; call?: Call }

const CALLS = 100
const AGENTS = 30
const TOOL: Record<string, string> = {
  read_file: 'Read',
  write_file: 'Write',
  edit_file: 'Edit',
  run_command: 'Bash',
  search_web: 'WebSearch',
  invoke_subagent: 'Agent',
  ask_question: 'AskUserQuestion',
}

const isObject = (x: unknown): x is Json => typeof x === 'object' && x !== null && !Array.isArray(x)
const objectOf = (x: unknown): Json => (isObject(x) ? x : {})
const str = (x: unknown): string => (typeof x === 'string' ? x : '')

// Antigravity encodes many argument values as JSON strings inside `args`.
const decode = (x: unknown): unknown => {
  if (typeof x !== 'string') return x
  try {
    return JSON.parse(x)
  } catch {
    return x
  }
}
const argStr = (args: Json, key: string): string => str(decode(args[key]))

const short = (s: string, max: number): string => {
  const one = [...s.slice(0, max * 8).replace(/[\s\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}]+/gu, ' ').trim()]
  return one.length > max ? `${one.slice(0, max - 1).join('')}…` : one.join('')
}

/** Readable tool name: maps known tools to the shared labels and strips an `mcp_<server>_` prefix. */
const toolName = (raw: string): string => {
  const known = TOOL[raw]
  if (known) return known
  const mcp = /^mcp_[^_]+_(.+)$/.exec(raw)
  return (mcp ? mcp[1]! : raw).replace(/_/g, ' ')
}

const describe = (args: Json): string => {
  const summary = argStr(args, 'toolSummary')
  if (summary) return short(summary, 90)
  const path = ['Path', 'path', 'ScriptPath', 'file_path'].map(k => argStr(args, k)).find(Boolean)
  if (path) return short(path.split(/[\\/]/).slice(-2).join('/'), 90)
  const text = ['CommandLine', 'cmd', 'query', 'Description', 'Role', 'Action', 'Name', 'Prompt'].map(k => argStr(args, k)).find(Boolean)
  if (text) return short(text, 240)
  const cmds = decode(args.cmds)
  if (Array.isArray(cmds) && cmds.length) return short(String(cmds[0] ?? ''), 240)
  const paths = decode(args.paths)
  if (Array.isArray(paths) && paths.length) return short(String(paths[0] ?? '').split(/[\\/]/).slice(-2).join('/'), 90)
  return ''
}

const promptIn = (content: string): string => {
  const req = /<USER_REQUEST>([\s\S]*?)(?:<\/USER_REQUEST>|$)/i.exec(content)
  if (req) return req[1]!
  return content.replace(/<(ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|SYSTEM_MESSAGE|system-reminder|task-notification)>[\s\S]*?<\/\1>/gi, '')
}

const stepStatus = (x: unknown): Step['status'] =>
  x === 'done' || x === 'completed' || x === 'skipped' ? 'completed' : x === 'in_progress' ? 'in_progress' : 'pending'

const stepsIn = (args: Json): Step[] | undefined => {
  const raw = decode(args.steps)
  if (!Array.isArray(raw)) return undefined
  return raw.slice(0, 40).map(x => {
    const o = objectOf(x)
    return { content: short(str(o.title) || str(o.content), 120), status: stepStatus(o.status) }
  })
}

const doneIn = (list: Step[]): number => list.filter(x => x.status === 'completed').length

const resultState = (status: string): Call['state'] =>
  status === 'DONE' ? 'ok' : status === 'RUNNING' || status === 'PENDING' ? 'läuft' : 'fehler'

export const createAntigravity = (): { main(line: string): void; state(): SessionState } => {
  const meter = createMeter()
  let status: Status = { phase: 'bereit', prompt: '', turnStartedAt: 0, calls: 0, outcome: '' }
  let calls: Call[] = []
  let plan: Step[] = []
  let planFromPoints = false
  let model = ''
  let seq = 0

  // Calls waiting for their GENERIC result line, matched in order.
  const unmatched: Call[] = []
  const seen = new Map<number, Seen>()
  const callIds = new Set<string>()
  const agents: Agent[] = []
  const spawnedByCall = new Map<string, Agent>()
  const byAgentId = new Map<string, Agent>()

  const isOver = (): boolean => status.turnEndedAt !== undefined || status.turnStartedAt === 0
  const hasRunningCall = (): boolean => calls.some(c => c.state === 'läuft')

  const closeOpen = (at: number): void => {
    unmatched.length = 0
    for (const c of calls) if (c.state === 'läuft') Object.assign(c, { state: 'fehler', endedAt: at })
  }

  const endTurn = (at: number, outcome: string): void => {
    closeOpen(at)
    Object.assign(status, { phase: 'bereit', turnEndedAt: at, outcome })
  }

  const setPlan = (next: Step[], at: number): void => {
    const before = plan
    plan = stampSteps(before, next, at)
    if (!before.some(x => plan.some(y => y.content === x.content))) status.stepsBefore = doneIn(plan)
    if (doneIn(plan) !== doneIn(before)) status.stepAt = at
  }

  const dropPointsPlan = (): void => {
    if (!planFromPoints) return
    plan = []
    planFromPoints = false
  }

  const hearText = (raw: string, at: number): void => {
    if (!raw) return
    const line = saidIn(raw)
    if (line) Object.assign(status, { said: line, story: toldOn(status.story, line, at) })
    if (!planFromPoints && plan.some(x => !x.isPast)) return
    const next = pointsIn(raw)
    if (!next.length) return
    if (!planFromPoints) plan = []
    planFromPoints = true
    setPlan(next, at)
  }

  const spawn = (callId: string, args: Json, at: number): void => {
    if (spawnedByCall.has(callId)) return
    const type = argStr(args, 'TypeName') || 'subagent'
    const roleText = argStr(args, 'Role')
    const task = argStr(args, 'Prompt')
    const wantedModel = argStr(args, 'Model')
    const agent: Agent = {
      id: callId,
      description: short(roleText || type, 90),
      model: wantedModel && wantedModel !== 'inherit' ? wantedModel : model,
      startedAt: at,
      state: 'läuft',
      last: '',
      type,
      role: roleOf(type, roleText, task),
      task: short(task, 280),
    }
    agent.nr = nextNr(agents, agent)
    agents.push(agent)
    spawnedByCall.set(callId, agent)
  }

  const finishAgent = (agent: Agent, at: number, state: 'fertig' | 'fehler', report = ''): void => {
    if (at < agent.startedAt) return
    if (agent.state === 'läuft') Object.assign(agent, { state, endedAt: at })
    else {
      agent.endedAt = Math.min(agent.endedAt ?? at, at)
      if (state === 'fehler') agent.state = state
    }
    const line = short(reportIn(report), 160)
    if (line) agent.report = line
  }

  const wakeAgent = (id: string, at: number): void => {
    const agent = byAgentId.get(id)
    if (!agent || agent.state === 'läuft' || at <= (agent.endedAt ?? 0)) return
    const { endedAt: _e, said: _s, report: _r, isPast, ...rest } = agent
    const next: Agent = { ...rest, ...(isPast && { nr: nextNr(agents, agent) }), startedAt: at, state: 'läuft', last: '' }
    const i = agents.indexOf(agent)
    if (i >= 0) agents[i] = next
    byAgentId.set(id, next)
  }

  const killAgents = (args: Json, at: number): void => {
    const action = argStr(args, 'Action')
    if (action === 'kill_all') {
      for (const a of agents) if (a.state === 'läuft') finishAgent(a, at, 'fehler')
    } else if (action === 'kill') {
      const ids = decode(args.ConversationIds)
      if (Array.isArray(ids)) for (const id of ids) {
        const a = byAgentId.get(String(id))
        if (a?.state === 'läuft') finishAgent(a, at, 'fehler')
      }
    }
  }

  const applyGeneric = (call: Call, rawStatus: string, content: string, at: number): void => {
    const next = resultState(rawStatus)
    call.state = next
    if (next !== 'läuft') call.endedAt = at
    const spawned = spawnedByCall.get(call.id)
    if (spawned) {
      const cid = /"conversationId"\s*:\s*"([^"]+)"/.exec(content)?.[1]
      if (cid) {
        spawned.id = cid
        byAgentId.set(cid, spawned)
      }
      if (next === 'fehler' && !cid) {
        const i = agents.indexOf(spawned)
        if (i >= 0) agents.splice(i, 1)
        spawnedByCall.delete(call.id)
      }
    }
    if (!isOver()) status.phase = hasRunningCall() ? 'tool' : 'wartet'
  }

  const hearSystem = (content: string, at: number): void => {
    for (const m of content.matchAll(/\[Message\][^\n]*sender=(\S+)[^\n]*content=([\s\S]*?)(?=\n\[Message\]|\n<\/SYSTEM_MESSAGE>|$)/g)) {
      const sender = m[1]!
      const body = m[2]!.trim()
      if (sender === 'system' && /subagents/i.test(body)) {
        for (const a of agents) if (a.state === 'läuft') finishAgent(a, at, 'fehler')
        continue
      }
      const agent = byAgentId.get(sender)
      if (agent) finishAgent(agent, at, 'fertig', body)
    }
  }

  return {
    main(line) {
      let json: Json
      try {
        const parsed = JSON.parse(line)
        if (!isObject(parsed)) return
        json = parsed
      } catch {
        return
      }
      const at = Date.parse(str(json.created_at))
      if (Number.isNaN(at)) return
      const source = str(json.source)
      const type = str(json.type)
      const rawStatus = str(json.status)
      const stepIndex = typeof json.step_index === 'number' ? json.step_index : undefined
      const prior = stepIndex !== undefined ? seen.get(stepIndex) : undefined

      if (source.startsWith('SYSTEM') || type === 'SYSTEM_MESSAGE') {
        if (prior) return
        if (stepIndex !== undefined) seen.set(stepIndex, { status: rawStatus })
        hearSystem(str(json.content), at)
        return
      }

      if (source === 'USER_EXPLICIT' && type === 'USER_INPUT') {
        if (prior) return
        if (stepIndex !== undefined) seen.set(stepIndex, { status: rawStatus })
        closeOpen(at)
        for (const a of agents) if (a.state !== 'läuft' && (a.endedAt ?? 0) <= at) a.isPast = true
        if (planFromPoints) dropPointsPlan()
        else plan = plan.every(x => x.status === 'completed') ? [] : plan.map(x => (x.status === 'completed' ? { ...x, isPast: true } : x))
        const prompt = short(promptIn(str(json.content)), 140)
        status = { phase: 'wartet', prompt: prompt || status.prompt, turnStartedAt: at, calls: 0, outcome: '', stepsBefore: doneIn(plan) }
        return
      }

      if (source === 'MODEL' && type === 'PLANNER_RESPONSE') {
        meter.hear(stepIndex, at, json.output_tokens)
        if (prior && (prior.status === rawStatus || prior.status === 'DONE' || prior.status === 'CANCELED')) return
        if (stepIndex !== undefined) seen.set(stepIndex, { status: rawStatus })
        model = str(json.model) || model
        if (isOver()) {
          const { turnEndedAt: _ended, ...rest } = status
          status = { ...rest, turnStartedAt: rest.turnStartedAt || at, outcome: '' }
        }
        if (rawStatus === 'CANCELED') {
          endTurn(at, 'abgebrochen')
          return
        }
        if (rawStatus === 'ERROR') {
          endTurn(at, 'API-Fehler')
          return
        }
        const raw = str(json.content)
        const tcs = Array.isArray(json.tool_calls) ? json.tool_calls.filter(isObject) : []
        if (tcs.length) {
          tcs.forEach((tc, i) => {
            const id = stepIndex !== undefined ? `s${stepIndex}-${i}` : `c${++seq}`
            if (callIds.has(id)) return
            callIds.add(id)
            const rawName = str(tc.name)
            const args = objectOf(tc.args)
            const call: Call = { id, tool: toolName(rawName), detail: describe(args), startedAt: at, state: 'läuft' }
            calls.push(call)
            unmatched.push(call)
            if (calls.length > 4 * CALLS) calls = calls.slice(-CALLS)
            if (rawName !== 'update_steps') status.calls++
            if (rawName === 'update_steps') {
              const next = stepsIn(args)
              if (next) {
                dropPointsPlan()
                setPlan(next, at)
              }
            } else if (rawName === 'invoke_subagent') {
              spawn(id, args, at)
            } else if (rawName === 'send_message') {
              const recipient = argStr(args, 'Recipient')
              if (recipient) wakeAgent(recipient, at)
            } else if (rawName === 'manage_subagents') {
              killAgents(args, at)
            }
          })
          hearText(raw, at)
          status.phase = 'tool'
          return
        }
        hearText(raw, at)
        if (rawStatus === 'RUNNING' || rawStatus === 'PENDING') {
          status.phase = raw ? 'schreibt' : str(json.thinking) ? 'denkt' : 'wartet'
        } else {
          endTurn(at, 'fertig')
        }
        return
      }

      if (source === 'MODEL' && type === 'GENERIC') {
        if (prior) {
          if (prior.call && prior.status !== rawStatus) {
            prior.status = rawStatus
            applyGeneric(prior.call, rawStatus, str(json.content), at)
          }
          return
        }
        const call = unmatched.shift()
        if (stepIndex !== undefined) seen.set(stepIndex, { status: rawStatus, call })
        if (call) applyGeneric(call, rawStatus, str(json.content), at)
      }
    },
    state() {
      return {
        status: { ...status },
        calls: calls.slice(-CALLS).map(c => ({ ...c })),
        plan: plan.map(x => ({ ...x })),
        jobs: [],
        agents: agents.slice(-AGENTS).map(a => ({ ...a })),
        model,
        written: meter.written(),
      }
    },
  }
}
