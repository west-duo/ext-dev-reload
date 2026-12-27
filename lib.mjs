import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, posix, relative, resolve, sep } from 'node:path'
import { readZip } from './zip.mjs'

const DIR = 'ext-dev-reload' // 확장 폴더 안에 덧붙는 자리
const MARK = 'ext-dev-reload:injected' // 덧붙는 파일마다 들어 있는 표식 — check 가 찾는다
const ATTRIBUTE = 'data-dev-reload-'
const INJECT = new URL('./inject/', import.meta.url)

const readText = (file) => readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
// 크롬은 매니페스트의 주석을 받아 준다. 문자열 안의 // 는 남긴다.
const parseManifest = (text) => JSON.parse(text.replace(/^\uFEFF/, '').replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === '"' ? m : '')))

// 같은 폴더를 가리키는 다른 표기(대소문자·드라이브 문자·링크)를 하나로 맞춘다. 아직 없는 폴더는 있는 데까지만 맞춘다.
function realPath(path) {
  const full = resolve(path)
  if (existsSync(full)) return realpathSync.native(full)
  return dirname(full) === full ? full : join(realPath(dirname(full)), basename(full))
}

// 폴더 안 파일의 상대 경로(항상 '/'). 링크는 폴더 밖을 읽거나 덮을 수 있어 받지 않는다.
function listFiles(root, skip = () => false) {
  const out = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      const path = relative(root, full).replaceAll(sep, '/')
      if (skip(path, entry.isSymbolicLink())) continue
      if (entry.isSymbolicLink()) throw new Error(`링크가 든 폴더는 다루지 않는다: ${full}`)
      if (entry.isDirectory()) walk(full)
      else out.push(path)
    }
  }
  walk(root)
  return out.sort()
}

