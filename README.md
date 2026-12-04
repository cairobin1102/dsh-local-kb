# 本地知识库（local-kb）

把本机的若干个文件夹（Obsidian 库、笔记目录、项目文档目录）挂成知识库，让 AI 能检索并引用；同时提供一个侧边栏界面，用鼠标就能加库、建索引、测接口、改配置。

## 它做什么

- 扫描每个知识库根目录下的文件：纯文本（`.md` `.markdown` `.mdx` `.txt` `.rst` `.org` `.json` `.csv`）直接读；Word 文档（`.docx` `.doc` `.wps`）与 PDF（`.pdf`）用内置解析器取正文，按文件头而不是后缀判断真实格式，不依赖第三方库。
- 按 Markdown 标题分组、按字符窗口切块（保留原始行号），对每个片段调用 embedding 服务，向量写入各自的 `<库根>/.dsh-kb/`。
- 支持**多个知识库**：每个文件夹独立索引、独立向量，检索默认把所有库一起检，结果里带库名；也能只查某一个库。
- 可选接一个**重排（rerank）**模型：先用向量/关键词召回一批候选，再交给重排模型按相关度重排，只留最相关的几条。
- 注册四个工具：
  - `kb_search`：语义检索（cosine 相似度），失败时自动退回本地关键词检索；返回库名、文件相对路径、行号、标题、得分、摘要；可选 `library` 只查某一个库。
  - `kb_read`：按行读原文（库目录内的文件；`.docx` 会先解包成文本）；多库有同名文件时用 `library` 指定。
  - `kb_index`：`status` 查看索引状态，`rebuild` 重建（未变文件复用旧向量，只算新增/改动的片段），`probe` 只测一次 embedding 连通性、不重建索引；可选 `library` 只处理某一个库。
  - `kb_packet`：给一句主题或一份提纲，自动多通道检索并归集成**素材包**，每张卡片带路径、行号、年份、地域层级（见下）。
- 检索前会用“文件数 + 大小 + mtime”判断索引是否过期，过期自动增量重建。
- 在系统提示里加一段简短说明，让模型知道有这套工具、有哪些库、引用要写路径与行号。

## 侧边栏界面

左侧栏会出现一个**知识库**图标（书本），点开是整页面板：

- 左列顶部是**库切换**：「全部库」+ 每个库（带文件数），末尾「＋ 添加库」直接跳到设置页；点某个库就把文件列表、检索、重建都限定在这个库。
- 左列：文件清单，带筛选框，每条显示文件名、目录、片段数；点一下在右侧看原文。
- 顶部：库名（多库时显示「全部 N 个库：…」）、根目录、状态标签（文件数 / 片段数 / 向量或关键词模式 / 重排模型 / 索引是否过期 / 未建索引 / 向量化失败原因）。
- 「检索」页：输入问题即时检索，可勾选是否走重排；结果卡片显示库名 + 路径 + 行号 + 得分（启用重排时同时显示重排前的分数），命中词高亮；点卡片会跳到该文件命中行。
- 「素材包」页：填一句主题（可再贴一份提纲），点「生成素材包」，先出来一排**分类目录卡片**（全部素材 / 金句 / 数据 / 政策表述 / 本地事例，各带条数），点哪一类就只看那一类的素材；每张卡片都带年份、地域层级、库名与相关度，疑似外地或年份未知的会标黄，点路径直接跳到原文。
- 「文档」页：按行渲染原文，可分页继续往下读。
- 「设置」页：
  - **知识库文件夹**：列出每个库的名称与目录，可「移除」（只取消挂载，不删磁盘文件与索引）；下面一行填「新库名称 + 绝对路径」（或点「选择文件夹…」）再点「添加」。
  - embedding（`provider` / `baseUrl` / `model` / 批量 / 超时）、rerank（是否启用 / `baseUrl` / `model` / `topN` / 候选数）、扫描件 OCR（见下），三个「测试接口」按钮分别验证 embedding、重排与 OCR 连通性，「保存设置」把配置写回 profile 并让插件自动重载。

「测试接口」按钮测的是**表单里当前填的地址与密钥**（还没保存也能先测一测），测完再保存；保存后页面会自动等你到插件重载完成，再报「设置已生效」。万一写盘失败，页面会明确说「设置没有写入存储」并给出原因，不会假装成功。第一次装好还没加库时，检索页会直接给一个「去『设置』添加一个本地文件夹」的按钮。

