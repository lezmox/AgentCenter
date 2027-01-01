// What the worker takes from the computer: agent transcripts, how busy it is, the project's pictures, and the tones.
// The plugin has no dependencies, so Node's own typings are missing here.
// @ts-ignore
import { spawn } from 'node:child_process'
// @ts-ignore
import { createReadStream, existsSync } from 'node:fs'
// @ts-ignore
import { readFile, readdir, stat } from 'node:fs/promises'
// @ts-ignore
import { cpus, freemem, homedir, totalmem } from 'node:os'
// @ts-ignore
import { basename, join } from 'node:path'
// @ts-ignore
import process from 'node:process'
// @ts-ignore
import { fileURLToPath } from 'node:url'
import type { Photo } from './types'
import { createAntigravity } from './antigravity'
import { helper, isWindows } from './native'
import { photoIn } from './photo'
import type { Live } from './protocol'
import { createTranscript } from './transcript'
import type { SessionState } from './transcript'

type Log = (message: string) => void
type Stat = { size: number; mtimeMs: number }

const statOf = (path: string): Promise<Stat | null> => stat(path).then((s: Stat & { isFile(): boolean }) => (s.isFile() ? s : null), () => null)
const namesIn = (dir: string): Promise<string[]> => readdir(dir).catch(() => [])

/** The plugin's own folder. Orca runs a `.ts` worker from where it lies; the working directory covers a loader that does not. */
export const pluginRoot = (log: Log): string => {
  const places = [fileURLToPath(new URL('..', import.meta.url)), process.cwd()]
  const root = places.find(p => existsSync(join(p, 'scripts')) && existsSync(join(p, 'sounds')))
  if (!root) log(`No pictures and no tones: scripts and sounds are not in ${places.join(' or ')}`)
  return root ?? ''
}

/** Reads the first of the files that exists, and again only once it has changed. */
export const watched = <T>(parse: (text: string) => T, none: T): ((paths: string[]) => Promise<T>) => {
  let seen = ''
  let value = none
  return async paths => {
    for (const path of paths) {
      const s = await statOf(path)
      if (!s) continue
      const at = `${path}|${s.mtimeMs}|${s.size}`
      if (at !== seen) {
        try {
          value = parse(await readFile(path, 'utf8'))
          seen = at
        } catch {
          continue
        }
      }
      return value
    }
    seen = ''
    return (value = none)
  }
}

// --- the transcripts -------------------------------------------------------

const utf8 = new TextDecoder()
const SESSION = /^(?!agent-)[\w-]+$/
const PLAIN_ID = /^[\w-]+$/

/** The Claude session's transcript; without a session id the newest one of the workspace's own folder. */
export const findTranscript = async (workspace: string, sessionId: string | null | undefined): Promise<string | null> => {
  const projects = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects')
  const own = join(projects, workspace.replace(/[^a-zA-Z0-9]/g, '-'))
  if (sessionId) {
    if (!SESSION.test(sessionId)) return null
    for (const dir of [own, ...(await namesIn(projects)).map(name => join(projects, name))]) {
      const path = join(dir, `${sessionId}.jsonl`)
      if (await statOf(path)) return path
    }
    return null
  }
  const names = (await namesIn(own)).filter(name => name.endsWith('.jsonl') && SESSION.test(name.slice(0, -6)))
  const found = await Promise.all(names.map(async name => ({ path: join(own, name), at: (await statOf(join(own, name)))?.mtimeMs ?? 0 })))
  return found.sort((a, b) => b.at - a.at)[0]?.path ?? null
}

/** Orca's `structured-agent-session-<x>:<uuid>` paneKey names the folder under `agy-sessions`. */
export const agyFolderOf = (paneKey: string | null | undefined): string | null => {
  const match = /^structured-agent-session-[^:]+:([0-9a-f-]{32,36})$/i.exec(paneKey ?? '')
  if (!match) return null
  const hex = match[1]!.replace(/-/g, '').toLowerCase()
  return /^[0-9a-f]{32}$/.test(hex) ? hex : null
}

const agyLog = (brain: string, id: string): string => join(brain, id, '.system_generated', 'logs', 'transcript.jsonl')

