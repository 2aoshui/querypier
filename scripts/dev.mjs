import { spawn } from 'node:child_process'
import { build } from 'vite'
import electron from 'electron'
import './build.mjs'

// Keep the renderer on file:// during development. Ctrl+R reloads a rebuilt UI.
const watcher = await build({ build: { watch: {} } })
let desktop
watcher.on('event', (event) => {
  if (event.code === 'END' && !desktop) {
    desktop = spawn(electron, ['.', '--dev'], { stdio: 'inherit' })
    desktop.on('exit', async (code) => {
      await watcher.close()
      process.exit(code ?? 0)
    })
  }
})
