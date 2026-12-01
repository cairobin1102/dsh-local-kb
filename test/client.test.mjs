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
