import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  AppUpdater,
  compareVersions,
  extractExpectedDigest,
  pickInstallerAsset,
} from '../src/main/updater'
import type { UpdateState } from '../src/shared/api'

test('compareVersions compares semantic versions and prereleases accurately', () => {
  assert.equal(compareVersions('v0.5.0', '0.4.0'), 1)
  assert.equal(compareVersions('0.4.0', 'v0.4.0'), 0)
  assert.equal(compareVersions('0.4.0', '0.4.1'), -1)
  assert.equal(compareVersions('0.5.0', '0.5.0-beta.2'), 1)
  assert.equal(compareVersions('0.5.0-beta.2', '0.5.0-beta.1'), 1)
  assert.equal(compareVersions('0.5.0-rc.1', '0.5.0-beta.9'), 1)
  assert.equal(compareVersions('1.0.0', '0.99.99'), 1)
})

test('pickInstallerAsset chooses matching architecture setup executable', () => {
  const assets = [
    { name: 'QueryPier_0.5.0_windows_x64.zip', browser_download_url: 'https://github.com/a', size: 10 },
    { name: 'QueryPier_0.5.0_x64-setup.exe.blockmap', browser_download_url: 'https://github.com/b', size: 10 },
    { name: 'QueryPier_0.5.0_arm64-setup.exe', browser_download_url: 'https://github.com/c', size: 10 },
    { name: 'QueryPier_0.5.0_x64-setup.exe', browser_download_url: 'https://github.com/d', size: 10 },
    { name: 'QueryPier_0.5.0_mac_arm64.dmg', browser_download_url: 'https://github.com/e', size: 10 },
    { name: 'QueryPier_0.5.0_mac_x64.dmg', browser_download_url: 'https://github.com/f', size: 10 },
    { name: 'QueryPier_0.5.0_mac_arm64.zip', browser_download_url: 'https://github.com/g', size: 10 },
  ]
  assert.equal(pickInstallerAsset(assets, 'x64', 'win32')?.name, 'QueryPier_0.5.0_x64-setup.exe')
  assert.equal(pickInstallerAsset(assets, 'arm64', 'win32')?.name, 'QueryPier_0.5.0_arm64-setup.exe')
  assert.equal(pickInstallerAsset(assets, 'arm64', 'darwin')?.name, 'QueryPier_0.5.0_mac_arm64.dmg')
  assert.equal(pickInstallerAsset(assets, 'x64', 'darwin')?.name, 'QueryPier_0.5.0_mac_x64.dmg')
})

test('extractExpectedDigest parses SHA256SUMS and latest.yml formats', () => {
  const fakeSha256 = 'a'.repeat(64)
  const fromSums = extractExpectedDigest(
    `${fakeSha256}  QueryPier_0.5.0_x64-setup.exe\n`,
    'SHA256SUMS.txt',
    'QueryPier_0.5.0_x64-setup.exe',
  )
  assert.deepEqual(fromSums, { algo: 'sha256', expected: fakeSha256, encoding: 'hex' })

  const yml = [
    'version: 0.5.0',
    'files:',
    '  - url: QueryPier_0.5.0_x64-setup.exe',
    '    sha512: ABCD1234==',
  ].join('\n')
  const fromYml = extractExpectedDigest(yml, 'latest.yml', 'QueryPier_0.5.0_x64-setup.exe')
  assert.deepEqual(fromYml, { algo: 'sha512', expected: 'ABCD1234==', encoding: 'base64' })
})

