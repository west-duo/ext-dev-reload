// 실제 크로미움에서 새로고침을 확인한다. 임시 폴더와 임시 프로필만 쓰고, 화면 창은 띄우지 않는다.
//   PLAYWRIGHT=<playwright 패키지 폴더> [CHROMIUM=<실행 파일>] node test/chromium.mjs [<빌드 A 폴더> <빌드 B 폴더> <주소>]
// 뒤의 셋을 주면 실제 확장의 두 빌드로도 확인한다(그 주소는 빈 페이지로 대신하므로 사이트에 접속하지 않는다).
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib.mjs'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT || 'playwright')
const work = mkdtempSync(join(process.env.TEST_TMP || tmpdir(), 'ext-dev-reload-'))
const [realA, realB, realUrl] = process.argv.slice(2)
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms))

const HEADERS = {
  '/csp': { 'content-security-policy': "default-src 'none'; frame-src 'none'; script-src 'none'" },
  '/coep': { 'cross-origin-embedder-policy': 'require-corp', 'cross-origin-opener-policy': 'same-origin' },
}
const server = createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...HEADERS[req.url] })
  res.end('<!doctype html><title>시험</title><body>시험 페이지')
})
await new Promise((ok) => server.listen(0, '127.0.0.1', ok))
const base = `http://127.0.0.1:${server.address().port}`

// 빌드 도구가 없는 작은 확장. 판마다 콘텐츠 스크립트 이름과 버전이 달라 매니페스트도 바뀐다.
function fixture(id, version, { worker = '', content = true, manifest: extra } = {}) {
  const dir = join(work, `src-${id}-${version}`)
  mkdirSync(dir, { recursive: true })
  const manifest = { manifest_version: 3, name: `시험 ${id}`, version, background: { service_worker: 'worker.js' }, ...extra }
  if (content) manifest.content_scripts = [{ matches: ['http://127.0.0.1/*'], js: [`app-${version}.js`] }]
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
  writeFileSync(join(dir, 'worker.js'), worker)
  writeFileSync(join(dir, `app-${version}.js`), `document.documentElement.setAttribute('data-app-${id}', '${version}')`)
  return dir
}

const framed = { manifest: { content_security_policy: { extension_pages: "script-src 'self'; object-src 'self'; frame-ancestors 'none'" } } }
const ids = ['plain', 'broken', 'one', 'two', 'csp', 'coep', ...(realUrl ? ['real'] : [])]
const out = Object.fromEntries(ids.map((id) => [id, join(work, `dev-${id}`)]))
const stamp = (id, version, options) => apply(fixture(id, version, options), { name: id, out: out[id] })
const first = {}
for (const id of ids) first[id] = id === 'real' ? apply(realA, { name: id, out: out[id] }) : stamp(id, '1.0', { content: id !== 'two', ...(id === 'csp' && framed) })

const folders = Object.values(out).join(',')
const context = await chromium.launchPersistentContext(join(work, 'profile'), {
  executablePath: process.env.CHROMIUM,
  headless: false,
  args: ['--headless=new', '--no-proxy-server', `--disable-extensions-except=${folders}`, `--load-extension=${folders}`],
})
if (realUrl) {
  const blank = { contentType: 'text/html', body: '<!doctype html><title>시험</title><body>' }
  await context.route((url) => url.origin === new URL(realUrl).origin, (route) => route.fulfill(blank))
}
// 바쁜 PC 에서는 첫 페이지가 30초를 넘긴다. 시험을 시작하기 전에 한 번 열어 두고 제한을 늘린다.
context.setDefaultNavigationTimeout(90_000)
const warm = await context.newPage()
await warm.goto(base)
await warm.close()
// 압축해제 확장은 개발자 모드가 켜져 있어야 새로고침 뒤에도 살아 있다(꺼져 있으면 크롬이 확장을 끈다).
const settings = await context.newPage()
await settings.goto('chrome://extensions')
await settings.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }))
const versionOf = (name) => settings.evaluate(async (n) => (await chrome.developerPrivate.getExtensionsInfo()).find((e) => e.name === n)?.version, name)

// 새 탭을 열어 <html> 의 속성을 읽는다. 확장이 뜨는 중일 수 있어 원하는 값이 될 때까지 최대 30초 기다린다.
async function read(attributes, until = () => true, url = base) {
  let seen
  for (const end = Date.now() + 30_000; Date.now() < end; await sleep(200)) {
    const page = await context.newPage()
    await page.goto(url)
    await page.waitForTimeout(150)
    seen = await page.evaluate((list) => list.map((n) => document.documentElement.getAttribute(n)), attributes)
    await page.close()
    if (seen.every(Boolean) && until(seen)) break
  }
  return seen
}
const send = (page, event) => page.evaluate((name) => document.dispatchEvent(new Event(name)), event)
async function signal(event, url = base) {
  const page = await context.newPage()
  await page.goto(url)
  await page.waitForTimeout(300)
  await send(page, event)
  return page
}
const becomes = async (id, version) => assert.equal((await read([`data-app-${id}`], ([v]) => v === version))[0], version)

