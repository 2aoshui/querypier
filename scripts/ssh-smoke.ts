// Run after npm run build. The test uses only a temporary profile and a loopback SSH server.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { _electron } from 'playwright-core'
import { fixture } from '../tests/ssh-fixture'

test('Electron · SSH 连接、交互、文件往返与远程监控', { timeout: 60000 }, async (t) => {
  const { profile, options, files, dimensions, fingerprint } = await fixture(t)
  const dataDir = options.dataDir
  const source = join(dataDir, 'roundtrip.txt')
  const target = join(dataDir, 'saved.txt')
  const content = '本机测试 · QueryPier'
  await writeFile(source, content)
  files.set('/proc/stat', Buffer.from('cpu  100 0 10 700 0 0 0 0 0 0\n'))
  files.set('/proc/meminfo', Buffer.from('MemTotal:  4000 kB\nMemAvailable:  1500 kB\n'))

  const executablePath = process.env.PIER_EXE
  const electron = await _electron.launch({
    executablePath,
    args: [...(executablePath ? [] : ['.']), '--smoke', '--user-data-dir=' + dataDir],
  })
  try {
    const actualPath = await electron.evaluate(({ app }) => app.getPath('userData'))
    assert.equal(resolve(actualPath), resolve(dataDir))
    const page = await electron.firstWindow()
    page.setDefaultTimeout(10000)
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
    await workspace.getByRole('button', { name: '下载' }).click()
    await page.getByText('已下载 saved.txt', { exact: true }).waitFor()
    assert.equal(await readFile(target, 'utf8'), content)

    await workspace.getByRole('button', { name: '远程监控' }).click()
    await workspace.getByText('CPU 20% · 内存 63%').waitFor()
    await workspace.getByRole('button', { name: 'SFTP' }).click()
    await workspace.locator('.ssh-list').waitFor({ state: 'hidden' })
    assert.deepEqual(errors, [])
  } finally {
    await electron.close()
  }
})
