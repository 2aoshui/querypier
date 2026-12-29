import { isIPv6 } from 'node:net'
import { request as http, type IncomingMessage } from 'node:http'
import { request as https } from 'node:https'
import type { Profile, Grid } from '../shared/types'
import type { NoSqlSession } from './nosql'
import { cell, recordGrid, MAX_OBJECTS, MAX_ROWS } from './nosqlGrid'
import { buildNodeTls, loadSslMaterials, resolveSslMode } from './tls'

type JsonObject = Record<string, unknown>
const isObject = (item: unknown): item is JsonObject =>
  !!item && typeof item === 'object' && !Array.isArray(item)

async function readBody(response: IncomingMessage): Promise<unknown> {
  const chunks: Uint8Array[] = []
  let bytes = 0
  for await (const value of response) {
    bytes += value.byteLength
    if (bytes > 8 * 1024 * 1024) {
      response.destroy()
      throw new Error('Elasticsearch 返回内容超过 8 MiB，请减小 size 或指定 _source 字段')
    }
    chunks.push(value)
  }
  const text = Buffer.concat(chunks).toString()
  if (!text) return null
  try {
    // Preserve exact integers beyond the precision of Number, e.g. long IDs.
    return JSON.parse(text, (_key, value, context?: { source?: string }) =>
      Number.isInteger(value) && !Number.isSafeInteger(value) && context?.source ? context.source : value,
    )
  } catch {
    return text
  }
}

function resultGrid(result: unknown): Grid {
  if (isObject(result) && isObject(result.hits) && Array.isArray(result.hits.hits)) {
    const docs = result.hits.hits
    if (docs.length || !result.aggregations) {
      if (!docs.length) return { columns: ['_index', '_id', '_score'], rows: [] }
      return recordGrid(
        docs.map((hit) => {
          if (!isObject(hit) || !isObject(hit._source)) return { _document: hit }
          const { _source, ...meta } = hit
          const overlaps = Object.keys(meta).some((key) => Object.hasOwn(_source, key))
          return overlaps ? hit : { ...meta, ..._source }
        }),
      )
    }
  }
  if (isObject(result)) return recordGrid([result])
  const values = Array.isArray(result) ? result : [result]
  if (values.length && values.every(isObject)) return recordGrid(values)
  return {
    columns: ['结果'],
    rows: values.slice(0, MAX_ROWS).map((v) => [cell(v)]),
    truncated: values.length > MAX_ROWS,
  }
}

export async function openEs(profile: Profile, pipe?: string): Promise<NoSqlSession> {
  const host = isIPv6(profile.host) ? `[${profile.host}]` : profile.host
  const mode = resolveSslMode(profile)
  const tlsConfig =
    mode === 'disabled' ? undefined : buildNodeTls(mode, profile.host, await loadSslMaterials(profile))
  const useTls = !!tlsConfig
  const base = new URL(`${useTls ? 'https' : 'http'}://${host}:${profile.port}/`)
  const stop = new AbortController()
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (profile.user || profile.password) {
    if (!profile.user || profile.user.includes(':')) throw new Error('请填写有效的 Elasticsearch 用户名')
    headers.Authorization =
      'Basic ' + Buffer.from(`${profile.user}:${profile.password ?? ''}`).toString('base64')
  }

  async function request(method: string, path: string, body?: string, callerSignal?: AbortSignal) {
    if (stop.signal.aborted) throw new Error('Elasticsearch 连接已关闭')
    if (callerSignal?.aborted) throw new Error('任务已取消')
    if (!/^\/(?!\/)/.test(path) || /[\\#\s]/.test(path)) {
      throw new Error('只能填写以 / 开头的本集群路径，不能包含主机名或空白字符')
    }
    const url = new URL(path, base)
    if (url.origin !== base.origin) throw new Error('只能请求当前 Elasticsearch 集群')
    const signals = [stop.signal, AbortSignal.timeout(15_000)]
    if (callerSignal) signals.push(callerSignal)
    const signal = AbortSignal.any(signals)
    try {
      // Keep the original host, HTTP Host header and TLS name even over an SSH pipe.
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        const send = useTls ? https : http
        const req = send(
          url,
          {
            method,
            signal,
            agent: false,
            socketPath: pipe,
            ...(tlsConfig ?? {}),
            headers: body
              ? { ...headers, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
              : headers,
          },
          resolve,
        )
        req.on('error', reject)
        req.end(body)
      })
      const status = response.statusCode ?? 0
      if (status >= 300 && status < 400) {
        response.destroy()
        throw new Error('已拒绝 HTTP 重定向，请核对主机、端口和 TLS 设置')
      }
      const result = await readBody(response)
      if (status < 200 || status >= 300) {
        const error = isObject(result) ? result.error : result
        const reason = isObject(error) ? (error.reason ?? error.type) : error
        throw new Error(
          `Elasticsearch HTTP ${status} · ${String(reason || response.statusMessage).slice(0, 500)}`,
        )
      }
      return method === 'HEAD' ? { status } : result
    } catch (error) {
      if (stop.signal.aborted) throw new Error('Elasticsearch 连接已关闭')
      if (callerSignal?.aborted) throw new Error('任务已取消')
      if (signal.aborted) throw new Error('Elasticsearch 请求超时，写操作请检查执行结果')
      if (error instanceof TypeError && error.cause instanceof Error) {
        throw new Error(`Elasticsearch 连接失败 · ${error.cause.message}`)
      }
      throw error
    }
  }

  const info = await request('GET', '/')
  if (!isObject(info) || !(info.version || info.cluster_name)) {
    throw new Error('此服务未返回 Elasticsearch 集群信息，请核对端口')
  }
  return {
    async query(text: string, signal?: AbortSignal) {
      const match = /^(GET|HEAD|POST|PUT|DELETE)\s+(\S+)(?:[ \t]*\r?\n([\s\S]*))?$/i.exec(text.trim())
      if (!match) throw new Error('首行请填写方法和路径，例如 GET /_search，下一行可填写 JSON')
      let method = match[1].toUpperCase()
      const path = match[2]
      const body = match[3]?.trim() || undefined
      if (body) {
        try {
          JSON.parse(body)
        } catch {
          throw new Error('请求正文不是有效的 JSON')
        }
        if (method === 'HEAD') throw new Error('HEAD 请求不能包含正文')
        // Map only known search endpoints to their POST equivalents for GET bodies.
        if (method === 'GET') {
          if (!/\/(?:_search|_count|_mget)$/.test(path.split('?')[0])) {
            throw new Error('此路径不支持带正文的 GET 请求，请检查方法')
          }
          method = 'POST'
        }
      }
      return resultGrid(await request(method, path, body, signal))
    },
    async objects() {
      const pattern = profile.database.trim()
      const suffix = pattern ? '/' + encodeURIComponent(pattern) : ''
      const indices = await request('GET', `/_cat/indices${suffix}?format=json&h=index&s=index`)
      if (!Array.isArray(indices)) throw new Error('未能读取索引列表，请检查索引权限')
      return indices
        .filter(isObject)
        .flatMap((row) => (typeof row.index === 'string' ? [{ name: row.index, type: 'index' }] : []))
        .slice(0, MAX_OBJECTS)
    },
    async close() {
      stop.abort()
    },
  }
}
