/**
 * 文风基因（style genome）：从知识库语料里蒸馏出可复用的「文风 + 行文范式」。
 *
 * 三件事：
 *   1. 语料选择：全库 / 勾选目录 / 按作者署名（高频作者）。
 *   2. 两阶段蒸馏：分批读样本 → 每批提炼结构化特征 → 汇总成一份基因。
 *   3. 落盘与运用：存进 `<indexDir>/style/`，并生成一份 DSH 本地技能供 gongwen 会话加载。
 *
 * 不依赖第三方库；LLM 调用通过宿主 `ctx.llm.stream` 注入進來（拿不到就报可读错误）。
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { extractDocxMeta, extractDocxText } from './docx.js'
import { readSourceText, scanFiles } from './scan.js'

const STYLE_DIR = 'style'
const AUTHOR_INDEX = 'author-index.json'
const GENOME_INDEX = 'index.json'

/** Only these formats are worth distilling; PDFs are skipped (OCR is slow and lossy). */
const CORPUS_EXTENSIONS = ['.docx', '.doc', '.wps', '.txt', '.md', '.markdown']

/** Short standalone lines that look like a name but are headings/labels. */
const NAME_STOP = new Set([
  '其他', '其余', '附注', '注释', '备注', '目录', '前言', '引言', '正文', '附件',
  '主要做法', '主要特点', '主要成效', '发言提纲', '讲话提纲', '调研报告', '工作报告',
  '工作情况', '政策背景', '素材金句', '工作总结', '存在问题', '下步打算', '下一步',
  '指导思想', '总体要求', '重点任务', '保障措施', '有关情况', '基本情况', '汇报提纲',
  '同志们', '大家好', '谢谢大家', '完毕', '小结', '结论', '摘要', '关键词',
  '正文内容', '内容提要', '工作汇报', '汇报材料', '有关材料', '参考资料',
])

