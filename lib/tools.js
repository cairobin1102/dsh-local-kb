function formatMode(result) {
  if (result.mode === 'semantic') return `语义检索 · ${result.model}`
  if (result.mode === 'keyword') return '关键词检索'
  return result.mode
}

function formatSearch(result) {
  const lines = []
  if (result.mode === 'empty') {
    lines.push(result.note ?? '索引为空。')
    return lines.join('\n')
  }
  const scope = Array.isArray(result.libraries) && result.libraries.length > 1
    ? ` · 检索了 ${result.libraries.length} 个库`
    : Array.isArray(result.libraries) && result.libraries.length === 1
      ? ` · 库「${result.libraries[0].name}」`
      : ''
  lines.push(`本地知识库 · ${formatMode(result)}${scope} · 命中 ${result.results.length} 条 / 索引共 ${result.total} 片段`)
  if (result.note) lines.push(`说明：${result.note}`)
  if (result.results.length === 0) {
    lines.push('没有达到相关度阈值的片段：换更具体的关键词，或放宽 search.minScore。')
    return lines.join('\n')
  }
  result.results.forEach((item, index) => {
    const range = item.endLine >= item.startLine ? `L${item.startLine}-${item.endLine}` : `L${item.startLine}`
    const heading = item.heading ? ` · 标题「${item.heading}」` : ''
    const library = item.library ? `「${item.library.name}」` : ''
    lines.push('')
    lines.push(`${index + 1}. ${library}\`${item.path}\` ${range} · 得分 ${Number(item.score).toFixed(3)}${heading}`)
    lines.push(`   ${item.snippet.replace(/\n/g, ' ')}`)
  })
  lines.push('')
  lines.push('需要原文用 kb_read（path + offset/limit；多个库都有同名文件时再加 library）。')
  return lines.join('\n')
}

function formatRead(result) {
  const library = result.library ? `「${result.library.name}」` : ''
  const header = `${library}\`${result.path}\` · 第 ${result.offset}-${result.offset + result.text.split('\n').length - 1} 行 / 共 ${result.totalLines} 行`
  const tail = result.truncated ? '\n…（还有后续内容，用 offset 继续读）' : ''
  return `${header}\n\n${result.text}${tail}`
}

function formatStatus(status) {
  const libraries = Array.isArray(status.libraries) ? status.libraries : []
  if (libraries.length <= 1) return formatOneStatus(libraries[0] ?? status)
  const lines = [`本地知识库：${libraries.length} 个库 · 合计 ${status.files} 个文件 / ${status.chunks} 个片段`]
  for (const library of libraries) {
    const index = library.indexed
      ? `${library.files} 个文件 / ${library.chunks} 个片段${
          library.mode === 'semantic' ? `（向量 ${library.embedding?.dim ?? 0} 维）` : '（关键词）'
        }`
      : '尚未建立索引'
    const stale = library.stale ? `（已过期：${library.staleReason ?? ''}）` : ''
    lines.push(`- 「${library.name}」 ${library.root} · ${index}${stale} · id=${library.id}`)
    if (library.embeddingError) lines.push(`    上次向量化错误：${library.embeddingError}`)
    if (library.error) lines.push(`    读取失败：${library.error}`)
  }
  lines.push('')
  lines.push('只操作某一个库时，给 kb_index 带上 library（用上面的 id 或库名）。')
  return lines.join('\n')
}

