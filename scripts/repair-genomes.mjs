#!/usr/bin/env node
/**
 * Regenerate a saved genome's Markdown from its structured fields when the
 * model's answer was cut off mid-sentence (see markdownLooksComplete()).
 *
 *   node scripts/repair-genomes.mjs [--dir <style dir>] [--dry]
 *
 * Default style dir is the first library's indexDir => <root>/.dsh-kb/style.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { markdownFromStructured, markdownLooksComplete, normalizeStructured } from '../lib/style.js'

const args = process.argv.slice(2)
const dry = args.includes('--dry')
const dirIndex = args.indexOf('--dir')
const target = dirIndex >= 0 ? args[dirIndex + 1] : 'F:\\领导讲话知识库\\.dsh-kb\\style'

const entries = await readdir(target, { withFileTypes: true }).catch(() => [])
const records = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.json') && entry.name.startsWith('genome-'))
let repaired = 0
for (const entry of records) {
  const jsonPath = path.join(target, entry.name)
  const record = JSON.parse(await readFile(jsonPath, 'utf8'))
  const mdPath = record.file ?? path.join(target, `${record.id}.md`)
  const current = await readFile(mdPath, 'utf8').catch(() => '')
  const structured = normalizeStructured(record.structured ?? {})
  const complete = markdownLooksComplete(current, structured)
  if (complete && current.trim()) {
    console.log(`ok      ${record.id}  ${current.trim().length} 字`)
    continue
  }
  const rebuilt = markdownFromStructured(structured)
  if (!rebuilt) {
    console.log(`skip    ${record.id}  没有可重建的字段`)
    continue
  }
  repaired += 1
  console.log(`修复    ${record.id}  ${current.trim().length} → ${rebuilt.trim().length} 字`)
  if (dry) continue
  await writeFile(mdPath, `${rebuilt.trim()}\n`, 'utf8')
  record.chars = rebuilt.length
  await writeFile(jsonPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
}

const indexName = entries.find((entry) => entry.isFile() && /index.*\.json$/i.test(entry.name))?.name
if (indexName && !dry) {
  const indexPath = path.join(target, indexName)
  const index = JSON.parse(await readFile(indexPath, 'utf8').catch(() => '{}'))
  if (Array.isArray(index.genomes)) {
    for (const item of index.genomes) {
      const recordPath = path.join(target, `${item.id}.json`)
      const record = JSON.parse(await readFile(recordPath, 'utf8').catch(() => '{}'))
      if (record.chars) item.chars = record.chars
    }
    await writeFile(indexPath, `${JSON.stringify(index, null, 2)}\n`, 'utf8')
  }
}

console.log(`\n共 ${records.length} 份基因，${dry ? '待修复' : '已修复'} ${repaired} 份。`)
