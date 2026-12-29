import { readFile, stat } from 'node:fs/promises'
import { isIP } from 'node:net'
import type { Profile, SslMode } from '../shared/types'

export const sslModes: readonly SslMode[] = ['disabled', 'preferred', 'required', 'verify_ca', 'verify_identity']

export interface SslMaterials {
  ca?: Buffer
  cert?: Buffer
  key?: Buffer
}

export function resolveSslMode(profile: Pick<Profile, 'kind' | 'tls' | 'sslMode'>): SslMode {
  if (profile.sslMode && sslModes.includes(profile.sslMode)) {
    if (profile.kind !== 'mysql' && profile.sslMode === 'preferred') return 'required'
    return profile.sslMode
  }
  if (profile.tls) return 'verify_identity'
  return profile.kind === 'mysql' ? 'preferred' : 'disabled'
}

async function readPem(path: string | undefined, label: string): Promise<Buffer | undefined> {
  if (!path) return undefined
  let info
  try {
    info = await stat(path)
  } catch {
    throw new Error(`找不到${label}文件：${path}`)
  }
  if (!info.isFile() || info.size > 1024 * 1024) {
    throw new Error(`${label}必须是小于 1 MiB 的有效文件`)
  }
  return readFile(path)
}

export async function loadSslMaterials(
  profile: Pick<Profile, 'sslCa' | 'sslCert' | 'sslKey'>,
): Promise<SslMaterials> {
  const [ca, cert, key] = await Promise.all([
    readPem(profile.sslCa, 'CA 证书'),
    readPem(profile.sslCert, '客户端证书'),
    readPem(profile.sslKey, '客户端私钥'),
  ])
  return {
    ...(ca ? { ca } : {}),
    ...(cert ? { cert } : {}),
    ...(key ? { key } : {}),
  }
}

export type MysqlSslOptions = SslMaterials & {
  rejectUnauthorized: boolean
  verifyIdentity?: boolean
}

export function buildMysqlSsl(mode: SslMode, materials: SslMaterials): MysqlSslOptions | undefined {
  if (mode === 'disabled') return undefined
  if (mode === 'preferred' || mode === 'required') {
    return { ...materials, rejectUnauthorized: false }
  }
  if (mode === 'verify_ca') {
    return { ...materials, rejectUnauthorized: true, verifyIdentity: false }
  }
  return { ...materials, rejectUnauthorized: true, verifyIdentity: true }
}

export function buildNodeTls(
  mode: SslMode,
  host: string,
  materials: SslMaterials,
):
  | (SslMaterials & {
      rejectUnauthorized: boolean
      servername?: string
      checkServerIdentity?: () => undefined
    })
  | undefined {
  if (mode === 'disabled') return undefined
  const servername = isIP(host) ? undefined : host
  if (mode === 'preferred' || mode === 'required') {
    return { ...materials, rejectUnauthorized: false, servername }
  }
  if (mode === 'verify_ca') {
    return { ...materials, rejectUnauthorized: true, servername, checkServerIdentity: () => undefined }
  }
  return { ...materials, rejectUnauthorized: true, servername }
}
