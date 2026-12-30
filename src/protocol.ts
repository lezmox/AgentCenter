// What the worker tells the panel, and what the panel may ask of it.
import type { Agent, Call, Job, Photo, Roadmap, Status, Step } from './types'

/** Another agent of the workspace, beside the session the snapshot is about: any kind Orca runs. */
export type Peer = {
  id: string
  /** Orca's name of its kind: 'claude', 'antigravity', 'codex' ... */
  agent: string
  title: string
  model: string
  status: Status
  /** Empty for a kind whose transcript cannot be read. */
  calls: Call[]
  jobs: Job[]
  plan: Step[]
  agents: Agent[]
}

/** Sent every three seconds, apart from the snapshot, which is large. */
export type Live = {
  /** The whole computer's, in percent. */
  cpu: number
  /** Memory in bytes: in use, and all there is. */
  used: number
  size: number
  /** Tokens a second over the last minute, and all that the sessions shown have written. */
  rate: number
  total: number
  /** Tokens in each ten seconds of the last five minutes, the newest last. */
  bars: number[]
}

/** Everything the panel draws, but for the pictures' bytes. `now` is the worker's clock when it was made. */
export type Snapshot = {
  now: number
  language: 'en' | 'de' | 'auto'
  /** False where the focused workspace has no agent to show. */
  hasSession: boolean
  /** The kind of agent `status`, `calls`, `plan` and `agents` are about, as in Peer. */
  agent: string
  peers: Peer[]
  model: string
  status: Status
  /** The latest 100 at most, oldest first. */
  calls: Call[]
  jobs: Job[]
  plan: Step[]
  agents: Agent[]
  /** How long the last agents of each type took, in milliseconds. */
  typical: Record<string, number[]>
  roadmap: Roadmap | null
  /** The newest first. */
  photos: Photo[]
  chimes: boolean
}

declare module 'orca' {
  interface PluginRequests {
    'snapshot.get': { input: null; output: Snapshot }
    /** The base64 of a picture's small copy (PNG or JPEG), or null once it is gone. Photos are named `<path>|<at>`. */
    'photo.get': { input: { key: string }; output: { data: string | null } }
    'photo.open': { input: { key: string }; output: { ok: boolean } }
    'chimes.toggle': { input: null; output: { chimes: boolean } }
    'popup.get': { input: null; output: { isOpen: boolean } }
    'popup.close': { input: null; output: null }
    /** An open panel asks for it when the popup comes up: Orca closes the page of a panel that is out of sight. */
    'panel.hide': { input: null; output: { ok: boolean } }
    /** Types text into the session's terminal without sending it; where there is none, `text` comes back to be copied. */
    'roadmap.approve': { input: null; output: { typed: boolean; text: string } }
  }
  interface PluginPanelEvents {
    'snapshot.changed': Snapshot
    'live.changed': Live
    'popup.changed': { isOpen: boolean }
  }
}
