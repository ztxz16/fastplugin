import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { crc32, deflateSync } from 'node:zlib'
import { session } from '../runtime/session.mjs'
import { validateVideo } from '../runtime/videos.mjs'

// Structural fixtures. The integration tests decode real FastH3 MP4s with FFmpeg.
const u32 = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b }
const zero = n => Buffer.alloc(n)
const box = (kind, ...parts) => {
  const data = Buffer.concat([Buffer.from(kind), ...parts])
  return Buffer.concat([u32(4 + data.length), data])
}
function mp4(channels = 2, frames = 124, width = 832, height = 480, fps = 24) {
  const track = (kind, codec) => box('trak',
    box('tkhd', zero(76), u32(width * 65536), u32(height * 65536)),
    box('mdia', box('mdhd', zero(12), u32(fps * 512), u32(frames * 512)),
      box('hdlr', zero(8), Buffer.from(kind)),
      box('minf', box('stbl', box('stsz', zero(8), u32(frames)),
        box('stsd', zero(4), u32(1), box(codec, zero(16), Buffer.from([0,channels]), zero(10)))))))
  return Buffer.concat([box('ftyp', Buffer.from('isom0000')),
    box('moov', track('vide','avc1'), channels === null ? zero(0) : track('soun','mp4a')), box('mdat', zero(100))])
}
function png() {
  function chunk(name, bytes) {
    const data = Buffer.concat([Buffer.from(name), bytes])
    return Buffer.concat([u32(bytes.length), data, u32(crc32(data))])
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),
    chunk('IHDR',Buffer.concat([u32(512),u32(512),Buffer.from([8,6,0,0,0])])),
    chunk('IDAT',deflateSync(zero((512*4+1)*512))),chunk('IEND',zero(0))])
}
const input = {prompt:'A small boat drifting on a lake', size:'832x480', seed:47, frames:124}
const metadata = {width:832,height:480,frames:124,fps:24}
async function fixture(t, opts = {}) {
  const root = await mkdtemp(join(tmpdir(), 'h3-video-test-'))
  const calls = []
  const video = { schema:1,engine:opts.magi?'fastmagi2':'fasth3',capabilities:['video.generate','video.animate'] }
  const picture = { schema:1,engine:'fasth3image',capabilities:['image.generate'] }
  const servers = []
  const engines = []
  for (const manifest of [video,picture]) {
    const server = createServer(async (req,res) => {
      const parts=[]
      for await (const b of req) parts.push(b)
      const body = Buffer.concat(parts)
      calls.push({url:req.url, method:req.method, body})
      const send = data => res.end(JSON.stringify(data))
      if (req.url === '/health') return send(opts.magi && manifest===video ? {status:'ok'} : {status:'ready',model:'pika-h3-flex'})
      if (req.url === '/v1/plugin') return send(manifest)
      if (req.url === '/v1/images/jobs') return send({id:'image_1_1',status:'completed',size:'512x512',seed:4})
      if (req.url === '/v1/images/jobs/image_1_1/content') return res.writeHead(200,{'content-type':'image/png'}).end(png())
      if (req.url === '/v1/videos') {
        const mode = body.includes('last_frame') ? 'first_last' : body.includes('first_frame') ? 'first_frame' : 't2va'
        return send({id:opts.id ?? 'video_17_3',status:opts.status ?? 'completed',progress:0,stage:'queued',
          ...input, fps:24, mode, ...opts.override})
      }
      if (req.url.endsWith('/cancel')) return send({})
      if (req.url === '/v1/videos/video_17_3/content') return res.writeHead(200,{'content-type':opts.mime ?? 'video/mp4'}).end(opts.bytes ?? mp4())
      res.writeHead(404).end()
    })
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    servers.push(server)
    engines.push({engine:manifest.engine, endpoint:'http://127.0.0.1:'+server.address().port})
  }
  t.after(async () => {
    for (const s of servers) { s.closeAllConnections(); s.close() }
    await rm(root,{recursive:true,force:true})
  })
  const config = {engines,allow:opts.allow ?? [...video.capabilities,...picture.capabilities]}
  return {root,calls,api:await session(config,root)}
}

test('MAGI-2 advertises only supported fields and validates 12.5 fps output', async t => {
  const {api,calls} = await fixture(t,{ magi:true, bytes:mp4(2,65,832,480,12.5),
    override:{mode:'text_to_video',frames:65,fps:12.5} })
  const fields = api.tools().find(x=>x.name==='video_animate').inputSchema.properties
  assert.ok(fields.image_id && !fields.last_image_id && !fields.frames)
  await assert.rejects(api.call('video_generate',input),/MAGI-2/)
  const {frames,...args} = input
  const out = await api.call('video_generate',args)
  assert.equal(out.frames,65)
  assert.equal(out.fps,12.5)
  assert.deepEqual(JSON.parse(calls.find(x=>x.url==='/v1/videos').body),{...args,seconds:5,fps:12.5})
})