**密钥不进配置文件**：界面上填的 API Key 存进 DSH 凭据库（记录名 `local-kb/embedding`、`local-kb/rerank`、`local-kb/ocr`），配置里只留这个记录名；也可以用 `apiKeyEnv` 指定环境变量。界面只显示掩码，留空即不修改。

## 配置

界面上保存即可；也可以直接改 profile 的 `cordis.patch.yml` 里 `id: local-kb` 行的 `config`：

```yaml
- id: local-kb
  name: 'dsh-local-kb'
  config:
    libraries:                        # 多库：每个文件夹独立索引，可用界面增删
      - name: '讲话库'
        root: 'F:\领导讲话知识库'
      - name: '读书笔记'
        root: 'D:\notes'
    embedding:
      provider: ollama            # ollama | openai | none
      baseUrl: http://127.0.0.1:11434
      model: bge-m3
    rerank:
      enabled: true
      provider: cohere            # cohere | jina，协议相同
      baseUrl: https://api.jina.ai/v1
      model: jina-reranker-v2-base-multilingual
```

`libraries` 里每个条目的 `id` 由 `root` 推算（`lib-<sha1 前 10 位>`），`indexDir` 默认是 `<root>/.dsh-kb`，都可以省略让插件自己算。只有一个库时也可以沿用旧的单库写法（顶层 `root` / `name` / `indexDir`），插件会自动把它当成一条库。

用 OpenAI 兼容接口时：

```yaml
    embedding:
      provider: openai
      baseUrl: https://api.openai.com/v1        # 到 /v1 为止，插件自己拼 /embeddings
      model: text-embedding-3-small
      apiKeyEnv: LOCAL_KB_API_KEY              # 推荐：从环境变量读密钥
      # apiKey: 'sk-...'                       # 或者直接写（会以明文留在配置里）
      # batchSize: 16                          # 每次请求带多少条片段
      # timeoutMs: 60000
```

`provider: none` 表示只做关键词检索，不需要任何外部服务。

**换 embedding 服务时**：`provider` + `model` 变了，索引里的旧向量会自动作废并全量重算；如果只换 `baseUrl`（同一模型换个网关），向量可以继续用。接完先跑 `kb_index`（`action=probe`）确认连通，再用 `action=rebuild` 生成向量。

### 重排协议

和 Cohere / Jina 一致：`POST {baseUrl}/rerank`（`baseUrl` 已以 `/rerank` 结尾时直接用它）

```json
{ "model": "jina-reranker-v2-base-multilingual", "query": "问题", "documents": ["片段1", "片段2"], "top_n": 6 }
```

响应取 `results: [{ index, relevance_score }]`（也接受 `score`），按分数降序、截断到 `topN`。请求带 `Authorization: Bearer <key>`（有密钥时）。重排挂了不影响检索：会退回原顺序，并在结果 `note` 里写明原因。

其余可选项（都可省略）：

| 键 | 默认值 | 说明 |
| --- | --- | --- |
| `name` | `root` 的文件夹名 | 界面与状态里显示的库名 |
| `indexDir` | `<root>/.dsh-kb` | 索引存放目录 |
| `extensions` | 见上 | 参与索引的后缀 |
| `exclude` | `node_modules`、`.git`、`.obsidian`、`.trash`、`.dsh-kb`、`~$*` | 排除规则，支持 `**` 与 `*` |
| `chunkSize` / `chunkOverlap` | 900 / 150 | 切块字符数与重叠 |
| `maxFileBytes` / `maxFiles` | 32 MiB / 20000 | 单文件与总量上限 |
| `autoBuild` | `true` | 检索时发现索引过期是否自动重建 |
| `promptSection` | `true` | 是否在系统提示里加入说明 |
| `search.topK` | 8 | 默认返回条数 |
| `search.minScore` | 0.2 | 相关度门槛：语义为 cosine，关键词为覆盖率×词频加成经饱和映射后的得分（都在 0–1，越大越相关） |
| `search.snippetChars` | 600 | 摘要长度 |
| `embedding.batchSize` / `timeoutMs` | 16 / 60000 | 批量与超时 |
| `rerank.candidates` / `topN` | 24 / 6 | 送进重排的候选数 / 最终保留条数 |
| `rerank.timeoutMs` | 30000 | 重排请求超时 |
| `ocr.enabled` | `false` | 打开扫描件 OCR（只对没有文本层的 PDF 生效） |
| `ocr.model` / `ocr.baseUrl` | `Qwen/Qwen3-VL-8B-Instruct` / 空 | 视觉模型与 OpenAI 兼容地址（填到 `/v1`） |
| `ocr.dpi` / `ocr.maxPages` / `ocr.concurrency` | 150 / 40 / 2 | 渲染精度、单篇最多页数、并发识别数 |
| `ocr.mutoolPath` | 空（用 PATH 里的 `mutool`） | mutool 可执行文件路径 |
| `ocr.timeoutMs` | 180000 | 单页识别超时 |
| `packet.points` | 6 | 素材包最多拆几条提纲点 |
| `packet.perChannel` | 8 | 素材包每条查询取多少候选 |
| `packet.maxCards` / `maxPerCategory` | 80 / 12 | 素材包总卡片上限 / 每类上限 |
| `regions.local` / `regions.foreign` | 宁德各县市 / 常见外地省市 | 判断「本地 / 外地」用的地名表 |