test('AppUpdater checks, downloads, verifies sha256, caches, and launches silent NSIS update', async (t) => {
  const payload = Buffer.from('MZ-querypier-installer-fixture-'.repeat(2048))
  const sha256 = createHash('sha256').update(payload).digest('hex')
  let digestOverride: string | undefined

  const server = createServer((req, res) => {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    if (req.url === '/releases/latest') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          tag_name: 'v0.5.0',
          name: 'QueryPier v0.5.0',
          body: '- 美化安装与卸载向导\n- 支持应用内自动更新',
          published_at: '2026-12-28T00:00:00Z',
          html_url: `${base}/release-page`,
          assets: [
            {
              name: 'QueryPier_0.5.0_x64-setup.exe',
              browser_download_url: `${base}/download/redirect`,
              size: payload.byteLength,
            },
            {
              name: 'SHA256SUMS.txt',
              browser_download_url: `${base}/download/SHA256SUMS.txt`,
              size: 120,
            },
          ],
        }),
      )
      return
    }
    if (req.url === '/download/redirect') {
      res.writeHead(302, { location: `${base}/download/QueryPier_0.5.0_x64-setup.exe` })
      res.end()
      return
    }
    if (req.url === '/download/QueryPier_0.5.0_x64-setup.exe') {
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': String(payload.byteLength),
      })
      res.end(payload)
      return
    }
    if (req.url === '/download/SHA256SUMS.txt') {
      res.writeHead(200, { 'content-type': 'text/plain' })
      res.end(`${digestOverride ?? sha256}  QueryPier_0.5.0_x64-setup.exe\n`)
      return
    }
    res.writeHead(404)
    res.end()
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const baseUrl = `http://127.0.0.1:${port}`
  const dataDir = mkdtempSync(join(tmpdir(), 'pier-updater-data-'))
  const execDir = mkdtempSync(join(tmpdir(), 'pier-updater-exec-'))
  // Simulate an NSIS-installed build
  writeFileSync(join(execDir, 'Uninstall QueryPier.exe'), 'stub')

  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(dataDir, { recursive: true, force: true })
    rmSync(execDir, { recursive: true, force: true })
  })

  const events: UpdateState[] = []
  let launched: { path: string; args: string[] } | undefined
  const updater = new AppUpdater({
    currentVersion: '0.4.0',
    dataDir,
    execDir,
    platform: 'win32',
    arch: 'x64',
    apiUrl: `${baseUrl}/releases/latest`,
    onState: (s) => events.push(s),
    launch: (path, args) => {
      launched = { path, args }
    },
  })

  const checked = await updater.check()
  assert.equal(checked.status, 'available')
  assert.equal(checked.latestVersion, '0.5.0')
  assert.equal(checked.canAutoInstall, true)
  assert.equal(checked.isInstalledBuild, true)

  const downloaded = await updater.download()
  assert.equal(downloaded.status, 'downloaded')
  assert.equal(downloaded.percent, 100)
  assert.ok(downloaded.downloadedPath && existsSync(downloaded.downloadedPath))
  assert.deepEqual(readFileSync(downloaded.downloadedPath), payload)

  updater.launchInstaller()
  assert.deepEqual(launched, {
    path: downloaded.downloadedPath,
    args: ['/S', '--updated', '--force-run'],
  })

  // Second check reuses verified cached installer
  const rechecked = await updater.check()
  assert.equal(rechecked.status, 'downloaded')
  assert.equal(rechecked.downloadedPath, downloaded.downloadedPath)

  // Portable build launches interactive installer without /S
  const portableExecDir = mkdtempSync(join(tmpdir(), 'pier-updater-portable-'))
  t.after(() => rmSync(portableExecDir, { recursive: true, force: true }))
  const portableUpdater = new AppUpdater({
    currentVersion: '0.4.0',
    dataDir,
    execDir: portableExecDir,
    platform: 'win32',
    arch: 'x64',
    apiUrl: `${baseUrl}/releases/latest`,
  })
  const portableChecked = await portableUpdater.check()
  assert.equal(portableChecked.status, 'downloaded')
  assert.equal(portableChecked.isInstalledBuild, false)
  assert.deepEqual(portableUpdater.getInstallCommand().args, ['--updated'])

  // Checksum mismatch rejects tampered download and cleans up .part file
  rmSync(downloaded.downloadedPath, { force: true })
  digestOverride = '0'.repeat(64)
  await updater.check()
  const bad = await updater.download()
  assert.equal(bad.status, 'error')
  assert.match(bad.error ?? '', /校验失败/)
  assert.equal(existsSync(`${downloaded.downloadedPath}.part`), false)
  assert.ok(events.some((e) => e.status === 'downloading'))
})

test('AppUpdater reports latest when current version is up to date and rejects untrusted hosts', async (t) => {
  const server = createServer((req, res) => {
    if (req.url === '/latest') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          tag_name: 'v0.4.0',
          html_url: 'https://github.com/2aoshui/querypier/releases/tag/v0.4.0',
          assets: [],
        }),
      )
      return
    }
    if (req.url === '/evil') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(
        JSON.stringify({
          tag_name: 'v0.9.0',
          html_url: 'https://evil.example/phish',
          assets: [],
        }),
      )
      return
    }
    res.writeHead(404)
    res.end()
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  const dataDir = mkdtempSync(join(tmpdir(), 'pier-updater-latest-'))
  const execDir = join(dataDir, 'exec')
  mkdirSync(execDir, { recursive: true })
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(dataDir, { recursive: true, force: true })
  })

  const upToDate = new AppUpdater({
    currentVersion: '0.4.0',
    dataDir,
    execDir,
    platform: 'win32',
    arch: 'x64',
    apiUrl: `http://127.0.0.1:${port}/latest`,
  })
  const state = await upToDate.check()
  assert.equal(state.status, 'latest')
  assert.equal(state.latestVersion, '0.4.0')

  const untrusted = new AppUpdater({
    currentVersion: '0.4.0',
    dataDir,
    execDir,
    platform: 'win32',
    arch: 'x64',
    apiUrl: `http://127.0.0.1:${port}/evil`,
  })
  const rejected = await untrusted.check()
  assert.equal(rejected.status, 'error')
  assert.match(rejected.error ?? '', /非受信任/)
})
