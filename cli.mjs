#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { join, resolve } from 'node:path'
import { readFile } from 'node:fs/promises'
import { session } from './runtime/session.mjs'
import { serve } from './runtime/mcp.mjs'

const usage = `Usage: node cli.mjs <command> [options]
  tools [--format mcp|messages|chat|codex]   List enabled tools
  call TOOL JSON                             Run a tool
  mcp                                        Serve MCP over stdio

Options:
  --config FILE    Host configuration (default: FASTPLUGIN_CONFIG)
  --output DIR     Attachment directory
  --input PNG      Authorize an image with ID "input"
  --last PNG       Authorize an end frame with ID "last"
  --grants FILE    Authorize a JSON list of {id, path, sha256} records`

const shutdown = new AbortController()
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => shutdown.abort())
process.stdout.on('error', () => shutdown.abort())
const { signal } = shutdown

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean', short: 'h' },
      config: { type: 'string' }, output: { type: 'string' }, format: { type: 'string' },
      input: { type: 'string' }, last: { type: 'string' }, grants: { type: 'string' }
    }
  })
  if (values.help) return console.log(usage)
  const [mode, name, raw] = positionals
  const configFile = values.config ?? process.env.FASTPLUGIN_CONFIG
  if (!configFile || !['mcp', 'tools', 'call'].includes(mode) ||
      positionals.length !== (mode === 'call' ? 3 : 1)) throw new Error(usage)
  const input = mode === 'call' ? JSON.parse(raw) : undefined
  const json = async path => JSON.parse(await readFile(path, 'utf8'))
  const config = await json(configFile)
  const output = resolve(values.output ?? config.output ?? './fastplugin-results')
  const api = await session(config, output, { signal, onUnavailable(engine) {
    console.error('Engine unavailable:', engine)
  } })
  if (values.input) await api.grant('input', values.input)
  if (values.last) await api.grant('last', values.last)
  if (values.grants) {
    for (const g of await json(values.grants)) await api.grant(g.id, g.path, g.sha256)
  }
  if (mode === 'mcp') return serve(api, process.stdin, process.stdout, signal)
  if (mode === 'tools') {
    console.log(JSON.stringify(api.tools(values.format || 'mcp'), null, 2))
    return
  }
  try {
    const result = await api.call(name, input, {
      onProgress: ({ stage, progress }) => console.error(stage, progress + '%')
    })
    console.log(JSON.stringify({ ...result, path: join(output, result.name) }))
  } finally { await api.close() }
}
main().catch(err => { console.error(err.message); process.exitCode = 1 })
