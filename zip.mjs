import { inflateRawSync } from 'node:zlib'

// 스토어 제출 zip 을 읽기만 한다. 모르는 형식이면 빈 결과 대신 오류를 낸다 — 못 읽은 것을 「깨끗함」으로 보고하지 않기 위해서다.
export function readZip(buf) {
  let end = buf.length - 22
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end--
  if (end < 0) throw new Error('zip 파일이 아니다')
  const count = buf.readUInt16LE(end + 10)
  let at = buf.readUInt32LE(end + 16)
  if (count === 0xffff || at === 0xffffffff) throw new Error('zip64 는 읽지 못한다')

  const files = new Map()
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error('zip 목록이 깨졌다')
    const flags = buf.readUInt16LE(at + 8)
    const method = buf.readUInt16LE(at + 10)
    const size = buf.readUInt32LE(at + 20)
    const nameLength = buf.readUInt16LE(at + 28)
    const local = buf.readUInt32LE(at + 42)
    const name = buf.toString('utf8', at + 46, at + 46 + nameLength).replaceAll('\\', '/').replace(/^(\.\/)+/, '')
    at += 46 + nameLength + buf.readUInt16LE(at + 30) + buf.readUInt16LE(at + 32)
    if (!name || name.endsWith('/')) continue
    if (files.has(name)) throw new Error(`같은 이름이 두 번 들어 있다: ${name}`)
    if (flags & 1) throw new Error(`암호가 걸린 파일: ${name}`)
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error(`zip 항목이 깨졌다: ${name}`)
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const data = buf.subarray(start, start + size)
    if (method !== 0 && method !== 8) throw new Error(`모르는 압축 방식 ${method}: ${name}`)
    files.set(name, method === 8 ? inflateRawSync(data) : data)
  }
  return files
}
