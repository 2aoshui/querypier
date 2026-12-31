import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell as electronShell } from 'electron'
import { join, basename, dirname, extname } from 'node:path'
import { pathToFileURL } from 'node:url'
import { readFile, writeFile, stat } from 'node:fs/promises'
import { cpus, freemem, totalmem } from 'node:os'
import { inlineGateway, openTunnel, type Tunnel } from './tunnel'
import { ProfileStore, type Cipher } from './store'
import { Groups, groupName } from './groups'
import { CommandStore, sendLine } from './ssh-commands'
import { TransferManager } from './ssh-transfers'
import { openSsh, type SshSession } from './ssh'
import { createWorker } from './worker'
import { createFileWorker } from './file-client'
import { AppUpdater } from './updater'
import { calls, type ImportData, type Services, type ShellEvent, type UpdateState } from '../shared/api'
import type { Grid, Profile } from '../shared/types'

app.setName('QueryPier')
const isDev = process.argv.includes('--dev') && !app.isPackaged
const index = join(__dirname, 'ui/index.html')
const origin = pathToFileURL(index).href
function cpuTime() {
  const list = cpus()
  return {
    total: list.reduce((n, c) => n + Object.values(c.times).reduce((s, t) => s + t, 0), 0),
    idle: list.reduce((n, c) => n + c.times.idle, 0),
  }
}
async function load(path: string, max: number) {
  if ((await stat(path)).size > max * 1024 * 1024) throw Error('文件超过 ' + max + ' MiB 上限')
  return readFile(path, 'utf8')
}
function setup(win: BrowserWindow) {
  const dir = app.getPath('userData')
  const cipher: Cipher = {
    encrypt(value) {
      if (
        !safeStorage.isEncryptionAvailable() ||
        (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
      )
        throw Error('系统加密存储不可用，无法保存密码或快捷指令')
      return safeStorage.encryptString(value).toString('base64')
    },
    decrypt: (value) => safeStorage.decryptString(Buffer.from(value, 'base64')),
  }
  const store = new ProfileStore(dir, cipher)
  const commands = new CommandStore(dir, cipher)
  const groups = new Groups(dir)
  const data = createWorker(dir, { onMysqlState: (id, online) => send({ id, mysqlOnline: online }) })
  const fileWorker = createFileWorker()
  const shells = new Map<string, SshSession>()
  function shell(id: string) {
    const s = shells.get(id)
    if (!s) throw Error('SSH 连接已断开')
    return s
  }
  const send = (e: ShellEvent) => {
    if (!win.isDestroyed() && win.webContents.getURL() === origin) win.webContents.send('ssh', e)
  }
  const sendUpdate = (state: UpdateState) => {
    if (!win.isDestroyed() && win.webContents.getURL() === origin) win.webContents.send('update', state)
  }
  const updater = new AppUpdater({
    currentVersion: process.env.PIER_APP_VERSION || app.getVersion(),
    dataDir: dir,
    execDir: dirname(process.execPath),
    onState: sendUpdate,
  })
  let installOnQuit = false
  const runPendingInstall = (event: Electron.Event) => {
    if (!installOnQuit) return
    installOnQuit = false
    event.preventDefault()
    for (const s of shells.values()) s.close()
    for (const link of tunnels.values()) link.close()
    void Promise.race([
      Promise.allSettled([data.stop(), fileWorker.stop()]),
      new Promise<void>((resolve) => setTimeout(resolve, 2000)),
    ]).finally(() => {
      try {
        updater.launchInstaller()
      } catch (e) {
        dialog.showErrorBox('QueryPier 无法启动更新程序', String(e))
      }
      app.exit(0)
    })
  }
  function confirmHost(p: Profile) {
    return async (fingerprint: string) => {
      const { response } = await dialog.showMessageBox(win, {
        type: 'question',
        title: '确认 SSH 主机密钥',
        message: '首次连接 ' + p.host + ':' + p.port,
        detail: '请与服务器管理员核对以下主机指纹，确认一致后再信任。\n\n' + fingerprint,
        buttons: ['取消', '信任并连接'],
        defaultId: 0,
        cancelId: 0,
      })
      return response === 1
    }
  }
  const tunnels = new Map<string, Tunnel>()
  const connecting = new Set<string>()
  async function database(p: Profile, mode: 'connect' | 'test', sshPassword?: string) {
    const workerProfile = p.sshTunnel
      ? { ...p, sshTunnel: { ...p.sshTunnel, password: undefined } }
      : p
    if (!p.sshId && !p.sshTunnel) return data.call<void>(mode, workerProfile)
    const id = p.id
    if (mode === 'connect' && (tunnels.has(id) || connecting.has(id)))
      throw Error('该数据库已经连接或正在连接')
    const gateway = p.sshId
      ? store.resolve({ ...store.get(p.sshId), password: sshPassword })
      : inlineGateway(p, sshPassword)
    if (mode === 'connect') connecting.add(id)
    let tunnel: Tunnel | undefined
    try {
      tunnel = await openTunnel(p, gateway, {
        dataDir: dir,
        confirmHost: confirmHost(gateway),
        onClose: (reason) => {
          if (!tunnel || tunnels.get(id) !== tunnel) return
          tunnels.delete(id)
          void data.call('disconnect', id).catch(() => {})
          send({ id, closed: reason })
        },
      })
      await data.call<void>(mode, workerProfile, tunnel.path)
      if (mode === 'connect') {
        if (tunnel.failure()) {
          await data.call('disconnect', id)
          throw Error(tunnel.failure())
        }
        tunnels.set(id, tunnel)
      }
    } catch (e) {
      tunnel?.close()
      throw tunnel?.failure() ? Error(tunnel.failure()) : e
    } finally {
      if (mode === 'test') tunnel?.close()
      else connecting.delete(id)
    }
  }
  async function ssh(p: Profile, test = false) {
    const id = p.id
    const client = await openSsh(p, {
      dataDir: dir,
      confirmHost: confirmHost(p),
      onData: (data, termId) => send({ id, termId, data }),
      onShellClose: (termId, reason) => {
        if (!test && shells.get(id) === client) {
          transfers.releaseTerminal(client, termId)
          send({ id, termId, shellClosed: reason || '远程终端已退出' })
        }
      },
      onClose: (reason) => {
        if (!test && shells.get(id) === client) {
          transfers.releaseSession(client)
          shells.delete(id)
          send({ id, closed: reason || 'SSH 已断开' })
        }
      },
    })
    if (test || shells.has(id)) client.close()
    else shells.set(id, client)
  }
  const choose = async (title: string, extensions?: string[]) => {
    const { filePaths } = await dialog.showOpenDialog(win, {
      title,
      properties: ['openFile'],
      filters: extensions
        ? [
            { name: title, extensions },
            { name: '所有文件', extensions: ['*'] },
          ]
        : undefined,
    })
    return filePaths[0]
  }
  const destination = async (title: string, defaultPath: string, extensions?: string[]) =>
    (
      await dialog.showSaveDialog(win, {
        title,
        defaultPath,
        filters: extensions ? [{ name: title, extensions }] : undefined,
      })
    ).filePath
  const transfers = new TransferManager({
    folder: async (title) =>
      (await dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] }))
        .filePaths[0],
    save: (name) => destination('另存为新文件', name),
    open: async () =>
      (
        await dialog.showOpenDialog(win, {
          title: '选择上传文件',
          properties: ['openFile', 'multiSelections'],
        })
      ).filePaths,
  })
  const selected = new Set<string>()
  function checkPaths(p: Profile) {
    const old = store.list().find((s) => s.id === p.id)
    if (p.keyFile && old?.keyFile !== p.keyFile && !selected.has(p.keyFile)) throw Error('请重新选择私钥')
    if (p.sshTunnel?.keyFile && old?.sshTunnel?.keyFile !== p.sshTunnel.keyFile && !selected.has(p.sshTunnel.keyFile))
      throw Error('请重新选择 SSH 跳板私钥')
    if (p.sslCa && old?.sslCa !== p.sslCa && !selected.has(p.sslCa)) throw Error('请重新选择 CA 证书')
    if (p.sslCert && old?.sslCert !== p.sslCert && !selected.has(p.sslCert)) throw Error('请重新选择客户端证书')
    if (p.sslKey && old?.sslKey !== p.sslKey && !selected.has(p.sslKey)) throw Error('请重新选择客户端私钥')
    if (p.kind === 'sqlite' && old?.database !== p.database && !selected.has(p.database))
      throw Error('请选择数据库文件')
  }
  let previous = cpuTime()
  const api: Services = {
    async profiles() {
      return groups.display(store.list())
    },
    async groups() {
      return groups.paths(store.list())
    },
    async changeGroup(action) {
      groups.change(store.list(), action)
    },
    async save(profile, remember, rememberSsh) {
      checkPaths(profile)
      const saved = store.save(
        { ...profile, group: groupName(profile.group?.trim() || '我的连接') },
        remember,
        rememberSsh,
      )
      groups.forget(saved.id)
      return saved
    },
    async remove(id) {
      store.remove(id)
      groups.forget(id, store.list())
    },
    async chooseKey() {
      const path = await choose('选择 SSH 私钥')
      if (path) selected.add(path)
      return path
    },
    async chooseCert(label) {
      const path = await choose(label || '选择证书文件', ['pem', 'crt', 'cer', 'key'])
      if (path) selected.add(path)
      return path
    },
    async chooseDb(create) {
      const ext = ['sqlite', 'db', 'sqlite3']
      const path = create
        ? await destination('新建 SQLite 数据库', 'workspace.sqlite', ext)
        : await choose('打开 SQLite 数据库', ext)
      if (path) {
        if (create) await writeFile(path, '', { flag: 'wx', mode: 0o600 })
        selected.add(path)
      }
      return path
    },
    async test(profile, sshPassword) {
      checkPaths(profile)
      const p = store.resolve(profile)
      if (p.kind === 'ssh') return ssh(p, true)
      await database(p, 'test', sshPassword)
    },
    async connect(id, password, sshPassword) {
      const p = store.resolve({ ...store.get(id), password })
      if (p.kind === 'ssh') return ssh(p)
      await database(p, 'connect', sshPassword)
    },
    async disconnect(id) {
      const s = shells.get(id)
      shells.delete(id)
      if (s) {
        transfers.releaseSession(s)
        s.close()
      } else
        try {
          await data.call('disconnect', id)
        } finally {
          tunnels.get(id)?.close()
          tunnels.delete(id)
        }
    },
    changeTable: (id, change, expected) => data.call('changeTable', id, change, expected),
    async exportTable(id, table, format) {
      if (!['sql', 'csv', 'json'].includes(format)) throw Error('导出格式无效')
      const name = table.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 100)
      const path = await destination(format === 'sql' ? '导出表结构' : '导出全部数据', name + '.' + format, [
        format,
      ])
      if (path) {
        const rows = await data.call<number>('exportTable', id, table, format, path)
        return { path, rows }
      }
    },
    design: (id, table, change, expected) => data.call('design', id, table, change, expected),
    details: (id, table) => data.call('details', id, table),
    browse: (id, options) => data.call('browse', id, options),
    writeRow: (id, change) => data.call('writeRow', id, change),
    redisEntry: (id, key) => data.call('redisEntry', id, key),
    redisChange: (id, change) => data.call('redisChange', id, change),
    columns: (id, table) => data.call('columns', id, table),
    objects: (id) => data.call('objects', id),
    query: (id, q, taskId) => data.call('query', id, q, taskId),
    runScript: (id, statements, taskId) => data.call('runScript', id, statements, taskId),
    cancelTask: (taskId) => data.call('cancelTask', taskId),
    sync: (id, target, table, mode, fingerprint) => data.call('sync', id, target, table, mode, fingerprint),
    async importRows(id, table, payload) {
      if ('snapshotId' in payload && payload.snapshotId) {
        const grid = await fileWorker.call<Grid>('getSnapshot', payload.snapshotId)
        const count = await data.call<number>('importRows', id, table, grid)
        void fileWorker.call('discardSnapshot', payload.snapshotId).catch(() => {})
        return count
      }
      return data.call<number>('importRows', id, table, payload)
    },
    async readImport() {
      const path = await choose('导入数据', ['csv', 'json'])
      if (path) return fileWorker.call<ImportData>('parseImportFile', path, 16)
    },
    async discardImport(snapshotId) {
      if (snapshotId) await fileWorker.call<void>('discardSnapshot', snapshotId)
    },
    async exportRows(grid, format) {
      const path = await destination('导出结果', 'result.' + format, [format])
      if (path) return fileWorker.call<string>('exportRowsFile', path, grid, format)
    },
    async readScript() {
      const path = await choose('打开查询文件', ['sql', 'txt', 'json'])
      if (path) return (await load(path, 2)).replace(/^\uFEFF/, '')
    },
    async saveScript(text) {
      const path = await destination('保存查询', 'query.sql', ['sql', 'txt', 'json'])
      if (!path) return false
      await writeFile(path, text, 'utf8')
      return true
    },
    monitor: (id) => shell(id).monitor(),
    async stats() {
      const next = cpuTime()
      const cpu = Math.round(
        100 * (1 - (next.idle - previous.idle) / Math.max(next.total - previous.total, 1)),
      )
      previous = next
      return {
        cpu: Math.min(100, Math.max(0, cpu)),
        ram: Math.round(100 * (1 - freemem() / totalmem())),
        total: Math.round(totalmem() / 2 ** 30),
      }
    },
    start: (id, cols, rows, termId) => shell(id).start(cols, rows, termId),
    async closeShell(id, termId) {
      const s = shells.get(id)
      if (!s) return
      transfers.releaseTerminal(s, termId)
      s.closeShell(termId)
    },
    list: (id, path) => shell(id).list(path),
    async quickCommands() {
      return commands.list()
    },
    async saveCommand(command) {
      return commands.save(command)
    },
    async removeCommand(id) {
      return commands.remove(id)
    },
    async sendLine(ids, text) {
      sendLine(shells, ids, text)
    },
    readRemote: (id, dir, name, tail) => shell(id).readRemote(dir, name, tail),
    saveRemote: (id, dir, name, text, version) => shell(id).saveRemote(dir, name, text, version),
    changeFile: (id, path, change) => shell(id).changeFile(path, change),
    localFiles: (id, folder, termId, rootId) => transfers.list(shell(id), folder, termId, rootId),
    transfer: (id, job) =>
      transfers.run(shell(id), job, (progress) => send({ id, termId: progress.termId, progress })),
    async updateState() {
      return updater.getState()
    },
    checkUpdate: (silent) => {
      if (silent && (process.argv.includes('--smoke') || process.env.PIER_DISABLE_UPDATE_CHECK === '1')) {
        return Promise.resolve(updater.getState())
      }
      return updater.check()
    },
    downloadUpdate: () => updater.download(),
    async cancelUpdate() {
      return updater.cancel()
    },
    async installUpdate() {
      // Validate installer availability before closing the window.
      updater.getInstallCommand()
      updater.markInstalling()
      installOnQuit = true
      app.once('will-quit', runPendingInstall)
      win.close()
    },
    async openUpdatePage() {
      await electronShell.openExternal(updater.getReleasePageUrl())
    },
  }
  const valid = (e: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    e.sender === win.webContents && e.senderFrame === e.sender.mainFrame && e.senderFrame.url === origin
  for (const name of calls)
    ipcMain.handle(name, (event, ...args) => {
      if (!valid(event)) throw Error('无效窗口')
      return Reflect.apply(api[name], api, args)
    })
  ipcMain.on('input', (e, id, text, termId) => {
    if (valid(e)) shells.get(id)?.write(text, termId)
  })
  ipcMain.on('size', (e, id, cols, rows, termId) => {
    if (valid(e)) shells.get(id)?.resize(cols, rows, termId)
  })
  ipcMain.on('frame', (e, action) => {
    if (!valid(e)) return
    if (action === 'close') win.close()
    if (action === 'minimize') win.minimize()
    if (action === 'maximize') win.isMaximized() ? win.unmaximize() : win.maximize()
    if (isDev && action === 'reload') win.reload()
    if (isDev && action === 'inspect') win.webContents.toggleDevTools()
  })
  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'warning',
      title: 'QueryPier',
      message: '仍有查询或文件尚未保存',
      detail: '继续关闭或刷新窗口会丢失这些更改。请先返回编辑器保存或复制内容。',
      buttons: ['继续编辑', '放弃更改'],
      defaultId: 0,
      cancelId: 0,
    })
    if (choice === 1) event.preventDefault()
    else if (installOnQuit) {
      installOnQuit = false
      app.removeListener('will-quit', runPendingInstall)
      updater.restoreDownloaded()
    }
  })
  win.on('closed', () => {
    updater.cancel()
    for (const s of shells.values()) s.close()
    for (const link of tunnels.values()) link.close()
    void data.stop()
    void fileWorker.stop()
  })
}
if (!app.requestSingleInstanceLock()) app.quit()
else
  app
    .whenReady()
    .then(async () => {
      Menu.setApplicationMenu(null)
      const win = new BrowserWindow({
        icon: join(__dirname, '../assets/app.ico'),
        title: 'QueryPier',
        width: 1440,
        height: 930,
        minWidth: 1010,
        minHeight: 660,
        show: false,
        frame: false,
        backgroundColor: '#1e1f22',
        webPreferences: {
          preload: join(__dirname, 'preload.cjs'),
          contextIsolation: true,
          sandbox: true,
          nodeIntegration: false,
          webviewTag: false,
          devTools: isDev || process.argv.includes('--smoke'),
        },
      })
      app.on('second-instance', () => {
        if (win.isMinimized()) win.restore()
        win.focus()
      })
      win.webContents.on('will-navigate', (e) => e.preventDefault())
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
      setup(win)
      win.once('ready-to-show', () => {
        if (!process.argv.includes('--smoke')) win.show()
      })
      await win.loadFile(index)
    })
    .catch((e) => {
      dialog.showErrorBox('QueryPier 无法启动', String(e))
      app.quit()
    })
app.on('window-all-closed', () => app.quit())