function formatOneStatus(status) {
  const lines = [
    `知识库目录：${status.root}`,
    `索引目录：${status.indexDir}`,
  ]
  if (!status.indexed) {
    lines.push('索引：尚未建立')
    lines.push(`向量检索：${status.embedding.enabled ? `${status.embedding.provider} / ${status.embedding.model}` : '未启用'}`)
    lines.push(status.note)
    return lines.join('\n')
  }
  lines.push(`索引：${status.files} 个文件 / ${status.chunks} 个片段 · 建立于 ${status.builtAt}（${status.durationMs} ms）`)
  lines.push(
    status.mode === 'semantic'
      ? `向量检索：${status.embedding.indexedWithProvider} / ${status.embedding.indexedWith} · ${status.embedding.dim} 维`
      : `向量检索：未生效（当前为关键词检索）· 配置: ${status.embedding.provider} / ${status.embedding.model}`,
  )
  if (status.embeddingError) lines.push(`上次向量化错误：${status.embeddingError}`)
  if (status.effective) {
    const effective = status.effective
    lines.push(
      `检索参数：topK=${effective.topK} minScore=${effective.minScore} chunkSize=${effective.chunkSize} overlap=${effective.chunkOverlap} autoBuild=${effective.autoBuild} 后缀=${effective.extensions.join(' ')}`,
    )
  }
  lines.push(`索引新鲜度：${status.stale ? `已过期（${status.staleReason}），下次 kb_search 或 kb_index 会重建` : '最新'}`)
  if (status.lastErrors?.length) {
    lines.push('最近跳过的文件：')
    for (const item of status.lastErrors.slice(0, 10)) lines.push(`- ${item.path}：${item.error}`)
  }
  if (status.lastSkipped?.length) {
    lines.push('最近未索引项：')
    for (const item of status.lastSkipped.slice(0, 10)) {
      lines.push(`- ${item.path || '（目录整体）'}：${item.reason}`)
    }
  }
  if (status.lastUnsupported?.length) {
    lines.push('未支持的格式（未索引）：')
    for (const item of status.lastUnsupported.slice(0, 10)) {
      lines.push(`- ${item.extension} × ${item.count}`)
    }
  }
  return lines.join('\n')
}

function formatRebuild(summary) {
  if (Array.isArray(summary.libraries)) {
    const lines = [
      `已重建 ${summary.libraries.length} 个库：合计 ${summary.fileCount} 个文件 / ${summary.chunkCount} 个片段（${summary.durationMs} ms）`,
    ]
    for (const item of summary.libraries) {
      const index = item.mode === 'semantic' ? `语义 ${item.embedding?.dim ?? 0} 维` : '关键词'
      lines.push(`- 「${item.name}」 ${item.fileCount} 文件 / ${item.chunkCount} 片段 · ${index}`)
      if (item.embeddingError) lines.push(`    向量化失败（已保留关键词检索）：${item.embeddingError}`)
      if (item.errors?.length) {
        lines.push(`    跳过 ${item.errors.length} 个文件，例如 ${item.errors[0].path}：${item.errors[0].error}`)
      }
    }
    return lines.join('\n')
  }
  const lines = [
    `已重建索引：${summary.fileCount} 个文件 / ${summary.chunkCount} 个片段（${summary.durationMs} ms）`,
    `检索模式：${summary.mode === 'semantic' ? `语义（${summary.embedding.provider} / ${summary.embedding.model}，${summary.embedding.dim} 维）` : '关键词'}`,
  ]
  if (summary.mode === 'semantic') {
    lines.push(`向量：新算 ${summary.embeddedChunks} 条，复用 ${summary.reusedVectors} 条；未变文件 ${summary.reusedFiles} 个`)
  }
  if (summary.embeddingError) lines.push(`向量化失败（已保留关键词检索）：${summary.embeddingError}`)
  if (summary.errors?.length) {
    lines.push('跳过的文件：')
    for (const item of summary.errors.slice(0, 10)) lines.push(`- ${item.path}：${item.error}`)
  }
  if (summary.skipped?.length) {
    lines.push('未索引项：')
    for (const item of summary.skipped.slice(0, 10)) lines.push(`- ${item.path || '（目录整体）'}：${item.reason}`)
  }
  if (summary.unsupported?.length) {
    const ignored = summary.unsupported.map((item) => `${item.extension}×${item.count}`).join('、')
    lines.push(`未支持的格式（未索引）：${ignored}。需要的话先转成 .md/.txt，或把它们导出为 .docx。`)
  }
  return lines.join('\n')
}

