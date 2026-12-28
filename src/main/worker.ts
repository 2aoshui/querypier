import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
export function createWorker(dir: string) {
  const worker = new Worker(join(__dirname, 'data.cjs'), { workerData: { dir } })
  let seq = 0
  let failure: Error | undefined
  const waiting = new Map<number, { resolve: (r: any) => void; reject: (e: Error) => void }>()
  worker.on('message', ({ seq, result, error }) => {
    const job = waiting.get(seq)
    waiting.delete(seq)
    if (error !== undefined) job?.reject(Error(error))
    else job?.resolve(result)
  })
  function fail(e: Error) {
    failure = e
    for (const job of waiting.values()) job.reject(e)
    waiting.clear()
  }
  worker.on('error', fail)
  worker.on('exit', () => fail(failure ?? Error('数据进程已关闭，请重启 QueryPier')))
  return {
    stop: () => worker.terminate(),
    call<T>(method: string, ...args: unknown[]): Promise<T> {
      return new Promise((resolve, reject) => {
        if (failure) return reject(failure)
        waiting.set(++seq, { resolve, reject })
        worker.postMessage({ seq, method, args })
      })
    },
  }
}
