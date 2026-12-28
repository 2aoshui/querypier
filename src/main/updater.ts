import { createHash } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import { mkdir, readdir, rename, stat, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { spawn } from 'node:child_process'
import type { UpdateState } from '../shared/api'

const DEFAULT_API_URL = 'https://api.github.com/repos/2aoshui/querypier/releases/latest'
const DEFAULT_RELEASES_URL = 'https://github.com/2aoshui/querypier/releases'
const ALLOWED_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'github-releases.githubusercontent.com',
])

interface ReleaseAsset {
  name: string
  browser_download_url: string
  size: number
}

interface GitHubRelease {
  tag_name?: string
  name?: string
  body?: string
  published_at?: string
  html_url?: string
  assets?: ReleaseAsset[]
}

export interface UpdaterOptions {
  currentVersion: string
  dataDir: string
  execDir: string
  platform?: NodeJS.Platform
  arch?: string
  apiUrl?: string
  onState?: (state: UpdateState) => void
  launch?: (installerPath: string, args: string[]) => void
}

interface ParsedVersion {
  core: [number, number, number]
  pre: (string | number)[]
}

function parseVersion(raw: string): ParsedVersion | undefined {
  const cleaned = raw.trim().replace(/^v/i, '')
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(cleaned)
  if (!match) return undefined
  const core: [number, number, number] = [Number(match[1]), Number(match[2]), Number(match[3])]
  const pre = match[4]
    ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : []
  return { core, pre }
}

export function normalizeVersion(raw: string): string {
  return raw.trim().replace(/^v/i, '')
}

export function compareVersions(a: string, b: string): number {
  const pa = parseVersion(a)
  const pb = parseVersion(b)
  if (!pa || !pb) return normalizeVersion(a).localeCompare(normalizeVersion(b))
  for (let i = 0; i < 3; i++) {
    if (pa.core[i] !== pb.core[i]) return pa.core[i] > pb.core[i] ? 1 : -1
  }
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0
  if (pa.pre.length === 0) return 1
  if (pb.pre.length === 0) return -1
  const len = Math.max(pa.pre.length, pb.pre.length)
  for (let i = 0; i < len; i++) {
    const x = pa.pre[i]
    const y = pb.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    if (typeof x === 'number' && typeof y === 'number') return x > y ? 1 : -1
    if (typeof x === 'number') return -1
    if (typeof y === 'number') return 1
    return x > y ? 1 : -1
  }
  return 0
}

export function pickInstallerAsset(
  assets: ReleaseAsset[],
  arch: string,
  platform: NodeJS.Platform = 'win32',
): ReleaseAsset | undefined {
  const archTokens = arch === 'arm64' ? ['arm64', 'aarch64'] : ['x64', 'amd64', 'win64']
  const hasArch = (name: string) => archTokens.some((token) => name.toLowerCase().includes(token))

  if (platform === 'darwin') {
    const macAssets = assets.filter(
      (a) =>
        typeof a.name === 'string' &&
        typeof a.browser_download_url === 'string' &&
        /\.(dmg|zip)$/i.test(a.name) &&
        !/blockmap|windows|win32/i.test(a.name),
    )
    const dmgs = macAssets.filter((a) => /\.dmg$/i.test(a.name))
    const zips = macAssets.filter((a) => /\.zip$/i.test(a.name) && /mac|darwin|osx/i.test(a.name))
    return (
      dmgs.find((a) => hasArch(a.name)) ??
      dmgs[0] ??
      zips.find((a) => hasArch(a.name)) ??
      zips[0]
    )
  }

  if (platform !== 'win32') return undefined

  const exeAssets = assets.filter(
    (a) =>
      typeof a.name === 'string' &&
      typeof a.browser_download_url === 'string' &&
      /\.exe$/i.test(a.name) &&
      !/uninst|blockmap/i.test(a.name),
  )
  if (exeAssets.length === 0) return undefined
  const isSetup = (name: string) => /setup|installer/i.test(name)
  return (
    exeAssets.find((a) => isSetup(a.name) && hasArch(a.name)) ??
    exeAssets.find((a) => isSetup(a.name)) ??
    exeAssets.find((a) => hasArch(a.name)) ??
    exeAssets[0]
  )
}

