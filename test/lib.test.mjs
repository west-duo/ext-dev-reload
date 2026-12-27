import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { deflateRawSync } from 'node:zlib'
import { apply, check } from '../lib.mjs'

const work = mkdtempSync(join(tmpdir(), 'ext-dev-reload-test-'))
let n = 0
const put = (dir, files) => {
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), body)
  }
}
const manifestText = (extra) =>
  JSON.stringify({ manifest_version: 3, name: '시험', version: '1.0', content_scripts: [{ matches: ['https://a.example/x/*'], js: ['app.js'] }], ...extra })
const scripts = (...js) => manifestText({ content_scripts: [{ matches: ['https://a.example/*'], js }] })
/** git 저장소 밖의 소스 폴더 */
function source(extra, files) {
  const dir = join(work, `ext-${n++}`)
  put(dir, { 'manifest.json': manifestText(extra), 'app.js': '1', ...files })
  return dir
}
/** 저장소가 무시하는 빌드 결과 폴더 */
function dist(extra, files) {
  const repo = join(work, `repo-${n++}`)
  mkdirSync(repo)
  execFileSync('git', ['-C', repo, 'init', '-q'])
  put(repo, { '.gitignore': 'dist/\n' })
  put(join(repo, 'dist'), { 'manifest.json': manifestText(extra), 'app.js': '1', ...files })
  return join(repo, 'dist')
}
const manifestOf = (dir) => JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'))