const toPath = (p) => posix.normalize(p.replace(/[?#].*$/, '')).replace(/^\//, '')

/** 매니페스트가 가리키는 파일들. 여러 파일을 뜻하는 와일드카드는 뺀다. */
function referenced(m) {
  const values = (v) => (typeof v === 'string' ? [v] : Object.values(v ?? {}))
  return [
    m.background?.service_worker,
    m.action?.default_popup,
    m.options_page,
    m.options_ui?.page,
    m.side_panel?.default_path,
    m.devtools_page,
    m.storage?.managed_schema,
    m.default_locale && `_locales/${m.default_locale}/messages.json`,
    ...values(m.icons),
    ...values(m.action?.default_icon),
    ...values(m.chrome_url_overrides),
    ...(m.sandbox?.pages ?? []),
    ...(m.declarative_net_request?.rule_resources ?? []).map((r) => r.path),
    ...(m.content_scripts ?? []).flatMap((c) => [...(c.js ?? []), ...(c.css ?? [])]),
  ]
    .filter((p) => p && !p.includes('*'))
    .map(toPath)
}

// 빌드 결과인지는 git 이 무시하는 폴더인지로 가른다. git 을 못 부르거나 저장소 밖이면 모르는 것이므로 거절한다.
function isIgnored(dir) {
  try {
    execFileSync('git', ['-C', dir, 'check-ignore', '-q', 'manifest.json'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

// 'scheme://호스트/경로' 꼴로 적는 스킴. 아래 규칙은 모두 Windows 의 크로미움과 Edge 에 실제로 올려 보고 맞췄다.
const SITE = /^(\*|https?|ftp|wss?|file|filesystem|chrome(-(extension|untrusted|search|error|native))?|devtools|isolated-app)$/i
// 한쪽 브라우저에서는 호스트를 쓰고 다른 쪽에서는 쓰지 않는다. 어느 쪽이든 형식은 검사한다.
const EITHER = /^(edge|read|chrome-distiller)$/i

function validHost(host) {
  // ASCII만 있으면 크롬은 잘못된 퓨니코드도 문자 그대로 받는다. 다국어 도메인은 원래 레이블로 검사한다.
  const normalized = host.replace(/\p{Zs}|%20/gu, 'x')
  const candidate = /^[\x00-\x7f]*$/.test(normalized) ? normalized.replace(/xn--/gi, 'x') : normalized
  try {
    // 정규화한 뒤 끝의 점을 모두 빼면 비는 호스트는 Edge에서 확장을 끈다. example.com. 은 유효하다.
    return /[^.]/.test(new URL('http://' + candidate + '/').hostname)
  } catch {
    return false
  }
}

/**
 * 크롬이 받는 주소 패턴인가. 멀쩡한 확장을 막지 않도록, 거절하는 것을 확인한 꼴만 false 다.
 * use: 'content' 콘텐츠 스크립트 · 'resource' web_accessible_resources(경로가 '/*' 여야 한다) · 'connect' externally_connectable
 */
function isPattern(pattern, use) {
  if (pattern === '<all_urls>') return true
  if (typeof pattern !== 'string') return false
  if (pattern.startsWith('file://')) return use === 'resource' ? /^file:\/\/([^/]*\/)?\*$/.test(pattern) : pattern !== 'file://'
  if (!pattern.includes('://')) {
    // 'data:*' 처럼 호스트가 없는 주소는 externally_connectable 만 받는다.
    const [, scheme] = /^([^:]+):./s.exec(pattern) ?? []
    return use === 'connect' && scheme !== undefined && !SITE.test(scheme)
  }
  const parts = /^([^:]+):\/\/(?:\*|(\[[^\]]*\])|(?:\*\.)?([^/*:@?#[\]\\\x00-\x1f]+))(?::(\*|\+?\d+|-0+))?(\/.*)$/s.exec(pattern)
  if (!parts || (!SITE.test(parts[1]) && !EITHER.test(parts[1]))) return false
  const [, scheme, ipv6, host = ipv6 ?? 'x', port = '*', path] = parts
  if (!validHost(host)) return false
  // '*://' 는 포트를 정할 수 없다.
  if (port !== '*' && (scheme === '*' || Number(port) > 65535)) return false
  if (use === 'resource' && path !== '/*') return false
  return use !== 'content' || /^(\*|https?|ftp)$/.test(scheme)
}

const isVersion = (v) => typeof v === 'string' && /^(0|[1-9]\d*)(\.\d+){0,3}$/.test(v) && v.split('.').every((n) => Number(n) < 2 ** 32)

// 크롬은 콘텐츠 스크립트를 UTF-8 로만 받고, U+FFFF 처럼 문자가 아닌 코드도 거절한다(번들러가 정규식을 풀어 쓰다 넣기도 한다).
function isChromeText(body) {
  try {
    return !/\p{Noncharacter_Code_Point}/u.test(new TextDecoder('utf-8', { fatal: true }).decode(body))
  } catch {
    return false
  }
}

/** 파일이 다 있어도 크롬이 새로고침 때 거절하고 확장을 꺼 버리는 것들. read 는 매니페스트에 적힌 경로로 내용을 읽는다. */
function rejected(manifest, read) {
  const problems = []
  if (!isVersion(manifest.version)) problems.push(`version 은 점으로 이은 숫자 1~4개다: ${JSON.stringify(manifest.version)}`)
  const look = (key, patterns, use, required = false) => {
    if (patterns === undefined && !required) return
    if (!Array.isArray(patterns)) return problems.push(`${key} 가 배열이 아니다: ${JSON.stringify(patterns)}`)
    if (required && !patterns.length) problems.push(`${key} 에 주소 패턴이 하나 이상 필요하다`)
    for (const p of patterns) if (!isPattern(p, use)) problems.push(`${key} 의 주소 패턴: ${JSON.stringify(p)}`)
  }
  const scripts = manifest.content_scripts ?? []
  for (const c of scripts) {
    look('content_scripts.matches', c.matches, 'content', true)
    look('content_scripts.exclude_matches', c.exclude_matches, 'content')
  }
  for (const w of manifest.web_accessible_resources ?? []) {
    if (w.extension_ids === undefined && w.matches === undefined) problems.push('web_accessible_resources 에 matches 또는 extension_ids 가 필요하다')
    look('web_accessible_resources.matches', w.matches, 'resource')
  }
  look('externally_connectable.matches', manifest.externally_connectable?.matches, 'connect')
  const texts = scripts.flatMap((c) => [...(c.js ?? []), ...(c.css ?? [])]).filter((p) => !p.includes('*'))
  for (const p of new Set(texts.map(toPath))) if (!isChromeText(read(p))) problems.push(`UTF-8 로 읽을 수 없는 글자가 든 콘텐츠 스크립트: ${p}`)
  return problems
}

// web_accessible_resources 의 matches 는 경로가 '/*' 여야 한다.
const toOrigin = (pattern) => (pattern.startsWith('file:') ? 'file:///*' : pattern.replace(/^([^:]+:\/\/[^/]*)\/.*$/s, '$1/*'))

// 앞서 이 도구가 넣은 파일 가운데 이번에 없는 것만 지운다. 비게 된 폴더도 치워야 같은 이름의 파일이 들어올 수 있다.
function removeOld(target, before, files) {
  const keep = new Set(files)
  for (const file of before.filter((f) => !keep.has(f))) {
    rmSync(join(target, file), { force: true })
    for (let dir = dirname(join(target, file)); dir !== target && existsSync(dir) && !readdirSync(dir).length; dir = dirname(dir)) rmdirSync(dir)
  }
}

/**
 * 빌드가 끝난 확장 폴더를 개발용으로 만든다.
 * out 이 없으면 source 를 그 자리에서 바꾸고, 있으면 out 을 source 의 사본으로 맞춘 뒤 바꾼다.
 */
export function apply(sourceDir, { name, out, matches = [], now = new Date() }) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name ?? '')) throw new Error('--name 은 영문 소문자·숫자·하이픈으로 적는다 (예: my-extension)')
  if (out === '') throw new Error('--out 이 비어 있다')
  const badMatch = matches.find((m) => !isPattern(m, 'content'))
  if (badMatch !== undefined) throw new Error(`--match 는 크롬 주소 패턴이다 (예: http://localhost/*): '${badMatch}'`)

  const source = realPath(sourceDir)
  if (!existsSync(join(source, 'manifest.json'))) throw new Error(`manifest.json 이 없다: ${source}`)
  if (existsSync(join(source, DIR))) throw new Error(`이미 개발용으로 바꾼 폴더다 — 다시 빌드한 뒤 실행한다: ${source}`)
  const manifest = parseManifest(readText(join(source, 'manifest.json')))
  if (manifest.manifest_version !== 3) throw new Error('Manifest V3 확장만 다룬다')

  const target = out === undefined ? source : realPath(out)
  let before = []
  if (out === undefined) {
    if (!isIgnored(source)) throw new Error(`git 이 무시하는 빌드 결과 폴더만 그 자리에서 바꾼다 — 소스라면 --out <폴더> 를 준다: ${source}`)
  } else {
    if (source === target || source.startsWith(target + sep)) throw new Error('--out 은 원본 폴더나 그 상위 폴더일 수 없다')
    if (existsSync(target) && readdirSync(target).length) {
      const marker = join(target, DIR, 'build.json')
      if (!existsSync(marker)) throw new Error(`이 도구가 만든 폴더가 아니라 덮어쓰지 않는다: ${target}`)
      const last = JSON.parse(readText(marker))
      if (last.name !== name) throw new Error(`다른 확장(${last.name})의 개발용 폴더다: ${target}`)
      before = last.files ?? []
    }
  }

  // 맨 위의 점 폴더·node_modules 는 저장소 살림이라 사본에서 뺀다. 매니페스트가 직접 가리키면 넣는다.
  const wanted = referenced(manifest)
  const pointed = [...wanted, ...(manifest.web_accessible_resources ?? []).flatMap((w) => w.resources ?? []).map(toPath)]
  const isPointed = (path) => pointed.some((p) => p.startsWith(`${path}/`))
  const outInside = relative(source, target).replaceAll(sep, '/')
  const skip = (path, isLink) => path === outInside || ((/^(\.[^/]*|node_modules)$/.test(path) || (isLink && path.startsWith('node_modules/'))) && !isPointed(path))
  const files = listFiles(source, out === undefined ? undefined : skip)

  // 가리키는 파일이 하나라도 없으면 크롬은 새로고침 때 확장을 내려 버린다.
  // 그러면 신호를 받을 확장이 사라져 사람이 다시 올려야 하므로, 덧붙이기 전에 막는다.
  const fold = (path) => (process.platform === 'linux' ? path : path.toLowerCase())
  const has = new Set(files.map(fold))
  const missing = [...new Set(wanted)].filter((path) => !has.has(fold(path)))
  if (missing.length) throw new Error(`매니페스트가 가리키는 파일이 없다: ${missing.join(', ')}`)

  const contents = new Map(files.map((file) => [file, readFileSync(join(source, file))]))
  const byPath = new Map([...contents].map(([file, body]) => [fold(file), body]))
  const problems = rejected(manifest, (path) => byPath.get(fold(path)))
  if (problems.length) throw new Error(`크롬이 거절할 빌드라 개발용으로 바꾸지 않았다 — 이대로 새로고침하면 확장이 꺼진다:\n  ${problems.join('\n  ')}`)
  const hash = createHash('sha256')
  for (const [file, body] of contents) hash.update(file).update('\0').update(body).update('\0')
  const build = `${now.toISOString()} ${hash.digest('hex').slice(0, 12)}`

  const config = { attribute: ATTRIBUTE + name, event: `dev-reload:${name}`, build }
  const writeRecord = (list) => writeFileSync(join(target, DIR, 'build.json'), JSON.stringify({ mark: MARK, name, ...config, files: list }, null, 2) + '\n')

  if (out !== undefined) {
    if (existsSync(target)) {
      // 링크가 있거나 도구가 넣지 않은 파일과 이름이 겹치면 쓰거나 지우기 전에 멈춘다.
      const ours = new Set(['.gitignore', 'manifest.json', ...before].map(fold))
      const clash = listFiles(target).filter((f) => !f.startsWith(`${DIR}/`) && !ours.has(fold(f)) && has.has(fold(f)))
      if (clash.length) throw new Error(`도구가 넣지 않은 파일과 이름이 겹친다: ${clash.join(', ')}`)
    }
    mkdirSync(join(target, DIR), { recursive: true })
    writeRecord([...new Set([...before, ...files])]) // 도중에 끊겨도 다음 실행이 넣다 만 파일까지 치울 수 있게 먼저 적는다
    removeOld(target, before, files)
    for (const [file, body] of contents) {
      if (file === 'manifest.json') continue
      mkdirSync(dirname(join(target, file)), { recursive: true })
      writeFileSync(join(target, file), body)
    }
    writeFileSync(join(target, '.gitignore'), '*\n')
  }

  mkdirSync(join(target, DIR), { recursive: true })
  const content = readText(new URL('content.js', INJECT)).replace('__CONFIG__', () => JSON.stringify(config))
  writeFileSync(join(target, DIR, 'content.js'), content)
  for (const file of ['page.html', 'page.js']) writeFileSync(join(target, DIR, file), readFileSync(new URL(file, INJECT)))
  writeRecord(files)

  const own = (manifest.content_scripts ?? []).flatMap((c) => c.matches ?? [])
  const where = [...new Set(matches.length ? matches : own.length ? own : ['http://localhost/*', 'http://127.0.0.1/*'])]
  const dev = {
    ...manifest,
    version_name: `${manifest.version_name ?? manifest.version}-dev (${build.slice(0, 16).replace('T', ' ')} UTC)`,
    content_scripts: [...(manifest.content_scripts ?? []), { matches: where, js: [`${DIR}/content.js`], run_at: 'document_start' }],
    web_accessible_resources: [
      ...(manifest.web_accessible_resources ?? []),
      { matches: [...new Set(where.map(toOrigin))], resources: [`${DIR}/page.html`] },
    ],
  }
  // 새로고침을 맡는 페이지는 웹 페이지 안의 보이지 않는 틀로 열린다 — 확장이 이를 막아 두었으면 개발용에서만 푼다.
  const csp = manifest.content_security_policy?.extension_pages
  if (/frame-ancestors/i.test(csp ?? '')) {
    const rest = csp.split(';').filter((d) => !/^\s*frame-ancestors\b/i.test(d)).join(';')
    dev.content_security_policy = { ...manifest.content_security_policy, extension_pages: rest.trim() || undefined }
  }
  writeFileSync(join(target, 'manifest.json'), JSON.stringify(dev, null, 2) + '\n')
  return { target, matches: where, ...config }
}

/** 스토어로 나갈 폴더나 zip 에 개발용 흔적이 남았는지 본다. 돌려주는 목록이 비어야 통과다. */
export function check(path) {
  const target = resolve(path)
  const files = statSync(target).isDirectory()
    ? new Map(listFiles(target).map((f) => [f, readFileSync(join(target, f))]))
    : readZip(readFileSync(target))
  if (!files.has('manifest.json')) throw new Error(`맨 위에 manifest.json 이 없어 확장인지 알 수 없다: ${target}`)

  const found = []
  for (const [name, data] of files) {
    if (name.toLowerCase().split('/').includes(DIR)) found.push(`${name}: 개발용 파일`)
    else if (data.includes(MARK) || data.includes(ATTRIBUTE)) found.push(`${name}: 개발용 코드`)
  }
  const manifest = parseManifest(files.get('manifest.json').toString('utf8'))
  if (JSON.stringify(manifest).toLowerCase().includes(`${DIR}/`)) found.push('manifest.json: 개발용 파일을 가리킨다')
  if (/-dev\b/.test(manifest.version_name ?? '')) found.push('manifest.json: version_name 이 개발용이다')
  return found
}
