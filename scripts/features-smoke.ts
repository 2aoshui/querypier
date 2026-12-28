import { test } from 'node:test'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { join, resolve } from 'node:path'
import { _electron, type Page, type Locator } from 'playwright-core'
import { fixture } from '../tests/ssh-fixture'
import { keyFixture } from '../tests/redis-fixture'
import type {} from '../src/shared/api'

test('Electron · 表编辑、跳板、Redis 和索引浏览', { timeout: 210000 }, async (t) => {
  const { profile, options, databases, forwards, fingerprint, dropConnections } = await fixture(t)
  const { server, values, expires } = keyFixture()
  const es = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/') return res.end('{"cluster_name":"local-test"}')
    if (req.url?.startsWith('/_cat/indices')) return res.end('[{"index":"shop-orders"}]')
    if (req.url === '/shop-orders/_search') return res.end('{"hits":{"hits":[]}}')
    if (req.url === '/shop-orders')
      return res.end(
        JSON.stringify({
          'shop-orders': {
            mappings: {
              properties: {
                customer: { type: 'text', fields: { keyword: { type: 'keyword' } } },
                amount: { type: 'double' },
                created_at: { type: 'date' },
              },
            },
            settings: { index: { number_of_shards: '3' } },
            aliases: { orders: {} },
          },
        }),
      )
    res.writeHead(404)
    res.end('{}')
  })
  for (const [port, service] of [
    [6379, server],
    [9200, es],
  ] as const) {
    service.listen(0, '127.0.0.1')
    await once(service, 'listening')
    t.after(() => {
      service.close()
    })
    const address = service.address()
    assert(address && typeof address === 'object')
    databases.set(port, address.port)
  }
  const executablePath = process.env.PIER_EXE
  const electron = await _electron.launch({
    executablePath,
    args: [
      ...(executablePath ? [] : ['.']),
      '--smoke',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--user-data-dir=' + options.dataDir,
    ],
  })
  const page = await electron.firstWindow()
  const errors: Error[] = []
  page.on('pageerror', (e) => errors.push(e))
  page.setDefaultTimeout(12000)
  const button = (area: Page | Locator, name: string) => area.getByRole('button', { name, exact: true })
  const click = (area: Page | Locator, name: string) => button(area, name).click()
  const modal = page.getByRole('dialog')
  const side = page.locator('aside')
  const current = page.locator('.page:visible')
  const snap = async (name: string) => {
    if (process.env.PIER_SHOTS)
      await page.screenshot({ scale: 'css', path: join(process.env.PIER_SHOTS, name + '.png') })
  }
  try {
    assert.equal(
      resolve(await electron.evaluate(({ app }) => app.getPath('userData'))),
      resolve(options.dataDir),
    )
    await electron.evaluate(({ BrowserWindow, dialog }, pin) => {
      const w = BrowserWindow.getAllWindows()[0]
      w.webContents.setBackgroundThrottling(false)
      w.setSize(1340, 840)
      dialog.showMessageBox = async (...args: unknown[]) => {
        const opts = args.at(-1) as Electron.MessageBoxOptions
        if (!opts.detail?.includes(pin)) throw Error('Unexpected SSH host')
        return { response: 1, checkboxChecked: false }
      }
    }, fingerprint)
    await current.getByText('SP-2608128').waitFor()
    await click(current, '浏览表')
    await current.getByText('SP-2608001', { exact: true }).waitFor()
    await current.locator('[title=下一页]').click()
    await current.getByText('第 2 页').waitFor()
    await current.getByLabel('筛选整张表').fill('SP-2608128')
    await current.getByLabel('筛选整张表').press('Enter')
    const customer = current
      .getByRole('row')
      .filter({ hasText: 'SP-2608128' })
      .getByText('林知远', { exact: true })
    await customer.waitFor()
    await customer.dblclick()
    await modal.getByLabel('customer', { exact: true }).fill('临时客户')
    await click(modal, '预览更改')
    await click(modal, '取消')
    await customer.waitFor()
    await current.locator('[title=清除筛选]').click()
    await click(current, '结构')
    await current.getByText('主键顺序').waitFor()
    await click(current, '数据')
    await current.locator('th').filter({ hasText: 'created_at' }).click()
    await current.locator('th .lucide-arrow-up').waitFor()
    await current.locator('th').filter({ hasText: 'created_at' }).click()
    await current.locator('th .lucide-arrow-down').waitFor()
    await current.getByText('SP-2608128').click()
    await snap('table')
    await click(current, '编辑')
    await modal.getByLabel('status', { exact: true }).fill('配送中')
    await snap('editor')
    await click(modal, '预览更改')
    await snap('changes')
    await click(modal, '确认写入')
    await modal.waitFor({ state: 'hidden' })
    assert.equal(
      await page.evaluate(
        async () =>
          (await window.pier.query('pier-demo', 'SELECT status FROM orders WHERE id=128')).rows[0][0],
      ),
      '配送中',
    )
    await click(side, 'stores')
    await current.getByText('西湖店').waitFor()
    await click(current, '新增记录')
    await modal.getByLabel('city', { exact: true }).fill('青岛')
    await modal.getByLabel('name', { exact: true }).fill('海岸店')
    await click(modal, '预览更改')
    await click(modal, '确认写入')
    await current.getByText('海岸店').dblclick()
    await modal.getByLabel('name', { exact: true }).fill('过期写入')
    await page.evaluate(() =>
      window.pier.query('pier-demo', "UPDATE stores SET name='新海岸店' WHERE name='海岸店'"),
    )
    await click(modal, '预览更改')
    await click(modal, '确认写入')
    await modal.getByText(/记录已修改/).waitFor()
    await click(modal, '取消')
    await click(current, '刷新')
    await current.getByText('新海岸店').click()
    await click(current, '删除')
    await click(modal, '确认删除')
    await modal.waitFor({ state: 'hidden' })
    await current.getByRole('cell', { name: '新海岸店' }).waitFor({ state: 'hidden' })
    console.log('Table CRUD, search, paging, sorting, structure, cancel and conflict tests passed')
    await click(side, '新建连接')
    await modal.getByLabel('连接名称').fill('测试跳板')
    await modal.getByLabel('主机', { exact: true }).fill(profile.host)
    await modal.getByLabel('端口', { exact: true }).fill(String(profile.port))
    await modal.getByLabel('用户名').fill(profile.user)
    await click(modal, '仅保存')
    await modal.waitFor({ state: 'hidden' })
    const gateway = await page.evaluate(
      async () => (await window.pier.profiles()).find((p) => p.name === '测试跳板')!.id,
    )
    for (const engine of ['Redis', 'Elasticsearch']) {
      await click(side, '新建连接')
      await click(modal, engine)
      await modal.getByLabel('连接名称').fill(engine + ' 测试')
      await modal.getByLabel('主机', { exact: true }).fill('db.invalid')
      if (engine === 'Elasticsearch') await modal.getByLabel('启用 TLS').uncheck()
      await modal.getByLabel('SSH 跳板', { exact: true }).selectOption(gateway)
      await modal.locator('input[type=password]').last().fill(profile.password!)
      await click(modal, '测试连接')
      await modal.getByText(/测试成功/).waitFor()
      await click(modal, '保存并连接')
      await modal.waitFor({ state: 'hidden' })
      if (engine === 'Redis') {
        await click(side, 'cart:2048')
        await click(current, '键管理')
        await modal.getByText(/读取时 TTL/).waitFor()
        await modal.getByLabel('字符串值').fill('{"items": 4}')
        await modal.getByLabel('有效期').selectOption('seconds')
        await modal.getByLabel('过期秒数').fill('300')
        await snap('redis')
        await click(modal, '预览更改')
        await click(modal, '确认写入')
        await modal.waitFor({ state: 'hidden' })
        assert.equal(values.get('cart:2048'), '{"items": 4}')
        assert(expires.has('cart:2048'))
      } else {
        await click(side, 'shop-orders')
        await click(current, '索引详情')
        await modal.getByText('customer.keyword').waitFor()
        await snap('index')
        await click(modal, '设置')
        await modal.getByText(/number_of_shards/).waitFor()
        await modal.locator('[aria-label=关闭]').click()
      }
    }
    await current.locator('.cm-content').click()
    await page.keyboard.press('Control+a')
    await page.keyboard.insertText('GET /unsaved-draft')
    await page.locator('.tab.active .dirty').waitFor()
    dropConnections()
    await current.getByText(/草稿仍可编辑/).waitFor()
    await current
      .locator('.cm-content')
      .getByText(/unsaved-draft/)
      .waitFor()
    assert(await current.locator('.run').isDisabled())
    await page.locator('.tab.active [title="关闭标签"]').click()
    await click(modal, '放弃更改')
    await modal.waitFor({ state: 'hidden' })
    assert(forwards.includes('db.invalid:6379') && forwards.includes('db.invalid:9200'))
    assert.deepEqual(errors, [])
    console.log('SSH connections, Redis editor + TTL and Elasticsearch index browser passed')
  } catch (e) {
    console.error((await page.locator('body').innerText()).slice(-1050), errors)
    await snap('features-failure')
    throw e
  } finally {
    await electron
      .evaluate(({ dialog }) => {
        dialog.showMessageBoxSync = () => 1
      })
      .catch(() => {})
    await electron.close()
  }
})