function pickChecksumAsset(assets: ReleaseAsset[], installerName: string): ReleaseAsset | undefined {
  const lower = installerName.toLowerCase()
  return assets.find((a) => {
    const n = a.name.toLowerCase()
    return (
      n === `${lower}.sha256` ||
      n === `${lower}.sha512` ||
      n === 'sha256sums.txt' ||
      n === 'checksums.txt' ||
      n === 'latest.yml'
    )
  })
}

export function extractExpectedDigest(
  checksumText: string,
  checksumFileName: string,
  installerName: string,
): { algo: 'sha256' | 'sha512'; expected: string; encoding: 'hex' | 'base64' } | undefined {
  const lowerFile = checksumFileName.toLowerCase()
  const lowerInstaller = installerName.toLowerCase()
  if (lowerFile === 'latest.yml') {
    const blocks = checksumText.split(/\r?\n-\s+url:/i)
    for (const block of blocks) {
      if (block.toLowerCase().includes(lowerInstaller)) {
        const m = /^\s*sha512:\s*([A-Za-z0-9+/=]+)\s*$/m.exec(block)
        if (m) return { algo: 'sha512', expected: m[1], encoding: 'base64' }
      }
    }
    const top = /^\s*sha512:\s*([A-Za-z0-9+/=]+)\s*$/m.exec(checksumText)
    if (top) return { algo: 'sha512', expected: top[1], encoding: 'base64' }
    return undefined
  }
  const lines = checksumText.split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const match = /^([0-9a-fA-F]{64}|[0-9a-fA-F]{128})(?:\s+\*?(.+))?$/.exec(trimmed)
    if (!match) continue
    const hash = match[1].toLowerCase()
    const fileRef = match[2]?.trim().toLowerCase()
    if (!fileRef || fileRef === lowerInstaller || basename(fileRef) === lowerInstaller) {
      return {
        algo: hash.length === 128 ? 'sha512' : 'sha256',
        expected: hash,
        encoding: 'hex',
      }
    }
  }
  return undefined
}

function sanitizeFileName(name: string): string {
  const base = basename(name).replace(/[^A-Za-z0-9._-]/g, '_')
  if (!base || base === '.' || base === '..') throw Error('安装包文件名无效')
  return base
}

function isLocalhost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1'
}

export function detectInstalledBuild(execDir: string, platform: NodeJS.Platform): boolean {
  if (platform !== 'win32') return false
  return (
    existsSync(join(execDir, 'Uninstall QueryPier.exe')) ||
    existsSync(join(execDir, 'resources', 'package-type'))
  )
}

export class AppUpdater {
  private readonly currentVersion: string
  private readonly updatesDir: string
  private readonly platform: NodeJS.Platform
  private readonly arch: string
  private readonly apiUrl: string
  private readonly customOrigin?: string
  private readonly onState?: (state: UpdateState) => void
  private readonly launchFn: (installerPath: string, args: string[]) => void
  private readonly isInstalledBuild: boolean

  private state: UpdateState
  private assetUrl?: string
  private checksumAsset?: ReleaseAsset
  private controller?: AbortController
  private activeCheck?: Promise<UpdateState>
  private activeDownload?: Promise<UpdateState>

  constructor(options: UpdaterOptions) {
    this.currentVersion = normalizeVersion(options.currentVersion)
    this.updatesDir = join(options.dataDir, 'updates')
    this.platform = options.platform ?? process.platform
    this.arch = options.arch ?? process.arch
    this.apiUrl = options.apiUrl ?? process.env.PIER_UPDATE_URL ?? DEFAULT_API_URL
    if (this.apiUrl !== DEFAULT_API_URL) {
      try {
        this.customOrigin = new URL(this.apiUrl).origin
      } catch {
        this.customOrigin = undefined
      }
    }
    this.onState = options.onState
    this.isInstalledBuild = detectInstalledBuild(options.execDir, this.platform)
    this.launchFn =
      options.launch ??
      ((installerPath, args) => {
        const child = spawn(installerPath, args, {
          detached: true,
          stdio: 'ignore',
          windowsHide: false,
        })
        child.unref()
      })
    this.state = {
      status: 'idle',
      currentVersion: this.currentVersion,
      downloadedBytes: 0,
      totalBytes: 0,
      percent: 0,
      bytesPerSecond: 0,
      canAutoInstall: false,
      isInstalledBuild: this.isInstalledBuild,
      releaseUrl: DEFAULT_RELEASES_URL,
    }
  }

  getState(): UpdateState {
    return { ...this.state }
  }

