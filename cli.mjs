#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { apply, check } from './lib.mjs'

const USAGE = `ext-dev-reload apply <확장 폴더> --name <이름> [--out <개발용 폴더>] [--match <주소 패턴>]...
ext-dev-reload check <확장 폴더 | zip>`

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { name: { type: 'string' }, out: { type: 'string' }, match: { type: 'string', multiple: true } },
  })
  const [command, path, ...rest] = positionals
  if (!path || rest.length || !['apply', 'check'].includes(command)) throw new Error(USAGE)

  if (command === 'apply') {
    const r = apply(path, { name: values.name, out: values.out, matches: values.match })
    console.log(`개발용 폴더: ${r.target}
빌드: ${r.build}
신호를 받는 주소: ${r.matches.join('  ')}
새로고침: document.dispatchEvent(new Event('${r.event}'))
확인(탭을 새로 연 뒤): document.documentElement.getAttribute('${r.attribute}')
새 탭에 이 빌드 값이 보일 때까지 신호를 보낸 탭은 닫거나 새로고침하지 않는다 — 신호가 사라질 수 있다`)
  } else {
    const found = check(path)
    if (found.length) throw new Error(`개발용 새로고침 흔적이 있다 — 스토어에 올리면 안 된다: ${path}\n  ${found.join('\n  ')}`)
    console.log(`개발용 새로고침 흔적 없음: ${path}`)
  }
} catch (e) {
  console.error(e.message)
  process.exitCode = 1
}
