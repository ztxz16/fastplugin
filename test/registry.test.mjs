import test from 'node:test'
import assert from 'node:assert/strict'
import { manifests, plan, read, registry, tools } from '../tools/registry.mjs'

const engines = manifests()
const scene = read(new URL('../examples/scene.json', import.meta.url))
const routes = registry(engines, scene.allow)
const extra = { schema: 1, engine: 'alternative', capabilities: ['image.generate'] }

test('an unknown engine can supply a known capability without changing the registry', () => {
  const other = registry([extra], ['image.generate'])
  assert.equal(plan(other, scene.steps.slice(0, 1))[0].engine, 'alternative')
  assert.deepEqual(tools(other, 'mcp'), tools(registry(engines, ['image.generate']), 'mcp'))
})

test('one generated image feeds video and world operations, with a separate audio result', () => {
  const [img, film, world, move, audio] = plan(routes, scene.steps)
  assert.equal(img.engine, 'fastqwenimage')
  assert.equal(film.engine, 'fasth3')
  assert.equal(world.engine, 'fastnomas')
  assert.deepEqual(film.dependsOn, [img.id])
  assert.deepEqual(world.dependsOn, [img.id])
  assert.deepEqual(move.dependsOn, [world.id])
  assert.equal(audio.output, 'audio')
})

test('tools are opt-in and only installed capabilities are available', () => {
  assert.deepEqual(tools(registry(engines, []), 'mcp'), [])
  assert.deepEqual(tools(registry([], scene.allow), 'mcp'), [])
  assert.throws(() => plan(registry(engines, []), scene.steps), /Unavailable/)
  assert.throws(() => registry(engines, ['audio.unknown']), /grant/)
})

test('agent schemas agree on input and do not expose implementation names', () => {
  const [message] = tools(routes, 'messages')
  const [codex] = tools(routes, 'codex')
  const [chat] = tools(routes, 'chat')
  const [mcp] = tools(routes, 'mcp')
  assert.equal(message.name, 'audio_speech')
  assert.equal(message.name, codex.name)
  assert.equal(message.name, mcp.name)
  assert.equal(message.name, chat.function.name)
  assert.deepEqual(message.input_schema, mcp.inputSchema)
  assert.deepEqual(codex.inputSchema, mcp.inputSchema)
  assert.deepEqual(chat.function.parameters, mcp.inputSchema)
  assert.equal(mcp.inputSchema.additionalProperties, false)
  assert.equal(tools(routes, 'messages').length, scene.allow.length)
})

test('generated tool schemas cannot change validation rules for other sessions', () => {
  const schema = tools(routes, 'mcp').find(t => t.name === 'video_animate').inputSchema
  schema.properties.frames.enum.push(5)
  schema.properties.size.enum.push('13x13')
  const [img, film] = scene.steps
  for (const bad of [{ frames: 5 }, { size: '13x13' }]) {
    assert.throws(() => plan(routes, [img, { ...film, input: { ...film.input, ...bad } }]), /Invalid/)
  }
})

test('multiple providers require explicit selection, and stale defaults fail', () => {
  const both = [...engines, extra]
  assert.throws(() => registry(both, scene.allow), /Choose/)
  const pinned = registry(both, scene.allow, { 'image.generate': 'alternative' })
  assert.equal(plan(pinned, scene.steps)[0].engine, 'alternative')
  assert.throws(() => registry(engines, scene.allow, { 'image.generate': 'alternative' }), /binding/)
})

test('reject unsupported versions, execution options, malformed or repeated IDs', () => {
  for (const bad of [{ schema: 2 }, { exec: 'command' }, { engine: '../other' },
    { capabilities: [] }, { capabilities: ['no.such_tool'] },
    { capabilities: ['image.generate', 'image.generate'] }]) {
    assert.throws(() => registry([{ ...extra, ...bad }], []))
  }
  assert.throws(() => registry([extra, extra], []), /duplicate/)
})

test('reject paths, type confusion, missing results, duplicate IDs and untrusted parameters', () => {
  const [img, film, world, move] = scene.steps
  assert.throws(() => plan(routes, [img, img]), /duplicate/)
  assert.throws(() => plan(routes, [film]), /image_id/)
  assert.throws(() => plan(routes, [img, film, { ...world, input: { ...world.input, image_id: film.id } }]), /image_id/)
  assert.throws(() => plan(routes, [img, { ...film, input: { ...film.input, image_id: '/tmp/source.png' } }]), /image_id/)
  assert.throws(() => plan(routes, [{ ...img, input: { prompt: ' ' } }]), /prompt/)
  assert.throws(() => plan(routes, [{ ...img, input: { prompt: 'ok', url: 'http://localhost' } }]), /arguments/)
  assert.throws(() => plan(routes, [img, world, { ...move, input: { ...move.input, action: 'teleport' } }]), /action/)
})

test('a world session cannot be moved by another provider', () => {
  const alternate = { ...extra, capabilities: ['world.move'] }
  const wrong = registry([...engines, alternate], scene.allow, { 'world.move': alternate.engine })
  assert.throws(() => plan(wrong, scene.steps), /different engine/)
})
