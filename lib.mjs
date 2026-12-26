import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { readZip } from './zip.mjs'

const DIR = 'ext-dev-reload' // 확장 폴더 안에 덧붙는 자리
const MARK = 'ext-dev-reload:injected' // 덧붙는 파일마다 들어 있는 표식 — check 가 찾는다
const INJECT = new URL('./inject/', import.meta.url)

const readJson = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const isInside = (child, parent) => child === parent || child.startsWith(parent + sep)

// 폴더 안 파일의 상대 경로(항상 '/'). 맨 위의 점 폴더·node_modules 는 확장 내용이 아니라 저장소 살림이라 뺀다.
function listFiles(root, { skip } = {}) {
  const out = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (dir === root && skip && (entry.name.startsWith('.') || entry.name === 'node_modules')) continue
      if (skip && full === skip) continue
      if (entry.isSymbolicLink()) throw new Error(`링크는 복사하지 않는다: ${full}`)
      if (entry.isDirectory()) walk(full)
      else out.push(relative(root, full).replaceAll(sep, '/'))
    }
  }
  walk(root)
  return out.sort()
}

// 매니페스트가 가리키는 파일이 하나라도 없으면 크롬은 새로고침 때 확장을 내려 버린다.
// 그러면 신호를 받을 확장이 사라져 사람이 다시 올려야 하므로, 덧붙이기 전에 막는다.
function assertLoadable(root, manifest) {
  if (manifest.manifest_version !== 3) throw new Error('Manifest V3 확장만 다룬다')
  const icons = (value) => (typeof value === 'string' ? [value] : Object.values(value ?? {}))
  const wanted = [
    manifest.background?.service_worker,
    manifest.action?.default_popup,
    manifest.options_page,
    manifest.options_ui?.page,
    manifest.side_panel?.default_path,
    ...icons(manifest.icons),
    ...icons(manifest.action?.default_icon),
    ...(manifest.content_scripts ?? []).flatMap((c) => [...(c.js ?? []), ...(c.css ?? [])]),
  ].filter(Boolean)
  const missing = wanted.map((p) => p.replace(/[?#].*$/, '').replace(/^\//, '')).filter((p) => !existsSync(join(root, p)))
  if (missing.length) throw new Error(`매니페스트가 가리키는 파일이 없다: ${[...new Set(missing)].join(', ')}`)
}

function isTracked(file) {
  try {
    execFileSync('git', ['-C', dirname(file), 'ls-files', '--error-unmatch', '--', file], { stdio: 'ignore' })
    return true
  } catch {
    return existsSync(join(dirname(file), '.git'))
  }
}

// web_accessible_resources 의 matches 는 경로가 '/*' 여야 한다.
const toOrigin = (pattern) => pattern.replace(/^([^:]+:\/\/[^/]*)\/.*$/, '$1/*')

/**
 * 빌드가 끝난 확장 폴더를 개발용으로 만든다.
 * out 이 없으면 source 를 그 자리에서 바꾸고, 있으면 out 을 source 의 사본으로 맞춘 뒤 바꾼다.
 */
export function apply(sourceDir, { name, out, matches = [], now = new Date() }) {
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name ?? '')) throw new Error('--name 은 영문 소문자·숫자·하이픈으로 적는다 (예: bookmark-atlas)')
  const source = resolve(sourceDir)
  const manifestPath = join(source, 'manifest.json')
  if (!existsSync(manifestPath)) throw new Error(`manifest.json 이 없다: ${source}`)
  if (existsSync(join(source, DIR))) throw new Error(`이미 개발용으로 바꾼 폴더다 — 다시 빌드한 뒤 실행한다: ${source}`)
  const manifest = readJson(manifestPath)
  assertLoadable(source, manifest)

  const target = out ? resolve(out) : source
  if (out && (target === source || isInside(source, target))) throw new Error('--out 은 원본 폴더나 그 상위 폴더일 수 없다')
  if (!out && isTracked(manifestPath)) throw new Error('git 이 관리하는 소스 폴더는 그 자리에서 바꾸지 않는다 — --out <폴더> 를 준다')
  if (out && existsSync(target) && readdirSync(target).length) {
    const marker = join(target, DIR, 'build.json')
    if (!existsSync(marker)) throw new Error(`이 도구가 만든 폴더가 아니라 덮어쓰지 않는다: ${target}`)
    const owner = readJson(marker).name
    if (owner !== name) throw new Error(`다른 확장(${owner})의 개발용 폴더다: ${target}`)
  }

  const files = listFiles(source, { skip: out ? target : undefined })
  const hash = createHash('sha256')
  for (const file of files) hash.update(file).update('\0').update(readFileSync(join(source, file))).update('\0')
  const build = `${now.toISOString()} ${hash.digest('hex').slice(0, 12)}`

  if (out) {
    mkdirSync(target, { recursive: true })
    // 매니페스트는 맨 마지막에 쓴다 — 복사 도중 멈춰도 크롬이 보는 것은 옛 매니페스트다.
    for (const file of files.filter((f) => f !== 'manifest.json')) {
      mkdirSync(dirname(join(target, file)), { recursive: true })
      copyFileSync(join(source, file), join(target, file))
    }
    writeFileSync(join(target, '.gitignore'), '*\n')
    const keep = new Set([...files, '.gitignore'])
    for (const old of listFiles(target)) if (!keep.has(old) && !old.startsWith(DIR + '/')) rmSync(join(target, old))
  }

  const config = { attribute: `data-dev-reload-${name}`, event: `dev-reload:${name}`, build }
  mkdirSync(join(target, DIR), { recursive: true })
  const content = readFileSync(new URL('content.js', INJECT), 'utf8').replace('__CONFIG__', () => JSON.stringify(config))
  writeFileSync(join(target, DIR, 'content.js'), content)
  for (const file of ['page.html', 'page.js']) copyFileSync(new URL(file, INJECT), join(target, DIR, file))
  writeFileSync(join(target, DIR, 'build.json'), JSON.stringify({ mark: MARK, name, ...config }, null, 2) + '\n')

  const own = (manifest.content_scripts ?? []).flatMap((c) => c.matches ?? [])
  const where = [...new Set(matches.length ? matches : own.length ? own : ['http://localhost/*', 'http://127.0.0.1/*'])]
  const stamp = build.slice(0, 16).replace('T', ' ')
  const dev = {
    ...manifest,
    version_name: `${manifest.version_name ?? manifest.version}-dev (${stamp} UTC)`,
    content_scripts: [...(manifest.content_scripts ?? []), { matches: where, js: [`${DIR}/content.js`], run_at: 'document_start' }],
    web_accessible_resources: [
      ...(manifest.web_accessible_resources ?? []),
      { matches: [...new Set(where.map(toOrigin))], resources: [`${DIR}/page.html`] },
    ],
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
    if (name.split('/').includes(DIR)) found.push(`${name}: 개발용 파일`)
    else if (data.includes(MARK)) found.push(`${name}: 개발용 코드`)
  }
  const text = files.get('manifest.json').toString('utf8').replace(/^\uFEFF/, '')
  if (text.includes(`${DIR}/`)) found.push('manifest.json: 개발용 파일을 가리킨다')
  if (/-dev\b/.test(JSON.parse(text).version_name ?? '')) found.push('manifest.json: version_name 이 개발용이다')
  return found
}
