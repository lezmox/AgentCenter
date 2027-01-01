// Counts what the model writes while it is still being written, as Claude Code's own status line does: from the length of
// the text, four characters to a token. The transcript only tells of a message once it is through.
// The count is all that leaves here: `<config>/agentcenter/<session>.json`, there only while something is being written.
import type { Register } from 'claude-code'

const PAUSE = 250
const PER_TOKEN = 4

export const register: Register = on => {
  // The main conversation and its agents write at the same time.
  const writing = new Map<string, number>()
  let file = ''
  let wroteAt = 0
  let last: Promise<void> | undefined

  on('turn.step', async function* ($, e, next) {
    const key = `${e.turnId}/${e.agentId ?? ''}/${e.index}`
    const tell = (): Promise<void> => {
      const tokens = Math.round([...writing.values()].reduce((sum, n) => sum + n, 0) / PER_TOKEN)
      return writing.size ? $.fs.write(file, JSON.stringify({ tokens })) : $.fs.remove(file)
    }
    const stream = next(e)
    try {
      if (!file) {
        const config = (await $.env.get('CLAUDE_CONFIG_DIR')) || `${(await $.env.get('USERPROFILE')) || (await $.env.get('HOME'))}/.claude`
        file = `${config}/agentcenter/${await $.session.id()}.json`
      }
    } catch {
      // Without a place to write to there is nothing to tell, and the answer goes on.
    }
    try {
      for await (const chunk of stream) {
        const text = chunk.kind === 'text' || chunk.kind === 'thinking' ? chunk.text : chunk.kind === 'input' ? chunk.json : ''
        if (text) writing.set(key, (writing.get(key) ?? 0) + text.length)
        // Not waited for: no piece of the answer is held up.
        if (text && file && !last && Date.now() - wroteAt >= PAUSE) {
          wroteAt = Date.now()
          last = tell().catch(() => undefined).finally(() => (last = undefined))
        }
        yield chunk
      }
      return await stream.result
    } finally {
      writing.delete(key)
      if (file && wroteAt) {
        await last
        await tell().catch(() => undefined)
      }
    }
  })
}
