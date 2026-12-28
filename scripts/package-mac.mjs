import { Arch, build, Platform } from 'electron-builder'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const pkg = JSON.parse(await readFile(resolve('package.json'), 'utf8'))
const version = process.env.npm_package_version || pkg.version || 'local'
const packRoot = process.env.PIER_PACK_DIR || resolve('release', version)
const outDir = resolve(packRoot, 'mac')

const rawArch = (process.env.PIER_MAC_ARCH || 'arm64,x64')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean)

const archs = rawArch.map((a) => {
  if (a === 'arm64') return Arch.arm64
  if (a === 'x64') return Arch.x64
  throw new Error(`Unsupported macOS architecture: ${a}`)
})

const artifacts = await build({
  targets: Platform.MAC.createTarget(['dmg', 'zip'], ...archs),
  publish: 'never',
  config: {
    directories: {
      buildResources: resolve('build'),
      output: outDir,
    },
  },
})

console.log(artifacts.join('\n'))
