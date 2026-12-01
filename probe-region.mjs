import { classifyRegion, buildRegionTree, regionKey } from './lib/region.js'
const cases = [
  ['01-经济建设/产业发展与招商/20221011_在调度苏州市产业链全球合作云对接活动相关工作时的讲话.docx', ''],
  ['04-社会建设/乡村振兴/农业农村/20230301_乡村振兴现场会讲话提纲.docx', ''],
  ['06-其他综合性讲话/叶市长在福安期间个人材料汇总/2016年2月14日_在全市工业经济和开放创新工作大会上的讲话.docx', ''],
  ['02-政治建设/民主生活会与党课/某市材料/20240927_二十届三中全会_深化文化体制机制改革党课（9.27）定稿.docx', ''],
  ['01-经济建设/项目建设/20170217_在全市项目大突破动员大会上的讲话.docx', '全市上下要抓项目。'],
  ['05-生态文明/水利与林业/xx.docx', '在寿宁县调研水利工作。'],
]
for (const [p, t] of cases) {
  const r = classifyRegion({ path: p, text: t })
  console.log(regionKey(r), '|', r.level, r.confidence, '|', r.basis, '|', p)
}
console.log(JSON.stringify(buildRegionTree([{province:'福建省',city:'宁德市',county:'福安市'},{province:'福建省',city:'宁德市',county:''},{province:'江苏省',city:'苏州市',county:''}]), null, 0))