test('text-to-video returns a checksum-pinned MP4, no automatic transfer of bytes', async t => {
  const {root,calls,api} = await fixture(t)
  const out = await api.call('video_generate',input)
  assert.match(out.video_id,/^video_[0-9a-f]{32}$/)
  assert.equal(out.mimeType,'video/mp4')
  assert.deepEqual(JSON.parse(calls.find(x=>x.url==='/v1/videos').body),input)
  assert.deepEqual(await api.resource(out.uri),mp4())
  assert.deepEqual(await readFile(join(root,out.name)),mp4())
  assert.equal(api.resources()[0].mimeType,'video/mp4')
  assert(!JSON.stringify(out).includes(root))
  await writeFile(join(root,out.name),'bad')
  await assert.rejects(api.resource(out.uri), /changed/)
})

test('image result feeds video as first frame or first and last frames without paths', async t => {
  const {api,calls} = await fixture(t)
  const image = await api.call('image_generate',{prompt:'forest', size:'512x512',seed:4})
  const next = await api.call('video_animate',{...input,image_id:image.image_id})
  assert.equal(next.frames,124)
  const first = calls.find(c=>c.url==='/v1/videos').body
  assert(first.includes('name="first_frame"') && first.includes(png()) && !first.includes('last_frame'))
  assert(!first.includes(image.image_id))
  await api.call('video_animate',{...input,image_id:image.image_id,last_image_id:image.image_id})
  assert(calls.filter(c=>c.url==='/v1/videos').at(-1).body.includes('name="last_frame"'))
  await assert.rejects(api.call('video_animate',{...input,image_id:next.video_id}),/image_id/)
  await assert.rejects(api.call('video_animate',{...input,image_id:image.image_id,last_image_id:'unknown'}))
})

test('video tool grants, allowed frame counts, IDs and sizes fail closed', async t => {
  const {api,calls} = await fixture(t,{allow:['video.generate']})
  assert.deepEqual(api.tools().map(x=>x.name),['video_generate'])
  await assert.rejects(api.call('video_animate',input),/unauthorized/)
  for (const opt of [{frames:360},{frames:125},{size:'2048x2048'},{url:'file:///not-allowed'},{seed:-1}])
    await assert.rejects(api.call('video_generate',{...input,...opt}))
  assert(!calls.some(c=>c.method==='POST'))
})

test('reject invalid output, wrong media type, bad metadata or mismatched jobs', async t => {
  validateVideo(mp4(),metadata)
  for (const m of [{width:480},{frames:141},{fps:25}]) assert.throws(()=>validateVideo(mp4(),{...metadata,...m}))
  for (const b of [mp4().subarray(0,-2),mp4().subarray(4),Buffer.alloc(12),png()]) assert.throws(()=>validateVideo(b,metadata))
  for (const opt of [{mime:'image/png'},{id:'image_1_1'},{override:{fps:25}},{override:{seed:0}},
      {override:{mode:'ref2va'}},{bytes:mp4().subarray(0,-1)},{status:'failed'}]) {
    const {api}=await fixture(t,opt)
    await assert.rejects(api.call('video_generate',input))
    assert.deepEqual(api.resources(),[])
  }
})

test('reject non-stereo MP4 sample entries', () => {
  for (const n of [0, 1, 6]) assert.throws(() => validateVideo(mp4(n), metadata))
})

test('video cancellation targets only the accepted job', async t => {
  const {api,calls}=await fixture(t,{status:'queued'})
  const signal=new AbortController()
  await assert.rejects(api.call('video_generate',input,{signal:signal.signal,onProgress:()=>signal.abort()}),{name:'AbortError'})
  assert.equal(calls.at(-1).url,'/v1/videos/video_17_3/cancel')
  assert.deepEqual(api.resources(),[])
})

