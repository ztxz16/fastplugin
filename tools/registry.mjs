// Shared by the offline contract checker and the runtime. No executable discovery.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
export const read = path => JSON.parse(readFileSync(path, 'utf8'))
export function manifests(dir = join(root, 'examples', 'engines')) {
  return readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => read(join(dir, f)))
}
const schema = read(join(root, 'spec', 'engine.v1.schema.json'))
const capabilities = schema.properties.capabilities
const engineId = new RegExp(schema.properties.engine.pattern)
const operationId = new RegExp(capabilities.items.pattern)
const refPattern = '^[a-z][a-z0-9_-]{0,63}$'
const refId = new RegExp(refPattern)
export const isReference = value => typeof value === 'string' && refId.test(value)
export const toolName = capability => capability.replace('.', '_')
const videoSizes = ['832x480', '480x832', '768x448', '448x768', '512x512', '960x544', '544x960', '1344x768', '768x1344']
const frameCounts = Array.from({ length: 14 }, (_, i) => 124 + i * 17)
const profiles = new Map()
const check = (ok, message) => { if (!ok) throw new Error(message) }
const record = obj => obj !== null && typeof obj === 'object' && !Array.isArray(obj)
const exact = (obj, names) => record(obj) && Object.keys(obj).length === names.length &&
  names.every(name => Object.hasOwn(obj, name))

for (const group of manifests(join(root, 'profiles'))) {
  for (const [op, profile] of Object.entries(group)) {
    check(operationId.test(op) && !profiles.has(op), 'Invalid or duplicate profile: ' + op)
    profiles.set(op, profile)
  }
}

// Supply only manifests of installed and enabled engines. The host owns allow
// and bindings. Neither comes from a model-generated tool call.
export function registry(engines, allow, bindings = {}) {
  check(Array.isArray(allow) && allow.every(op => profiles.has(op)), 'Unknown grant')
  check(record(bindings), 'Invalid bindings')
  const ids = new Set()
  const options = new Map()
  for (const m of engines) {
    check(exact(m, schema.required) && m.schema === schema.properties.schema.const, 'Invalid manifest')
    check(typeof m.engine === 'string' && engineId.test(m.engine) && !ids.has(m.engine),
      'Invalid or duplicate engine')
    ids.add(m.engine)
    const ops = m.capabilities
    check(Array.isArray(ops) && ops.length >= capabilities.minItems &&
      ops.length <= capabilities.maxItems && new Set(ops).size === ops.length, 'Invalid capabilities')
    for (const op of ops) {
      check(profiles.has(op), 'Unknown capability: ' + op)
      if (!allow.includes(op)) continue
      if (!options.has(op)) options.set(op, [])
      options.get(op).push(m.engine)
    }
  }
  for (const [op, engine] of Object.entries(bindings)) {
    check(options.get(op)?.includes(engine), 'Invalid binding: ' + op)
  }
  const routes = new Map()
  for (const [op, engines] of options) {
    check(engines.length === 1 || Object.hasOwn(bindings, op), 'Choose a provider for ' + op)
    routes.set(op, bindings[op] ?? engines[0])
  }
  return routes
}

function field(type) {
  if (type === 'video_size') return {
    type: 'string', enum: [...videoSizes], description: 'Video WIDTHxHEIGHT. Prefer 832x480 for landscape or 480x832 for portrait.'
  }
  if (type === 'frames') return {
    type: 'integer', enum: [...frameCounts], description: '24 fps. Default 124 frames (about 5 seconds). Prefer the default unless a longer clip was requested.'
  }
  if (type === 'seed') return { type: 'integer', minimum: 0, maximum: 2147483647 }
  if (type === 'size') return { type: 'string', pattern: '^[0-9]{3,4}x[0-9]{3,4}$',
    description: 'WIDTHxHEIGHT, 512 to 2048 each, multiples of 32. Omit for the configured engine default.' }
  if (Array.isArray(type)) return { type: 'string', enum: [...type] }
  if (type === 'text') return { type: 'string', minLength: 1, maxLength: 4096, pattern: '\\S' }
  return { type: 'string', pattern: refPattern, description: 'An authorized ' + type + ' ID.' }
}