const scenarios = {
  async '빌드 도구 없는 확장 · 매니페스트 변경 · 신호 전후 · 옛 탭 표시'() {
    const a = first.plain
    const both = ['data-app-plain', a.attribute]
    assert.deepEqual(await read(both), ['1.0', a.build])
    // 잘못된 새 판을 거절해도 정상 판과 그 다음 새로고침 신호가 살아 있어야 한다.
    const current = () => readFileSync(join(out.plain, 'manifest.json'), 'utf8')
    const before = current()
    const bad = fixture('plain', '1.1', { content: false, manifest: { content_scripts: [{ matches: [], js: ['app-1.1.js'] }] } })
    assert.throws(() => apply(bad, { name: 'plain', out: out.plain }), /content_scripts.matches/)
    assert.equal(current(), before)
    assert.deepEqual(await read(both), ['1.0', a.build])
    const b = stamp('plain', '2.0')
    assert.notEqual(a.build, b.build)
    await sleep(1500)
    assert.deepEqual(await read(both), ['1.0', a.build], '신호 전에는 그대로여야 한다')
    const page = await signal(b.event)
    assert.deepEqual(await read(both, ([app]) => app === '2.0'), ['2.0', b.build])
    await send(page, b.event)
    assert.equal(await page.evaluate((n) => document.documentElement.getAttribute(n), b.attribute), 'stale')
  },
  async '서비스 워커가 깨진 빌드에서 빠져나오기'() {
    await becomes('broken', '1.0')
    const { event } = stamp('broken', '2.0', { worker: 'throw new Error("깨진 워커")' })
    await signal(event)
    await becomes('broken', '2.0')
    stamp('broken', '3.0')
    await signal(event)
    await becomes('broken', '3.0')
  },
  async '이름이 맞는 확장만 · 콘텐츠 스크립트가 없는 확장'() {
    const both = [first.one.attribute, first.two.attribute]
    assert.deepEqual(await read(both), [first.one.build, first.two.build])
    stamp('one', '2.0')
    const b = stamp('two', '2.0', { content: false })
    await signal(b.event)
    assert.deepEqual(await read(both, ([, v]) => v === b.build), [first.one.build, b.build])
  },
  async '보안 정책이 엄격한 페이지에서 보낸 신호 · 틀에 넣지 못하게 한 확장'() {
    await becomes('csp', '1.0')
    await signal(stamp('csp', '2.0', framed).event, `${base}/csp`)
    await becomes('csp', '2.0')
  },
  async '교차 출처 격리 페이지(COEP)에서 보낸 신호'() {
    await becomes('coep', '1.0')
    await signal(stamp('coep', '2.0').event, `${base}/coep`)
    await becomes('coep', '2.0')
  },
}

if (realUrl) {
  scenarios['실제 확장의 두 빌드'] = async () => {
    const a = first.real
    const manifest = () => JSON.parse(readFileSync(join(out.real, 'manifest.json'), 'utf8'))
    const shape = () => [manifest().version, ...manifest().content_scripts.flatMap((c) => c.js)].join()
    assert.deepEqual(await read([a.attribute], undefined, realUrl), [a.build])
    const { name, version_name: versionA } = manifest()
    assert.equal(await versionOf(name), versionA)
    const shapeA = shape()
    const b = apply(realB, { name: 'real', out: out.real })
    assert.notEqual(shapeA, shape(), '두 빌드의 매니페스트가 달라야 시험이 된다')
    assert.deepEqual(await read([a.attribute], undefined, realUrl), [a.build], '신호 전에는 그대로여야 한다')
    await signal(b.event, realUrl)
    assert.deepEqual(await read([b.attribute], ([v]) => v === b.build, realUrl), [b.build])
    assert.equal(await versionOf(name), manifest().version_name)
    console.log(`      ${versionA}  →  ${manifest().version_name}`)
  }
}

console.log(`임시 폴더: ${work}`)
let failed = 0
await Promise.all(
  Object.entries(scenarios).map(async ([name, run]) => {
    try {
      await run()
      console.log(`통과  ${name}`)
    } catch (e) {
      failed++
      console.log(`실패  ${name}\n${e.stack}`)
    }
  }),
)
await context.close()
server.close()
process.exitCode = failed ? 1 : 0
