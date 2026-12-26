// Each session owns its own attachment table. Paths stay on the host.
import { createHash, randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { link, mkdir, open, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { isReference } from '../tools/registry.mjs'
import { dimensions } from './images.mjs'
import { maxVideoBytes, validateVideo } from './videos.mjs'

export const formats = {
  // Native uncompressed RGBA at 2048² needs slightly more than 16 MiB.
  image: { mimeType: 'image/png', extension: '.png', limit: 18 << 20 },
  video: { mimeType: 'video/mp4', extension: '.mp4', limit: maxVideoBytes }
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex')

function descriptor(id, kind) {
  const { extension, mimeType } = formats[kind]
  return { uri: 'fastplugin://' + kind + '/' + id, name: 'file-' + id + extension, mimeType }
}

async function load(path, kind) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const { limit } = formats[kind]
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > limit) throw new Error('Invalid attachment file')
    let total = 0
    const chunks = []
    for await (const part of file.createReadStream({ autoClose: false })) {
      total += part.length
      if (total > limit) throw new Error('Attachment too large')
      chunks.push(part)
    }
    return Buffer.concat(chunks, total)
  } finally { await file.close() }
}

async function publish(path, data, signal) {
  const temp = path + '.tmp'
  const file = await open(temp, 'wx', 0o600)
  try {
    try { await file.writeFile(data) } finally { await file.close() }
    signal.throwIfAborted()
    await link(temp, path)
  } finally { await unlink(temp) }
}

export function attachments(output) {
  const records = new Map()

  async function grant(id, path, sha256) {
    if (!isReference(id) || records.has(id)) throw new Error('Invalid input ID')
    // Studio already hashed this PNG on delivery. Defer opening it until requested.
    if (sha256 !== undefined) {
      if (typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid input checksum')
      records.set(id, { kind: 'image', path, sha256, pending: true })
      return
    }
    const png = await load(path, 'image')
    dimensions(png)
    records.set(id, { kind: 'image', path, sha256: digest(png) })
  }

  async function read(id) {
    const ref = records.get(id)
    if (!ref) throw new Error('Unknown attachment ID')
    const bytes = await load(ref.path, ref.kind).catch(() => {
      throw new Error(ref.kind === 'video' ? 'Video unavailable' : 'Image unavailable')
    })
    if (digest(bytes) !== ref.sha256) throw new Error('Attachment changed after authorization')
    if (ref.pending) {
      dimensions(bytes)
      ref.pending = false
    }
    return bytes
  }

  async function readResource(uri) {
    const id = typeof uri === 'string' && uri.slice(uri.lastIndexOf('/') + 1)
    const ref = records.get(id)
    if (!ref || descriptor(id, ref.kind).uri !== uri) throw new Error('Unknown attachment ID')
    return { data: await read(id), mimeType: formats[ref.kind].mimeType }
  }

  async function save(kind, { data, ...info }, signal) {
    signal.throwIfAborted()
    if (kind === 'video') validateVideo(data, info)
    else {
      const [w, h] = dimensions(data)
      if (w !== info.width || h !== info.height) throw new Error('Unexpected PNG dimensions')
    }
    const id = kind + '_' + randomBytes(16).toString('hex')
    const asset = descriptor(id, kind)
    const path = join(output, asset.name)
    await mkdir(output, { recursive: true, mode: 0o700 })
    const sha256 = digest(data)
    await publish(path, data, signal)
    records.set(id, { kind, path, sha256 })
    return { [kind + '_id']: id, ...asset, ...info, bytes: data.length, sha256 }
  }

  return {
    grant, read, save, readResource,
    resources: () => [...records].map(([id, ref]) => descriptor(id, ref.kind)),
    has: (id, kind) => records.get(id)?.kind === kind
  }
}
