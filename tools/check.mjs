import { manifests, plan, read, registry, tools } from './registry.mjs'

const [command = 'check', dir, path] = process.argv.slice(2)
try {
  const engines = manifests(dir)
  if (command === 'check') {
    // Multiple providers can be installed together without a default.
    if (!engines.length) throw new Error('No engine manifests found')
    registry(engines, [])
    const capabilities = [...new Set(engines.flatMap(m => m.capabilities))].sort()
    console.log(JSON.stringify({ engines: engines.map(m => m.engine), capabilities }, null, 2))
  } else {
    if (!['plan', 'messages', 'codex', 'chat', 'mcp'].includes(command)) {
      throw new Error('Usage: node tools/check.mjs check|plan|messages|codex|chat|mcp [dir] [scenario.json]')
    }
    const fixture = read(path ?? new URL('../examples/scene.json', import.meta.url))
    const routes = registry(engines, fixture.allow, fixture.bindings)
    const result = command === 'plan' ? plan(routes, fixture.steps) : tools(routes, command)
    console.log(JSON.stringify(result, null, 2))
  }
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
