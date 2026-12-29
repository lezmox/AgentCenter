// What the worker takes from the computer: Claude Code's transcripts, Orca's usage readings, the project's pictures, and the tones.
// The plugin has no dependencies, so Node's own typings are missing here.
// @ts-ignore
import { spawn } from 'node:child_process'
// @ts-ignore
import { createReadStream, existsSync } from 'node:fs'
// @ts-ignore
import { readFile, readdir, stat } from 'node:fs/promises'
// @ts-ignore
import { homedir } from 'node:os'
// @ts-ignore
import { join } from 'node:path'
// @ts-ignore
import process from 'node:process'
// @ts-ignore
import { fileURLToPath } from 'node:url'
import type { Limit, Photo } from './types'
import { photoIn } from './photo'
import { createTranscript } from './transcript'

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
        value = parse(await readFile(path, 'utf8'))
        seen = at
      }
      return value
    }
    seen = ''
    return (value = none)
  }
}

// --- the transcript --------------------------------------------------------

const utf8 = new TextDecoder()
const SESSION = /^(?!agent-)[\w-]+$/

/** The session's transcript; without a session id the newest one of the workspace's own folder. */
export const findTranscript = async (workspace: string, sessionId: string | null | undefined): Promise<string | null> => {
  const projects = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects')
  const own = join(projects, workspace.replace(/[^a-zA-Z0-9]/g, '-'))
  if (sessionId && SESSION.test(sessionId)) {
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

export type Session = { path: string; read(): Promise<boolean>; state: ReturnType<typeof createTranscript>['state'] }

/** One session with its agents. `read` takes in what is new; once it says false, the session is to be opened again. */
export const openSession = (path: string): Session => {
  const transcript = createTranscript()
  const main = tail(path, line => transcript.main(line))
  const dir = join(path.slice(0, -'.jsonl'.length), 'subagents')
  const agents = new Map<string, () => Promise<boolean>>()
  const metas = new Map<string, (paths: string[]) => Promise<unknown>>()
  return {
    path,
    state: () => transcript.state(),
    read: async () => {
      if (!(await main())) return false
      for (const name of await namesIn(dir)) {
        const [, id, kind] = /^agent-(.+?)\.(jsonl|meta\.json)$/.exec(name) ?? []
        if (!id) continue
        if (kind === 'jsonl') {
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

// --- the usage limits ------------------------------------------------------

/** Where Orca keeps its data. It names the folder to its plugins; the rest is where that is by default. */
const userData = (): string =>
  process.env.ORCA_USER_DATA_PATH ||
  (process.platform === 'win32'
    ? join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'orca')
    : process.platform === 'darwin'
      ? join(homedir(), 'Library', 'Application Support', 'orca')
      : join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'orca'))
export const usageFile = (): string => join(userData(), 'orca-usage-readings.json')

const KIND: Record<string, string> = { session: 'five_hour', weekly: 'seven_day' }

/** shortcut: Orca's file is undocumented and any other shape shows no limits, upgrade once the plugin API reports usage. */
export const usageIn = (text: string): Limit[] => {
  try {
    const { version, series } = JSON.parse(text)
    if (version !== 1) return []
    const accounts = new Map<string, { at: number; limits: Limit[] }>()
    for (const [name, one] of Object.entries<any>(series)) {
      const [, account, window] = /^local\|claude\|(.*)\|(session|weekly)$/.exec(name) ?? []
      if (account === undefined || !window) continue
      const [at, percentUsed, resets] = one.points.at(-1)
      if (!Number.isFinite(at) || !Number.isFinite(percentUsed)) return []
      const known = accounts.get(account) ?? { at: 0, limits: [] }
      const limit = { kind: KIND[window]!, percentUsed, ...(Number.isFinite(resets) && { resetsAt: new Date(resets * 1000).toISOString() }) }
      accounts.set(account, { at: Math.max(known.at, at), limits: [...known.limits, limit] })
    }
    const newest = [...accounts.values()].sort((a, b) => b.at - a.at)[0]
    return newest?.limits.sort((a, b) => a.kind.localeCompare(b.kind)) ?? []
  } catch {
    return []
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

// Paths go by the environment: nothing in a name can become part of a command.
const powershell = (command: string, env: Record<string, string>): Promise<boolean> =>
  run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], env)

export const play = async (file: string): Promise<void> => {
  if (process.platform === 'win32') await powershell('(New-Object Media.SoundPlayer $env:AGENT_CENTER_SOUND).PlaySync()', { AGENT_CENTER_SOUND: file })
  else if (process.platform === 'darwin') await run('afplay', [file])
  else if (!(await run('paplay', [file]))) await run('aplay', ['-q', file])
}

/** A picture in the system's own viewer. Linux has none to open. */
export const openFile = (path: string): Promise<boolean> =>
  process.platform === 'win32'
    ? powershell("$ErrorActionPreference = 'Stop'; [Diagnostics.Process]::Start([Diagnostics.ProcessStartInfo]@{ FileName = $env:AGENT_CENTER_OPEN; UseShellExecute = $true }) | Out-Null", { AGENT_CENTER_OPEN: path })
    : run('open', ['--', path])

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

/** The newest pictures of one folder at a time, found by a child process; their bytes stay here. */
export const createPhotos = (plugin: string, log: Log) => {
  const bytes = new Map<string, string>()
  // What came in since the last list.
  const fresh = new Map<string, Photo>()
  let photos: Photo[] = []
  type Watcher = { root: string; startedAt: number; child?: any }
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
    } else if (line.startsWith('LISTE\t')) list(line.trim().split('\t').slice(1))
  }

  return {
    list: (): Photo[] => photos,
    data: (key: string): string | null => bytes.get(key) ?? null,
    /** Looks in this folder from now on, or nowhere; a search that broke off is begun again after a while. */
    watch: (root: string | undefined): void => {
      if (watcher && watcher.root === root && (watcher.child || Date.now() - watcher.startedAt < RETRY)) return
      if (watcher?.root !== root) list([])
      watcher?.child?.kill()
      watcher = undefined
      if (!root || !plugin || process.platform === 'linux' || !isSearchable(root)) return
      const [command, args] =
        process.platform === 'win32'
          ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', join(plugin, 'scripts', 'photo.ps1'), '-Root', root]]
          : ['/bin/zsh', ['-f', join(plugin, 'scripts', 'photo.sh'), root]]
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true })
      const own: Watcher = { root, startedAt: Date.now(), child }
      watcher = own
      let rest = ''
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
        if (watcher === own) log(`Pictures: the search ended with ${code}`)
      })
    },
  }
}