export function tools(routes, format) {
  const names = new Set()
  return [...routes.keys()].sort().map(op => {
    const { inputs, optional, description: text } = profiles.get(op)
    const magi = routes.get(op) === 'fastmagi2' && op.startsWith('video.')
    const description = magi && op === 'video.animate'
      ? 'Animate one authorized PNG image_id as the first frame. Describe motion and sound. Returns an MP4 attachment with audio.'
      : text
    const name = toolName(op)
    check(!names.has(name), 'Tool name collision: ' + name)
    names.add(name)
    const properties = Object.fromEntries(Object.entries({ ...inputs, ...optional }).map(([k, v]) => [k, field(v)]))
    if (magi) {
      delete properties.last_image_id
      delete properties.frames
    }
    const inputSchema = { type: 'object', properties, required: Object.keys(inputs), additionalProperties: false }
    switch (format) {
      case 'messages': return { name, description, input_schema: inputSchema }
      case 'chat': return { type: 'function', function: { name, description, parameters: inputSchema } }
      case 'codex': return { name, description, inputSchema, deferLoading: false }
      case 'mcp': return { name, description, inputSchema }
      default: throw new Error('Unknown tool format')
    }
  })
}

export function validate(op, input, reference) {
  const { inputs, optional = {} } = profiles.get(op)
  const fields = { ...inputs, ...optional }
  check(record(input) && Object.keys(inputs).every(k => Object.hasOwn(input, k)) &&
    Object.keys(input).every(k => Object.hasOwn(fields, k)), 'Unexpected or missing arguments: ' + op)
  for (const [key, value] of Object.entries(input)) {
    const type = fields[key]
    if (type === 'frames' || type === 'video_size') {
      check((type === 'frames' ? frameCounts : videoSizes).includes(value), 'Invalid ' + key)
      continue
    }
    if (type === 'seed') {
      check(Number.isInteger(value) && value >= 0 && value <= 2147483647, 'Invalid seed')
      continue
    }
    check(typeof value === 'string' && value.trim() && !value.includes('\0') &&
      [...value].length <= 4096, 'Invalid ' + key)
    if (type === 'size') {
      check(/^[1-9][0-9]{2,3}x[1-9][0-9]{2,3}$/.test(value) &&
        value.split('x').every(n => +n >= 512 && +n <= 2048 && +n % 32 === 0), 'Invalid size')
    } else if (Array.isArray(type)) {
      check(type.includes(value), 'Unsupported ' + key)
    } else if (type !== 'text') {
      check(isReference(value) && reference(value, type), 'Unknown or incompatible ' + key)
    }
  }
}

// References are symbolic results of earlier steps, never paths or URLs.
// Each step in this preview completes before the next one starts.
export function plan(routes, steps) {
  const outputs = new Map()
  check(Array.isArray(steps), 'Expected steps')
  return steps.map(step => {
    check(exact(step, ['id', 'capability', 'input']), 'Invalid step')
    const { id, capability, input } = step
    check(isReference(id) && !outputs.has(id), 'Invalid or duplicate result ID')
    const engine = routes.get(capability)
    check(engine, 'Unavailable capability: ' + capability)
    const { output } = profiles.get(capability)
    const dependsOn = new Set()
    validate(capability, input, (value, type) => {
      const ref = outputs.get(value)
      if (ref?.type !== type) return false
      if (type === 'world') check(ref.engine === engine, 'World belongs to a different engine')
      dependsOn.add(value)
      return true
    })
    outputs.set(id, { type: output, engine })
    return { id, engine, capability, dependsOn: [...dependsOn], output }
  })
}
