/**
 * Province / prefecture-city / county(-district) classification for the corpus.
 *
 * The corpus mixes materials from many places (Ningde's own documents plus
 * speeches copied from Jiangsu, Zhejiang, Hunan …). For style distillation the
 * region tells the user what kind of body wrote the text, so it must be read
 * from the title/file name/directory first and only fall back to the opening
 * paragraphs — a speech that mentions ten counties while addressing the whole
 * city must not become a "county" document.
 */

/** 省级行政区（含直辖市、自治区、特别行政区）。 */
const PROVINCES = [
  ['福建省', ['福建']],
  ['江苏省', ['江苏']],
  ['浙江省', ['浙江']],
  ['山东省', ['山东']],
  ['河南省', ['河南']],
  ['四川省', ['四川']],
  ['湖南省', ['湖南']],
  ['湖北省', ['湖北']],
  ['广东省', ['广东']],
  ['广西壮族自治区', ['广西']],
  ['江西省', ['江西']],
  ['安徽省', ['安徽']],
  ['河北省', ['河北']],
  ['山西省', ['山西']],
  ['陕西省', ['陕西']],
  ['甘肃省', ['甘肃']],
  ['青海省', ['青海']],
  ['宁夏回族自治区', ['宁夏']],
  ['新疆维吾尔自治区', ['新疆']],
  ['西藏自治区', ['西藏']],
  ['云南省', ['云南']],
  ['贵州省', ['贵州']],
  ['海南省', ['海南']],
  ['辽宁省', ['辽宁']],
  ['吉林省', ['吉林']],
  ['黑龙江省', ['黑龙江']],
  ['内蒙古自治区', ['内蒙古']],
  ['北京市', ['北京']],
  ['上海市', ['上海']],
  ['天津市', ['天津']],
  ['重庆市', ['重庆']],
  ['台湾省', ['台湾']],
  ['香港特别行政区', ['香港']],
  ['澳门特别行政区', ['澳门']],
]

/** 设区市 → 省。只收录能确定归属的城市；未收录的城市只标到省。 */
const CITIES = {
  福建省: [
    '福州市', '厦门市', '莆田市', '三明市', '泉州市', '漳州市', '南平市',
    '龙岩市', '宁德市', '平潭综合实验区',
  ],
  江苏省: [
    '南京市', '苏州市', '无锡市', '常州市', '南通市', '扬州市', '泰州市',
    '镇江市', '盐城市', '淮安市', '连云港市', '宿迁市', '徐州市',
  ],
  浙江省: [
    '杭州市', '宁波市', '温州市', '嘉兴市', '湖州市', '绍兴市', '金华市',
    '衢州市', '舟山市', '台州市', '丽水市',
  ],
  广东省: [
    '广州市', '深圳市', '珠海市', '佛山市', '东莞市', '中山市', '惠州市',
    '汕头市', '江门市', '湛江市', '茂名市', '肇庆市', '梅州市', '汕尾市',
    '河源市', '阳江市', '清远市', '潮州市', '揭阳市', '云浮市', '韶关市',
  ],
  湖南省: [
    '长沙市', '株洲市', '湘潭市', '衡阳市', '邵阳市', '岳阳市', '常德市',
    '张家界市', '益阳市', '郴州市', '永州市', '怀化市', '娄底市',
    '湘西土家族苗族自治州',
  ],
  山东省: ['济南市', '青岛市', '淄博市', '烟台市', '潍坊市', '临沂市', '济宁市', '泰安市'],
  河南省: ['郑州市', '洛阳市', '开封市', '南阳市', '新乡市', '许昌市'],
  四川省: ['成都市', '绵阳市', '德阳市', '乐山市', '宜宾市'],
  湖北省: ['武汉市', '宜昌市', '襄阳市', '荆州市', '黄石市'],
  江西省: ['南昌市', '九江市', '赣州市', '上饶市', '吉安市'],
  安徽省: ['合肥市', '芜湖市', '蚌埠市', '安庆市', '黄山市'],
  陕西省: ['西安市', '咸阳市', '宝鸡市', '渭南市'],
}

