// JSON-RPC over newline-delimited stdio. MCP clients discover tools and receive
// resource links. Only an explicit resources/read request transfers media bytes.
import { createInterface } from 'node:readline'
import metadata from '../package.json' with { type: 'json' }

const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
export async function serve(api, input, output, signal) {
  const calls = new Map()
  const inflight = new Set()
  let initialized = false
  const send = message => output.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
  const fail = (id, code, message) => send({ id, error: { code, message } })
  async function handle(req) {
    if (req?.jsonrpc !== '2.0' || typeof req.method !== 'string') {
      return fail(null, -32600, 'Invalid request')
    }
    const { id, method, params = {} } = req
    if (id === undefined) {
      if (method === 'notifications/cancelled') calls.get(params?.requestId)?.abort()
      return
    }
    if (!(typeof id === 'string' || Number.isSafeInteger(id)) || calls.has(id)) {
      return fail(null, -32600, 'Invalid or duplicate request id')
    }
    if (!params || typeof params !== 'object' || Array.isArray(params)) return fail(id, -32602, 'Invalid parameters')
    const reply = result => send({ id, result })
    if (method === 'initialize') {
      initialized = true
      return reply({
        protocolVersion: versions.includes(params.protocolVersion) ? params.protocolVersion : versions[0],
        capabilities: { tools: {}, resources: { listChanged: false } },
        serverInfo: { name: metadata.name, version: metadata.version }
      })
    }
    if (method === 'ping') return reply({})
    if (!initialized) return fail(id, -32002, 'Initialize first')
    if (method === 'tools/list') return reply({ tools: api.tools() })
    if (method === 'resources/list') return reply({ resources: api.resources() })
    if (method === 'resources/templates/list') return reply({ resourceTemplates: [] })
    if (method === 'resources/read') {
      try {
        const { data, mimeType } = await api.readResource(params.uri)
        return reply({ contents: [{ uri: params.uri, mimeType, blob: data.toString('base64') }] })
      } catch { return fail(id, -32002, 'Unknown or changed resource') }
    }
    if (method !== 'tools/call') return fail(id, -32601, 'Unknown method')
    if (calls.size >= 4) return fail(id, -32000, 'Too many outstanding calls')
    const controller = new AbortController()
    calls.set(id, controller)
    const token = params._meta?.progressToken
    try {
      const asset = await api.call(params.name, params.arguments, {
        signal: AbortSignal.any([controller.signal, signal]),
        onProgress({ progress, stage }) {
          if (typeof token === 'string' || Number.isFinite(token)) {
            send({ method: 'notifications/progress',
              params: { progressToken: token, progress, total: 100, message: stage } })
          }
        }
      })
      reply({ structuredContent: asset, content: [
        { type: 'text', text: JSON.stringify(asset) },
        { type: 'resource_link', uri: asset.uri, name: asset.name, mimeType: asset.mimeType, size: asset.bytes }
      ] })
    } catch (err) {
      if (controller.signal.aborted) return fail(id, -32800, 'Cancelled')
      reply({ isError: true, content: [{ type: 'text', text: err.message.slice(0, 256) }] })
    } finally { calls.delete(id) }
  }

  const lines = createInterface({ input, crlfDelay: Infinity, terminal: false })
  const stop = () => { lines.close(); input.pause() }
  signal.addEventListener('abort', stop, { once: true })
  try {
    for await (const line of lines) {
      if (line.length > 65536) { fail(null, -32600, 'Request too long'); continue }
      let req
      try { req = JSON.parse(line) } catch { fail(null, -32700, 'Parse error'); continue }
      const task = handle(req).catch(() => fail(req?.id ?? null, -32603, 'Internal error'))
      inflight.add(task)
      task.finally(() => inflight.delete(task))
    }
  } finally {
    signal.removeEventListener('abort', stop)
    for (const controller of calls.values()) controller.abort()
    await Promise.allSettled(inflight)
    await api.close?.()
  }
}