/** Known signature patterns; capture group 1 is the name. */
const NAME_PATTERNS = [
  /^([\u4e00-\u9fa5]{2,4})[（(]\s*(?:19|20)\d{2}\s*年/, // 叶其发（2023年3月2日）
  /^——+\s*([\u4e00-\u9fa5]{2,4})\s*$/, // ——郭锡文
  /^([\u4e00-\u9fa5]{2,3})\s*$/, // 郭锡文（单独一行；四字行多半是小标题，不认）
  /作者[:：]\s*([\u4e00-\u9fa5]{2,4})/, // 作者：蓝绍敏
  /^([\u4e00-\u9fa5]{2,4})同志/, // 郭锡文同志
]

function sha1(text) {
  return createHash('sha1').update(text).digest('hex')
}

function nowStamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`
}

function safeSegment(text) {
  return String(text ?? '').replace(/[\\/:*?"<>|]/g, '-').slice(0, 60)
}

function signatureZone(text) {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean)
  return [...lines.slice(0, 18), ...lines.slice(-8)]
}

/**
 * Guess the author of one document from its signature block, path, and the
 * number of times a candidate appears inside the body.
 * @returns {{ name: string, basis: string } | undefined}
 */
export function detectAuthor({ relativePath, text, seedNames = [] }) {
  const zone = signatureZone(text)
  const hits = []
  for (const line of zone) {
    for (const pattern of NAME_PATTERNS) {
      const match = pattern.exec(line)
      if (!match) continue
      const name = match[1]
      if (NAME_STOP.has(name)) continue
      if (name.length < 2) continue
      hits.push({ name, basis: '署名' })
      break
    }
  }
  // Author-named folders, e.g. 03-文化建设/学习心得与培训体会/蓝绍敏_/
  for (const segment of relativePath.split(/[\\/]/)) {
    const cleaned = segment.replace(/[_＿]$/, '')
    if (/^[\u4e00-\u9fa5]{2,4}$/.test(cleaned) && !NAME_STOP.has(cleaned)) {
      hits.push({ name: cleaned, basis: '目录名' })
    }
  }
  const seed = new Set(seedNames.filter(Boolean))
  const counts = new Map()
  for (const hit of hits) counts.set(hit.name, (counts.get(hit.name) ?? 0) + 1)
  // Seed names win when they are present anywhere in the document.
  for (const name of seed) {
    counts.set(name, (counts.get(name) ?? 0) + 3)
  }
  let best
  for (const [name, score] of counts) {
    const body = name === '' ? 0 : (text.split(name).length - 1)
    const total = score + Math.min(body, 6) * 0.1
    if (!best || total > best.total) best = { name, total }
  }
  if (!best) return undefined
  const basis = hits.find((hit) => hit.name === best.name)?.basis ?? '正文出现'
  return { name: best.name, basis }
}

/** Draw a roughly even sample across a list, keeping document order. */
export function sampleEvenly(items, max) {
  if (!Number.isFinite(max) || max <= 0 || items.length <= max) return items.slice()
  const picked = []
  const step = items.length / max
  for (let index = 0; index < max; index += 1) picked.push(items[Math.floor(index * step)])
  return picked
}

/** Turn fetched libraries into a flat document inventory. */
export async function listCorpusDocuments(libraries, { signal, options } = {}) {
  const documents = []
  const configured = Array.isArray(options?.libraries) ? options.libraries : []
  const records = configured.length > 0
    ? configured.map((library) => ({ id: library.id, name: library.name, root: library.root }))
    : (libraries?.list?.() ?? [])
  for (const library of records) {
    // The scan options come from the normalized config; `libraries.list()` only
    // hands out display records (id/name/root/indexDir), no knowledge base.
    const scanOptions = options ?? libraries?.resolve?.(library.id)?.kb?.options
    if (!scanOptions) continue
    const scanned = await scanFiles(library.root, scanOptions, signal)
    for (const [relativePath, info] of scanned.files) {
      const extension = path.extname(relativePath).toLowerCase()
      if (!CORPUS_EXTENSIONS.includes(extension)) continue
      documents.push({
        library: { id: library.id, name: library.name, root: library.root },
        path: relativePath,
        absolutePath: path.join(library.root, relativePath),
        extension,
        size: info.size,
        mtimeMs: info.mtimeMs,
      })
    }
  }
  return documents
}

/** Group documents into directories for the picker, with per-directory counts. */
export function buildTree(documents) {
  const nodes = new Map()
  for (const document of documents) {
    const parts = document.path.split(/[\\/]/).slice(0, -1)
    for (let depth = 1; depth <= parts.length; depth += 1) {
      const key = parts.slice(0, depth).join('/')
      const node = nodes.get(key) ?? { path: key, depth, count: 0 }
      node.count += 1
      nodes.set(key, node)
    }
  }
  return [...nodes.values()].sort((a, b) => a.path.localeCompare(b.path, 'zh'))
}

export function matchDirectory(documentPath, directory) {
  if (!directory) return true
  const normalized = documentPath.split(/[\\/]/).join('/')
  return normalized === directory || normalized.startsWith(`${directory}/`)
}

function buildBatchPrompt(documents) {
  const blocks = documents.map(
    (doc, index) => `### 样本 ${index + 1}（${doc.path}）\n${doc.excerpt}`,
  )
  return `下面是一个地方党政机关讲话稿语料库中的 ${documents.length} 篇样本（节选）。请把它们当作同一批「文风样本」，提炼**可复用的写作特征**，不要评论内容本身、不要总结工作成效。

输出一个 JSON 对象，字段如下（都为中文字符串，除注明外）：
{
  "sentence": "句子层面的特征：平均句长、长短句如何交替、有没有固定句式",
  "paragraph": "段落如何推进：一段几句话、如何起如何收、如何过渡（举 1 个原文短例）",
  "structure": "整篇与章节的组织方式：开头怎么起、几层意思、如何收束、结尾常用什么收尾",
  "titles": "标题与小标题习惯：是否用排比、字数是否整齐、常见句式模板",
  "rhetoric": "常用的修辞与语势：排比、对仗、引用、设问的用法与频率",
  "numbers": "数据与事实怎么用：口径、是否带出处、如何把数字嵌进句子",
  "lexicon": "高频实词与特色用语，列 12 个以内，用顿号分隔",
  "taboo": "这批样本里几乎不出现的写法，列 8 个以内（用于反向约束）",
  "samples": ["3 条最能代表这种文风的原文短句，每条 20–40 字"]
}

只输出 JSON，不要 markdown 代码块，不要解释。`
}

