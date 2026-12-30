import { _electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
const dir = await mkdtemp(join(tmpdir(), 'pier-workspace-'))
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
const group = (x) => tree.locator('.group').filter({ hasText: x })
const nav = page.locator('nav')
const tabs = nav.locator('.tab:not(.home-tab)')
try {
  assert.equal(resolve(await app.evaluate(({ app }) => app.getPath('userData'))), resolve(dir))
  page.setDefaultTimeout(9000)
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0]
    w.webContents.setBackgroundThrottling(false)
    w.setSize(1420, 880)
  })
  await body.getByText('SP-2608128', { exact: true }).waitFor()
  const demo = tree.locator('.profile .link').filter({ hasText: '零售示例库' })
  const replica = tree.locator('.profile .link').filter({ hasText: '同步目标库' })
  await replica.dragTo(demo, { targetPosition: { x: 40, y: 4 }, force: true })
  await tree.locator('.profile').first().getByText('同步目标库').waitFor()
  await replica.dragTo(demo, { targetPosition: { x: 40, y: 28 }, force: true })
  await tree.locator('.profile').first().getByText('零售示例库').waitFor()
  console.log('Validated dragging a connection before and after an expanded connection')
  await context(group('本地示例'), '新建子分组')
  await label(modal, '分组名称').fill('临时')
  await click(modal, '保存')
  await context(group('临时'), '重命名分组')
  await label(modal, '分组名称').fill('数据分析')
  await click(modal, '保存')
  await group('数据分析').waitFor()
  await context(tree.getByText('同步目标库', { exact: true }), '移动到分组')
  await label(modal, '目标分组').fill('本地示例/数据分析')
  await click(modal, '确认移动')
  await modal.waitFor({ state: 'hidden' })
  assert.equal(
    await page.evaluate(
      async () => (await window.pier.profiles()).find((p) => p.id === 'pier-replica').group,
    ),
    '本地示例/数据分析',
  )
  await context(group('数据分析'), '删除分组')
  await click(modal, '确认删除')
  await group('未分组').waitFor()
  assert.equal(
    await page.evaluate(
      async () => (await window.pier.profiles()).find((p) => p.id === 'pier-replica').group,
    ),
    '未分组',
  )
  console.log('Validated nested group create, rename, move, delete and profile preservation')
  await click(body, '浏览表')
  await body.getByText('SP-2608109', { exact: true }).waitFor()
  await click(body, '筛选')
  await label(body, '条件字段 1').selectOption('status')
  await label(body, '条件值 1').fill('已完成')
  await click(body, '添加条件')
  await label(body, '条件字段 2').selectOption('amount')
  await label(body, '运算符 2').selectOption('gte')
  await label(body, '条件值 2').fill('300')
  await click(body, '应用')
  await body.getByText('2 条条件', { exact: false }).waitFor()
  const result = await body
    .locator('tbody tr')
    .evaluateAll((rows) => rows.map((row) => [...row.cells].map((c) => c.innerText)))
  assert.ok(result.length > 2 && result.every((row) => row[7] === '已完成' && Number(row[6]) >= 300))
  await page.locator('.toast').evaluateAll((items) => items.forEach((el) => el.click()))
  await snap('filter')
  await click(body, '列')
  await body.locator('.visible-cols').getByText('channel', { exact: true }).click()
  assert.equal(await body.locator('thead th').count(), 8)
  await click(body, '排序')
  await label(body, '排序字段').selectOption('amount')
  await label(body, '排序方式').selectOption('desc')
  await click(body, '应用排序')
  await body.locator('.lucide-arrow-down').waitFor()
  await click(body, '结构')
  await click(body, '新增字段')
  await label(modal, '字段名').fill('notes')
  await click(modal, '预览 SQL')
  await modal.getByText(/ADD COLUMN/).waitFor()
  await click(modal, '确认执行')
  await body.getByText('notes', { exact: true }).waitFor()
  await act(body.locator('.design-actions button').nth(1))
  await click(body, '新增索引')
  await label(modal, '索引名').fill('ix_orders')
  await label(modal, '添加索引字段').selectOption('city')
  await label(modal, '添加索引字段').selectOption('created_at')
  await snap('design')
  await click(modal, '预览 SQL')
  await modal.locator('pre').waitFor()
  await click(modal, '确认执行')
  await button(body, '编辑索引 ix_orders').waitFor()
  assert.deepEqual(
    await page.evaluate(async () => (await window.pier.details('pier-demo', 'orders')).indexes[0].columns),
    ['city', 'created_at'],
  )
  console.log('Validated filter group, columns, sort, alter table and compound index')
  await click(body, 'SQL 查询')
  await body.locator('.cm-line').first().waitFor()
  const before = await body.locator('.cm-content').innerText()
  await label(body, '当前连接').selectOption('pier-replica')
  await page.waitForFunction(
    () =>
      document.querySelector('.page:not([hidden]) .sql-context select')?.value === 'pier-replica' ||
      [...document.querySelectorAll('.sql-context select')].some(
        (e) => e.offsetWidth && e.value === 'pier-replica',
      ),
  )
  assert.equal(await body.locator('.cm-content').innerText(), before)
  await click(body, '解释')
  await body.locator('td').first().waitFor()
  await click(body, '新建查询')
  await click(body, '片段')
  await click(body, '数据库版本')
  await body.locator('.cm-line').filter({ hasText: 'sqlite_version' }).waitFor()
  await page.keyboard.press('Control+Enter')
  await body.locator('td').first().waitFor()
  console.log('Validated SQL editor target switch, EXPLAIN, snippets and execution')
  for (let i = 0; i < 14; i++) await click(body, '新建查询')
  await page.waitForFunction(() => document.querySelector('nav').scrollLeft > 20)
  await act(page.getByTitle('向左滚动标签'))
  await page.waitForFunction(
    () =>
      document.querySelector('nav').scrollLeft + document.querySelector('nav').clientWidth <
      document.querySelector('nav').scrollWidth - 8,
  )
  await nav.evaluate((el) => el.dispatchEvent(new WheelEvent('wheel', { deltaY: -5000, cancelable: true })))
  await page.waitForFunction(() => document.querySelector('nav').scrollLeft === 0)
  await act(page.getByTitle('向右滚动标签'))
  await page.waitForFunction(() => document.querySelector('nav').scrollLeft > 5)
  await act(page.getByTitle('多行显示标签'))
  await page.waitForFunction(() => document.querySelector('nav').clientHeight > 50)
  assert.equal(await page.evaluate(() => localStorage.tabLayout), 'wrap')
  await act(page.getByTitle('查看全部标签'))
  await page.getByPlaceholder('查找标签或连接').fill('订单查询')
  await page.getByPlaceholder('查找标签或连接').press('Enter')
  await button(body, '浏览表').waitFor()
  await page.keyboard.press('Control+Tab')
  await body.getByRole('button', { name: '结构', exact: true }).waitFor()
  await page.keyboard.press('Control+Shift+Tab')
  await button(body, '浏览表').waitFor()
  await tabs.first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: '关闭右侧标签' }).waitFor()
  await snap('tabs')
  await act(page.getByRole('menuitem', { name: '关闭右侧标签' }))
  await click(modal, '取消')
  assert.equal(await tabs.count(), 18)
  await context(tabs.first(), '关闭其他标签')
  await click(modal, '放弃更改并关闭')
  assert.equal(await tabs.count(), 1)
  await context(tabs.first(), '单行显示标签')
  assert.equal(await page.evaluate(() => localStorage.tabLayout), 'single')
  await page.evaluate(async () => {
    for (let n = 0; n < 32; n++)
      await window.pier.query('pier-demo', 'CREATE TABLE sample_item_' + n + ' (id INTEGER PRIMARY KEY)')
    document.querySelector('.tree .connection [title="刷新对象"]').click()
  })
  await label(page, '搜索连接或对象').fill('sample_item_')
  await tree.getByText('sample_item_31', { exact: true }).waitFor()
  await tree.evaluate((el) => (el.scrollTop = el.scrollHeight))
  const offsets = await tree.evaluate((el) =>
    ['.group-entry', '.profile'].map((c) =>
      Math.round(el.querySelector(c).getBoundingClientRect().top - el.getBoundingClientRect().top),
    ),
  )
  assert.deepEqual(offsets, [0, 33])
  assert.deepEqual(errors, [])
  console.log('Validated 18 tabs, wheel, overflow, wrapping, search and close safety')
} catch (e) {
  await snap('workspace-failure')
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