function formatPacket(packet) {
  const stats = packet.stats ?? {}
  const order = ['quote', 'data', 'policy', 'case', 'other']
  const labels = packet.labels ?? {}
  const counts = stats.byCategory ?? {}
  const summary = order
    .filter((key) => (packet.groups?.[key]?.length ?? 0) > 0)
    .map((key) => `${labels[key] ?? key} ${counts[key] ?? 0}`)
    .join(' · ')
  const lines = [
    `素材包${packet.topic ? ` · 主题「${packet.topic}」` : ''} · ${stats.kept ?? 0} 张卡片（${summary || '无'}）`,
    `检索 ${stats.searched ?? 0} 次 · 候选 ${stats.candidates ?? 0} 条 · 去重后 ${stats.unique ?? 0} 条 · 用时 ${Math.round((packet.durationMs ?? 0) / 100) / 10}s`,
  ]
  if (packet.points?.length) lines.push(`提纲点：${packet.points.map((point) => `「${point}」`).join(' ')}`)
  if (packet.failures?.length) {
    lines.push(`有 ${packet.failures.length} 次检索失败（其余照常）：${packet.failures[0]}`)
  }

  for (const key of order) {
    const cards = packet.groups?.[key] ?? []
    if (cards.length === 0) continue
    lines.push('')
    lines.push(`【${labels[key] ?? key}】${cards.length} 条`)
    cards.forEach((card, index) => {
      const range = card.endLine && card.endLine !== card.startLine ? `L${card.startLine}-${card.endLine}` : `L${card.startLine}`
      const library = card.library ? `「${card.library.name}」` : ''
      const region = card.region?.foreign
        ? `⚠外地·${card.region.name || '非本地'}`
        : `${card.region?.level ?? '未标注'}${card.region?.name ? `·${card.region.name}` : ''}`
      const year = card.year?.value ? `${card.year.value} 年（${card.year.source}）` : '年份未知⚠'
      lines.push('')
      lines.push(`${index + 1}. ${library}\`${card.path}\` ${range}`)
      lines.push(`   ${year} · ${region} · 相关度 ${Number(card.score).toFixed(3)}`)
      lines.push(`   ${String(card.snippet ?? '').replace(/\n/g, ' ').slice(0, 220)}`)
    })
  }

  const foreign = stats.foreign ?? 0
  const unknownYear = stats.unknownYear ?? 0
  const warnings = []
  if (foreign > 0) warnings.push(`${foreign} 条疑似外地/非本地材料（标了 ⚠外地）`)
  if (unknownYear > 0) warnings.push(`${unknownYear} 条年份未知（标了 ⚠）`)
  if (stats.duplicatesRemoved > 0) warnings.push(`已去重 ${stats.duplicatesRemoved} 条同文件相邻片段`)
  if (warnings.length > 0) {
    lines.push('')
    lines.push(`核对提示：${warnings.join('；')}。引用前扫一眼年份与地域。`)
  }
  lines.push('')
  lines.push('引用前用 kb_read 核对原文（path + offset，多库同名时加 library）；卡片只定位片段，不替你做判断。')
  return lines.join('\n')
}

function formatProbe(result) {  const lines = [
    `embedding 连通正常：${result.provider} / ${result.model} · ${result.dim} 维 · 单条耗时 ${result.ms} ms`,
    `服务地址：${result.baseUrl}`,
  ]
  if (result.indexedDim > 0 && result.indexedDim !== result.dim) {
    lines.push(`注意：现有索引是 ${result.indexedDim} 维，与当前模型不一致，需要 kb_index（action=rebuild）重建。`)
  } else if (result.indexedDim === 0) {
    lines.push('当前索引没有向量：执行 kb_index（action=rebuild）后才会走语义检索。')
  }
  return lines.join('\n')
}

import { buildPacket } from './material.js'

const textOutput = {
  schema: { type: 'string' },
  render(args, value) {
    return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }]
  },
}

