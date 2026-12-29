import { parentPort } from 'node:worker_threads'
import { randomUUID } from 'node:crypto'
import { basename, extname } from 'node:path'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { parseImport, serializeExport } from './files'
import type { Grid } from '../shared/types'

const MAX_SNAPSHOTS = 8
const PREVIEW_ROWS = 20
const snapshots = new Map<string, Grid>()

function rememberSnapshot(grid: Grid): string {
  while (snapshots.size >= MAX_SNAPSHOTS) {
    const oldest = snapshots.keys().next().value
    if (oldest !== undefined) snapshots.delete(oldest)
    else break
  }
  const id = randomUUID()
  snapshots.set(id, grid)
  return id
}

const handlers = {
  async parseImportFile(path: string, maxMiB = 16) {
    const info = await stat(path)
    if (info.size > maxMiB * 1024 * 1024) throw Error('文件超过 ' + maxMiB + ' MiB 上限')
    const text = await readFile(path, 'utf8')
    const format = extname(path).toLowerCase() === '.json' ? 'json' : 'csv'
    const grid = parseImport(text, format)
    const snapshotId = rememberSnapshot(grid)
    return {
      snapshotId,
      file: basename(path),
      columns: grid.columns,
      rows: grid.rows.slice(0, PREVIEW_ROWS),
      totalRows: grid.rows.length,
    }
  },
  getSnapshot(snapshotId: string): Grid {
    const grid = snapshots.get(snapshotId)
    if (!grid) throw Error('导入预览快照已失效，请重新选择文件')
    return grid
  },
  discardSnapshot(snapshotId: string) {
    snapshots.delete(snapshotId)
  },
  async exportRowsFile(path: string, grid: Grid, format: 'csv' | 'json') {
    const content = serializeExport(grid, format)
    await writeFile(path, content, 'utf8')
    return basename(path)
  },
}

parentPort!.on('message', async ({ seq, method, args }: { seq: number; method: keyof typeof handlers; args: any[] }) => {
  try {
    const result = await Reflect.apply(handlers[method], null, args)
    parentPort!.postMessage({ seq, result })
  } catch (e) {
    parentPort!.postMessage({ seq, error: e instanceof Error ? e.message : String(e) })
  }
})
