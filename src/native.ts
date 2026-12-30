// The helper program of Windows (windows/*.cs): the popup's window, the picture viewer, the search for pictures, the tones.
// The plugin has no dependencies, so Node's own typings are missing here.
// @ts-ignore
import { execFile } from 'node:child_process'
// @ts-ignore
import { createHash, randomBytes } from 'node:crypto'
// @ts-ignore
import { mkdir, readFile, readdir, rename, rm, stat } from 'node:fs/promises'
// @ts-ignore
import { homedir } from 'node:os'
// @ts-ignore
import { join } from 'node:path'
// @ts-ignore
import process from 'node:process'

export const isWindows: boolean = process.platform === 'win32'

const SOURCES = ['program.cs', 'window.cs', 'svg.cs', 'viewer.cs', 'pictures.cs']

const WEEK = 7 * 24 * 3600_000

const isThere = (path: string): Promise<boolean> => stat(path).then(() => true, () => false)

const build = async (root: string): Promise<string> => {
  const source = join(root, 'windows')
  const manifest = join(source, 'app.manifest')
  const sources = SOURCES.map(f => join(source, f))
  const hash = createHash('sha256')
  for (const file of [manifest, ...sources]) hash.update(await readFile(file))
  const home = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'AgentCenter')
  const folder = `window-${hash.digest('hex').slice(0, 16)}`
  const exe = join(home, folder, 'AgentCenter.exe')
  if (await isThere(exe)) return exe

  const fresh = join(home, `${folder}-${randomBytes(4).toString('hex')}`)
  await mkdir(fresh, { recursive: true })
  try {
    const csc = join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe')
    const args = ['/nologo', '/target:winexe', '/platform:x64', '/optimize+', `/win32manifest:${manifest}`, `/out:${join(fresh, 'AgentCenter.exe')}`, ...sources]
    await new Promise<void>((ok, fail) => {
      execFile(csc, args, { windowsHide: true, timeout: 30_000 }, (err: Error | null, stdout: string) =>
        err ? fail(new Error(`The Windows helper could not be built: ${String(stdout).trim() || err.message}`)) : ok(),
      )
    })
    // Only a finished build gets the name that is looked for; another Orca may have been faster.
    await rename(fresh, join(home, folder)).catch(async (err: unknown) => {
      if (!(await isThere(exe))) throw err
    })
  } finally {
    await rm(fresh, { recursive: true, force: true }).catch(() => undefined)
  }
  // Builds of earlier versions. A young one may be another Orca's, which starts it again and again.
  for (const old of await readdir(home)) {
    if (!/^window-[0-9a-f]{16}$/.test(old) || old === folder) continue
    const { mtimeMs } = await stat(join(home, old)).catch(() => ({ mtimeMs: Date.now() }))
    if (Date.now() - mtimeMs > WEEK) await rm(join(home, old), { recursive: true, force: true }).catch(() => undefined)
  }
  return exe
}

let built: Promise<string> | undefined
let building: Promise<string> | undefined
/** Where the helper is; compiled the first time, and again whenever its source changed or it was deleted. */
export const helper = async (root: string): Promise<string> => {
  const last = await built?.catch(() => undefined)
  if (last && (await isThere(last))) return last
  // Those who ask at the same time share one build.
  return (building ??= built = build(root).finally(() => (building = undefined)))
}