  private emit(patch: Partial<UpdateState>): UpdateState {
    this.state = { ...this.state, ...patch }
    this.onState?.(this.getState())
    return this.getState()
  }

  private assertSafeUrl(raw: string): URL {
    let parsed: URL
    try {
      parsed = new URL(raw)
    } catch {
      throw Error('更新地址无效')
    }
    if (this.customOrigin && parsed.origin === this.customOrigin) {
      if (parsed.protocol === 'https:' || (parsed.protocol === 'http:' && isLocalhost(parsed.hostname))) {
        return parsed
      }
    }
    if (parsed.protocol !== 'https:') throw Error('更新仅支持 HTTPS 协议')
    const host = parsed.hostname.toLowerCase()
    if (
      ALLOWED_HOSTS.has(host) ||
      host.endsWith('.githubusercontent.com') ||
      host.endsWith('.github.com')
    ) {
      return parsed
    }
    throw Error('拒绝访问非受信任的更新源：' + host)
  }

  private async fetchSafe(rawUrl: string, headers: Record<string, string>, signal?: AbortSignal): Promise<Response> {
    let current = this.assertSafeUrl(rawUrl).toString()
    for (let redirects = 0; redirects < 6; redirects++) {
      const response = await fetch(current, {
        headers,
        redirect: 'manual',
        signal,
      })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        if (!location) throw Error('更新重定向缺少目标地址')
        current = this.assertSafeUrl(new URL(location, current).toString()).toString()
        continue
      }
      return response
    }
    throw Error('更新下载重定向次数过多')
  }

  private async verifyFileDigest(
    filePath: string,
    algo: 'sha256' | 'sha512',
    expected: string,
    encoding: 'hex' | 'base64',
  ): Promise<boolean> {
    const hash = createHash(algo)
    const { createReadStream } = await import('node:fs')
    await new Promise<void>((resolve, reject) => {
      const stream = createReadStream(filePath)
      stream.on('data', (chunk) => hash.update(chunk))
      stream.on('end', () => resolve())
      stream.on('error', reject)
    })
    const actual = hash.digest(encoding)
    return encoding === 'hex' ? actual.toLowerCase() === expected.toLowerCase() : actual === expected
  }

  private async fetchExpectedDigest(signal?: AbortSignal) {
    if (!this.checksumAsset || !this.state.assetName) return undefined
    try {
      const res = await this.fetchSafe(
        this.checksumAsset.browser_download_url,
        { 'User-Agent': `QueryPier/${this.currentVersion}` },
        signal,
      )
      if (!res.ok) return undefined
      const text = await res.text()
      return extractExpectedDigest(text, this.checksumAsset.name, this.state.assetName)
    } catch {
      return undefined
    }
  }

  async check(): Promise<UpdateState> {
    if (this.activeDownload) return this.getState()
    if (this.activeCheck) return this.activeCheck
    this.activeCheck = this.runCheck().finally(() => {
      this.activeCheck = undefined
    })
    return this.activeCheck
  }

  private async runCheck(): Promise<UpdateState> {
    this.emit({ status: 'checking', error: undefined })
    try {
      const res = await this.fetchSafe(
        this.apiUrl,
        {
          Accept: 'application/vnd.github+json',
          'User-Agent': `QueryPier/${this.currentVersion}`,
          'X-GitHub-Api-Version': '2022-11-28',
        },
        AbortSignal.timeout(15_000),
      )
      if (res.status === 404) {
        return this.emit({
          status: 'latest',
          latestVersion: this.currentVersion,
          checkedAt: new Date().toISOString(),
          error: undefined,
        })
      }
      if (res.status === 403 || res.status === 429) {
        throw Error('GitHub 请求频率受限，请稍后再试或直接打开发布页下载')
      }
      if (!res.ok) throw Error(`检查更新失败（HTTP ${res.status}）`)

      const release = (await res.json()) as GitHubRelease
      const latestRaw = release.tag_name || release.name || ''
      const latestVersion = normalizeVersion(latestRaw)
      if (!latestVersion) throw Error('未能识别远端版本号')

      const checkedAt = new Date().toISOString()
      const releaseUrl = release.html_url
        ? this.assertSafeUrl(release.html_url).toString()
        : DEFAULT_RELEASES_URL
      const releaseName = release.name?.trim() || `QueryPier v${latestVersion}`
      const releaseNotes = (release.body ?? '').trim()
      const publishedAt = release.published_at

      if (compareVersions(latestVersion, this.currentVersion) <= 0) {
        this.assetUrl = undefined
        this.checksumAsset = undefined
        return this.emit({
          status: 'latest',
          latestVersion,
          releaseName,
          releaseNotes,
          publishedAt,
          releaseUrl,
          assetName: undefined,
          assetSize: undefined,
          downloadedBytes: 0,
          totalBytes: 0,
          percent: 0,
          bytesPerSecond: 0,
          downloadedPath: undefined,
          canAutoInstall: false,
          checkedAt,
          error: undefined,
        })
      }

      const assets = Array.isArray(release.assets) ? release.assets : []
      const installer = pickInstallerAsset(assets, this.arch, this.platform)
      this.assetUrl = installer?.browser_download_url
        ? this.assertSafeUrl(installer.browser_download_url).toString()
        : undefined
      this.checksumAsset = installer ? pickChecksumAsset(assets, installer.name) : undefined

      let downloadedPath: string | undefined
      if (installer) {
        const safeName = sanitizeFileName(installer.name)
        const candidate = join(this.updatesDir, safeName)
        if (existsSync(candidate)) {
          try {
            const info = await stat(candidate)
            if (installer.size <= 0 || info.size === installer.size) {
              const digest = await this.fetchExpectedDigest(AbortSignal.timeout(10_000))
              if (!digest || (await this.verifyFileDigest(candidate, digest.algo, digest.expected, digest.encoding))) {
                downloadedPath = candidate
              }
            }
          } catch {
            downloadedPath = undefined
          }
        }
      }

      const canAutoInstall = Boolean(installer && (this.platform === 'win32' || this.platform === 'darwin'))
      return this.emit({
        status: downloadedPath ? 'downloaded' : 'available',
        latestVersion,
        releaseName,
        releaseNotes,
        publishedAt,
        releaseUrl,
        assetName: installer ? sanitizeFileName(installer.name) : undefined,
        assetSize: installer?.size,
        downloadedBytes: downloadedPath ? (installer?.size ?? 0) : 0,
        totalBytes: installer?.size ?? 0,
        percent: downloadedPath ? 100 : 0,
        bytesPerSecond: 0,
        downloadedPath,
        canAutoInstall,
        checkedAt,
        error: undefined,
      })
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      return this.emit({
        status: 'error',
        checkedAt: new Date().toISOString(),
        error: /abort|timeout/i.test(msg) ? '检查更新超时，请检查网络连接后重试' : msg,
      })
    }
  }

  async download(): Promise<UpdateState> {
    if (this.activeDownload) return this.activeDownload
    if (this.state.status === 'downloaded' && this.state.downloadedPath && existsSync(this.state.downloadedPath)) {
      return this.getState()
    }
    if (!this.assetUrl || !this.state.assetName) {
      throw Error('当前版本未提供可自动下载的 Windows 安装包，请前往发布页手动下载')
    }
    this.activeDownload = this.runDownload().finally(() => {
      this.activeDownload = undefined
      this.controller = undefined
    })
    return this.activeDownload
  }

  private async runDownload(): Promise<UpdateState> {
    const assetName = sanitizeFileName(this.state.assetName!)
    const targetPath = join(this.updatesDir, assetName)
    const partPath = `${targetPath}.part`
    const controller = new AbortController()
    this.controller = controller

    await mkdir(this.updatesDir, { recursive: true })
    await this.cleanupOldDownloads(assetName)

    const initialTotal = this.state.assetSize ?? 0
    this.emit({
      status: 'downloading',
      downloadedBytes: 0,
      totalBytes: initialTotal,
      percent: 0,
      bytesPerSecond: 0,
      downloadedPath: undefined,
      error: undefined,
    })

    let writer: ReturnType<typeof createWriteStream> | undefined
    try {
      const res = await this.fetchSafe(
        this.assetUrl!,
        {
          Accept: 'application/octet-stream',
          'User-Agent': `QueryPier/${this.currentVersion}`,
        },
        controller.signal,
      )
      if (!res.ok || !res.body) throw Error(`下载安装包失败（HTTP ${res.status}）`)

      const headerLen = Number(res.headers.get('content-length') || 0)
      const totalBytes = headerLen > 0 ? headerLen : initialTotal
      const sha256 = createHash('sha256')
      const sha512 = createHash('sha512')

      writer = createWriteStream(partPath)
      const reader = res.body.getReader()
      let downloadedBytes = 0
      let lastEmitAt = Date.now()
      let lastBytes = 0
      let speed = 0

      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value || value.byteLength === 0) continue
        sha256.update(value)
        sha512.update(value)
        downloadedBytes += value.byteLength
        if (!writer.write(value)) {
          await new Promise<void>((resolve, reject) => {
            writer!.once('drain', resolve)
            writer!.once('error', reject)
          })
        }
        const now = Date.now()
        const elapsed = now - lastEmitAt
        if (elapsed >= 120) {
          const instant = ((downloadedBytes - lastBytes) * 1000) / elapsed
          speed = speed === 0 ? instant : speed * 0.65 + instant * 0.35
          lastEmitAt = now
          lastBytes = downloadedBytes
          const percent = totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 0
          this.emit({
            status: 'downloading',
            downloadedBytes,
            totalBytes,
            percent,
            bytesPerSecond: Math.round(speed),
          })
        }
      }

      await new Promise<void>((resolve, reject) => {
        writer!.end((err?: Error | null) => (err ? reject(err) : resolve()))
      })
      writer = undefined

      if (totalBytes > 0 && downloadedBytes !== totalBytes) {
        throw Error('安装包下载不完整，请重试')
      }

      const expected = await this.fetchExpectedDigest(controller.signal)
      if (expected) {
        const actual =
          expected.algo === 'sha512' ? sha512.digest(expected.encoding) : sha256.digest(expected.encoding)
        const ok =
          expected.encoding === 'hex'
            ? actual.toLowerCase() === expected.expected.toLowerCase()
            : actual === expected.expected
        if (!ok) throw Error('安装包完整性校验失败，已自动清理，请重试')
      }

      await rename(partPath, targetPath)
      return this.emit({
        status: 'downloaded',
        downloadedBytes,
        totalBytes: totalBytes || downloadedBytes,
        percent: 100,
        bytesPerSecond: 0,
        downloadedPath: targetPath,
        error: undefined,
      })
    } catch (e) {
      if (writer) {
        writer.destroy()
      }
      await unlink(partPath).catch(() => {})
      if (controller.signal.aborted) {
        return this.emit({
          status: 'available',
          downloadedBytes: 0,
          percent: 0,
          bytesPerSecond: 0,
          error: undefined,
        })
      }
      const msg = e instanceof Error ? e.message : String(e)
      return this.emit({
        status: 'error',
        bytesPerSecond: 0,
        error: msg,
      })
    }
  }

  cancel(): UpdateState {
    if (this.controller) {
      this.controller.abort()
    }
    return this.getState()
  }

  private async cleanupOldDownloads(keepName: string) {
    try {
      const files = await readdir(this.updatesDir)
      for (const file of files) {
        if (file !== keepName && file !== `${keepName}.part`) {
          await unlink(join(this.updatesDir, file)).catch(() => {})
        }
      }
    } catch {
      // Ignore cleanup errors on first run.
    }
  }

  getInstallCommand(): { path: string; args: string[] } {
    const filePath = this.state.downloadedPath
    if (!filePath || !existsSync(filePath)) throw Error('未找到已下载的安装包，请重新下载')
    if (this.platform === 'darwin') {
      return { path: 'open', args: [filePath] }
    }
    if (this.platform !== 'win32') throw Error('当前平台暂不支持自动安装，请手动打开发布页更新')
    // Installed NSIS builds upgrade silently in place and auto-relaunch via --force-run;
    // portable builds open the interactive setup wizard so the user can choose an install path.
    const args = this.isInstalledBuild ? ['/S', '--updated', '--force-run'] : ['--updated']
    return { path: filePath, args }
  }

  markInstalling(): UpdateState {
    return this.emit({ status: 'installing', error: undefined })
  }

  restoreDownloaded(): UpdateState {
    if (this.state.downloadedPath && existsSync(this.state.downloadedPath)) {
      return this.emit({ status: 'downloaded', error: undefined })
    }
    return this.getState()
  }

  launchInstaller(): void {
    const cmd = this.getInstallCommand()
    this.launchFn(cmd.path, cmd.args)
  }

  getReleasePageUrl(): string {
    return this.assertSafeUrl(this.state.releaseUrl || DEFAULT_RELEASES_URL).toString()
  }
}
