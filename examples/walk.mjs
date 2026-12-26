// Run a complete camera path in one FastPlugin session. Only the host sees disk paths.
import { resolve, join } from 'node:path'
import { parseArgs } from 'node:util'
import { read } from '../tools/registry.mjs'
import { session } from '../runtime/session.mjs'

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: Object.fromEntries(['config', 'output', 'input', 'prompt', 'size', 'seed'].map(name => [name, { type: 'string' }]))
})
const cfg = read(values.config ?? process.env.FASTPLUGIN_CONFIG ?? new URL('nomas.local.json', import.meta.url))
const output = resolve(values.output ?? cfg.output ?? './fastplugin-results')
const stop = new AbortController()
for (const sig of ['SIGINT','SIGTERM']) process.once(sig, () => stop.abort())
const api = await session(cfg, output, { signal: stop.signal })
try {
  const start = { prompt: values.prompt ?? 'First person view on a forest trail overlooking a mountain lake at sunrise.' }
  if (values.size) start.size = values.size
  if (values.seed !== undefined) start.seed = Number(values.seed)
  if (values.input) {
    await api.grant('input', resolve(values.input))
    start.image_id = 'input'
  }
  const report = item => console.log(JSON.stringify({ ...item, path: join(output, item.name) }))
  const first = await api.call('world_create', start)
  report(first)
  for (const action of positionals) {
    report(await api.call('world_move', { world_id: first.world_id, action }))
  }
} finally { await api.close() }