/** Finds an Antigravity transcript by sessionId, falling back to the folder named by `paneKey`. */
export const findAntigravity = async (
  sessionId: string | null | undefined,
  paneKey?: string | null,
  home: string = homedir(),
): Promise<string | null> => {
  if (sessionId && !PLAIN_ID.test(sessionId)) return null
  const agyRoot = join(userData(), 'agy-sessions')
  const folder = agyFolderOf(paneKey)
  if (sessionId) {
    const dirs = [...(folder ? [folder] : []), ...(await namesIn(agyRoot)).filter(d => d !== folder && PLAIN_ID.test(d))]
    for (const dir of dirs) {
      const path = agyLog(join(agyRoot, dir, 'brain'), sessionId)
      if (await statOf(path)) return path
    }
    const cli = agyLog(join(home, '.gemini', 'antigravity-cli', 'brain'), sessionId)
    if (await statOf(cli)) return cli
  }
  if (!folder) return null
  const brain = join(agyRoot, folder, 'brain')
  const names = (await namesIn(brain)).filter(name => PLAIN_ID.test(name))
  const found = await Promise.all(
    names.map(async name => {
      const path = agyLog(brain, name)
      return { path, at: (await statOf(path))?.mtimeMs ?? 0 }
    }),
  )
  return found.filter(x => x.at > 0).sort((a, b) => b.at - a.at)[0]?.path ?? null
}

/** Hands over the lines a file has gained since the last call; false where it got shorter and has to be read anew. */
export const tail = (path: string, onLine: (line: string) => void): (() => Promise<boolean>) => {
  // Behind the last whole line: an unfinished one is read again once there is more of it.
  let offset = 0
  let seen = 0
  return async () => {
    const size = (await statOf(path))?.size ?? 0
    if (size < seen) return false
    if (size === seen) return true
    let parts: Uint8Array[] = []
    try {
      for await (const chunk of createReadStream(path, { start: offset, end: size - 1 })) {
        let from = 0
        for (let end = chunk.indexOf(10); end >= 0; end = chunk.indexOf(10, from)) {
          parts.push(chunk.subarray(from, end))
          const line = utf8.decode(parts.length === 1 ? parts[0] : joined(parts))
          offset += parts.reduce((n, p) => n + p.length, 1)
          parts = []
          from = end + 1
          if (line.trim()) onLine(line)
        }
        if (from < chunk.length) parts.push(chunk.subarray(from))
      }
    } catch {
      return false
    }
    seen = size
    return true
  }
}
const joined = (parts: Uint8Array[]): Uint8Array => {
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    all.set(p, at)
    at += p.length
  }
  return all
}

export type SessionKind = 'claude' | 'antigravity'
export type Session = { path: string; kind: SessionKind; read(): Promise<boolean>; state(): SessionState; writing(): Promise<number> }

/** The tokens of the message under way, as claude-mod tells them for the session of this transcript: 0 where it tells none. */
const writingOf = (path: string): (() => Promise<number>) => {
  const file = join(path, '..', '..', '..', 'agentcenter', basename(path, '.jsonl') + '.json')
  const read = watched(text => Number(JSON.parse(text).tokens) || 0, 0)
  // A Claude that was killed leaves its last count behind.
  return async () => ((await statOf(file))?.mtimeMs ?? 0) > Date.now() - 60_000 ? read([file]) : 0
}

