// Implements the local image, video and world jobs HTTP contracts. All URLs are constructed here,
// never taken from the model, a redirect or the server's job metadata.
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'

import { formats } from './attachments.mjs'

export const imageOps = ['image.generate', 'image.edit']
export const videoOps = ['video.generate', 'video.animate']
export const worldOps = ['world.create', 'world.move']
export const mediaOps = [...imageOps, ...videoOps, ...worldOps]
const progressStages = new Set([
  'queued', 'text', 'reference', 'prepare', 'denoise', 'decode', 'text_encode',
  'vision', 'condition_video_encode', 'condition_audio_encode',
  'audio_decode', 'video_decode', 'encode', 'mux',
  'encoding', 'encoding_image', 'denoising', 'decoding'
])
const check = (ok, message) => { if (!ok) throw new Error(message) }

async function bounded(response, max) {
  const chunks = []
  let bytes = 0
  for await (const chunk of response.body) {
    bytes += chunk.length
    check(bytes <= max, 'Engine response too large')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, bytes)
}

async function encode(fields, sources) {
  if (!Object.keys(sources).length) return JSON.stringify(fields)
  const form = new FormData()
  for (const [k, v] of Object.entries(fields)) form.set(k, String(v))
  for (const [k, bytes] of Object.entries(sources)) {
    form.set(k, new Blob([bytes], { type: 'image/png' }), k + '.png')
  }
  // Normalize the multipart terminator across Node 22 and newer clients.
  const encoded = await new Response(form).blob()
  return (await encoded.slice(-2).text()) === '\r\n' ? encoded : new Blob([encoded, '\r\n'], { type: encoded.type })
}

