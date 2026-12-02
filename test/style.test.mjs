import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { createApi } from '../lib/api.js'
import { normalizeConfig } from '../lib/config.js'
import {
  createStyleGenome,
  buildBatchPrompt,
  buildMergePrompt,
  buildTree,
  detectAuthor,
  matchDirectory,
  markdownFromStructured,
  markdownLooksComplete,
  mergeNotesLocally,
  normalizeStructured,
  plausibleName,
  salvageJson,
  sampleEvenly,
} from '../lib/style.js'
import { createToolDefinitions } from '../lib/tools.js'
import { crc32 } from '../lib/zip.js'
import { inflateRawSync } from 'node:zlib'

/** Walk a zip's local headers so the test proves the archive really unpacks. */
function unzipLocalEntries(buffer) {
  const entries = new Map()
  let offset = 0
  while (offset + 4 <= buffer.length && buffer.readUInt32LE(offset) === 0x04034b50) {
    const method = buffer.readUInt16LE(offset + 8)
    const crc = buffer.readUInt32LE(offset + 14)
    const compressed = buffer.readUInt32LE(offset + 18)
    const size = buffer.readUInt32LE(offset + 22)
    const nameLength = buffer.readUInt16LE(offset + 26)
    const extraLength = buffer.readUInt16LE(offset + 28)
    const nameStart = offset + 30
    const name = buffer.toString('utf8', nameStart, nameStart + nameLength)
    const dataStart = nameStart + nameLength + extraLength
    const data = buffer.subarray(dataStart, dataStart + compressed)
    const raw = method === 8 ? inflateRawSync(data) : Buffer.from(data)
    assert.equal(raw.length, size, `${name} 的解压长度`)
    assert.equal(crc32(raw), crc, `${name} 的 CRC`)
    entries.set(name, raw.toString('utf8'))
    offset = dataStart + compressed
  }
  return entries
}

let passed = 0
const failures = []
// Call sites do not await test(); collect the promises so the summary line can
// never print before the last case has finished.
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

const SIGNED = `在全市乡村振兴现场推进会上的讲话\n\n郭锡文\n（2021年3月5日）\n\n同志们：今天我们在霞浦开这个会。`

async function makeLibrary(root) {
  await mkdir(path.join(root, '04-社会建设', '乡村振兴'), { recursive: true })
  await mkdir(path.join(root, '02-政治建设'), { recursive: true })
  const filler = '要坚持问题导向，把工作抓实抓细。'.repeat(10)
  await writeFile(
    path.join(root, '04-社会建设', '乡村振兴', 'a.md'),
    `${SIGNED}\n\n一是产业兴旺，二是生态宜居。\n\n${filler}`,
    'utf8',
  )
  await writeFile(
    path.join(root, '02-政治建设', 'b.md'),
    `党建材料\n\n作者：蓝绍敏\n\n要发挥党建引领作用。\n\n${filler}`,
    'utf8',
  )
  await writeFile(path.join(root, '02-政治建设', 'c.md'), `没有署名的材料。\n\n${filler}`, 'utf8')
  return root
}

function fakeLibraries(root) {
  const options = normalizeConfig({
    root,
    indexDir: path.join(root, '.dsh-kb'),
    embedding: { provider: 'none' },
  })
  // Mirrors lib/libraries.js: `list()` hands out display copies without the
  // knowledge base instance; `resolve()` returns the { library, kb } entry.
  const entry = { library: { id: 'lib-a', name: '测试库', root, indexDir: options.indexDir }, kb: { options } }
  const entries = new Map([[entry.library.id, entry]])
  return {
    list: () => [...entries.values()].map(({ library }) => ({ ...library })),
    resolve: (selector) => (selector === undefined || selector === '' || selector === 'all' ? entry : entries.get(selector)),
  }
}