/** One session with its agents. `read` takes in what is new; once it says false, the session is to be opened again. */
export const openSession = (path: string, kind: SessionKind = 'claude'): Session => {
  if (kind === 'antigravity') {
    const transcript = createAntigravity()
    const main = tail(path, line => transcript.main(line))
    return { path, kind, state: () => transcript.state(), read: main, writing: async () => 0 }
  }
  const transcript = createTranscript()
  const main = tail(path, line => transcript.main(line))
  const dir = join(path.slice(0, -'.jsonl'.length), 'subagents')
  const agents = new Map<string, () => Promise<boolean>>()
  const metas = new Map<string, (paths: string[]) => Promise<unknown>>()
  return {
    path,
    kind,
    state: () => transcript.state(),
    writing: writingOf(path),
    read: async () => {
      if (!(await main())) return false
      for (const name of await namesIn(dir)) {
        const [, id, fileKind] = /^agent-(.+?)\.(jsonl|meta\.json)$/.exec(name) ?? []
        if (!id) continue
        if (fileKind === 'jsonl') {
          if (!agents.has(id)) agents.set(id, tail(join(dir, name), line => transcript.sub(id, line)))
        } else {
          if (!metas.has(id)) metas.set(id, watched(json => transcript.meta(id, json), undefined))
          await metas.get(id)!([join(dir, name)])
        }
      }
      for (const read of agents.values()) if (!(await read())) return false
      return true
    },
  }
}

// --- the computer ----------------------------------------------------------

/** Where Orca keeps its data. It names the folder to its plugins; the rest is where that is by default. */
const userData = (): string =>
  process.env.ORCA_USER_DATA_PATH ||
  (process.platform === 'win32'
    ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'orca')
    : process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'orca')
      : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'orca'))
/** How busy the computer has been since the last call, and its memory. */
export const createMachine = (): (() => Pick<Live, 'cpu' | 'used' | 'size'>) => {
  let before = { idle: 0, all: 0 }
  return () => {
    const now = { idle: 0, all: 0 }
    for (const { times } of cpus() as { times: Record<string, number> }[]) {
      now.idle += times.idle ?? 0
      for (const ms of Object.values(times)) now.all += ms
    }
    const [idle, all] = [now.idle - before.idle, now.all - before.all]
    before = now
    // shortcut: a Mac counts its file cache as used, so RAM reads high there, upgrade by asking vm_stat once someone needs it.
    return { cpu: all > 0 ? Math.round(100 * (1 - idle / all)) : 0, used: totalmem() - freemem(), size: totalmem() }
  }
}

// --- child processes -------------------------------------------------------

/** Runs a command to its end and says whether it went well. */
const run = (command: string, args: string[], env: Record<string, string> = {}): Promise<boolean> =>
  new Promise(resolve => {
    const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: 'ignore', windowsHide: true, timeout: 10_000 })
    child.on('error', () => resolve(false))
    child.on('exit', (code: number | null) => resolve(code === 0))
  })

export const play = async (root: string, what: string): Promise<void> => {
  const file = join(root, 'sounds', `${what}.wav`)
  if (isWindows) await run(await helper(root), ['tone'], { AGENT_CENTER_SOUND: file })
  else if (process.platform === 'darwin') await run('afplay', [file])
  else if (!(await run('paplay', [file]))) await run('aplay', ['-q', file])
}

/** Shows a picture, on Windows in the plugin's own viewer, which leafs through all of them. Linux has none to open. */
export const openPicture = async (root: string, paths: string[], index: number): Promise<boolean> => {
  if (!isWindows) return run('open', ['--', paths[index]!])
  const exe = await helper(root)
  return new Promise(resolve => {
    const env = { ...process.env, AGENT_CENTER_PICTURES: paths.join('\n') }
    const child = spawn(exe, ['view', String(index)], { env, stdio: ['ignore', 'pipe', 'ignore'] })
    // It says so once the picture is on the screen, and lives on.
    child.stdout.once('data', () => resolve(true))
    child.on('error', () => resolve(false))
    child.on('exit', () => resolve(false))
  })
}

// --- the pictures ----------------------------------------------------------

export const keyOf = (p: Photo): string => `${p.path}|${p.at}`

/**
 * Every folder counts, but for the home folder, those around it and a drive as a whole: there the search would go
 * through everything.
 */
export const isSearchable = (root: string, home: string = homedir(), os: string = process.platform): boolean => {
  // Windows takes either slash and does not tell capitals apart.
  const bare = (p: string): string => (os === 'win32' ? p.replace(/\\/g, '/').toLowerCase() : p).replace(/\/+$/, '')
  const at = bare(root)
  return bare(home) !== '' && !/^([a-z]:)?$/i.test(at) && !`${bare(home)}/`.startsWith(`${at}/`)
}

