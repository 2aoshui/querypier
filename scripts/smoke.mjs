import { _electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'

const dir = await mkdtemp(join(tmpdir(), 'pier-test-'))
const executablePath = process.env.PIER_EXE
const app = await _electron.launch({
  executablePath,
  args: [...(executablePath ? [] : ['.']), '--smoke', '--user-data-dir=' + dir],
})
let page
try {
  assert.equal(resolve(await app.evaluate(({ app }) => app.getPath('userData'))), resolve(dir))
  page = await app.firstWindow()
  const errors = []
  page.on('pageerror', (e) => errors.push(e))
  page.on('console', (msg) => {
    if (msg.type() === 'error') console.error(msg.text())
  })
  page.setDefaultTimeout(10000)
  await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    win.webContents.setBackgroundThrottling(false)
    win.setSize(1376, 868)
  })
  const snap = async (name) => {
    if (process.env.PIER_SHOTS)
      await page.screenshot({ scale: 'css', path: join(process.env.PIER_SHOTS, name + '.png') })
  }
  const scope = page.locator('.page:visible')
  const modal = page.getByRole('dialog')
  const button = (name, area = page) => area.getByRole('button', { name, exact: true })
  const click = (name, area = page) => button(name, area).click()
  const see = async (text) => page.getByText(text, { exact: false }).first().waitFor()
  await see('SP-2608128')
  await page.evaluate(() => document.fonts.ready.then(() => {}))
  await page.waitForFunction(
    () =>
      Math.abs(
        document.querySelector('.cm-line')?.getBoundingClientRect().top -
          document.querySelector('.cm-activeLineGutter')?.getBoundingClientRect().top,
      ) < 3,
  )
  const offset = await page.evaluate(() =>
    Math.abs(
      document.querySelector('.cm-line').getBoundingClientRect().top -
        document.querySelector('.cm-activeLineGutter').getBoundingClientRect().top,
    ),
  )
  await snap('workspace')
  assert(offset < 3, 'Editor line number offset ' + offset)
  const rows = scope.locator('tbody tr')
  assert.equal(await rows.count(), 50)
  await scope.getByPlaceholder('筛选结果').fill('SP-2608128')
  assert.equal(await rows.count(), 1)
  const saved = join(dir, 'orders.json')
  const input = join(dir, 'stores.csv')
  const db = join(dir, 'new.db')
  await writeFile(input, 'id,city,name\n50,青岛,城阳分店\n')
  await app.evaluate(
    ({ dialog }, [saved, input]) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: saved })
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] })
    },
    [saved, input],
  )
  await click('导出', scope)
  await click('导出 JSON', scope)
  await see('已导出 1 行')
  assert.equal(JSON.parse(await readFile(saved, 'utf8'))[0].order_no, 'SP-2608128')
  await scope.getByPlaceholder('筛选结果').fill('')
  await click('同步', scope)
  await click('数据同步', scope)
  await click('预览差异', modal)
  await see('新增 120 行')
  await snap('sync')
  await modal.getByRole('checkbox').check()
  await click('执行同步', modal)
  await see('同步完成')
  await click('同步', scope)
  await click('结构同步', scope)
  await click('全库比对', modal)
  await modal.locator('.compare-list').waitFor()
  assert.equal(await modal.locator('.compare-row').count(), 5)
  assert.equal(await button('执行同步', modal).count(), 0)
  await modal.getByLabel('比对状态').selectOption('sourceOnly')
  assert.equal(await modal.locator('.compare-row').count(), 3)
  await modal.getByLabel('搜索比对表名').fill('prod')
  await modal.locator('.compare-toggle').click()
  await modal
    .locator('.compare-detail')
    .getByText(/CREATE TABLE/)
    .waitFor()
  await snap('compare')
  await click('预览单表同步', modal)
  await modal.getByRole('checkbox', { name: /确认写入.*products/ }).waitFor()
  assert.ok(await button('执行同步', modal).isDisabled())
  await click('返回比对报告', modal)
  await click('返回设置', modal)
  await modal.getByLabel('源表与同名目标表', { exact: true }).selectOption('products')
  await click('多选', modal)
  await modal.getByRole('checkbox', { name: 'stores' }).check()
  await click('预览差异', modal)
  await see('2 张表 · 2 张有变更')
  await see('CREATE TABLE')
  await modal.getByRole('checkbox').check()
  await click('执行同步', modal)
  await modal.waitFor({ state: 'hidden' })
  assert((await page.evaluate(() => window.pier.objects('pier-replica'))).some((o) => o.name === 'products'))
  await click('同步', scope)
  await click('数据同步', scope)
  await modal.getByLabel('源表与同名目标表', { exact: true }).selectOption('products')
  await click('多选', modal)
  await modal.getByRole('checkbox', { name: 'stores' }).check()
  await click('预览差异', modal)
  await see('2 张表 · 2 张有变更 · 8 行写入')
  await snap('batch')
  await modal.getByRole('checkbox').check()
  await click('执行同步', modal)
  await modal.waitFor({ state: 'hidden' })
  assert.deepEqual(
    await page.evaluate(
      async () => (await window.pier.query('pier-replica', 'SELECT COUNT(*) FROM stores')).rows,
    ),
    [[4]],
  )
  await click('导入', scope)
  await modal.getByRole('combobox').selectOption('stores')
  await click('选择 CSV 或 JSON 文件', modal)
  await see('城阳分店')
  await modal.getByRole('checkbox').check()
  await click('导入数据', modal)
  await see('导入 1 行')
  await scope.locator('.cm-content').click()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText(
    'SELECT * FROM unselected;\n-- script\nSELECT 1;\nCREATE TEMP TABLE picked(n TEXT UNIQUE);\n' +
      "INSERT INTO picked VALUES ('a;b');\nSELECT * FROM picked;\nINSERT INTO picked VALUES ('a;b');\nDELETE FROM picked;",
  )
  await page.keyboard.press('Control+Home')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Control+Shift+End')
  await page.keyboard.press('Control+Enter')
  await modal.getByText('6 条 SQL').waitFor()
  await click('确认执行', modal)
  const report = scope.locator('.script-results')
  await report.getByText(/第 5 条 · 第 7 行/).waitFor()
  assert.equal(await report.locator('tbody tr').count(), 5)
  await snap('script')
  await report.getByText('查看 1 行').last().click()
  await scope.getByText('a;b', { exact: true }).waitFor()
  await click('执行摘要', scope)
  await report.getByText(/第 5 条 · 第 7 行/).click()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText('SELECT 42; SELECT COUNT(*) FROM picked;')
  await page.keyboard.press('Control+Enter')
  await report.getByText('成功 2 / 2 条').waitFor()
  await report.getByText('查看 1 行').last().click()
  await scope.locator('td:not(.ordinal)').filter({ hasText: /^1$/ }).waitFor()
  await scope.locator('.cm-content').click()
  await page.keyboard.press('Control+a')
  await page.keyboard.insertText('SELECT name FROM stores WHERE id = 50;')
  await page.keyboard.press('Control+Enter')
  await scope.getByText('城阳分店', { exact: true }).waitFor()
  await click('格式化', scope)
  await scope.locator('.cm-content').getByText('FROM', { exact: true }).waitFor()
  const script = join(dir, 'saved.sql')
  await page.locator('.tab.active .dirty').waitFor()
  await page.keyboard.press('Control+w')
  await click('继续留在标签', modal)
  assert.match(await scope.locator('.cm-content').innerText(), /stores/)
  await app.evaluate(({ dialog, BrowserWindow }) => {
    dialog.showMessageBoxSync = (_win, opts) => {
      globalThis.leavePrompt = opts.message
      return 0
    }
    BrowserWindow.getAllWindows()[0].close()
  })
  const until = Date.now() + 6000
  while (!(await app.evaluate(() => globalThis.leavePrompt)) && Date.now() < until)
    await new Promise((r) => setTimeout(r, 100))
  assert.match(await app.evaluate(() => globalThis.leavePrompt), /尚未保存/)
  await app.evaluate(({ dialog }, script) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: script })
  }, script)
  await page.locator('.tab.active [title="关闭标签"]').click()
  await click('保存并关闭', modal)
  await modal.waitFor({ state: 'hidden' })
  assert.match(await readFile(script, 'utf8'), /stores/)
  assert.equal(await page.locator('.tab .dirty').count(), 0)
  await click('新建连接', page.locator('aside'))
  await click('MySQL', modal)
  await snap('create')
  await click('SQLite', modal)
  await app.evaluate(({ dialog }, db) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: db })
  }, db)
  await click('新建', modal)
  await modal.getByLabel('连接名称').fill('临时测试库')
  await click('测试连接', modal)
  await see('测试成功')
  await click('保存并连接', modal)
  await modal.waitFor({ state: 'hidden' })
  await see('临时测试库')
  assert.equal((await page.evaluate(() => window.pier.profiles())).length, 3)
  await click('工作台')
  await page.locator('[title="切换主题"]').click()
  await snap('home')
  assert.deepEqual(errors, [])
  console.log(
    'Electron UI passed · query, multi-statement scripts, filter, export, full comparison, data/schema sync, import, keyboard, unsaved tab/window, file creation, profile, theme',
  )
} catch (e) {
  if (page) {
    console.log((await page.locator('body').innerText()).slice(-1500))
    if (process.env.PIER_SHOTS)
      await page.screenshot({ scale: 'css', path: join(process.env.PIER_SHOTS, 'failure.png') })
  }
  throw e
} finally {
  await app
    .evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = () => 1
    })
    .catch(() => {})
  await app.close()
}