### 素材包（写稿前的素材收集）

写一篇讲话稿，真正花时间的不是写，而是 30–40 次检索：换词、定向、核对。`kb_packet`（面板里的「素材包」页）把这块固定动作交给程序：

1. **输入**：一句话主题，和/或一份提纲（每条一行，可带「一、」「1.」编号）。
2. **三通道并行**：主题与每条提纲点各自走语义检索、关键词检索；能对上领域目录的再加 `path_prefix` 定向（经济、政治、文化、社会、生态、综合），最后补两条 `07-素材金句` 的定向查询。
3. **跨角度去重**：同一库同一文件 ±6 行内只留分数最高的一条。
4. **四类归集**：按文本信号分成 金句（排比、引号短句）、数据（数字 + 单位）、政策表述（书名号、部署类动词）、本地事例（地名 + 建成/入选/试点）。
5. **每张卡片四个字段**：相对路径、行号、年份（文件名 → 正文 → 规划期回退，标出来源）、地域层级（市级 / 县区 / 园区 / 乡镇 / 部门 / 省级 / 外地 / 未标注）。

年份和地域是刻意放最显眼的位置：库里市级、县区、部门三级材料混在一起，还夹着江苏、湖南等外地范文，引用前扫一眼就能拦住「拿外地经验当本地做法」「拿往年成绩当今年成绩」。

```yaml
    packet:
      points: 6          # 提纲最多拆几条
      perChannel: 8      # 每条查询取多少候选
      maxCards: 80
      maxPerCategory: 12
    regions:
      local: ['宁德市', '蕉城区', '福安市', '霞浦县', '寿宁县', '周宁县', '柘荣县', '屏南县', '古田县']
      foreign: ['苏州市', '泰州市', '江苏省', '湖南省', '上海市']
```

地名表可以按自己的库改：路径里出现本地地名 → 本地；没出现就看正文里本地与外地的提及次数，本地不少于外地才算本地；只有外地 → 标「外地」并给出名字。启发式判定，不确定时偏保守（宁可多标一条 ⚠外地，也不要漏）。

### 文风基因（从语料里蒸「怎么写」）

素材包解决「写什么」，文风基因解决「怎么写」。面板「文风基因」页与 `kb_style` 工具从语料里蒸馏一套可复用的行文范式，再写成一份 DSH 本地技能（默认 `~/.dsh/skills/wenfeng-jiyin/SKILL.md`），gongwen（公文写作）模式可以直接加载。

蒸馏分两阶段：先按批提炼 17 个字段（一句话画像、语体身份场合、句子与节奏、段落推进、篇章骨架、开头句法、结尾句法、标题句式、过渡衔接、修辞语势、动词搭配、数据口径、标点版式、词汇表、禁忌、AI 味反例、原文范句），再像统稿一样合并成一份基因（一句话画像 + 十余个二级章节）。系统提示把模型设定成「省级机关文稿处的笔杆子」，并带 8 条硬规则：长度数量一律给区间、句式一律给模板并附原文对照、风格判断一律给反例、原文范句逐字照抄不改写、只写这批语料特有的倾向、不复述内容、不套通用公文常识、不并列同义词凑数。