const RETRY = 60_000
/** How long after the last look for pictures the next one comes: while an agent works, and while none does. */
const BUSY = 30_000
const CALM = 5 * 60_000
/** A look takes a tenth of the time at most: a large folder is looked through less often. */
export const isDue = (sinceEnd: number, took: number, isBusy: boolean, isJustOver: boolean): boolean =>
  sinceEnd >= Math.max(isJustOver ? 0 : isBusy ? BUSY : CALM, took * 10)

/** The newest pictures of one folder at a time, found by a child process; their bytes stay here. */
export const createPhotos = (plugin: string, log: Log) => {
  const bytes = new Map<string, string>()
  // What came in since the last list.
  const fresh = new Map<string, Photo>()
  let photos: Photo[] = []
  type Watcher = { root: string; startedAt: number; child?: any; endedAt?: number }
  // What Windows' look found to be no picture, so that it is not opened again.
  const material = new Set<string>()
  let wasBusy = false
  let isJustOver = false
  let watcher: Watcher | undefined

  const list = (keys: string[]): void => {
    photos = keys.map(k => fresh.get(k) ?? photos.find(p => keyOf(p) === k)).filter((p): p is Photo => p !== undefined && bytes.has(keyOf(p)))
    for (const k of bytes.keys()) if (!keys.includes(k)) bytes.delete(k)
    fresh.clear()
  }
  const hear = (line: string): void => {
    const found = photoIn(line)
    if (found) {
      const { data, ...about } = found
      bytes.set(keyOf(about), data)
      fresh.set(keyOf(about), about)
    } else if (line.startsWith('STOFF\t')) material.add(line.trim().slice(6))
    else if (line.startsWith('LISTE\t')) list(line.trim().split('\t').slice(1))
  }

  const begin = async (own: Watcher): Promise<void> => {
    own.startedAt = Date.now()
    own.endedAt = undefined
    const [command, args] = isWindows ? [await helper(plugin), ['pictures']] : ['/bin/zsh', ['-f', join(plugin, 'scripts', 'photo.sh'), own.root]]
    if (watcher !== own) return
    // On the Mac its stdin stays open for as long as the worker lives: the end of it ends the search.
    const child = (own.child = spawn(command, args, { env: { ...process.env, AGENT_CENTER_ROOT: own.root }, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true }))
    let rest = ''
    child.stdin.on('error', () => undefined)
    if (isWindows) child.stdin.end([...[...bytes.keys()].map(k => `+${k}`), ...[...material].map(k => `-${k}`)].join('\n'))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (text: string) => {
      if (watcher !== own) return
      const lines = (rest + text).split('\n')
      rest = lines.pop() ?? ''
      lines.forEach(hear)
    })
    child.on('error', (error: Error) => {
      own.child = undefined
      log(`Pictures: ${error.message}`)
    })
    child.on('close', (code: number | null) => {
      own.child = undefined
      if (isWindows && code === 0) own.endedAt = Date.now()
      else if (watcher === own) log(`Pictures: the search ended with ${code}`)
    })
  }

  return {
    list: (): Photo[] => photos,
    data: (key: string): string | null => bytes.get(key) ?? null,
    /** Looks in this folder from now on, or nowhere; a search that broke off is begun again after a while. */
    watch: (root: string | undefined, isBusy = false): void => {
      // The last pictures of a task are looked for as it ends.
      isJustOver = !isBusy && (wasBusy || isJustOver)
      wasBusy = isBusy
      if (watcher && watcher.root === root) {
        const { child, startedAt, endedAt } = watcher
        if (child || (endedAt === undefined ? Date.now() - startedAt < RETRY : !isDue(Date.now() - endedAt, endedAt - startedAt, isBusy, isJustOver))) return
      } else {
        list([])
        material.clear()
      }
      isJustOver = false
      watcher?.child?.kill()
      watcher = undefined
      if (!root || !plugin || process.platform === 'linux' || !isSearchable(root)) return
      const own: Watcher = { root, startedAt: Date.now() }
      watcher = own
      void begin(own).catch((error: unknown) => log(`Pictures: ${error instanceof Error ? error.message : String(error)}`))
    },
  }
}
