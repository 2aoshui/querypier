import { build } from 'esbuild'
await build({
  entryPoints: { main: 'src/main/index.ts', preload: 'src/preload.ts', data: 'src/main/data.ts' },
  outdir: 'dist',
  outExtension: { '.js': '.cjs' },
  bundle: true,
  packages: 'external',
  platform: 'node',
  target: 'node24',
  format: 'cjs',
  logLevel: 'info',
})
