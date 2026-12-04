import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createApi } from '../lib/api.js'
import { normalizeConfig } from '../lib/config.js'
import { applyAuthorSuffix, isAuthorName, planAuthorSuffix, suffixFileName, undoAuthorSuffix } from '../lib/rename.js'
import { createStyleGenome } from '../lib/style.js'

const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-rename-'))

let passed = 0
const failures = []
const running = []

function test(name, fn) {
  const task = (async () => {
    try {
      await fn()
      passed += 1
      console.log(`ok   ${name}`)
    } catch (error) {
      failures.push({ name, error })
      console.log(`FAIL ${name}\n     ${error?.message ?? error}`)
    }
  })()
  running.push(task)
  return task
}

async function exists(file) {
  return stat(file).then(() => true, () => false)
}

function fakeLlm() {
  return {
    async listProviders() {
      return []
    },
    async listModels() {
      return []
    },
    stream() {
      return (async function* () {
        yield { type: 'text-delta', text: '{}' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
}

const FILLER = '要坚持问题导向，把工作抓实抓细。'.repeat(8)

async function makeCorpus(dir) {
  await mkdir(path.join(dir, '04-社会建设'), { recursive: true })
  await writeFile(
    path.join(dir, '04-社会建设', '乡村振兴讲话.md'),
    `在全市乡村振兴现场推进会上的讲话\n\n作者：蓝绍敏\n\n${FILLER}`,
    'utf8',
  )
  await writeFile(path.join(dir, '04-社会建设', '没有落款.md'), `没有署名的材料。\n\n${FILLER}`, 'utf8')
  await writeFile(path.join(dir, '04-社会建设', '已带后缀_蓝绍敏.md'), `作者：蓝绍敏\n\n${FILLER}`, 'utf8')
  return dir
}

function fakeLibraries(dir) {
  const options = normalizeConfig({ root: dir, indexDir: path.join(dir, '.dsh-kb'), embedding: { provider: 'none' } })
  const entry = { library: { id: 'lib-a', name: '测试库', root: dir, indexDir: options.indexDir }, kb: { options } }
  const rebuilt = []
  return {
    rebuilt,
    list: () => [{ ...entry.library }],
    resolve: (selector) => (selector === undefined || selector === '' || selector === 'all' ? entry : undefined),
    rebuild: async ({ library } = {}) => {
      rebuilt.push(library)
      return { fileCount: 3, durationMs: 1 }
    },
  }
}

await test('rename：后缀只加在扩展名之前，多段文件名与无扩展名都对', async () => {
  assert.equal(suffixFileName('讲话.docx', '蓝绍敏'), '讲话_蓝绍敏.docx')
  assert.equal(suffixFileName('20141218_在全市项目大突破动员大会上的讲话_坚持增量引领.docx', '蓝绍敏'),
    '20141218_在全市项目大突破动员大会上的讲话_坚持增量引领_蓝绍敏.docx')
  assert.equal(suffixFileName('笔记', '叶其发'), '笔记_叶其发')
  assert.equal(suffixFileName('a.b.c.pdf', '张三'), 'a.b.c_张三.pdf')
})

await test('rename：作者名不像人名、含非法字符、保留名都不采信', async () => {
  assert.equal(isAuthorName('蓝绍敏'), true)
  assert.equal(isAuthorName('叶其发'), true)
  assert.equal(isAuthorName('让·保罗'), true)
  assert.equal(isAuthorName(''), false)
  assert.equal(isAuthorName('   '), false)
  assert.equal(isAuthorName('a'), false)
  assert.equal(isAuthorName('党建材料汇编'), true, '2–12 个汉字都算形状合法，语义交给置信度')
  assert.equal(isAuthorName('张/三'), false)
  assert.equal(isAuthorName('张三:'), false)
  assert.equal(isAuthorName('con'), false)
  assert.equal(isAuthorName('这是一篇很长的小标题根本不像一个人的名字'), false, '超过 12 字不当人名')
})

await test('rename：预览把每种跳过原因都说清楚，且不碰磁盘', async () => {
  const dir = await mkdtemp(path.join(root, 'plan-'))
  try {
    await mkdir(path.join(dir, 'a'), { recursive: true })
    await writeFile(path.join(dir, 'a', 'x.md'), 'x', 'utf8')
    await writeFile(path.join(dir, 'a', 'y_张三.md'), 'y', 'utf8')
    await writeFile(path.join(dir, 'a', 'z.md'), 'z', 'utf8')
    await writeFile(path.join(dir, 'a', 'v.md'), 'v', 'utf8')

    const rows = [
      { libraryId: 'lib-a', libraryName: '测试库', path: 'a/x.md', author: '张三', confidence: 'high' },
      { libraryId: 'lib-a', libraryName: '测试库', path: 'a/y_张三.md', author: '张三', confidence: 'high' },
      { libraryId: 'lib-a', libraryName: '测试库', path: 'a/z.md', author: '', confidence: 'none' },
      { libraryId: 'lib-a', libraryName: '测试库', path: 'a/v.md', author: '李四', confidence: 'medium' },
    ]
    const plan = await planAuthorSuffix({ rows, rootsByLibrary: { 'lib-a': dir }, minConfidence: 'high' })
    assert.equal(plan.stats.rename, 1, '只有高置信度且未带后缀的那条会改名')
    assert.equal(plan.stats.skip, 3)
    const reasons = plan.stats.byReason.map((item) => item.reason)
    assert.ok(reasons.includes('作者未识别'), reasons.join('/'))
    assert.ok(reasons.includes('文件名里已经有作者后缀'), reasons.join('/'))
    assert.ok(reasons.some((reason) => reason.startsWith('置信度不足')), reasons.join('/'))
    assert.equal(await exists(path.join(dir, 'a', 'x_张三.md')), false, '预览不能真的改名')

    const loose = await planAuthorSuffix({ rows, rootsByLibrary: { 'lib-a': dir }, minConfidence: 'medium' })
    assert.equal(loose.stats.rename, 2, '放宽到中等置信度后多一条')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('rename：目标文件名被占用时跳过，不覆盖已有文件', async () => {
  const dir = await mkdtemp(path.join(root, 'clash-'))
  try {
    await writeFile(path.join(dir, 'x.md'), 'x', 'utf8')
    await writeFile(path.join(dir, 'x_张三.md'), '别人的', 'utf8')
    const plan = await planAuthorSuffix({
      rows: [{ libraryId: 'lib-a', libraryName: '测试库', path: 'x.md', author: '张三', confidence: 'high' }],
      rootsByLibrary: { 'lib-a': dir },
    })
    assert.equal(plan.stats.rename, 0)
    assert.equal(plan.items[0].reason, '目标文件名已经存在')
    assert.equal(await readFile(path.join(dir, 'x_张三.md'), 'utf8'), '别人的', '已有文件不能被覆盖')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('rename：执行先写记录再移动文件，回滚能把文件名改回去', async () => {
  const dir = await mkdtemp(path.join(root, 'apply-'))
  try {
    await writeFile(path.join(dir, 'a.md'), 'A', 'utf8')
    await writeFile(path.join(dir, 'b.md'), 'B', 'utf8')
    const items = [
      { action: 'rename', libraryId: 'lib-a', author: '张三', from: 'a.md', to: 'a_张三.md' },
      { action: 'rename', libraryId: 'lib-a', author: '李四', from: 'b.md', to: 'b_李四.md' },
      { action: 'skip', libraryId: 'lib-a', author: '', from: 'c.md', reason: '作者未识别' },
    ]
    const manifestDir = path.join(dir, 'renames')
    const applied = await applyAuthorSuffix({ items, rootsByLibrary: { 'lib-a': dir }, manifestDir })
    assert.equal(applied.renamed, 2)
    assert.equal(applied.failed, 0)
    assert.equal(await exists(path.join(dir, 'a.md')), false)
    assert.equal(await readFile(path.join(dir, 'a_张三.md'), 'utf8'), 'A')
    const manifests = await readdir(manifestDir)
    assert.equal(manifests.length, 1, '每次执行都要留一份记录')
    const manifest = JSON.parse(await readFile(path.join(manifestDir, manifests[0]), 'utf8'))
    assert.equal(manifest.status, 'done')
    assert.equal(manifest.renamed, 2)

    const undone = await undoAuthorSuffix({ file: path.join(manifestDir, manifests[0]), rootsByLibrary: { 'lib-a': dir } })
    assert.equal(undone.undone, 2)
    assert.equal(await readFile(path.join(dir, 'a.md'), 'utf8'), 'A')
    assert.equal(await exists(path.join(dir, 'a_张三.md')), false)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('rename：执行时原文件已被删掉的那条记为失败，其余照常', async () => {
  const dir = await mkdtemp(path.join(root, 'partial-'))
  try {
    await writeFile(path.join(dir, 'a.md'), 'A', 'utf8')
    const applied = await applyAuthorSuffix({
      items: [
        { action: 'rename', libraryId: 'lib-a', author: '张三', from: 'a.md', to: 'a_张三.md' },
        { action: 'rename', libraryId: 'lib-a', author: '李四', from: 'gone.md', to: 'gone_李四.md' },
      ],
      rootsByLibrary: { 'lib-a': dir },
      manifestDir: path.join(dir, 'renames'),
    })
    assert.equal(applied.renamed, 1)
    assert.equal(applied.failed, 1)
    assert.equal(applied.items[1].reason, '原文件已经不在了')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('style：按作者改名走完整链路——预览不动盘、执行改名、人工校正跟着搬家、回滚还原', async () => {
  const dir = await mkdtemp(path.join(root, 'corpus-'))
  try {
    await makeCorpus(dir)
    const libraries = fakeLibraries(dir)
    const options = normalizeConfig({ root: dir, indexDir: path.join(dir, '.dsh-kb'), embedding: { provider: 'none' } })
    const style = createStyleGenome({ libraries, getLlm: () => fakeLlm(), options, skillsDir: path.join(dir, 'skills') })

    const index = await style.buildAuthorIndex({ force: true })
    const target = index.documents.find((row) => row.path.endsWith('乡村振兴讲话.md'))
    assert.equal(target.author, '蓝绍敏', '要先能识别出署名')
    assert.equal(target.confidence, 'high')
    const libraryId = target.libraryId

    // 人工改署：改名后这条校正必须跟着搬到新路径，否则下次扫描会丢掉。
    await style.setAuthorOverride({ libraryId, path: target.path, author: '张三' })

    const preview = await style.renameAuthorFiles({ dryRun: true })
    assert.equal(preview.dryRun, true)
    assert.equal(preview.stats.rename, 1, '只有那篇已识别署名、又没带后缀的才改')
    assert.equal(await exists(path.join(dir, '04-社会建设', '乡村振兴讲话.md')), true, '预览不能改名')

    const applied = await style.renameAuthorFiles({ dryRun: false })
    assert.equal(applied.dryRun, false)
    assert.equal(applied.renamed, 1)
    assert.equal(applied.failed, 0)
    assert.equal(await exists(path.join(dir, '04-社会建设', '乡村振兴讲话_张三.md')), true, '人工校正的作者优先')
    assert.equal(await exists(path.join(dir, '04-社会建设', '已带后缀_蓝绍敏.md')), true, '已带后缀的文件原样不动')
    assert.equal(await exists(path.join(dir, '04-社会建设', '没有落款.md')), true, '识别不出作者的文件不动')
    assert.ok(libraries.rebuilt.includes(libraryId), '改完名要重建受影响的库')

    const overrides = JSON.parse(await readFile(path.join(dir, '.dsh-kb', 'style', 'author-overrides.json'), 'utf8'))
    assert.ok(overrides[`${libraryId}|04-社会建设/乡村振兴讲话_张三.md`], '人工校正要迁到新路径')
    assert.equal(overrides[`${libraryId}|04-社会建设/乡村振兴讲话.md`], undefined, '旧路径的记录要清掉')

    const batches = await style.listRenames()
    assert.equal(batches.length, 1)
    assert.equal(batches[0].renamed, 1)

    const undone = await style.undoRenameFiles({ id: batches[0].id })
    assert.equal(undone.undone, 1)
    assert.equal(await exists(path.join(dir, '04-社会建设', '乡村振兴讲话.md')), true)
    assert.equal(await exists(path.join(dir, '04-社会建设', '乡村振兴讲话_张三.md')), false)
    const back = JSON.parse(await readFile(path.join(dir, '.dsh-kb', 'style', 'author-overrides.json'), 'utf8'))
    assert.ok(back[`${libraryId}|04-社会建设/乡村振兴讲话.md`], '回滚后校正记录也要回到旧路径')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await test('api：改名接口默认只预览，撤销缺 id 报 400，记录能列出来', async () => {
  const dir = await mkdtemp(path.join(root, 'api-'))
  try {
    await makeCorpus(dir)
    const libraries = fakeLibraries(dir)
    const options = normalizeConfig({ root: dir, indexDir: path.join(dir, '.dsh-kb'), embedding: { provider: 'none' } })
    const style = createStyleGenome({ libraries, getLlm: () => fakeLlm(), options, skillsDir: path.join(dir, 'skills') })
    await style.buildAuthorIndex({ force: true })
    const api = createApi({
      ctx: {},
      kb: libraries,
      secrets: { available: false, describe: () => ({}) },
      options,
      settings: { available: () => false, save: async () => {} },
      style,
    })

    const preview = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/rename-files', body: {} })
    assert.equal(preview.status, 200, preview.body?.error)
    assert.equal(preview.body.dryRun, true, '不传 dryRun 时只能预览')
    assert.ok(preview.body.stats.rename > 0)
    assert.equal(await exists(path.join(dir, '04-社会建设', '乡村振兴讲话.md')), true)

    const applied = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/rename-files', body: { dryRun: false } })
    assert.equal(applied.status, 200, applied.body?.error)
    assert.ok(applied.body.renamed > 0)

    const list = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/renames', body: {} })
    assert.equal(list.body.renames.length, 1)

    const missing = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/rename-undo', body: {} })
    assert.equal(missing.status, 400, '没有 id 不能撤销')

    const unknown = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/rename-undo', body: { id: 'renames-nope' } })
    assert.equal(unknown.status, 404)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

await Promise.all(running)
console.log(`\n${passed}/${passed + failures.length} passed`)
if (failures.length > 0) process.exitCode = 1