蒸馏结果在面板里**全文可见可改**（预览框按内容自动变高，另附「结构化字段」折叠区列出模型原始提炼的每个字段），点「保存基因」会先弹一个改名框，让你给它起名字（默认按语料猜一个，比如「网评文章 · 1202」，回车即存；这个名字之后会成为技能标题）。存下来之后还能：

- **改标签**：标签墙下每份基因都有「改…」，改完写进 `index.json` 与同名 sidecar 文件，同时成为技能标题。
- **改正文**：「编辑：」里点「编辑「标题」」打开编辑器，正文全文可改（字数、行数实时显示），保存即覆盖 `.dsh-kb/style/<id>.md` 并重算字数与「是否被截断」；结构化字段不动，所以改坏了还能点「用结构化字段重建」还原。改完记得重新「运用基因」，技能文件才会跟着更新。
- **封装成技能包**：选中一份或多份后点「封装成技能包」，先问存到哪个目录（有原生选择框时点「选择目录…」直接选，没有就填绝对路径，留空落到 `<DSH_HOME>/skills/packages`），产出 `<name>-<时间戳>.zip`，内含 `SKILL.md`、`reference/文风基因.md` 与 `manifest.json`；解压后整个目录放进 `<DSH_HOME>/skills/` 即可使用，也方便归档或拷给别人。
- **正文被截断能重建**：基因的正文如果停在小标题或句子中间（模型把额度烧在思考上、`finish=max-tokens` 却仍返回半截文字），列表里会标成「正文被截断」并多出一个「重建」按钮——用存下来的结构化字段重新拼一份完整正文，不用重新蒸馏。

蒸馏过程自带四道容错，换模型不用改代码：

- **预算阶梯**：推理类模型（如 `deepseek-v4-pro`）常常把额度烧在思考上、正文 0 字返回 `max-tokens`，遇到这种情况会自动把单批上限从 6144 抬到 16384、再到 32768；汇总阶段同理（12288 → 24576 → 32768 → 精简提示 8192）。**半截正文也算截断**：`finish=max-tokens` 但正文非空时同样会升级预算重试，不会再让「停在半句上」的稿子被当成完成品保存。
- **JSON 抢救**：回复被截断成半截 JSON 时，`salvageJson` 会按字符串边界与括号栈从最后一个完整候选往回找，再不行就丢掉半截值补齐括号，尽量不让一批语料白跑。
- **本地合成兜底**：汇总调用彻底失败时，用各批笔记逐字段取最长值就地合成一份基因（范句、反例去重），并把原因写进结果里的黄色提示，而不是整次作废。
- **诊断式报错**：真的拿不到正文时，错误里会写明 `finish=…，思考 N 字，正文 0 字，maxTokens=…`，据此判断是换模型还是调 `perDocChars`。

语料可以按四种范围挑，可多选：

| 范围 | 说明 |
| --- | --- |
| 全库 | 整库一起蒸，取 `style.maxDocs` 上限（0 = 全部） |
| 按文件 | 文件树逐篇勾选，勾目录等于勾它下面全部文件 |
| 按作者 | 按署名筛（见下），建议只用置信度「高」的 |
| 按地域 | 按省 → 设区市 → 县（市、区）三级筛，勾父节点包含全部下级 |

署名与地域两个索引由同一次扫描（`kb_style action=authors|regions`，或面板里「扫描」按钮）产出，结果落在 `<indexDir>/style/author-index.json`：

- **署名**只认结构化线索——`作者：X`、`——X`、`X（2021年3月5日）`、`X同志`、`X在…会议上的讲话`、带下划线的人名目录；再加「名字单独一行 + 下一行日期」和「上次高置信扫描见过、且该行整行就是名字」。栏目名（网评文章、乡村振兴）、简历字段（出生、籍贯）、以「以/从/在…」开头的行一律排除。宁可少认，也不张冠李戴：真库 955 篇里认出 8 位作者、827 篇留作未识别。
- **地域**按「文件名 / 目录优先，开头段落为辅」判定，省级 34 个、市级与县区覆盖福建全省及常见外省；判不准标「未定」，可在文件行上点「改作者」手工校正（存 `author-overrides.json`，键为 `libraryId|path`，优先级最高）。

改署名与改地域都支持**批量**：在「按地域」页点「多选标作者」，或在「按作者」页点「多选标地域」，树里每个文件行前会出现勾选框（作者行/地域节点还有「选全部 N 篇」「选整组」），勾完在顶部填一个值一次写入——走 `POST /style/batch`，一次读写 `author-overrides.json`，几百篇也不用逐个点。留空提交等于清除这批文件的人工校正，回到自动判定。