/** 县（市、区）→ 设区市。福建全省收录；外省只收常见县市。 */
const COUNTIES = {
  宁德市: [
    '蕉城区', '东侨经济技术开发区', '福安市', '福鼎市', '霞浦县', '寿宁县',
    '周宁县', '柘荣县', '屏南县', '古田县',
  ],
  福州市: [
    '鼓楼区', '台江区', '仓山区', '马尾区', '晋安区', '长乐区', '闽侯县',
    '连江县', '罗源县', '闽清县', '永泰县', '平潭县',
  ],
  厦门市: ['思明区', '湖里区', '集美区', '海沧区', '同安区', '翔安区'],
  泉州市: [
    '鲤城区', '丰泽区', '洛江区', '泉港区', '石狮市', '晋江市', '南安市',
    '惠安县', '安溪县', '永春县', '德化县',
  ],
  漳州市: [
    '芗城区', '龙文区', '龙海区', '长泰区', '漳浦县', '云霄县', '诏安县',
    '东山县', '南靖县', '平和县', '华安县',
  ],
  莆田市: ['城厢区', '涵江区', '荔城区', '秀屿区', '仙游县'],
  三明市: [
    '三元区', '沙县区', '永安市', '明溪县', '清流县', '宁化县', '大田县',
    '尤溪县', '将乐县', '泰宁县', '建宁县',
  ],
  南平市: [
    '延平区', '建阳区', '邵武市', '武夷山市', '建瓯市', '顺昌县', '浦城县',
    '光泽县', '松溪县', '政和县',
  ],
  龙岩市: ['新罗区', '永定区', '漳平市', '长汀县', '上杭县', '武平县', '连城县'],
  苏州市: ['姑苏区', '虎丘区', '吴中区', '相城区', '吴江区', '昆山市', '常熟市', '张家港市', '太仓市'],
  泰州市: ['海陵区', '高港区', '姜堰区', '兴化市', '靖江市', '泰兴市'],
}

/** 人名/地名冲突时优先当人名用（"古田会议"之类交给正文判断）。 */
const AMBIGUOUS = new Set(['古田'])

function aliases(name) {
  const out = new Set([name])
  const trimmed = name
    .replace(/特别行政区$/, '')
    .replace(/综合实验区$/, '')
    .replace(/(?:壮族|回族|维吾尔)?自治区$/, '')
    .replace(/土家族苗族自治州$/, '')
    .replace(/[省市县区州]$/, '')
  if (trimmed.length >= 2) out.add(trimmed)
  return [...out]
}

const PROVINCE_ALIASES = new Map()
for (const [name, list] of PROVINCES) {
  for (const alias of [...aliases(name), ...list]) PROVINCE_ALIASES.set(alias, name)
}

const CITY_BY_ALIAS = new Map()
for (const [province, cities] of Object.entries(CITIES)) {
  for (const city of cities) {
    for (const alias of aliases(city)) {
      if (!CITY_BY_ALIAS.has(alias)) CITY_BY_ALIAS.set(alias, { province, city })
    }
  }
}
// 直辖市：城市与省同名。
for (const city of ['北京市', '上海市', '天津市', '重庆市']) {
  CITY_BY_ALIAS.set(city.replace(/市$/, ''), { province: city, city })
}

const COUNTY_BY_ALIAS = new Map()
for (const [city, counties] of Object.entries(COUNTIES)) {
  const province = CITY_BY_ALIAS.get(city)?.province ?? cityOwner(provinceOfCity(city))
  for (const county of counties) {
    for (const alias of aliases(county)) {
      if (AMBIGUOUS.has(alias)) continue
      if (!COUNTY_BY_ALIAS.has(alias)) COUNTY_BY_ALIAS.set(alias, { province, city, county })
    }
  }
}

function provinceOfCity(city) {
  const hit = CITY_BY_ALIAS.get(city) ?? CITY_BY_ALIAS.get(city.replace(/市$/, ''))
  return hit?.province ?? ''
}

