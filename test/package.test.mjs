// Test the installed layout independently of developer tools and GPU availability.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo = fileURLToPath(new URL('../', import.meta.url))

function run(cwd, binary, args) {
  const result = spawnSync(binary, args, { cwd, encoding: 'utf8', timeout: 15000 })
  assert.equal(result.status, 0, result.stderr || result.error?.message)
  return result.stdout
}

test('CLI help works without a config or running engines', () => {
  assert.match(run(repo, process.execPath, ['cli.mjs', '--help']), /FASTPLUGIN_CONFIG/)
})

test('Linux kits include only engine assets and load without the source tree', {
  skip: process.platform !== 'linux'
}, async t => {
  const root = await mkdtemp(join(tmpdir(), 'fastplugin kit-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  for (const engine of ['fasth3image', 'fasth3', 'fastnomas', 'fastqwenimage']) {
    const share = join(root, engine, 'share', engine)
    const bin = join(root, engine, 'bin')
    await mkdir(share, { recursive: true })
    await mkdir(bin)
    for (const name of [engine, engine + '-generate', 'unrelated']) {
      await writeFile(join(bin, name), '#!/bin/sh\n', { mode: 0o700 })
    }
    for (const name of ['plugin.json', 'openapi.json', 'demo.html', 'LICENSE', 'LICENSE.flashinfer',
      'NOTICE', 'LICENSE.cutlass', 'THIRD_PARTY.txt', 'image-workspace.css', 'image-workspace.js', 'local.key', 'BUILD.txt']) {
      await writeFile(join(share, name), 'fixture')
    }
  }
  const stub = join(root, 'fasth3image/bin/fasth3image')
  const qwen = join(root, 'qwen')
  run(root, 'bash', [join(repo, 'integration/package.sh'), '--qwen-only', 'fastqwenimage', stub, stub, qwen])
  const qwenFiles = await readFile(join(qwen, 'SHA256SUMS'), 'utf8')
  assert.match(qwenFiles, /bin\/fastqwenimage\n/)
  assert.match(qwenFiles, /fastqwenimage\/LICENSE\.cutlass/)
  assert.doesNotMatch(qwenFiles, /bin\/fasth3|local\.key|unrelated/)
  run(qwen, process.execPath, ['fastplugin/cli.mjs', '--help'])
  const standalone = join(root, 'standalone')
  run(root, 'bash', [join(repo, 'integration/package.sh'), '--world-only', 'fastnomas', stub, stub, standalone])
  const single = await readFile(join(standalone, 'SHA256SUMS'), 'utf8')
  assert.match(single, /bin\/fastnomas\n/)
  assert.doesNotMatch(single, /bin\/fasth3|local\.key|unrelated/)
  run(standalone, process.execPath, ['fastplugin/cli.mjs', '--help'])
  for (const [video, world, all] of [[false,false,false], [true,false,false], [true,true,false], [true,true,true]]) {
    const kit = join(root, all ? 'all' : world ? 'world' : video ? 'combined' : 'images')
    run(root, 'bash', [join(repo, 'integration/package.sh'), 'fasth3image', stub, stub, kit,
      ...(video ? ['fasth3'] : []), ...(world ? ['fastnomas'] : []), ...(all ? ['fastqwenimage'] : [])])
    const manifest = await readFile(join(kit, 'SHA256SUMS'), 'utf8')
    assert.doesNotMatch(manifest, /local\.key|unrelated/)
    assert.equal(manifest.includes('./bin/fasth3\n'), video)
    assert.equal(manifest.includes('./bin/fastnomas\n'), world)
    assert.equal(manifest.includes('./bin/fastqwenimage\n'), all)
    assert.equal(manifest.includes('./share/fastqwenimage/BUILD.txt\n'), all)
    assert.match(manifest, /walk\.mjs/)
    run(kit, 'sha256sum', ['--check', '--quiet', 'SHA256SUMS'])
    run(kit, process.execPath, ['fastplugin/cli.mjs', '--help'])
    run(kit, process.execPath, ['fastplugin/tools/check.mjs', 'plan'])
  }
})
