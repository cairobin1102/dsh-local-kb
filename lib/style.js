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
import { applyAuthorSuffix, planAuthorSuffix, undoAuthorSuffix } from './rename.js'
import { readSourceText, scanFiles } from './scan.js'
import { createZip } from './zip.js'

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
      // The index lives inside the library (`.dsh-kb/`), and a caller can hand
      // us scan options without the default excludes. Never distill our own
      // bookkeeping files back into the corpus.
      const first = relativePath.split(/[\\/]/)[0]
      if (first.startsWith('.')) continue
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

const GENOME_FIELDS = [
  'oneLine', 'persona', 'sentence', 'paragraph', 'structure', 'openers', 'closers',
  'titles', 'transitions', 'rhetoric', 'verbs', 'numbers', 'punctuation',
  'lexicon', 'taboo', 'antiPatterns', 'samples',
]

/**
 * A model answer can be cut off mid-sentence (provider output caps, dropped
 * streams). The structured JSON usually survives because it comes first, so
 * the genome can always be rebuilt from it instead of saving half a sentence.
 */
export function markdownLooksComplete(markdown, structured = {}) {
  const sections = (String(markdown ?? '').match(/^##\s/gm) ?? []).length
  const known = GENOME_FIELDS.filter((key) => structured?.[key]).length
  const lines = String(markdown ?? '').trim().split('\n').filter((line) => line.trim())
  const lastLine = (lines[lines.length - 1] ?? '').trim()
  // A genome that stops on a heading ("## 标题与小") is truncated even though the
  // tail test below finds no dangling punctuation.
  if (/^#/.test(lastLine)) return false
  if (known >= 12 && sections < 9) return false
  if (known >= 6 && sections < 6) return false
  const tail = String(markdown ?? '').trim().split('\n').filter(Boolean).slice(-1)[0] ?? ''
  // The old test only anchored 的$, so any finished line containing a comma was
  // judged incomplete. Judge the ENDING instead: a finished genome stops on a
  // sentence mark, a cut-off one stops on a comma, bracket, quote or bare word.
  return /[。！？…」』”）)】]$/.test(tail.trim()) && tail.trim().length >= 8
}

export function markdownFromStructured(structured) {
  const line = (key, title) =>
    structured?.[key] ? `## ${title}\n\n${structured[key]}\n` : ''
  const bullets = (key, title) =>
    Array.isArray(structured?.[key]) && structured[key].length
      ? `## ${title}\n\n${structured[key].map((item) => `- ${item}`).join('\n')}\n`
      : typeof structured?.[key] === 'string' && structured[key]
        ? `## ${title}\n\n${structured[key]}\n`
        : ''
  const anti = Array.isArray(structured?.antiPatterns) && structured.antiPatterns.length
    ? [
        '## AI 味反例与改写',
        '',
        ...structured.antiPatterns.map((item, index) => {
          const rows = [`${index + 1}. ❌ ${item?.bad ?? ''}`]
          if (item?.source) rows.push(`   - 原文该这么写：${item.source}`)
          if (item?.why) rows.push(`   - 差在哪：${item.why}`)
          return rows.join('\n')
        }),
        '',
      ].join('\n')
    : ''
  return [
    `## 文风画像\n\n${structured?.oneLine ?? ''}\n`,
    line('persona', '语体、身份与场合'),
    line('sentence', '句子与节奏'),
    line('paragraph', '段落推进'),
    line('structure', '篇章骨架'),
    line('openers', '开头句法'),
    line('closers', '结尾句法'),
    line('titles', '标题与小标题'),
    line('transitions', '过渡与衔接'),
    line('rhetoric', '修辞与语势'),
    line('verbs', '动词与搭配'),
    line('numbers', '数据与事实'),
    line('punctuation', '标点与版式'),
    line('lexicon', '词汇表'),
    line('taboo', '明确禁止'),
    anti,
    bullets('samples', '原文范句库'),
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * The persona the distiller should adopt. A "顶尖笔杆子" reads like someone
 * who has drafted for provincial leaders for twenty years: it names the exact
 * move, quotes the original, and never settles for "语言生动、逻辑严密".
 */
const DISTILL_SYSTEM = `你是一位在省级机关文稿处工作了二十年的笔杆子，带过三任主要领导，起草的领导讲话、调研报告、经验材料被大量转载。你的本事是「拆招」：看到一篇稿子就能说出它第几句立观点、一句多少字、小标题几个字、哪里用排比、哪里用数字、哪里在回避什么。你只讲可操作、可验收的规律，从不写"语言生动、气势恢宏、逻辑严密"这类评价性空话。你尊重原文：讲规律时一定引原句，绝不改写原句来凑模板。`

export const DISTILL_RULES = [
  '凡涉及长度、数量、频次，一律给出区间（如「25—40 字」「每篇 0—2 次」「每段 2—3 处」），不要写"较长""较多"。',
  '凡涉及句式，一律给可套用的模板（用「……」「××」占位），并附 1 条原文里的真实句子作对照。',
  '凡涉及风格判断，一律给反例：这类稿子里几乎不出现的写法，以及本该这么写却被写坏的样子。',
  '原文范句必须逐字照抄，不改标点、不删减、不做同义替换；短句取 20—60 字，长句可截到句号为止。',
  '描述要能落到键盘上：动词、虚词、序号层级、称谓、数字口径、标点用法都要说清。',
  '不要复述材料内容（讲了什么工作、什么成绩），只提炼「怎么写」。',
  '不要照搬通用公文常识（"公文要结构严谨"）；只写这批语料**特有**的倾向。',
  '不要并列同义词凑数（"抓好、抓实、抓细、抓到位"要么给出使用场景差异，要么只留一个）。',
].join('\n')

const BATCH_FIELDS = {
  persona: '"语体、身份与场合：谁在讲、对谁讲、什么场合讲；文中出现的第一人称/第二人称/无主语句各占什么比例；正式度到什么位置（能不能出现口语、能不能点名批评、能不能用感叹）"',
  sentence: '"句子与节奏：平均句长与长短句区间（给数字）；长短句怎么交替（哪类句子长、哪类句子短）；5—8 个高频固定句式（模板 + 原文 1 句）"',
  paragraph: '"段落推进：一段几句、每段多少字；段内怎么起、怎么转、怎么收；2—3 种段落模板（用原文短句举例）"',
  structure: '"篇章骨架：开头几句、主体几层、层与层什么关系、篇幅大致比例；结尾怎么收；给 1 个整篇骨架公式"',
  openers: '"开头句法：开头 1—2 句怎么起（时间/背景/目的/问题/定调），3 个开头模板 + 2 条原文开头句"',
  closers: '"结尾句法：最后 1—3 句怎么收（提要求/表决心/给时限/呼口号），3 个结尾模板 + 2 条原文结尾句"',
  titles: '"标题与小标题：主标题字数与词性、小标题字数与结构、是否成排比；同级标题字数是否整齐；3 个模板 + 1 组原文小标题"',
  transitions: '"过渡与衔接：层与层、段与段用什么词接（列 8—12 个实际用到的连接词）；有没有「一是/二要/同时/在此基础上」这类标记；原文 2 处例子"',
  rhetoric: '"修辞与语势：排比/对仗/引用/设问/比喻各自用不用、用在哪、每次几连、全篇几次；语势是递增还是平移；原文 2 例"',
  verbs: '"动词与搭配：8—12 个高频强动词；6—10 组动宾搭配（如「压实责任」「打通堵点」）；哪些动词几乎不用（如「搞好」「弄好」）"',
  numbers: '"数据与事实：每段/每篇大约几处数字；口径怎么写（时间范围、比较基准）；数字放在句子的什么位置；有没有出处、有没有小数；原文 2 例"',
  punctuation: '"标点与版式：序号层级（一、/（一）/1./①，实际用到哪几级）；分号、顿号、破折号、引号、书名号的使用习惯；每段句数与行数；小标题后是否接冒号"',
  lexicon: '"词汇表：12—20 个高频实词与特色用语，用 / 分隔；标注 3 个只有这类稿子才用的词"',
  taboo: '"明确禁止：这批稿子里几乎不出现的写法，8—12 条（如「不用第一人称抒情」「不用网络热词」「不用反问施压」「不写学术脚注」）"',
  antiPatterns: '"AI 味反例：3 组对照，每组 {source: 原文里真实的好句子, bad: 常见的 AI 化写法（与被蒸馏风格不搭的写法）, why: 一句话说清差在哪}"',
  samples: '"原文范句库：6—10 条原文句子（逐字照抄，20—60 字），覆盖开头/主体判断/提要求/结尾各 1—2 条"',
}

export function buildBatchPrompt(documents, { compact = false } = {}) {
  const blocks = documents.map(
    (doc, index) => `### 样本 ${index + 1}（${doc.path}）\n${doc.excerpt}`,
  )
  const fields = compact
    ? Object.keys(BATCH_FIELDS)
      .map((key) => `  "${key}": "一句话，40 字以内"`)
      .join(',\n')
    : Object.entries(BATCH_FIELDS).map(([key, hint]) => `  "${key}": ${hint}`).join(',\n')
  return `下面是地方党政机关领导讲话语料库中的 ${documents.length} 篇样本（节选，来自 ${documents.map((doc) => doc.path).join('；')}）。请按顶尖笔杆子的读法，提炼**可复用的写法规律**，不要复述工作内容。

${blocks}

${DISTILL_RULES}

输出一个 JSON 对象，字段如下（除注明外都是中文字符串）：
{
${fields}
}

注意：
- samples 与 antiPatterns.source 必须逐字取自上面的样本，不要自己造句；
- 每一条都要有数量区间或具体模板，读的人能照着写；
- 只写这批语料实际呈现的，样本里没有的特征宁可不写，也不要套通用公文模板。${compact ? '\n- 这一轮要求短：每个字段一句话，全文控制在 800 字以内。' : ''}

只输出 JSON，不要 markdown 代码块，不要解释。`
}

export function buildMergePrompt(notes, { compact = false } = {}) {
  const blocks = notes
    .map((note, index) => `### 批次 ${index + 1}\n${JSON.stringify(note)}`)
    .join('\n\n')
  if (compact) {
    return `把下面几批文风笔记合成一份统一的文风基因。多数批次都提到的保留，只出现一次且没有原文支撑的丢掉，矛盾的取更严格的那条。

只输出 JSON（不超过 700 字），键名：oneLine, persona, sentence, paragraph, structure, openers, closers, titles, transitions, rhetoric, verbs, numbers, punctuation, lexicon, taboo, antiPatterns, samples。

输入：
${blocks}`
  }
  return `下面是对同一语料库分批提炼得到的写作特征（JSON）。请像统稿一样把它们合成一份**统一、无矛盾、可直接照着写**的文风基因：多数批次都提到的保留并合并区间；只出现一次的，如果具体且有原文支撑就保留，否则丢掉；互相矛盾的，取更严格的那条并注明。

${DISTILL_RULES}

先输出一个 JSON 对象（控制在 900 字以内，键名与输入一致）：
{ "oneLine": "一句话概括（20 字以内，要抓住这批稿子最独特的习惯）", "persona": "...", "sentence": "...", "paragraph": "...", "structure": "...", "openers": "...", "closers": "...", "titles": "...", "transitions": "...", "rhetoric": "...", "verbs": "...", "numbers": "...", "punctuation": "...", "lexicon": "...", "taboo": "...", "antiPatterns": [{"source": "...", "bad": "...", "why": "..."}], "samples": ["...", "..."] }

然后用独占一行的 "---" 分隔，输出 Markdown 正文（从二级标题开始，不要出现一级标题 #）。总长 2000—3500 字，每节 3—8 行，宁可少写也不要写空话：
## 文风画像（一句话）
## 语体、身份与场合
## 句子与节奏
## 段落推进
## 篇章骨架
## 开头与收尾
## 标题与小标题
## 过渡与衔接
## 修辞与语势
## 动词与搭配
## 数据与事实
## 标点与版式
## 词汇表（用 / 分隔）
## 明确禁止（含 AI 味对照）
## 原文范句库（6—10 条，逐字原文）
## 可模仿的范句（3 条）

每节至少给 1 条「」引起来的原文句子做证据；「明确禁止」一节要给 2—3 组「❌坏写法 → ✅改法」对照；「标点与版式」要写清序号层级和每段句数。

输入：
${blocks}`
}

// `service` must be the live service object, not a detached `service.stream`:
// the host's stream() relies on `this` (it reaches for internals such as
// streamWithRegistration), so passing the bare function throws
// "Cannot read properties of undefined (reading 'streamWithRegistration')".
async function callModel(service, { provider, model, system, prompt, maxTokens = 4096, signal }) {
  let text = ''
  let reasoning = ''
  let failure
  let finish = ''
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
    else if (chunk?.type === 'reasoning-delta' && typeof chunk.text === 'string') reasoning += chunk.text
    else if (chunk?.type === 'finish') {
      finish = String(chunk.reason?.kind ?? chunk.reason ?? '')
      if (chunk.reason?.kind === 'error') {
        const message = chunk.reason.failure?.message
        failure = new Error(typeof message === 'string' && message ? message : '模型调用失败')
      }
    } else if (chunk?.type === 'error') {
      failure = new Error(String(chunk.error?.message ?? chunk.message ?? '模型调用失败'))
    }
  }
  if (failure) throw failure
  const trimmed = text.trim()
  if (trimmed && finish === 'max-tokens') {
    // The answer exists but the budget ran out mid-sentence, which silently
    // produced genomes that stopped on a heading. Tell the ladder to retry
    // bigger, and keep the partial text so a failed retry still leaves notes.
    const error = new Error(
      `模型输出被截断（finish=max-tokens，正文 ${trimmed.length} 字，maxTokens=${maxTokens}）`,
    )
    error.partialText = trimmed
    throw error
  }
  if (!trimmed) {
    // An empty answer used to flow on as `{ raw: '' }` and the merge step then
    // produced a genome whose every section said 缺语料. Fail loudly instead.
    const detail = `finish=${finish || '未知'}，思考 ${reasoning.length} 字，正文 0 字，maxTokens=${maxTokens}`
    throw new Error(
      `模型没有返回正文（${provider}/${model}）：${detail}。换一个模型，或把语料/提纲调少一点再试。`,
    )
  }
  return trimmed
}

/**
 * Models occasionally stop mid-JSON (maxTokens) or wrap the object in prose.
 * Repair the common damage instead of throwing the whole batch away.
 */
export function salvageJson(text) {
  const cleaned = String(text ?? '')
    .replace(/^\s*```(?:json)?/i, '')
    .replace(/```\s*$/, '')
  const start = cleaned.indexOf('{')
  if (start < 0) return undefined
  const body = cleaned.slice(start)
  const candidates = []
  const stack = []
  let inString = false
  let escape = false
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index]
    if (inString) {
      if (escape) escape = false
      else if (char === '\\') escape = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === '{' || char === '[') {
      stack.push(char)
      continue
    }
    if (char === '}' || char === ']') {
      stack.pop()
      if (!stack.length) {
        try {
          return JSON.parse(body.slice(0, index + 1))
        } catch {
          /* malformed inside, keep the candidate */
        }
      }
      candidates.push({ end: index + 1, open: stack.slice() })
      continue
    }
    // A comma right after a complete value is a safe place to stop.
    if (char === ',' && stack.length) candidates.push({ end: index, open: stack.slice() })
  }
  const closing = (open) => open.slice().reverse().map((char) => (char === '{' ? '}' : ']')).join('')
  for (let index = candidates.length - 1; index >= 0 && index >= candidates.length - 60; index -= 1) {
    const { end, open } = candidates[index]
    const slice = `${body.slice(0, end).replace(/,\s*$/, '')}${closing(open)}`
    try {
      return JSON.parse(slice)
    } catch {
      /* try one candidate earlier */
    }
  }
  // The reply stopped mid-value: drop that value and close what is still open.
  try {
    return JSON.parse(`${body.replace(/,\s*$/, '')}${closing(stack)}`)
  } catch {
    return undefined
  }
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

/**
 * Last-resort merge: when the model cannot answer, pick the most concrete value
 * each batch produced. Crude, but a partially usable genome beats an error page.
 */
export function mergeNotesLocally(notes) {
  const out = {}
  const lists = { samples: [], antiPatterns: [] }
  for (const note of notes) {
    if (!note || typeof note !== 'object') continue
    for (const [key, value] of Object.entries(note)) {
      if (Array.isArray(value)) {
        const bucket = lists[key] ?? (lists[key] = [])
        for (const item of value) {
          const text = typeof item === 'string' ? item.trim() : ''
          if (text && !bucket.includes(text)) bucket.push(text)
        }
        continue
      }
      const text = String(value ?? '').trim()
      if (!text) continue
      const current = String(out[key] ?? '').trim()
      // Prefer the longer answer: batches that saw more text usually say more.
      if (!current || text.length > current.length) out[key] = text
    }
  }
  for (const [key, bucket] of Object.entries(lists)) {
    if (!bucket.length) continue
    out[key] = key === 'samples' ? bucket.slice(0, 6) : bucket.slice(0, 4)
  }
  return out
}

const STRUCTURED_ALIASES = {
  persona: ['persona', '语体', '语体与身份', '语体、身份与场合', '身份', '场合', '语体身份'],
  sentence: ['sentence', '句子', '句式', '句子与节奏', '句法', '断句'],
  paragraph: ['paragraph', '段落', '段落推进', '行文', '段落组织'],
  structure: ['structure', '篇章', '篇章骨架', '结构', '整体结构', '谋篇'],
  openers: ['openers', 'opener', '开头', '开头句法', '起笔', '开头与收尾'],
  closers: ['closers', 'closer', '结尾', '结尾句法', '收尾', '收束'],
  titles: ['titles', 'title', '标题', '小标题', '标题与小标题'],
  transitions: ['transitions', '过渡', '衔接', '过渡与衔接', '连接词'],
  rhetoric: ['rhetoric', '修辞', '修辞与语势', '语势'],
  verbs: ['verbs', 'verb', '动词', '动词与搭配', '搭配', '动宾'],
  numbers: ['numbers', 'number', '数据', '数据与事实', '数字'],
  punctuation: ['punctuation', '标点', '标点与版式', '版式', '格式'],
  lexicon: ['lexicon', '词汇', '词汇表', '用语', '高频词'],
  taboo: ['taboo', '禁忌', '明确禁止', '禁止', '避免'],
  antiPatterns: ['antipatterns', 'anti_patterns', 'ai味', 'ai 味', '反例', 'ai味反例', '反例与改写'],
  samples: ['samples', 'sample', '范句', '例句', '可模仿的范句', '代表句', '原文范句', '原文范句库'],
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
        .slice(0, 10)
      if (list.length) out.samples = list
    } else if (key === 'antiPatterns') {
      const items = (Array.isArray(value) ? value : [value])
        .map((item) => {
          if (typeof item === 'string') return item.trim() ? { bad: item.trim(), why: '' } : null
          if (!item || typeof item !== 'object') return null
          const source = String(item.source ?? item.good ?? item.ok ?? '').trim()
          const bad = String(item.bad ?? item.wrong ?? item['❌'] ?? '').trim()
          const why = String(item.why ?? item.reason ?? '').trim()
          if (!bad && !source) return null
          return { source, bad, why }
        })
        .filter(Boolean)
        .slice(0, 6)
      if (items.length) out.antiPatterns = items
    } else if (typeof value === 'string') {
      const text = value.trim()
      if (text) out[key] = text
    } else if (typeof value === 'number' || typeof value === 'boolean') {
      out[key] = String(value)
    }
  }
  return out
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

  /** libraryId → root, for the rename planner and the rollback. */
  function libraryRoots() {
    const roots = {}
    for (const library of options.libraries ?? []) {
      if (library?.id) roots[library.id] = library.root
    }
    return roots
  }

  /**
   * Append `_作者名` to the file name of every document whose author is known.
   *
   * `dryRun` (the default) only reads: it returns the exact list of renames and,
   * for everything left alone, the reason. Applying writes a manifest into
   * `<indexDir>/style/renames/` first, moves the files, then carries the manual
   * author corrections over to the new paths and rebuilds the affected library
   * indexes, so a rename never silently loses a hand-picked author or leaves the
   * vector index pointing at files that no longer exist.
   */
  async function renameAuthorFiles({ dryRun = true, minConfidence = 'high', libraryId = '' } = {}) {
    const index = await buildAuthorIndex({})
    const rootsByLibrary = libraryRoots()
    if (Object.keys(rootsByLibrary).length === 0) {
      const error = new Error('还没有配置知识库目录，没有文件可以改名。')
      error.status = 400
      throw error
    }
    // The cached index can predate a hand-picked author, and silent staleness
    // here means renaming a file to the wrong person. Manual corrections win.
    const overrides = await readOverrides()
    let rows = (index.documents ?? []).map((row) => {
      const override = overrides[overrideKey(row.libraryId, row.path)]
      if (!override?.author) return row
      return {
        ...row,
        author: override.author,
        confidence: override.confidence ?? 'high',
        basis: override.basis ?? '人工校正',
        overridden: true,
      }
    })
    if (libraryId) rows = rows.filter((row) => row.libraryId === libraryId)
    const plan = await planAuthorSuffix({ rows, rootsByLibrary, minConfidence })
    if (dryRun) {
      return {
        dryRun: true,
        minConfidence,
        items: plan.items,
        stats: plan.stats,
        libraryId: libraryId || '',
      }
    }
    const applied = await applyAuthorSuffix({
      items: plan.items,
      rootsByLibrary,
      manifestDir: path.join(styleDir(), 'renames'),
    })
    const moved = applied.items.filter((item) => item.status === 'ok')

    // Manual author corrections are keyed by path; carry them over or the next
    // scan would fall back to auto-detection and lose the user's edits.
    if (moved.length > 0) {
      const overrides = await readOverrides()
      const renamed = {}
      for (const [key, value] of Object.entries(overrides)) {
        const split = key.indexOf('|')
        const owner = split >= 0 ? key.slice(0, split) : ''
        const documentPath = split >= 0 ? key.slice(split + 1).split(/[\\/]+/).join('/') : ''
        const hit = moved.find((item) => item.libraryId === owner && item.from === documentPath)
        renamed[hit ? `${owner}|${hit.to}` : key] = value
      }
      await writeJson(path.join(styleDir(), OVERRIDE_FILE), renamed)

      const cached = await readAuthorIndex()
      if (cached?.documents?.length) {
        for (const row of cached.documents) {
          const hit = moved.find((item) => item.libraryId === row.libraryId && item.from === (row.path ?? '').split(/[\\/]+/).join('/'))
          if (hit) row.path = hit.to
        }
        cached.builtAt = new Date().toISOString()
        await writeJson(path.join(styleDir(), AUTHOR_INDEX), cached)
      }
    }

    // The scan keys files by relative path, so a rename makes the index stale;
    // rebuild now (chunk hashes are unchanged, so no vector is recomputed).
    const rebuilt = []
    for (const affected of [...new Set(moved.map((item) => item.libraryId))]) {
      try {
        const summary = await libraries.rebuild({ library: affected })
        rebuilt.push({ libraryId: affected, files: summary.fileCount ?? summary.files ?? 0, ms: summary.durationMs })
      } catch (error) {
        rebuilt.push({ libraryId: affected, error: String(error?.message ?? error) })
      }
    }

    return {
      dryRun: false,
      minConfidence,
      id: applied.id,
      file: applied.file,
      renamed: applied.renamed,
      failed: applied.failed,
      items: applied.items,
      skipped: plan.stats.skip,
      skipReasons: plan.stats.byReason,
      rebuilt,
    }
  }

  /** Roll back one rename batch from the manifest it wrote. */
  async function undoRenameFiles({ id = '' } = {}) {
    const name = String(id ?? '').trim()
    if (!name) {
      const error = new Error('要回滚就先选一次改名记录。')
      error.status = 400
      throw error
    }
    const file = path.join(styleDir(), 'renames', `${name}.json`)
    let undone
    try {
      undone = await undoAuthorSuffix({ file, rootsByLibrary: libraryRoots() })
    } catch (error) {
      if (error?.code === 'ENOENT') {
        const missing = new Error(`没有这次改名记录：${name}`)
        missing.status = 404
        throw missing
      }
      throw error
    }
    if (undone.undone > 0) {
      const overrides = await readOverrides()
      const back = {}
      for (const [key, value] of Object.entries(overrides)) {
        const split = key.indexOf('|')
        const owner = split >= 0 ? key.slice(0, split) : ''
        const documentPath = split >= 0 ? key.slice(split + 1).split(/[\\/]+/).join('/') : ''
        const hit = (undone.items ?? []).find((item) => item.undone && item.libraryId === owner && item.to === documentPath)
        back[hit ? `${owner}|${hit.from}` : key] = value
      }
      await writeJson(path.join(styleDir(), OVERRIDE_FILE), back)
      const cached = await readAuthorIndex()
      if (cached?.documents?.length) {
        for (const row of cached.documents) {
          const hit = (undone.items ?? []).find((item) => item.undone && item.libraryId === row.libraryId && item.to === (row.path ?? '').split(/[\\/]+/).join('/'))
          if (hit) row.path = hit.from
        }
        await writeJson(path.join(styleDir(), AUTHOR_INDEX), cached)
      }
      for (const affected of [...new Set((undone.items ?? []).filter((item) => item.undone).map((item) => item.libraryId))]) {
        try {
          await libraries.rebuild({ library: affected })
        } catch {
          // A failed rebuild only costs a later stale check; the files are back.
        }
      }
    }
    return undone
  }

  /** Every batch we have a manifest for, so the panel can offer a rollback. */
  async function listRenames() {
    const dir = path.join(styleDir(), 'renames')
    let names = []
    try {
      names = await readdir(dir)
    } catch {
      return []
    }
    const rows = []
    for (const name of names.filter((entry) => entry.endsWith('.json')).sort().reverse().slice(0, 20)) {
      // eslint-disable-next-line no-await-in-loop
      const raw = await readFile(path.join(dir, name), 'utf8').catch(() => '')
      try {
        const manifest = JSON.parse(raw)
        rows.push({
          id: manifest.id ?? name.replace(/\.json$/, ''),
          createdAt: manifest.createdAt ?? '',
          renamed: manifest.renamed ?? 0,
          failed: manifest.failed ?? 0,
          status: manifest.status ?? '',
        })
      } catch {
        // A half-written manifest is still useful for a manual rollback; skip it.
      }
    }
    return rows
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
      system = DISTILL_SYSTEM,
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
    const batchFailures = []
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
          // Reasoning models spend the budget on thinking and can return zero
          // text with finish=max-tokens, so escalate the budget before giving up
          // and only then fall back to the short ask.
          const ask = (compact, budget) => callModel(service, {
            provider,
            model,
            system,
            prompt: buildBatchPrompt(samples, { compact }),
            signal,
            maxTokens: budget,
          })
          let reply = ''
          let parsed
          let normalized = {}
          let failure = null
          for (const [compact, budget] of [[false, 6144], [false, 16384], [false, 32768], [true, 8192]]) {
            try {
              reply = await ask(compact, budget)
            } catch (error) {
              failure = error
              const message = String(error?.message ?? error)
              // Only a budget problem is worth retrying; a real API failure is not.
              if (!/max-tokens|没有返回正文/.test(message)) break
              continue
            }
            failure = null
            parsed = parseJsonReply(reply) ?? salvageJson(reply)
            normalized = normalizeStructured(parsed)
            if (Object.keys(normalized).length || compact) break
          }
          if (Object.keys(normalized).length) notes[index] = normalized
          else if (parsed) notes[index] = { raw: JSON.stringify(parsed).slice(0, 4000) }
          else if (reply) notes[index] = { raw: String(reply).slice(0, 4000) }
          else if (failure?.partialText) notes[index] = { raw: String(failure.partialText).slice(0, 4000) }
          else if (failure) {
            // One dead batch must not throw away the batches that did work.
            batchFailures.push(String(failure?.message ?? failure))
            if (signal.aborted) throw new Error('已取消')
          }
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
      throw new Error(
        batchFailures.length
          ? `每一批都没有取到可用正文（${batchFailures[0]}）。换一个模型，或把 perDocChars 调小一点再试。`
          : '没有取到任何可用文本：选题里可能全是空文档。',
      )
    }

    job.phase = '汇总成基因'
    job.changedAt = Date.now()
    // The merge call is the one that most often comes back empty (a long prompt
    // plus a reasoning model can burn the whole token budget). Try the full ask,
    // then a short one, and finally merge the batch notes here — a usable genome
    // beats a failed job.
    let merged = ''
    let mergeWarning = ''
    let mergeFailure = ''
    for (const [compact, budget] of [[false, 12288], [false, 24576], [false, 32768], [true, 8192]]) {
      try {
        merged = await callModel(service, {
          provider,
          model,
          system,
          prompt: buildMergePrompt(collected, { compact }),
          signal,
          maxTokens: budget,
        })
        if (compact || budget > 12288) {
          mergeWarning = `汇总时模型第一次没有给出正文，已加长预算/精简提示重试成功。`
        }
        break
      } catch (error) {
        mergeFailure = String(error?.message ?? error)
        if (!/max-tokens|没有返回正文/.test(mergeFailure)) break
      }
    }
    if (!merged) {
      mergeWarning = `汇总调用没有给出正文，已改用各批次笔记直接合成（${mergeFailure}）。`
    }
    job.done = job.total

    let structured = {}
    let usableMarkdown = ''
    if (merged) {
      const splitAt = merged.indexOf('\n---')
      const jsonPart = splitAt > 0 ? merged.slice(0, splitAt) : merged
      const markdownPart = splitAt > 0 ? merged.slice(splitAt + 4) : ''
      structured = normalizeStructured(parseJsonReply(jsonPart))
      if (!Object.keys(structured).length) structured = normalizeStructured(parseJsonReply(merged))
      const modelMarkdown = markdownPart.trim()
      usableMarkdown = modelMarkdown.startsWith('##')
        ? modelMarkdown
        : Object.keys(structured).length
          ? markdownFromStructured(structured)
          : ''
    }
    if (!merged || (!usableMarkdown && Object.keys(structured).length < 6)) {
      const local = mergeNotesLocally(collected)
      if (Object.keys(local).length) {
        structured = { ...local, ...structured }
        usableMarkdown = markdownFromStructured(structured)
        mergeWarning = mergeWarning || '汇总调用没有给出可用正文，已改用各批次笔记直接合成。'
      }
    }
    if (batchFailures.length) {
      mergeWarning = `有 ${batchFailures.length} 批没有取到正文，已跳过（${batchFailures[0]}）。${mergeWarning}`
    }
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
      warning: mergeWarning,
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
    const genomes = index.genomes ?? []
    // With an explicit id, never fall back to "the newest one": the editor would
    // silently load a different genome than the user clicked.
    const record = id ? genomes.find((item) => item.id === id) : genomes[0]
    if (!record) {
      const error = new Error(id ? '没有这个基因（可能已删除，刷新一下列表）。' : '还没有保存过文风基因。')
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
   * Overwrite a saved genome's body. Distillation is only a draft, so the user
   * is the last editor: this writes the .md and refreshes the bookkeeping
   * (chars / truncated / editedAt) but never touches the structured fields, so
   * 「重建」 stays available afterwards.
   */
  async function updateGenome({ id, markdown } = {}) {
    if (typeof markdown !== 'string' || markdown.trim() === '') {
      const error = new Error('正文不能为空；不想保留这份基因请用「删除」。')
      error.status = 400
      throw error
    }
    const index = await readGenomeIndex()
    const record = (index.genomes ?? []).find((item) => item.id === id)
    if (!record) {
      const error = new Error('没有这个基因（可能已删除，刷新一下列表）。')
      error.status = 404
      throw error
    }
    const body = `${markdown.trim()}\n`
    await writeFile(record.file, body, 'utf8')
    const updated = {
      ...record,
      chars: body.trim().length,
      truncated: !markdownLooksComplete(body, record.structured),
      editedAt: new Date().toISOString(),
    }
    await writeJson(path.join(styleDir(), `${id}.json`), updated)
    index.genomes = [updated, ...(index.genomes ?? []).filter((item) => item.id !== id)]
    await writeJson(path.join(styleDir(), GENOME_INDEX), index)
    return { updated: true, ...updated, markdown: body }
  }

  /** Genomes plus a truncation flag, so the panel can offer a one-click repair. */
  async function listGenomesDetailed() {
    const genomes = await listGenomes()
    const out = []
    for (const record of genomes) {
      const markdown = record?.file ? await readFile(record.file, 'utf8').catch(() => '') : ''
      const structured = normalizeStructured(record?.structured ?? {})
      out.push({ ...record, truncated: markdown ? !markdownLooksComplete(markdown, structured) : false })
    }
    return out
  }

  /**
   * Rebuild a genome's Markdown from the structured fields saved next to it.
   * A merge call that ran out of budget used to leave a body that stopped on a
   * heading; the JSON sidecar usually still holds every field.
   */
  async function repairGenome({ id } = {}) {
    const index = await readGenomeIndex()
    const record = (index.genomes ?? []).find((item) => item.id === String(id ?? ''))
      ?? (id ? null : (index.genomes ?? [])[0])
    if (!record) {
      const error = new Error('没有这个基因（可能已删除，刷新一下列表）。')
      error.status = 404
      throw error
    }
    const structured = normalizeStructured(record.structured ?? {})
    const known = GENOME_FIELDS.filter((key) => structured[key]).length
    if (known < 6) {
      const error = new Error('这份基因没有存下结构化字段，重建不了：请重新蒸馏一次。')
      error.status = 400
      throw error
    }
    const markdown = markdownFromStructured(structured)
    await writeFile(record.file, `${markdown.trim()}\n`, 'utf8')
    const next = {
      ...record,
      chars: markdown.length,
      truncated: false,
      repairedAt: new Date().toISOString(),
    }
    await writeJson(path.join(styleDir(), `${record.id}.json`), next)
    index.genomes = (index.genomes ?? []).map((item) => (item.id === record.id ? next : item))
    await writeJson(path.join(styleDir(), GENOME_INDEX), index)
    return { repaired: true, id: next.id, title: next.title, chars: next.chars, markdown }
  }

  /** Read the genomes the caller asked for; `id` and `ids` are both accepted. */
  async function readGenomesFor({ id, ids } = {}) {
    const wanted = Array.isArray(ids) && ids.length > 0 ? ids.map((item) => String(item)) : id ? [String(id)] : []
    if (wanted.length === 0) {
      const error = new Error('请至少选择一份基因再运用。')
      error.status = 400
      throw error
    }
    const index = await readGenomeIndex()
    const genomes = []
    for (const key of wanted) {
      const record = (index.genomes ?? []).find((item) => item.id === key)
      if (!record) {
        const error = new Error(`没有这个基因：${key}（可能已删除，刷新一下列表）。`)
        error.status = 404
        throw error
      }
      genomes.push({ ...record, markdown: await readFile(record.file, 'utf8').catch(() => '') })
    }
    return genomes
  }

  /**
   * The SKILL.md text for one or more genomes. Multi-genome skills get a
   * precedence rule first, then each genome verbatim, so the merged file stays
   * readable and the order the user picked keeps its meaning.
   */
  function buildSkillContent(genomes, name) {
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
      `whenToUse: 用 gongwen（公文写作）模式起草或改写材料、需要贴近本地领导讲话的文风时；或用户说「按文风基因写」「用 ${name}」。`,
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
    return { content, title, multiple }
  }

  /**
   * Write one or more genomes as a single local DSH skill.
   * 多份基因时按「共性优先」合并：先写合集规则，再逐份列出正文。
   */
  async function applySkill({ id, ids, skillName = 'wenfeng-jiyin' } = {}) {
    const genomes = await readGenomesFor({ id, ids })
    const name = safeSegment(skillName) || 'wenfeng-jiyin'
    const { content, title, multiple } = buildSkillContent(genomes, name)
    const directory = path.join(skillsDir, name)
    await mkdir(directory, { recursive: true })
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

  /**
   * 封装：同样的技能内容打成一个 zip 技能包（可以拷走、归档、发给别人）。
   * 目录由调用方传入（面板会先问存到哪里）；相对路径按技能目录解析。
   */
  async function packageSkill({ id, ids, skillName = 'wenfeng-jiyin', outDir } = {}) {
    const genomes = await readGenomesFor({ id, ids })
    const name = safeSegment(skillName) || 'wenfeng-jiyin'
    const { content, title, multiple } = buildSkillContent(genomes, name)
    const rawDir = String(outDir ?? '').trim()
    const target = rawDir
      ? path.isAbsolute(rawDir) ? rawDir : path.resolve(skillsDir, rawDir)
      : path.join(skillsDir, 'packages')
    await mkdir(target, { recursive: true })
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)
    const file = path.join(target, `${name}-${stamp}.zip`)
    const manifest = JSON.stringify({
      name,
      title,
      genomes: genomes.map((genome) => ({
        id: genome.id,
        title: genome.title,
        createdAt: genome.createdAt,
        docs: genome.corpus?.docs,
        model: genome.model,
      })),
      generatedAt: new Date().toISOString(),
      note: '解压后把整个目录放到 <DSH_HOME>/skills/ 下即可作为本地技能使用。',
    }, null, 2)
    const entries = [
      { name: `${name}/SKILL.md`, data: content },
      { name: `${name}/reference/文风基因.md`, data: content },
      { name: `${name}/manifest.json`, data: manifest },
    ]
    const buffer = createZip(entries)
    await writeFile(file, buffer)
    return {
      skill: name,
      file,
      dir: target,
      bytes: buffer.length,
      title,
      multiple,
      genomes: genomes.map((genome) => ({ id: genome.id, title: genome.title })),
      entries: entries.map((entry) => entry.name),
      note: `已封装成技能包：${file}（${(buffer.length / 1024).toFixed(1)} KB）。解压后把 ${name} 整个目录放到 <DSH_HOME>/skills/ 就能用。`,
    }
  }

  /** Rename a saved genome (the label on the tag wall is later used in SKILL.md). */
  async function renameGenome({ id, title } = {}) {
    const next = String(title ?? '').trim()
    if (!next) {
      const error = new Error('新标签不能为空。')
      error.status = 400
      throw error
    }
    const clipped = next.length > 60 ? next.slice(0, 60) : next
    const index = await readGenomeIndex()
    const record = (index.genomes ?? []).find((item) => item.id === id)
    if (!record) {
      const error = new Error('没有这个基因（可能已删除，刷新一下列表）。')
      error.status = 404
      throw error
    }
    record.title = clipped
    const jsonFile = path.join(styleDir(), `${id}.json`)
    try {
      const saved = JSON.parse(await readFile(jsonFile, 'utf8'))
      saved.title = clipped
      await writeJson(jsonFile, saved)
    } catch {
      // The sidecar record is optional; the index carries the display title.
    }
    await writeJson(path.join(styleDir(), GENOME_INDEX), index)
    return { id, title: clipped }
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
    listGenomesDetailed,
    repairGenome,
    updateGenome,
    readGenome,
    deleteGenome,
    renameGenome,
    renameAuthorFiles,
    undoRenameFiles,
    listRenames,
    applySkill,
    packageSkill,
  }
}
