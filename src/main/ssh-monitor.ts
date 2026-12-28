import { setTimeout as delay } from 'node:timers/promises'
import type { Client, SFTPWrapper } from 'ssh2'
import { request, withSftp } from './ssh-files'

import type { Usage } from '../shared/types'

// procfs files report a size of zero. Only the first few lines are needed.
async function readProc(
  sftp: SFTPWrapper,
  path: '/proc/stat' | '/proc/meminfo' | '/proc/mounts' | '/proc/uptime' | '/proc/loadavg' | '/proc/net/dev',
) {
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

const interfaces = (text: string) => {
  const traffic = new Map<string, [number, number]>()
  for (const line of text.split('\n')) {
    const [name, raw] = line.trim().split(':')
    if (!raw || name === 'lo') continue
    const stats = raw.trim().split(/\s+/).map(Number)
    if (Number.isFinite(stats[0]) && Number.isFinite(stats[8])) traffic.set(name, [stats[0], stats[8]])
  }
  return traffic
}

async function disks(sftp: SFTPWrapper) {
  const mounts = await readProc(sftp, '/proc/mounts').catch(() => '')
  const paths = new Set(['/'])
  for (const entry of mounts.split('\n')) {
    const [device, path] = entry.split(' ')
    if (path?.startsWith('/') && (device.startsWith('/dev/') || path === '/dev/shm' || path === '/run'))
      paths.add(path.replaceAll('\\040', ' '))
    if (paths.size >= 8) break
  }
  const volumes: Usage['disks'] = []
  for (const path of paths) {
    const stats = await request<{ f_frsize: number; f_blocks: number; f_bavail: number }>((done) =>
      sftp.ext_openssh_statvfs(path, done),
    ).catch(() => null)
    if (!stats) continue
    const total = Number(stats.f_frsize) * Number(stats.f_blocks),
      free = Number(stats.f_frsize) * Number(stats.f_bavail)
    if (total > 0 && free >= 0 && free <= total) volumes.push({ path, total, free })
  }
  return volumes
}
export function linuxMonitor(client: Client) {
  let previous:
    | { time: number; cpu: ReturnType<typeof ticks>; network: ReturnType<typeof interfaces>; result: Usage }
    | undefined
  let running: Promise<Usage> | undefined

  async function sample(sftp: SFTPWrapper): Promise<Usage> {
    const network = async () => interfaces(await readProc(sftp, '/proc/net/dev').catch(() => ''))
    let before: Pick<NonNullable<typeof previous>, 'cpu' | 'time' | 'network'> | undefined =
      previous && Date.now() - previous.time <= 15000 ? previous : undefined
    if (!before) {
      const [cpu, net] = await Promise.all([readProc(sftp, '/proc/stat'), network()])
      before = { time: Date.now(), cpu: ticks(cpu), network: net }
      await delay(500)
    }
    const [stat, memory, net, uptime, avg, volumes] = await Promise.all([
      readProc(sftp, '/proc/stat'),
      readProc(sftp, '/proc/meminfo'),
      network(),
      readProc(sftp, '/proc/uptime').catch(() => ''),
      readProc(sftp, '/proc/loadavg').catch(() => ''),
      disks(sftp),
    ])
    const time = Date.now()
    const seconds = Math.max(0.1, (time - before.time) / 1000)
    const cpu = ticks(stat)
    const counter = (key: string) =>
      Number(new RegExp('^' + key + ':\\s+(\\d+)', 'm').exec(memory)?.[1]) * 1024
    const total = counter('MemTotal'),
      available = counter('MemAvailable')
    const swapTotal = counter('SwapTotal'),
      free = counter('SwapFree')
    const load = avg.trim().split(/\s+/).slice(0, 3).map(Number)
    const result: Usage = {
      cpu: used(cpu.total - before.cpu.total, cpu.idle - before.cpu.idle),
      ram: used(total, available),
      total,
      available,
      disks: volumes,
      swap: swapTotal >= 0 && free >= 0 ? { total: swapTotal, free } : undefined,
      load: load.length === 3 && load.every(Number.isFinite) ? load : undefined,
      uptime: parseFloat(uptime) || undefined,
      network: [...net].flatMap(([name, [rx, tx]]) => {
        const last = before.network.get(name)
        if (!last || rx < last[0] || tx < last[1]) return []
        return [{ name, rx: (rx - last[0]) / seconds, tx: (tx - last[1]) / seconds }]
      }),
    }
    previous = { time, cpu, network: net, result }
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
