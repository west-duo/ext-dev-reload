import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { deflateRawSync } from 'node:zlib'
import { apply, check } from '../lib.mjs'

const work = mkdtempSync(join(tmpdir(), 'ext-dev-reload-test-'))
let n = 0
function extension(extra = {}, files = {}) {
  const dir = join(work, `ext-${n++}`)
  mkdirSync(dir)
  const manifest = { manifest_version: 3, name: '시험', version: '1.0', content_scripts: [{ matches: ['https://a.example/x/*'], js: ['app.js'] }], ...extra }
  for (const [name, body] of Object.entries({ 'manifest.json': JSON.stringify(manifest), 'app.js': '1', ...files })) writeFileSync(join(dir, name), body)
  return dir
}
const manifestOf = (dir) => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))

function zip(entries) {
  const locals = []
  const central = []
  let at = 0
  for (const [name, body] of Object.entries(entries)) {
    const data = deflateRawSync(body)
    const file = Buffer.from(name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(file.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(8, 10)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt16LE(file.length, 28)
    entry.writeUInt32LE(at, 42)
    locals.push(local, file, data)
    central.push(entry, file)
    at += 30 + file.length + data.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(Object.keys(entries).length, 10)
  end.writeUInt32LE(at, 16)
  const path = join(work, `zip-${n++}.zip`)
  writeFileSync(path, Buffer.concat([...locals, ...central, end]))
  return path
}

test('check: 스토어용은 통과하고, 개발용은 흔적이 하나만 남아도 걸린다', () => {
  const dir = extension({ version_name: '1.0 beta' })
  assert.deepEqual(check(dir), [])
  apply(dir, { name: 'sample' })
  assert.ok(check(dir).length >= 5)
  rmSync(join(dir, 'ext-dev-reload'), { recursive: true })
  assert.equal(check(dir).length, 2, '파일을 지워도 매니페스트에 남은 것이 걸린다')
  assert.equal(check(extension({ version_name: '1.0-dev' })).length, 1)
  assert.equal(check(extension({}, { 'moved.js': '// ext-dev-reload:injected' })).length, 1)
})

test('check: zip 안의 압축된 파일과 역슬래시 경로도 본다', () => {
  const manifest = JSON.stringify({ manifest_version: 3, name: 'z', version: '1.0' })
  assert.deepEqual(check(zip({ 'manifest.json': manifest, 'a.js': '1' })), [])
  assert.equal(check(zip({ 'manifest.json': manifest, 'a.js': '// ext-dev-reload:injected' })).length, 1)
  assert.equal(check(zip({ 'manifest.json': manifest, 'ext-dev-reload\\page.html': '' })).length, 1)
  assert.throws(() => check(zip({ 'dist/manifest.json': manifest })), /맨 위에 manifest.json/)
  const notZip = join(work, 'x.zip')
  writeFileSync(notZip, 'x'.repeat(100))
  assert.throws(() => check(notZip), /zip 파일이 아니다/)
})

test('apply: 권한은 그대로 두고 신호를 받을 자리만 더한다', () => {
  const dir = extension({ permissions: ['storage'], host_permissions: ['https://b.example/*'] })
  const before = manifestOf(dir)
  const r = apply(dir, { name: 'sample' })
  const after = manifestOf(dir)
  assert.deepEqual([after.permissions, after.host_permissions], [before.permissions, before.host_permissions])
  assert.deepEqual(r.matches, ['https://a.example/x/*'])
  assert.deepEqual(after.web_accessible_resources, [{ matches: ['https://a.example/*'], resources: ['ext-dev-reload/page.html'] }])
  assert.match(after.version_name, /^1\.0-dev /)
})

test('apply: 소스 폴더·남의 폴더·올리면 꺼질 확장은 건드리지 않는다', () => {
  const source = extension()
  execFileSync('git', ['-C', source, 'init', '-q'])
  assert.throws(() => apply(source, { name: 'sample' }), /소스 폴더/)
  const other = extension()
  assert.throws(() => apply(source, { name: 'sample', out: other }), /덮어쓰지 않는다/)

  const out = join(work, 'dev')
  apply(source, { name: 'sample', out })
  assert.throws(() => apply(extension(), { name: 'another', out }), /다른 확장/)
  assert.throws(() => apply(out, { name: 'sample' }), /이미 개발용/)
  assert.throws(() => apply(extension({ background: { service_worker: 'none.js' } }), { name: 'sample', out }), /파일이 없다: none.js/)

  rmSync(join(source, 'app.js'))
  writeFileSync(join(source, 'new.js'), '2')
  writeFileSync(join(source, 'manifest.json'), JSON.stringify({ ...manifestOf(source), content_scripts: [] }))
  apply(source, { name: 'sample', out: join(source, 'dev-inside') })
  apply(source, { name: 'sample', out })
  assert.deepEqual([existsSync(join(out, 'app.js')), existsSync(join(out, 'new.js')), existsSync(join(out, '.git'))], [false, true, false])
})
