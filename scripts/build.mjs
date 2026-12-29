import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'

await build({
  entryPoints: {
    main: 'src/main/index.ts',
    preload: 'src/preload.ts',
    data: 'src/main/data.ts',
    'file-worker': 'src/main/file-worker.ts',
  },
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  // Bundle pure-JS runtime deps (ssh2, mysql2, redis, csv-*) directly into dist/*.cjs
  // so packaged apps never ship thousands of loose node_modules files or hit missing-module errors.
  external: ['electron', './crypto/build/Release/sshcrypto.node', 'cpu-features', '@opentelemetry/api'],
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  logLevel: 'info',
})

for (const file of ['dist/main.cjs', 'dist/data.cjs', 'dist/file-worker.cjs', 'dist/preload.cjs']) {
  const code = await readFile(file, 'utf8')
  for (const mod of ['ssh2', 'mysql2', 'redis', 'csv-parse', 'csv-stringify']) {
    if (code.includes(`require("${mod}")`) || code.includes(`require('${mod}')`)) {
      throw new Error(`${file} still requires unbundled runtime module "${mod}"`)
    }
  }
}
