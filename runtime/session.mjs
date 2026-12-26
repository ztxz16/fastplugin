import { registry, toolName, tools, validate } from '../tools/registry.mjs'
import { randomBytes } from 'node:crypto'
import { attachments } from './attachments.mjs'
import { connect, mediaOps } from './jobs.mjs'

function ensure(ok, message) { if (!ok) throw new Error(message) }

function validateConfig(config) {
  const { engines, allow, timeoutMs = 1800000 } = config
  ensure(Object.keys(config).every(key => ['engines', 'allow', 'bindings', 'timeoutMs', 'output'].includes(key)),
    'Unknown configuration property')
  ensure(Array.isArray(engines) && engines.length > 0 && engines.length <= 32, 'Invalid engine list')
  ensure(engines.every(e => e && typeof e.engine === 'string' &&
    Object.keys(e).every(k => ['engine', 'endpoint', 'tokenFile'].includes(k))), 'Invalid engine configuration')
  ensure(new Set(engines.map(e => e.engine)).size === engines.length, 'Duplicate engine')
  ensure(Array.isArray(allow) && allow.every(op => mediaOps.includes(op)), 'Unsupported runtime grant')
  ensure(Number.isInteger(timeoutMs) && timeoutMs >= 1000 && timeoutMs <= 7200000, 'Invalid timeoutMs')
  return timeoutMs
}

export async function session(config, output, { signal, onUnavailable = () => {} } = {}) {
  const timeoutMs = validateConfig(config)
  signal?.throwIfAborted()
  const providers = await Promise.all(config.engines.map(async engine => {
    try { return await connect(engine, signal) }
    catch (err) {
      signal?.throwIfAborted()
      onUnavailable(engine.engine, err)
      return null
    }
  }))
  const online = new Map(providers.filter(Boolean).map(p => [p.manifest.engine, p]))
  const manifests = [...online.values()].map(p => p.manifest)
  const routes = registry(manifests, config.allow, config.bindings)
  if (routes.has('world.move') && routes.get('world.move') !== routes.get('world.create')) {
    routes.delete('world.move')
  }
  const names = new Map([...routes.keys()].map(op => [toolName(op), op]))
  const files = attachments(output)
  let world, moving = false
  const worlds = online.get(routes.get('world.create'))
  async function close() {
    world = undefined
    await worlds?.release()
  }

  async function explore(input, abort, onProgress) {
    ensure(!moving, 'Wait for the current world operation')
    ensure(!world || input.world_id, 'A world is already active')
    moving = true
    try {
      const image = input.image_id && await files.read(input.image_id)
      const result = await worlds.explore(input, image, abort, onProgress)
      const asset = await files.save('video', result, abort)
      world ??= 'world_' + randomBytes(16).toString('hex')
      onProgress({ progress: 100, stage: 'completed' })
      return { ...asset, world_id: world }
    } catch (err) {
      // A failed download or validation can follow a committed camera move.
      await close()
      throw err
    } finally { moving = false }
  }

  async function call(name, input, { signal: cancellation, onProgress = () => {} } = {}) {
    const op = names.get(name)
    ensure(op, 'Tool is unavailable or unauthorized')
    validate(op, input, (id, kind) => kind === 'world' ? id === world : files.has(id, kind))
    const abort = AbortSignal.any([signal, cancellation, AbortSignal.timeout(timeoutMs)].filter(Boolean))
    abort.throwIfAborted()
    const kind = op.split('.')[0]
    if (kind === 'world') return explore(input, abort, onProgress)
    const sources = {}
    if (op === 'image.edit') sources.image = await files.read(input.image_id)
    if (op === 'video.animate') {
      sources.first_frame = await files.read(input.image_id)
      if (input.last_image_id) sources.last_frame = await files.read(input.last_image_id)
    }
    const engine = online.get(routes.get(op))
    const result = await engine.generate(kind, input, sources, abort, onProgress)
    const asset = await files.save(kind, result, abort)
    onProgress({ progress: 100, stage: 'completed' })
    return asset
  }

  return {
    tools: (format = 'mcp') => tools(routes, format),
    grant: files.grant,
    resources: files.resources,
    readResource: files.readResource,
    resource: async uri => (await files.readResource(uri)).data,
    call, close
  }
}
