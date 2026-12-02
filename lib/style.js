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
import { buildRegionTree, classifyRegion, matchRegion, regionLabel } from './region.js'
import { readSourceText, scanFiles } from './scan.js'

const STYLE_DIR = 'style'
const AUTHOR_INDEX = 'author-index.json'
const GENOME_INDEX = 'index.json'

/** Only these formats are worth distilling; PDFs are skipped (OCR is slow and lossy). */
const CORPUS_EXTENSIONS = ['.docx', '.doc', '.wps', '.txt', '.md', '.markdown']

/** Short standalone lines that look like a name but are headings/labels/fields. */
const NAME_STOP = new Set([
  '其他', '其余', '附注', '注释', '备注', '目录', '前言', '引言', '正文', '附件',
  '主要做法', '主要特点', '主要成效', '发言提纲', '讲话提纲', '调研报告', '工作报告',
  '工作情况', '政策背景', '素材金句', '工作总结', '存在问题', '下步打算', '下一步',
  '指导思想', '总体要求', '重点任务', '保障措施', '有关情况', '基本情况', '汇报提纲',
  '同志们', '大家好', '谢谢大家', '完毕', '小结', '结论', '摘要', '关键词',
  '正文内容', '内容提要', '工作汇报', '汇报材料', '有关材料', '参考资料',
  // Resume fields: these used to be detected as names ("出生", "籍贯" …).
  '出生', '出生年月', '籍贯', '民族', '性别', '学历', '学位', '职称', '职务',
  '简历', '入党时间', '参加工作时间', '联系电话', '电子邮箱', '政治面貌', '工作单位',
  // Place names that sit on their own line inside compilations.
  '福建省', '江苏省', '浙江省', '湖南省', '广东省', '山东省', '河南省', '四川省',
  '宁德', '福安', '福鼎', '霞浦', '寿宁', '周宁', '柘荣', '屏南', '古田', '蕉城',
  '苏州', '泰州', '杭州', '温州', '上海', '北京', '南京', '常德',
])

