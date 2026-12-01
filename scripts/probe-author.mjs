import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { extractDocxMeta, extractDocxText } from 'file:///D:/DSH/local-kb/lib/docx.js'

const root = 'F:\\领导讲话知识库'
const files = []
const walk = (dir) => {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walk(full)
    else if (e.name.toLowerCase().endsWith('.docx')) files.push(full)
  }
}
walk(root)
const sample = files.filter((_, i) => i % 10 === 0).slice(0, 95)
const creators = new Map()
let withCreator = 0
for (const f of sample) {
  const meta = extractDocxMeta(readFileSync(f))
  if (meta.creator) withCreator++
  const key = meta.creator || '(空)'
  creators.set(key, (creators.get(key) ?? 0) + 1)
}
console.log('sampled:', sample.length, 'with creator:', withCreator)
console.log([...creators.entries()].sort((a,b)=>b[1]-a[1]).slice(0, 12))