export async function connect({ engine, endpoint, tokenFile }, signal) {
  check(typeof endpoint === 'string' && /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(endpoint)
    && new URL(endpoint).port !== '0', 'Use a loopback endpoint, e.g. http://127.0.0.1:8009')
  const headers = {}
  if (tokenFile !== undefined) {
    check(typeof tokenFile === 'string' && isAbsolute(tokenFile), 'Expected an absolute tokenFile')
    const key = readFileSync(tokenFile, 'utf8').replace(/\r?\n$/, '')
    check(/^[!-~]{1,4096}$/.test(key), 'Invalid token file')
    headers.Authorization = 'Bearer ' + key
  }
  async function request(path, { method, body, signal, format, wait = false, timeout = 10000 } = {}) {
    const timer = AbortSignal.timeout(timeout)
    const response = await fetch(endpoint + path, {
      method: method ?? (body == null ? 'GET' : 'POST'),
      headers: { ...headers, ...(typeof body === 'string' && { 'Content-Type': 'application/json' }),
        ...(wait && { 'X-FastPlugin-Wait': '1' }) },
      body, redirect: 'error', signal: signal ? AbortSignal.any([timer, signal]) : timer
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new Error('Engine HTTP ' + response.status + (response.status === 429 ? ' (queue full)' : ''))
    }
    if (format) {
      if (response.headers.get('content-type')?.split(';')[0] !== format.mimeType) {
        await response.body?.cancel()
        throw new Error('Unexpected response format')
      }
      return bounded(response, format.limit)
    }
    return JSON.parse((await bounded(response, 65536)).toString())
  }
  const [manifest, health] = await Promise.all(['/v1/plugin', '/health'].map(p =>
    request(p, { signal, timeout: 3000 })))
  check(manifest.engine === engine, 'Unexpected engine identity')
  const magi = engine === 'fastmagi2'
  check(health.status === 'ready' || (magi && health.status === 'ok'), 'Engine unavailable')

  async function generate(kind, args, sources, signal, onProgress) {
    const video = kind === 'video'
    const route = video ? '/v1/videos' : '/v1/images/jobs'
    const defaultSize = video ? (health.model === 'minimax-h3' ? '768x448' : '832x480')
      : (engine === 'fastqwenimage' ? '1024x1024' : '2048x2048')
    const size = args.size ?? defaultSize
    const [width, height] = size.split('x').map(Number)
    const fields = { prompt: args.prompt, size }
    // MAGI-2 takes seconds instead of H3 frame counts. The plugin offers its
    // default 5-second preset. Arbitrary duration and frame rate live in Hub.
    if (video && magi) {
      check(!sources.last_frame && args.frames === undefined, 'MAGI-2 accepts only a first frame and default duration')
      fields.seconds = 5
      fields.fps = 12.5
    } else if (video) fields.frames = args.frames ?? 124
    else if (engine === 'fasth3image') fields.min_generation_area = width * height
    if (args.seed !== undefined) fields.seed = args.seed
    const body = await encode(fields, sources)
    signal.throwIfAborted()
    // Do not retry a submission if the reply is lost. Get its ID even when
    // cancellation races the POST, so we can cancel that exact native job.
    const job = await request(route, { body, timeout: 30000 })
    const idPattern = video ? /^video_[0-9]{1,22}_[0-9]{1,20}$/ : /^image_[0-9]{1,22}_[0-9]{1,20}$/
    check(typeof job.id === 'string' && idPattern.test(job.id), 'Invalid job ID')
    return collect(kind, job, args, sources, size, fields.frames, signal, onProgress)
  }

  async function collect(kind, job, args, sources, size, frames, signal, onProgress, world) {
    const [width, height] = size.split('x').map(Number)
    const video = kind === 'video'
    const path = (video ? '/v1/videos/' : '/v1/images/jobs/') + job.id
    let terminal = false
    async function poll() {
      const wait = health.job_wait_ms === 200
      let item = job
      let progress = -1
      for (;;) {
        signal.throwIfAborted()
        check(item.id === job.id, 'Engine returned a different job')
        if (['completed', 'failed', 'cancelled'].includes(item.status)) {
          terminal = true
          check(item.status === 'completed', kind + ' job ' + item.status + ' (' + job.id + ')')
          return item
        }
        check(['queued', 'in_progress', 'cancelling'].includes(item.status), 'Invalid job status')
        if (Number.isInteger(item.progress) && progress < item.progress && item.progress < 100) {
          progress = item.progress
          const stage = progressStages.has(item.stage) ? item.stage : 'processing'
          onProgress({ progress, stage })
        }
        if (!wait) await pause(video ? 250 : 80, undefined, { signal })
        const started = performance.now()
        item = await request(path, { signal, wait })
        if (wait && item.status !== 'completed' && performance.now() - started < 20) {
          await pause(30, undefined, { signal })
        }
      }
    }

    try {
      const item = await poll()
      check(item.size === size && Number.isSafeInteger(item.seed) &&
        (args.seed === undefined || args.seed === item.seed), 'Media request mismatch')
      if (world) {
        check(item.frames === frames && item.fps === 24 && item.world_id === world.id &&
          item.action === world.action && item.segment_index === world.segment &&
          item.start_frame === world.offset && item.seed === world.seed, 'World segment mismatch')
      } else if (video && magi) {
        const mode = sources.first_frame ? 'image_to_video' : 'text_to_video'
        check(item.frames === 65 && item.fps === 12.5 && item.mode === mode, 'MAGI-2 request mismatch')
      } else if (video) {
        const mode = sources.last_frame ? 'first_last' : sources.first_frame ? 'first_frame' : 't2va'
        check(item.frames === frames && item.fps === 24 && item.mode === mode, 'Video request mismatch')
      }
      const data = await request(path + '/content', { format: formats[kind], signal, timeout: 30000 })
      return { data, width, height, seed: item.seed, ...(video && { frames: item.frames, fps: item.fps }),
        ...(world && { silent: true, segment: item.segment_index, action: item.action }) }
    } finally {
      if (!terminal) await request(path + '/cancel', { body: '{}', timeout: 3000 }).catch(() => {})
    }
  }
  // Remote world handles stay inside this adapter. A session grants its own
  // random ID only after the first clip has been validated and published.
  let current
  async function release() {
    const active = current
    current = undefined
    if (active) await request('/v1/worlds/' + active.id, { method: 'DELETE', timeout: 3000 }).catch(() => {})
  }

  async function explore(args, image, signal, onProgress) {
    let job
    if (!args.world_id) {
      check(!current, 'A world is already active')
      const size = args.size ?? '384x224'
      const [width, height] = size.split('x').map(Number)
      const seed = args.seed ?? 42
      const body = await encode({ width, height, seed, prompt: args.prompt }, image ? { image } : {})
      signal.throwIfAborted()
      const w = await request('/v1/worlds', { body, timeout: 30000 })
      check(typeof w.id === 'string' && /^world_[0-9a-f]{32}$/.test(w.id), 'Invalid world ID')
      current = { id: w.id, seed, size, action: image ? 'reference' : 'stay', offset: 0, segment: 1 }
      check(w.size === size && w.seed === seed, 'World creation mismatch')
      job = { id: w.current_job, status: 'queued', stage: 'queued', progress: 0 }
    } else {
      check(current, 'World unavailable')
      current.action = args.action
      const body = JSON.stringify({ action: args.action, prompt: args.prompt })
      signal.throwIfAborted()
      job = await request('/v1/worlds/' + current.id + '/actions', { body, timeout: 30000 })
    }
    check(typeof job.id === 'string' && /^video_[0-9a-f]{32}$/.test(job.id), 'Invalid world job ID')
    const result = await collect('video', job, args, {}, current.size, image ? 12 : 20, signal, onProgress, current)
    current.offset += result.frames
    current.segment++
    return result
  }

  return { manifest, generate, explore, release }
}