### 按作者改名文件（可选，可撤销）

「按作者署名」页底部有「按作者改名文件」：给已明确作者的文件在原文件名后加 `_作者名`（扩展名不变），比如 `20141218_在全市项目大突破动员大会上的讲话_坚持增量引领…docx` → 末尾多一段 `_蓝绍敏`。

- **先预览**：`预览改名` 只做计划、不动磁盘；清单逐条列出 `原名 → 新名`，跳过的写明原因（作者未识别、置信度不足、作者名不像人名、文件名里已经有作者后缀、改完会和别人重名、目标文件已存在）。
- **再执行**：确认后点「执行改名（N）」。执行前先把整批计划写进 `<indexDir>/style/renames/renames-<时间戳>.json`（`status` 从 `running` 到 `done`），再逐个改名；中途某个文件已被你自己挪走、或目标名被占用，只跳过那一条并记失败，其余照常。
- **自动收尾**：改完把 `author-overrides.json` 里的人工改署搬到新路径、同步扫描缓存里的路径，再重建受影响的库（切块哈希没变，不会重算向量）。
- **可撤销**：「改名记录」里每次执行都留一条，点「撤销 …」把整批改回原名，校正记录也跟着回旧路径。

接口是 `POST /style/rename-files`（`dryRun` 默认 `true`，不传只预览）、`POST /style/renames`、`POST /style/rename-undo`。

```yaml
    style:
      defaultProvider: deepseek-account
      defaultModel: deepseek-flash
      maxDocs: 0          # 0 = 不抽样，全量蒸
      perDocChars: 6000   # 每篇送进模型多少字
      batchSize: 6        # 每批几篇
      concurrency: 3      # 同时跑几批（1–8）
      skillName: wenfeng-jiyin
```

一次全库蒸馏是重活（955 篇、约 5.4 万字/批），建议先按作者或按地域蒸几份小的比较，再决定全库口径。批次按 `concurrency` 并发跑，合并时仍按原顺序；蒸馏任务在宿主里持续运行，页面离开再回来会接着显示进度，**没有总时长上限**，只有连续 20 分钟没有任何进展才会提示「可能卡住」。

### 扫描件 OCR（可选）

有些 PDF 整页是图片，没有文本层，`lib/pdf.js` 提取不到字。打开 `ocr.enabled` 后，这类 PDF 会走：

1. `mutool draw` 按 `ocr.dpi` 把页面渲染成 PNG（默认只渲染前 `maxPages` 页）；
2. 每页转 base64，发 `POST {baseUrl}/chat/completions`，让视觉模型按「完整转写、保留段落顺序」的要求输出文字；
3. 按页拼接、写进索引；结果按「文件指纹 + dpi + 模型」缓存在 `<indexDir>/ocr/`，同一个文件重建索引不会重复花钱。