function fakeLlm(reply) {
  return {
    async listProviders() {
      return [{ provider: 'mock-provider', name: 'Mock' }]
    },
    async listModels() {
      return [{ id: 'mock-model', displayName: 'Mock Model' }]
    },
    stream() {
      return (async function* () {
        yield { type: 'text-delta', text: reply }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
}

const BATCH_REPLY = JSON.stringify({
  sentence: '平均句长 30 字',
  paragraph: '一段 3–5 句',
  structure: '三段式',
  titles: '四字短语',
  rhetoric: '排比为主',
  numbers: '数据带年份',
  lexicon: '抓手、闭环',
  taboo: '不用网络语',
  samples: ['要坚持问题导向。'],
})

const MERGE_REPLY = `${JSON.stringify({
  sentence: '平均句长 28–35 字',
  paragraph: '一段 3–5 句，先总后分',
  structure: '开头引题、三层并列、结尾收束',
  titles: '四字短语，排比成组',
  rhetoric: '排比 + 引用',
  numbers: '口径带年份',
  lexicon: '抓手、闭环',
  taboo: '不用网络热词',
  samples: ['要坚持问题导向，把工作抓实抓细。'],
  oneLine: '机关指令型、排比推进',
})}
---
## 文风画像

机关指令型、排比推进。

## 句子与节奏

平均句长 28–35 字。
`

await test('作者署名：认「姓名（日期）」「作者：姓名」，跳过黑名单，标注来源', () => {
  const dated = detectAuthor({ relativePath: 'a.md', text: SIGNED })
  assert.equal(dated.name, '郭锡文')
  assert.equal(dated.confidence, 'high')
  assert.ok(['署名', '签名+日期'].includes(dated.basis))
  const byAuthor = detectAuthor({ relativePath: 'b.md', text: `作者：蓝绍敏\n\n正文` })
  assert.equal(byAuthor.name, '蓝绍敏')
  const stop = detectAuthor({ relativePath: 'c.md', text: '主要做法\n发言提纲\n正文内容' })
  assert.equal(stop, undefined)
  const seeded = detectAuthor({ relativePath: 'd.md', text: '正文里提到张永宁三次', seedNames: ['张永宁'] })
  assert.equal(seeded, undefined) // 正文提及不再单独算作者
})

await test('作者：目录名不再当人名，汇编与简历字段不误判', () => {
  // 网评文章/乡村振兴 这类四字目录是栏目，不是作者
  assert.equal(detectAuthor({ relativePath: '03-文化建设/网评文章/x.md', text: '正文。' }), undefined)
  // 明确带下划线的人名目录仍可用
  const folder = detectAuthor({ relativePath: '03-文化建设/学习心得与培训体会/蓝绍敏_/x.md', text: '正文。' })
  assert.equal(folder?.name, '蓝绍敏')
  // 简历字段不能被当成人名
  assert.equal(detectAuthor({ relativePath: 'x/x.md', text: '出生\n籍贯\n正文内容' }), undefined)
  // 汇编资料没有单一作者
  assert.equal(
    detectAuthor({ relativePath: '07-素材金句/素材金句/公文写作（40万字，思路宝典，学员版）.docx', text: '作者：张三\n正文' }),
    undefined,
  )
})

await test('作者：候选名过滤（栏目词、以…开头、简历字段一律排除）', () => {
  for (const word of ['网评文章', '乡村振兴', '述责述廉', '某市材料', '活动致辞', '以习近平', '以胡锦涛', '有的', '最满', '出生', '福建省']) {
    assert.equal(plausibleName(word), false, word)
  }
  for (const name of ['叶其发', '蓝绍敏', '郑忠辉', '梁伟新']) {
    assert.equal(plausibleName(name), true, name)
  }
  // 「名字单独一行 + 下一行日期」仍要能认出来
  const signed = detectAuthor({ relativePath: 'x/x.md', text: '郭锡文\n（2021年3月5日）\n正文' })
  assert.equal(signed?.name, '郭锡文')
  assert.equal(signed?.confidence, 'high')
})

await test('均匀抽样：不超上限、保序、不重复', () => {
  const items = Array.from({ length: 100 }, (_, index) => index)
  const picked = sampleEvenly(items, 10)
  assert.equal(picked.length, 10)
  assert.deepEqual([...picked].sort((a, b) => a - b), picked)
  assert.equal(sampleEvenly(items, 0).length, 100) // 0 = 不限，取全部
  assert.equal(sampleEvenly([1, 2], 5).length, 2)
})

await test('目录树与路径匹配：按层聚合计数，前缀匹配带边界', () => {
  const tree = buildTree([
    { path: '04-社会建设/乡村振兴/a.md' },
    { path: '04-社会建设/乡村振兴/b.md' },
    { path: '02-政治建设/c.md' },
  ])
  const social = tree.find((node) => node.path === '04-社会建设')
  assert.equal(social.count, 2)
  assert.equal(social.depth, 1)
  assert.equal(matchDirectory('04-社会建设/乡村振兴/a.md', '04-社会建设'), true)
  assert.equal(matchDirectory('04-社会建设X/a.md', '04-社会建设'), false)
  assert.equal(matchDirectory('x.md', ''), true)
})

await test('蒸馏 + 保存 + 读回 + 写成技能（含真实文件）', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-'))
  try {
    await makeLibrary(root)
    const libraries = fakeLibraries(root)
    const replies = [BATCH_REPLY, BATCH_REPLY, MERGE_REPLY]
    let index = 0
    const llm = {
      async listProviders() {
        return [{ provider: 'mock-provider', name: 'Mock' }]
      },
      async listModels() {
        return [{ id: 'mock-model' }]
      },
      stream(options) {
        // Batches now run concurrently, so pick the reply from the prompt instead
        // of from call order.
        const prompt = JSON.stringify(options?.messages ?? '')
        const reply = prompt.includes('分批提炼得到的写作特征')
          ? MERGE_REPLY
          : replies[Math.min(index, replies.length - 1)]
        index += 1
        return (async function* () {
          yield { type: 'text-delta', text: reply }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    }
    const skillsDir = path.join(root, 'skills')
    const style = createStyleGenome({
      libraries,
      getLlm: () => llm,
      options: normalizeConfig({ root, embedding: { provider: 'none' }, style: { batchSize: 2 } }),
      skillsDir,
    })
    const started = style.startDistill({ mode: 'all', provider: 'mock-provider', model: 'mock-model' })
    let view
    for (let attempt = 0; attempt < 200; attempt += 1) {
      view = style.viewJob(started.id)
      if (view.status !== 'running') break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.equal(view.status, 'done', view.error)
    assert.equal(view.result.corpus.docs, 3)
    assert.equal(view.result.corpus.batches, 2)
    assert.match(view.result.markdown, /## 文风画像/)
    assert.equal(view.result.oneLine, '机关指令型、排比推进')

    const record = await style.saveGenome({
      markdown: view.result.markdown,
      structured: view.result.structured,
      oneLine: view.result.oneLine,
      title: view.result.oneLine,
      corpus: view.result.corpus,
      model: view.result.model,
    })
    assert.match(record.id, /^genome-/)
    const saved = await readFile(record.file, 'utf8')
    assert.match(saved, /## 句子与节奏/)
    const listed = await style.listGenomes()
    assert.equal(listed.length, 1)
    const read = await style.readGenome(record.id)
    assert.match(read.markdown, /机关指令型/)

    const applied = await style.applySkill({ id: record.id })
    assert.equal(applied.skill, 'wenfeng-jiyin')
    const skill = await readFile(applied.file, 'utf8')
    assert.match(skill, /^---\nname: wenfeng-jiyin/m)
    assert.match(skill, /whenToUse:/)
    assert.match(skill, /使用边界/)
    assert.match(skill, /机关指令型/)

    await style.deleteGenome(record.id)
    assert.equal((await style.listGenomes()).length, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('蒸馏：多批并发跑，且合并时按批次顺序', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-'))
  try {
    await makeLibrary(root)
    // Six documents → six batches of one, so concurrency is actually exercised.
    for (let index = 0; index < 3; index += 1) {
      await writeFile(
        path.join(root, '02-政治建设', `extra-${index}.md`),
        `作者：张永宁\n\n材料 ${index} 的正文。${'要坚持问题导向，把工作抓实抓细。'.repeat(8)}`,
        'utf8',
      )
    }
    const libraries = fakeLibraries(root)
    let active = 0
    let maxActive = 0
    let mergePrompt = ''
    const llm = {
      async listProviders() {
        return [{ provider: 'mock-provider', name: 'Mock' }]
      },
      async listModels() {
        return [{ id: 'mock-model' }]
      },
      async *stream(options) {
        const prompt = JSON.stringify(options?.messages ?? '')
        active += 1
        maxActive = Math.max(maxActive, active)
        try {
          await new Promise((resolve) => setTimeout(resolve, 15))
          if (prompt.includes('分批提炼得到的写作特征')) {
            mergePrompt = prompt
            yield { type: 'text-delta', text: MERGE_REPLY }
          } else {
            yield { type: 'text-delta', text: BATCH_REPLY }
          }
          yield { type: 'finish', reason: { kind: 'stop' } }
        } finally {
          active -= 1
        }
      },
    }
    const style = createStyleGenome({
      libraries,
      getLlm: () => llm,
      options: normalizeConfig({
        root,
        embedding: { provider: 'none' },
        style: { batchSize: 1, concurrency: 3 },
      }),
      skillsDir: path.join(root, 'skills'),
    })
    const started = style.startDistill({ mode: 'all', provider: 'mock-provider', model: 'mock-model' })
    let view
    for (let attempt = 0; attempt < 400; attempt += 1) {
      view = style.viewJob(started.id)
      if (view.status !== 'running') break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.equal(view.status, 'done', view.error)
    assert.equal(view.result.corpus.batches, 6)
    assert.ok(maxActive >= 2, `批次应并发执行，实际最大并发 ${maxActive}`)
    // The merge prompt numbers the batches in the original order.
    assert.match(mergePrompt, /批次 1/)
    assert.match(mergePrompt, /批次 6/)
    assert.ok(mergePrompt.indexOf('批次 1') < mergePrompt.indexOf('批次 6'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

const TRUNCATED_MERGE_REPLY = `${JSON.stringify({
  sentence: '平均句长 28–35 字，短句收束。',
  paragraph: '一段 3–5 句，先总后分。',
  structure: '开头引题、三层并列、结尾收束。',
  titles: '四字短语，排比成组。',
  rhetoric: '排比 + 引用。',
  numbers: '口径带年份。',
  lexicon: '抓手、闭环。',
  taboo: '不用网络热词。',
  samples: ['要坚持问题导向，把工作抓实抓细。'],
  oneLine: '机关指令型、排比推进',
})}
---
## 文风画像

机关指令型、排比推进。

## 句子与节奏

- 常用节奏模板：短提领（8—18字）+ 长展开（25—40字）+ 短落点（8—18字）；或“长—短—短”，用`

await test('蒸馏：模型把 Markdown 写断了，就用结构化字段补全（不存半句话）', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-'))
  try {
    await makeLibrary(root)
    const libraries = fakeLibraries(root)
    const llm = {
      async listProviders() {
        return [{ provider: 'mock-provider', name: 'Mock' }]
      },
      async listModels() {
        return [{ id: 'mock-model' }]
      },
      async *stream(options) {
        const prompt = JSON.stringify(options?.messages ?? '')
        yield { type: 'text-delta', text: prompt.includes('分批提炼得到的写作特征') ? TRUNCATED_MERGE_REPLY : BATCH_REPLY }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    }
    const style = createStyleGenome({
      libraries,
      getLlm: () => llm,
      options: normalizeConfig({ root, embedding: { provider: 'none' }, style: { batchSize: 2 } }),
      skillsDir: path.join(root, 'skills'),
    })
    const started = style.startDistill({ mode: 'all', provider: 'mock-provider', model: 'mock-model' })
    let view
    for (let attempt = 0; attempt < 200; attempt += 1) {
      view = style.viewJob(started.id)
      if (view.status !== 'running') break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.equal(view.status, 'done', view.error)
    const markdown = view.result.markdown
    // 断掉的 Markdown 只有 2 个二级标题，补全后应该是完整的十节
    assert.ok((markdown.match(/^##\s/gm) ?? []).length >= 6, markdown)
    assert.ok(!markdown.trimEnd().endsWith('用'), markdown.slice(-40))
    assert.match(markdown, /## 明确禁止/)
    assert.match(markdown, /## 原文范句库/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('多份基因合并写成一份技能（含取舍规则与顺序）', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-'))
  try {
    await makeLibrary(root)
    const libraries = fakeLibraries(root)
    const options = normalizeConfig({ root, embedding: { provider: 'none' } })
    const style = createStyleGenome({
      libraries,
      getLlm: () => fakeLlm(BATCH_REPLY),
      options,
      skillsDir: path.join(root, 'skills'),
    })
    const first = await style.saveGenome({ markdown: '## 文风画像\n机关指令型。', oneLine: '公文风', title: '公文风基因' })
    const second = await style.saveGenome({ markdown: '## 文风画像\n口语宣讲型。', oneLine: '口语风', title: '讲话风基因' })
    const applied = await style.applySkill({ ids: [first.id, second.id] })
    assert.equal(applied.genomes.length, 2)
    const skill = await readFile(applied.file, 'utf8')
    assert.match(skill, /^---\nname: wenfeng-jiyin/m)
    assert.match(skill, /文风基因与行文范式（合集）/)
    assert.match(skill, /## 生效的基因/)
    assert.match(skill, /1\. 公文风基因——公文风/)
    assert.match(skill, /2\. 讲话风基因——口语风/)
    assert.match(skill, /多份基因同时生效时怎么取舍/)
    assert.match(skill, /## 基因 1：公文风基因/)
    assert.match(skill, /## 基因 2：讲话风基因/)
    assert.match(skill, /机关指令型/)
    assert.match(skill, /口语宣讲型/)
    assert.match(skill, /使用边界/)
    // 顺序决定优先级：把 second 提到第一位
    const swapped = await style.applySkill({ ids: [second.id, first.id] })
    const swappedSkill = await readFile(swapped.file, 'utf8')
    assert.match(swappedSkill, /1\. 讲话风基因/)
    // 一份也能走这条路，且不回退成合集
    const single = await style.applySkill({ ids: [first.id] })
    const singleSkill = await readFile(single.file, 'utf8')
    assert.equal(/合集/.test(singleSkill.split('\n')[1] ?? ''), false)
    assert.doesNotMatch(singleSkill, /## 生效的基因/)
    // 一份都不给要报 400
    await assert.rejects(() => style.applySkill({ ids: [] }), /至少选择一份基因/)
    // 不存在的 id 报 404
    await assert.rejects(() => style.applySkill({ ids: ['genome-nope'] }), /没有这个基因/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('模型服务：stream 依赖 this 也能调用（不传裸函数出去）', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-'))
  try {
    await makeLibrary(root)
    const replies = [BATCH_REPLY, BATCH_REPLY, MERGE_REPLY]
    let index = 0
    // A service whose stream() needs `this`, the way the host's llm stream does:
    // detaching it (callModel(service.stream)) throws "reading 'streamWithRegistration'".
    const llm = {
      calls: 0,
      async listProviders() {
        return [{ provider: 'mock-provider', name: 'Mock' }]
      },
      async listModels() {
        return [{ id: 'mock-model' }]
      },
      stream(options) {
        this.calls += 1
        const reply = replies[Math.min(index, replies.length - 1)]
        index += 1
        return this.streamWithRegistration(options, reply)
      },
      streamWithRegistration(_options, reply) {
        return (async function* () {
          yield { type: 'text-delta', text: reply }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    }
    const style = createStyleGenome({
      libraries: fakeLibraries(root),
      getLlm: () => llm,
      options: normalizeConfig({ root, embedding: { provider: 'none' }, style: { batchSize: 2 } }),
      skillsDir: path.join(root, 'skills'),
    })
    const started = style.startDistill({ mode: 'all', provider: 'mock-provider', model: 'mock-model' })
    let view
    for (let attempt = 0; attempt < 200; attempt += 1) {
      view = style.viewJob(started.id)
      if (view.status !== 'running') break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.equal(view.status, 'done', view.error)
    assert.equal(llm.calls, 3)
    assert.match(view.result.markdown, /## 文风画像/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('中文键名也能落成基因（模型不按英文键返回时不至于空壳）', async () => {
  const normalized = normalizeStructured({
    一句话: '机关指令型、排比推进',
    句子: '平均句长 30 字，长短句交替',
    篇章: '开头引题、三层并列、结尾收束',
    标题: '四字短语，排比成组',
    范句: ['要坚持问题导向。', '把工作抓实抓细。'],
    禁忌: '不用网络热词',
  })
  assert.equal(normalized.oneLine, '机关指令型、排比推进')
  assert.match(normalized.sentence, /平均句长/)
  assert.match(normalized.structure, /三段|三层|引题/)
  assert.match(normalized.titles, /四字短语/)
  assert.equal(normalized.samples.length, 2)
  assert.match(normalized.taboo, /网络热词/)

  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-'))
  try {
    await makeLibrary(root)
    const chineseBatch = JSON.stringify({
      句子: '平均句长 30 字',
      段落: '一段 3–5 句',
      篇章: '三段式',
      标题: '四字短语',
      修辞: '排比为主',
      数据: '数据带年份',
      词汇: '抓手、闭环',
      禁忌: '不用网络语',
      范句: ['要坚持问题导向。'],
    })
    const chineseMerge = `{"一句话":"机关指令型","句子":"平均句长 28–35 字","篇章":"三层并列","范句":["要坚持问题导向。"]}`
    const replies = [chineseBatch, chineseBatch, chineseMerge]
    let index = 0
    const llm = {
      async listProviders() {
        return [{ provider: 'mock-provider', name: 'Mock' }]
      },
      async listModels() {
        return [{ id: 'mock-model' }]
      },
      stream() {
        const reply = replies[Math.min(index, replies.length - 1)]
        index += 1
        return (async function* () {
          yield { type: 'text-delta', text: reply }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    }
    const style = createStyleGenome({
      libraries: fakeLibraries(root),
      getLlm: () => llm,
      options: normalizeConfig({ root, embedding: { provider: 'none' }, style: { batchSize: 2 } }),
      skillsDir: path.join(root, 'skills'),
    })
    const started = style.startDistill({ mode: 'all', provider: 'mock-provider', model: 'mock-model' })
    let view
    for (let attempt = 0; attempt < 200; attempt += 1) {
      view = style.viewJob(started.id)
      if (view.status !== 'running') break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.equal(view.status, 'done', view.error)
    assert.match(view.result.markdown, /## 文风画像/)
    assert.match(view.result.markdown, /机关指令型/)
    assert.match(view.result.markdown, /## 句子与节奏/)
    assert.match(view.result.markdown, /## 原文范句库/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('蒸馏：推理模型烧穿额度时按预算阶梯重试，不会整次作废', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-'))
  try {
    await makeLibrary(root)
    const budgets = []
    const llm = {
      async listProviders() {
        return [{ provider: 'mock-provider', name: 'Mock' }]
      },
      async listModels() {
        return [{ id: 'mock-model' }]
      },
      stream(options) {
        const budget = options.maxTokens
        budgets.push(budget)
        // A reasoning model spends the whole budget thinking and returns no text;
        // only a bigger allowance produces an answer. 16384 = escalated batch,
        // 24576 = escalated merge.
        if (budget !== 16384 && budget !== 24576) {
          return (async function* () {
            yield {
              type: 'finish',
              reason: {
                kind: 'error',
                failure: new Error(
                  `模型没有返回正文（finish=max-tokens，思考 9779 字，正文 0 字，maxTokens=${budget}）`,
                ),
              },
            }
          })()
        }
        const reply = budget === 24576 ? MERGE_REPLY : BATCH_REPLY
        return (async function* () {
          yield { type: 'text-delta', text: reply }
          yield { type: 'finish', reason: { kind: 'stop' } }
        })()
      },
    }
    const style = createStyleGenome({
      libraries: fakeLibraries(root),
      getLlm: () => llm,
      options: normalizeConfig({ root, embedding: { provider: 'none' }, style: { batchSize: 2 } }),
      skillsDir: path.join(root, 'skills'),
    })
    const started = style.startDistill({ mode: 'all', provider: 'mock-provider', model: 'mock-model' })
    let view
    for (let attempt = 0; attempt < 200; attempt += 1) {
      view = style.viewJob(started.id)
      if (view.status !== 'running') break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.equal(view.status, 'done', view.error)
    assert.match(view.result.markdown, /## 文风画像/)
    // Both stages escalated instead of failing: 6144 then 16384 for the batch,
    // 8192 then 24576 for the merge.
    assert.ok(budgets.includes(6144), `budgets=${budgets.join(',')}`)
    assert.ok(budgets.includes(16384), `budgets=${budgets.join(',')}`)
    assert.ok(budgets.includes(24576), `budgets=${budgets.join(',')}`)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('作者索引：按署名统计，未署名单列', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-'))
  try {
    await makeLibrary(root)
    const style = createStyleGenome({
      libraries: fakeLibraries(root),
      getLlm: () => fakeLlm(BATCH_REPLY),
      options: normalizeConfig({ root, embedding: { provider: 'none' } }),
      skillsDir: path.join(root, 'skills'),
    })
    const index = await style.buildAuthorIndex({ force: true })
    assert.equal(index.total, 3)
    const names = index.authors.map((item) => item.name)
    assert.ok(names.includes('郭锡文'))
    assert.ok(names.includes('蓝绍敏'))
    assert.ok(index.unassigned >= 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('api：/style/tree、/style/models、/style/genomes 走通，未知子路由 404', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-'))
  try {
    await makeLibrary(root)
    const libraries = fakeLibraries(root)
    const options = normalizeConfig({ root, embedding: { provider: 'none' } })
    const style = createStyleGenome({
      libraries,
      getLlm: () => fakeLlm(BATCH_REPLY),
      options,
      skillsDir: path.join(root, 'skills'),
    })
    const api = createApi({
      ctx: {},
      kb: libraries,
      secrets: { available: false, describe: () => ({}) },
      options,
      settings: { available: () => false, save: async () => {} },
      style,
    })
    const tree = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/tree' })
    assert.equal(tree.status, 200)
    assert.equal(tree.body.total, 3)
    assert.ok(Array.isArray(tree.body.directories))

    const models = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/models' })
    assert.equal(models.status, 200)
    assert.equal(models.body.providers[0].provider, 'mock-provider')
    assert.equal(models.body.current.model, 'mock-model')

    const genomes = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/genomes' })
    assert.deepEqual(genomes.body.genomes, [])

    const unknown = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/nope' })
    assert.equal(unknown.status, 404)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('api：/style/index 返回作者与地域，/style/author 存人工校正', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-'))
  try {
    await makeLibrary(root)
    const libraries = fakeLibraries(root)
    const options = normalizeConfig({ root, embedding: { provider: 'none' } })
    const style = createStyleGenome({
      libraries,
      getLlm: () => fakeLlm(BATCH_REPLY),
      options,
      skillsDir: path.join(root, 'skills'),
    })
    const api = createApi({
      ctx: {},
      kb: libraries,
      secrets: { available: false, describe: () => ({}) },
      options,
      settings: { available: () => false, save: async () => {} },
      style,
    })
    const index = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/index', body: { force: true, rows: true } })
    assert.equal(index.status, 200)
    assert.equal(index.body.total, 3)
    assert.ok(Array.isArray(index.body.authors))
    assert.ok(Array.isArray(index.body.regions))
    assert.ok(Array.isArray(index.body.documents))
    assert.ok(index.body.documents.every((row) => typeof row.path === 'string' && 'province' in row))

    const row = index.body.documents.find((item) => item.path.includes('a.md'))
    const saved = await api.invoke({
      method: 'POST',
      pathname: '/api/local-kb/style/author',
      body: { libraryId: row.libraryId, path: row.path, author: '叶其发' },
    })
    assert.equal(saved.status, 200)
    const again = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/index', body: { force: true, rows: true } })
    const corrected = again.body.documents.find((item) => item.path === row.path)
    assert.equal(corrected.author, '叶其发')
    assert.equal(corrected.overridden, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('kb_style 工具：status / models / authors 输出可读文本', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-'))
  try {
    await makeLibrary(root)
    const libraries = fakeLibraries(root)
    const options = normalizeConfig({ root, embedding: { provider: 'none' } })
    const style = createStyleGenome({
      libraries,
      getLlm: () => fakeLlm(BATCH_REPLY),
      options,
      skillsDir: path.join(root, 'skills'),
    })
    const definitions = createToolDefinitions(libraries, options, { style })
    const tool = definitions.find((definition) => definition.name === 'kb_style')
    const status = await tool.execute({ action: 'status' })
    assert.match(status, /已保存 0 份/)
    assert.match(status, /语料 3 篇/)
    const models = await tool.execute({ action: 'models' })
    assert.match(models, /mock-provider \/ mock-model/)
    const authors = await tool.execute({ action: 'authors' })
    assert.match(authors, /郭锡文/)
    const distill = await tool.execute({ action: 'distill' })
    assert.match(distill, /蒸馏需要指定模型/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('api：/style/region 手工改地域，重扫后以人工为准，空值清除', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-'))
  try {
    await makeLibrary(root)
    const libraries = fakeLibraries(root)
    const options = normalizeConfig({ root, embedding: { provider: 'none' } })
    const style = createStyleGenome({
      libraries,
      getLlm: () => fakeLlm(BATCH_REPLY),
      options,
      skillsDir: path.join(root, 'skills'),
    })
    const api = createApi({
      ctx: {},
      kb: libraries,
      secrets: { available: false, describe: () => ({}) },
      options,
      settings: { available: () => false, save: async () => {} },
      style,
    })
    const index = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/index', body: { force: true, rows: true } })
    assert.equal(index.status, 200)
    const row = index.body.documents.find((item) => item.path.includes('a.md'))
    assert.equal(row.province, '福建省') // 该样例正文写的是我市，自动判到省内

    const saved = await api.invoke({
      method: 'POST',
      pathname: '/api/local-kb/style/region',
      body: { libraryId: row.libraryId, path: row.path, province: '福建省', city: '宁德市', county: '福安市' },
    })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.region, '福建省/宁德市/福安市')

    const again = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/index', body: { force: true, rows: true } })
    const corrected = again.body.documents.find((item) => item.path === row.path)
    assert.equal(corrected.county, '福安市')
    assert.equal(corrected.regionLevel, '县级')
    assert.equal(corrected.regionBasis, '人工校正')
    const fujian = again.body.regions.find((node) => node.name === '福建省')
    assert.ok(fujian, '地域树里应有福建省')
    assert.equal(fujian.children[0].name, '宁德市')

    // 层级不成序要拒绝
    const bad = await api.invoke({
      method: 'POST',
      pathname: '/api/local-kb/style/region',
      body: { libraryId: row.libraryId, path: row.path, city: '宁德市' },
    })
    assert.equal(bad.status, 400)
    assert.match(bad.body.error, /顺序/)

    // 留空 = 清除人工校正，回到自动判定
    const cleared = await api.invoke({
      method: 'POST',
      pathname: '/api/local-kb/style/region',
      body: { libraryId: row.libraryId, path: row.path, province: '' },
    })
    assert.equal(cleared.status, 200)
    assert.equal(cleared.body.cleared, true)
    const third = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/index', body: { force: true, rows: true } })
    const restored = third.body.documents.find((item) => item.path === row.path)
    assert.equal(restored.county, '霞浦县') // 正文提到霞浦，自动判定回来
    assert.equal(restored.province, '福建省')
    assert.equal(restored.regionBasis === '人工校正', false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('api：/style/batch 一次批量改作者与地域，层级校验与空值清除', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-batch-'))
  try {
    await makeLibrary(root)
    const libraries = fakeLibraries(root)
    const options = normalizeConfig({ root, embedding: { provider: 'none' } })
    const style = createStyleGenome({
      libraries,
      getLlm: () => fakeLlm(BATCH_REPLY),
      options,
      skillsDir: path.join(root, 'skills'),
    })
    const api = createApi({
      ctx: {},
      kb: libraries,
      secrets: { available: false, describe: () => ({}) },
      options,
      settings: { available: () => false, save: async () => {} },
      style,
    })
    const index = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/index', body: { force: true, rows: true } })
    assert.equal(index.status, 200)
    const rows = index.body.documents.slice(0, 2)
    assert.equal(rows.length, 2)
    const items = rows.map((row) => ({ libraryId: row.libraryId, path: row.path }))

    // 批量标作者
    const byAuthor = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/batch', body: { kind: 'author', items, value: '张三' } })
    assert.equal(byAuthor.status, 200)
    assert.equal(byAuthor.body.updated, 2)
    const afterAuthor = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/index', body: { force: true, rows: true } })
    for (const row of rows) {
      const hit = afterAuthor.body.documents.find((item) => item.path === row.path && item.libraryId === row.libraryId)
      assert.equal(hit.author, '张三')
      assert.equal(hit.confidence, 'high')
    }

    // 批量标地域（三级）
    const byRegion = await api.invoke({
      method: 'POST',
      pathname: '/api/local-kb/style/batch',
      body: { kind: 'region', items, value: '福建省/宁德市/霞浦县' },
    })
    assert.equal(byRegion.status, 200)
    assert.equal(byRegion.body.updated, 2)
    const afterRegion = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/index', body: { force: true, rows: true } })
    for (const row of rows) {
      const hit = afterRegion.body.documents.find((item) => item.path === row.path && item.libraryId === row.libraryId)
      assert.equal(hit.county, '霞浦县')
      assert.equal(hit.regionLevel, '县级')
    }

    // 只写一级 = 省级（层级顺序错误由 /style/region 覆盖）
    const provincial = await api.invoke({
      method: 'POST',
      pathname: '/api/local-kb/style/batch',
      body: { kind: 'region', items, value: '江苏省' },
    })
    assert.equal(provincial.status, 200)
    const afterProvince = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/index', body: { force: true, rows: true } })
    const provinceRow = afterProvince.body.documents.find((item) => item.path === rows[0].path && item.libraryId === rows[0].libraryId)
    assert.equal(provinceRow.province, '江苏省')
    assert.equal(provinceRow.regionLevel, '省级')

    // 空 items 要拒绝
    const empty = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/batch', body: { kind: 'author', items: [], value: '李四' } })
    assert.equal(empty.status, 400)
    assert.match(empty.body.error, /没有选中/)

    // 空值 = 清除校正，回到自动判定
    const cleared = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/batch', body: { kind: 'author', items, value: '' } })
    assert.equal(cleared.status, 200)
    assert.equal(cleared.body.cleared, true)
    assert.equal(cleared.body.updated, 2)
    const final = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/index', body: { force: true, rows: true } })
    const restored = final.body.documents.find((item) => item.path === rows[0].path && item.libraryId === rows[0].libraryId)
    assert.notEqual(restored.author, '张三')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('基因可以重命名，并支持封装成 zip 技能包（可解出原内容）', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-'))
  try {
    await makeLibrary(root)
    const libraries = fakeLibraries(root)
    const options = normalizeConfig({ root, embedding: { provider: 'none' } })
    const style = createStyleGenome({
      libraries,
      getLlm: () => fakeLlm(BATCH_REPLY),
      options,
      skillsDir: path.join(root, 'skills'),
    })
    const saved = await style.saveGenome({ markdown: '## 文风画像\n机关指令型。', oneLine: '公文风', title: '旧标签' })
    const renamed = await style.renameGenome({ id: saved.id, title: '  宁德讲话风  ' })
    assert.equal(renamed.title, '宁德讲话风')
    const listed = await style.listGenomes()
    assert.equal(listed[0].title, '宁德讲话风')
    assert.equal((await style.readGenome(saved.id)).title, '宁德讲话风')
    await assert.rejects(() => style.renameGenome({ id: saved.id, title: '   ' }), /新标签不能为空/)
    await assert.rejects(() => style.renameGenome({ id: 'genome-nope', title: 'x' }), /没有这个基因/)

    const outDir = path.join(root, 'packs')
    const packed = await style.packageSkill({ id: saved.id, outDir })
    assert.equal(packed.skill, 'wenfeng-jiyin')
    assert.ok(packed.file.startsWith(outDir), packed.file)
    assert.match(packed.file, /wenfeng-jiyin-\d{8}-\d{6,7}\.zip$/)
    assert.ok(packed.bytes > 600, String(packed.bytes))
    assert.deepEqual(packed.entries, [
      'wenfeng-jiyin/SKILL.md',
      'wenfeng-jiyin/reference/文风基因.md',
      'wenfeng-jiyin/manifest.json',
    ])
    // 解出来核对：条目名、CRC、以及 SKILL.md 正文与 applySkill 写的一致
    const extracted = unzipLocalEntries(await readFile(packed.file))
    assert.deepEqual([...extracted.keys()], packed.entries)
    const skillText = extracted.get('wenfeng-jiyin/SKILL.md')
    assert.match(skillText, /^---\nname: wenfeng-jiyin/m)
    assert.match(skillText, /宁德讲话风/)
    assert.match(skillText, /机关指令型/)
    const applied = await style.applySkill({ id: saved.id })
    assert.equal(skillText, await readFile(applied.file, 'utf8'))
    const manifest = JSON.parse(extracted.get('wenfeng-jiyin/manifest.json'))
    assert.equal(manifest.genomes[0].id, saved.id)
    assert.equal(manifest.genomes[0].title, '宁德讲话风')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('api：/style/rename 改标签、/style/package 出 zip、/style/pick-dir 无选择器时如实说明', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-'))
  try {
    await makeLibrary(root)
    const options = normalizeConfig({ root, embedding: { provider: 'none' } })
    let picker = null
    const style = createStyleGenome({
      libraries: fakeLibraries(root),
      getLlm: () => fakeLlm(BATCH_REPLY),
      options,
      skillsDir: path.join(root, 'skills'),
    })
    const api = createApi({
      ctx: { get: (name) => (name === 'directoryPicker' ? picker : undefined) },
      kb: { status: async () => ({ configured: true }) },
      secrets: { available: false, describe: () => ({}) },
      options,
      settings: { available: () => false, save: async () => {} },
      style,
    })
    const saved = await style.saveGenome({ markdown: '## 文风画像\n机关指令型。', oneLine: '公文风', title: '待改名' })

    const renamed = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/rename', body: { id: saved.id, title: '宁德风' } })
    assert.equal(renamed.status, 200)
    assert.equal(renamed.body.title, '宁德风')
    const listed = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/genomes', body: {} })
    assert.equal(listed.body.genomes[0].title, '宁德风')

    const emptyTitle = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/rename', body: { id: saved.id, title: ' ' } })
    assert.equal(emptyTitle.status, 400)
    assert.match(emptyTitle.body.error, /不能为空/)

    const packed = await api.invoke({
      method: 'POST',
      pathname: '/api/local-kb/style/package',
      body: { ids: [saved.id], outDir: path.join(root, 'packs') },
    })
    assert.equal(packed.status, 200)
    assert.match(packed.body.file, /wenfeng-jiyin-\d{8}-\d{6,7}\.zip$/)
    assert.ok(packed.body.bytes > 600)
    const bytes = await readFile(packed.body.file)
    assert.equal(bytes.readUInt32LE(0), 0x04034b50)
    assert.equal(bytes.readUInt32LE(bytes.length - 22), 0x06054b50)

    // 没有选择器时不能假装成功能，要说清并让用户填路径
    const pickMissing = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/pick-dir', body: {} })
    assert.equal(pickMissing.status, 200)
    assert.equal(pickMissing.body.ok, true)
    assert.equal(pickMissing.body.kind, 'unsupported')
    assert.match(pickMissing.body.error, /绝对路径/)

    picker = { capability: () => ({ kind: 'native', pick: async () => path.join(root, '已选目录') }) }
    const picked = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/pick-dir', body: {} })
    assert.equal(picked.body.kind, 'native')
    assert.equal(picked.body.path, path.join(root, '已选目录'))

    picker = { capability: () => ({ kind: 'native', pick: async () => null }) }
    const cancelled = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/pick-dir', body: {} })
    assert.equal(cancelled.body.kind, 'cancelled')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('style：salvageJson 能救回被 maxTokens 截断的 JSON，救不回就返回 undefined', () => {
  const truncated = '{"oneLine":"短句开篇","sentence":"平均 42 字","samples":["第一句","第二句'
  const repaired = salvageJson(truncated)
  assert.ok(repaired, '被截断的 JSON 应该能救回来')
  assert.equal(repaired.oneLine, '短句开篇')
  assert.equal(repaired.sentence, '平均 42 字')
  assert.deepEqual(repaired.samples, ['第一句'], '半截字符串应被丢掉，已完整的保留')
  const keys = Object.keys(normalizeStructured(repaired))
  assert.ok(keys.includes('oneLine') && keys.includes('sentence') && keys.includes('samples'))

  const fenced = salvageJson('```json\n{"titles":"三字短语"}\n```')
  assert.deepEqual(fenced, { titles: '三字短语' }, '代码块包裹也应解析')
  assert.equal(salvageJson('模型拒绝回答'), undefined)
  assert.equal(salvageJson(''), undefined)
})

test('style：停在标题上的 Markdown 判为被截断，并改用结构化字段重建完整正文', () => {
  const structured = normalizeStructured({
    oneLine: '短句压阵，序号硬切',
    sentence: '平均句长 30 字',
    paragraph: '一段 3–5 句',
    structure: '三段式',
    titles: '四字短语',
    rhetoric: '排比为主',
    numbers: '数据带年份',
    lexicon: '抓手、闭环',
    taboo: '不用网络语',
    samples: ['要坚持问题导向。'],
  })
  // The real failure: the merge call ran out of budget right after a heading.
  const truncated = '## 文风画像\n\n短句压阵\n\n## 语体、身份与场合\n\n无主句多\n\n## 标题与小'
  assert.equal(markdownLooksComplete(truncated, structured), false)
  const rebuilt = markdownFromStructured(structured)
  assert.equal(markdownLooksComplete(rebuilt, structured), true)
  assert.ok(!rebuilt.includes('## 标题与小\n'), '重建的正文不应停在半截标题上')
  assert.match(rebuilt, /## 原文范句库/)

  // 句子里带逗号、顿号是常态，不能因此判成截断（旧正则只锚定了「的$」）。
  const normal = [
    '## 文风画像', '短句压阵，序号硬切；排比推进、数据后置。',
    '## 句子与节奏', '平均 30 字，短句收束。',
    '## 段落推进', '一段 3—5 句，先说判断。',
    '## 篇章骨架', '三段式，层层递进。',
    '## 标题与小标题', '四字短语，对仗收。',
    '## 原文范句库', '- 干部沉下去，工作实起来。',
  ].join('\n\n')
  assert.equal(markdownLooksComplete(normal, structured), true)
  assert.equal(markdownLooksComplete('## 文风画像\n\n短句压阵，', structured), false, '停在逗号上算截断')
  assert.equal(markdownLooksComplete('## 文风画像\n\n就用', structured), false, '停在孤立短句上算截断')
})

test('style：提炼提示词必须真的带上原文（以前只给了文件名，模型只能回「正文为零」）', () => {
  const samples = [
    { path: '01/讲话甲.docx', excerpt: '同志们：今天这个会，主题就一个——抓落实。' },
    { path: '02/讲话乙.doc', excerpt: '我把话说透一点：不抓落实，蓝图就是一张纸。' },
  ]
  const prompt = buildBatchPrompt(samples)
  for (const sample of samples) {
    assert.ok(prompt.includes(sample.excerpt), `提示词里应包含 ${sample.path} 的正文`)
  }
  assert.ok(prompt.includes('样本 1'), '应保留样本编号')
  assert.ok(prompt.includes('conduct') === false, '不应混入英文占位')
  const short = buildBatchPrompt(samples, { compact: true })
  assert.ok(short.includes(samples[0].excerpt), '精简版同样要带正文')
  assert.ok(short.includes('800 字以内'), '精简版应限制篇幅')
})

test('style：汇总提示词带上各批次笔记，本地兜底合并能挑出更具体的那条', () => {
  const notes = [
    { oneLine: '短句', sentence: '平均 30 字', taboo: '不用网络热词', samples: ['第一句'] },
    { oneLine: '短句重排比', sentence: '平均 28—34 字，多用对仗', samples: ['第一句', '第二句'], antiPatterns: ['坏写法'] },
  ]
  const prompt = buildMergePrompt(notes)
  assert.ok(prompt.includes('批次 1') && prompt.includes('批次 2'), '两批笔记都要进提示词')
  assert.ok(prompt.includes('平均 28—34 字'), '具体内容要出现在提示词里')
  assert.ok(buildMergePrompt(notes, { compact: true }).includes('批次 2'))

  const merged = mergeNotesLocally(notes)
  assert.equal(merged.oneLine, '短句重排比', '更长的答案优先')
  assert.equal(merged.sentence, '平均 28—34 字，多用对仗')
  assert.equal(merged.taboo, '不用网络热词', '只有一批给的字段也要保留')
  assert.deepEqual(merged.samples, ['第一句', '第二句'], '范句去重后并入')
  assert.deepEqual(merged.antiPatterns, ['坏写法'])
  assert.deepEqual(mergeNotesLocally([]), {})
})

await test('api：被截断的基因会被标出来，并能按结构化字段重建完整正文', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-'))
  try {
    await makeLibrary(root)
    const options = normalizeConfig({ root, embedding: { provider: 'none' } })
    const style = createStyleGenome({
      libraries: fakeLibraries(root),
      getLlm: () => fakeLlm(BATCH_REPLY),
      options,
      skillsDir: path.join(root, 'skills'),
    })
    const structured = normalizeStructured({
      oneLine: '短句压阵',
      sentence: '平均句长 30 字',
      paragraph: '一段 3–5 句',
      structure: '三段式',
      titles: '四字短语',
      rhetoric: '排比为主',
      numbers: '数据带年份',
      lexicon: '抓手、闭环',
      taboo: '不用网络语',
      samples: ['要坚持问题导向。'],
    })
    // The shape the bug produced: a body that stops right after a heading, with
    // every structured field still saved in the sidecar JSON.
    const saved = await style.saveGenome({
      markdown: '## 文风画像\n\n短句压阵\n\n## 标题与小',
      structured,
      oneLine: '短句压阵',
      title: '测试基因',
    })
    const api = createApi({
      ctx: {},
      kb: fakeLibraries(root),
      secrets: { available: false, describe: () => ({}) },
      options,
      settings: { available: () => false, save: async () => {} },
      style,
    })
    const listed = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/genomes', body: {} })
    assert.equal(listed.body.genomes[0].truncated, true, '停在标题上的正文应标为截断')

    const repaired = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/repair', body: { id: saved.id } })
    assert.equal(repaired.status, 200, repaired.body?.error)
    assert.ok(repaired.body.chars > 100, `重建后应有完整正文，实际 ${repaired.body.chars} 字`)
    const markdown = await readFile(saved.file, 'utf8')
    assert.match(markdown, /## 原文范句库/)
    assert.ok(!/## 标题与小\s*$/.test(markdown), '重建后不应停在半截标题上')

    const after = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/genomes', body: {} })
    assert.equal(after.body.genomes[0].truncated, false, '重建后不再标记为截断')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('api：已保存的基因可以直接改正文，字数与截断标记跟着重算', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'dsh-style-'))
  try {
    await makeLibrary(root)
    const options = normalizeConfig({ root, embedding: { provider: 'none' } })
    const style = createStyleGenome({
      libraries: fakeLibraries(root),
      getLlm: () => fakeLlm(BATCH_REPLY),
      options,
      skillsDir: path.join(root, 'skills'),
    })
    const structured = normalizeStructured({
      oneLine: '短句压阵',
      sentence: '平均句长 30 字',
      paragraph: '一段 3–5 句',
      structure: '三段式',
      titles: '四字短语',
      rhetoric: '排比为主',
      numbers: '数据带年份',
      lexicon: '抓手、闭环',
      taboo: '不用网络语',
      samples: ['要坚持问题导向。'],
    })
    const complete = ['## 文风画像', '短句压阵，数字后置。', '## 原文范句库', '- 干部沉下去，工作实起来。'].join('\n\n')
    const saved = await style.saveGenome({ markdown: complete, structured, oneLine: '短句压阵', title: '待编辑基因' })
    const api = createApi({
      ctx: {},
      kb: fakeLibraries(root),
      secrets: { available: false, describe: () => ({}) },
      options,
      settings: { available: () => false, save: async () => {} },
      style,
    })

    // 不存在的 id 不能悄悄落到「最新一份」上——否则编辑器会改错基因。
    const missing = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/update', body: { id: 'genome-nope', markdown: 'x' } })
    assert.equal(missing.status, 404)

    const edited = await api.invoke({
      method: 'POST',
      pathname: '/api/local-kb/style/update',
      body: { id: saved.id, markdown: '## 文风画像\n\n改成我自己的话，保留逗号、顿号。\n' },
    })
    assert.equal(edited.status, 200, edited.body?.error)
    assert.equal(edited.body.updated, true)
    assert.ok(edited.body.editedAt, '要记下编辑时间')
    assert.equal(edited.body.title, '待编辑基因', '改正文不改标题')

    const onDisk = await readFile(saved.file, 'utf8')
    assert.match(onDisk, /改成我自己的话/, '磁盘上的 .md 要被覆盖')
    const listed = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/genomes', body: {} })
    assert.equal(listed.body.genomes[0].chars, edited.body.chars, '字数要跟着重算')
    assert.equal(listed.body.genomes[0].truncated, true, '只剩一个小节的正文仍算不完整')

    const blank = await api.invoke({ method: 'POST', pathname: '/api/local-kb/style/update', body: { id: saved.id, markdown: '   ' } })
    assert.equal(blank.status, 400, '空正文要拒绝，而不是把文件写成空')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await Promise.all(running)
console.log(`\n${passed}/${passed + failures.length} passed`)
if (failures.length > 0) process.exitCode = 1
