import { mkdir, readFile, rename as moveFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * Appending the author to a document's file name is a destructive operation on
 * the user's own corpus, so it is split into three separately testable steps:
 * plan (read-only, explains every skip), apply (writes a manifest first so a
 * crash or a wrong call can be undone), and undo (replays the manifest
 * backwards). Nothing here touches the knowledge base index; the caller
 * rebuilds it after a successful apply.
 */

const CONFIDENCE_RANK = { high: 3, medium: 2, low: 1, none: 0 }
const INVALID_IN_NAME = /[\\/:*?"<>|\u0000-\u001f]/
// A person's name as it may appear as a suffix: 2–12 汉字/字母, optional ·
// (居中点) or • as in 翻译过来的外文名. Anything else is a mis-detection.
const NAME_SHAPE = /^[\u4e00-\u9fa5A-Za-z·•]{2,12}$/
// Windows refuses these bare names as file names even with an extension.
const RESERVED = new Set(['con', 'prn', 'aux', 'nul', 'clock$'])

export function isAuthorName(value) {
  const name = String(value ?? '').trim()
  if (name === '') return false
  if (!NAME_SHAPE.test(name)) return false
  if (INVALID_IN_NAME.test(name)) return false
  if (RESERVED.has(name.toLowerCase())) return false
  return true
}

/** `讲话.docx` + `蓝绍敏` → `讲话_蓝绍敏.docx` (extension untouched). */
export function suffixFileName(fileName, author) {
  const extension = path.extname(fileName)
  const base = extension ? fileName.slice(0, -extension.length) : fileName
  return `${base}_${author}${extension}`
}

function normalizeRelative(value) {
  return String(value ?? '').split(/[\\/]+/).join('/')
}

function rankOf(confidence) {
  return CONFIDENCE_RANK[confidence] ?? 0
}

/**
 * Build the rename list without touching the disk.
 *
 * Every row that cannot be renamed safely becomes an `action:'skip'` entry with
 * a human-readable reason, so the panel can show exactly what will happen and
 * why the rest stays put.
 */
export async function planAuthorSuffix({
  rows = [],
  rootsByLibrary = {},
  minConfidence = 'high',
  exists = async (absolutePath) => {
    try {
      await stat(absolutePath)
      return true
    } catch {
      return false
    }
  },
} = {}) {
  const floor = minConfidence === 'all' ? 0 : rankOf(minConfidence)
  const items = []
  const planned = new Map()
  const byReason = new Map()

  const ordered = [...rows].sort((left, right) => {
    const led = String(left.libraryId ?? '')
    const red = String(right.libraryId ?? '')
    if (led !== red) return led.localeCompare(red)
    return String(left.path ?? '').localeCompare(String(right.path ?? ''), 'zh-Hans-CN')
  })

  for (const row of ordered) {
    const author = String(row.author ?? '').trim()
    const libraryId = String(row.libraryId ?? '')
    const from = normalizeRelative(row.path)
    const root = rootsByLibrary[libraryId] ?? rootsByLibrary[String(row.libraryName ?? '')] ?? ''
    const base = { libraryId, libraryName: row.libraryName ?? '', path: from, author, confidence: row.confidence ?? 'none' }

    const skip = (reason) => {
      items.push({ ...base, action: 'skip', reason })
      byReason.set(reason, (byReason.get(reason) ?? 0) + 1)
    }

    if (from === '') {
      skip('缺少文件路径')
      continue
    }
    if (author === '') {
      skip('作者未识别')
      continue
    }
    if (rankOf(base.confidence) < floor) {
      skip(`置信度不足（${base.confidence}）`)
      continue
    }
    if (!isAuthorName(author)) {
      skip('作者名不像人名')
      continue
    }
    if (!root) {
      skip('找不到这个库的根目录')
      continue
    }
    const fileName = path.posix.basename(from)
    const extension = path.posix.extname(fileName)
    const stem = extension ? fileName.slice(0, -extension.length) : fileName
    if (stem.endsWith(`_${author}`)) {
      skip('文件名里已经有作者后缀')
      continue
    }
    const to = suffixFileName(fileName, author)
    const directory = path.posix.dirname(from)
    const targetRelative = directory === '.' || directory === '' ? to : `${directory}/${to}`
    const key = `${libraryId}|${targetRelative.toLowerCase()}`
    if (planned.has(key)) {
      skip(`改名后会与「${planned.get(key)}」重名`)
      continue
    }
    // eslint-disable-next-line no-await-in-loop
    if (await exists(path.join(root, targetRelative))) {
      skip('目标文件名已经存在')
      continue
    }
    planned.set(key, from)
    items.push({ ...base, action: 'rename', from, to: targetRelative })
  }

  const renames = items.filter((item) => item.action === 'rename')
  const authors = [...new Set(renames.map((item) => item.author))]
  return {
    items,
    stats: {
      total: items.length,
      rename: renames.length,
      skip: items.length - renames.length,
      authors: authors.length,
      byReason: [...byReason.entries()].map(([reason, count]) => ({ reason, count })).sort((left, right) => right.count - left.count),
    },
  }
}

function stamp(date = new Date()) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

async function writeManifest(file, manifest) {
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
}

/**
 * Move the files. The manifest is written *before* the first rename, so an
 * interrupted batch can still be rolled back by reading it.
 */
export async function applyAuthorSuffix({ items = [], rootsByLibrary = {}, manifestDir = '', now = new Date() } = {}) {
  if (!manifestDir) {
    const error = new Error('缺少重命名记录目录，无法安全执行。')
    error.status = 400
    throw error
  }
  const pending = items.filter((item) => item?.action === 'rename' && item.from && item.to)
  const manifest = {
    id: `renames-${stamp(now)}`,
    createdAt: now.toISOString(),
    status: 'running',
    items: pending.map((item) => ({
      libraryId: item.libraryId,
      author: item.author,
      from: item.from,
      to: item.to,
      status: 'pending',
    })),
  }
  const file = path.join(manifestDir, `${manifest.id}.json`)
  if (pending.length > 0) await writeManifest(file, manifest)

  for (const [index, item] of pending.entries()) {
    const root = rootsByLibrary[item.libraryId]
    const source = path.join(root, item.from)
    const target = path.join(root, item.to)
    // Re-check at apply time: the plan may be minutes old and the user may have
    // changed things in between.
    let reason = ''
    try {
      const targetExists = await stat(target).then(() => true, () => false)
      const sourceExists = await stat(source).then(() => true, () => false)
      if (!sourceExists) reason = '原文件已经不在了'
      else if (targetExists) reason = '目标文件名已经存在'
      else {
        // eslint-disable-next-line no-await-in-loop
        await moveFile(source, target)
      }
    } catch (error) {
      reason = String(error?.message ?? error)
    }
    manifest.items[index] = {
      ...manifest.items[index],
      status: reason ? 'failed' : 'ok',
      ...(reason ? { reason } : {}),
    }
  }

  manifest.status = 'done'
  manifest.renamed = manifest.items.filter((item) => item.status === 'ok').length
  manifest.failed = manifest.items.filter((item) => item.status === 'failed').length
  if (pending.length > 0) await writeManifest(file, manifest)

  return {
    id: manifest.id,
    file: pending.length > 0 ? file : '',
    renamed: manifest.renamed,
    failed: manifest.failed,
    items: manifest.items,
  }
}

/** Replay one manifest backwards: only entries that really moved are undone. */
export async function undoAuthorSuffix({ file, rootsByLibrary = {} } = {}) {
  const manifest = JSON.parse(await readFile(file, 'utf8'))
  const results = []
  for (const item of manifest.items ?? []) {
    const root = rootsByLibrary[item.libraryId]
    if (!root || !item.from || !item.to) {
      results.push({ ...item, undone: false, reason: '找不到库根目录' })
      continue
    }
    const source = path.join(root, item.to)
    const target = path.join(root, item.from)
    let reason = ''
    try {
      const sourceExists = await stat(source).then(() => true, () => false)
      const targetExists = await stat(target).then(() => true, () => false)
      if (!sourceExists) reason = '改名后的文件已经不在了'
      else if (targetExists) reason = '原来的文件名已经被占用'
      // eslint-disable-next-line no-await-in-loop
      else await moveFile(source, target)
    } catch (error) {
      reason = String(error?.message ?? error)
    }
    results.push({ ...item, undone: reason === '', ...(reason ? { reason } : {}) })
  }
  return {
    id: manifest.id,
    undone: results.filter((item) => item.undone).length,
    failed: results.filter((item) => !item.undone).length,
    items: results,
  }
}
