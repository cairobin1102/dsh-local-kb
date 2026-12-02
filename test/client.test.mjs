/**
 * Headless smoke test for client.js.
 *
 * The panel half is a single browser module: a typo or a "used before declared"
 * reference inside it does not fail `node --check`, it blanks the whole GUI at
 * render time. This test loads the real file with a tiny React stand-in and
 * renders the page once, so those crashes fail here instead of in the app.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import vm from 'node:vm'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientPath = path.join(here, '..', 'client.js')

const tests = []
function test(name, fn) {
  tests.push([name, fn])
}

/** A React stand-in: just enough hooks to run a component body once. */
function createFakeReact() {
  let idCount = 0
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
    Fragment: 'Fragment',
    Component: class Component {
      constructor(props) {
        this.props = props ?? {}
        this.state = {}
      }
      setState(update) {
        this.state = { ...this.state, ...(typeof update === 'function' ? update(this.state) : update) }
      }
    },
    useState: (initial) => [
      typeof initial === 'function' ? initial() : initial,
      () => {},
    ],
    useMemo: (factory) => factory(),
    useCallback: (fn) => fn,
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
    useId: () => `lkb-test-${++idCount}`,
  }
  return React
}

async function loadClientModule() {
  const source = await readFile(clientPath, 'utf8')
  let definition = null
  const fakeReact = createFakeReact()
  const styleNode = { id: '', textContent: '', setAttribute() {} }
  const document = {
    head: { appendChild() {} },
    createElement: () => styleNode,
    getElementById: () => null,
  }
  const window = {
    __ModuleLoader__: {
      load(def) {
        definition = def
      },
    },
    location: { reload() {} },
    confirm: () => false,
    setTimeout,
    clearTimeout,
  }
  const sandbox = {
    window,
    document,
    console,
    setTimeout,
    clearTimeout,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '' }),
  }
  sandbox.globalThis = sandbox
  vm.runInNewContext(source, sandbox, { filename: clientPath })
  assert.ok(definition, 'client.js 应通过 window.__ModuleLoader__.load 注册模块')
  const required = (name) => {
    if (name === 'react') return fakeReact
    throw new Error(`unexpected require: ${name}`)
  }
  const module = definition.factory(required)
  return { module, window }
}

test('client：模块能加载，并声明 slots 注入', async () => {
  const { module } = await loadClientModule()
  assert.equal(Array.from(module.inject).join(','), 'slots')
  assert.equal(typeof module.apply, 'function')
})

test('client：apply 注册侧边栏按钮与主面板', async () => {
  const { module } = await loadClientModule()
  const registered = new Map()
  const ctx = {
    slots: {
      inject: (_name, callback) => callback(),
      register: (spec, component) => {
        registered.set(spec.name === 'main' ? spec.key : spec.id, component)
        return () => {}
      },
    },
  }
  module.apply(ctx)
  assert.ok(registered.has('local-kb'), '应注册 sidebar.panellist 的 local-kb')
})

test('client：页面能headless渲染一次（防 hook 里引用后声明的变量导致黑屏）', async () => {
  const { module } = await loadClientModule()
  assert.equal(typeof module.__component, 'function')
  let element = null
  assert.doesNotThrow(() => {
    element = module.__component({})
  })
  assert.ok(element, '渲染应返回元素')
  assert.equal(element.type, 'div')
  assert.equal(element.props.className, 'lkb-root')
})

test('client：地域树把「只判到省级」的行也建成节点（湖南省不再消失）', async () => {
  const { module } = await loadClientModule()
  const build = module.__regionTree
  assert.equal(typeof build, 'function')
  const rows = [
    { province: '湖南省', city: '常德市', county: '' },
    { province: '湖南省', city: '常德市', county: '' },
    { province: '湖南省', city: '长沙市', county: '' },
    // 只校正到省级的文件：以前会被 continue 丢掉，湖南省跟着少算甚至消失。
    { province: '湖南省', city: '', county: '' },
    { province: '福建省', city: '宁德市', county: '福安市' },
    { province: '', city: '', county: '' },
  ]
  const tree = build(rows, null)
  assert.equal(tree.length, 2, '应只有湖南省与福建省两个省节点')
  const hunan = tree.find((node) => node.name === '湖南省')
  assert.ok(hunan, '湖南省节点必须存在')
  assert.equal(hunan.count, 4, '省级节点数量应包含只判到省级的文件')
  assert.equal(hunan.children.length, 2, '湖南省下面应有常德市与长沙市')
  assert.equal(hunan.children.find((node) => node.name === '常德市').count, 2)
  const fujian = tree.find((node) => node.name === '福建省')
  assert.equal(fujian.children[0].name, '宁德市')
  assert.equal(fujian.children[0].children[0].name, '福安市')
  const seed = [{ name: '江苏省', count: 9, children: [] }]
  assert.equal(build([], seed), seed, '没有行时回退宿主给的树')
})

test('client：hook 依赖里引用的变量都在它之前声明（同一个黑屏坑的静态防线）', async () => {
  const source = await readFile(clientPath, 'utf8')
  const declared = new Map()
  for (const match of source.matchAll(/const\s+([A-Za-z_$][\w$]*)\s*=/g)) {
    if (!declared.has(match[1])) declared.set(match[1], match.index)
  }
  for (const match of source.matchAll(/const\s+\[([^\]]+)\]\s*=/g)) {
    for (const name of match[1].split(',').map((item) => item.trim())) {
      if (name && !declared.has(name)) declared.set(name, match.index)
    }
  }
  const problems = []
  for (const match of source.matchAll(/use(?:Memo|Callback)\(/g)) {
    const start = match.index
    // The dependency array is the `}), [ ... ])` (or `}, [ ... ])`) closing this hook.
    const tail = /\n\s{4,}\}[\s,)]*?\),\s*\[([^\]]*)\]\)|\n\s{4,}\},\s*\[([^\]]*)\]\)/g
    tail.lastIndex = start
    const found = tail.exec(source)
    if (!found) continue
    const depsText = found[1] ?? found[2] ?? ''
    const depsAt = found.index + found[0].lastIndexOf(depsText) - 1
    for (const raw of depsText.split(',')) {
      const dep = raw.trim()
      if (!/^[A-Za-z_$][\w$]*$/.test(dep)) continue
      const at = declared.get(dep)
      if (at !== undefined && at > depsAt) {
        problems.push(`${dep} 在第 ${source.slice(0, at).split('\n').length} 行声明，却在第 ${source.slice(0, depsAt).split('\n').length} 行的依赖数组里被引用`)
      }
    }
  }
  assert.deepEqual(problems, [], `存在「引用晚于声明」的 hook 依赖：\n${problems.join('\n')}`)
})

let failed = 0
for (const [name, fn] of tests) {
  try {
    await fn()
    console.log(`ok   ${name}`)
  } catch (error) {
    failed += 1
    console.log(`FAIL ${name}`)
    console.log(`     ${error?.message ?? error}`)
  }
}
console.log(`\n${tests.length - failed}/${tests.length} passed`)
if (failed > 0) process.exitCode = 1
