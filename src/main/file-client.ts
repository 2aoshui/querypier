import { Worker } from 'node:worker_threads'
import { join } from 'node:path'

export function createFileWorker(workerPath = join(__dirname, 'file-worker.cjs')) {
  let worker: Worker | undefined
  let seq = 0
  let stopped = false
  let failure: Error | undefined
  const waiting = new Map<number, { resolve: (r: any) => void; reject: (e: Error) => void }>()

  function fail(e: Error) {
    failure = e
    worker = undefined
    for (const job of waiting.values()) job.reject(e)
    waiting.clear()
  }

  function ensure(): Worker {
    if (stopped) throw Error('文件处理线程已关闭')
    if (worker) return worker
    failure = undefined
    const instance = new Worker(workerPath)
    instance.on('message', ({ seq: id, result, error }) => {
      const job = waiting.get(id)
      waiting.delete(id)
      if (error !== undefined) job?.reject(Error(error))
      else job?.resolve(result)
    })
    instance.on('error', fail)
    instance.on('exit', () => fail(failure ?? Error('文件处理线程已退出')))
    worker = instance
    return instance
  }

  return {
    call<T>(method: string, ...args: unknown[]): Promise<T> {
      return new Promise((resolve, reject) => {
        if (stopped) return reject(Error('文件处理线程已关闭'))
        const instance = ensure()
        const id = ++seq
        waiting.set(id, { resolve, reject })
        instance.postMessage({ seq: id, method, args })
      })
    },
    async stop() {
      stopped = true
      const current = worker
      worker = undefined
      for (const job of waiting.values()) job.reject(Error('文件处理线程已关闭'))
      waiting.clear()
      if (current) await current.terminate()
    },
  }
}
