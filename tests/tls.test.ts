import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { buildMysqlSsl, buildNodeTls, loadSslMaterials, resolveSslMode } from '../src/main/tls'

test('resolveSslMode defaults MySQL to preferred and non-MySQL to disabled unless tls is true', () => {
  assert.equal(resolveSslMode({ kind: 'mysql', tls: false }), 'preferred')
  assert.equal(resolveSslMode({ kind: 'mysql', tls: true }), 'verify_identity')
  assert.equal(resolveSslMode({ kind: 'mysql', tls: false, sslMode: 'disabled' }), 'disabled')
  assert.equal(resolveSslMode({ kind: 'mysql', tls: true, sslMode: 'verify_ca' }), 'verify_ca')

  assert.equal(resolveSslMode({ kind: 'redis', tls: false }), 'disabled')
  assert.equal(resolveSslMode({ kind: 'redis', tls: true }), 'verify_identity')
  assert.equal(resolveSslMode({ kind: 'redis', tls: false, sslMode: 'preferred' }), 'required')
  assert.equal(resolveSslMode({ kind: 'es', tls: false, sslMode: 'required' }), 'required')
})

test('buildMysqlSsl and buildNodeTls map all 5 SSL modes accurately', () => {
  const materials = { ca: Buffer.from('CA-PEM') }
  assert.equal(buildMysqlSsl('disabled', materials), undefined)
  assert.deepEqual(buildMysqlSsl('preferred', materials), { ca: materials.ca, rejectUnauthorized: false })
  assert.deepEqual(buildMysqlSsl('required', materials), { ca: materials.ca, rejectUnauthorized: false })
  assert.deepEqual(buildMysqlSsl('verify_ca', materials), {
    ca: materials.ca,
    rejectUnauthorized: true,
    verifyIdentity: false,
  })
  assert.deepEqual(buildMysqlSsl('verify_identity', materials), {
    ca: materials.ca,
    rejectUnauthorized: true,
    verifyIdentity: true,
  })

  assert.equal(buildNodeTls('disabled', 'db.example.com', materials), undefined)
  const reqDomain = buildNodeTls('required', 'db.example.com', materials)
  assert.equal(reqDomain?.rejectUnauthorized, false)
  assert.equal(reqDomain?.servername, 'db.example.com')

  const reqIp = buildNodeTls('required', '127.0.0.1', materials)
  assert.equal(reqIp?.servername, undefined)

  const verifyCa = buildNodeTls('verify_ca', 'db.example.com', materials)
  assert.equal(verifyCa?.rejectUnauthorized, true)
  assert.equal(typeof verifyCa?.checkServerIdentity, 'function')
  assert.equal(verifyCa?.checkServerIdentity?.(), undefined)

  const verifyId = buildNodeTls('verify_identity', 'db.example.com', materials)
  assert.equal(verifyId?.rejectUnauthorized, true)
  assert.equal(verifyId?.checkServerIdentity, undefined)
})

test('loadSslMaterials loads PEM files and rejects missing or oversized files', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pier-tls-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const caPath = join(dir, 'ca.pem')
  const bigPath = join(dir, 'big.pem')
  writeFileSync(caPath, '-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n')
  writeFileSync(bigPath, Buffer.alloc(1024 * 1024 + 8, 65))

  const loaded = await loadSslMaterials({ sslCa: caPath })
  assert(loaded.ca?.toString('utf8').includes('BEGIN CERTIFICATE'))
  assert.equal(loaded.cert, undefined)
  assert.equal(loaded.key, undefined)

  await assert.rejects(loadSslMaterials({ sslCa: join(dir, 'missing.pem') }), /找不到/)
  await assert.rejects(loadSslMaterials({ sslCert: bigPath }), /1 MiB/)
})
