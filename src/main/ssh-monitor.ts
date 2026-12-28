import { setTimeout as delay } from 'node:timers/promises'
import type { Client, SFTPWrapper } from 'ssh2'
import { request, withSftp } from './ssh-files'

interface Usage {
  cpu: number
  ram: number
}

// procfs files report a size of zero. Only the first few lines are needed.
async function readProc(sftp: SFTPWrapper, path: '/proc/stat' | '/proc/meminfo') {
  const handle = await request<Buffer>((done) => sftp.open(path, 'r', done))
  try {
    const buffer = Buffer.alloc(4096)
    const count = await request<number>((done) => sftp.read(handle, buffer, 0, buffer.length, 0, done))
    return buffer.toString('ascii', 0, count)
  } finally {
    await request<void>((done) => sftp.close(handle, done))
  }
}

function ticks(text: string) {
  const [key, ...values] = text.split('\n', 1)[0].trim().split(/\s+/)
  // Guest CPU time is already included in user and nice.
  const fields = values.slice(0, 8).map(Number)
  if (key !== 'cpu' || fields.length < 4 || !fields.every(Number.isFinite)) throw new Error('CPU 数据无效')
  return { total: fields.reduce((sum, n) => sum + n), idle: fields[3] + (fields[4] ?? 0) }
}

function used(total: number, available: number) {
  if (!(total > 0 && available >= 0 && available <= total)) throw new Error('系统计数器无效')
  return Math.round((1 - available / total) * 100)
}

export function linuxMonitor(client: Client) {
  let previous: { time: number; cpu: ReturnType<typeof ticks>; result: Usage } | undefined
  let running: Promise<Usage> | undefined

  async function sample(sftp: SFTPWrapper): Promise<Usage> {
    let before
    if (previous && Date.now() - previous.time <= 15000) {
      before = previous.cpu
    } else {
      before = ticks(await readProc(sftp, '/proc/stat'))
      await delay(500)
    }
    const [stat, memory] = await Promise.all([readProc(sftp, '/proc/stat'), readProc(sftp, '/proc/meminfo')])
    const cpu = ticks(stat)
    const total = Number(/^MemTotal:\s+(\d+)/m.exec(memory)?.[1])
    const available = Number(/^MemAvailable:\s+(\d+)/m.exec(memory)?.[1])
    const result = {
      cpu: used(cpu.total - before.total, cpu.idle - before.idle),
      ram: used(total, available),
    }
    previous = { time: Date.now(), cpu, result }
    return result
  }

  return async (): Promise<Usage> => {
    if (previous && Date.now() - previous.time < 2500) return previous.result
    if (!running) {
      running = withSftp(client, sample, 10000)
        .catch(() => {
          throw new Error('无法读取远程指标，请确认 Linux 主机允许通过 SFTP 读取 /proc/stat 和 /proc/meminfo')
        })
        .finally(() => {
          running = undefined
        })
    }
    return running
  }
}
