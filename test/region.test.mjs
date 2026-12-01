import assert from 'node:assert/strict'

import {
  buildRegionTree,
  classifyRegion,
  matchRegion,
  regionKey,
  regionLabel,
} from '../lib/region.js'

let passed = 0
const failures = []
async function test(name, run) {
  try {
    await run()
    passed += 1
    console.log(`ok   ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`FAIL ${name}\n     ${error?.message ?? error}`)
  }
}

await test('地域：文件名/目录里的地名优先，判到县一级', () => {
  const county = classifyRegion({
    path: '06-其他综合性讲话/叶市长在福安期间个人材料汇总/2016年2月14日_在全市工业经济和开放创新工作大会上的讲话.docx',
    text: '',
  })
  assert.equal(regionKey(county), '福建省/宁德市/福安市')
  assert.equal(county.level, '县级')
  assert.equal(county.confidence, 'high')
})

await test('地域：外省材料照样标到市一级', () => {
  const suzhou = classifyRegion({
    path: '01-经济建设/产业发展与招商/20221011_在调度苏州市产业链全球合作云对接活动相关工作时的讲话.docx',
    text: '',
  })
  assert.equal(regionKey(suzhou), '江苏省/苏州市')
  assert.equal(suzhou.level, '市级')
})

await test('地域：路径没写地名时，开头段落里的「我市/全市」回落到本级市', () => {
  const fallback = classifyRegion({
    path: '01-经济建设/项目建设/20170217_在全市项目大突破动员大会上的讲话.docx',
    text: '全市上下要抓项目。',
  })
  assert.equal(regionKey(fallback), '福建省/宁德市')
  assert.equal(fallback.confidence, 'low')

  const unknown = classifyRegion({ path: '01-经济建设/某文件.docx', text: '今天开会。' })
  assert.equal(unknown.level, '未定')
  assert.equal(regionKey(unknown), '')
})

await test('地域：正文里顺带提到的县不算主判定', () => {
  const region = classifyRegion({
    path: '01-经济建设/全市经济工作会议/2020年全市经济工作会议讲话.docx',
    text: '全市九个县市区都作了发言，霞浦、福安、寿宁各有亮点。',
  })
  // 没有路径地名、开头段落也没有「我市」时，正文命中只给中等置信度
  assert.ok(['县级', '市级', '省级'].includes(region.level))
  assert.notEqual(region.confidence, 'high')
})

await test('地域：省-市-县三级树按数量排序并可前缀匹配', () => {
  const rows = [
    { province: '福建省', city: '宁德市', county: '福安市' },
    { province: '福建省', city: '宁德市', county: '蕉城区' },
    { province: '福建省', city: '福州市', county: '' },
    { province: '江苏省', city: '苏州市', county: '' },
  ]
  const tree = buildRegionTree(rows)
  assert.equal(tree[0].name, '福建省')
  assert.equal(tree[0].count, 3)
  assert.equal(tree[0].children[0].name, '宁德市')
  assert.equal(tree[0].children[0].count, 2)
  assert.equal(tree[0].children[0].children.length, 2)

  assert.equal(matchRegion(rows[0], '福建省'), true)
  assert.equal(matchRegion(rows[0], '福建省/宁德市'), true)
  assert.equal(matchRegion(rows[0], '福建省/宁德市/福安市'), true)
  assert.equal(matchRegion(rows[0], '福建省/福州市'), false)
  assert.equal(matchRegion(rows[0], ''), true)
})

await test('地域：中文标签与空值', () => {
  assert.equal(regionLabel({ province: '福建省', city: '宁德市', county: '' }), '福建省/宁德市')
  assert.equal(regionLabel(null), '未定')
})

if (failures.length) {
  console.error(`\n${failures.length} 失败 / ${passed + failures.length} 项`)
  for (const item of failures) console.error(`- ${item.name}: ${item.error?.message ?? item.error}`)
  process.exitCode = 1
} else {
  console.log(`\n${passed}/${passed} passed`)
}
