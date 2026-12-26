import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { crc32, deflateSync } from 'node:zlib'
import { session } from '../runtime/session.mjs'
import { serve } from '../runtime/mcp.mjs'

function png(width = 512, level = 1) {
  function chunk(name, data) {
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length)
    out.write(name, 4)
    data.copy(out, 8)
    out.writeUInt32BE(crc32(out.subarray(4, -4)), out.length - 4)
    return out
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(width, 4)
  header.set([8, 6], 8)
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(width * (4 * width + 1)), { level })),
    chunk('IEND', Buffer.alloc(0))])
}
const input = { prompt: 'A field of daisies', size: '512x512', seed: 0 }
const manifest = { schema: 1, engine: 'fasth3image', capabilities: ['image.generate', 'image.edit'] }

async function fixture(t, opts = {}) {
  const provider = opts.engine ? { ...manifest, engine: opts.engine } : manifest
  const root = await mkdtemp(join(tmpdir(), 'h3-plugin-'))
  const key = join(root, 'key')
  await writeFile(key, 'fixture-only\n')
  const calls = []
  const server = createServer(async (req, res) => {
    const raw = []
    for await (const part of req) raw.push(part)
    calls.push({ url: req.url, method: req.method, data: Buffer.concat(raw) })
    const send = data => res.end(JSON.stringify(data))
    if (req.headers.authorization !== 'Bearer fixture-only') return res.writeHead(401).end()
    if (req.url === '/health') return send({ status: 'ready' })
    if (req.url === '/v1/plugin') return send(provider)
    if (req.url === '/v1/images/jobs') {
      if (opts.busy) return res.writeHead(429).end()
      return send({ id: opts.badId ?? 'image_1_1', status: 'queued', stage: 'queued', progress: 0 })
    }
    if (req.url.endsWith('/cancel')) return send({})
    if (req.url === '/v1/images/jobs/image_1_1') {
      return send({ ...input, ...opts.job, id: 'image_1_1', status: opts.status ?? 'completed',
        url: 'https://never-follow.invalid/redirect' })
    }
    if (req.url.endsWith('/content')) {
      res.setHeader('content-type', 'image/png')
      return res.end(opts.bytes ?? png())
    }
    res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    server.close()
    await rm(root, { recursive: true, force: true })
  })
  const engine = { engine: provider.engine, endpoint: 'http://127.0.0.1:' + server.address().port, tokenFile: key }
  const config = { engines: [engine], allow: opts.allow ?? manifest.capabilities }
  const api = await session(config, root)
  return { root, calls, api, config, engine }
}

test('Qwen generation and editing use native dimensions without H3-only parameters', async t => {
  const { api, calls } = await fixture(t, { engine: 'fastqwenimage', job: {size:'1024x1024'}, bytes:png(1024) })
  assert.match(api.tools()[0].inputSchema.properties.size.description, /engine default/)
  const first = await api.call('image_generate', {prompt:input.prompt, seed:0})
  assert.deepEqual(JSON.parse(calls.find(x => x.method === 'POST').data), {...input, size:'1024x1024'})
  const edit = await api.call('image_edit', {image_id:first.image_id, prompt:'Make it blue'})
  assert.equal(edit.width, 1024)
  const body = calls.filter(x => x.method === 'POST').at(-1).data
  assert.ok(body.includes(png(1024)))
  assert.ok(!body.includes('min_generation_area'))
})

test('generate, retrieve, edit the exact bytes and reject a tampered attachment', async t => {
  const { api, calls, root, config } = await fixture(t)
  assert.deepEqual(api.tools().map(t => t.name), ['image_edit', 'image_generate'])
  const stages = []
  const a = await api.call('image_generate', input, { onProgress: s => stages.push(s.stage) })
  assert.deepEqual(stages, ['queued', 'completed'])
  assert.equal(JSON.parse(calls[2].data).min_generation_area, 512 * 512)
  assert.equal(JSON.parse(calls[2].data).seed, 0)
  assert.deepEqual(await api.resource(a.uri), png())
  const edit = { ...input, image_id: a.image_id }
  const b = await api.call('image_edit', edit)
  assert.notEqual(b.image_id, a.image_id)
  const body = calls.filter(r => r.method === 'POST').at(-1).data
  assert(body.includes(png()))
  assert.equal(body.subarray(-4).toString(), '--\r\n')
  const other = await session(config, root)
  await assert.rejects(other.call('image_edit', edit), /image_id/)
  await assert.rejects(other.resource(b.uri), /Unknown/)
  await other.grant(a.image_id, join(root, a.name), a.sha256)
  assert.deepEqual(await other.resource(a.uri), png())
  await writeFile(join(root, a.name), 'tampered')
  await assert.rejects(api.call('image_edit', edit), /changed/)
  assert.deepEqual(await readFile(join(root, b.name)), png())
})

test('defer trusted grants until use and reject unavailable, corrupted or changed files before upload', async t => {
  const { api, calls, root } = await fixture(t)
  const path = join(root, 'private-name.png')
  const digest = bytes => createHash('sha256').update(bytes).digest('hex')
  const edit = image_id => api.call('image_edit', { ...input, image_id })
  await assert.rejects(api.grant('bad', path, ''), /checksum/)
  await api.grant('later', path, digest(png()))
  assert.equal(api.tools().length, 2)
  await assert.rejects(edit('later'), e => e.message === 'Image unavailable')
  await writeFile(path, 'not png')
  await assert.rejects(edit('later'), /changed/)
  await api.grant('corrupt', path, digest('not png'))
  await assert.rejects(edit('corrupt'), /Invalid PNG/)
  assert.equal(calls.length, 2)
  await writeFile(path, png())
  assert.deepEqual(await api.resource('fastplugin://image/later'), png())
  await writeFile(path, 'changed after first use')
  await assert.rejects(edit('later'), /changed/)
})