/** High-confidence signature forms; capture group 1 is the name. */
const AUTHOR_HIGH = [
  /作者[:：]\s*([\u4e00-\u9fa5]{2,4})/,
  /^——+\s*([\u4e00-\u9fa5]{2,4})\s*$/,
  /^([\u4e00-\u9fa5]{2,4})\s*[（(]\s*(?:19|20)\d{2}\s*年/, // 叶其发（2023年3月2日）
]

/** Weaker but still structured: "郭锡文同志", "叶其发在…会议上的讲话". */
const AUTHOR_MEDIUM = [
  /^([\u4e00-\u9fa5]{2,4})同志/,
  /^([\u4e00-\u9fa5]{2,4})\s*(?:在|于)[^。]{0,30}(?:会议|大会|座谈会|汇报会|论坛|峰会)上?的?(?:讲话|发言|致辞|报告)/,
]

/** A bare short line is only trusted next to a date/讲话 line — never on its own. */
const NAME_LINE = /^([\u4e00-\u9fa5]{2,3})$/
const NEIGHBOR_CUE = /(?:19|20)\d{2}\s*年|讲话|发言|致辞|报告|汇报|署名|作者/

const CONFIDENCE_RANK = { high: 3, medium: 2, low: 1, none: 0 }

/**
 * Words that make a candidate obviously not a person: topic words ("网评文章"
 * "乡村振兴"), and lines that merely *start* like a name ("以习近平""刚才建国""有的").
 * The folder-name rules produced a lot of these, so they are filtered centrally.
 */
const TOPIC_WORDS = [
  '文章', '讲话', '致辞', '座谈', '调研', '报告', '汇报', '材料', '工作', '建设',
  '乡村', '述责', '述廉', '党建', '环境', '水利', '林业', '文旅', '项目', '安全',
  '宣传', '活动', '其他', '述职', '网评', '经济', '政治', '文化', '社会', '生态',
  '会议', '方案', '总结', '提纲', '汇编', '金句', '汇总', '体会', '心得',
]
const NOT_NAME_START = /^[以从对在把被让这那其为由经无关有的和与就要是不没很最更也还并且或因而则所之于此该本各每刚]/

/** Could this string plausibly be a person's name? */
export function plausibleName(name) {
  if (!name) return false
  if (!/^[\u4e00-\u9fa5]{2,4}$/.test(name)) return false
  if (NAME_STOP.has(name)) return false
  if (NOT_NAME_START.test(name)) return false
  return !TOPIC_WORDS.some((word) => name.includes(word))
}

/** Is this document an anthology (金句/汇编/宝典) rather than one person's speech? */
export function isCompilation(relativePath) {
  const normalized = String(relativePath).split(/[\\/]/).join('/')
  if (normalized.includes('素材金句/素材金句')) return true
  const name = normalized.split('/').pop() ?? ''
  return /汇编|宝典|锦囊|金句|300套|100例|四十个|公文写作/.test(name)
}

function signatureZone(text) {
  const lines = text.split('\n').map((line) => line.trim()).filter(Boolean)
  return [...lines.slice(0, 18), ...lines.slice(-8)]
}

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


/**
 * Guess the author of one document.
 *
 * Only structured signatures (——名字 / 作者：名字 / 名字（日期）/ 名字同志) and
 * explicitly person-named folders count as evidence. Body mentions never create
 * an author on their own: a speech that merely names a leader must not be
 * attributed to them. Anthologies (金句/汇编) have no single author.
 *
 * @param {object} input
 * @param {string} input.relativePath
 * @param {string} input.text
 * @param {string[]} [input.seedNames]  known names from config (`style.authors`)
 * @param {string[]} [input.vocabulary] names confirmed by an earlier scan
 * @returns {{ name: string, basis: string, confidence: 'high'|'medium'|'low' } | undefined}
 */
export function detectAuthor({ relativePath = '', text = '', seedNames = [], vocabulary = [] }) {
  if (isCompilation(relativePath)) return undefined
  const zone = signatureZone(text)
  const seed = new Set(seedNames.filter(Boolean))
  const known = new Set([...seed, ...(vocabulary ?? []).filter(Boolean)])
  const bodyCount = (name) => (name ? text.split(name).length - 1 : 0)
  const hits = []

  // 1) Structured signatures: authoritative.
  for (const line of zone) {
    let matched = false
    for (const pattern of AUTHOR_HIGH) {
      const match = pattern.exec(line)
      const name = match?.[1]
      if (!plausibleName(name)) continue
      hits.push({ name, basis: '署名', confidence: 'high' })
      matched = true
      break
    }
    if (matched) continue
    for (const pattern of AUTHOR_MEDIUM) {
      const match = pattern.exec(line)
      const name = match?.[1]
      if (!plausibleName(name)) continue
      hits.push({ name, basis: '署名（弱）', confidence: 'medium' })
      break
    }
  }

  // 2) Only explicitly person-named folders count; a four-character folder such
  //    as 网评文章/乡村振兴 is a topic, not an author.
  const segments = relativePath.split(/[\\/]/).filter(Boolean)
  for (const segment of segments.slice(0, -1)) {
    const cleaned = segment.replace(/[_＿]$/, '')
    const explicit = /[_＿]$/.test(segment)
    if (!explicit && !known.has(cleaned)) continue
    if (!plausibleName(cleaned)) continue
    hits.push({ name: cleaned, basis: explicit ? '人名目录' : '目录名（名单内）', confidence: 'medium' })
  }

  // 4) The very common two-line signature: a bare name line immediately above
  //    the date line, e.g. "郭锡文\n（2021年3月5日）".
  const zoneLines = text.split('\n').map((line) => line.trim()).filter(Boolean)
  const DATE_LINE = /^[（(]\s*(?:19|20)\d{2}\s*年/
  for (let index = 0; index < zoneLines.length - 1; index += 1) {
    const name = /^([\u4e00-\u9fa5]{2,4})$/.exec(zoneLines[index])?.[1]
    if (!plausibleName(name)) continue
    if (DATE_LINE.test(zoneLines[index + 1])) {
      hits.push({ name, basis: '签名+日期', confidence: 'high' })
    }
  }

  // 3) A bare short line needs a neighbouring date/讲话 cue *and* the name must
  //    already be trusted (seed list / previous high-confidence scan), otherwise
  //    "出生"、"地区" 这种也会被当成人名。
  for (let index = 0; index < zoneLines.length; index += 1) {
    const match = NAME_LINE.exec(zoneLines[index])
    const name = match?.[1]
    if (!plausibleName(name)) continue
    if (!known.has(name)) continue
    const neighbor = [zoneLines[index - 1], zoneLines[index + 1]].filter(Boolean).join(' ')
    if (NEIGHBOR_CUE.test(neighbor) && bodyCount(name) >= 2) {
      hits.push({ name, basis: '单独署名行', confidence: 'low' })
    }
  }

  // Seed names are trusted, but only when the line itself looks like a
  // signature ("张永宁"、"张永宁同志："), not when the name is mentioned mid-sentence.
  for (const name of seed) {
    const hit = zone.some((line) => line.length <= 12 && (line === name || line.startsWith(name)))
    if (hit) hits.push({ name, basis: '名单命中', confidence: 'medium' })
  }

  if (!hits.length) return undefined

  const grouped = new Map()
  for (const hit of hits) {
    const entry = grouped.get(hit.name) ?? { name: hit.name, rank: 0, count: 0, basis: hit.basis, confidence: hit.confidence }
    entry.count += 1
    const rank = CONFIDENCE_RANK[hit.confidence] ?? 0
    if (rank > entry.rank) {
      entry.rank = rank
      entry.basis = hit.basis
      entry.confidence = hit.confidence
    }
    grouped.set(hit.name, entry)
  }
  const ranked = [...grouped.values()].sort(
    (a, b) => b.rank - a.rank || b.count - a.count || bodyCount(b.name) - bodyCount(a.name),
  )
  const best = ranked[0]
  // Several equally strong, different signatures: keep the best one but say so.
  const rivals = ranked.filter((item) => item.name !== best.name && item.rank === best.rank)
  return {
    name: best.name,
    basis: rivals.length ? `${best.basis}（另有 ${rivals.length} 个同级别候选）` : best.basis,
    confidence: best.confidence,
  }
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

const GENOME_FIELDS = ['oneLine', 'sentence', 'paragraph', 'structure', 'titles', 'rhetoric', 'numbers', 'lexicon', 'taboo', 'samples']

/**
 * A model answer can be cut off mid-sentence (provider output caps, dropped
 * streams). The structured JSON usually survives because it comes first, so
 * the genome can always be rebuilt from it instead of saving half a sentence.
 */
export function markdownLooksComplete(markdown, structured = {}) {
  const sections = (String(markdown ?? '').match(/^##\s/gm) ?? []).length
  const known = GENOME_FIELDS.filter((key) => structured?.[key]).length
  if (known >= 6 && sections < 6) return false
  const tail = String(markdown ?? '').trim().split('\n').filter(Boolean).slice(-1)[0] ?? ''
  return !/，|、|；|：|（|“|用|的$/.test(tail)
}

export function markdownFromStructured(structured) {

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

  const OVERRIDE_FILE = 'author-overrides.json'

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

  async function readOverrides() {
    try {
      const file = path.join(styleDir(), OVERRIDE_FILE)
      return JSON.parse(await readFile(file, 'utf8'))
    } catch {
      return {}
    }
  }

  function overrideKey(libraryId, documentPath) {
    return `${libraryId}|${String(documentPath).split(/[\\/]/).join('/')}`
  }

  /** Pin or clear one document's author by hand; survives rescans. */
  async function setAuthorOverride({ libraryId = '', path: documentPath = '', author = '', basis = '' } = {}) {
    if (!documentPath) {
      const error = new Error('缺少文件路径。')
      error.status = 400
      throw error
    }
    const overrides = await readOverrides()
    const key = overrideKey(libraryId, documentPath)
    const current = { ...(overrides[key] ?? {}) }
    if (author) {
      overrides[key] = { ...current, author, basis: basis || '人工校正', confidence: 'high' }
    } else {
      delete current.author
      delete current.basis
      delete current.confidence
      if (Object.keys(current).length) overrides[key] = current
      else delete overrides[key]
    }
    await writeJson(path.join(styleDir(), OVERRIDE_FILE), overrides)
    return { key, author, cleared: !author }
  }

  /** Levels are derived from how deep the hand-picked region goes. */
  function regionFromOverride({ province = '', city = '', county = '' } = {}) {
    const level = county ? '县级' : city ? '市级' : province ? '省级' : '未定'
    return { province, city, county, level, basis: '人工校正', confidence: 'high' }
  }

  /**
   * Pin or clear one document's 省/市/县 by hand. An empty value clears the
   * correction; the automatic classification then applies again on next scan.
   */
  async function setRegionOverride({
    libraryId = '',
    path: documentPath = '',
    region = '',
    province = '',
    city = '',
    county = '',
  } = {}) {
    if (!documentPath) {
      const error = new Error('缺少文件路径。')
      error.status = 400
      throw error
    }
    let parts = [province, city, county]
    if (region && !province && !city && !county) {
      parts = String(region).split('/')
    }
    const picked = {
      province: (parts[0] ?? '').trim(),
      city: (parts[1] ?? '').trim(),
      county: (parts[2] ?? '').trim(),
    }
    // A city without a province (or a county without a city) is incoherent:
    // fill the gaps the way the tree presents them is impossible, so refuse.
    if ((picked.city && !picked.province) || (picked.county && !picked.city)) {
      const error = new Error('地域要按「省 / 设区市 / 县（市、区）」顺序逐级填写。')
      error.status = 400
      throw error
    }
    const overrides = await readOverrides()
    const key = overrideKey(libraryId, documentPath)
    const current = { ...(overrides[key] ?? {}) }
    const has = Boolean(picked.province)
    if (has) {
      overrides[key] = {
        ...current,
        regionOverridden: true,
        province: picked.province,
        city: picked.city,
        county: picked.county,
        regionBasis: '人工校正',
      }
    } else {
      delete current.regionOverridden
      delete current.province
      delete current.city
      delete current.county
      delete current.regionBasis
      if (Object.keys(current).length) overrides[key] = current
      else delete overrides[key]
    }
    await writeJson(path.join(styleDir(), OVERRIDE_FILE), overrides)
    return { key, region: has ? parts.filter(Boolean).join('/') : '', cleared: !has }
  }

  /**
   * Pin or clear the same author / region for many documents in one write.
   * The single-document setters rewrite the whole override file; calling them
   * in a loop over a few hundred files would thrash the disk and lose edits,
   * so batch edits reuse one read/modify/write pass.
   */
  async function setManyOverrides({ kind = 'author', items = [], value = '' } = {}) {
    if (kind !== 'author' && kind !== 'region') {
      const error = new Error('批量校正只支持 kind = author 或 region。')
      error.status = 400
      throw error
    }
    const targets = Array.isArray(items) ? items.filter((item) => item && item.path) : []
    if (targets.length === 0) {
      const error = new Error('没有选中任何文件。')
      error.status = 400
      throw error
    }
    const text = String(value ?? '').trim()
    let picked = null
    if (kind === 'region') {
      const parts = text.split('/').map((part) => part.trim())
      picked = { province: parts[0] ?? '', city: parts[1] ?? '', county: parts[2] ?? '' }
      if ((picked.city && !picked.province) || (picked.county && !picked.city)) {
        const error = new Error('地域要按「省 / 设区市 / 县（市、区）」顺序逐级填写。')
        error.status = 400
        throw error
      }
    }
    const overrides = await readOverrides()
    const keys = []
    for (const item of targets) {
      const key = overrideKey(item.libraryId ?? '', item.path)
      const current = { ...(overrides[key] ?? {}) }
      keys.push(key)
      if (kind === 'author') {
        if (text) {
          overrides[key] = { ...current, author: text, basis: '人工校正', confidence: 'high' }
        } else {
          delete current.author
          delete current.basis
          delete current.confidence
          if (Object.keys(current).length) overrides[key] = current
          else delete overrides[key]
        }
      } else if (picked.province) {
        overrides[key] = {
          ...current,
          regionOverridden: true,
          province: picked.province,
          city: picked.city,
          county: picked.county,
          regionBasis: '人工校正',
        }
      } else {
        delete current.regionOverridden
        delete current.province
        delete current.city
        delete current.county
        delete current.regionBasis
        if (Object.keys(current).length) overrides[key] = current
        else delete overrides[key]
      }
    }
    await writeJson(path.join(styleDir(), OVERRIDE_FILE), overrides)
    const label = kind === 'author'
      ? text
      : picked.province
        ? [picked.province, picked.city, picked.county].filter(Boolean).join('/')
        : ''
    return { kind, updated: keys.length, value: label, cleared: !label }
  }

  /**
   * Scan the corpus once: author signature, confidence and province→city→county.
   * Cached on disk; `force` re-scans.
   */
  async function buildAuthorIndex({ force = false, signal } = {}) {
    const overrides = await readOverrides()
    if (!force) {
      const cached = await readAuthorIndex()
      if (cached?.documents?.length && cached.version === 4) return cached
    }
    // Only names the previous scan was *sure* about are reused: feeding medium /
    // low-confidence guesses back in is what turned 网评文章 into an "author".
    const previous = await readAuthorIndex()
    const vocabulary = (previous?.authors ?? [])
      .filter((item) => item.confidence === 'high' && plausibleName(item.name))
      .map((item) => item.name)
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
        vocabulary,
      })
      const key = overrideKey(document.library.id, document.path)
      const override = overrides[key]
      const region =
        override?.regionOverridden === true
          ? regionFromOverride(override)
          : classifyRegion({ path: document.path, text })
      const author = override?.author ? override.author : detected?.name ?? ''
      rows.push({
        libraryId: document.library.id,
        libraryName: document.library.name,
        path: document.path,
        author,
        basis: override ? override.basis : detected?.basis ?? '',
        confidence: override ? override.confidence : detected?.confidence ?? 'none',
        overridden: Boolean(override),
        province: region.province,
        city: region.city,
        county: region.county,
        regionLevel: region.level,
        regionBasis: region.basis,
        chars: text.length,
      })
    }
    const counts = new Map()
    for (const row of rows) {
      if (!row.author) continue
      const entry = counts.get(row.author) ?? { count: 0, confidence: 'none' }
      entry.count += 1
      if (CONFIDENCE_RANK[row.confidence] > CONFIDENCE_RANK[entry.confidence]) entry.confidence = row.confidence
      counts.set(row.author, entry)
    }
    const authors = [...counts.entries()]
      .map(([name, entry]) => ({ name, count: entry.count, confidence: entry.confidence }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'))
    const index = {
      version: 4,
      builtAt: new Date().toISOString(),
      total: rows.length,
      unassigned: rows.filter((row) => !row.author).length,
      corrected: rows.filter((row) => row.overridden).length,
      authors,
      regions: buildRegionTree(rows),
      documents: rows,
    }
    await writeJson(path.join(styleDir(), AUTHOR_INDEX), index)
    return index
  }

  async function tree({ signal } = {}) {
    const documents = await listCorpusDocuments(libraries, { signal, options })
    const cached = await readAuthorIndex()
    return {
      total: documents.length,
      bytes: documents.reduce((sum, doc) => sum + (doc.size ?? 0), 0),
      directories: buildTree(documents),
      // File-level selection needs the flat list; paths are enough for the UI.
      files: documents.map((doc) => ({
        libraryId: doc.library.id,
        libraryName: doc.library.name,
        path: doc.path.split(/[\\/]/).join('/'),
        size: doc.size ?? 0,
      })),
      authors: cached?.authors ?? null,
      regions: cached?.regions ?? null,
      indexedAt: cached?.builtAt ?? '',
    }
  }

  async function resolveCorpus({
    mode = 'all',
    directories = [],
    paths = [],
    authors = [],
    regions = [],
    maxDocs = 0,
    signal,
  } = {}) {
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
    } else if (mode === 'regions') {
      const wanted = regions.filter(Boolean)
      if (!wanted.length) {
        const error = new Error('请至少勾选一个地域。')
        error.status = 400
        throw error
      }
      const index = await buildAuthorIndex({ signal })
      const allowed = new Set(
        index.documents
          .filter((row) => wanted.some((key) => matchRegion(row, key)))
          .map((row) => `${row.libraryId}|${row.path}`),
      )
      picked = documents.filter((doc) => allowed.has(`${doc.library.id}|${doc.path}`))
    } else if (mode === 'files') {
      const wanted = new Set(
        paths.filter(Boolean).map((item) => {
          const raw = String(item)
          const [, maybePath] = raw.split('|')
          return (maybePath ?? raw).split(/[\\/]/).join('/')
        }),
      )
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
      changedAt: Date.now(),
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
      regions = [],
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
    const corpus = await resolveCorpus({ mode, directories, authors, paths, regions, maxDocs, signal })
    job.message = `选中 ${corpus.length} 篇`

    const batches = []
    for (let index = 0; index < corpus.length; index += batchSize) {
      batches.push(corpus.slice(index, index + batchSize))
    }
    job.total = batches.length + 1
    // A full-library run is hundreds of batches; done one at a time that is hours.
    // Batches are independent, so run a few at once and keep the merged notes in
    // the original order (the merge prompt reads them as a sequence).
    const concurrency = Math.max(
      1,
      Math.min(8, Number(job.payload.concurrency ?? styleConfig.concurrency ?? 3) || 3),
    )
    const notes = new Array(batches.length).fill(null)
    let cursor = 0
    let finishedBatches = 0
    const worker = async () => {
      for (;;) {
        const index = cursor
        cursor += 1
        if (index >= batches.length) return
        if (signal.aborted) throw new Error('已取消')
        const batch = batches[index]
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
          if (Object.keys(normalized).length) notes[index] = normalized
          else if (parsed) notes[index] = { raw: JSON.stringify(parsed).slice(0, 4000) }
          else notes[index] = { raw: reply.slice(0, 4000) }
        }
        finishedBatches += 1
        job.done = finishedBatches
        job.phase = `提炼第 ${finishedBatches}/${batches.length} 批`
        job.changedAt = Date.now()
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(concurrency, batches.length) }, () => worker()),
    )
    const collected = notes.filter(Boolean)
    if (!collected.length) {
      throw new Error('没有取到任何可用文本：选题里可能全是空文档。')
    }

    job.phase = '汇总成基因'
    job.changedAt = Date.now()
    const merged = await callModel(service, {
      provider,
      model,
      system,
      prompt: buildMergePrompt(collected),
      signal,
      maxTokens: 8192,
    })
    job.done = job.total

    const splitAt = merged.indexOf('\n---')
    const jsonPart = splitAt > 0 ? merged.slice(0, splitAt) : merged
    const markdownPart = splitAt > 0 ? merged.slice(splitAt + 4) : ''
    let structured = normalizeStructured(parseJsonReply(jsonPart))
    if (!Object.keys(structured).length) structured = normalizeStructured(parseJsonReply(merged))
    const modelMarkdown = markdownPart.trim()
    const usableMarkdown = modelMarkdown.startsWith('##')
      ? modelMarkdown
      : Object.keys(structured).length
        ? markdownFromStructured(structured)
        : ''
    const markdown = usableMarkdown && markdownLooksComplete(usableMarkdown, structured)
      ? usableMarkdown
      : Object.keys(structured).length >= 6
        ? markdownFromStructured(structured)
        : usableMarkdown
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
      idleMs: Date.now() - (job.changedAt || job.startedAt),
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

  /**
   * Write one or more genomes as a single local DSH skill.
   * 多份基因时按「共性优先」合并：先写合集规则，再逐份列出正文。
   */
  async function applySkill({ id, ids, skillName = 'wenfeng-jiyin' } = {}) {
    const wanted = Array.isArray(ids) && ids.length > 0 ? ids.map((item) => String(item)) : id ? [String(id)] : []
    if (wanted.length === 0) {
      const error = new Error('请至少选择一份基因再运用。')
      error.status = 400
      throw error
    }
    const genomes = []
    const index = await readGenomeIndex()
    for (const key of wanted) {
      const record = (index.genomes ?? []).find((item) => item.id === key)
      if (!record) {
        const error = new Error(`没有这个基因：${key}（可能已删除，刷新一下列表）。`)
        error.status = 404
        throw error
      }
      genomes.push({ ...record, markdown: await readFile(record.file, 'utf8').catch(() => '') })
    }
    const name = safeSegment(skillName) || 'wenfeng-jiyin'
    const directory = path.join(skillsDir, name)
    await mkdir(directory, { recursive: true })
    const multiple = genomes.length > 1
    const title = multiple
      ? genomes.map((genome) => genome.title).join(' + ')
      : genomes[0].title
    const createdAt = genomes.map((genome) => genome.createdAt ?? '').sort().slice(-1)[0] ?? ''
    const provider = genomes[0].model?.provider ?? '?'
    const model = genomes[0].model?.model ?? '?'
    const head = [
      '---',
      `name: ${name}`,
      `description: 从本机领导讲话知识库蒸馏出的「文风基因与行文范式」（${title}${multiple ? `，共 ${genomes.length} 份` : ''}）。写讲话稿、汇报、经验材料时加载，用来约束句长、段落推进、标题句式、修辞与用词，并避开本库几乎不用的写法。`,
      `whenToUse: 用 gongwen（公文写作）模式起草或改写材料、需要贴近本地领导讲话的文风时；或用户说「按文风基因写」「用 wenfeng-jiyin」。`,
      '---',
      '',
    ]
    const guide = [
      '# 文风基因与行文范式' + (multiple ? '（合集）' : ''),
      '',
      `> 来源：本机知识库蒸馏${multiple ? `，${genomes.length} 份基因合并` : ''}（最新一份 ${String(createdAt).slice(0, 10)}，语料 ${genomes[0].corpus?.docs ?? '?'} 篇起，模型 ${provider}/${model}）。`,
      multiple
        ? '> 用法：写作前先读「生效的基因」与「取舍规则」，再按顺序对照每份基因的自检项；同一处冲突以靠前的基因为准。'
        : '> 用法：写作前通读一遍；成稿后逐条对照「明确禁止」与「句子与节奏」自检。',
      '',
    ]
    const list = multiple
      ? [
          '## 生效的基因',
          '',
          ...genomes.map((genome, index) => `${index + 1}. ${genome.title || genome.id}${genome.oneLine ? `——${genome.oneLine}` : ''}`),
          '',
          '## 多份基因同时生效时怎么取舍',
          '',
          '- **共性优先**：多份都强调的做法（同样的句长区间、同样的段落推进、同样的禁用写法）按最严的那条执行。',
          '- **冲突按顺序**：同一处给出不同数值或句式时，优先靠前那份（第 1 条最贴近本次要写的文种）；拿不准就说清依据。',
          '- **语体就近**：讲话类基因约束讲话稿，政论/报告类基因约束汇报；一篇稿子里不要混用两种语体。',
          '- **总量控制**：基因只约束「怎么写」，事实与数据仍来自检索并带出处；篇幅与结构以文种要求为准。',
          '',
        ]
      : []
    const body = multiple
      ? genomes.map((genome, index) => [
          `## 基因 ${index + 1}：${genome.title || genome.id}`,
          '',
          `> 蒸馏于 ${String(genome.createdAt ?? '').slice(0, 10)} · 语料 ${genome.corpus?.docs ?? '?'} 篇 · 模型 ${genome.model?.provider ?? '?'}/${genome.model?.model ?? '?'}`,
          '',
          genome.markdown.trim(),
          '',
        ].join('\n')).join('\n')
      : [genomes[0].markdown.trim(), ''].join('\n')
    const tail = [
      '## 使用边界',
      '',
      '- 这份基因约束的是**怎么写**，不是**写什么**：事实、数据、案例仍必须来自检索（kb_search / kb_read）并带出处。',
      '- 与上位要求冲突时，政治口径与本单位规范优先。',
      '- 基因是按一批语料统计出来的倾向，不是铁律；某篇材料需要更硬的指令口吻时，允许偏离并说明理由。',
      '',
    ].join('\n')
    const content = [...head, ...guide, ...list, body, '', tail].join('\n')
    const file = path.join(directory, 'SKILL.md')
    await writeFile(file, content, 'utf8')
    return {
      skill: name,
      file,
      title,
      genomes: genomes.map((genome) => ({ id: genome.id, title: genome.title })),
      note: multiple
        ? `已把 ${genomes.length} 份基因合并写入技能 ${name}（含取舍规则）。`
        : `已把基因写入技能 ${name}。`,
    }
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
    setAuthorOverride,
    setRegionOverride,
    setManyOverrides,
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
