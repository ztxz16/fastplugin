#!/usr/bin/env node
// Example host for local development. No plugin manifest can launch programs.
// The operator supplies the binaries on the command line.
import { randomBytes } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as pause } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { session } from '../runtime/session.mjs'
import { imageOps, videoOps, worldOps } from '../runtime/jobs.mjs'

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url))
const fields = ['binary', 'model', 'port', 'devices', 'data', 'parallel']
const { positionals, values: opt } = parseArgs({
  options: Object.fromEntries([...fields, ...fields.map(k => 'video-' + k), 'video-base-model', 'image-engine',
    'world-binary', 'world-model', 'world-port', 'world-devices', 'world-text-encoder'].map(k => [k, { type: 'string' }])),
  allowPositionals: true
})
const specs = []
const imageEngine = opt['image-engine'] ?? 'fasth3image'
if (!['fastqwenimage', 'fasth3image'].includes(imageEngine) || (imageEngine === 'fastqwenimage' && opt.parallel)) {
  console.error('Use --image-engine fasth3image or fastqwenimage. For Qwen tensor parallelism use --devices 0,1.')
  process.exit(2)
}
for (const prefix of ['', 'video-']) {
  if (!fields.some(k => opt[prefix + k] !== undefined) && !(prefix ? opt['video-base-model'] : opt['image-engine'])) continue
  const spec = Object.fromEntries(fields.map(k => [k, opt[prefix+k]]))
  spec.engine = prefix ? 'fasth3' : imageEngine
  const qwen = spec.engine === 'fastqwenimage'
  spec.port = Number(spec.port ?? (prefix ? 8010 : qwen ? 8008 : 8009))
  spec.data = resolve(spec.data ?? (prefix ? './h3-video-output' : qwen ? './fastqwenimage-output' : './h3-output'))
  spec.allow = prefix ? videoOps : imageOps
  if (prefix) spec.base = opt['video-base-model']
  specs.push(spec)
}
if (Object.keys(opt).some(k => k.startsWith('world-'))) {
  specs.push({ engine: 'fastnomas', binary: opt['world-binary'], model: opt['world-model'],
    port: Number(opt['world-port'] ?? 8007), devices: opt['world-devices'], text: opt['world-text-encoder'],
    allow: worldOps })
}
if (!specs.length || specs.some(s => !s.binary || !s.model || !Number.isInteger(s.port) || s.port < 1024 || s.port > 65535)
    || specs.some((s, i) => specs.slice(0, i).some(p => p.port === s.port || p.data === s.data))) {
  console.error('Usage: node examples/with-engines.mjs [--image-engine fasth3image|fastqwenimage --binary FILE --model DIR] [--video-binary FILE --video-model DIR] [--world-binary FILE --world-model DIR] -- COMMAND ...')
  process.exit(2)
}
process.umask(0o077)
const tmp = await mkdtemp(join(tmpdir(), 'fastplugin-'))
const configFile = join(tmp, 'session.json')
const engines = specs.map(({engine, port}) => ({engine, endpoint: 'http://127.0.0.1:' + port, tokenFile: join(tmp, engine + '.key')}))
const config = { engines, allow: specs.flatMap(s => s.allow) }
let stopping = false
const processes = []
function launch(cmd, args, env, server = false) {
  const child = spawn(cmd, args, { env, stdio: server ? ['ignore', 2, 2] : 'inherit' })
  const done = new Promise(resolve => {
    child.once('error', () => resolve(127))
    child.once('exit', code => resolve(code ?? 1))
  })
  processes.push({ child, done })
  return { child, done }
}
function stop() {
  stopping = true
  for (const { child } of [...processes].reverse()) if (child.exitCode === null) child.kill('SIGTERM')
}
for (const s of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.once(s, stop)

try {
  for (const {tokenFile} of engines) await writeFile(tokenFile, randomBytes(32).toString('hex') + '\n', { mode: 0o600 })
  await writeFile(configFile, JSON.stringify(config), { mode: 0o600 })
  const services = specs.map((s, i) => {
    const args = ['--model', resolve(s.model), '--host', '127.0.0.1', '--port', String(s.port),
      '--api-key-file', engines[i].tokenFile]
    if (s.data) args.push('--output', s.data)
    if (s.text) args.push('--text-encoder', resolve(s.text))
    if (s.devices) args.push('--devices', s.devices)
    if (s.parallel) args.push('--parallel-mode', s.parallel)
    if (s.base) args.push('--base-model', resolve(s.base))
    return launch(resolve(s.binary), args, process.env, true)
  })
  const stopped = Promise.race(services.map(s => s.done))
  const deadline = Date.now() + 300000
  for (;;) {
    if (stopping || Date.now() >= deadline) throw new Error('Engine startup interrupted or timed out')
    if (services.some(({child}) => child.exitCode !== null || child.signalCode || !child.pid)) throw new Error('Engine startup failed')
    const check = await session(config, tmp)
    if (check.tools().length === config.allow.length) break
    await pause(500)
  }
  const env = { ...process.env, FASTPLUGIN_CONFIG: configFile,
    FASTPLUGIN_CLI: cli, FASTPLUGIN_NODE: process.execPath }
  if (positionals.length) {
    const [cmd, ...args] = positionals
    const host = launch(cmd, args, env)
    process.exitCode = await Promise.race([host.done, stopped.then(() => 1)])
  } else {
    console.error(specs.map(s => s.engine).join(', ') + ' ready. Keep this terminal open. In another shell run:')
    for (const k of ['FASTPLUGIN_CONFIG', 'FASTPLUGIN_CLI', 'FASTPLUGIN_NODE']) {
      console.error('export ' + k + "='" + env[k].replaceAll("'", "'\\''") + "'")
    }
    if (await stopped && !stopping) process.exitCode = 1
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
} finally {
  stop()
  for (const { child, done } of processes) {
    const timer = setTimeout(() => child.kill('SIGKILL'), 5000)
    await done
    clearTimeout(timer)
  }
  await rm(tmp, { recursive: true, force: true })
}