function buildMergePrompt(notes) {
  const blocks = notes
    .map((note, index) => `### 批次 ${index + 1}\n${JSON.stringify(note)}`)
    .join('\n\n')
  return `下面是对同一语料库分批提炼得到的写作特征（JSON）。请合并成一份**统一、无矛盾**的文风基因，并写成可直接指导写作的形式。

先输出一个 JSON 对象：
{
  "sentence": "...", "paragraph": "...", "structure": "...", "titles": "...",
  "rhetoric": "...", "numbers": "...", "lexicon": "...", "taboo": "...",
  "samples": ["...", "...", "..."],
  "oneLine": "一句话概括这种文风（20 字以内）"
}

然后用 "---" 分隔，输出一份 Markdown 正文（不要标题层级 #，直接从二级标题 ## 开始），结构为：
## 文风画像（一句话）
## 句子与节奏
## 段落推进
## 篇章骨架
## 标题与小标题
## 修辞与语势
## 数据与事实
## 词汇表（用 / 分隔）
## 明确禁止
## 可模仿的范句（3 条）

要求：具体到可执行（给数量区间、给句式模板、给反例），不要写"语言生动、逻辑严密"这类空话。

输入：
${blocks}`
}

// `service` must be the live service object, not a detached `service.stream`:
// the host's stream() relies on `this` (it reaches for internals such as
// streamWithRegistration), so passing the bare function throws
// "Cannot read properties of undefined (reading 'streamWithRegistration')".
async function callModel(service, { provider, model, system, prompt, maxTokens = 4096, signal }) {
  let text = ''
  let failure
  for await (const chunk of service.stream({
    provider,
    model,
    system,
    messages: [
      {
        role: 'user',
        content: [{ type: 'text', text: prompt }],
        source: { kind: 'plugin:dsh-local-kb' },
      },
    ],
    maxTokens,
    ...(signal ? { signal } : {}),
  })) {
    if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') text += chunk.text
    else if (chunk?.type === 'finish' && chunk.reason?.kind === 'error') {
      const message = chunk.reason.failure?.message
      failure = new Error(typeof message === 'string' && message ? message : '模型调用失败')
    } else if (chunk?.type === 'error') {
      failure = new Error(String(chunk.error?.message ?? chunk.message ?? '模型调用失败'))
    }
  }
  if (failure) throw failure
  return text.trim()
}

function parseJsonReply(text) {
  const cleaned = String(text ?? '')
    .replace(/^\s*```(?:json)?/i, '')
    .replace(/```\s*$/, '')
    .trim()
  try {
    return JSON.parse(cleaned)
  } catch {
    const start = cleaned.indexOf('{')
    const end = cleaned.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1))
      } catch {
        /* fall through */
      }
    }
    return undefined
  }
}

const STRUCTURED_ALIASES = {
  sentence: ['sentence', '句子', '句式', '句子与节奏', '句法', '断句'],
  paragraph: ['paragraph', '段落', '段落推进', '行文', '段落组织'],
  structure: ['structure', '篇章', '篇章骨架', '结构', '整体结构', '谋篇'],
  titles: ['titles', 'title', '标题', '小标题', '标题与小标题'],
  rhetoric: ['rhetoric', '修辞', '修辞与语势', '语势'],
  numbers: ['numbers', 'number', '数据', '数据与事实', '数字'],
  lexicon: ['lexicon', '词汇', '词汇表', '用语', '高频词'],
  taboo: ['taboo', '禁忌', '明确禁止', '禁止', '避免'],
  samples: ['samples', 'sample', '范句', '例句', '可模仿的范句', '代表句'],
  oneLine: ['oneline', 'one_line', '一句话', '文风画像', '画像', '概况', '概括'],
}

/**
 * Models do not always answer with the exact English keys we asked for — some
 * reply in Chinese ("句子"/"篇章"/"范句"). Map the common variants onto the
 * canonical keys so a usable genome always comes out of a good answer.
 */
export function normalizeStructured(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const byKey = new Map()
  for (const [key, value] of Object.entries(raw)) {
    byKey.set(String(key).trim().toLowerCase(), value)
  }
  const out = {}
  for (const [key, aliases] of Object.entries(STRUCTURED_ALIASES)) {
    let value
    for (const alias of aliases) {
      const hit = byKey.get(alias.toLowerCase())
      if (hit === undefined || hit === null) continue
      if (typeof hit === 'string' && !hit.trim()) continue
      if (Array.isArray(hit) && hit.length === 0) continue
      value = hit
      break
    }
    if (value === undefined) continue
    if (key === 'samples') {
      const list = (Array.isArray(value) ? value : [value])
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter(Boolean)
        .slice(0, 5)
      if (list.length) out.samples = list
    } else if (typeof value === 'string') {
      const text = value.trim()
      if (text) out[key] = text
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      out[key] = String(value)
    }
  }
  return out
}