需要本机有 [MuPDF](https://mupdf.com/) 的 `mutool`（Windows 版单个 `mutool.exe` 即可；本仓库自带一份在 `tools/mutool.exe`，来源 `mupdf-1.28.5-windows.zip`）。有文本层的 PDF 仍然走文本层，不会触发 OCR。实测单页约 7 秒（150 dpi、`Qwen/Qwen3-VL-8B-Instruct`）。

## 本地面板用的 HTTP 接口

界面通过这些接口工作，都是回环地址、只接受本机请求（非回环 403）：

| 方法与路径 | 作用 |
| --- | --- |
| `GET /api/local-kb/state` | 索引状态、当前配置、密钥配置情况、能力开关 |
| `GET /api/local-kb/docs` | 文件清单（路径、大小、mtime、片段数） |
| `POST /api/local-kb/search` | `{query, limit, pathPrefix, mode, rerank}` |
| `POST /api/local-kb/index` | `{action: status\|rebuild\|probe\|probe-rerank\|probe-ocr, force}` |
| `POST /api/local-kb/read` | `{path, offset, limit, library}` |
| `POST /api/local-kb/packet` | `{topic, outline, library, points, perChannel, maxCards, maxPerCategory}` |
| `POST /api/local-kb/style/tree` | 语料目录树 + 文件清单 + 已缓存的作者/地域节点 |
| `POST /api/local-kb/style/index` | `{force, rows}` 扫描署名与地域，`rows:true` 时带逐篇明细 |
| `POST /api/local-kb/style/authors` | 只读已缓存的作者/地域索引 |
| `POST /api/local-kb/style/author` | `{libraryId, path, author}` 人工校正某篇的署名（空 author 即清除） |
| `POST /api/local-kb/style/models` | 可用的 provider / model 清单 |
| `POST /api/local-kb/style/distill` | `{mode, directories, authors, regions, paths, provider, model, maxDocs, perDocChars, batchSize}` → `{jobId}` |
| `POST /api/local-kb/style/job` | `{id}` 查询蒸馏进度（进度、批次、当前状态） |
| `POST /api/local-kb/style/save` | `{markdown, oneLine, structured, corpus, model}` 保存一份基因 |
| `POST /api/local-kb/style/genomes` / `style/genome` / `style/delete` | 列出 / 读取 / 删除基因 |
| `POST /api/local-kb/style/apply` | `{id, ids, skillName}` 把一份或多份基因写成 DSH 本地技能（多份按顺序合并） |
| `POST /api/local-kb/style/rename` | `{id, title}` 改基因标签（写进 index 与 sidecar，同时成为技能标题） |
| `POST /api/local-kb/style/rename-files` | `{dryRun, minConfidence, libraryId}` 给已明确作者的文件加 `_作者名` 后缀（`dryRun` 默认 `true`，只预览） |
| `POST /api/local-kb/style/renames` | 列出改名记录（最新的在前，最多 20 条） |
| `POST /api/local-kb/style/rename-undo` | `{id}` 按改名记录把整批文件改回原名 |
| `POST /api/local-kb/style/package` | `{id, ids, skillName, outDir}` 封装成 zip 技能包（`outDir` 为空则存 `<DSH_HOME>/skills/packages`） |
| `POST /api/local-kb/style/repair` | `{id}` 用已存的结构化字段重建被截断的正文（面板上「正文被截断 · 重建」走这条） |
| `POST /api/local-kb/style/pick-dir` | 弹宿主原生目录选择框；宿主只有浏览式选择器时返回 `kind:'unsupported'` 并让用户填路径 |
| `POST /api/local-kb/settings` | `{config, keys}`，先回话再写配置并重载插件 |

## 依赖与限制

- embedding 需要外部服务（Ollama 或 OpenAI 兼容端点）。没有服务时插件照常工作，只是走关键词检索，并在结果里说明原因。
- 重排是可选的；不配也能用（此时就是向量或关键词的原始排序）。
- 支持的格式：纯文本 + Word（`.docx`、`.doc`、`.wps`）+ PDF（`.pdf`，取文本层）。**不解析** `.xls/.xlsx` 以及扫描件/图片型 PDF——后者没有文本层，会在重建结果与 `kb_index status` 里带上“需要 OCR”的原因列出，不会被静默忽略。
- PDF 只做文本层：能解析对象、解压 FlateDecode、按 ToUnicode 还原字形码，支持多页与复合字体；扫描件（整页是图）要开 `ocr.enabled`，插件会用 `mutool` 渲染 + 视觉模型转写，没开 OCR 时会在重建结果里明确报「没有文本层」，不会假装读到了内容。
- 文风基因的署名与地域都是启发式：宁愿「未识别」也不硬猜。真库 955 篇里署名只认出 8 位高置信（827 篇未识别），地域未定 272 篇；判错的可以在面板文件行上手工改，改完重建索引即以人工校正为准。
- 蒸馏是重活：全库一次要把每篇按 `perDocChars` 裁好再分批送模型，跑一次几十秒到几分钟、消耗真实 token；先按作者或按地域蒸小样本再放大更划算。
- Word 只取正文：`.docx` 的表格单元格单独成行，页眉页脚、脚注、批注、图片不索引；`.doc/.wps` 走 OLE2 片段表，正文完整，编号列表的自动编号不保留。
- 索引重建时会整体重写 `index.json`（片段）与 `vectors.bin`（向量），未变文件的向量与片段在内存里复用、不重新请求 embedding。实测 952 个 docx / 57MB 首次建索引 11.3 秒，只加几个文件时增量重建 0.17 秒（26 页 PDF 增量入库 1.7 秒）。
- 中文关键词兜底用的是字符二元组，个别弱相关查询可能命中共享字词；需要精度时用语义检索。
