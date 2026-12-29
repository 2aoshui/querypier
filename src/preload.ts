import { contextBridge, ipcRenderer } from 'electron'
import { calls, type Bridge, type Services, type ShellEvent, type UpdateState } from './shared/api'
const services = Object.fromEntries(
  calls.map((name) => [name, (...args: unknown[]) => ipcRenderer.invoke(name, ...args)]),
) as unknown as Services
const bridge: Bridge = {
  ...services,
  write: (id, text, termId) => ipcRenderer.send('input', id, text, termId),
  resize: (id, cols, rows, termId) => ipcRenderer.send('size', id, cols, rows, termId),
  window: (action) => ipcRenderer.send('frame', action),
  onShell: (callback) => {
    const handler = (_: unknown, event: ShellEvent) => callback(event)
    ipcRenderer.on('ssh', handler)
    return () => {
      ipcRenderer.removeListener('ssh', handler)
    }
  },
  onUpdate: (callback) => {
    const handler = (_: unknown, state: UpdateState) => callback(state)
    ipcRenderer.on('update', handler)
    return () => {
      ipcRenderer.removeListener('update', handler)
    }
  },
}
contextBridge.exposeInMainWorld('pier', bridge)