test('scopes, revoked or mismatched engine, and input validation fail closed', async t => {
  const { api, calls, root, config, engine } = await fixture(t, { allow: ['image.generate'] })
  assert.equal(api.tools().length, 1)
  await assert.rejects(api.call('image_edit', input), /unauthorized/)
  for (const bad of [{ path: '/etc' }, { url: 'http://example.org' }, { prompt: ' ' },
    { seed: -1 }, { seed: 1.25 }, { size: '2049x2049' }, { size: '512x513' }, { size: 99 }]) {
    await assert.rejects(api.call('image_generate', { ...input, ...bad }))
  }
  assert.equal(calls.length, 2)
  for (const wrong of [{ engine: 'different' }, { tokenFile: undefined },
    { endpoint: 'http://127.0.0.1:80@invalid' }, { endpoint: 'https://example.org' }]) {
    assert.deepEqual((await session({ ...config, engines: [{ ...engine, ...wrong }] }, root)).tools(), [])
  }
  await assert.rejects(session({ ...config, bindings: { 'image.generate': 'missing' } }, root), /binding/)
})

test('supports a full native 2048-square RGBA canvas including DEFLATE overhead', async t => {
  const bytes = png(2048, 0)
  assert(bytes.length > 16 << 20)
  const { api } = await fixture(t, { job: { size: '2048x2048' }, bytes })
  assert.equal((await api.call('image_generate', { prompt: 'orchard' })).bytes, bytes.length)
})

test('invalid jobs never escape the engine endpoint or publish a broken PNG', async t => {
  for (const opt of [{ badId: '../files' }, { status: 'failed' }, { job: { seed: 1 } },
    { bytes: png().subarray(0, -1) }, { bytes: png(1024) }, { busy: true }]) {
    const { api, calls } = await fixture(t, opt)
    await assert.rejects(api.call('image_generate', input))
    assert.deepEqual(api.resources(), [])
    assert.equal(calls.filter(r => r.url === '/v1/images/jobs').length, 1)
  }
})

test('abort cancels the exact job and publishes no partial attachment', async t => {
  const { api, calls } = await fixture(t)
  const c = new AbortController()
  await assert.rejects(api.call('image_generate', input,
    { signal: c.signal, onProgress: () => c.abort() }), { name: 'AbortError' })
  assert.equal(calls.at(-1).url, '/v1/images/jobs/image_1_1/cancel')
  assert.deepEqual(api.resources(), [])
})

test('session cancellation covers discovery, running jobs and subsequent calls', async t => {
  const { config, calls, root } = await fixture(t)
  const shutdown = new AbortController()
  const { signal } = shutdown
  const managed = await session(config, root, { signal })
  await assert.rejects(managed.call('image_generate', input, {
    onProgress: () => shutdown.abort()
  }), { name: 'AbortError' })
  assert.equal(calls.at(-1).url, '/v1/images/jobs/image_1_1/cancel')
  const count = calls.length
  await assert.rejects(managed.call('image_generate', input), { name: 'AbortError' })
  await assert.rejects(session(config, root, { signal }), { name: 'AbortError' })
  assert.deepEqual(managed.resources(), [])
  assert.equal(calls.length, count)
})

test('attachments must match the complete resource URI and the granted ID type', async t => {
  const { api, root } = await fixture(t)
  const file = join(root, 'test.png')
  await writeFile(file, png())
  await assert.rejects(api.grant(['sample'], file), /Invalid input ID/)
  await api.grant('sample', file)
  for (const prefix of ['file://', 'fastplugin://video/', 'fastplugin://image/sub/']) {
    await assert.rejects(api.resource(prefix + 'sample'), /Unknown/)
  }
  const resource = await api.readResource('fastplugin://image/sample')
  assert.equal(resource.mimeType, 'image/png')
  assert.deepEqual(resource.data, png())
})

test('MCP negotiation, progress, structured tool result, resource read and unknown method', async t => {
  const { api } = await fixture(t)
  const stdin = new PassThrough(), stdout = new PassThrough()
  const all = []
  stdout.on('data', line => all.push(JSON.parse(line)))
  const done = serve(api, stdin, stdout, new AbortController().signal)
  async function request(id, method, params) {
    stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
    while (!all.some(m => m.id === id)) await once(stdout, 'data', { signal: AbortSignal.timeout(2000) })
    return all.find(m => m.id === id)
  }
  assert.equal((await request(1, 'tools/list')).error.code, -32002)
  assert.equal((await request(2, 'initialize', { protocolVersion: '2025-06-18' })).result.protocolVersion, '2025-06-18')
  assert.equal((await request(3, 'tools/list')).result.tools.length, 2)
  const reply = (await request(4, 'tools/call', { name: 'image_generate', arguments: input,
    _meta: { progressToken: 0 } })).result
  assert(all.some(v => v.params?.progressToken === 0 && v.params.progress === 100))
  assert(!JSON.stringify(reply).includes('base64'))
  const uri = reply.structuredContent.uri
  assert.equal((await request(5, 'resources/read', { uri })).result.contents[0].blob, png().toString('base64'))
  assert.equal((await request(6, 'resources/read', { uri: 'file:///etc' })).error.code, -32002)
  assert.equal((await request(7, 'invalid')).error.code, -32601)
  stdin.end()
  await done
})
