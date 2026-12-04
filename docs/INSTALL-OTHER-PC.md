# 装到另一台电脑

插件本体就是 `local-kb/` 这个目录：**零第三方依赖**，不需要 `npm install`，不需要联网编译。拷过去、注册、填三个东西（资料目录、模型地址、API Key）即可。

带什么、不带什么：

| 项 | 在包里吗 | 换机器要注意 |
| --- | --- | --- |
| 插件源码（`lib/`、`client.js`、`locale/`、`test/`、`docs/`） | ✅ 一定带 | 直接可用 |
| `tools/mutool.exe`（扫描件 OCR 的渲染引擎） | 可选，`backup.ps1 -IncludeMutool` 会带 | 没带就另装或填 `ocr.mutoolPath` |
| 索引（`<root>\.dsh-kb\index.json` + `vectors.bin`） | 默认不带，`-IncludeIndex` 才带 | 可以重建，重建要花 embedding 额度和几分钟 |
| 配置（`root`、模型名、地址、参数） | ✅ 带在 `profile/cordis.patch.yml` 里 | **只挑 `local-kb` 那段**，别整份覆盖别人的 profile |
| API Key | ❌ 故意不带 | 在 DSH 凭据库里，换机器必须重填 |
| 你的资料文档本身 | ❌ 不带 | 自己拷，或放在同一台机器的共享盘上 |

环境要求：DSH ≥ `0.2.1-rc.3`（本机是 `0.2.2-rc.3`），Node 由 DSH 自带，不用另装。

## 1. 解压

`local-kb-<时间戳>.zip` 解压后长这样：

```
local-kb/            ← 插件本体，整个目录就是要装的东西
profile/cordis.patch.yml   ← 本机配置的参考（含 local-kb 那段）
index/               ← 只有 -IncludeIndex 时才有
MANIFEST.txt
```

放到目标机的任意位置，例如 `D:\plugins\local-kb`（**不要**放进 `node_modules`，安装时 DSH 自己会链过去）。

## 2. 装进 DSH

推荐走界面：DSH 的「插件」页 → 安装本地插件 / 从路径安装 → 选上一步的 `local-kb` 目录 → 装好后勾选启用。启用后**刷新页面**（客户端半是动态加载的，第一次要硬刷新 `Ctrl+F5`），侧边栏会出现「知识库」书本图标。

手动装也一样：把 `local-kb` 拷到 `<DSH_HOME>\profiles\<你的profile>\node_modules\dsh-local-kb`，然后在 profile 的 `cordis.patch.yml` 里加一段（`<DSH_HOME>` 一般是 `%USERPROFILE%\.dsh`）：

```yaml
- id: local-kb
  name: 'dsh-local-kb'
  config:
    root: D:\你的资料目录
    embedding:
      provider: openai
      baseUrl: https://api.siliconflow.cn/v1
      model: Qwen/Qwen3-Embedding-4B
      secretName: local-kb/embedding
    rerank:
      enabled: true
      baseUrl: https://api.siliconflow.cn/v1
      model: Qwen/Qwen3-Reranker-4B
      secretName: local-kb/rerank
    ocr:
      enabled: true
      baseUrl: https://open.cherryin.ai/v1
      model: deepseek/deepseek-ocr(free)
      secretName: local-kb/ocr
```

三条注意：

- **别照抄 `libraries`、`indexDir`、`mutoolPath`**：这些是要机器上的绝对路径。留空最安全 —— `libraries` 为空时会按 `root` 自动生成一条库，`indexDir` 默认 `<root>\.dsh-kb`，`mutoolPath` 留空则从 PATH 找 `mutool.exe`。
- `secretName` 只是「凭据记录名」，不是密钥本体；`apiKey` 留空。
- 不想走凭据库（比如目标机宿主版本较老、没有 credentials 服务），就填 `apiKeyEnv: LOCAL_KB_EMBEDDING_KEY` 这类环境变量名，值放系统环境变量里。

## 3. 填密钥

打开侧边栏「知识库」→ 设置，三个密钥框分别填 embedding / 重排 / OCR 的 API Key → 保存。保存会重启插件约 1–2 秒，面板会提示「设置已生效」。填完先点「测试 embedding」「测试重排」「测试 OCR」再保存也行 —— 测试用的是**输入框里当前的地址与密钥**，不用先存。

## 4. 索引：两条路

- **把资料目录整体拷过来**（连同其中的 `.dsh-kb`）→ 直接可用：索引里存的是相对路径，库位置变了也能读。唯一要重建的情况是换了 embedding 模型（`index.json` 里记着上一次的 `provider:model` 与维度）。
- **只拷文档** → 第一次进去点「重建索引」。本机 957 个文档约 6850 个片段，全量约 7 分钟、会花 embedding 额度；之后增量只需零点几秒。
- 也可以用 `backup.ps1 -IncludeIndex` 单独带索引，解压后把 `index/index.json`、`index/vectors.bin` 放进 `<root>\.dsh-kb\`。

## 5. 验收清单

1. 侧边栏出现「知识库」，点开面板不报错；
2. 头部状态显示文件数 / 片段数，且「向量」而不是「关键词」——说明 embedding 和索引都对上了；
3. 检索一句能出结果，点结果能跳到正文命中行；
4. 设置页三个「测试」都通过；
5. 「素材包」生成一次，四类卡片都有数。

## 6. 以后怎么升级

源码在私有仓库 `git@github.com:cairobin1102/dsh-local-kb.git`（`main`）。目标机装了 git 就 `git pull` 后重载插件；没装 git 就重新打包拷过去覆盖 `local-kb/` 目录，再在插件页关掉再打开，让 Host 重新加载模块。

重载方法（改完 `lib/*.js` 都适用）：插件页把「本地知识库」取消勾选，等一秒再勾上 —— 不用重启整个 DSH。
