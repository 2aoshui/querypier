// Run after npm run build. The test uses only a temporary profile and a loopback SSH server.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { _electron } from 'playwright-core'
import { fixture } from '../tests/ssh-fixture'

test('Electron · SSH 连接、交互、文件往返与远程监控', { timeout: 195000 }, async (t) => {
  const { profile, options, files, dimensions, fingerprint, display, commands, dirs } = await fixture(t)
  const dataDir = options.dataDir
  const source = join(dataDir, 'roundtrip.txt')
  const target = join(dataDir, 'saved.txt')
  const content = '本机测试 · QueryPier'
  await writeFile(source, content)
  files.set('/proc/stat', Buffer.from('cpu  100 0 10 700 0 0 0 0 0 0\n'))
  files.set(
    '/proc/meminfo',
    Buffer.from(
      'MemTotal:  16000000 kB\nMemAvailable:  6000000 kB\nSwapTotal: 8000000 kB\nSwapFree: 7360000 kB\n',
    ),
  )
  files.set('/proc/uptime', Buffer.from('1083000.12 0'))
  files.set('/proc/loadavg', Buffer.from('0.62 0.41 0.32 1/105 1204'))
  files.set('/proc/net/dev', Buffer.from('eth0: 120000 0 0 0 0 0 0 0 25000 0 0 0 0 0 0 0\n'))
  display.welcome =
    'Welcome to the QueryPier test terminal\r\n\r\n\x1b[1;32mtest@demo\x1b[0m:\x1b[1;34m~/demo\x1b[0m$ '
  for (const path of ['/opt', '/var', '/usr', '/etc', '/tmp', '/home', '/srv']) dirs.add(path)

  const executablePath = process.env.PIER_EXE
  const electron = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : ['.']), '--smoke', '--user-data-dir=' + dataDir],
  })
  try {
    const actualPath = await electron.evaluate(({ app }) => app.getPath('userData'))
    assert.equal(resolve(actualPath), resolve(dataDir))
    const page = await electron.firstWindow()
    page.setDefaultTimeout(14000)
    const snap = async (name: string) => {
      if (process.env.PIER_SHOTS)
        await page.screenshot({ scale: 'css', path: join(process.env.PIER_SHOTS, name + '.png') })
    }
    await electron.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1410, 880))
    const errors: Error[] = []
    page.on('pageerror', (error) => errors.push(error))
    await electron.evaluate(
      ({ BrowserWindow, dialog }, { fingerprint, source, target, endpoint }) => {
        for (const window of BrowserWindow.getAllWindows()) window.webContents.setBackgroundThrottling(false)
        // Accept only the ephemeral host key and endpoint belonging to this test.
        dialog.showMessageBox = async (...args: unknown[]) => {
          const prompt = args.at(-1) as Electron.MessageBoxOptions
          if (!prompt.message.includes(endpoint) || !prompt.detail?.includes(fingerprint))
            throw new Error('未知的主机密钥或对话框')
          return { response: 1, checkboxChecked: false }
        }
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source] })
        dialog.showSaveDialog = async () => ({ canceled: false, filePath: target })
      },
      { fingerprint, source, target, endpoint: profile.host + ':' + profile.port },
    )

    await page.locator('aside').getByRole('button', { name: '新建连接' }).click()
    const form = page.getByRole('dialog')
    await form.getByRole('button', { name: 'SSH', exact: true }).click()
    await form.getByLabel('连接名称').fill('回环终端')
    await form.getByLabel('主机').fill(profile.host)
    await form.getByLabel('端口').fill(String(profile.port))
    await form.getByLabel('用户名').fill(profile.user)
    await form.locator('input[type=password]').fill(profile.password!)
    await form.getByRole('button', { name: '保存并连接' }).click()
    await page.getByText('空目录', { exact: true }).waitFor()

    const workspace = page.locator('.ssh-workbench')
    await workspace.locator('.xterm-screen').click()
    await page.keyboard.type('echo loopback')
    await workspace.locator('.xterm-rows').getByText('echo loopback', { exact: false }).first().waitFor()
    assert(dimensions.length > 0)

    await workspace.getByRole('button', { name: '上传' }).click()
    await workspace.getByText('roundtrip.txt', { exact: true }).waitFor()
    assert.equal(files.get('/demo/roundtrip.txt')?.toString(), content)
    await workspace.getByRole('button', { name: '下载此文件' }).click()
    await page.getByText('已下载 saved.txt', { exact: true }).waitFor()
    assert.equal(await readFile(target, 'utf8'), content)

    await page.locator('.server-inspect').getByText('20%', { exact: true }).waitFor()
    await page.locator('.server-inspect').getByText('63%', { exact: true }).waitFor()
    await page.locator('.server-inspect').getByText('8%', { exact: true }).waitFor()
    const click = async (name: string) => workspace.getByRole('button', { name, exact: true }).click()
    const entry = workspace.getByLabel('输入指令', { exact: true })
    for (const file of ['deploy.sh', 'deploy-admin.sh', 'compose.yml', 'nginx.conf', 'server.log'])
      files.set('/demo/' + file, Buffer.from('demo '.repeat(832)))
    dirs.add('/demo/logs')
    await workspace.getByTitle('刷新文件').click()
    await workspace.getByText('deploy.sh', { exact: true }).waitFor()
    await snap('ssh')
    await click('快捷指令')
    await snap('quick')
    await workspace.getByText('当前目录', { exact: true }).click()
    assert.equal(await entry.inputValue(), 'pwd')
    assert(!commands.join('').includes('pwd'))
    await entry.press('Enter')
    await workspace.locator('.xterm-rows').getByText(/pwd/).first().waitFor()
    assert(commands.join('').endsWith('pwd\r'))
    await entry.press('ArrowUp')
    assert.equal(await entry.inputValue(), 'pwd')
    await entry.fill('echo demo')
    await click('存为快捷指令')
    await form.getByLabel('指令名称').fill('演示指令')
    await form.getByLabel('指令分组').fill('开发')
    await form.getByRole('button', { name: '保存指令' }).click()
    await form.waitFor({ state: 'hidden' })
    await click('快捷指令')
    await workspace.getByText('演示指令').click()
    assert.equal(await entry.inputValue(), 'echo demo')
    await click('发送')
    await workspace
      .locator('.xterm-rows')
      .getByText(/echo demo/)
      .first()
      .waitFor()
    await workspace.getByTitle('新建目录', { exact: true }).click()
    await form.getByLabel('目录名称').fill('cache')
    await form.getByRole('button', { name: '确定' }).click()
    const grid = workspace.locator('.remote-grid')
    await grid.getByText('cache', { exact: true }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: '重命名' }).click()
    await form.getByLabel('新名称').fill('transfer')
    await form.getByRole('button', { name: '确定' }).click()
    await grid.getByText('transfer', { exact: true }).click()
    await workspace.getByText('空目录', { exact: true }).waitFor()
    await workspace.getByTitle('上一级目录').click()
    await grid.getByText('transfer', { exact: true }).click({ button: 'right' })
    await page.getByRole('menuitem', { name: '删除' }).click()
    await form.getByRole('button', { name: '确认删除' }).click()
    await grid.getByText('transfer', { exact: true }).waitFor({ state: 'hidden' })
    assert(!dirs.has('/demo/transfer'))
    await electron.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
    }, dataDir)
    await click('双栏')
    await workspace.locator('.local-grid').getByText('saved.txt').waitFor()
    await grid.getByLabel('选择 deploy.sh', { exact: true }).check()
    await grid.getByLabel('选择 compose.yml', { exact: true }).check()
    await click('下载 2')
    await workspace.locator('.local-grid').getByText('deploy.sh').waitFor()
    assert.deepEqual(await readFile(join(dataDir, 'compose.yml')), files.get('/demo/compose.yml'))
    await click('双栏')
    await workspace.getByRole('button', { name: 'SFTP' }).click()
    await workspace.locator('.ssh-list').waitFor({ state: 'hidden' })
    assert.deepEqual(errors, [])
  } catch (e) {
    const page = (await electron.windows())[0]
    if (page) {
      console.log((await page.locator('body').innerText()).slice(-700))
      if (process.env.PIER_SHOTS)
        await page.screenshot({ scale: 'css', path: join(process.env.PIER_SHOTS, 'ssh-failure.png') })
    }
    throw e
  } finally {
    await electron.close()
  }
})
