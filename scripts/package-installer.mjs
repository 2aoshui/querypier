import { Arch, build, Platform } from 'electron-builder'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

const pkg = JSON.parse(await readFile(resolve('package.json'), 'utf8'))
const version = process.env.npm_package_version || pkg.version || 'local'
const packRoot = process.env.PIER_PACK_DIR || resolve('release', version)
const prepackaged = resolve(packRoot, 'QueryPier-win32-x64')

if (!existsSync(prepackaged)) {
  throw new Error(`Prepackaged app not found: ${prepackaged}. Run "npm run pack:win" first.`)
}

const outDir = resolve(packRoot, 'installer')
const artifacts = await build({
  targets: Platform.WINDOWS.createTarget(['nsis', 'zip'], Arch.x64),
  prepackaged,
  publish: 'never',
  config: {
    directories: {
      buildResources: resolve('build'),
      output: outDir,
    },
  },
})

console.log(artifacts.join('\n'))