function cityOwner(province) {
  return province
}

function firstParagraphs(text, maxChars = 800) {
  const cleaned = String(text ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  return cleaned.slice(0, 14).join('\n').slice(0, maxChars)
}

/**
 * Classify one document.
 * @returns {{province: string, city: string, county: string, level: string, basis: string, confidence: 'high'|'medium'|'low'}}
 */
export function classifyRegion({ path: relativePath = '', text = '' } = {}) {
  const pathText = String(relativePath).split(/[\\/]/).join(' ')
  const head = firstParagraphs(text)
  const candidates = []
  const scan = (haystack, weight, basis) => {
    if (!haystack) return
    for (const [alias, county] of COUNTY_BY_ALIAS) {
      if (haystack.includes(alias)) candidates.push({ ...county, level: '县级', weight: weight + 3, basis })
    }
    for (const [alias, city] of CITY_BY_ALIAS) {
      if (haystack.includes(alias)) candidates.push({ ...city, county: '', level: '市级', weight: weight + 2, basis })
    }
    for (const [alias, province] of PROVINCE_ALIASES) {
      if (haystack.includes(alias)) candidates.push({ province, city: '', county: '', level: '省级', weight: weight + 1, basis })
    }
  }
  scan(pathText, 10, '文件名/目录')
  scan(head, 0, '开头段落')

  if (!candidates.length) {
    if (/我市|全市|本市|全市上下/.test(head)) {
      return {
        province: '福建省',
        city: '宁德市',
        county: '',
        level: '市级',
        basis: '开头段落（我市/全市）',
        confidence: 'low',
      }
    }
    return { province: '', city: '', county: '', level: '未定', basis: '', confidence: 'low' }
  }
  candidates.sort((a, b) => b.weight - a.weight)
  const best = candidates[0]
  // A county hit implies its city and province.
  return {
    province: best.province ?? '',
    city: best.city ?? '',
    county: best.county ?? '',
    level: best.city ? (best.county ? '县级' : '市级') : '省级',
    basis: best.basis,
    confidence: best.weight >= 10 ? 'high' : best.weight >= 2 ? 'medium' : 'low',
  }
}

/** Label used in the UI and in distill results. */
export function regionLabel(region) {
  if (!region) return '未定'
  const parts = [region.province, region.city, region.county].filter(Boolean)
  return parts.length ? parts.join('/') : '未定'
}

/** Match a stored key ("福建省/宁德市/古田县") against a document region. */
export function matchRegion(region, key) {
  if (!key) return true
  const parts = String(key).split('/').filter(Boolean)
  if (!parts.length) return true
  const own = [region?.province, region?.city, region?.county].filter(Boolean)
  if (parts.length > own.length) return false
  return parts.every((part, index) => own[index] === part)
}

/** Build the province → city → county tree with document counts. */
export function buildRegionTree(rows) {
  const tree = new Map()
  for (const row of rows) {
    const province = row.province || '未定'
    const city = row.city || ''
    const county = row.county || ''
    if (!tree.has(province)) tree.set(province, { name: province, count: 0, children: new Map() })
    const node = tree.get(province)
    node.count += 1
    if (!city) continue
    if (!node.children.has(city)) node.children.set(city, { name: city, count: 0, children: new Map() })
    const cityNode = node.children.get(city)
    cityNode.count += 1
    if (!county) continue
    if (!cityNode.children.has(county)) cityNode.children.set(county, { name: county, count: 0, children: new Map() })
    cityNode.children.get(county).count += 1
  }
  const toArray = (map) =>
    [...map.values()]
      .map((node) => ({
        name: node.name,
        count: node.count,
        children: toArray(node.children),
      }))
      .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh'))
  return toArray(tree)
}

/** Path segments of a region key, used as the checkbox value. */
export function regionKey(region) {
  return [region?.province, region?.city, region?.county].filter(Boolean).join('/')
}