function zip(entries) {
  const locals = []
  const central = []
  let at = 0
  for (const [name, body] of entries) {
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
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(at, 16)
  const path = join(work, `zip-${n++}.zip`)
  writeFileSync(path, Buffer.concat([...locals, ...central, end]))
  return path
}

test('check: 스토어용은 통과하고, 개발용은 흔적이 하나만 남아도 걸린다', () => {
  const dir = dist({ version_name: '1.0 beta' })
  assert.deepEqual(check(dir), [])
  apply(dir, { name: 'sample' })
  assert.ok(check(dir).length >= 5)
  rmSync(join(dir, 'ext-dev-reload'), { recursive: true })
  assert.equal(check(dir).length, 2, '파일을 지워도 매니페스트에 남은 것이 걸린다')
  assert.equal(check(source({ version_name: '1.0-dev' })).length, 1)
  assert.equal(check(source({}, { 'moved.js': '// ext-dev-reload:injected' })).length, 1)
  assert.equal(check(source({}, { 'manifest.json': manifestText({ x: 'ext-dev-reload/content.js' }).replace('reload/', 'reload\\/') })).length, 1)
  assert.deepEqual(check(source({}, { 'manifest.json': `// 주석 "따옴표\n${manifestText({ homepage_url: 'https://a.example//x' })}` })), [])
})

test('check: zip 안의 압축된 파일을 보고, 못 읽은 것을 통과시키지 않는다', () => {
  const manifest = ['manifest.json', manifestText()]
  assert.deepEqual(check(zip([manifest, ['a.js', '1']])), [])
  assert.deepEqual(check(zip([['./', ''], ['./manifest.json', manifestText()]])), [])
  assert.equal(check(zip([manifest, ['a.js', '// ext-dev-reload:injected']])).length, 1)
  assert.equal(check(zip([manifest, ['ext-dev-reload\\page.html', '']])).length, 1)
  assert.throws(() => check(zip([['dist/manifest.json', manifestText()]])), /맨 위에 manifest.json/)
  assert.throws(() => check(zip([manifest, ['a.js', '// ext-dev-reload:injected'], ['a.js', '1']])), /두 번/)
  const notZip = join(work, 'x.zip')
  writeFileSync(notZip, 'x'.repeat(100))
  assert.throws(() => check(notZip), /zip 파일이 아니다/)
})

test('apply: 권한은 그대로 두고 신호를 받을 자리만 더한다', () => {
  const dir = dist({ permissions: ['storage'], host_permissions: ['https://b.example/*'] })
  const before = manifestOf(dir)
  const r = apply(dir, { name: 'sample' })
  const after = manifestOf(dir)
  assert.deepEqual([after.permissions, after.host_permissions], [before.permissions, before.host_permissions])
  assert.deepEqual(r.matches, ['https://a.example/x/*'])
  assert.deepEqual(after.web_accessible_resources, [{ matches: ['https://a.example/*'], resources: ['ext-dev-reload/page.html'] }])
  assert.match(after.version_name, /^1\.0-dev /)
})

test('apply: 그 자리에서 바꾸는 것은 git 이 무시하는 빌드 결과뿐이다', () => {
  assert.throws(() => apply(source(), { name: 'sample' }), /빌드 결과 폴더만/)
  const repo = dirname(dist())
  put(join(repo, 'extension'), { 'manifest.json': manifestText(), 'app.js': '1' })
  assert.throws(() => apply(join(repo, 'extension'), { name: 'sample' }), /빌드 결과 폴더만/)
  if (process.platform === 'win32') assert.throws(() => apply(join(repo, 'EXTENSION'), { name: 'sample' }), /빌드 결과 폴더만/)
  assert.throws(() => apply(source(), { name: 'sample', out: '' }), /비어 있다/)
})

test('apply: 올리면 크롬이 거절할 것은 덧붙이기 전에 막는다', () => {
  const out = join(work, 'never')
  for (const extra of [{ background: { service_worker: 'none.js' } }, { default_locale: 'ko' }, { declarative_net_request: { rule_resources: [{ path: 'none.json' }] } }])
    assert.throws(() => apply(source(extra), { name: 'sample', out }), /파일이 없다/)
  for (const bad of ['', 'http://localhost:5173', 'localhost/*', '*://*:8080/*']) assert.throws(() => apply(source(), { name: 'sample', out, matches: [bad] }), /주소 패턴/)
  assert.equal(existsSync(out), false)
  apply(source({ sandbox: { pages: ['sb/*.html'] }, options_page: 'js//./a.html?x' }, { 'js/a.html': '' }), { name: 'sample', out: join(work, `path-${n++}`) })
  for (const good of ['<all_urls>', '*://*/*', 'https://*.a.example/x*', 'http://localhost:5173/*', 'http://localhost:*/*', '*://*:*/*', 'http://[::1]/*', 'file:///*', 'file://foo']) apply(source(), { name: 'sample', out: join(work, `match-${n++}`), matches: [good] })
})

// 받음·거절은 Windows 의 크로미움과 Edge 에 실제로 올려 보고 정한 것이다.
test('apply: 파일이 다 있어도 크롬이 거절하는 글자·주소 패턴·버전을 막고, 받아 주는 것은 막지 않는다', () => {
  const run = (extra, files) => apply(source(extra, files), { name: 'sample', out: join(work, `reject-${n++}`) })
  const at = (p) => ({ content_scripts: [{ matches: ['https://a.example/*'], exclude_matches: [p], js: ['app.js'] }] })
  const open = (p) => ({ web_accessible_resources: [{ matches: [p], resources: ['app.js'] }] })

  for (const body of [Buffer.from([0x2f, 0x2f, 0xb0, 0xa1]), '//\uffff', Buffer.from('\ufeff1', 'utf16le')]) assert.throws(() => run({}, { 'app.js': body }), /UTF-8 로 읽을 수 없는/)
  run({}, { 'app.js': '\ufeff// 한글 😀 \ufffd', 'unused.js': Buffer.from([0xb0, 0xa1]) })

  const connect = (p) => ({ externally_connectable: { matches: [p] } })
  const each = (make, bad, good) => {
    for (const p of bad) assert.throws(() => run(make(p)), /의 주소 패턴: /, p)
    for (const p of good) run(make(p))
  }
  each(
    at,
    ['a.example/*', 'https://a.example', 'https://a.*/*', '*://a.example:80/*', 'http://a.example:65536/*', 'http://192.168.0.256/*', 'http://a|b/*', 'ws://a.example/*', 'FILE:///*'],
    ['ftp://a.example/*', 'http://한글.example/*', '*://a.example:*/*', 'http://[::1]:80/*', 'file:///C:/x/*', 'https://a.example/x?y=*', 'http://192.168.0.1/*', 'http://a_b.example/*'],
  )
  each(open, ['https://a.example/x/*', 'htps://a.example/*', 'moz-extension://*/*', 'data:*'], ['ws://a.example/*', 'chrome://*/*', 'chrome-extension://*/*', 'file:///*'])
  each(connect, ['https://a.example', 'htps://a.example/*', 'http:*'], ['https://*.a.example/*', 'about:blank', 'data:*'])
  for (const make of [at, open, connect]) {
    each(make, ['https://./*', 'http://.../*', 'http://%2E/*', 'http://한.xn--a/*'], ['https://example.com./*', 'http://a.example:+80/*', 'http://xn--bcher-kva.한/*'])
  }
  each(open, ['edge:', 'edge://', 'edge://a/x', 'chrome-distiller:*'], ['edge://settings/*', 'chrome-distiller://a/*'])
  each(connect, ['edge:', 'edge://', 'chrome-distiller:', 'blob:https://a/*'], ['edge:*', 'chrome-distiller:*', 'blob:*'])
  for (const matches of [undefined, null, []]) {
    assert.throws(() => run({ content_scripts: [{ matches, js: ['app.js'] }] }), /content_scripts.matches/)
  }
  assert.throws(() => run({ externally_connectable: { matches: null } }), /externally_connectable.matches/)
  run({ content_scripts: [{ matches: ['https://a.example/*'], exclude_matches: [], js: ['app.js'] }] })
  run({ content_scripts: [], web_accessible_resources: [{ resources: ['app.js'], extension_ids: ['*'] }] })
  assert.throws(() => run({ version: 'x', externally_connectable: { matches: 'https://a.example/*' } }), /version 은.*\n.*externally_connectable.matches 가 배열이 아니다/)
  run({ host_permissions: ['잘못된 주소'] }) // 크롬은 경고만 하고 올린다

  for (const version of ['2.0-beta', '1.2.3.4.5', '01.2', '1.0.', '4294967296', 1, undefined]) assert.throws(() => run({ version }), /version 은/)
  for (const version of ['0', '1.02', '1.2.3.4', '1.99999']) run({ version })
})

test('apply --out: 남의 폴더와 도구가 넣지 않은 파일은 건드리지 않는다', () => {
  const from = source()
  assert.throws(() => apply(from, { name: 'sample', out: source() }), /덮어쓰지 않는다/)
  assert.throws(() => apply(from, { name: 'sample', out: work }), /상위 폴더/)
  const out = join(work, `dev-${n++}`)
  apply(from, { name: 'sample', out })
  assert.throws(() => apply(source(), { name: 'another', out }), /다른 확장/)
  assert.throws(() => apply(out, { name: 'sample', out: join(work, 'x') }), /이미 개발용/)
  put(out, { 'memo.txt': '내 메모', '.git/HEAD': 'x' })
  apply(source({}, { 'new.js': '2' }), { name: 'sample', out })
  assert.deepEqual(['memo.txt', '.git/HEAD', 'new.js'].map((f) => existsSync(join(out, f))), [true, true, true])

  put(from, { 'memo.txt': '소스의 파일' })
  assert.throws(() => apply(from, { name: 'sample', out }), /이름이 겹친다: memo.txt/)
  assert.equal(readFileSync(join(out, 'memo.txt'), 'utf8'), '내 메모')

  const outside = join(work, `outside-${n++}`)
  put(outside, { 'a.js': '소중한 파일' })
  symlinkSync(outside, join(out, 'lib'), 'junction')
  assert.throws(() => apply(source({}, { 'lib/a.js': '새 내용' }), { name: 'sample', out }), /링크/)
  assert.equal(readFileSync(join(outside, 'a.js'), 'utf8'), '소중한 파일')
})

test('apply --out: 다시 실행하면 소스와 같아진다 — 이름 대소문자·파일과 폴더의 뒤바뀜·읽기 전용', () => {
  const from = source({}, { 'manifest.json': scripts('App.js', 'Lib/a.js'), 'App.js': '1', 'Lib/a.js': '1', 'swap/a.js': '1', back: '1', 'old.js': '1' })
  rmSync(join(from, 'app.js'), { force: true })
  put(from, { 'App.js': '1' })
  chmodSync(join(from, 'Lib/a.js'), 0o444)
  const out = join(work, `dev-${n++}`)
  const run = () => apply(from, { name: 'sample', out })
  run()
  run()
  renameSync(join(from, 'App.js'), join(from, 'tmp.js'))
  renameSync(join(from, 'tmp.js'), join(from, 'app.js'))
  renameSync(join(from, 'Lib'), join(from, 'tmp'))
  renameSync(join(from, 'tmp'), join(from, 'lib'))
  for (const f of ['swap', 'back', 'old.js']) rmSync(join(from, f), { recursive: true })
  put(from, { 'manifest.json': scripts('app.js', 'lib/a.js'), swap: '2', 'back/a.js': '2' })
  for (let i = 0; i < 2; i++) {
    run()
    assert.deepEqual(['app.js', 'lib/a.js', 'swap', 'back/a.js', 'old.js'].map((f) => existsSync(join(out, f))), [true, true, true, true, false])
  }
})

test('apply --out: 도중에 끊긴 실행이 넣은 파일도 다음 실행이 치운다', () => {
  const from = source({}, { 'new.js': '1', 'z.js': '1' })
  const out = join(work, `dev-${n++}`)
  apply(source(), { name: 'sample', out })
  // z.js 자리에 빈 폴더를 두어 쓰기 도중에 실패하게 한다
  mkdirSync(join(out, 'z.js'))
  assert.throws(() => apply(from, { name: 'sample', out }), /EISDIR|EPERM/)
  assert.equal(existsSync(join(out, 'new.js')), true)
  rmSync(join(out, 'z.js'), { recursive: true })
  for (const f of ['new.js', 'z.js']) rmSync(join(from, f))
  apply(from, { name: 'sample', out })
  assert.equal(existsSync(join(out, 'new.js')), false)
})

test('apply --out: 소스 안에 둔 사본은 다시 담지 않고, 매니페스트가 쓰는 node_modules 는 담는다', () => {
  const from = source({}, { 'manifest.json': scripts('node_modules/p/b.js'), 'node_modules/p/b.js': '1', '.git/HEAD': 'x' })
  symlinkSync(work, join(from, 'node_modules/linked'), 'junction')
  const out = join(from, 'dist-dev')
  apply(from, { name: 'sample', out })
  apply(from, { name: 'sample', out: process.platform === 'win32' ? out.toUpperCase() : out })
  assert.deepEqual(['node_modules/p/b.js', 'dist-dev', '.git'].map((f) => existsSync(join(out, f))), [true, false, false])
  const page = source({ web_accessible_resources: [{ matches: ['<all_urls>'], resources: ['node_modules/p/*'] }] }, { 'node_modules/p/x.js': '1' })
  apply(page, { name: 'sample', out: join(page, 'dist-dev') })
  assert.equal(existsSync(join(page, 'dist-dev/node_modules/p/x.js')), true)
})
