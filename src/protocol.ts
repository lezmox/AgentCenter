// What the worker tells the panel, and what the panel may ask of it.
import type { Agent, Call, Limit, Photo, Roadmap, Status, Step, Suggestion } from './types'

/** Everything the panel draws, but for the pictures' bytes. `now` is the worker's clock when it was made. */
export type Snapshot = {
  now: number
  language: 'en' | 'de' | 'auto'
  /** False where the focused workspace has no Claude session to show. */
  hasSession: boolean
  model: string
  status: Status
  /** The latest 100 at most, oldest first. */
  calls: Call[]
  plan: Step[]
  agents: Agent[]
  suggestions: Suggestion[]
  /** How long the last agents of each type took, in milliseconds. */
  typical: Record<string, number[]>
  limits: Limit[]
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
    'suggestions.pick': { input: { id: string }; output: { ok: boolean } }
    'suggestions.clear': { input: null; output: { ok: boolean } }
    /** Types text into the session's terminal without sending it; where there is none, `text` comes back to be copied. */
    'suggestions.take': { input: null; output: { typed: boolean; text: string } }
    'roadmap.approve': { input: null; output: { typed: boolean; text: string } }
  }
  interface PluginPanelEvents {
    'snapshot.changed': Snapshot
  }
}