function genomeMarkdownFallback(structured) {
  const line = (key, title) =>
    structured?.[key] ? `## ${title}\n\n${structured[key]}\n` : ''
  return [
    `## 文风画像\n\n${structured?.oneLine ?? ''}\n`,
    line('sentence', '句子与节奏'),
    line('paragraph', '段落推进'),
    line('structure', '篇章骨架'),
    line('titles', '标题与小标题'),
    line('rhetoric', '修辞与语势'),
    line('numbers', '数据与事实'),
    line('lexicon', '词汇表'),
    line('taboo', '明确禁止'),
    Array.isArray(structured?.samples) && structured.samples.length
      ? `## 可模仿的范句\n\n${structured.samples.map((s) => `- ${s}`).join('\n')}\n`
      : '',
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * @param {object} deps
 * @param {object} deps.libraries  created by createLibraries()
 * @param {() => any} deps.getLlm  getter for the host `llm` service (lazy: never snapshot in apply)
 * @param {object} deps.options    normalized plugin config
 * @param {string} deps.skillsDir  absolute path of the local skills directory
 */
export function createStyleGenome({ libraries, getLlm, options, skillsDir }) {
  const styleConfig = options.style ?? {}
  const seedNames = styleConfig.authors ?? []
  const jobs = new Map()
  const rootDir = () =>
    options.libraries?.[0]?.indexDir ??
    options.indexDir ??
    libraries?.list?.()[0]?.indexDir ??
    ''

  function styleDir() {
    const primary = rootDir()
    if (!primary) {
      const error = new Error('还没有配置知识库目录：先在「设置」里加一个文件夹，再蒸馏文风基因。')
      error.status = 400
      throw error
    }
    return path.join(primary, STYLE_DIR)
  }

  function llm() {
    const service = typeof getLlm === 'function' ? getLlm() : getLlm
    if (!service || typeof service.stream !== 'function') {
      const error = new Error(
        '当前宿主没有可用的模型服务（llm），无法蒸馏：请确认 DSH 已配置模型，或改用「自定义接口」。',
      )
      error.status = 400
      throw error
    }
    return service
  }

  async function listModels() {
    const service = llm()
    const providers = (await service.listProviders()) ?? []
    const rows = []
    for (const entry of providers) {
      const provider = entry?.provider ?? entry?.route ?? entry?.id
      if (typeof provider !== 'string' || provider === '') continue
      const label = entry?.name ?? entry?.displayName ?? entry?.label ?? provider
      let models = []
      try {
        models = (await service.listModels(provider)) ?? []
      } catch {
        models = []
      }
      rows.push({
        provider,
        label: String(label),
        models: models
          .map((model) => {
            const id = model?.id ?? model?.model ?? model?.name
            if (typeof id !== 'string' || id === '') return undefined
            return { id, label: String(model.displayName ?? model.name ?? id) }
          })
          .filter(Boolean),
      })
    }
    return rows
  }

  async function readAuthorIndex() {
    try {
      const file = path.join(styleDir(), AUTHOR_INDEX)
      return JSON.parse(await readFile(file, 'utf8'))
    } catch {
      return null
    }
  }

  async function writeJson(file, value) {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  }

  /**
   * Scan the corpus once and group documents by author signature.
   * Cached on disk; `force` re-scans.
   */
  async function buildAuthorIndex({ force = false, signal } = {}) {
    if (!force) {
      const cached = await readAuthorIndex()
      if (cached?.documents?.length) return cached
    }
    const documents = await listCorpusDocuments(libraries, { signal, options })
    const rows = []
    for (const document of documents) {
      if (signal?.aborted) throw new Error('已取消')
      let text = ''
      try {
        text = await readSourceText(document.absolutePath, document.extension, 8 * 1024 * 1024)
      } catch {
        continue
      }
      const detected = detectAuthor({
        relativePath: document.path,
        text,
        seedNames,
      })
      rows.push({
        libraryId: document.library.id,
        libraryName: document.library.name,
        path: document.path,
        author: detected?.name ?? '',
        basis: detected?.basis ?? '',
        chars: text.length,
      })
    }
    const counts = new Map()
    for (const row of rows) {
      if (!row.author) continue
      counts.set(row.author, (counts.get(row.author) ?? 0) + 1)
    }
    const authors = [...counts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'))
    const index = {
      builtAt: new Date().toISOString(),
      total: rows.length,
      unassigned: rows.filter((row) => !row.author).length,
      authors,
      documents: rows,
    }
    await writeJson(path.join(styleDir(), AUTHOR_INDEX), index)
    return index
  }

  async function tree({ signal } = {}) {
    const documents = await listCorpusDocuments(libraries, { signal, options })
    return {
      total: documents.length,
      bytes: documents.reduce((sum, doc) => sum + (doc.size ?? 0), 0),
      directories: buildTree(documents),
      authors: (await readAuthorIndex())?.authors ?? null,
    }
  }

  async function resolveCorpus({ mode = 'all', directories = [], paths = [], authors = [], maxDocs = 0, signal } = {}) {
    const documents = await listCorpusDocuments(libraries, { signal, options })
    let picked = documents
    if (mode === 'directories') {
      const wanted = directories.filter(Boolean)
      if (!wanted.length) {
        const error = new Error('请至少勾选一个目录。')
        error.status = 400
        throw error
      }
      picked = documents.filter((doc) => wanted.some((dir) => matchDirectory(doc.path, dir)))
    } else if (mode === 'authors') {
      const wanted = new Set(authors.filter(Boolean))
      if (!wanted.size) {
        const error = new Error('请至少选择一个作者。')
        error.status = 400
        throw error
      }
      const index = await buildAuthorIndex({ signal })
      const allowed = new Set(
        index.documents
          .filter((row) => wanted.has(row.author))
          .map((row) => `${row.libraryId}|${row.path}`),
      )
      picked = documents.filter((doc) => allowed.has(`${doc.library.id}|${doc.path}`))
    } else if (mode === 'files') {
      const wanted = new Set(paths.filter(Boolean).map((item) => String(item).split(/[\\/]/).join('/')))
      if (!wanted.size) {
        const error = new Error('请至少选择一个文件。')
        error.status = 400
        throw error
      }
      picked = documents.filter((doc) => wanted.has(doc.path.split(/[\\/]/).join('/')))
    }
    if (!picked.length) {
      const error = new Error('这个范围里没有可蒸馏的文档（支持 docx/doc/wps/txt/md）。')
      error.status = 400
      throw error
    }
    return maxDocs > 0 ? sampleEvenly(picked, maxDocs) : picked
  }

  async function loadExcerpt(document, perDocChars) {
    const text = await readSourceText(document.absolutePath, document.extension, 8 * 1024 * 1024)
    const compact = text.replace(/\n{2,}/g, '\n').trim()
    if (compact.length <= perDocChars) return compact
    const head = compact.slice(0, Math.floor(perDocChars * 0.75))
    const tail = compact.slice(-Math.floor(perDocChars * 0.25))
    return `${head}\n……（中间省略）……\n${tail}`
  }

  function createJob(payload) {
    const id = `style-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    const controller = new AbortController()
    const job = {
      id,
      status: 'running',
      phase: '准备语料',
      done: 0,
      total: 0,
      message: '',
      error: '',
      startedAt: Date.now(),
      finishedAt: 0,
      result: null,
      controller,
      payload,
    }
    jobs.set(id, job)
    // Keep the job table small; finished jobs are still readable for a while.
    if (jobs.size > 12) {
      const oldest = [...jobs.values()]
        .filter((item) => item.status !== 'running')
        .sort((a, b) => a.startedAt - b.startedAt)[0]
      if (oldest) jobs.delete(oldest.id)
    }
    return job
  }

  async function runDistill(job) {
    const {
      mode = 'all',
      directories = [],
      authors = [],
      paths = [],
      provider,
      model,
      maxDocs = styleConfig.maxDocs ?? 0,
      perDocChars = styleConfig.perDocChars ?? 6000,
      batchSize = styleConfig.batchSize ?? 6,
      system = '',
    } = job.payload
    if (!provider || !model) {
      const error = new Error('请先选择蒸馏用的模型。')
      error.status = 400
      throw error
    }
    const signal = job.controller.signal
    const service = llm()

    job.phase = '挑选语料'
    const corpus = await resolveCorpus({ mode, directories, authors, paths, maxDocs, signal })
    job.message = `选中 ${corpus.length} 篇`

    const batches = []
    for (let index = 0; index < corpus.length; index += batchSize) {
      batches.push(corpus.slice(index, index + batchSize))
    }
    job.total = batches.length + 1

    const notes = []
    for (const [index, batch] of batches.entries()) {
      if (signal.aborted) throw new Error('已取消')
      job.phase = `提炼第 ${index + 1}/${batches.length} 批`
      const samples = []
      for (const document of batch) {
        if (signal.aborted) throw new Error('已取消')
        try {
          const excerpt = await loadExcerpt(document, perDocChars)
          if (excerpt.length < 120) continue
          samples.push({ path: document.path, excerpt })
        } catch {
          // A broken file must not kill the whole distillation.
        }
      }
      if (samples.length) {
        const reply = await callModel(service, {
          provider,
          model,
          system,
          prompt: buildBatchPrompt(samples),
          signal,
          maxTokens: 2048,
        })
        const parsed = parseJsonReply(reply)
        const normalized = normalizeStructured(parsed)
        if (Object.keys(normalized).length) notes.push(normalized)
        else if (parsed) notes.push({ raw: JSON.stringify(parsed).slice(0, 4000) })
        else notes.push({ raw: reply.slice(0, 4000) })
      }
      job.done = index + 1
    }

    if (!notes.length) {
      throw new Error('没有取到任何可用文本：选题里可能全是空文档。')
    }

    job.phase = '汇总成基因'
    const merged = await callModel(service, {
      provider,
      model,
      system,
      prompt: buildMergePrompt(notes),
      signal,
      maxTokens: 4096,
    })
    job.done = job.total

    const splitAt = merged.indexOf('\n---')
    const jsonPart = splitAt > 0 ? merged.slice(0, splitAt) : merged
    const markdownPart = splitAt > 0 ? merged.slice(splitAt + 4) : ''
    let structured = normalizeStructured(parseJsonReply(jsonPart))
    if (!Object.keys(structured).length) structured = normalizeStructured(parseJsonReply(merged))
    const markdown = markdownPart.trim().startsWith('##')
      ? markdownPart.trim()
      : Object.keys(structured).length
        ? genomeMarkdownFallback(structured)
        : ''
    if (!markdown) {
      throw new Error(
        '模型这次没有按要求返回文风描述（既没有 Markdown 段落，也没有可识别的字段）。请重试一次，或换一个更大的模型。',
      )
    }

    return {
      markdown,
      structured,
      oneLine: structured?.oneLine ?? '',
      corpus: {
        mode,
        directories,
        authors,
        docs: corpus.length,
        batches: batches.length,
        perDocChars,
        batchSize,
      },
      model: { provider, model },
      docs: corpus.slice(0, 300).map((doc) => ({
        library: doc.library.name,
        path: doc.path,
        chars: doc.size,
      })),
      durationMs: Date.now() - job.startedAt,
    }
  }

  function startDistill(payload = {}) {
    const job = createJob(payload)
    void (async () => {
      try {
        job.result = await runDistill(job)
        job.status = 'done'
        job.phase = '完成'
      } catch (error) {
        job.status = job.controller.signal.aborted ? 'cancelled' : 'failed'
        job.error = error?.message ?? String(error)
        if (job.status === 'cancelled') job.phase = '已取消'
      } finally {
        job.finishedAt = Date.now()
      }
    })()
    return { id: job.id }
  }

  function viewJob(id) {
    const job = jobs.get(id)
    if (!job) return undefined
    return {
      id: job.id,
      status: job.status,
      phase: job.phase,
      done: job.done,
      total: job.total,
      message: job.message,
      error: job.error,
      elapsedMs: (job.finishedAt || Date.now()) - job.startedAt,
      result: job.result,
    }
  }

  function cancelJob(id) {
    const job = jobs.get(id)
    if (!job) return false
    if (job.status === 'running') job.controller.abort()
    return true
  }

  async function readGenomeIndex() {
    try {
      return JSON.parse(await readFile(path.join(styleDir(), GENOME_INDEX), 'utf8'))
    } catch {
      return { genomes: [] }
    }
  }

  async function saveGenome({ markdown, structured = {}, oneLine = '', title = '', corpus = {}, model = {} } = {}) {
    if (typeof markdown !== 'string' || markdown.trim() === '') {
      const error = new Error('基因内容为空，无法保存。')
      error.status = 400
      throw error
    }
    const id = `genome-${nowStamp()}-${sha1(markdown).slice(0, 6)}`
    const dir = styleDir()
    const mdPath = path.join(dir, `${id}.md`)
    await mkdir(dir, { recursive: true })
    await writeFile(mdPath, `${markdown.trim()}\n`, 'utf8')
    const record = {
      id,
      title: title || oneLine || `文风基因 ${nowStamp()}`,
      oneLine,
      createdAt: new Date().toISOString(),
      chars: markdown.length,
      corpus,
      model,
      structured,
      file: mdPath,
    }
    await writeJson(path.join(dir, `${id}.json`), record)
    const index = await readGenomeIndex()
    index.genomes = [record, ...(index.genomes ?? []).filter((item) => item.id !== id)]
    await writeJson(path.join(dir, GENOME_INDEX), index)
    return record
  }

  async function listGenomes() {
    const index = await readGenomeIndex()
    return index.genomes ?? []
  }

  async function readGenome(id) {
    const index = await readGenomeIndex()
    const record = (index.genomes ?? []).find((item) => item.id === id) ?? (index.genomes ?? [])[0]
    if (!record) {
      const error = new Error('还没有保存过文风基因。')
      error.status = 404
      throw error
    }
    const markdown = await readFile(record.file, 'utf8').catch(() => '')
    return { ...record, markdown }
  }

  async function deleteGenome(id) {
    const index = await readGenomeIndex()
    const record = (index.genomes ?? []).find((item) => item.id === id)
    if (!record) {
      const error = new Error('没有这个基因。')
      error.status = 404
      throw error
    }
    await rm(record.file, { force: true })
    await rm(path.join(styleDir(), `${id}.json`), { force: true })
    index.genomes = (index.genomes ?? []).filter((item) => item.id !== id)
    await writeJson(path.join(styleDir(), GENOME_INDEX), index)
    return { deleted: id }
  }

  /** Write the genome as a local DSH skill so gongwen sessions can load it. */
  async function applySkill({ id, skillName = 'wenfeng-jiyin' } = {}) {
    const genome = await readGenome(id)
    const name = safeSegment(skillName) || 'wenfeng-jiyin'
    const directory = path.join(skillsDir, name)
    await mkdir(directory, { recursive: true })
    const front = [
      '---',
      `name: ${name}`,
      `description: 从本机领导讲话知识库蒸馏出的「文风基因与行文范式」（${genome.title}）。写讲话稿、汇报、经验材料时加载，用来约束句长、段落推进、标题句式、修辞与用词，并避开本库几乎不用的写法。`,
      `whenToUse: 用 gongwen（公文写作）模式起草或改写材料、需要贴近本地领导讲话的文风时；或用户说「按文风基因写」「用 wenfeng-jiyin」。`,
      '---',
      '',
      `# 文风基因与行文范式`,
      '',
      `> 来源：本机知识库蒸馏（${genome.createdAt}，语料 ${genome.corpus?.docs ?? '?'} 篇，模型 ${genome.model?.provider ?? '?'}/${genome.model?.model ?? '?'}）。`,
      '> 用法：写作前通读一遍；成稿后逐条对照「明确禁止」与「句子与节奏」自检。',
      '',
      genome.markdown.trim(),
      '',
      '## 使用边界',
      '',
      '- 这份基因约束的是**怎么写**，不是**写什么**：事实、数据、案例仍必须来自检索（kb_search / kb_read）并带出处。',
      '- 与上位要求冲突时，政治口径与本单位规范优先。',
      '- 基因是按一批语料统计出来的倾向，不是铁律；某篇材料需要更硬的指令口吻时，允许偏离并说明理由。',
      '',
    ].join('\n')
    const file = path.join(directory, 'SKILL.md')
    await writeFile(file, front, 'utf8')
    return { skill: name, file, title: genome.title }
  }

  async function describe() {
    const config = options.style ?? {}
    return {
      enabled: true,
      skillsDir,
      seedAuthors: seedNames,
      defaults: {
        maxDocs: config.maxDocs ?? 0,
        perDocChars: config.perDocChars ?? 6000,
        batchSize: config.batchSize ?? 6,
      },
    }
  }

  return {
    describe,
    listModels,
    buildAuthorIndex,
    tree,
    resolveCorpus,
    startDistill,
    viewJob,
    cancelJob,
    saveGenome,
    listGenomes,
    readGenome,
    deleteGenome,
    applySkill,
  }
}