async function worldFixture(t, options = {}) {
  const root = await mkdtemp(join(tmpdir(), 'fastnomas-'))
  const id = 'world_' + 'a'.repeat(32)
  const calls = []
  const capabilities = ['world.create', 'world.move']
  let clip
  const server = createServer(async (req, res) => {
    const parts = []
    for await (const b of req) parts.push(b)
    const body = Buffer.concat(parts)
    calls.push({ path: req.url, method: req.method, body })
    const send = data => res.end(JSON.stringify(data))
    if (req.url === '/health') return send({ status: 'ready', job_wait_ms: 200 })
    if (req.url === '/v1/plugin') return send({ schema: 1, engine: 'fastnomas', capabilities })
    if (req.url === '/v1/worlds') {
      const reference = req.headers['content-type']?.startsWith('multipart/')
      clip = { world_id: id, seed: 42, size: '384x224', fps: 24, segment_index: 1, start_frame: 0,
        frames: reference ? 12 : 20, action: reference ? 'reference' : 'stay',
        status: 'completed', id: 'video_' + '1'.repeat(32) }
      return send({ id: options.badID ?? id, current_job: clip.id, size: clip.size, seed: 42 })
    }
    if (req.url === '/v1/worlds/' + id + '/actions') {
      clip = { ...clip, id: 'video_' + '2'.repeat(32), action: JSON.parse(body).action,
        segment_index: clip.segment_index + 1, start_frame: clip.start_frame + clip.frames, frames: 20 }
      return send({ ...clip, ...options.move })
    }
    if (req.url === '/v1/videos/' + clip.id) return send(clip)
    if (req.url.endsWith('/content')) {
      res.setHeader('Content-Type', 'video/mp4')
      return res.end(mp4(null, clip.frames, 384, 224))
    }
    if (req.url.endsWith('/cancel') || req.method === 'DELETE') return send({})
    res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const config = { allow: capabilities, engines: [{engine: 'fastnomas', endpoint: 'http://127.0.0.1:' + server.address().port}] }
  const api = await session(config, root)
  t.after(async () => {
    await api.close()
    server.close()
    await rm(root, { recursive: true, force: true })
  })
  return { api, config, root, calls, id }
}

test('world handles stay in one session, enforce order and release on close', async t => {
  const { api, config, root, calls, id } = await worldFixture(t)
  const first = await api.call('world_create', {prompt:'a forest'})
  assert.match(first.world_id, /^world_[0-9a-f]{32}$/)
  assert.notEqual(first.world_id, id)
  assert.equal(first.frames, 20)
  const args = {world_id:first.world_id, action:'forward'}
  const other = await session(config, root)
  await assert.rejects(other.call('world_move', args), /world_id/)
  await assert.rejects(api.call('world_move', {...args, action:'fly'}))
  await assert.rejects(api.call('world_create', {prompt:'another'}))
  const next = api.call('world_move', args)
  await assert.rejects(api.call('world_move', args), /Wait/)
  assert.equal((await next).segment, 2)
  const third = await api.call('world_move', {...args, action:'look_right', prompt:'sunset'})
  assert.equal(third.world_id, first.world_id)
  assert.deepEqual(JSON.parse(calls.filter(x => x.path.endsWith('/actions')).at(-1).body), {action:'look_right',prompt:'sunset'})
  assert.equal(api.resources().length, 3)
  await api.close()
  assert.equal(calls.at(-1).method, 'DELETE')
  assert.equal(calls.at(-1).path, '/v1/worlds/' + id)
  await assert.rejects(api.call('world_move', args))
})

test('image world requires a grant, accepts only the preview followed by 20 frame silent clips', async t => {
  const { api, calls, root } = await worldFixture(t)
  const request = {prompt:'a pottery workshop', image_id:'picture'}
  await assert.rejects(api.call('world_create',request))
  const path = join(root,'ref.png')
  await writeFile(path,png())
  await api.grant('picture', path)
  const first = await api.call('world_create',request)
  assert.equal(first.frames, 12)
  assert.ok(calls.find(x=>x.path==='/v1/worlds').body.includes(png()))
  const next = await api.call('world_move',{world_id:first.world_id, action:'left'})
  assert.equal(next.frames,20)
  assert.equal(next.action,'left')
  assert.throws(() => validateVideo(mp4(null), metadata))
  assert.throws(() => validateVideo(mp4(2,20), {...metadata,frames:20,silent:true}))
})

test('reject forged world paths, mismatched history and out-of-order actions', async t => {
  const forged = await worldFixture(t,{ badID:'../secrets' })
  await assert.rejects(forged.api.call('world_create',{prompt:'town'}))
  assert.equal(forged.calls.at(-1).path,'/v1/worlds')
  for (const move of [{segment_index:3},{world_id:'world_other'},{start_frame:0},{action:'left'},{frames:12}]) {
    const {api, calls} = await worldFixture(t,{move})
    const {world_id} = await api.call('world_create',{prompt:'a lake'})
    await assert.rejects(api.call('world_move',{world_id,action:'right'}))
    assert.equal(calls.at(-1).method, 'DELETE')
    assert.equal(api.resources().length,1)
  }
})

test('world cancellation stops only its accepted native job and closes its world', async t => {
  const { api, calls } = await worldFixture(t)
  const ctrl = new AbortController()
  await assert.rejects(api.call('world_create', {prompt:'a lake'},
    {signal:ctrl.signal, onProgress:()=>ctrl.abort()}), {name:'AbortError'})
  assert.equal(calls.at(-2).path, '/v1/videos/video_' + '1'.repeat(32) + '/cancel')
  assert.equal(calls.at(-1).method, 'DELETE')
  assert.deepEqual(api.resources(), [])
})
