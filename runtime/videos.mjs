// Parse the flat MP4 layout emitted by FastH3 and FastMAGI2 (H.264/AAC) and the silent FastNomas
// encoder. This is a delivery check, not a general-purpose video decoder.
export const maxVideoBytes = 32 << 20
const check = ok => { if (!ok) throw new Error('Invalid or mismatched MP4') }

function boxes(data) {
  const out = []
  for (let i = 0; i < data.length;) {
    check(i + 8 <= data.length && out.length < 256)
    const kind = data.toString('latin1', i + 4, i + 8)
    const length = data.readUInt32BE(i)
    check(length >= 8 && i + length <= data.length)
    out.push([kind, data.subarray(i + 8, i + length)])
    i += length
  }
  return out
}
function one(list, type, min = 0) {
  const found = list.filter(([k]) => k === type)
  check(found.length === 1 && found[0][1].length >= min)
  return found[0][1]
}

export function validateVideo(data, { width, height, frames, fps, silent = false }) {
  check(data.length <= maxVideoBytes)
  const top = boxes(data)
  check(top[0]?.[0] === 'ftyp' && (fps === 24 || (!silent && fps === 12.5)))
  one(top, 'ftyp', 8)
  one(top, 'mdat', 1)
  const movie = boxes(one(top, 'moov'))
  const tracks = movie.filter(([k]) => k === 'trak')
  check(tracks.length === (silent ? 1 : 2))
  if (silent) check(frames === 12 || frames === 20)
  const types = new Set()
  for (const [, track] of tracks) {
    const fields = boxes(track)
    const media = boxes(one(fields, 'mdia'))
    const type = one(media, 'hdlr', 12).toString('latin1', 8, 12)
    check((type === 'vide' || (!silent && type === 'soun')) && !types.has(type))
    types.add(type)
    const table = boxes(one(boxes(one(media, 'minf')), 'stbl'))
    const descriptions = one(table, 'stsd', 16)
    check(descriptions.readUInt32BE(4) === 1)
    const entries = boxes(descriptions.subarray(8))
    check(entries.length === 1)
    const [codec, entry] = entries[0]
    const count = one(table, 'stsz', 12).readUInt32BE(8)
    if (type === 'vide') {
      const tk = one(fields, 'tkhd', 84)
      check(codec === 'avc1' && count === frames)
      check(tk.readUInt32BE(tk.length - 8) === width * 65536 &&
            tk.readUInt32BE(tk.length - 4) === height * 65536)
      const md = one(media, 'mdhd', 20)
      check(md[0] === 0 && md.readUInt32BE(12) > 0 &&
            md.readUInt32BE(16) * fps === frames * md.readUInt32BE(12))
    } else {
      // Version 0 AudioSampleEntry, as emitted by FastH3's FFmpeg muxer.
      check(codec === 'mp4a' && count > 0 && entry.length >= 28 &&
            entry.readUInt16BE(8) === 0 && entry.readUInt16BE(16) === 2)
    }
  }
}
