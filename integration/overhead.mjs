// Same warm native process, alternating direct HTTP and the complete adapter.
// Direct uses synchronous /generations and downloads all bytes. The adapter
// also verifies the PNG and hash, writes an attachment and handles progress.
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { session } from '../runtime/session.mjs'

const file = process.env.FASTPLUGIN_CONFIG
const cfg = JSON.parse(readFileSync(file, 'utf8'))
if (cfg.engines.length !== 1) throw new Error('Expected one engine')
const api = await session(cfg, process.argv[2] ?? './fastplugin-results')
if (!api.tools().some(t => t.name === 'image_generate')) throw new Error('Engine unavailable')
const { endpoint, tokenFile } = cfg.engines[0]
const headers = tokenFile ? { Authorization: 'Bearer ' + readFileSync(tokenFile, 'utf8').trim() } : {}
async function direct(input) {
  const [w, h] = input.size.split('x').map(Number)
  const res = await fetch(endpoint + '/v1/images/generations', {
    method: 'POST', redirect: 'error', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...input, min_generation_area: w * h })
  })
  if (!res.ok) throw new Error('Generation failed: ' + res.status)
  const url = (await res.json()).data[0].url
  if (!/^\/v1\/images\/jobs\/image_\d+_\d+\/content$/.test(url)) throw new Error('Invalid job')
  const png = await fetch(endpoint + url, { headers, redirect: 'error' })
  if (!png.ok) throw new Error('Cannot retrieve PNG')
  return createHash('sha256').update(new Uint8Array(await png.arrayBuffer())).digest('hex')
}
const median = arr => {
  const sorted = [...arr].sort((a,b) => a-b)
  return (sorted[Math.floor(arr.length / 2)] + sorted[Math.floor((arr.length-1) / 2)]) / 2
}
for (const size of ['1024x1024', '2048x2048']) {
  const base = [], plugin = []
  for (let i = 0; i <= 6; i++) {
    const input = { size, seed: 3829 + i, prompt: 'A watercolor of a yellow tram on a stone bridge at sunrise.' }
    let hash
    for (const usePlugin of [i % 2 === 0, i % 2 !== 0]) {
      const start = performance.now()
      const result = usePlugin ? (await api.call('image_generate', input)).sha256 : await direct(input)
      const elapsed = Math.round(performance.now() - start)
      if (i) (usePlugin ? plugin : base).push(elapsed)
      if (hash && result !== hash) throw new Error('PNG differs for seed ' + input.seed)
      hash = result
    }
  }
  console.log(JSON.stringify({ size, direct_ms: base, plugin_ms: plugin,
    direct_median: median(base), plugin_median: median(plugin),
    difference_ms: median(plugin) - median(base) }))
}
