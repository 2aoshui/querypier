import { _electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
const dir = await mkdtemp(join(tmpdir(), 'pier-desktop-'))
const executablePath = process.env.PIER_EXE
const app = await _electron.launch({
  executablePath,
  args: [...(executablePath ? [] : ['.']), '--smoke', '--user-data-dir=' + dir],
})
const page = await app.firstWindow()
const errors = []
page.on('pageerror', (e) => errors.push(e))
const snap = async (name) => {
  if (process.env.PIER_SHOTS)
    await page.screenshot({ scale: 'css', path: join(process.env.PIER_SHOTS, name + '.png') })
}
const modal = page.getByRole('dialog')
const body = page.locator('.page:visible .page-body')
const label = (el, x) => el.getByLabel(x, { exact: true })
const act = async (locator) => {
  await locator.waitFor()
  assert.equal(await locator.isEnabled(), true, await locator.innerText())
  await locator.evaluate((el) => el.click())
}
const button = (el, name) => el.getByRole('button', { name, exact: true })
const click = (el, name) => act(button(el, name))
const context = async (el, name) => {
  await el.dispatchEvent('contextmenu', { clientX: 210, clientY: 175, button: 2 })
  await act(page.getByRole('menuitem', { name, exact: true }))
}
const tree = page.locator('.tree')

try {
  assert.equal(resolve(await app.evaluate(({ app }) => app.getPath('userData'))), resolve(dir))
  page.setDefaultTimeout(16000)
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.webContents.setBackgroundThrottling(false)
    w.setSize(1420, 880)
  })
  await body.getByText('SP-2608128', { exact: true }).waitFor()
  const table = (name) => tree.getByTitle(name, { exact: true })
  const right = page.locator('.page:visible .inspector')
  await table('orders').dblclick()
  await body.locator('.cm-content').getByText('LIMIT 20;', { exact: false }).waitFor()
  assert.match(await body.locator('.cm-content').innerText(), /ORDER BY `id` DESC/)
  await body.getByText('SP-2608109', { exact: true }).waitFor()
  assert.equal(await body.locator('tbody tr').count(), 20)
  await context(table('orders'), '打开表')
  await body.locator('.table-data tbody tr').first().waitFor()
  assert.equal(await body.locator('.table-data tbody tr').count(), 20)
  await table('orders').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '清空表' }).waitFor()
  assert.equal(await page.getByRole('menuitem', { name: '新建连接' }).count(), 0)
  await snap('object-menu')
  await act(page.getByRole('menuitem', { name: '编辑索引' }))
  await button(body, '新增索引').waitFor()
  await click(right, '索引')
  await click(right, '新增索引')
  await label(modal, '索引名').fill('ix_orders_city')
  await label(modal, '添加索引字段').selectOption('city')
  await click(modal, '预览 SQL')
  await click(modal, '确认执行')
  await button(body, '编辑索引 ix_orders_city').waitFor()
  await button(right, '编辑索引 ix_orders_city').waitFor()
  await snap('index-actions')
  await click(right, '编辑索引 ix_orders_city')
  assert.equal(await label(modal, '索引名').inputValue(), 'ix_orders_city')
  await click(modal, '关闭')
  await context(table('orders'), '导出表结构 SQL')
  const saveTarget = (path) =>
    app.evaluate(({ dialog }, path) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: path })
    }, path)
  await saveTarget(join(dir, 'orders.sql'))
  await click(modal, '选择保存位置')
  await modal.waitFor({ state: 'hidden' })
  assert.match(await readFile(join(dir, 'orders.sql'), 'utf8'), /ix_orders_city/)
  await context(table('orders'), '导出表数据 CSV / JSON')
  await label(modal, '文件格式').selectOption('json')
  await saveTarget(join(dir, 'orders.json'))
  await click(modal, '选择保存位置')
  await modal.waitFor({ state: 'hidden' })
  assert.equal(JSON.parse(await readFile(join(dir, 'orders.json'), 'utf8')).length, 128)
  await context(table('orders'), '新建表')
  await label(modal, '新表名称').fill('items')
  await click(modal, '添加字段')
  await label(modal, '字段名 2').fill('description')
  await snap('new-table')
  await click(modal, '预览 SQL')
  await click(modal, '确认建表')
  await table('items').waitFor()
  await body.getByText('description', { exact: true }).waitFor()
  await page.evaluate(() => window.pier.query('pier-demo', "INSERT INTO items(description) VALUES('test')"))
  await context(table('items'), '清空表')
  await click(modal, '预览 SQL')
  await label(modal, '确认库名和表名').fill('items')
  assert.equal(await button(modal, '确认清空').isEnabled(), false)
  await label(modal, '确认库名和表名').fill('main.items')
  await snap('clear-table')
  await click(modal, '确认清空')
  await modal.waitFor({ state: 'hidden' })
  assert.deepEqual(
    await page.evaluate(async () => (await window.pier.query('pier-demo', 'SELECT * FROM items')).rows),
    [],
  )
  await table('city_sales').dispatchEvent('contextmenu', { button: 2 })
  await page.getByRole('menuitem', { name: '打开视图' }).waitFor()
  assert.equal(await page.getByRole('menuitem', { name: '清空表' }).count(), 0)
  await page.keyboard.press('Escape')
  await tree
    .locator('.object')
    .filter({ hasText: 'orders' })
    .getByTitle('查看字段')
    .evaluate((el) => el.click())
  await context(tree.locator('.column').filter({ hasText: 'order_no' }), '定位到字段')
  await body.locator('tr.located').getByText('order_no', { exact: true }).waitFor()
  console.log(
    'Validated double-click, default DESC 20, table/field/view menus, indexes, full exports, create and clear',
  )
  const drag = async (name, delta) => {
    const handle = page.getByRole('separator', { name })
    const box = await handle.boundingBox()
    const old = Number(await handle.getAttribute('aria-valuenow'))
    const x = box.x + box.width / 2,
      y = box.y + 112
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + delta, y, { steps: 5 })
    await page.mouse.up()
    assert.equal(Number(await handle.getAttribute('aria-valuenow')), old + Math.abs(delta))
  }
  await drag('左侧栏宽度', 60)
  await drag('右侧栏宽度', -45)
  await click(page, '设置')
  assert.equal(await modal.locator('.themes button').count(), 9)
  const oceanBtn = modal.locator('.themes button[data-theme-id="ocean"]')
  assert.ok((await oceanBtn.textContent())?.includes('夜幕蓝灰'))
  await oceanBtn.click()
  assert.equal(await oceanBtn.getAttribute('aria-pressed'), 'true')
  await snap('settings')
  await modal.locator('.themes button[data-theme-id="sand"]').click()
  await click(modal, '完成')
  await snap('theme-sand')
  await page.keyboard.press('Control+,')
  const pineBtn = modal.locator('.themes button[data-theme-id="pine"]')
  assert.ok((await pineBtn.textContent())?.includes('森林护眼'))
  await pineBtn.click()
  assert.equal(await pineBtn.getAttribute('aria-pressed'), 'true')
  await click(modal, '多行显示')
  await click(modal, '完成')
  for (let i = 0; i < 9; i++) await page.keyboard.press('Control+t')
  await page.locator('.tab-extra .tab').first().waitFor()
  assert.ok((await page.locator('.tab-extra .tab').first().boundingBox()).x < 3)
  await snap('theme-pine')
  await page.reload()
  await body.locator('td').first().waitFor()
  assert.equal(await page.locator('.app').getAttribute('data-theme'), 'pine')
  assert.equal(
    await page.getByRole('separator', { name: '左侧栏宽度' }).getAttribute('aria-valuenow'),
    await page.evaluate(() => localStorage.leftWidth),
  )
  assert.deepEqual(errors, [])
  console.log(
    'Validated both panel widths, six theme controls, settings shortcut and full-width wrap, persisted after reload',
  )
} catch (e) {
  await snap('desktop-failure')
  console.log((await page.locator('body').innerText()).slice(-600), errors)
  throw e
} finally {
  await app
    .evaluate(({ dialog }) => {
      dialog.showMessageBoxSync = () => 1
    })
    .catch(() => {})
  await app.close()
}
