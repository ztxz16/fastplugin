import { crc32 } from 'node:zlib'

function ensure(ok, message) { if (!ok) throw new Error(message) }

export function dimensions(png) {
  ensure(png.length >= 45 && png.subarray(0, 8).toString('hex') === '89504e470d0a1a0a', 'Invalid PNG')
  let data = false
  for (let pos = 8; pos + 12 <= png.length;) {
    const length = png.readUInt32BE(pos)
    const end = pos + 8 + length
    const name = png.toString('ascii', pos + 4, pos + 8)
    ensure(end + 4 <= png.length && crc32(png.subarray(pos + 4, end)) === png.readUInt32BE(end),
      'Truncated or corrupt PNG')
    if (pos === 8) ensure(name === 'IHDR' && length === 13, 'Invalid PNG header')
    if (name === 'IDAT') data = true
    if (name === 'IEND' && length === 0 && data && end + 4 === png.length) {
      const w = png.readUInt32BE(16), h = png.readUInt32BE(20)
      ensure(w >= 32 && h >= 32 && w <= 8192 && h <= 8192 && w * h <= 20 << 20, 'Invalid dimensions')
      return [w, h]
    }
    pos = end + 4
  }
  throw new Error('Incomplete PNG')
}