export function createToolDefinitions(kb, options = {}, services = {}) {
  const { style } = services
  return [
    {
      name: 'kb_search',
      description:
        '在本地知识库（外挂的本地文件夹）里检索相关片段，返回文件相对路径、行号、标题和摘要。回答涉及该目录资料的问题前先用它；命中不够时换关键词再试，不要凭猜测作答。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '要查找的内容，用自然语言或关键词描述（中文、英文都可以）',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 30,
            description: '返回条数，默认取插件配置 search.topK',
          },
          path_prefix: {
            type: 'string',
            description: '只在相对路径以此开头的文件里检索，例如 projects/ 或 notes/rag',
          },
          mode: {
            type: 'string',
            enum: ['auto', 'semantic', 'keyword'],
            description: 'auto 优先语义、失败退回关键词；semantic 失败直接报错；keyword 只用关键词',
          },
          library: {
            type: 'string',
            description: '只查某一个知识库（库名或库 id，例如「领导讲话知识库」）；省略则检索所有库',
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
      output: textOutput,
      timeoutMs: 120000,
      async execute(args) {
        const input = args && typeof args === 'object' ? args : {}
        const result = await kb.search({
          query: input.query,
          limit: input.limit,
          pathPrefix: input.path_prefix,
          mode: input.mode === 'semantic' || input.mode === 'keyword' ? input.mode : 'auto',
          library: input.library,
        })
        return formatSearch(result)
      },
    },
    {
      name: 'kb_read',
      description:
        '读取本地知识库里一个文件的原文（按行分页）。kb_search 只给片段，需要上下文、完整章节或核对原文时用它。只能读知识库目录内的文件。',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: '相对知识库根目录的路径，kb_search 结果里给出的那个',
          },
          offset: {
            type: 'integer',
            minimum: 1,
            description: '起始行号（从 1 开始），默认 1',
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 2000,
            description: '读取行数，默认 200',
          },
          library: {
            type: 'string',
            description: '文件所属知识库（库名或库 id）；多个库都有同名文件时必须指定',
          },
        },
        required: ['path'],
        additionalProperties: false,
      },
      output: textOutput,
      timeoutMs: 30000,
      async execute(args) {
        const input = args && typeof args === 'object' ? args : {}
        return formatRead(
          await kb.readDocument({
            filePath: input.path,
            offset: input.offset,
            limit: input.limit,
            library: input.library,
          }),
        )
      },
    },
    {
      name: 'kb_index',
      description:
        '查看本地知识库索引状态，或重建索引。状态包含目录、文件与片段数、向量模型、索引是否过期、上次失败原因；重建会在文件变动后重新切块并向量化（未变文件自动复用）。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['status', 'rebuild', 'probe'],
            description:
              'status 只看状态；rebuild 重新建立索引；probe 只测一次 embedding 连通性（不重建索引，接完 API 先跑它）',
          },
          force: {
            type: 'boolean',
            description: 'rebuild 时忽略缓存、全部重算（更换 embedding 模型或怀疑索引损坏时用）',
          },
          library: {
            type: 'string',
            description: '只处理某一个知识库（库名或库 id）；省略则处理所有库',
          },
        },
        required: ['action'],
        additionalProperties: false,
      },
      output: textOutput,
      timeoutMs: 600000,
      async execute(args) {
        const input = args && typeof args === 'object' ? args : {}
        if (input.action === 'rebuild') {
          return formatRebuild(await kb.rebuild({ force: input.force === true, library: input.library }))
        }
        if (input.action === 'probe') {
          return formatProbe(await kb.probe({ library: input.library }))
        }
        return formatStatus(await kb.status({ library: input.library }))
      },
    },
    {
      name: 'kb_packet',
      description:
        '生成写讲话稿用的「素材包」：给一句主题或一份提纲，程序沿语义 / 关键词 / path_prefix 三条通道并行检索，跨角度去重后按 金句、数据、政策表述、本地事例 四类归集。每张卡片都带 出处处（相对路径 + 行号）、年份、地域层级，引用前扫一眼就能拦住「外地经验 / 往年成绩」。写稿前先用它一次拿齐素材，再对需要的卡片用 kb_read 核对原文。',
      parameters: {
        type: 'object',
        properties: {
          topic: {
            type: 'string',
            description: '主题，一句话，例如「宁德文旅融合与乡村振兴」',
          },
          outline: {
            type: 'string',
            description: '提纲：一段文字，每条一行（可带「一、」「1.」编号），程序会逐条换角度检索',
          },
          library: {
            type: 'string',
            description: '只在一个知识库内找；省略则检索所有库',
          },
          per_channel: {
            type: 'integer',
            minimum: 1,
            maximum: 30,
            description: '每条查询取多少候选，默认取配置 packet.perChannel（8）',
          },
          max_per_category: {
            type: 'integer',
            minimum: 1,
            maximum: 100,
            description: '每类最多保留几张卡片，默认取配置 packet.maxPerCategory（12）',
          },
        },
        additionalProperties: false,
      },
      output: textOutput,
      timeoutMs: 180000,
      async execute(args) {
        const input = args && typeof args === 'object' ? args : {}
        const packet = await buildPacket({
          kb,
          options,
          topic: input.topic ?? '',
          outline: input.outline ?? '',
          library: input.library,
          perChannel: input.per_channel ?? options.packet?.perChannel,
          maxCards: options.packet?.maxCards,
          maxPerCategory: input.max_per_category ?? options.packet?.maxPerCategory,
        })
        return formatPacket(packet)
      },
    },
    {
      name: 'kb_style',
      description:
        '文风基因与行文范式：从本地知识库蒸馏「怎么写」的规律（句长、段落推进、篇章骨架、标题句式、修辞、数据口径、词汇、禁忌、范句），并可写成一份 DSH 本地技能供 gongwen（公文写作）模式加载。蒸馏一次要几分钟，是个耗模型的活。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['status', 'models', 'authors', 'regions', 'distill', 'genomes', 'rename', 'apply', 'package'],
            description:
              'status=看已有基因与作者索引；models=列出可用的蒸馏模型；authors=扫描作者署名（带置信度）；regions=扫描省-市-县归类；distill=蒸馏一份新基因；genomes=列出已保存基因；rename=改基因标签（genome_id + title）；apply=把一份或几份基因写成技能（多份用 genome_ids 合并）；package=把基因封装成 zip 技能包（out_dir 指定存放目录）',
          },
          provider: {
            type: 'string',
            description: 'distill 用：模型提供方（先用 action=models 看有哪些）',
          },
          model: {
            type: 'string',
            description: 'distill 用：模型 id',
          },
          scope: {
            type: 'string',
            enum: ['all', 'directories', 'authors', 'regions', 'files'],
            description:
              'distill 用：全库 / 勾选目录 / 按作者署名 / 按地域（省-市-县）/ 按文件清单，默认 all',
          },
          directories: {
            type: 'array',
            items: { type: 'string' },
            description: 'scope=directories 时给的相对目录，如 ["04-社会建设/乡村振兴"]',
          },
          authors: {
            type: 'array',
            items: { type: 'string' },
            description: 'scope=authors 时给作者名（先用 action=authors 扫描）',
          },
          regions: {
            type: 'array',
            items: { type: 'string' },
            description:
              'scope=regions 时给地域键，如 ["福建省/宁德市", "江苏省/苏州市/姑苏区"]（先用 action=regions 看清单）',
          },
          files: {
            type: 'array',
            items: { type: 'string' },
            description: 'scope=files 时给的相对路径（可从工具面板的文件树里复制）',
          },
          genome_id: {
            type: 'string',
            description: 'apply 用：基因 id；省略则用最新一份',
          },
          genome_ids: {
            type: 'array',
            items: { type: 'string' },
            description:
              'apply 用：一次合并多份基因（按给入顺序决定冲突时的优先级，第一条最优先）；给了它就不用 genome_id',
          },
          skill_name: {
            type: 'string',
            description: 'apply 用：技能目录名，默认取配置 style.skillName（wenfeng-jiyin）',
          },
          title: {
            type: 'string',
            description: 'rename 用：基因的新标签（会显示在面板标签墙里）',
          },
          out_dir: {
            type: 'string',
            description: 'package 用：zip 存到哪个目录（绝对路径；省略则存到 <DSH_HOME>/skills/packages）',
          },
          force: {
            type: 'boolean',
            description: 'authors/regions 用：强制重扫（忽略缓存）',
          },
        },
        additionalProperties: false,
      },
      output: textOutput,
      timeoutMs: 600000,
      async execute(args) {
        const input = args && typeof args === 'object' ? args : {}
        if (!style) return '宿主没有提供文风基因服务（插件版本较旧），请重新加载插件。'
        const action = input.action ?? 'status'
        if (action === 'models') {
          const providers = await style.listModels()
          if (!providers.length) return '宿主没有可用的模型：先在 DSH 里配置一个模型提供方。'
          const lines = ['可用模型（蒸馏时用 provider + model）：']
          for (const item of providers) {
            for (const model of item.models) lines.push(`- ${item.provider} / ${model.id}${model.label !== model.id ? `（${model.label}）` : ''}`)
          }
          return lines.join('\n')
        }
        if (action === 'authors') {
          const index = await style.buildAuthorIndex({ force: input.force === true })
          if (!index.authors.length) return '没有识别出署名：语料里可能没有「姓名（日期）」这类落款。'
          const lines = [
            `作者索引：${index.total} 篇，识别出 ${index.authors.length} 位作者，未识别 ${index.unassigned} 篇${index.corrected ? `（人工校正 ${index.corrected} 篇）` : ''}。`,
          ]
          const label = { high: '高', medium: '中', low: '低', none: '—' }
          for (const author of index.authors.slice(0, 30)) {
            lines.push(`- ${author.name}：${author.count} 篇（置信度${label[author.confidence] ?? author.confidence}）`)
          }
          lines.push('按作者蒸馏时建议只用置信度「高」的；判不准的可在工具面板里人工改。')
          return lines.join('\n')
        }
        if (action === 'regions') {
          const index = await style.buildAuthorIndex({ force: input.force === true })
          const rows = []
          const walk = (nodes, prefix) => {
            for (const node of nodes ?? []) {
              const key = prefix ? `${prefix}/${node.name}` : node.name
              rows.push({ key, count: node.count, depth: key.split('/').length })
              walk(node.children, key)
            }
          }
          walk(index.regions, '')
          if (!rows.length) return '没有可用的地域归类：先确认知识库里有文档。'
          const lines = [`地域归类（省-设区市-县）：共 ${index.total} 篇，未定 ${index.documents.filter((row) => row.regionLevel === '未定').length} 篇。`]
          for (const row of rows.slice(0, 60)) {
            lines.push(`${'·'.repeat(row.depth)} ${row.key}：${row.count} 篇`)
          }
          lines.push('蒸馏时用 scope=regions + regions=["福建省/宁德市"] 这样的键。')
          return lines.join('\n')
        }
        if (action === 'genomes') {
          const genomes = await style.listGenomes()
          if (!genomes.length) return '还没有保存过文风基因：用 action=distill 蒸馏一份。'
          const lines = [`已保存 ${genomes.length} 份文风基因（新的在前）：`]
          for (const genome of genomes) {
            lines.push(`- ${genome.id} · ${genome.title} · ${genome.corpus?.docs ?? '?'} 篇 · ${genome.model?.provider ?? '?'}/${genome.model?.model ?? '?'}`)
          }
          return lines.join('\n')
        }
        if (action === 'rename') {
          if (!input.genome_id) return 'rename 需要 genome_id：先用 action=genomes 看 id。'
          if (!input.title) return 'rename 需要 title：给一个新的标签。'
          const renamed = await style.renameGenome({ id: input.genome_id, title: input.title })
          return `已把基因 ${renamed.id} 的标签改成「${renamed.title}」。`
        }
        if (action === 'package') {
          const ids = Array.isArray(input.genome_ids) && input.genome_ids.length > 0 ? input.genome_ids : undefined
          const packed = await style.packageSkill({
            id: input.genome_id,
            ids,
            skillName: input.skill_name,
            outDir: input.out_dir,
          })
          const lines = [
            `已封装成技能包：${packed.file}`,
            `大小：${(packed.bytes / 1024).toFixed(1)} KB · 技能名：${packed.skill}`,
            `包含：${packed.entries.join('、')}`,
            '',
            `解压后把 ${packed.skill} 整个目录放到 <DSH_HOME>/skills/ 即可作为本地技能使用；zip 可以拷走或归档。`,
          ]
          return lines.join('\n')
        }
        if (action === 'apply') {
          const ids = Array.isArray(input.genome_ids) && input.genome_ids.length > 0 ? input.genome_ids : undefined
          const applied = await style.applySkill({ id: input.genome_id, ids, skillName: input.skill_name })
          const lines = [
            `已写成 DSH 技能：${applied.skill}`,
            `文件：${applied.file}`,
            `标题：${applied.title}`,
          ]
          if (ids) {
            lines.push('', `合并了 ${ids.length} 份基因（冲突时靠前优先）：`)
            for (const genome of applied.genomes ?? []) lines.push(`- ${genome.title}（${genome.id}）`)
          }
          lines.push('', '新开一个 gongwen 会话（或重启应用）后，技能列表里会出现它；在提示词里写「按 wenfeng-jiyin 的文风写」即可生效。')
          return lines.join('\n')
        }
        if (action === 'distill') {
          if (!input.provider || !input.model) {
            return '蒸馏需要指定模型：先调用 action=models 看可用清单，再传 provider 与 model。'
          }
          const job = style.startDistill({
            mode: input.scope ?? 'all',
            directories: input.directories,
            authors: input.authors,
            regions: input.regions,
            paths: input.files,
            provider: input.provider,
            model: input.model,
            maxDocs: options.style?.maxDocs,
            perDocChars: options.style?.perDocChars,
            batchSize: options.style?.batchSize,
          })
          const deadline = Date.now() + 540000
          let view = style.viewJob(job.id)
          while (view && view.status === 'running' && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 2000))
            view = style.viewJob(job.id)
          }
          if (!view) return '蒸馏任务丢失（插件可能重启了）：重试一次。'
          if (view.status === 'failed') return `蒸馏失败：${view.error}`
          if (view.status === 'cancelled') return '蒸馏已取消。'
          if (view.status !== 'done') return `蒸馏仍在进行（${view.phase} ${view.done}/${view.total}）：稍后用 action=genomes 查看，或重新调用一次。`
          const result = view.result
          return [
            `蒸馏完成：${result.corpus.docs} 篇样本 · ${result.corpus.batches} 批 · ${Math.round(result.durationMs / 1000)} 秒 · ${result.model.provider}/${result.model.model}`,
            ...(result.warning ? [`注意：${result.warning}`] : []),
            '',
            result.markdown,
            '',
            '要把它用到写作里，调用 kb_style action=apply（可带 genome_id，上面这份刚生成但未保存时用工具箱界面保存更稳妥）。',
          ].join('\n')
        }
        const genomes = await style.listGenomes()
        const index = await style.tree({})
        return [
          `文风基因：已保存 ${genomes.length} 份；语料 ${index.total} 篇 / ${Math.round((index.bytes ?? 0) / 1048576)} MB；目录 ${index.directories.length} 个。`,
          genomes.length ? `最新一份：${genomes[0].id} · ${genomes[0].title}` : '还没有基因：action=distill 蒸馏一份。',
          '作者索引：' + (index.authors ? `${index.authors.length} 位` : '尚未扫描（action=authors）'),
        ].join('\n')
      },
    },
  ]
}
