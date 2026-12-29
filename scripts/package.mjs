import { packager } from '@electron/packager'
import { resolve } from 'node:path'

const files = await packager({
  dir: '.',
  out: process.env.PIER_PACK_DIR || resolve('release', process.env.npm_package_version || 'local'),
  name: 'QueryPier',
  platform: 'win32',
  arch: 'x64',
  icon: resolve('assets/app.ico'),
  overwrite: true,
  prune: false,
  asar: false,
  electronZipDir: process.env.ELECTRON_ZIP_DIR || undefined,
  // All runtime dependencies are bundled into dist/*.cjs; ship only built outputs, icon, and manifest.
  ignore: [/^\/(?!dist(?:\/|$)|assets\/app\.ico$|assets$|package\.json$)/],
  win32metadata: { ProductName: 'QueryPier', FileDescription: 'QueryPier · SSH and database workbench' },
})
console.log(files.map((folder) => resolve(folder, 'QueryPier.exe')).join('\n'))
