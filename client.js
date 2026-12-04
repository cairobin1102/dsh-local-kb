window.__ModuleLoader__.load({
  id: 'dsh-local-kb',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const API = '/api/local-kb'
    // Set from apply(ctx): the page needs it for `uiWorkspace.pickDirectory()`.
    let uiCtx = null

    async function request(pathname, body, { timeoutMs = 20000 } = {}) {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(new Error('请求超时')), timeoutMs)
      const init =
        body === undefined
          ? { headers: { accept: 'application/json' }, signal: controller.signal }
          : {
              method: 'POST',
              headers: { 'content-type': 'application/json', accept: 'application/json' },
              body: JSON.stringify(body),
              signal: controller.signal,
            }
      let response
      try {
        response = await fetch(`${API}${pathname}`, init)
      } catch (error) {
        throw new Error(
          error?.name === 'AbortError'
            ? `知识库服务 ${Math.round(timeoutMs / 1000)} 秒未响应，已放弃这次请求。`
            : `连不上本地知识库服务：${error?.message ?? error}`,
        )
      } finally {
        clearTimeout(timer)
      }
      const text = await response.text()
      let data = null
      try {
        data = JSON.parse(text)
      } catch {
        throw new Error(`知识库服务返回了非 JSON 内容（HTTP ${response.status}）：${text.slice(0, 140)}`)
      }
      if (!response.ok || data?.ok === false) {
        throw new Error(data?.error ?? `HTTP ${response.status}`)
      }
      return data
    }

    const MODE_TEXT = {
      keyword: '关键词',
      semantic: '向量',
      'keyword+rerank': '关键词 + 重排',
      'semantic+rerank': '向量 + 重排',
      empty: '无索引',
    }

    // The 17 fields the distill prompt asks for, in the order they matter.
    const STRUCTURED_LABELS = {
      oneLine: '一句话画像',
      persona: '语体·身份·场合',
      sentence: '句子与节奏',
      paragraph: '段落推进',
      structure: '篇章骨架',
      openers: '开头与起笔',
      closers: '结尾与收束',
      titles: '标题与小标题',
      transitions: '过渡与衔接',
      rhetoric: '修辞与语势',
      verbs: '动词与搭配',
      numbers: '数据与事实',
      punctuation: '标点与版式',
      lexicon: '词汇表',
      taboo: '明确禁止',
      antiPatterns: 'AI 味反例与改写',
      samples: '原文范句库',
    }

    function draftFromConfig(config) {
      return {
        name: config.name ?? '',
        root: config.root ?? '',
        libraries: (config.libraries ?? []).map((library) => ({
          id: library.id,
          name: library.name,
          root: library.root,
        })),
        embedding: { ...config.embedding },
        rerank: { ...config.rerank },
        ocr: { ...(config.ocr ?? {}) },
        style: { ...(config.style ?? {}) },
      }
    }

    const CSS = `
.lkb-root{display:flex;height:100%;min-height:0;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5}
.lkb-side{width:272px;flex:none;display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.lkb-side-head{padding:14px 14px 6px}
.lkb-title{font-size:14px;font-weight:600;display:flex;align-items:center;gap:6px}
.lkb-sub{color:var(--dsw-alias-label-secondary);font-size:11.5px;margin-top:3px;word-break:break-all}
.lkb-side-tools{padding:8px 12px;display:flex;gap:6px;flex-wrap:wrap}
.lkb-libs{display:flex;flex-wrap:wrap;gap:6px;padding:4px 12px 0}
.lkb-chip-btn{display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lkb-chip-btn:hover{background:var(--dsw-alias-bg-layer-2)}
.lkb-chip-btn.on{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary)}
.lkb-chip-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.lkb-chip-btn.add{border-style:dashed;color:var(--dsw-alias-brand-primary)}
.lkb-chip-count{font-size:11px;opacity:.75}
.lkb-tag{margin-left:6px;padding:0 6px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);font-size:0.85em;color:var(--dsw-alias-label-secondary);font-weight:400}
.lkb-list{flex:1;overflow:auto;padding:4px 6px 14px}
.lkb-item{padding:6px 8px;border-radius:6px;cursor:pointer;display:flex;gap:8px;align-items:flex-start;border:1px solid transparent;background:transparent;color:inherit;font:inherit;text-align:left;width:100%}
.lkb-item:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.lkb-item:hover{background:var(--dsw-alias-bg-layer-2)}
.lkb-item.active{background:var(--dsw-alias-bg-layer-2);border-color:var(--dsw-alias-border-l2)}
.lkb-item-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lkb-item-meta{color:var(--dsw-alias-label-secondary);font-size:11px;flex:none}
.lkb-item-main{flex:1;min-width:0;display:flex;flex-direction:column;gap:2px}
.lkb-item-side{display:flex;gap:6px;flex:none;align-items:center}
.lkb-tree{max-height:230px;overflow:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:6px 8px;margin:0 0 10px;background:var(--dsw-alias-bg-layer-1)}
.lkb-tree .lkb-check{margin:2px 0}
.lkb-main{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0}
.lkb-head{padding:14px 18px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);display:flex;align-items:flex-start;gap:12px}
.lkb-head-main{flex:1;min-width:0}
.lkb-head-title{font-size:15px;font-weight:600}
.lkb-head-path{color:var(--dsw-alias-label-secondary);font-size:11.5px;margin-top:2px;word-break:break-all}
.lkb-head-actions{display:flex;gap:6px;flex:none}
.lkb-tabs{display:flex;gap:2px;padding:8px 14px 0;border-bottom:1px solid var(--dsw-alias-border-l1)}
.lkb-tab{padding:7px 12px;border:0;background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer;border-bottom:2px solid transparent;font-size:13px}
.lkb-tab:hover{color:var(--dsw-alias-label-primary)}
.lkb-tab.on{color:var(--dsw-alias-label-primary);border-bottom-color:var(--dsw-alias-brand-primary);font-weight:600}
.lkb-body{flex:1;overflow:auto;padding:14px 18px 26px}
.lkb-chips{display:flex;gap:6px;flex-wrap:wrap;margin-top:8px}
.lkb-chip{font-size:11px;padding:1px 8px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-bg-layer-1)}
.lkb-chip.ok{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.lkb-chip.warn{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}
.lkb-chip.err{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.lkb-row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.lkb-input,.lkb-select{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:6px 9px;font-size:13px;outline:none;min-width:0}
.lkb-input:focus,.lkb-select:focus{border-color:var(--dsw-alias-brand-primary)}
.lkb-input.wide{flex:1;min-width:220px}
.lkb-input.tiny{width:88px}
.lkb-btn{border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-primary);border-radius:6px;padding:6px 12px;font-size:12.5px;cursor:pointer}
.lkb-btn:hover{border-color:var(--dsw-alias-border-l2)}
.lkb-btn:disabled{opacity:.5;cursor:not-allowed}
.lkb-btn.primary{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-bg-base)}
.lkb-btn.ghost{background:transparent}
.lkb-card{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:10px 12px;margin-bottom:10px;background:var(--dsw-alias-bg-layer-1)}
.lkb-card-head{display:flex;gap:8px;align-items:baseline;justify-content:space-between}
.lkb-card-path{font-weight:600;font-size:12.5px;word-break:break-all;cursor:pointer;background:transparent;border:0;padding:0;color:inherit;font-family:inherit;text-align:left}
.lkb-card-path:hover,.lkb-card-path:focus-visible{color:var(--dsw-alias-brand-primary)}
.lkb-card-score{font-size:11.5px;color:var(--dsw-alias-label-secondary);flex:none}
.lkb-snippet{color:var(--dsw-alias-label-secondary);font-size:12.5px;margin-top:6px;white-space:pre-wrap;word-break:break-word}
.lkb-snippet em{font-style:normal;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-2);border-radius:3px;padding:0 2px}
.lkb-empty{color:var(--dsw-alias-label-secondary);padding:28px 0;text-align:center;font-size:12.5px}
.lkb-notice{font-size:12px;border-radius:6px;padding:7px 10px;margin-bottom:12px;white-space:pre-wrap;word-break:break-word}
.lkb-notice.info{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);color:var(--dsw-alias-label-secondary)}
.lkb-notice.err{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-state-error-primary);color:var(--dsw-alias-state-error-primary)}
.lkb-notice.ok{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-state-success-primary);color:var(--dsw-alias-state-success-primary)}
.lkb-notice.warn{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}
.lkb-section{margin-bottom:20px}
.lkb-section-title{font-size:12px;font-weight:600;letter-spacing:.02em;text-transform:uppercase;color:var(--dsw-alias-label-secondary);margin-bottom:8px}
.lkb-field{display:flex;flex-direction:column;gap:4px;margin-bottom:10px;flex:1;min-width:180px}
.lkb-field label{font-size:11.5px;color:var(--dsw-alias-label-secondary)}
.lkb-field .hint{font-size:11px;color:var(--dsw-alias-label-secondary);opacity:.85}
.lkb-grid{display:flex;gap:10px;flex-wrap:wrap}
.lkb-pre{margin:0;font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:12px;line-height:1.65;white-space:pre-wrap;word-break:break-word;background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:12px 14px}
.lkb-doc-head{display:flex;gap:10px;align-items:center;justify-content:space-between;margin-bottom:10px}
.lkb-doc-path{font-weight:600;word-break:break-all}
.lkb-line{color:var(--dsw-alias-label-secondary);user-select:none;display:inline-block;width:3.4em;text-align:right;margin-right:10px}
.lkb-link{color:var(--dsw-alias-brand-primary);cursor:pointer;background:none;border:0;padding:0;font-size:12px;font-family:inherit;text-decoration:underline}
.lkb-check{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--dsw-alias-label-primary);margin:8px 0}.lkb-check input{width:16px;height:16px}.lkb-lib-row{display:grid;grid-template-columns:140px 1fr auto;gap:8px;align-items:center;margin:6px 0}.lkb-lib-add{display:grid;grid-template-columns:minmax(110px,1fr) minmax(160px,1.6fr) auto auto;gap:8px;margin-top:10px}
.lkb-trow{display:flex;align-items:center;gap:6px;margin:2px 0;min-height:20px}
.lkb-twist{flex:none;width:12px;height:14px;display:inline-flex;align-items:center;justify-content:center;background:transparent;border:0;padding:0;color:var(--dsw-alias-label-secondary);font-size:8.5px;line-height:1;cursor:pointer;border-radius:2px}
.lkb-twist:hover{color:var(--dsw-alias-brand-primary)}
.lkb-twist:focus-visible{outline:1px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.lkb-twist-space{flex:none;width:12px}
.lkb-trow .lkb-check{margin:0;gap:6px;font-size:12.5px}
.lkb-trow .lkb-kicker{font-size:11px}
.lkb-strong{color:var(--dsw-alias-label-primary);font-size:12.5px}
.lkb-warn{color:var(--dsw-alias-state-warn-primary)}
.lkb-filelink{background:transparent;border:0;padding:0;font:inherit;font-size:12.5px;color:var(--dsw-alias-label-primary);cursor:pointer;text-align:left;max-width:260px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lkb-filelink:hover{color:var(--dsw-alias-brand-primary);text-decoration:underline}
.lkb-filelink:focus-visible{outline:1px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.lkb-edit-btn{background:transparent;border:0;padding:0;font-size:11px;color:var(--dsw-alias-label-secondary);cursor:pointer;opacity:.75}
.lkb-edit-btn:hover{color:var(--dsw-alias-brand-primary);opacity:1;text-decoration:underline}
.lkb-editrow{display:flex;align-items:center;gap:6px;margin:2px 0 4px;flex-wrap:wrap}
.lkb-edit-input{font:inherit;font-size:12.5px;padding:3px 8px;border:1px solid var(--dsw-alias-border-l1);border-radius:4px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);min-width:220px}
.lkb-edit-input:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.lkb-batchbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:6px 0 10px;padding:8px 10px;border:1px solid var(--dsw-alias-brand-primary);border-radius:6px;background:var(--dsw-alias-bg-layer-1)}
.lkb-batch-input{min-width:200px;flex:1 1 220px}
.lkb-batch-check{width:12px;height:12px;margin:0 4px 0 0;flex:0 0 auto;accent-color:var(--dsw-alias-brand-primary)}
.lkb-trow-on{background:var(--dsw-alias-bg-layer-2);border-radius:4px}
.lkb-renamebar{display:flex;flex-direction:column;gap:6px;margin:10px 0;padding:8px 10px;border:1px dashed var(--dsw-alias-border-l1);border-radius:6px}
.lkb-rename-list{display:flex;flex-direction:column;gap:2px;max-height:240px;overflow:auto;margin:2px 0 6px}
.lkb-rename-line{display:flex;align-items:baseline;gap:6px;font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary)}
.lkb-rename-from{color:var(--dsw-alias-label-secondary);text-decoration:line-through;overflow-wrap:anywhere}
.lkb-rename-arrow{flex:0 0 auto;color:var(--dsw-alias-label-secondary)}
.lkb-rename-to{color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.lkb-rename-result{display:flex;flex-direction:column;gap:4px;margin:4px 0}
.lkb-rename-batches{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:4px}
.lkb-crash{display:block}
.lkb-crash-title{font-size:14px;font-weight:600;margin:24px 0 8px;color:var(--dsw-alias-state-error-primary)}
.lkb-crash-msg{max-width:100%;overflow:auto;margin:0 0 14px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-size:12px;line-height:1.6;white-space:pre-wrap;word-break:break-word}
.lkb-textarea{width:100%;box-sizing:border-box;margin:0 0 10px;padding:8px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:1.5;resize:vertical}
.lkb-textarea:focus{outline:none;border-color:var(--dsw-alias-brand-primary)}
.lkb-group-title{display:flex;align-items:baseline;justify-content:space-between;gap:8px;margin:18px 0 8px;font-size:12px;font-weight:600;letter-spacing:.03em;color:var(--dsw-alias-label-primary);border-bottom:1px solid var(--dsw-alias-border-l1);padding-bottom:5px}
.lkb-group-count{font-weight:400;font-size:11px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.lkb-gene-tags{display:flex;flex-wrap:wrap;gap:8px;margin:2px 0 10px}
.lkb-gene-tag{display:inline-flex;align-items:center;gap:7px;max-width:100%;padding:5px 11px 5px 6px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:12.5px;cursor:pointer;transition:border-color .15s ease,background .15s ease}
.lkb-gene-tag:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2)}
.lkb-gene-tag.on{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2);box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary)}
.lkb-gene-tag:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.lkb-gene-dot{display:inline-flex;align-items:center;justify-content:center;flex:none;width:16px;height:16px;border-radius:50%;border:1px solid var(--dsw-alias-border-l2);font-size:10px;line-height:1;color:var(--dsw-alias-label-secondary)}
.lkb-gene-tag.on .lkb-gene-dot{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-brand-primary)}
.lkb-gene-name{max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lkb-gene-meta{font-size:11px;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.lkb-gene-bar{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:4px 0 10px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1)}
.lkb-packbar{margin:6px 0 12px;padding:10px 12px;border:1px dashed var(--dsw-alias-border-l2);border-radius:8px;background:var(--dsw-alias-bg-layer-1);display:flex;flex-direction:column;gap:8px}
.lkb-textarea.tall{max-height:none;resize:vertical;min-height:260px}
.lkb-details{margin:8px 0 4px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);padding:8px 12px}
.lkb-details>summary{cursor:pointer;font-size:12.5px;color:var(--dsw-alias-label-secondary)}
.lkb-details-body{display:flex;flex-direction:column;gap:8px;margin-top:10px}
.lkb-fieldline{display:grid;grid-template-columns:120px 1fr;gap:10px;font-size:12.5px;line-height:1.55}
.lkb-fieldkey{color:var(--dsw-alias-label-secondary)}
.lkb-fieldline>span:last-child{white-space:pre-wrap;word-break:break-word}
.lkb-gene-count{font-size:12px;font-weight:600;color:var(--dsw-alias-brand-primary);font-variant-numeric:tabular-nums}
.lkb-gene-order{flex:1 1 220px;min-width:0;font-size:11.5px;color:var(--dsw-alias-label-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lkb-cat-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(118px,1fr));gap:10px;margin:6px 0 14px}
.lkb-cat{position:relative;display:flex;flex-direction:column;gap:3px;padding:12px 14px 14px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;cursor:pointer;text-align:left;transition:border-color .15s ease,background .15s ease,transform .15s ease}
.lkb-cat:hover{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);transform:translateY(-1px)}
.lkb-cat.on{border-color:var(--dsw-alias-brand-primary);background:var(--dsw-alias-bg-layer-2);box-shadow:inset 0 0 0 1px var(--dsw-alias-brand-primary)}
.lkb-cat:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.lkb-cat-top{display:flex;align-items:center;justify-content:space-between;gap:8px}
.lkb-cat-icon{color:var(--dsw-alias-label-secondary);flex:none}
.lkb-cat.on .lkb-cat-icon{color:var(--dsw-alias-brand-primary)}
.lkb-cat-count{font-size:22px;font-weight:600;line-height:1.1;font-variant-numeric:tabular-nums}
.lkb-cat-label{font-size:12px;color:var(--dsw-alias-label-secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.lkb-cat.on .lkb-cat-label{color:var(--dsw-alias-label-primary)}
.lkb-cat-bar{display:block;height:3px;margin-top:7px;border-radius:999px;background:var(--dsw-alias-border-l1);overflow:hidden}
.lkb-cat-bar span{display:block;height:100%;border-radius:999px;background:var(--dsw-alias-brand-primary);opacity:.65}
.lkb-cat.on .lkb-cat-bar span{opacity:1}
.lkb-packet-head{display:flex;flex-direction:column;gap:2px;padding:12px 14px;margin:0 0 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1)}
.lkb-packet-title{display:flex;align-items:baseline;justify-content:space-between;gap:10px;font-size:14px;font-weight:600;color:var(--dsw-alias-label-primary)}
.lkb-packet-time{font-size:11px;font-weight:400;color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}
.lkb-meta-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:4px 0 6px}
.lkb-meta{font-size:11px;padding:1px 6px;border-radius:4px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary)}
.lkb-meta.warn{background:transparent;border:1px solid var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-state-warn-primary)}
.lkb-fieldset{border:0;margin:0;padding:0;min-width:0}
.lkb-notice.info .lkb-link{color:var(--dsw-alias-brand-primary)}
.lkb-kicker{font-size:11px;color:var(--dsw-alias-label-secondary)}
.lkb-key{display:flex;gap:6px;align-items:center}
`

    function injectStyle() {
      if (typeof document === 'undefined') return
      const id = 'dsh-local-kb-style'
      if (document.getElementById(id)) return
      const style = document.createElement('style')
      style.id = id
      style.textContent = CSS
      document.head.appendChild(style)
    }

    function fmtSize(bytes) {
      const value = Number(bytes) || 0
      if (value < 1024) return `${value} B`
      if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
      return `${(value / 1024 / 1024).toFixed(1)} MB`
    }

    function fmtTime(ms) {
      if (!ms) return ''
      const date = new Date(ms)
      const pad = (n) => String(n).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    function baseName(relative) {
      const parts = String(relative).split('/')
      return parts[parts.length - 1] || relative
    }

    function dirName(relative) {
      const parts = String(relative).split('/')
      parts.pop()
      return parts.join('/')
    }

    /** Fold `[{ path }]` into a directory tree for the file-level picker. */
    function buildFileTree(files) {
      const root = { name: '', path: '', dirs: new Map(), files: [] }
      for (const file of files) {
        const parts = String(file.path).split('/')
        let node = root
        for (let index = 0; index < parts.length - 1; index += 1) {
          const name = parts[index]
          if (!node.dirs.has(name)) {
            node.dirs.set(name, {
              name,
              path: parts.slice(0, index + 1).join('/'),
              dirs: new Map(),
              files: [],
            })
          }
          node = node.dirs.get(name)
        }
        node.files.push(file)
      }
      return root
    }

    function collectDirFiles(node, out = []) {
      for (const file of node.files) out.push(file.path)
      for (const child of node.dirs.values()) collectDirFiles(child, out)
      return out
    }

    /** The little ▸/▾ toggle that reveals children; trees start collapsed. */
    function Twist({ open, onClick, label }) {
      return h(
        'button',
        {
          type: 'button',
          className: 'lkb-twist',
          'aria-expanded': open ? 'true' : 'false',
          'aria-label': `${open ? '收起' : '展开'}${label}`,
          onClick: (event) => {
            event.preventDefault()
            event.stopPropagation()
            onClick()
          },
        },
        open ? '▾' : '▸',
      )
    }

    /**
     * The inline editor used by every tree: a free-text box backed by a datalist,
     * so an existing value can be picked or a new one typed.
     */
    function renderEditRow(row, ctx, depth) {
      const key = `${row.libraryId}|${row.path}`
      if (ctx.editKey !== key) return null
      const isRegion = ctx.editKind === 'region'
      return h(
        'div',
        { key: `edit:${key}`, className: 'lkb-editrow', style: { paddingLeft: `${depth * 14 + 18}px` } },
        h('input', {
          className: 'lkb-edit-input',
          list: isRegion ? 'lkb-region-list' : 'lkb-author-list',
          value: ctx.editValue,
          placeholder: isRegion ? '福建省/宁德市/福安市' : '叶其发',
          onChange: (event) => ctx.onEditValue(event.target.value),
          onKeyDown: (event) => {
            if (event.key === 'Enter') ctx.onCommit(row)
            if (event.key === 'Escape') ctx.onCancel()
          },
        }),
        h('button', { type: 'button', className: 'lkb-btn primary', onClick: () => ctx.onCommit(row) }, '保存'),
        h('button', { type: 'button', className: 'lkb-btn ghost', onClick: () => ctx.onCancel() }, '取消'),
        h('span', { className: 'lkb-kicker' }, isRegion
          ? '省 / 设区市 / 县 三层，用 / 分隔；留空 = 清除人工校正'
          : '输入姓名，或从已有作者里选；留空 = 清除人工校正'),
      )
    }

    /**
     * Render one directory (checkbox = select/deselect everything below) and its
     * children. The directory checkbox is tri-state, hence the ref function.
     * Children only appear once the directory is expanded; typing in the filter
     * box force-expands everything so matches are visible.
     */
    function renderFileRows(node, depth, ctx) {
      const rows = []
      const dirs = [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh'))
      for (const dir of dirs) {
        const paths = collectDirFiles(dir)
        const picked = paths.filter((item) => ctx.fileSet.has(item)).length
        const openKey = `f:${dir.path}`
        const open = ctx.forceOpen || Boolean(ctx.openSet[openKey])
        rows.push(
          h(
            'div',
            { key: `dir:${dir.path}`, className: 'lkb-trow', style: { paddingLeft: `${depth * 14}px` } },
            h(Twist, { open, onClick: () => ctx.onToggle(openKey), label: dir.name }),
            h(
              'label',
              { className: 'lkb-check' },
              h('input', {
                type: 'checkbox',
                checked: paths.length > 0 && picked === paths.length,
                ref: (element) => {
                  if (element) element.indeterminate = picked > 0 && picked < paths.length
                },
                onChange: (event) => ctx.onDir(dir, event.target.checked),
              }),
              h('span', null, `${dir.name}（${paths.length}）`),
            ),
          ),
        )
        if (open) rows.push(...renderFileRows(dir, depth + 1, ctx))
      }
      for (const file of node.files) {
        const row = ctx.fileIndex.get(`${file.libraryId}|${file.path}`)
        const region = row ? regionKeyOf(row) : ''
        const edit = row && ctx.onEdit ? ctx.onEdit : null
        rows.push(
          h(
            'div',
            { key: `file:${file.path}`, className: 'lkb-trow', style: { paddingLeft: `${(depth + 1) * 14}px` } },
            h('span', { className: 'lkb-twist-space', 'aria-hidden': 'true' }),
            h(
              'label',
              { className: 'lkb-check' },
              h('input', {
                type: 'checkbox',
                checked: ctx.fileSet.has(file.path),
                onChange: (event) => ctx.onFile(file, event.target.checked),
              }),
              h('span', null, baseName(file.path)),
            ),
            row?.author
              ? h('span', { className: 'lkb-kicker' }, ` · ${row.author}${row.overridden ? '（已校正）' : ''}`)
              : null,
            region ? h('span', { className: 'lkb-kicker' }, ` · ${region}`) : null,
            edit
              ? h('button', {
                  type: 'button',
                  className: 'lkb-edit-btn',
                  onClick: (event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    edit(row)
                  },
                }, ctx.editLabel ?? '改')
              : null,
          ),
        )
        if (row && ctx.onEdit) {
          const editor = renderEditRow(row, ctx, depth + 1)
          if (editor) rows.push(editor)
        }
      }
      return rows
    }

    /** "福建省/宁德市/福安市" for a row, or '' when the region is unknown. */
    function regionKeyOf(row) {
      return [row?.province, row?.city, row?.county].filter(Boolean).join('/')
    }

    /**
     * Region tree straight from the file rows, so a correction shows up without
     * a rescan. Every level counts its own files: a doc known only at province
     * level (湖南省 without a city) still gets a node with its count instead of
     * being dropped, which is what made such provinces unopenable before.
     */
    function buildRegionTreeFromRows(rows, seed) {
      if (!rows?.length) return seed ?? []
      const provinces = new Map()
      const touch = (map, key) => {
        if (!map.has(key)) map.set(key, { count: 0, children: new Map() })
        return map.get(key)
      }
      for (const row of rows) {
        if (!row.province) continue
        const province = touch(provinces, row.province)
        province.count += 1
        if (!row.city) continue
        const city = touch(province.children, row.city)
        city.count += 1
        if (!row.county) continue
        touch(city.children, row.county).count += 1
      }
      const toNodes = (map) =>
        [...map.entries()]
          .map(([name, node]) => ({ name, count: node.count, children: toNodes(node.children) }))
          .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'))
      return toNodes(provinces)
    }

    /** A single file row plus, when it is being edited, its inline editor. */
    function renderFileLine(row, ctx, depth) {
      const key = `${row.libraryId}|${row.path}`
      const region = regionKeyOf(row)
      const synth = { paddingLeft: `${depth * 14}px` }
      const rows = [
        h(
          'div',
          { key: `line:${key}`, className: `lkb-trow${ctx.batchSelected?.has(key) ? ' lkb-trow-on' : ''}`, style: synth },
          ctx.batchOn
            ? h('input', {
                type: 'checkbox',
                className: 'lkb-batch-check',
                'aria-label': `选中 ${baseName(row.path)}`,
                checked: Boolean(ctx.batchSelected?.has(key)),
                onChange: () => ctx.onBatchToggle(key),
              })
            : h('span', { className: 'lkb-twist-space', 'aria-hidden': 'true' }),
          h('button', {
            type: 'button',
            className: 'lkb-link lkb-filelink',
            onClick: () => ctx.onOpen(row),
          }, baseName(row.path)),
          row.author
            ? h('span', { className: 'lkb-kicker' }, ` · ${row.author}`)
            : h('span', { className: 'lkb-kicker lkb-warn' }, ' · 作者未识别'),
          region
            ? h('span', { className: 'lkb-kicker' }, ` · ${region}`)
            : h('span', { className: 'lkb-kicker lkb-warn' }, ' · 地域未定'),
          row.overridden ? h('span', { className: 'lkb-kicker' }, ' · 已校正') : null,
          ctx.onEdit && !ctx.batchOn
            ? h('button', {
                type: 'button',
                className: 'lkb-link lkb-edit-btn',
                onClick: (event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  ctx.onEdit(row)
                },
              }, ctx.editLabel ?? '改')
            : null,
        ),
      ]
      const editor = ctx.batchOn ? null : renderEditRow(row, ctx, depth)
      if (editor) rows.push(editor)
      return rows
    }

    /** A collapsible group of files (used for 「作者未识别」/「地域未归」). */
    function renderFileGroup(groupKey, label, files, ctx, depth = 0) {
      const openKey = `g:${groupKey}`
      const open = ctx.openSet[openKey] !== false // groups start expanded
      const rows = [
        h(
          'div',
          { key: `group:${groupKey}`, className: 'lkb-trow', style: { paddingLeft: `${depth * 14}px` } },
          h(Twist, { open, onClick: () => ctx.onToggle(openKey), label }),
          h('span', { className: 'lkb-strong' }, `${label}（${files.length}）`),
        ),
      ]
      if (!open) return rows
      const tree = buildFileTree(
        files.map((row) => ({ libraryId: row.libraryId, path: row.path, row })),
      )
      rows.push(...renderGroupTree(tree, depth + 1, ctx))
      return rows
    }

    function renderGroupTree(node, depth, ctx) {
      const rows = []
      for (const dir of [...node.dirs.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh'))) {
        const openKey = `g:${dir.path}`
        const open = Boolean(ctx.openSet[openKey])
        const count = collectDirFiles(dir).length
        rows.push(
          h(
            'div',
            { key: `gdir:${dir.path}`, className: 'lkb-trow', style: { paddingLeft: `${depth * 14}px` } },
            h(Twist, { open, onClick: () => ctx.onToggle(openKey), label: dir.name }),
            h('span', { className: 'lkb-kicker lkb-strong' }, `${dir.name}（${count}）`),
          ),
        )
        if (open) rows.push(...renderGroupTree(dir, depth + 1, ctx))
      }
      for (const file of node.files) {
        rows.push(...renderFileLine(file.row, ctx, depth + 1))
      }
      return rows
    }

    /** Every "libraryId|path" key under a region node (the node itself + descendants). */
    function collectRegionKeys(node, prefix, ctx) {
      const key = prefix ? `${prefix}/${node.name}` : node.name
      const keys = (ctx.filesByKey?.get(key) ?? []).map((row) => `${row.libraryId}|${row.path}`)
      for (const child of node.children ?? []) keys.push(...collectRegionKeys(child, key, ctx))
      return keys
    }

    /** Province → city → county checkboxes; values are "省/市/县" keys. */
    function renderRegionRows(nodes, depth, selected, onToggle, ctx, prefix = '') {
      const rows = []
      for (const node of nodes ?? []) {
        const key = prefix ? `${prefix}/${node.name}` : node.name
        const openKey = `r:${key}`
        const children = node.children ?? []
        const files = ctx.filesByKey?.get(key) ?? []
        const canOpen = children.length > 0 || files.length > 0
        const open = canOpen && (ctx.forceOpen || Boolean(ctx.openSet[openKey]))
        rows.push(
          h(
            'div',
            { key: `region:${key}`, className: 'lkb-trow', style: { paddingLeft: `${depth * 14}px` } },
            canOpen
              ? h(Twist, { open, onClick: () => ctx.onToggle(openKey), label: key })
              : h('span', { className: 'lkb-twist-space', 'aria-hidden': 'true' }),
            h(
              'label',
              { className: 'lkb-check' },
              h('input', {
                type: 'checkbox',
                checked: selected.includes(key),
                onChange: (event) => onToggle(key, event.target.checked),
              }),
              h('span', null, `${node.name}（${node.count}）`),
            ),
            ctx.batchOn
              ? h('button', {
                  type: 'button',
                  className: 'lkb-link lkb-edit-btn',
                  onClick: (event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    ctx.onBatchAdd(collectRegionKeys(node, prefix, ctx))
                  },
                }, '选整组')
              : null,
          ),
        )
        if (open) {
          rows.push(...renderRegionRows(children, depth + 1, selected, onToggle, ctx, key))
          for (const row of files) rows.push(...renderFileLine(row, ctx, depth + 1))
        }
      }
      return rows
    }

    function highlight(text, query) {      const source = String(text ?? '')
      const terms = String(query ?? '')
        .split(/[\s,，。;；:：!?！？]+/)
        .filter((term) => term.length >= 1)
      if (terms.length === 0) return source
      const escaped = terms.map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      const pattern = new RegExp(`(${escaped.join('|')})`, 'gi')
      const nodes = []
      let last = 0
      let match
      let index = 0
      while ((match = pattern.exec(source)) !== null) {
        if (match.index > last) nodes.push(source.slice(last, match.index))
        nodes.push(h('em', { key: `hl-${index}` }, match[0]))
        last = match.index + match[0].length
        index += 1
        if (match[0].length === 0) pattern.lastIndex += 1
      }
      if (last < source.length) nodes.push(source.slice(last))
      return nodes
    }

    function SidebarIcon({ active }) {
      return h(
        'svg',
        {
          width: 20,
          height: 20,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: active ? 1.9 : 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { d: 'M4 6.2A2.2 2.2 0 0 1 6.2 4H18a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6.2A2.2 2.2 0 0 1 4 17.8z' }),
        h('path', { d: 'M8 4v16' }),
        h('path', { d: 'M11.2 9.4h5.4M11.2 13h3.6' }),
      )
    }

    function Chip({ tone, children }) {
      return h('span', { className: `lkb-chip${tone ? ` ${tone}` : ''}` }, children)
    }

    function Notice({ kind, children }) {
      if (!children) return null
      return h(
        'div',
        { className: `lkb-notice ${kind}`, role: kind === 'err' ? 'alert' : 'status' },
        children,
      )
    }

    const useFieldId = typeof React.useId === 'function' ? React.useId : null
    let fieldSeq = 0

    function Field({ label, hint, children }) {
      // A stable id only matters for the label/control pair; fall back to a
      // per-instance counter on React builds without useId.
      const generated = useFieldId ? useFieldId() : null
      const fallbackRef = useRef(null)
      if (!fallbackRef.current) fallbackRef.current = `lkb-field-${(fieldSeq += 1)}`
      const id = generated ?? fallbackRef.current
      const linked =
        React.isValidElement(children) && (children.type === 'input' || children.type === 'select')
          ? React.cloneElement(children, { id })
          : children
      return h(
        'div',
        { className: 'lkb-field' },
        h('label', { htmlFor: linked === children ? undefined : id }, label),
        linked,
        hint ? h('span', { className: 'hint' }, hint) : null,
      )
    }

    function KnowledgePage() {
      injectStyle()
      const [state, setState] = useState(null)
      const [docs, setDocs] = useState(null)
      const [docsError, setDocsError] = useState('')
      const [tab, setTab] = useState('search')
      const [error, setError] = useState('')
      const [notice, setNotice] = useState(null)
      const [busy, setBusy] = useState('')
      const [filter, setFilter] = useState('')
      const [query, setQuery] = useState('')
      const [results, setResults] = useState(null)
      const [rerankOn, setRerankOn] = useState(true)
      const [doc, setDoc] = useState(null)
      const [readError, setReadError] = useState('')
      const [draft, setDraft] = useState(null)
      const [keys, setKeys] = useState({ embedding: '', rerank: '', ocr: '' })
      const [restarting, setRestarting] = useState(false)
      const [scope, setScope] = useState('all')
      const [newLibrary, setNewLibrary] = useState({ name: '', root: '' })
      const [packetTopic, setPacketTopic] = useState('')
      const [packetOutline, setPacketOutline] = useState('')
      const [packet, setPacket] = useState(null)
      const [packetError, setPacketError] = useState('')
      const [packetCategory, setPacketCategory] = useState('all')
      const [styleTree, setStyleTree] = useState(null)
      const [styleProviders, setStyleProviders] = useState([])
      const [styleModel, setStyleModel] = useState({ provider: '', model: '' })
      const [styleScope, setStyleScope] = useState('all')
      const [styleDirs, setStyleDirs] = useState([])
      const [styleAuthors, setStyleAuthors] = useState([])
      const [styleAuthorIndex, setStyleAuthorIndex] = useState(null)
      const [styleFiles, setStyleFiles] = useState([])
      const [styleFileQuery, setStyleFileQuery] = useState('')
      const [styleRegions, setStyleRegions] = useState([])
      const [styleRegionTree, setStyleRegionTree] = useState(null)
      const [styleRows, setStyleRows] = useState(null)
      const [styleOpen, setStyleOpen] = useState({})
      const [styleScannedAt, setStyleScannedAt] = useState('')
      const [styleJob, setStyleJob] = useState(null)
      const [styleResult, setStyleResult] = useState(null)
      const [styleEditing, setStyleEditing] = useState('')
      const [styleGenomes, setStyleGenomes] = useState(null)
      const [styleSelected, setStyleSelected] = useState([])
      // 保存前先起名字：一句话画像能当描述，但当标签太长。
      const [styleNaming, setStyleNaming] = useState(false)
      const [styleSaveName, setStyleSaveName] = useState('')
      // Editing a saved genome's body: distillation is a draft, the user is the last editor.
      const [styleBodyEditId, setStyleBodyEditId] = useState('')
      const [styleBodyEditValue, setStyleBodyEditValue] = useState('')
      // 按作者改名文件：先预览、再执行，执行后可撤销
      const [styleRenameConfidence, setStyleRenameConfidence] = useState('high')
      const [styleRenamePlan, setStyleRenamePlan] = useState(null)
      const [styleRenameResult, setStyleRenameResult] = useState(null)
      const [styleRenameBatches, setStyleRenameBatches] = useState(null)
      // Rename an existing genome's label (the label ends up in SKILL.md, so it
      // is more than decoration).
      const [styleRenameId, setStyleRenameId] = useState('')
      const [styleRenameValue, setStyleRenameValue] = useState('')
      // Packaging asks where to put the zip before it writes anything.
      const [stylePacking, setStylePacking] = useState(false)
      const [stylePackDir, setStylePackDir] = useState('')
      // Batch correction: while on, every file row in the active tree grows a
      // checkbox and one value is written to all selected rows in a single API call.
      const [styleBatchKind, setStyleBatchKind] = useState('')
      const [styleBatchKeys, setStyleBatchKeys] = useState([])
      const [styleBatchValue, setStyleBatchValue] = useState('')
      const [styleError, setStyleError] = useState('')
      const [styleNotice, setStyleNotice] = useState('')
      const styleJobRef = useRef('')
      const styleResumeRef = useRef(false)
      const packetSeqRef = useRef(0)
      const pollRef = useRef(0)
      const draftInitRef = useRef(false)
      const searchSeqRef = useRef(0)
      const readSeqRef = useRef(0)

      const styleFileIndex = useMemo(() => {
        const map = new Map()
        for (const row of styleRows ?? []) map.set(`${row.libraryId}|${row.path}`, row)
        return map
      }, [styleRows])

      const styleFilesFiltered = useMemo(() => {
        const files = styleTree?.files ?? []
        const query = styleFileQuery.trim()
        return query ? files.filter((file) => file.path.includes(query)) : files
      }, [styleTree, styleFileQuery])

      const styleFileTree = useMemo(() => buildFileTree(styleFilesFiltered), [styleFilesFiltered])
      const styleFileSet = useMemo(() => new Set(styleFiles), [styleFiles])

      // Author → its documents, so the author list can expand into a file tree.
      const styleAuthorFiles = useMemo(() => {
        const map = new Map()
        for (const row of styleRows ?? []) {
          if (!row.author) continue
          if (!map.has(row.author)) map.set(row.author, [])
          map.get(row.author).push(row)
        }
        return map
      }, [styleRows])

      // Region key → the documents that sit exactly at that node, so opening
      // 「宁德市」 shows the市级材料 and 「福安市」 shows the县级 ones.
      const styleFilesByRegion = useMemo(() => {
        const map = new Map()
        for (const row of styleRows ?? []) {
          const key = regionKeyOf(row)
          if (!key) continue
          if (!map.has(key)) map.set(key, [])
          map.get(key).push(row)
        }
        return map
      }, [styleRows])

      // Documents without an author / without a region get their own group —
      // otherwise 800+ unnamed files would be invisible and unreachable.
      const styleNoAuthor = useMemo(() => (styleRows ?? []).filter((row) => !row.author), [styleRows])
      const styleNoRegion = useMemo(() => (styleRows ?? []).filter((row) => !row.province), [styleRows])

      /** Rebuild the region tree locally from the rows, so edits show instantly. */
      const styleRegionTreeLive = useMemo(
        () => buildRegionTreeFromRows(styleRows, styleRegionTree),
        [styleRows, styleRegionTree],
      )

      const styleAuthorNames = useMemo(() => {
        const names = new Set((styleAuthorIndex ?? []).map((item) => item.name))
        for (const row of styleRows ?? []) if (row.author) names.add(row.author)
        return [...names]
      }, [styleAuthorIndex, styleRows])

      const styleRegionKeys = useMemo(() => {
        const keys = new Set()
        const walk = (nodes, prefix = '') => {
          for (const node of nodes ?? []) {
            const key = prefix ? `${prefix}/${node.name}` : node.name
            keys.add(key)
            walk(node.children, key)
          }
        }
        walk(styleRegionTreeLive)
        for (const row of styleRows ?? []) {
          const key = regionKeyOf(row)
          if (key) keys.add(key)
        }
        return [...keys].sort()
      }, [styleRegionTreeLive, styleRows])

      const [styleEditKey, setStyleEditKeyState] = useState('')
      const [styleEditKind, setStyleEditKindState] = useState('author')
      const [styleEditValue, setStyleEditValueState] = useState('')

      const beginStyleEdit = (row, kind) => {
        setStyleEditKeyState(`${row.libraryId}|${row.path}`)
        setStyleEditKindState(kind)
        setStyleEditValueState(kind === 'region' ? regionKeyOf(row) : row.author ?? '')
      }
      const endStyleEdit = () => {
        setStyleEditKeyState('')
        setStyleEditValueState('')
      }

      const toggleStyleOpen = (key) => {
        setStyleOpen((previous) => ({ ...previous, [key]: !previous[key] }))
      }

      const toggleStyleFile = (file, checked) => {
        setStyleFiles((previous) =>
          checked ? [...new Set([...previous, file.path])] : previous.filter((item) => item !== file.path),
        )
      }

      const toggleStyleDir = (dir, checked) => {
        const paths = collectDirFiles(dir)
        setStyleFiles((previous) =>
          checked
            ? [...new Set([...previous, ...paths])]
            : previous.filter((item) => !paths.includes(item)),
        )
      }

      const toggleStyleRegion = (key, checked) => {
        setStyleRegions((previous) =>
          checked ? [...new Set([...previous, key])] : previous.filter((item) => item !== key),
        )
      }

      // `draft` is deliberately not a dependency: it changes on every keystroke,
      // and re-creating these callbacks would re-run the initial load (two full
      // directory scans per character on a large library).
      const loadState = useCallback(async () => {
        const payload = await request('/state')
        setState(payload)
        if (!draftInitRef.current) {
          draftInitRef.current = true
          setDraft(draftFromConfig(payload.config))
        }
        return payload
      }, [])

      const loadDocs = useCallback(async () => {
        try {
          const payload = await request('/docs')
          setDocs(payload)
          setDocsError('')
          return payload
        } catch (failure) {
          setDocsError(String(failure?.message ?? failure))
          throw failure
        }
      }, [])

      const refresh = useCallback(
        async (quiet = false) => {
          try {
            await Promise.all([loadState(), loadDocs()])
            if (!quiet) setError('')
          } catch (failure) {
            setError(String(failure?.message ?? failure))
          }
        },
        [loadState, loadDocs],
      )

      useEffect(() => {
        let cancelled = false
        ;(async () => {
          setBusy('init')
          try {
            await refresh(true)
          } finally {
            if (!cancelled) setBusy('')
          }
        })()
        return () => {
          cancelled = true
        }
      }, [refresh])

      // After a settings save the plugin restarts and drops the route for a moment.
      // Reaching /state again is NOT proof the save worked: the write happens after
      // the response, so the verdict comes from `saveError` on the state payload.
      useEffect(() => {
        if (!restarting) return
        let stopped = false
        const tick = async () => {
          if (stopped) return
          try {
            const payload = await request('/state')
            if (stopped) return
            setState(payload)
            if (payload.saveError) {
              setRestarting(false)
              setBusy('')
              setKeys({ embedding: '', rerank: '', ocr: '' })
              setNotice({
                kind: 'err',
                text: `设置没有写入存储：${payload.saveError}\n请重试，或直接编辑 profile 的 cordis.patch.yml。`,
              })
              return
            }
            setDraft((current) => (current ? draftFromConfig(payload.config) : current))
            setRestarting(false)
            setBusy('')
            setKeys({ embedding: '', rerank: '', ocr: '' })
            setNotice({ kind: 'ok', text: '设置已生效，插件已重新加载。' })
            await loadDocs().catch(() => {})
          } catch {
            pollRef.current += 1
            if (pollRef.current > 40) {
              setRestarting(false)
              setBusy('')
              setNotice({
                kind: 'err',
                text: '保存后服务一直没有恢复：请刷新页面；若仍失败，检查 profile 的 cordis.patch.yml 是否写坏。',
              })
            } else {
              setTimeout(tick, 600)
            }
          }
        }
        pollRef.current = 0
        setTimeout(tick, 900)
        return () => {
          stopped = true
        }
      }, [restarting, loadDocs])

      const status = state?.status ?? null
      const config = state?.config ?? null
      const libraries = draft?.libraries ?? config?.libraries ?? []
      const scopedLibrary = scope === 'all' ? null : libraries.find((library) => library.id === scope) ?? null
      const files = docs?.files ?? []
      const visibleFiles = useMemo(() => {
        const needle = filter.trim().toLowerCase()
        const rows = scope === 'all' ? files : files.filter((file) => file.library?.id === scope)
        const matched =
          needle === ''
            ? rows
            : rows.filter(
                (file) =>
                  file.path.toLowerCase().includes(needle) || (file.library?.name ?? '').toLowerCase().includes(needle),
              )
        return matched.slice().sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
      }, [files, filter, scope])

      /** The config object both probes and saves send: shared models + the library list. */
      const configPayload = useCallback(() => {
        if (!draft) return null
        return {
          libraries: draft.libraries.map((library) => ({
            id: library.id,
            name: library.name,
            root: library.root,
          })),
          embedding: {
            provider: draft.embedding.provider,
            baseUrl: draft.embedding.baseUrl,
            model: draft.embedding.model,
            apiKeyEnv: draft.embedding.apiKeyEnv,
            batchSize: draft.embedding.batchSize,
          },
          rerank: {
            enabled: Boolean(draft.rerank.enabled),
            provider: draft.rerank.provider,
            baseUrl: draft.rerank.baseUrl,
            model: draft.rerank.model,
            apiKeyEnv: draft.rerank.apiKeyEnv,
            topN: draft.rerank.topN,
            candidates: draft.rerank.candidates,
          },
          ocr: {
            enabled: Boolean(draft.ocr?.enabled),
            baseUrl: draft.ocr?.baseUrl ?? '',
            model: draft.ocr?.model ?? '',
            apiKeyEnv: draft.ocr?.apiKeyEnv ?? '',
            dpi: draft.ocr?.dpi,
            maxPages: draft.ocr?.maxPages,
            concurrency: draft.ocr?.concurrency,
            mutoolPath: draft.ocr?.mutoolPath ?? '',
          },
        }
      }, [draft])

      const runSearch = useCallback(async () => {
        const text = query.trim()
        if (text === '') return
        const seq = (searchSeqRef.current += 1)
        setBusy('search')
        setError('')
        try {
          const payload = await request('/search', {
            query: text,
            limit: config?.topK ?? 8,
            rerank: rerankOn,
            library: scope === 'all' ? undefined : scope,
          })
          if (seq !== searchSeqRef.current) return
          setResults(payload)
        } catch (failure) {
          if (seq !== searchSeqRef.current) return
          setError(String(failure?.message ?? failure))
          setResults(null)
        } finally {
          if (seq === searchSeqRef.current) setBusy('')
        }
      }, [query, config, rerankOn, scope])

      const runPacket = useCallback(async () => {
        const topic = packetTopic.trim()
        const outline = packetOutline.trim()
        if (topic === '' && outline === '') return
        const seq = (packetSeqRef.current += 1)
        setBusy('packet')
        setPacketError('')
        try {
          const payload = await request(
            '/packet',
            {
              topic,
              outline,
              library: scope === 'all' ? undefined : scope,
            },
            { timeoutMs: 180000 },
          )
          if (seq !== packetSeqRef.current) return
          setPacket(payload)
          setPacketCategory('all')
        } catch (failure) {
          if (seq !== packetSeqRef.current) return
          setPacketError(String(failure?.message ?? failure))
          setPacket(null)
        } finally {
          if (seq === packetSeqRef.current) setBusy('')
        }
      }, [packetTopic, packetOutline, scope])

      const loadStyle = useCallback(async () => {
        setStyleError('')
        try {
          const [tree, models, genomes, index] = await Promise.all([
            request('/style/tree', {}),
            request('/style/models', {}).catch(() => ({ providers: [], current: {} })),
            request('/style/genomes', {}),
            // The file-level rows are what make every author / region node
            // expandable down to concrete documents. Without them the tree
            // shows counts but opening a node lists nothing.
            request('/style/index', { rows: true }, { timeoutMs: 600000 }).catch(() => null),
          ])
          setStyleTree(tree)
          if (index) {
            setStyleRows(index.documents ?? null)
            if (index.authors) setStyleAuthorIndex(index.authors)
            if (index.regions) setStyleRegionTree(index.regions)
            setStyleScannedAt(index.builtAt ?? '')
          }
          setStyleProviders(models.providers ?? [])
          setStyleGenomes(genomes.genomes ?? [])
          setStyleModel((previous) => {
            if (previous.provider && previous.model) return previous
            const fallback = models.current ?? {}
            const provider = fallback.provider || models.providers?.[0]?.provider || ''
            const models0 = models.providers?.find((item) => item.provider === provider)?.models ?? []
            const model = fallback.model || models0[0]?.id || ''
            return { provider, model }
          })
          if (tree.authors) setStyleAuthorIndex(tree.authors)
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        }
      }, [])

      useEffect(() => {
        if (tab === 'style' && styleTree === null) void loadStyle()
      }, [tab, styleTree, loadStyle])

      const toggleBatchKind = useCallback((kind) => {
        // Switching between 作者 / 地域 keeps the current selection, so the same
        // batch can be given both an author and a region without re-selecting.
        const turningOff = styleBatchKind === kind
        setStyleBatchKind(turningOff ? '' : kind)
        setStyleBatchValue('')
        setStyleError('')
        if (turningOff) setStyleBatchKeys([])
      }, [styleBatchKind])

      const toggleBatchKey = useCallback((key) => {
        setStyleBatchKeys((previous) => (
          previous.includes(key) ? previous.filter((item) => item !== key) : [...previous, key]
        ))
      }, [])

      const addBatchKeys = useCallback((keys) => {
        setStyleBatchKeys((previous) => {
          const merged = new Set(previous)
          for (const key of keys) merged.add(key)
          return [...merged]
        })
      }, [])

      const commitBatch = useCallback(async () => {
        const kind = styleBatchKind
        if (!kind) return
        if (styleBatchKeys.length === 0) {
          setStyleError('先勾选要一起改的文件。')
          return
        }
        const value = styleBatchValue.trim()
        const parts = value.split('/').map((part) => part.trim())
        const [province = '', city = '', county = ''] = parts
        if (kind === 'region' && ((city && !province) || (county && !city))) {
          setStyleError('地域要按「省 / 设区市 / 县（市、区）」顺序逐级填写，例如 福建省/宁德市/福安市。')
          return
        }
        if (kind === 'author' && !value) {
          setStyleError('作者名不能为空；要撤销人工校正请用「清除校正」。')
          return
        }
        const items = styleBatchKeys.map((key) => {
          const cut = key.indexOf('|')
          return { libraryId: key.slice(0, cut), path: key.slice(cut + 1) }
        })
        setBusy('style-batch')
        setStyleError('')
        try {
          const payload = await request('/style/batch', { kind, items, value }, { timeoutMs: 120000 })
          const picked = new Set(styleBatchKeys)
          setStyleRows((previous) =>
            (previous ?? []).map((item) => {
              const key = `${item.libraryId}|${item.path}`
              if (!picked.has(key)) return item
              if (kind === 'author') {
                return { ...item, author: value, overridden: true, confidence: 'high', basis: '人工校正' }
              }
              const level = county ? '县级' : city ? '市级' : province ? '省级' : '未定'
              return {
                ...item,
                province,
                city,
                county,
                regionLevel: level,
                regionBasis: province ? '人工校正' : '',
                overridden: Boolean(province) || Boolean(item.overridden),
              }
            }),
          )
          setStyleNotice(
            `已把 ${payload.updated} 篇的${kind === 'author' ? '作者' : '地域'}设为 ${
              kind === 'author' ? value : parts.filter(Boolean).join('/')
            }（写入 .dsh-kb/style/author-overrides.json，重扫不会丢）。`,
          )
          setStyleBatchKeys([])
          setStyleBatchValue('')
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [styleBatchKind, styleBatchKeys, styleBatchValue])

      const clearBatch = useCallback(async () => {
        if (styleBatchKeys.length === 0 || !styleBatchKind) return
        const kind = styleBatchKind
        const label = kind === 'author' ? '作者' : '地域'
        if (!window.confirm(`清除这 ${styleBatchKeys.length} 篇的人工${label}校正，回到自动判定？`)) return
        const items = styleBatchKeys.map((key) => {
          const cut = key.indexOf('|')
          return { libraryId: key.slice(0, cut), path: key.slice(cut + 1) }
        })
        setBusy('style-batch')
        setStyleError('')
        try {
          const payload = await request('/style/batch', { kind, items, value: '' }, { timeoutMs: 120000 })
          const picked = new Set(styleBatchKeys)
          setStyleRows((previous) =>
            (previous ?? []).map((item) => {
              if (!picked.has(`${item.libraryId}|${item.path}`)) return item
              if (kind === 'author') return { ...item, author: '', overridden: false, basis: '' }
              return { ...item, province: '', city: '', county: '', regionLevel: '未定', regionBasis: '' }
            }),
          )
          setStyleNotice(`已清除 ${payload.updated} 篇的人工${label}校正（重扫后按自动判定）。`)
          setStyleBatchKeys([])
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [styleBatchKeys, styleBatchKind])

      /** Remember the running job so a page refresh can pick the progress back up. */
      const JOBS_KEY = 'lkb.styleJob'

      const readStoredJob = () => {
        try {
          return window.localStorage?.getItem(JOBS_KEY) || ''
        } catch {
          return ''
        }
      }

      const storeJob = (id) => {
        try {
          if (id) window.localStorage?.setItem(JOBS_KEY, id)
          else window.localStorage?.removeItem(JOBS_KEY)
        } catch {
          // A browser without storage just loses the resume hint.
        }
      }

      /**
       * Poll one distillation job until it finishes. There is deliberately no
       * total time limit — a full-library run legitimately takes a long time —
       * only a "no progress at all" watchdog, so a stuck model call is reported
       * instead of the page silently spinning forever.
       */
      const watchJob = useCallback(async (jobId) => {
        if (!jobId) return
        styleJobRef.current = jobId
        storeJob(jobId)
        setBusy('style-distill')
        setStyleError('')
        setStyleJob({ status: 'running', phase: '读取进度', done: 0, total: 0 })
        const STALL_MS = 20 * 60 * 1000
        let lastSignature = ''
        let lastChange = Date.now()
        try {
          for (;;) {
            await new Promise((resolve) => setTimeout(resolve, 2000))
            const payload = await request('/style/job', { id: jobId })
            const job = payload.job
            if (!job) throw new Error('这个蒸馏任务已经不存在了（宿主可能重启过）。请重新点「蒸馏」。')
            setStyleJob(job)
            const signature = `${job.status}|${job.phase}|${job.done}/${job.total}`
            if (signature !== lastSignature) {
              lastSignature = signature
              lastChange = Date.now()
            }
            if (job.status !== 'running') break
            if (Date.now() - lastChange > STALL_MS) {
              throw new Error(
                `蒸馏 ${Math.round(STALL_MS / 60000)} 分钟没有任何进展，可能模型接口卡住了。可以点「取消」后重试，或缩小语料范围（少勾一些目录/作者/地域）再跑。`,
              )
            }
          }
          const payload = await request('/style/job', { id: jobId })
          if (payload.job.status === 'failed') throw new Error(payload.job.error)
          if (payload.job.status === 'cancelled') {
            setStyleNotice('蒸馏已取消。')
            storeJob('')
            return
          }
          setStyleResult(payload.job.result)
          setStyleEditing(payload.job.result?.markdown ?? '')
          setStyleNaming(false)
          setStyleSaveName('')
          setStyleNotice(
            `蒸馏完成：${payload.job.result?.corpus?.docs ?? 0} 篇样本 · ${payload.job.result?.corpus?.batches ?? 0} 批 · ${Math.round((payload.job.result?.durationMs ?? 0) / 1000)} 秒。确认内容没问题后点「保存基因」，先起个名字再存。`,
          )
          storeJob('')
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
          styleJobRef.current = ''
        }
      }, [])

      // A full-library distillation can outlive the page. On first opening the
      // tab, reattach to whatever job was still running when we were reloaded.
      useEffect(() => {
        if (styleResumeRef.current || tab !== 'style') return
        styleResumeRef.current = true
        const stored = readStoredJob()
        if (!stored) return
        void (async () => {
          try {
            const payload = await request('/style/job', { id: stored })
            if (payload.job && payload.job.status === 'running') await watchJob(stored)
            else storeJob('')
          } catch {
            storeJob('')
          }
        })()
      }, [tab, watchJob])

      const scanAuthors = useCallback(async (force) => {
        setBusy('style-authors')
        setStyleError('')
        try {
          const payload = await request('/style/index', { force: Boolean(force), rows: true }, { timeoutMs: 900000 })
          setStyleAuthorIndex(payload.authors ?? [])
          setStyleRegionTree(payload.regions ?? [])
          setStyleRows(payload.documents ?? null)
          setStyleScannedAt(payload.builtAt ?? '')
          setStyleNotice(
            `扫描完成：${payload.total} 篇里识别出 ${payload.authors?.length ?? 0} 位署名，未识别 ${payload.unassigned} 篇；地域归类 ${payload.regions?.length ?? 0} 个省级节点。`,
          )
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [])

      const setFileAuthor = useCallback(async (row, author) => {
        setStyleError('')
        try {
          await request('/style/author', {
            libraryId: row.libraryId,
            path: row.path,
            author: author ?? '',
          })
          setStyleRows((previous) =>
            (previous ?? []).map((item) =>
              item.libraryId === row.libraryId && item.path === row.path
                ? { ...item, author: author ?? '', overridden: Boolean(author), confidence: author ? 'high' : 'none', basis: author ? '人工校正' : '' }
                : item,
            ),
          )
          setStyleNotice(
            author
              ? `已把「${row.path.split('/').pop()}」的作者设为 ${author}（写入 .dsh-kb/style/author-overrides.json，重扫不会丢）。`
              : `已清除「${row.path.split('/').pop()}」的人工校正。`,
          )
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        }
      }, [])

      const setFileRegion = useCallback(async (row, region) => {
        setStyleError('')
        const parts = String(region ?? '')
          .split('/')
          .map((part) => part.trim())
          .filter(Boolean)
        const [province = '', city = '', county = ''] = parts
        if ((city && !province) || (county && !city)) {
          setStyleError('地域要按「省 / 设区市 / 县（市、区）」顺序逐级填写，例如 福建省/宁德市/福安市。')
          return
        }
        try {
          await request('/style/region', {
            libraryId: row.libraryId,
            path: row.path,
            province,
            city,
            county,
          })
          const level = county ? '县级' : city ? '市级' : province ? '省级' : '未定'
          setStyleRows((previous) =>
            (previous ?? []).map((item) =>
              item.libraryId === row.libraryId && item.path === row.path
                ? {
                    ...item,
                    province,
                    city,
                    county,
                    regionLevel: level,
                    regionBasis: province ? '人工校正' : '',
                    overridden: Boolean(province) || Boolean(item.overridden),
                  }
                : item,
            ),
          )
          setStyleNotice(
            province
              ? `已把「${row.path.split('/').pop()}」的地域设为 ${parts.join('/')}（写入 .dsh-kb/style/author-overrides.json，重扫不会丢）。`
              : `已清除「${row.path.split('/').pop()}」的地域校正，下次重扫按自动判定。`,
          )
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        }
      }, [])

      const commitStyleEdit = useCallback(
        async (row) => {
          const value = styleEditValue.trim()
          const kind = styleEditKind
          endStyleEdit()
          if (kind === 'region') await setFileRegion(row, value)
          else await setFileAuthor(row, value)
        },
        [styleEditValue, styleEditKind, setFileRegion, setFileAuthor],
      )

      const runDistill = useCallback(async () => {
        if (!styleModel.provider || !styleModel.model) {
          setStyleError('请先选择蒸馏用的模型。')
          return
        }
        if (styleScope === 'directories' && styleDirs.length === 0) {
          setStyleError('「按目录」至少勾选一个目录。')
          return
        }
        if (styleScope === 'files' && styleFiles.length === 0) {
          setStyleError('「按文件」至少勾选一个文件。')
          return
        }
        if (styleScope === 'authors' && styleAuthors.length === 0) {
          setStyleError('「按作者」至少选一位作者（先点「扫描作者」）。')
          return
        }
        if (styleScope === 'regions' && styleRegions.length === 0) {
          setStyleError('「按地域」至少勾选一个地域（先点「扫描地域」）。')
          return
        }
        setBusy('style-distill')
        setStyleError('')
        setStyleNotice('')
        setStyleResult(null)
        setStyleJob({ status: 'running', phase: '排队', done: 0, total: 0 })
        try {
          const started = await request(
            '/style/distill',
            {
              mode: styleScope,
              directories: styleScope === 'directories' ? styleDirs : [],
              authors: styleScope === 'authors' ? styleAuthors : [],
              regions: styleScope === 'regions' ? styleRegions : [],
              paths: styleScope === 'files' ? styleFiles : [],
              provider: styleModel.provider,
              model: styleModel.model,
            },
            { timeoutMs: 60000 },
          )
          setBusy('')
          await watchJob(started.jobId)
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
          setBusy('')
        }
      }, [styleModel, styleScope, styleDirs, styleAuthors, styleFiles, styleRegions, watchJob])

      /** Guess a short, readable label from the corpus the user just distilled. */
      const suggestStyleName = useCallback(() => {
        const corpus = styleResult?.corpus ?? {}
        const pick = (value) => String(value ?? '').split(/[\\/]/).filter(Boolean).slice(-1)[0] ?? ''
        const authors = corpus.authors ?? []
        const directories = corpus.directories ?? []
        const regions = corpus.regions ?? []
        const paths = corpus.paths ?? []
        let base = ''
        if (authors.length === 1) base = authors[0]
        else if (directories.length === 1) base = pick(directories[0])
        else if (regions.length === 1) base = String(regions[0]).split('/').filter(Boolean).slice(-1)[0] ?? ''
        else if (paths.length === 1) base = pick(paths[0]).replace(/\.[^.]+$/, '')
        if (!base) base = corpus.docs ? `全库 ${corpus.docs} 篇` : '文风基因'
        const now = new Date()
        const stamp = `${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
        return `${base} · ${stamp}`.slice(0, 60)
      }, [styleResult])

      const openStyleNaming = useCallback(() => {
        if (styleEditing.trim() === '') {
          setStyleError('内容为空，无法保存。')
          return
        }
        setStyleError('')
        setStyleSaveName(suggestStyleName())
        setStyleNaming(true)
      }, [suggestStyleName, styleEditing])

      const cancelStyleNaming = useCallback(() => {
        setStyleNaming(false)
        setStyleSaveName('')
      }, [])

      const saveStyleGenome = useCallback(async () => {
        if (styleEditing.trim() === '') {
          setStyleError('内容为空，无法保存。')
          return
        }
        const title = styleSaveName.trim() || suggestStyleName()
        setBusy('style-save')
        setStyleError('')
        try {
          const payload = await request('/style/save', {
            markdown: styleEditing,
            structured: styleResult?.structured ?? {},
            oneLine: styleResult?.oneLine ?? '',
            title,
            corpus: styleResult?.corpus ?? {},
            model: styleResult?.model ?? styleModel,
          })
          setStyleGenomes((previous) => [payload.genome, ...(previous ?? []).filter((item) => item.id !== payload.genome.id)])
          setStyleNaming(false)
          setStyleSaveName('')
          setStyleNotice(`已保存：${payload.genome.title}（${payload.genome.id}）。要应用到写作，点下面这份基因的「运用基因」。`)
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [styleEditing, styleResult, styleModel, styleSaveName, suggestStyleName])

      const applyStyleGenome = useCallback(async (genomeIds) => {
        const ids = Array.isArray(genomeIds) ? genomeIds : [genomeIds]
        if (ids.length === 0) return
        setBusy('style-apply')
        setStyleError('')
        try {
          const payload = await request('/style/apply', { ids, skillName: draft?.style?.skillName })
          setStyleNotice(`${payload.note ?? ''}\n${payload.file}`.trim())
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [draft])

      const deleteStyleGenome = useCallback(async (genome) => {
        if (!window.confirm(`删除文风基因「${genome.title}」？磁盘上的文件会一起删掉。`)) return
        setBusy(`style-delete:${genome.id}`)
        setStyleError('')
        try {
          await request('/style/delete', { id: genome.id })
          setStyleGenomes((previous) => (previous ?? []).filter((item) => item.id !== genome.id))
          setStyleSelected((previous) => previous.filter((id) => id !== genome.id))
          setStyleNotice('已删除。')
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [])

      const repairStyleGenome = useCallback(async (genome) => {
        setBusy(`style-repair:${genome.id}`)
        setStyleError('')
        try {
          const payload = await request('/style/repair', { id: genome.id })
          setStyleGenomes((previous) => (previous ?? []).map((item) => (
            item.id === genome.id ? { ...item, chars: payload.chars, truncated: false } : item
          )))
          setStyleNotice(`已按结构化字段重建「${payload.title ?? genome.title}」的正文，共 ${payload.chars} 字。重新点「运用基因」才会更新技能文件。`)
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [])

      const openStyleEditor = useCallback(async (genome) => {
        setBusy(`style-open:${genome.id}`)
        setStyleError('')
        try {
          const payload = await request('/style/genome', { id: genome.id })
          setStyleBodyEditId(genome.id)
          setStyleBodyEditValue(payload.genome?.markdown ?? '')
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [])

      const cancelStyleEditor = useCallback(() => {
        setStyleBodyEditId('')
        setStyleBodyEditValue('')
      }, [])

      const saveStyleEdit = useCallback(async () => {
        if (!styleBodyEditId) return
        if (styleBodyEditValue.trim() === '') {
          setStyleError('正文不能为空；不想保留这份基因请用「删除」。')
          return
        }
        setBusy('style-update')
        setStyleError('')
        try {
          const payload = await request('/style/update', { id: styleBodyEditId, markdown: styleBodyEditValue })
          setStyleGenomes((previous) => (previous ?? []).map((item) => (
            item.id === payload.id
              ? { ...item, chars: payload.chars, truncated: Boolean(payload.truncated), editedAt: payload.editedAt }
              : item
          )))
          setStyleNotice(payload.truncated
            ? `已保存「${payload.title}」（${payload.chars} 字），但结尾看起来还不完整：可以继续改，或点「用结构化字段重建」。`
            : `已保存「${payload.title}」（${payload.chars} 字）。重新点「运用基因」才会更新技能文件。`)
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [styleBodyEditId, styleBodyEditValue])

      const rebuildStyleEdit = useCallback(async () => {
        if (!styleBodyEditId) return
        setBusy(`style-rebuild:${styleBodyEditId}`)
        setStyleError('')
        try {
          const payload = await request('/style/repair', { id: styleBodyEditId })
          setStyleBodyEditValue(payload.markdown ?? '')
          setStyleGenomes((previous) => (previous ?? []).map((item) => (
            item.id === styleBodyEditId ? { ...item, chars: payload.chars, truncated: false } : item
          )))
          setStyleNotice(`已用结构化字段重建正文（${payload.chars} 字）。想保留就直接点「保存修改」，想撤掉就点「取消」——磁盘上已经是重建后的版本。`)
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [styleBodyEditId])

      const loadRenames = useCallback(async () => {
        try {
          const payload = await request('/style/renames', {})
          setStyleRenameBatches(payload.renames ?? [])
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        }
      }, [])

      useEffect(() => {
        if (tab === 'style' && styleScope === 'authors' && styleRenameBatches === null) void loadRenames()
      }, [tab, styleScope, styleRenameBatches, loadRenames])

      /** 先预览：只读，不改任何文件。 */
      const previewRename = useCallback(async () => {        setBusy('style-rename-preview')
        setStyleError('')
        setStyleRenameResult(null)
        try {
          const payload = await request(
            '/style/rename-files',
            { dryRun: true, minConfidence: styleRenameConfidence },
            { timeoutMs: 180000 },
          )
          setStyleRenamePlan(payload)
          setStyleNotice(
            `预览：${payload.stats?.rename ?? 0} 个文件会改名，${payload.stats?.skip ?? 0} 个跳过（涉及 ${payload.stats?.authors ?? 0} 位作者）。确认清单没问题，再点「执行改名」。`,
          )
        } catch (failure) {
          setStyleRenamePlan(null)
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [styleRenameConfidence])

      const applyRename = useCallback(async () => {
        const count = styleRenamePlan?.stats?.rename ?? 0
        if (count === 0) return
        const ok = window.confirm(
          `给 ${count} 个文件改名，在原文件名后加 _作者名？\n\n文件名会真的改掉（文档内容不动），随后自动重建受影响的库索引；改错了可以在「改名记录」里一键撤销。`,
        )
        if (!ok) return
        setBusy('style-rename-apply')
        setStyleError('')
        try {
          const payload = await request(
            '/style/rename-files',
            { dryRun: false, minConfidence: styleRenameConfidence },
            { timeoutMs: 900000 },
          )
          setStyleRenameResult(payload)
          setStyleRenamePlan(null)
          setStyleNotice(
            `已改名 ${payload.renamed ?? 0} 个，失败 ${payload.failed ?? 0} 个；索引重建：${
              (payload.rebuilt ?? []).map((item) => (item.error ? `${item.libraryId} 失败（${item.error}）` : `${item.libraryId} ${item.files} 篇 / ${item.ms}ms`)).join('、') || '无需重建'
            }。要还原就点下面「撤销」。`,
          )
          void loadRenames()
          void scanAuthors(false)
          void loadDocs()
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [styleRenamePlan, styleRenameConfidence, loadRenames, scanAuthors, loadDocs])

      const undoRename = useCallback(async (batch) => {
        const id = batch?.id ?? ''
        if (!id) return
        const ok = window.confirm(`撤销改名记录 ${id}？这会把这批文件改回原名（${batch.renamed ?? '?'} 个）。`)
        if (!ok) return
        setBusy(`style-rename-undo:${id}`)
        setStyleError('')
        try {
          const payload = await request('/style/rename-undo', { id }, { timeoutMs: 900000 })
          setStyleNotice(`已撤销 ${payload.undone ?? 0} 个文件，失败 ${payload.failed ?? 0} 个。`)
          setStyleRenameResult(null)
          void loadRenames()
          void scanAuthors(false)
          void loadDocs()
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [loadRenames, scanAuthors, loadDocs])

      const toggleStyleSelected = useCallback((genomeId) => {
        setStyleSelected((previous) => (
          previous.includes(genomeId)
            ? previous.filter((id) => id !== genomeId)
            : [...previous, genomeId]
        ))
      }, [])

      const startRenameGenome = useCallback((genome) => {
        setStyleRenameId(genome.id)
        setStyleRenameValue(genome.title || '')
        setStyleError('')
      }, [])

      const cancelRenameGenome = useCallback(() => {
        setStyleRenameId('')
        setStyleRenameValue('')
      }, [])

      const commitRenameGenome = useCallback(async () => {
        const next = styleRenameValue.trim()
        if (next === '') {
          setStyleError('新标签不能为空。')
          return
        }
        setBusy('style-rename')
        setStyleError('')
        try {
          const payload = await request('/style/rename', { id: styleRenameId, title: next })
          setStyleGenomes((previous) => (previous ?? []).map((item) => (
            item.id === payload.id ? { ...item, title: payload.title } : item
          )))
          setStyleNotice(`标签已改成「${payload.title}」。`)
          setStyleRenameId('')
          setStyleRenameValue('')
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [styleRenameId, styleRenameValue])

      const openPacking = useCallback(() => {
        if (styleSelected.length === 0) return
        setStylePacking(true)
        setStyleError('')
        setStyleNotice('')
      }, [styleSelected])

      const pickPackDir = useCallback(async () => {
        setBusy('style-pick')
        setStyleError('')
        try {
          const payload = await request('/style/pick-dir', {})
          if (payload?.ok && payload.path) {
            setStylePackDir(payload.path)
            setStyleNotice(`已选好存放目录：${payload.path}`)
          } else {
            // Browse-only or missing picker: typing the path is the fallback.
            setStyleError(payload?.error ?? '没有拿到目录，直接填绝对路径就行。')
          }
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [])

      const packageStyleGenomes = useCallback(async () => {
        if (styleSelected.length === 0) return
        setBusy('style-package')
        setStyleError('')
        try {
          const payload = await request('/style/package', {
            ids: styleSelected,
            skillName: draft?.style?.skillName,
            outDir: stylePackDir.trim(),
          }, { timeoutMs: 120000 })
          setStyleNotice([
            payload.note ?? '已封装成技能包。',
            `文件：${payload.file}`,
            `包含：${(payload.entries ?? []).join('、')}`,
          ].join('\n'))
          setStylePacking(false)
        } catch (failure) {
          setStyleError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [styleSelected, stylePackDir, draft])

      const openDoc = useCallback(async (relativePath, startLine = 1, libraryId) => {
        const seq = (readSeqRef.current += 1)
        setTab('docs')
        setBusy('read')
        setError('')
        setReadError('')
        try {
          const payload = await request('/read', {
            path: relativePath,
            offset: Math.max(1, Number(startLine) - 2),
            limit: 400,
            library: libraryId,
          })
          if (seq !== readSeqRef.current) return
          setDoc(payload)
        } catch (failure) {
          if (seq !== readSeqRef.current) return
          setReadError(`打不开 ${relativePath}：${String(failure?.message ?? failure)}`)
          setDoc(null)
        } finally {
          if (seq === readSeqRef.current) setBusy('')
        }
      }, [])

      const loadMore = useCallback(async () => {
        if (!doc?.truncated) return
        setBusy('read')
        try {
          const offset = doc.offset + doc.text.split('\n').length
          const payload = await request('/read', { path: doc.path, offset, limit: 600, library: doc.library?.id })
          setDoc({ ...payload, offset: doc.offset, text: `${doc.text}\n${payload.text}` })
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        } finally {
          setBusy('')
        }
      }, [doc])

      const runIndex = useCallback(
        async (action) => {
          setBusy(action)
          setError('')
          setNotice(null)
          try {
            // Probes test what is typed in the form (unsaved included), so a
            // wrong endpoint is caught before saving and reloading.
            const probing = action === 'probe' || action === 'probe-rerank' || action === 'probe-ocr'
            const base = { action, library: scope === 'all' ? undefined : scope }
            const payload = await request(
              '/index',
              probing && draft
                ? { ...base, config: configPayload(), keys: { embedding: keys.embedding, rerank: keys.rerank, ocr: keys.ocr } }
                : base,
              { timeoutMs: action === 'rebuild' ? 900000 : 180000 },
            )
            if (action === 'rebuild') {
              const perLibrary = Array.isArray(payload.libraries) ? payload.libraries : null
              const unsupported = payload.unsupported ?? []
              const skipped = payload.skipped ?? []
              const failures = payload.errors ?? []
              const details = []
              if (payload.embeddingError) details.push(`向量化失败：${payload.embeddingError}`)
              if (unsupported.length > 0) {
                details.push(`未支持的格式：${unsupported.map((row) => `${row.extension}×${row.count}`).join('、')}`)
              }
              if (skipped.length > 0) details.push(`跳过 ${skipped.length} 个文件`)
              if (failures.length > 0) {
                details.push(`解析失败 ${failures.length} 个：${String(failures[0]?.reason ?? failures[0]?.error ?? '').slice(0, 120)}`)
              }
              for (const item of perLibrary ?? []) {
                details.push(`「${item.name}」${item.fileCount ?? 0} 个文件 / ${item.chunkCount ?? 0} 个片段`)
                if (item.embeddingError) details.push(`「${item.name}」向量化失败：${item.embeddingError}`)
              }
              const warn =
                Boolean(payload.embeddingError) ||
                failures.length > 0 ||
                (perLibrary ?? []).some((item) => item.embeddingError)
              setNotice({
                kind: warn ? 'err' : 'ok',
                text: [
                  `索引完成：${payload.fileCount ?? 0} 个文件 / ${payload.chunkCount ?? 0} 个片段，用时 ${((payload.durationMs ?? 0) / 1000).toFixed(1)} 秒，模式 ${payload.mode === 'semantic' ? '向量' : '关键词'}。`,
                  ...details,
                ].join('\n'),
              })
              await refresh(true)
            } else if (action === 'probe') {
              setNotice({
                kind: 'ok',
                text: [
                  `embedding 可用：${payload.provider} / ${payload.model}，维度 ${payload.dim}，耗时 ${payload.ms} ms。`,
                  `索引里已有 ${payload.indexed} 个片段（维度 ${payload.indexedDim}）。${payload.tested === 'form' ? '（用的是表单里当前的地址与密钥）' : '（用的是已保存的配置）'}`,
                ].join('\n'),
              })
            } else if (action === 'probe-rerank') {
              setNotice({
                kind: 'ok',
                text: [
                  `重排可用：${payload.model}，耗时 ${payload.ms} ms，返回 ${payload.rows?.length ?? 0} 条分数（前 3 名 ${(payload.rows ?? []).map((row) => row.score).join(' / ')}）。`,
                  payload.tested === 'form' ? '用的是表单里当前的地址与密钥。' : '用的是已保存的配置。',
                ].join('\n'),
              })
            } else if (action === 'probe-ocr') {
              setNotice({
                kind: 'ok',
                text: [
                  `OCR 可用：${payload.model}，渲染并识别了 1 页（取样文件 ${payload.sample}），耗时 ${(payload.ms / 1000).toFixed(1)} 秒，识别出 ${payload.chars} 个字。`,
                  payload.preview ? `识别样例：${payload.preview}` : '',
                  payload.tested === 'form' ? '用的是表单里当前的地址、模型与密钥。' : '用的是已保存的配置。',
                ]
                  .filter(Boolean)
                  .join('\n'),
              })
            }
          } catch (failure) {
            setNotice({ kind: 'err', text: String(failure?.message ?? failure) })
          } finally {
            setBusy('')
          }
        },
        [draft, keys, refresh, scope, configPayload],
      )

      const saveSettings = useCallback(async () => {
        if (!draft) return
        setBusy('save')
        setError('')
        setNotice(null)
        try {
          const keysPayload = {}
          if (keys.embedding !== '') keysPayload.embedding = keys.embedding
          if (keys.rerank !== '') keysPayload.rerank = keys.rerank
          if (keys.ocr !== '') keysPayload.ocr = keys.ocr
          const payload = await request('/settings', {
            config: configPayload(),
            keys: keysPayload,
          })
          setKeys({ embedding: '', rerank: '', ocr: '' })
          setNotice({ kind: 'info', text: payload.note ?? '设置已提交。' })
          setRestarting(true)
        } catch (failure) {
          setError(String(failure?.message ?? failure))
          setBusy('')
        }
      }, [draft, keys, configPayload])

      /** Add / rename / remove a folder, then let the reload bring the list back. */
      const commitLibraries = useCallback(
        async (nextLibraries) => {
          if (!draft) return
          setBusy('save')
          setError('')
          setNotice(null)
          try {
            const payload = await request('/settings', {
              config: { ...configPayload(), libraries: nextLibraries },
            })
            setNotice({ kind: 'info', text: payload.note ?? '已提交，插件正在重启。' })
            setRestarting(true)
          } catch (failure) {
            setError(String(failure?.message ?? failure))
            setBusy('')
          }
        },
        [draft, configPayload],
      )

      const addLibrary = useCallback(async () => {
        const root = newLibrary.root.trim()
        if (root === '') {
          setError('请填写文件夹的绝对路径。')
          return
        }
        const name = newLibrary.name.trim() || root.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || root
        const next = [...(draft?.libraries ?? []), { name, root }]
        setNewLibrary({ name: '', root: '' })
        await commitLibraries(next)
      }, [newLibrary, draft, commitLibraries])

      const removeLibrary = useCallback(
        async (library) => {
          const confirmed =
            typeof window === 'undefined' || typeof window.confirm !== 'function'
              ? true
              : window.confirm(`从列表里移除「${library.name}」？\n\n只会取消挂载，不会删除磁盘上的文件和 .dsh-kb 索引。`)
          if (!confirmed) return
          const next = (draft?.libraries ?? []).filter((item) => item.root !== library.root)
          if (next.length === 0) {
            setError('至少要保留一个知识库文件夹。')
            return
          }
          await commitLibraries(next)
        },
        [draft, commitLibraries],
      )

      const pickFolder = useCallback(async () => {
        const workspace = uiCtx?.get?.('uiWorkspace')
        if (!workspace || typeof workspace.pickDirectory !== 'function') {
          setError('当前宿主没有目录选择器：直接输入文件夹的绝对路径即可。')
          return
        }
        try {
          const picked = await workspace.pickDirectory()
          if (typeof picked === 'string' && picked !== '') {
            setNewLibrary((current) => ({
              name: current.name || picked.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || '',
              root: picked,
            }))
          }
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        }
      }, [])

      const clearKey = useCallback(
        async (slot) => {
          const label = slot === 'embedding' ? 'embedding' : slot === 'ocr' ? 'OCR' : '重排'
          const confirmed =
            typeof window === 'undefined' || typeof window.confirm !== 'function'
              ? true
              : window.confirm(`删除已保存的${label}密钥？插件会重启一次，检索会短暂不可用。`)
          if (!confirmed) return
          setBusy('save')
          setError('')
          try {
            await request('/settings', { keys: { [slot]: '' } })
            setNotice({ kind: 'info', text: `已删除保存的${label}密钥，插件正在重新加载。` })
            setRestarting(true)
          } catch (failure) {
            setError(String(failure?.message ?? failure))
            setBusy('')
          }
        },
        [],
      )

      const updateDraft = useCallback((path, value) => {
        setDraft((current) => {
          if (!current) return current
          const next = {
            ...current,
            embedding: { ...current.embedding },
            rerank: { ...current.rerank },
            ocr: { ...(current.ocr ?? {}) },
          }
          const parts = path.split('.')
          if (parts.length === 1) next[parts[0]] = value
          else next[parts[0]][parts[1]] = value
          return next
        })
      }, [])

      const statusChips = []
      if (status) {
        statusChips.push(h(Chip, { key: 'files', tone: 'ok' }, `${status.files ?? 0} 个文件`))
        statusChips.push(h(Chip, { key: 'chunks' }, `${status.chunks ?? 0} 个片段`))
        statusChips.push(
          h(Chip, { key: 'mode', tone: status.mode === 'semantic' ? 'ok' : 'warn' }, status.mode === 'semantic' ? '向量检索' : '关键词检索'),
        )
        if (status.rerank?.enabled) statusChips.push(h(Chip, { key: 'rerank', tone: 'ok' }, `重排 ${status.rerank.model}`))
        if (status.stale) statusChips.push(h(Chip, { key: 'stale', tone: 'warn' }, `索引过期：${status.staleReason || '有文件变化'}`))
        if (status.embeddingError) statusChips.push(h(Chip, { key: 'emb', tone: 'err' }, '向量化失败'))
        if (!status.indexed) statusChips.push(h(Chip, { key: 'none', tone: 'warn' }, '尚未建立索引'))
      }

      const header = h(
        'div',
        { className: 'lkb-head' },
        h(
          'div',
          { className: 'lkb-head-main' },
          h(
            'div',
            { className: 'lkb-head-title' },
            scopedLibrary ? scopedLibrary.name : libraries.length > 1 ? '本地知识库' : config?.name || '本地知识库',
          ),
          h(
            'div',
            { className: 'lkb-head-path' },
            scopedLibrary
              ? scopedLibrary.root
              : libraries.length > 1
                ? `全部 ${libraries.length} 个库：${libraries.map((library) => library.name).join(' · ')}`
                : config?.root || '未设置知识库目录',
          ),
          h('div', { className: 'lkb-chips' }, statusChips),
        ),
        h(
          'div',
          { className: 'lkb-head-actions' },
          h(
            'button',
            {
              className: 'lkb-btn',
              disabled: libraries.length === 0 || Boolean(busy),
              title: scope === 'all' ? '重建所有库的索引' : `只重建「${scopedLibrary?.name ?? ''}」的索引`,
              onClick: () => runIndex('rebuild'),
            },
            busy === 'rebuild' ? '重建中…' : scope === 'all' && libraries.length > 1 ? '重建全部库' : '重建索引',
          ),
          h(
            'button',
            { className: 'lkb-btn ghost', disabled: Boolean(busy), onClick: () => refresh() },
            '刷新',
          ),
        ),
      )

      const scopeChip = (id, label, count) =>
        h(
          'button',
          {
            key: id,
            type: 'button',
            className: `lkb-chip-btn${scope === id ? ' on' : ''}`,
            title: label,
            onClick: () => setScope(id),
          },
          label,
          count === undefined ? null : h('span', { className: 'lkb-chip-count' }, String(count)),
        )

      const sidebar = h(
        'div',
        { className: 'lkb-side' },
        h(
          'div',
          { className: 'lkb-side-head' },
          h('div', { className: 'lkb-title' }, '知识库'),
          h(
            'div',
            { className: 'lkb-sub' },
            libraries.length > 1
              ? `${libraries.length} 个库，默认一起检索`
              : scopedLibrary?.root || docs?.root || config?.root || '未设置目录',
          ),
        ),
        h(
          'div',
          { className: 'lkb-libs' },
          scopeChip('all', '全部库'),
          ...libraries.map((library) => {
            const count = files.filter((file) => file.library?.id === library.id).length
            return scopeChip(library.id, library.name, files.length > 0 ? count : undefined)
          }),
          h(
            'button',
            { type: 'button', className: 'lkb-chip-btn add', title: '添加本地文件夹', onClick: () => setTab('settings') },
            '＋ 添加库',
          ),
        ),
        h(
          'div',
          { className: 'lkb-side-tools' },
          h('input', {
            className: 'lkb-input',
            style: { flex: '1 1 100%' },
            placeholder: scope === 'all' ? '筛选文档…' : `在「${scopedLibrary?.name ?? ''}」里筛选…`,
            value: filter,
            onChange: (event) => setFilter(event.target.value),
          }),
        ),
        h(
          'div',
          { className: 'lkb-list' },
          visibleFiles.length === 0
            ? h(
                'div',
                { className: 'lkb-empty' },
                docsError
                  ? `读取目录失败：${docsError}`
                  : docs === null
                    ? '加载中…'
                    : libraries.length === 0
                      ? '还没有添加知识库文件夹：点上面的「＋ 添加库」'
                      : '没有文档',
              )
            : visibleFiles.map((file) =>
                h(
                  'button',
                  {
                    key: `${file.library?.id ?? ''}:${file.path}`,
                    type: 'button',
                    className: `lkb-item${doc?.path === file.path ? ' active' : ''}`,
                    title: file.library ? `${file.library.name} · ${file.path}` : file.path,
                    onClick: () => openDoc(file.path, 1, file.library?.id),
                  },
                  h(
                    'span',
                    { style: { flex: 1, minWidth: 0 } },
                    h('span', { className: 'lkb-item-name', style: { display: 'block' } }, baseName(file.path)),
                    h(
                      'span',
                      { style: { display: 'block', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } },
                      [libraries.length > 1 ? file.library?.name : '', dirName(file.path)].filter(Boolean).join(' · ') ||
                        fmtSize(file.size),
                    ),
                  ),
                  h('span', { className: 'lkb-item-meta' }, String(file.chunks)),
                ),
              ),
        ),
      )

      const searchBody = h(
        'div',
        null,
        h(
          'div',
          { className: 'lkb-row', style: { marginBottom: '10px' } },
          h('input', {
            className: 'lkb-input wide',
            placeholder: '输入问题或关键词，回车检索…',
            value: query,
            onChange: (event) => setQuery(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && !busy) runSearch()
            },
          }),
          h(
            'button',
            { className: 'lkb-btn primary', disabled: Boolean(busy) || query.trim() === '', onClick: runSearch },
            busy === 'search' ? '检索中…' : '检索',
          ),
        ),
        h(
          'div',
          { className: 'lkb-row', style: { marginBottom: '14px' } },
          h(
            'label',
            { className: 'lkb-row', style: { gap: '4px', fontSize: '12px', color: 'var(--dsw-alias-label-secondary)' } },
            h('input', {
              type: 'checkbox',
              checked: rerankOn && Boolean(status?.rerank?.enabled),
              disabled: !status?.rerank?.enabled,
              onChange: (event) => setRerankOn(event.target.checked),
            }),
            status?.rerank?.enabled ? '使用重排模型' : '重排未启用（到「设置」配置）',
          ),
          config ? h('span', { className: 'lkb-kicker' }, `topK ${config.topK} · minScore ${config.minScore}`) : null,
        ),
        notice ? h(Notice, { kind: notice.kind }, notice.text) : null,
        state?.configured === false
          ? h(
              'div',
              { className: 'lkb-notice info' },
              '还没有添加知识库文件夹。',
              h('button', { className: 'lkb-link', type: 'button', onClick: () => setTab('settings') }, '去「设置」添加一个本地文件夹'),
              ' → 保存 → 回到这里点「重建索引」。',
            )
          : null,
        results === null
          ? h(
              'div',
              { className: 'lkb-empty' },
              status?.indexed ? '输入关键词开始检索。' : '还没有索引：点右上角「重建索引」建立。',
            )
          : h(
              'div',
              null,
              h(
                'div',
                { className: 'lkb-kicker', style: { marginBottom: '8px' } },
                `${results.results?.length ?? 0} 条结果 · ${MODE_TEXT[results.mode] ?? results.mode}${results.rerankModel ? ` · 重排 ${results.rerankModel}` : ''}`,
              ),
              results.note ? h(Notice, { kind: 'info' }, results.note) : null,
              (results.results ?? []).length === 0
                ? h('div', { className: 'lkb-empty' }, '没有命中：换个关键词，或确认索引是最新的。')
                : (results.results ?? []).map((item, index) =>
                    h(
                      'div',
                      { className: 'lkb-card', key: `${item.path}-${item.startLine}-${index}` },
                      h(
                        'div',
                        { className: 'lkb-card-head' },
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'lkb-card-path',
                            onClick: () => openDoc(item.path, item.startLine, item.library?.id),
                          },
                          `${index + 1}. ${baseName(item.path)}`,
                          h('span', { style: { fontWeight: 400, color: 'var(--dsw-alias-label-secondary)' } }, `  ·  ${item.path} #L${item.startLine}`),
                          item.library && libraries.length > 1
                            ? h('span', { className: 'lkb-tag' }, item.library.name)
                            : null,
                        ),
                        h(
                          'div',
                          { className: 'lkb-card-score' },
                          `相关度 ${item.score}${item.scoreBefore !== undefined ? `（重排前 ${item.scoreBefore}）` : ''}`,
                        ),
                      ),
                      h('div', { className: 'lkb-snippet' }, highlight(item.snippet, query)),
                    ),
                  ),
            ),
      )

      const PACKET_ORDER = ['quote', 'data', 'policy', 'case', 'other']

      // 16x16 的线性图标，颜色跟 currentColor 走，选中态由父级改色。
      const PACKET_ICONS = {
        all: ['M3 3h4.2v4.2H3z', 'M8.8 3H13v4.2H8.8z', 'M3 8.8h4.2V13H3z', 'M8.8 8.8H13V13H8.8z'],
        quote: [
          'M4.9 7.1c0-1.9 1.2-3.3 3.1-3.7l.4 1.2c-1.1.4-1.6 1.1-1.7 2h1.7V11H4.9z',
          'M10.5 7.1c0-1.9 1.2-3.3 3.1-3.7l.4 1.2c-1.1.4-1.6 1.1-1.7 2h1.7V11h-3.5z',
        ],
        data: ['M3.4 12.6V8.2', 'M8 12.6V4.4', 'M12.6 12.6V6.4'],
        policy: ['M4.4 2.6h4.9L11.6 5v8.4H4.4z', 'M9.3 2.6V5h2.3', 'M6.4 8h3.2', 'M6.4 10.4h3.2'],
        case: ['M8 13.2s3.6-3.3 3.6-6A3.6 3.6 0 0 0 4.4 7.2c0 2.7 3.6 6 3.6 6z', 'M8 8.4a1.3 1.3 0 1 0 0-2.6 1.3 1.3 0 0 0 0 2.6z'],
      }

      function packetCard(card, index) {
        const range =
          card.endLine && card.endLine !== card.startLine ? `L${card.startLine}-${card.endLine}` : `L${card.startLine}`
        return h(
          'div',
          { className: 'lkb-card', key: card.id ?? `${card.path}-${card.startLine}-${index}` },
          h(
            'div',
            { className: 'lkb-card-head' },
            h(
              'button',
              {
                type: 'button',
                className: 'lkb-card-path',
                onClick: () => openDoc(card.path, card.startLine, card.library?.id),
              },
              `${index + 1}. ${baseName(card.path)}`,
              h(
                'span',
                { style: { fontWeight: 400, color: 'var(--dsw-alias-label-secondary)' } },
                `  ·  ${card.path} ${range}`,
              ),
            ),
            h('div', { className: 'lkb-card-score' }, `分数 ${Number(card.score).toFixed(3)}`),
          ),
          h(
            'div',
            { className: 'lkb-meta-row' },
            h(
              'span',
              { className: `lkb-meta${card.year?.value ? '' : ' warn'}` },
              card.year?.value ? `${card.year.value} 年 · ${card.year.source}` : '年份未知',
            ),
            h(
              'span',
              { className: `lkb-meta${card.region?.foreign ? ' warn' : ''}` },
              card.region?.foreign
                ? `外地 · ${card.region.name || '非本地'}`
                : `${card.region?.level ?? '未标注'}${card.region?.name ? ` · ${card.region.name}` : ''}`,
            ),
            card.library && libraries.length > 1 ? h('span', { className: 'lkb-tag' }, card.library.name) : null,
            card.labels?.length > 1 ? h('span', { className: 'lkb-kicker' }, card.labels.join(' / ')) : null,
          ),
          h('div', { className: 'lkb-snippet' }, card.snippet),
        )
      }

      const packetBody = h(
        'div',
        null,
        h(
          'div',
          { className: 'lkb-row' },
          h('input', {
            className: 'lkb-input wide',
            placeholder: '主题：一句话，例如「宁德文旅融合与乡村振兴」',
            value: packetTopic,
            onChange: (event) => setPacketTopic(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter' && !busy) runPacket()
            },
          }),
          h(
            'button',
            {
              className: 'lkb-btn primary',
              disabled: Boolean(busy) || (packetTopic.trim() === '' && packetOutline.trim() === ''),
              onClick: runPacket,
            },
            busy === 'packet' ? '生成中…' : '生成素材包',
          ),
        ),
        h('textarea', {
          className: 'lkb-textarea',
          placeholder: '提纲（可选）：每条一行，带不带编号都行。例如\n一、文旅融合的现状\n二、存在的短板\n三、下一步举措',
          value: packetOutline,
          rows: 4,
          onChange: (event) => setPacketOutline(event.target.value),
        }),
        h(
          'div',
          { className: 'lkb-kicker', style: { marginBottom: '12px' } },
          '会沿语义 / 关键词 / 定向目录三条通道并行检索，去重后按 金句·数据·政策表述·本地事例 归集；每张卡片带年份与地域，重点防「外地经验 / 往年成绩」。',
        ),
        packetError ? h(Notice, { kind: 'err' }, packetError) : null,
        packet === null
          ? h(
              'div',
              { className: 'lkb-empty' },
              busy === 'packet' ? '正在检索并归集素材…' : '填一句主题（或贴提纲）后点「生成素材包」。',
            )
          : h(
              'div',
              null,
              h(
                'div',
                { className: 'lkb-packet-head' },
                h(
                  'div',
                  { className: 'lkb-packet-title' },
                  `素材包 · ${packet.stats?.kept ?? 0} 张卡片`,
                  packet.stats?.searched
                    ? h('span', { className: 'lkb-packet-time' }, `${Math.round((packet.durationMs ?? 0) / 100) / 10} 秒`)
                    : null,
                ),
                h(
                  'div',
                  { className: 'lkb-kicker' },
                  `检索 ${packet.stats?.searched ?? 0} 次 · 候选 ${packet.stats?.candidates ?? 0} 条 · 去重 ${packet.stats?.duplicatesRemoved ?? 0} 条`,
                ),
              ),
              packet.stats?.foreign > 0 || packet.stats?.unknownYear > 0
                ? h(
                    'div',
                    { className: 'lkb-notice info' },
                    '核对提示：',
                    packet.stats?.foreign > 0 ? `${packet.stats.foreign} 条疑似外地材料` : '',
                    packet.stats?.foreign > 0 && packet.stats?.unknownYear > 0 ? '；' : '',
                    packet.stats?.unknownYear > 0 ? `${packet.stats.unknownYear} 条年份未知` : '',
                    '。引用前扫一眼年份与地域。',
                  )
                : null,
              packet.failures?.length
                ? h(Notice, { kind: 'info' }, `${packet.failures.length} 次检索失败（其余照常）：${packet.failures[0]}`)
                : null,
              ...(() => {
                const counts = {}
                let total = 0
                for (const key of PACKET_ORDER) {
                  const count = packet.groups?.[key]?.length ?? 0
                  counts[key] = count
                  total += count
                }
                const visible = PACKET_ORDER.filter((key) => counts[key] > 0)
                if (total === 0) return []
                const chips = [
                  { key: 'all', label: '全部素材', count: total },
                  ...visible.map((key) => ({ key, label: packet.labels?.[key] ?? key, count: counts[key] })),
                ]
                const shown = packetCategory === 'all' ? visible : visible.filter((key) => key === packetCategory)
                return [
                  h(
                    'div',
                    { className: 'lkb-cat-row', key: 'cat-row' },
                    ...chips.map((chip) => {
                      const active = packetCategory === chip.key
                      const share = total > 0 ? Math.round((chip.count / total) * 100) : 0
                      return h(
                        'button',
                        {
                          type: 'button',
                          key: `cat-${chip.key}`,
                          className: `lkb-cat${active ? ' on' : ''}`,
                          'aria-pressed': active ? 'true' : 'false',
                          onClick: () => setPacketCategory(chip.key),
                        },
                        h(
                          'span',
                          { className: 'lkb-cat-top' },
                          h(
                            'svg',
                            {
                              className: 'lkb-cat-icon',
                              width: 16,
                              height: 16,
                              viewBox: '0 0 16 16',
                              fill: 'none',
                              stroke: 'currentColor',
                              strokeWidth: 1.3,
                              strokeLinecap: 'round',
                              strokeLinejoin: 'round',
                              'aria-hidden': 'true',
                            },
                            ...(PACKET_ICONS[chip.key] ?? PACKET_ICONS.all).map((d, i) => h('path', { d, key: i })),
                          ),
                          h('span', { className: 'lkb-cat-count' }, String(chip.count)),
                        ),
                        h('span', { className: 'lkb-cat-label' }, chip.label),
                        h(
                          'span',
                          { className: 'lkb-cat-bar' },
                          h('span', { style: { width: `${share}%` } }),
                        ),
                      )
                    }),
                  ),
                  packetCategory !== 'all' && shown.length === 0
                    ? h('div', { className: 'lkb-empty', key: 'cat-empty' }, '这一类没有命中素材，点「全部素材」看其它分类。')
                    : null,
                  ...shown.flatMap((key) => [
                    h(
                      'div',
                      { className: 'lkb-group-title', key: `title-${key}` },
                      h('span', null, packet.labels?.[key] ?? key),
                      h('span', { className: 'lkb-group-count' }, `${counts[key]} 条`),
                    ),
                    ...packet.groups[key].map((card, index) => packetCard(card, index)),
                  ]),
                ]
              })(),
              (packet.stats?.kept ?? 0) === 0
                ? h('div', { className: 'lkb-empty' }, '没有找到可用素材：换个更具体的主题，或先在检索页确认索引已建好。')
                : null,
              h(
                'div',
                { className: 'lkb-kicker', style: { marginTop: '10px' } },
                '卡片只定位片段。要引用原文，点路径进文档页核对（或对我说「用 kb_read 读这条」）。',
              ),
            ),
      )

      const docBody = h(
        'div',
        null,
        readError ? h(Notice, { kind: 'err' }, readError) : null,
        !doc
          ? busy === 'read'
            ? h('div', { className: 'lkb-empty' }, '正在读取文件…')
            : readError
              ? null
              : h('div', { className: 'lkb-empty' }, '从左侧文档列表选一篇，或从检索结果点开。')
          : h(
              'div',
              null,
              h(
                'div',
                { className: 'lkb-doc-head' },
                h(
                  'div',
                  null,
                  h('div', { className: 'lkb-doc-path' }, doc.path),
                  h(
                    'div',
                    { className: 'lkb-kicker' },
                    `${doc.library ? `「${doc.library.name}」 · ` : ''}共 ${doc.totalLines} 行 · 已显示 ${doc.offset}–${doc.offset + doc.text.split('\n').length - 1} 行`,
                  ),
                ),
                h(
                  'div',
                  { className: 'lkb-row' },
                  doc.truncated
                    ? h('button', { className: 'lkb-btn', disabled: Boolean(busy), onClick: loadMore }, busy === 'read' ? '加载中…' : '继续加载')
                    : null,
                ),
              ),
              h(
                'pre',
                { className: 'lkb-pre' },
                doc.text.split('\n').map((line, index) =>
                  h('div', { key: index }, h('span', { className: 'lkb-line' }, String(doc.offset + index)), line),
                ),
              ),
            ),
      )

      const keyHint = (slot) => {
        const info = state?.keys?.[slot]
        if (!info) return ''
        if (!info.configured) return '未配置密钥（本地 Ollama 通常不需要）'
        return `已配置（${info.source === 'credential' ? '凭据库' : info.source === 'env' ? '环境变量' : '配置文件'}）：${info.masked}`
      }

      const settingsBody = !draft
        ? h('div', { className: 'lkb-empty' }, '加载中…')
        : h(
            'fieldset',
            { className: 'lkb-fieldset', disabled: Boolean(busy === 'save' || restarting) },
            notice ? h(Notice, { kind: notice.kind }, notice.text) : null,
            state && state.capabilities && state.capabilities.secrets === false
              ? h(
                  Notice,
                  { kind: 'info' },
                  '当前宿主没有可用的凭据服务，密钥框保存会失败。' +
                    '可以改用下面的「密钥来源环境变量」（例如 SILICONFLOW_API_KEY），' +
                    '或先在 profile 里启用 credentials 插件再重试。',
                )
              : null,
            h(
              'div',
              { className: 'lkb-section' },
              h('div', { className: 'lkb-section-title' }, `知识库文件夹（${libraries.length}）`),
              h(
                'div',
                { className: 'lkb-kicker', style: { marginBottom: '6px' } },
                '每个文件夹各自索引到 <目录>\\.dsh-kb，向量互不影响；检索默认跨所有库，结果里会标出库名。',
              ),
              libraries.length === 0
                ? h('div', { className: 'lkb-empty' }, '还没有添加任何文件夹。')
                : libraries.map((library, index) =>
                    h(
                      'div',
                      { className: 'lkb-lib-row', key: library.id ?? `${index}` },
                      h('input', { className: 'lkb-input', value: library.name, readOnly: true, title: '库名' }),
                      h('input', { className: 'lkb-input', value: library.root, readOnly: true, title: '目录' }),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'lkb-btn ghost',
                          disabled: Boolean(busy) || restarting,
                          onClick: () => removeLibrary(library),
                        },
                        '移除',
                      ),
                    ),
                  ),
              h(
                'div',
                { className: 'lkb-lib-add' },
                h('input', {
                  className: 'lkb-input',
                  placeholder: '新库名称（可留空）',
                  value: newLibrary.name,
                  onChange: (event) => setNewLibrary({ ...newLibrary, name: event.target.value }),
                }),
                h('input', {
                  className: 'lkb-input',
                  placeholder: '文件夹绝对路径，例如 D:\\notes',
                  value: newLibrary.root,
                  onChange: (event) => setNewLibrary({ ...newLibrary, root: event.target.value }),
                }),
                h(
                  'button',
                  { type: 'button', className: 'lkb-btn ghost', disabled: Boolean(busy) || restarting, onClick: pickFolder },
                  '选择文件夹…',
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'lkb-btn',
                    disabled: Boolean(busy) || restarting || newLibrary.root.trim() === '',
                    onClick: addLibrary,
                  },
                  busy === 'save' ? '提交中…' : '添加',
                ),
              ),
              h('div', { className: 'lkb-kicker' }, `片段 ${config?.chunkSize ?? 0}/${config?.chunkOverlap ?? 0} 字符 · 扩展名 ${(config?.extensions ?? []).join(' ')}`),
            ),
            h(
              'div',
              { className: 'lkb-section' },
              h('div', { className: 'lkb-section-title' }, '嵌入模型（embedding）'),
              h(
                'div',
                { className: 'lkb-grid' },
                h(Field, { label: '服务类型' },
                  h(
                    'select',
                    {
                      className: 'lkb-select',
                      value: draft.embedding.provider,
                      onChange: (event) => updateDraft('embedding.provider', event.target.value),
                    },
                    h('option', { value: 'none' }, '不使用（仅关键词检索）'),
                    h('option', { value: 'openai' }, 'OpenAI 兼容 API'),
                    h('option', { value: 'ollama' }, 'Ollama（本地）'),
                  ),
                ),
                h(Field, { label: '接口地址', hint: 'OpenAI 兼容服务填到 /v1 这一层，例如 https://api.siliconflow.cn/v1' },
                  h('input', { className: 'lkb-input', value: draft.embedding.baseUrl, onChange: (event) => updateDraft('embedding.baseUrl', event.target.value) }),
                ),
                h(Field, { label: '模型' },
                  h('input', { className: 'lkb-input', value: draft.embedding.model, onChange: (event) => updateDraft('embedding.model', event.target.value) }),
                ),
                h(Field, { label: '批大小' },
                  h('input', { className: 'lkb-input tiny', type: 'number', min: 1, max: 128, value: draft.embedding.batchSize, onChange: (event) => updateDraft('embedding.batchSize', Number(event.target.value)) }),
                ),
              ),
              h(
                'div',
                { className: 'lkb-grid' },
                h(Field, { label: 'API Key', hint: keyHint('embedding') },
                  h(
                    'div',
                    { className: 'lkb-key' },
                    h('input', {
                      className: 'lkb-input',
                      style: { flex: '1 1 auto' },
                      type: 'password',
                      placeholder: state?.keys?.embedding?.configured ? '已配置，留空则不修改' : '粘贴密钥',
                      value: keys.embedding,
                      onChange: (event) => setKeys({ ...keys, embedding: event.target.value }),
                    }),
                    state?.keys?.embedding?.configured
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'lkb-btn ghost',
                            disabled: Boolean(busy) || restarting,
                            onClick: () => clearKey('embedding'),
                          },
                          '清除',
                        )
                      : null,
                  ),
                ),
                h(Field, { label: '密钥来源环境变量', hint: '填了环境变量名就优先用环境变量（不填用上面保存的密钥）' },
                  h('input', { className: 'lkb-input', value: draft.embedding.apiKeyEnv, onChange: (event) => updateDraft('embedding.apiKeyEnv', event.target.value) }),
                ),
              ),
              h(
                'div',
                { className: 'lkb-row' },
                h('button', { className: 'lkb-btn', disabled: Boolean(busy) || draft.embedding.provider === 'none', onClick: () => runIndex('probe') }, busy === 'probe' ? '测试中…' : '测试 embedding'),
                h('span', { className: 'lkb-kicker' }, '测试只发一次请求，不会重建索引。'),
              ),
            ),
            h(
              'div',
              { className: 'lkb-section' },
              h('div', { className: 'lkb-section-title' }, '重排模型（rerank）'),
              h(
                'div',
                { className: 'lkb-row', style: { marginBottom: '10px' } },
                h(
                  'label',
                  { className: 'lkb-row', style: { gap: '6px' } },
                  h('input', {
                    type: 'checkbox',
                    checked: Boolean(draft.rerank.enabled),
                    onChange: (event) => updateDraft('rerank.enabled', event.target.checked),
                  }),
                  '启用重排（Cohere / Jina 协议：POST {baseUrl}/rerank）',
                ),
              ),
              h(
                'div',
                { className: 'lkb-grid' },
                h(Field, { label: '接口地址', hint: '例如 https://api.jina.ai/v1 或 https://api.cohere.com/v2' },
                  h('input', { className: 'lkb-input', value: draft.rerank.baseUrl, onChange: (event) => updateDraft('rerank.baseUrl', event.target.value) }),
                ),
                h(Field, { label: '模型', hint: '例如 jina-reranker-v2-base-multilingual / rerank-v3.5' },
                  h('input', { className: 'lkb-input', value: draft.rerank.model, onChange: (event) => updateDraft('rerank.model', event.target.value) }),
                ),
                h(Field, { label: '返回条数 topN' },
                  h('input', { className: 'lkb-input tiny', type: 'number', min: 1, max: 30, value: draft.rerank.topN, onChange: (event) => updateDraft('rerank.topN', Number(event.target.value)) }),
                ),
                h(Field, { label: '候选池', hint: '先召回这么多条再重排，越大越准也越慢' },
                  h('input', { className: 'lkb-input tiny', type: 'number', min: 1, max: 100, value: draft.rerank.candidates, onChange: (event) => updateDraft('rerank.candidates', Number(event.target.value)) }),
                ),
              ),
              h(
                'div',
                { className: 'lkb-grid' },
                h(Field, { label: 'API Key', hint: keyHint('rerank') },
                  h(
                    'div',
                    { className: 'lkb-key' },
                    h('input', {
                      className: 'lkb-input',
                      style: { flex: '1 1 auto' },
                      type: 'password',
                      placeholder: state?.keys?.rerank?.configured ? '已配置，留空则不修改' : '粘贴密钥',
                      value: keys.rerank,
                      onChange: (event) => setKeys({ ...keys, rerank: event.target.value }),
                    }),
                    state?.keys?.rerank?.configured
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'lkb-btn ghost',
                            disabled: Boolean(busy) || restarting,
                            onClick: () => clearKey('rerank'),
                          },
                          '清除',
                        )
                      : null,
                  ),
                ),
                h(Field, { label: '密钥来源环境变量' },
                  h('input', { className: 'lkb-input', value: draft.rerank.apiKeyEnv, onChange: (event) => updateDraft('rerank.apiKeyEnv', event.target.value) }),
                ),
              ),
              h(
                'div',
                { className: 'lkb-row' },
                h('button', { className: 'lkb-btn', disabled: Boolean(busy) || !draft.rerank.enabled, onClick: () => runIndex('probe-rerank') }, busy === 'probe-rerank' ? '测试中…' : '测试重排'),
                h('span', { className: 'lkb-kicker' }, '密钥存在 DSH 凭据库，配置里只留记录名。'),
              ),
            ),
            h(
              'div',
              { className: 'lkb-section' },
              h('div', { className: 'lkb-section-title' }, '扫描件 OCR（可选）'),
              h('div', { className: 'lkb-kicker' }, 'PDF 没有文本层（整页是图）时，用 mutool 渲染成图片再交给视觉模型转文字。只对扫描件生效，普通 PDF 仍走文本层，不花这份钱。'),
              h(
                'div',
                { className: 'lkb-grid' },
                h(Field, { label: '接口地址', hint: 'OpenAI 兼容，填到 /v1 这一层' },
                  h('input', { className: 'lkb-input', value: draft.ocr?.baseUrl ?? '', onChange: (event) => updateDraft('ocr.baseUrl', event.target.value) }),
                ),
                h(Field, { label: '视觉模型', hint: '例如 Qwen/Qwen3-VL-8B-Instruct' },
                  h('input', { className: 'lkb-input', value: draft.ocr?.model ?? '', onChange: (event) => updateDraft('ocr.model', event.target.value) }),
                ),
                h(Field, { label: '渲染精度 dpi', hint: '150 够用；太小可能认错字' },
                  h('input', { className: 'lkb-input tiny', type: 'number', min: 72, max: 300, value: draft.ocr?.dpi ?? 150, onChange: (event) => updateDraft('ocr.dpi', Number(event.target.value)) }),
                ),
                h(Field, { label: '单篇最多页数', hint: '超过这个页数的部分不识别' },
                  h('input', { className: 'lkb-input tiny', type: 'number', min: 1, max: 500, value: draft.ocr?.maxPages ?? 40, onChange: (event) => updateDraft('ocr.maxPages', Number(event.target.value)) }),
                ),
              ),
              h(
                'div',
                { className: 'lkb-grid' },
                h(Field, { label: 'API Key', hint: keyHint('ocr') },
                  h(
                    'div',
                    { className: 'lkb-key' },
                    h('input', {
                      className: 'lkb-input',
                      style: { flex: '1 1 auto' },
                      type: 'password',
                      placeholder: state?.keys?.ocr?.configured ? '已配置，留空则不修改' : '粘贴密钥',
                      value: keys.ocr,
                      onChange: (event) => setKeys({ ...keys, ocr: event.target.value }),
                    }),
                    state?.keys?.ocr?.configured
                      ? h(
                          'button',
                          {
                            type: 'button',
                            className: 'lkb-btn ghost',
                            disabled: Boolean(busy) || restarting,
                            onClick: () => clearKey('ocr'),
                          },
                          '清除',
                        )
                      : null,
                  ),
                ),
                h(Field, { label: '密钥来源环境变量' },
                  h('input', { className: 'lkb-input', value: draft.ocr?.apiKeyEnv ?? '', onChange: (event) => updateDraft('ocr.apiKeyEnv', event.target.value) }),
                ),
              ),
              h(
                'div',
                { className: 'lkb-grid' },
                h(Field, { label: 'mutool 路径', hint: '留空则用 PATH 里的 mutool' },
                  h('input', { className: 'lkb-input', value: draft.ocr?.mutoolPath ?? '', onChange: (event) => updateDraft('ocr.mutoolPath', event.target.value) }),
                ),
              ),
              h(
                'label',
                { className: 'lkb-check' },
                h('input', {
                  type: 'checkbox',
                  checked: Boolean(draft.ocr?.enabled),
                  onChange: (event) => updateDraft('ocr.enabled', event.target.checked),
                }),
                '启用扫描件 OCR（没有文本层的 PDF 才走这条路）',
              ),
              h(
                'div',
                { className: 'lkb-row' },
                h('button', { className: 'lkb-btn', disabled: Boolean(busy) || !draft.ocr?.enabled, onClick: () => runIndex('probe-ocr') }, busy === 'probe-ocr' ? '识别中…' : '测试 OCR'),
                h('span', { className: 'lkb-kicker' }, '会拿库里第一个 PDF 的第 1 页真识别一次，约 20 秒。'),
              ),
            ),
            error ? h(Notice, { kind: 'err' }, error) : null,
            h(
              'div',
              { className: 'lkb-row' },
              h(
                'button',
                {
                  className: 'lkb-btn primary',
                  disabled: Boolean(busy) || !state?.capabilities?.configEditor,
                  title: state?.capabilities?.configEditor ? '写入 profile 配置并重启插件' : '宿主缺少 configEditor，只能手改 cordis.patch.yml',
                  onClick: saveSettings,
                },
                busy === 'save' ? '保存中…' : '保存设置',
              ),
              h('button', { className: 'lkb-btn ghost', disabled: Boolean(busy), onClick: () => refresh() }, '放弃修改'),
              state?.capabilities?.configEditor
                ? h('span', { className: 'lkb-kicker' }, '保存会写入 profile 配置并重载插件，约 2 秒后恢复。')
                : h('span', { className: 'lkb-kicker' }, '当前宿主不支持保存：请编辑 profile 的 cordis.patch.yml。'),
            ),
          )

      const styleModelChoices =
        styleProviders.find((item) => item.provider === styleModel.provider)?.models ?? []

      const batchSelectedKeys = useMemo(() => new Set(styleBatchKeys), [styleBatchKeys])
      const batchProps = useMemo(() => ({
        batchOn: Boolean(styleBatchKind),
        batchSelected: batchSelectedKeys,
        onBatchToggle: toggleBatchKey,
        onBatchAdd: addBatchKeys,
      }), [styleBatchKind, batchSelectedKeys, toggleBatchKey, addBatchKeys])

      /** Bar for batch edits: one value written to every checked file at once. */
      const batchBar = (kind) => {
        const label = kind === 'author' ? '作者' : '地域'
        const total = styleBatchKeys.length
        return h(
          'div',
          { className: 'lkb-batchbar' },
          h('span', { className: 'lkb-gene-count' }, `已选 ${total} 篇 · 改成${label}`),
          h('input', {
            className: 'lkb-edit-input lkb-batch-input',
            list: kind === 'author' ? 'lkb-author-list' : 'lkb-region-list',
            value: styleBatchValue,
            placeholder: kind === 'author' ? '作者名，如 叶其发' : '福建省/宁德市/福安市',
            'aria-label': `把这 ${total} 篇的${label}设为`,
            onChange: (event) => setStyleBatchValue(event.target.value),
            onKeyDown: (event) => {
              if (event.key === 'Enter') void commitBatch()
              if (event.key === 'Escape') setStyleBatchKeys([])
            },
          }),
          h('button', {
            type: 'button',
            className: 'lkb-btn primary',
            disabled: Boolean(busy) || total === 0,
            onClick: () => void commitBatch(),
          }, busy === 'style-batch' ? '写入中…' : `设为${label}`),
          h('button', {
            type: 'button',
            className: 'lkb-btn ghost',
            disabled: Boolean(busy) || total === 0,
            onClick: () => void clearBatch(),
          }, '清除校正'),
          h('button', {
            type: 'button',
            className: 'lkb-btn ghost',
            disabled: total === 0,
            onClick: () => setStyleBatchKeys([]),
          }, '清空选择'),
        )
      }

      /** 按作者改名文件：预览 → 执行 → 撤销（服务端每次都写改名记录）。 */
      const renameBlock = () => {
        const plan = styleRenamePlan
        const shown = (plan?.items ?? []).filter((item) => item.action === 'rename')
        const limit = 60
        return h(
          'div',
          { className: 'lkb-renamebar' },
          h(
            'div',
            { className: 'lkb-row' },
            h('span', { className: 'lkb-gene-count' }, '按作者改名文件'),
            h('select', {
              className: 'lkb-input',
              value: styleRenameConfidence,
              'aria-label': '改名时采信的署名置信度',
              onChange: (event) => {
                setStyleRenameConfidence(event.target.value)
                setStyleRenamePlan(null)
              },
            },
              h('option', { value: 'high' }, '仅高置信度署名'),
              h('option', { value: 'medium' }, '含中等置信度'),
              h('option', { value: 'all' }, '全部已识别署名'),
            ),
            h('button', {
              type: 'button',
              className: 'lkb-btn',
              disabled: Boolean(busy),
              onClick: () => void previewRename(),
            }, busy === 'style-rename-preview' ? '预览中…' : '预览改名'),
            plan?.stats?.rename
              ? h('button', {
                  type: 'button',
                  className: 'lkb-btn primary',
                  disabled: Boolean(busy),
                  onClick: () => void applyRename(),
                }, busy === 'style-rename-apply' ? '改名中…' : `执行改名（${plan.stats.rename}）`)
              : null,
            h('button', {
              type: 'button',
              className: 'lkb-btn ghost',
              disabled: Boolean(busy),
              onClick: () => void loadRenames(),
            }, '刷新改名记录'),
          ),
          h('div', { className: 'lkb-kicker' },
            '在原文件名后加 `_作者名`，扩展名不变。只改文件名，不动文档内容；已带该后缀、会重名、作者名不像人名的都会跳过并写明原因。预览是只读的，执行后才落盘，而且每次都会写一份可撤销的改名记录。'),
          plan
            ? h('div', { className: 'lkb-rename-list' },
                ...shown.slice(0, limit).map((item) => h('div', { key: `${item.libraryId}|${item.from}`, className: 'lkb-rename-line' },
                  h('span', { className: 'lkb-rename-from' }, item.from),
                  h('span', { className: 'lkb-rename-arrow' }, '→'),
                  h('span', { className: 'lkb-rename-to' }, item.to),
                )),
                shown.length > limit ? h('div', { className: 'lkb-kicker' }, `还有 ${shown.length - limit} 条没列出来…`) : null,
                (plan.stats?.byReason ?? []).length > 0
                  ? h('div', { className: 'lkb-kicker' }, `跳过 ${plan.stats.skip} 个：${plan.stats.byReason.map((item) => `${item.reason}×${item.count}`).join('、')}`)
                  : null,
              )
            : null,
          styleRenameResult
            ? h('div', { className: 'lkb-rename-result' },
                h('div', { className: 'lkb-kicker' }, `这次改了 ${styleRenameResult.renamed} 个（记录 ${styleRenameResult.id}）`),
                ...(styleRenameResult.items ?? [])
                  .filter((item) => item.status === 'failed')
                  .slice(0, 10)
                  .map((item) => h('div', { key: `failed:${item.from}`, className: 'lkb-kicker' }, `失败：${item.from}（${item.reason}）`)),
                h('button', {
                  type: 'button',
                  className: 'lkb-btn ghost',
                  disabled: Boolean(busy),
                  onClick: () => void undoRename({ id: styleRenameResult.id, renamed: styleRenameResult.renamed }),
                }, '撤销这次改名'),
              )
            : null,
          (styleRenameBatches ?? []).length > 0
            ? h('div', { className: 'lkb-rename-batches' },
                h('span', { className: 'lkb-kicker' }, '改名记录：'),
                ...(styleRenameBatches ?? []).slice(0, 6).map((batch) => h('button', {
                  key: batch.id,
                  type: 'button',
                  className: 'lkb-btn ghost',
                  disabled: Boolean(busy),
                  title: `${batch.createdAt} · 改名 ${batch.renamed} 个 · 失败 ${batch.failed} 个`,
                  onClick: () => void undoRename(batch),
                }, busy === `style-rename-undo:${batch.id}` ? '撤销中…' : `撤销 ${String(batch.id).replace(/^renames-/, '')}（${batch.renamed}）`)),
              )
            : null,
        )
      }

      const styleBody = h(
        'div',
        null,
        h(
          Notice,
          { kind: 'info' },
          '从知识库语料里蒸馏「怎么写」的规律：句长、段落推进、篇章骨架、标题句式、修辞、数据口径、词汇与禁忌。蒸馏要调用模型（几分钟、按量计费），先预览、确认后再保存；「运用基因」会把它写成一份 DSH 本地技能，gongwen 模式写作时按它约束文风。',
        ),
        h(
          'div',
          { className: 'lkb-row' },
          h(Field, { label: '模型服务' },
            h('select', {
              value: styleModel.provider,
              onChange: (event) => {
                const provider = event.target.value
                const models = styleProviders.find((item) => item.provider === provider)?.models ?? []
                setStyleModel({ provider, model: models[0]?.id ?? '' })
              },
            }, ...styleProviders.map((item) =>
              h('option', { key: item.provider, value: item.provider }, item.label && item.label !== item.provider ? `${item.label}（${item.provider}）` : item.provider),
            )),
          ),
          h(Field, { label: '模型' },
            h('select', {
              value: styleModel.model,
              onChange: (event) => setStyleModel({ ...styleModel, model: event.target.value }),
            }, ...styleModelChoices.map((item) =>
              h('option', { key: item.id, value: item.id }, item.label && item.label !== item.id ? `${item.label}（${item.id}）` : item.id),
            )),
          ),
        ),
        styleProviders.length === 0
          ? h(Notice, { kind: 'err' }, '宿主没有列出可用模型：请先在 DSH 里配置模型提供方，否则无法蒸馏。')
          : null,
        h('datalist', { id: 'lkb-author-list' },
          ...styleAuthorNames.map((name) => h('option', { key: `an:${name}`, value: name }))),
        h('datalist', { id: 'lkb-region-list' },
          ...styleRegionKeys.map((key) => h('option', { key: `rk:${key}`, value: key }))),
        h('div', { className: 'lkb-kicker' }, `语料范围${styleTree ? ` · 全库 ${styleTree.total} 篇 / ${Math.round((styleTree.bytes ?? 0) / 1048576)} MB` : ' · 读取中…'}`),
        h(
          'div',
          { className: 'lkb-row' },
          ...[['all', '全库蒸馏'], ['files', '按文件勾选'], ['authors', '按作者署名'], ['regions', '按省-市-县地域']].map(([key, label]) =>
            h(
              'button',
              {
                key,
                type: 'button',
                className: `lkb-chip-btn${styleScope === key ? ' on' : ''}`,
                onClick: () => setStyleScope(key),
              },
              label,
            ),
          ),
        ),
        styleScope === 'files'
          ? h(
              'div',
              null,
              h(
                'div',
                { className: 'lkb-row' },
                h('input', {
                  className: 'lkb-search',
                  placeholder: '按文件名或路径筛选',
                  value: styleFileQuery,
                  onChange: (event) => setStyleFileQuery(event.target.value),
                }),
                h('button', {
                  className: 'lkb-btn',
                  disabled: Boolean(busy),
                  onClick: () => scanAuthors(styleAuthorIndex !== null),
                }, busy === 'style-authors' ? '扫描中…' : styleAuthorIndex === null ? '扫描作者与地域' : '重新扫描'),
                h('span', { className: 'lkb-kicker' },
                  `已选 ${styleFiles.length} 个文件${styleScannedAt ? ` · 作者/地域扫描于 ${fmtTime(Date.parse(styleScannedAt))}` : ' · 未扫描（只影响显示，不影响勾选）'}`),
              ),
              styleTree === null
                ? h('div', { className: 'lkb-kicker' }, '正在读取文件清单…')
                : (styleTree.files ?? []).length === 0
                  ? h('div', { className: 'lkb-kicker' }, '库里没有可蒸馏的文档（支持 docx/doc/wps/txt/md）。')
                  : h(
                      'div',
                      { className: 'lkb-tree' },
                      h(
                        'div',
                        { className: 'lkb-row' },
                        h('button', {
                          className: 'lkb-btn ghost',
                          onClick: () => setStyleFiles(styleFilesFiltered.map((file) => file.path)),
                        }, '全选当前结果'),
                        h('button', {
                          className: 'lkb-btn ghost',
                          onClick: () => setStyleFiles([]),
                        }, '清空'),
                        h('span', { className: 'lkb-kicker' }, `筛选出 ${styleFilesFiltered.length} 个文件；勾目录 = 全选其下所有文件`),
                      ),
                      ...renderFileRows(styleFileTree, 0, {
                        fileSet: styleFileSet,
                        fileIndex: styleFileIndex,
                        openSet: styleOpen,
                        onToggle: toggleStyleOpen,
                        forceOpen: styleFileQuery.trim().length > 0,
                        onFile: toggleStyleFile,
                        onDir: toggleStyleDir,
                        onEdit: (row) => beginStyleEdit(row, 'author'),
                        editLabel: '改作者',
                        editKey: styleEditKey,
                        editKind: styleEditKind,
                        editValue: styleEditValue,
                        onEditValue: setStyleEditValueState,
                        onCommit: commitStyleEdit,
                        onCancel: endStyleEdit,
                      }),
                    ),
            )
          : null,
        styleScope === 'authors'
          ? h(
              'div',
              null,
              h(
                'div',
                { className: 'lkb-row' },
                h('button', {
                  className: 'lkb-btn',
                  disabled: Boolean(busy),
                  onClick: () => scanAuthors(styleAuthorIndex !== null),
                }, busy === 'style-authors' ? '扫描中…' : styleAuthorIndex === null ? '扫描作者' : '重新扫描'),
                h('button', {
                  className: `lkb-btn${styleBatchKind === 'region' ? ' primary' : ' ghost'}`,
                  disabled: Boolean(busy),
                  onClick: () => toggleBatchKind('region'),
                }, styleBatchKind === 'region' ? '退出多选' : '多选改地域'),
                h('button', {
                  className: `lkb-btn${styleBatchKind === 'author' ? ' primary' : ' ghost'}`,
                  disabled: Boolean(busy),
                  onClick: () => toggleBatchKind('author'),
                }, styleBatchKind === 'author' ? '退出多选' : '多选改作者'),
                h('span', { className: 'lkb-kicker' },
                  styleAuthorIndex === null
                    ? '只认「姓名（日期）」「——姓名」「作者：姓名」这类落款；目录名、简历字段、汇编资料不再算作者。'
                    : `已识别 ${styleAuthorIndex.length} 位作者，展开可看名下文件并直接改作者；下面还有「作者未识别」一组，可在那里逐篇补署。`),
              ),
              styleBatchKind ? batchBar(styleBatchKind) : null,
              styleAuthorIndex === null
                ? null
                : h('div', { className: 'lkb-tree' },
                    styleAuthorIndex.length === 0
                      ? h('div', { className: 'lkb-kicker' }, '没有识别出署名：语料里可能没有落款，改用全库或按文件。')
                      : styleAuthorIndex.map((author) => {
                          const level = author.confidence ?? 'medium'
                          const low = level === 'low'
                          const files = styleAuthorFiles.get(author.name) ?? []
                          const openKey = `a:${author.name}`
                          const open = Boolean(styleOpen[openKey]) && files.length > 0
                          return h(
                            'div',
                            { key: `author:${author.name}` },
                            h(
                              'div',
                              { className: 'lkb-trow' },
                              files.length > 0
                                ? h(Twist, { open, onClick: () => toggleStyleOpen(openKey), label: author.name })
                                : h('span', { className: 'lkb-twist-space', 'aria-hidden': 'true' }),
                              h(
                                'label',
                                { className: 'lkb-check' },
                                h('input', {
                                  type: 'checkbox',
                                  checked: styleAuthors.includes(author.name),
                                  onChange: (event) => {
                                    setStyleAuthors((previous) =>
                                      event.target.checked ? [...previous, author.name] : previous.filter((item) => item !== author.name),
                                    )
                                  },
                                }),
                                h('span', null, `${author.name}（${author.count} 篇）`),
                                h('span', { className: 'lkb-kicker' },
                                  ` · 置信度${level === 'high' ? '高' : level === 'medium' ? '中' : low ? '低（需核实）' : '—'}`),
                              ),
                              batchProps.batchOn && files.length > 0
                                ? h('button', {
                                    type: 'button',
                                    className: 'lkb-link lkb-edit-btn',
                                    onClick: (event) => {
                                      event.preventDefault()
                                      event.stopPropagation()
                                      addBatchKeys(files.map((row) => `${row.libraryId}|${row.path}`))
                                    },
                                  }, `选全部 ${files.length} 篇`)
                                : null,
                            ),
                            open
                              ? h('div', null, ...files.flatMap((row) =>
                                  renderFileLine(row, {
                                    onOpen: (item) => openDoc(item.path, 1, item.libraryId),
                                    onEdit: (item) => beginStyleEdit(item, 'author'),
                                    editLabel: '改作者',
                                    editKey: styleEditKey,
                                    editKind: styleEditKind,
                                    editValue: styleEditValue,
                                    onEditValue: setStyleEditValueState,
                                    onCommit: commitStyleEdit,
                                    onCancel: endStyleEdit,
                                    ...batchProps,
                                  }, 2),
                                ))
                              : null,
                          )
                        }),
                    styleRows?.length
                      ? renderFileGroup('no-author', '作者未识别', styleNoAuthor, {
                          openSet: styleOpen,
                          onToggle: toggleStyleOpen,
                          onOpen: (item) => openDoc(item.path, 1, item.libraryId),
                          onEdit: (item) => beginStyleEdit(item, 'author'),
                          editLabel: '改作者',
                          editKey: styleEditKey,
                          editKind: styleEditKind,
                          editValue: styleEditValue,
                          onEditValue: setStyleEditValueState,
                          onCommit: commitStyleEdit,
                          onCancel: endStyleEdit,
                          ...batchProps,
                        })
                      : [],
                  ),
              renameBlock(),
            )
          : null,
        styleScope === 'regions'
          ? h(
              'div',
              null,
              h(
                'div',
                { className: 'lkb-row' },
                h('button', {
                  className: 'lkb-btn',
                  disabled: Boolean(busy),
                  onClick: () => scanAuthors(styleAuthorIndex !== null),
                }, busy === 'style-authors' ? '归类中…' : styleRegionTree ? '重新归类' : '扫描地域'),
                h('button', {
                  className: `lkb-btn${styleBatchKind === 'author' ? ' primary' : ' ghost'}`,
                  disabled: Boolean(busy),
                  onClick: () => toggleBatchKind('author'),
                }, styleBatchKind === 'author' ? '退出多选' : '多选改作者'),
                h('button', {
                  className: `lkb-btn${styleBatchKind === 'region' ? ' primary' : ' ghost'}`,
                  disabled: Boolean(busy),
                  onClick: () => toggleBatchKind('region'),
                }, styleBatchKind === 'region' ? '退出多选' : '多选改地域'),
                h('span', { className: 'lkb-kicker' },
                  styleRegionTree
                    ? `按「文件名/目录为主、开头段落为辅」判到省-设区市-县；已勾选 ${styleRegions.length} 个节点（父节点包含所有下级）。点文件夹图标展开可看到文件并直接改地域。`
                    : '首次归类要读一遍语料（约 1–2 分钟）；勾父节点等于勾它下面全部地域。'),
              ),
              styleBatchKind ? batchBar(styleBatchKind) : null,
              styleRegionTreeLive?.length || styleRows?.length
                ? h('div', { className: 'lkb-tree' },
                    ...renderRegionRows(styleRegionTreeLive, 0, styleRegions, toggleStyleRegion, {
                      openSet: styleOpen,
                      onToggle: toggleStyleOpen,
                      forceOpen: false,
                      filesByKey: styleFilesByRegion,
                      onOpen: (item) => openDoc(item.path, 1, item.libraryId),
                      onEdit: (item) => beginStyleEdit(item, 'region'),
                      editLabel: '改地域',
                      editKey: styleEditKey,
                      editKind: styleEditKind,
                      editValue: styleEditValue,
                      onEditValue: setStyleEditValueState,
                      onCommit: commitStyleEdit,
                      onCancel: endStyleEdit,
                      ...batchProps,
                    }),
                    ...renderFileGroup('no-region', '地域未归类', styleNoRegion, {
                      openSet: styleOpen,
                      onToggle: toggleStyleOpen,
                      onOpen: (item) => openDoc(item.path, 1, item.libraryId),
                      onEdit: (item) => beginStyleEdit(item, 'region'),
                      editLabel: '改地域',
                      editKey: styleEditKey,
                      editKind: styleEditKind,
                      editValue: styleEditValue,
                      onEditValue: setStyleEditValueState,
                      onCommit: commitStyleEdit,
                      onCancel: endStyleEdit,
                      ...batchProps,
                    }),
                  )
                : null,
            )
          : null,
        h(
          'div',
          { className: 'lkb-row' },
          h(
            'button',
            {
              className: 'lkb-btn primary',
              disabled: Boolean(busy) || styleProviders.length === 0,
              onClick: runDistill,
            },
            busy === 'style-distill' ? '蒸馏中…' : '蒸馏【文风基因与行文范式】',
          ),
          h('button', {
            className: 'lkb-btn ghost',
            disabled: Boolean(busy) || !styleJob || styleJob.status !== 'running',
            onClick: async () => {
              if (!styleJobRef.current) return
              try {
                await request('/style/cancel', { id: styleJobRef.current })
                setStyleNotice('已请求取消。')
              } catch (failure) {
                setStyleError(String(failure?.message ?? failure))
              }
            },
          }, '取消'),
          styleJob && styleJob.status === 'running'
            ? h('span', { className: 'lkb-kicker' },
                `${styleJob.phase ?? '处理中'}${styleJob.total ? ` · ${styleJob.done}/${styleJob.total}` : ''}${styleJob.message ? ` · ${styleJob.message}` : ''}${styleJob.elapsedMs ? ` · 已用 ${Math.max(1, Math.round(styleJob.elapsedMs / 60000))} 分钟` : ''}`)
            : null,
        ),
        (() => {
          const total = styleTree?.total ?? 0
          const batchSize = Math.max(1, Number(draft?.style?.batchSize) || 6)
          const concurrency = Math.max(1, Number(draft?.style?.concurrency) || 3)
          const scopeSize =
            styleScope === 'authors' ? styleAuthors.length
              : styleScope === 'regions' ? styleRegions.length
                : styleScope === 'files' ? styleFiles.length
                  : styleScope === 'directories' ? null
                    : total
          const batches = scopeSize ? Math.ceil(scopeSize / batchSize) : 0
          if (!batches) return null
          const minutes = Math.max(1, Math.round((batches * 55) / concurrency / 60))
          return h('span', { className: 'lkb-kicker' },
            `这次约 ${batches} 批（每批 ${batchSize} 篇，并发 ${concurrency}），预计 ${minutes} 分钟左右；中途可以离开页签，回来会接着显示进度。`)
        })(),
        styleNotice ? h(Notice, { kind: 'info' }, styleNotice) : null,
        styleError ? h(Notice, { kind: 'err' }, styleError) : null,
        styleResult?.warning ? h(Notice, { kind: 'warn' }, styleResult.warning) : null,
        styleEditing
          ? h(
              'div',
              null,
              h('div', { className: 'lkb-kicker' },
                `预览（全文都在这里，可以直接改；共 ${styleEditing.length} 字 / ${styleEditing.split('\n').length} 行）`),
              h('textarea', {
                className: 'lkb-textarea tall',
                rows: Math.min(64, Math.max(14, styleEditing.split('\n').length + 2)),
                value: styleEditing,
                onChange: (event) => setStyleEditing(event.target.value),
              }),
              h(
                'div',
                { className: 'lkb-row' },
                h('button', { className: 'lkb-btn primary', disabled: Boolean(busy) || styleNaming, onClick: openStyleNaming },
                  busy === 'style-save' ? '保存中…' : '保存基因'),
                h('button', { className: 'lkb-btn ghost', disabled: Boolean(busy), onClick: () => { setStyleEditing(''); setStyleResult(null); setStyleNaming(false); setStyleSaveName('') } }, '丢弃预览'),
                h('button', {
                  className: 'lkb-btn ghost',
                  onClick: () => {
                    const copy = async () => {
                      try {
                        await navigator.clipboard.writeText(styleEditing)
                        setStyleNotice('已复制全文到剪贴板。')
                      } catch {
                        setStyleError('复制失败：浏览器没有给剪贴板权限，可以全选文本框手动复制。')
                      }
                    }
                    void copy()
                  },
                }, '复制全文'),
                h('span', { className: 'lkb-kicker' }, '保存到 `<知识库>/.dsh-kb/style/`，可以随时回来改。'),
              ),
              styleNaming
                ? h('div', { className: 'lkb-packbar' },
                    h('div', { className: 'lkb-kicker' }, '给这份基因起个名字：最多 60 字，会写进技能标题，之后也能改名。'),
                    h('div', { className: 'lkb-row' },
                      h('input', {
                        className: 'lkb-input wide',
                        value: styleSaveName,
                        autoFocus: true,
                        maxLength: 60,
                        placeholder: '例如：网评文章 · 1202',
                        onChange: (event) => setStyleSaveName(event.target.value),
                        onKeyDown: (event) => {
                          if (event.key === 'Enter') void saveStyleGenome()
                          if (event.key === 'Escape') cancelStyleNaming()
                        },
                      }),
                      h('button', { className: 'lkb-btn primary', disabled: Boolean(busy), onClick: saveStyleGenome },
                        busy === 'style-save' ? '保存中…' : '保存'),
                      h('button', { className: 'lkb-btn ghost', disabled: Boolean(busy), onClick: cancelStyleNaming }, '取消'),
                    ),
                  )
                : null,
              styleResult?.structured && Object.keys(styleResult.structured).length > 0
                ? h('details', { className: 'lkb-details' },
                    h('summary', null, `结构化字段（${Object.keys(styleResult.structured).length} 项，模型原始提炼结果）`),
                    h('div', { className: 'lkb-details-body' },
                      ...Object.entries(styleResult.structured).map(([key, value]) => h('div', { key, className: 'lkb-fieldline' },
                        h('span', { className: 'lkb-fieldkey' }, STRUCTURED_LABELS[key] ?? key),
                        h('span', null, typeof value === 'string' ? value : JSON.stringify(value, null, 1)),
                      )),
                    ),
                  )
                : null,
            )
          : null,
        h('div', { className: 'lkb-group-title' },
          h('span', null, '已保存的文风基因'),
          h('span', { className: 'lkb-group-count' }, `${styleGenomes?.length ?? 0} 份 · 点标签选多份`),
        ),
        styleGenomes === null
          ? h('div', { className: 'lkb-kicker' }, '读取中…')
          : (
            styleGenomes.length === 0
              ? h('div', { className: 'lkb-kicker' }, '还没有保存过基因：上面选好语料与模型，点「蒸馏【文风基因与行文范式】」。')
              : h('div', null,
                  h('div', { className: 'lkb-gene-tags' },
                    styleGenomes.map((genome) => {
                      const chosen = styleSelected.includes(genome.id)
                      return h(
                        'button',
                        {
                          key: genome.id,
                          type: 'button',
                          className: `lkb-gene-tag${chosen ? ' on' : ''}`,
                          title: [
                            genome.oneLine || genome.title || genome.id,
                            `${genome.corpus?.docs ?? '?'} 篇 · ${genome.model?.model ?? '?'} · ${String(genome.createdAt ?? '').slice(0, 10)}`,
                            chosen ? '再点取消选择' : '点选，可多选',
                            '下排「编辑」可直接改正文',
                          ].join('\n'),
                          onClick: () => toggleStyleSelected(genome.id),
                        },
                        h('span', { className: 'lkb-gene-dot' }, chosen ? '✓' : '+'),
                        h('span', { className: 'lkb-gene-name' }, genome.title || genome.id),
                        h('span', { className: 'lkb-gene-meta' }, `${genome.corpus?.docs ?? '?'} 篇`),
                      )
                    }),
                  ),
                  styleSelected.length === 0
                    ? h('div', { className: 'lkb-kicker' }, '选一份或多份基因，下面点「运用选中的基因」写成写作技能；多份时按勾选顺序合并，冲突以靠前的为准。')
                    : h('div', { className: 'lkb-gene-bar' },
                        h('span', { className: 'lkb-gene-count' }, `已选 ${styleSelected.length} 份`),
                        h('span', { className: 'lkb-gene-order' },
                          styleSelected
                            .map((id, index) => `${index + 1}. ${styleGenomes.find((item) => item.id === id)?.title ?? id}`)
                            .join('  ')),
                        h('button', {
                          className: 'lkb-btn primary',
                          disabled: Boolean(busy),
                          onClick: () => applyStyleGenome(styleSelected),
                        }, busy === 'style-apply' ? '写入中…' : `运用选中的 ${styleSelected.length} 份基因`),
                        h('button', {
                          className: 'lkb-btn ghost',
                          disabled: Boolean(busy),
                          onClick: openPacking,
                        }, '封装成技能包'),
                        h('button', {
                          className: 'lkb-btn ghost',
                          disabled: Boolean(busy),
                          onClick: () => setStyleSelected([]),
                        }, '清空选择'),
                      ),
                  stylePacking
                    ? h('div', { className: 'lkb-packbar' },
                        h('div', { className: 'lkb-kicker' }, '封装前先定存放位置：zip 里是 SKILL.md、reference/文风基因.md 与 manifest.json。'),
                        h('div', { className: 'lkb-row' },
                          h('input', {
                            className: 'lkb-input wide',
                            placeholder: '存放目录的绝对路径（留空 = <DSH_HOME>/skills/packages）',
                            value: stylePackDir,
                            onChange: (event) => setStylePackDir(event.target.value),
                            onKeyDown: (event) => { if (event.key === 'Enter') void packageStyleGenomes() },
                          }),
                          h('button', { className: 'lkb-btn ghost', disabled: Boolean(busy), onClick: pickPackDir }, '选择目录…'),
                        ),
                        h('div', { className: 'lkb-row' },
                          h('button', { className: 'lkb-btn primary', disabled: Boolean(busy), onClick: packageStyleGenomes },
                            busy === 'style-package' ? '封装中…' : '开始封装'),
                          h('button', { className: 'lkb-btn ghost', disabled: Boolean(busy), onClick: () => setStylePacking(false) }, '取消'),
                          h('span', { className: 'lkb-kicker' }, `将封装已选的 ${styleSelected.length} 份基因。`),
                        ),
                      )
                    : null,
                )
          ),
        h('div', { className: 'lkb-row' },
          h('span', { className: 'lkb-kicker' }, '改名：'),
          (styleGenomes ?? []).map((genome) =>
            h('button', {
              key: genome.id,
              type: 'button',
              className: 'lkb-btn ghost',
              disabled: Boolean(busy),
              onClick: () => startRenameGenome(genome),
            }, `改「${(genome.title || genome.id).slice(0, 14)}」`),
          ),
        ),
        h('div', { className: 'lkb-row' },
          h('span', { className: 'lkb-kicker' }, '编辑：'),
          (styleGenomes ?? []).map((genome) =>
            h('button', {
              key: genome.id,
              type: 'button',
              className: 'lkb-btn ghost',
              disabled: Boolean(busy),
              onClick: () => openStyleEditor(genome),
            }, busy === `style-open:${genome.id}`
              ? '打开中…'
              : `${styleBodyEditId === genome.id ? '正在编辑' : '编辑'}「${(genome.title || genome.id).slice(0, 14)}」`),
          ),
        ),
        styleRenameId
          ? h('div', { className: 'lkb-packbar' },
              h('div', { className: 'lkb-kicker' }, `给「${(styleGenomes ?? []).find((item) => item.id === styleRenameId)?.title ?? styleRenameId}」换一个标签（最多 60 字，会写进 SKILL.md 的标题）。`),
              h('div', { className: 'lkb-row' },
                h('input', {
                  className: 'lkb-input wide',
                  value: styleRenameValue,
                  autoFocus: true,
                  onChange: (event) => setStyleRenameValue(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter') void commitRenameGenome()
                    if (event.key === 'Escape') cancelRenameGenome()
                  },
                }),
                h('button', { className: 'lkb-btn primary', disabled: Boolean(busy), onClick: commitRenameGenome },
                  busy === 'style-rename' ? '保存中…' : '保存标签'),
                h('button', { className: 'lkb-btn ghost', disabled: Boolean(busy), onClick: cancelRenameGenome }, '取消'),
              ),
            )
          : null,
        styleBodyEditId
          ? h('div', { className: 'lkb-packbar' },
              h('div', { className: 'lkb-kicker' },
                `编辑「${(styleGenomes ?? []).find((item) => item.id === styleBodyEditId)?.title ?? styleBodyEditId}」的正文：共 ${styleBodyEditValue.length} 字 / ${styleBodyEditValue.split('\n').length} 行。保存会覆盖 .dsh-kb/style/<id>.md；模型原始提炼的结构化字段仍然保留，随时能重建。`),
              h('textarea', {
                className: 'lkb-textarea tall',
                rows: Math.min(64, Math.max(14, styleBodyEditValue.split('\n').length + 2)),
                value: styleBodyEditValue,
                onChange: (event) => setStyleBodyEditValue(event.target.value),
                onKeyDown: (event) => { if (event.key === 'Escape') cancelStyleEditor() },
              }),
              h('div', { className: 'lkb-row' },
                h('button', { className: 'lkb-btn primary', disabled: Boolean(busy), onClick: saveStyleEdit },
                  busy === 'style-update' ? '保存中…' : '保存修改'),
                h('button', { className: 'lkb-btn ghost', disabled: Boolean(busy), onClick: rebuildStyleEdit },
                  busy === `style-rebuild:${styleBodyEditId}` ? '重建中…' : '用结构化字段重建'),
                h('button', { className: 'lkb-btn ghost', disabled: Boolean(busy), onClick: cancelStyleEditor }, '取消'),
                h('span', { className: 'lkb-kicker' }, 'Esc 取消编辑；改完记得重新「运用基因」才会更新技能文件。'),
              ),
            )
          : null,
        (styleGenomes ?? []).some((genome) => genome.truncated)
          ? h('div', { className: 'lkb-row' },
              h('span', { className: 'lkb-kicker' }, '正文被截断：'),
              (styleGenomes ?? []).filter((genome) => genome.truncated).map((genome) =>
                h('button', {
                  key: genome.id,
                  type: 'button',
                  className: 'lkb-btn ghost',
                  disabled: Boolean(busy),
                  onClick: () => repairStyleGenome(genome),
                }, busy === `style-repair:${genome.id}` ? '重建中…' : `重建「${(genome.title || genome.id).slice(0, 14)}」`),
              ),
              h('span', { className: 'lkb-kicker' }, '（上次输出被截断，用已存的结构化字段补齐）'),
            )
          : null,
        h('div', { className: 'lkb-row' },
          h('span', { className: 'lkb-kicker' }, '删除：'),
          (styleGenomes ?? []).map((genome) =>
            h('button', {
              key: genome.id,
              type: 'button',
              className: 'lkb-btn ghost',
              disabled: Boolean(busy),
              onClick: () => deleteStyleGenome(genome),
            }, busy === `style-delete:${genome.id}` ? '删除中…' : `删除「${(genome.title || genome.id).slice(0, 14)}」`),
          ),
        ),
      )

      const body = tab === 'search' ? searchBody : tab === 'packet' ? packetBody : tab === 'style' ? styleBody : tab === 'docs' ? docBody : settingsBody

      return h(
        'div',
        { className: 'lkb-root' },
        sidebar,
        h(
          'div',
          { className: 'lkb-main' },
          header,
          error && tab !== 'settings' ? h('div', { style: { padding: '10px 18px 0' } }, h(Notice, { kind: 'err' }, error)) : null,
          h(
            'div',
            { className: 'lkb-tabs' },
            ...['search', 'packet', 'style', 'docs', 'settings'].map((key) =>
              h(
                'button',
                { key, className: `lkb-tab${tab === key ? ' on' : ''}`, onClick: () => setTab(key) },
                key === 'search' ? '检索' : key === 'packet' ? '素材包' : key === 'style' ? '文风基因' : key === 'docs' ? '文档' : '设置',
              ),
            ),
          ),
          h('div', { className: 'lkb-body' }, body),
        ),
      )
    }

    /**
     * Keep one broken panel from blanking the whole app: if rendering throws,
     * show the message and a retry button instead of taking the shell down.
     */
    class PanelBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: null }
        this.reset = () => this.setState({ error: null })
      }

      static getDerivedStateFromError(error) {
        return { error }
      }

      componentDidCatch(error, info) {
        console.error('[local-kb] panel crashed', error, info)
      }

      render() {
        const { error } = this.state
        if (error) {
          const message = String(error?.message ?? error)
          return h(
            'div',
            { className: 'lkb-root lkb-crash' },
            h(
              'div',
              { className: 'lkb-main' },
              h(
                'div',
                { className: 'lkb-body' },
                h('div', { className: 'lkb-crash-title' }, '知识库面板渲染出错'),
                h('pre', { className: 'lkb-crash-msg' }, message),
                h('div', { className: 'lkb-row' },
                  h('button', { type: 'button', className: 'lkb-btn primary', onClick: this.reset }, '重试渲染'),
                  h('button', {
                    type: 'button',
                    className: 'lkb-btn ghost',
                    onClick: () => window.location.reload(),
                  }, '重新加载页面'),
                ),
                h('div', { className: 'lkb-kicker' },
                  '把这段报错发给我就能定位；检索、文档、素材包在其它标签页仍可用。'),
              ),
            ),
          )
        }
        return this.props.children
      }
    }

    return {
      inject: ['slots'],
      // Exposed for the headless render smoke test (test/client.test.mjs).
      __component: KnowledgePage,
      __regionTree: buildRegionTreeFromRows,
      apply(ctx) {
        injectStyle()
        uiCtx = ctx
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register(
            {
              name: 'sidebar.panellist',
              id: 'local-kb',
              order: 6,
              label: () => '知识库',
            },
            SidebarIcon,
          ),
        )
        ctx.slots.inject('main', () =>
          ctx.slots.register(
            {
              name: 'main',
              key: 'local-kb',
            },
            (props) => h(PanelBoundary, null, h(KnowledgePage, props)),
          ),
        )
      },
    }
  },
})
