// Suggestions operate on the selected text only. Tags and search rank retrieve
// comparisons; neither is proof of an existing explanation or publishing consent.
const rules = {
  math: {legacy: 'foundations', scope: '证明、形式化假设与推导。仅使用公式不必增加数学入口。',
    test: /条件概率|马尔可夫(?:性|链)|概率论|线性代数|矩阵乘法|数值方法|复杂度证明|几何推导|\b(?:linear algebra|conditional probability|markov (?:property|chain))\b/},
  computing: {legacy: 'foundations', scope: '实现、通信、资源与性能。推理服务和工具协议在此，整机时延预算归系统工程。',
    test: /推理服务|显存|内存带宽|生产部署|时钟(?:同步)?协议|消息格式|能力协商|传输协议|数据结构|分布式训练|\b(?:kv cache|ai infra(?:structure)?|cuda|gpu|mcp|serving|inference server)\b/},
  data: {legacy: 'data', scope: '采集、对齐、标注、质量、采样配比与语料处理。区分遥操记录和反馈控制。',
    test: /采样配比|数据(?:来源|集|配比|采集|标注|处理|质量|清洗|管线)|语料(?:清洗|去重)|训练语料|文本去重|样本对齐|(?:示范|记录|样本|对齐).{0,24}时间戳|时间戳.{0,20}(?:对齐|样本)|\b(?:data (?:recipe|quality|collection|pipeline)|dataset|mcap|rosbag)\b/},
  ai: {legacy: 'learning', scope: '模型、学习与决策。语言建模、智能体工具选择、RAG、蒸馏和生成模型在此。',
    test: /语言模型|语言建模|模型(?:结构|架构|蒸馏|幻觉)|ai ?幻觉|知识蒸馏|下一个(?:词|字|token)|注意力机制|神经网络|强化学习|生成模型|智能体|选择工具|工具(?:选择|调用)|\b(?:n grams?|ngrams?|llms?|agents?|rag|transformers?|attention|flow matching|language model|knowledge distillation|ai hallucinations?)\b/},
  robotics: {legacy: 'systems', scope: '本体、感知、运动与物理交互。只把机器人当作语料例子时不归入。',
    test: /(?:机器人|机械臂|遥操)(?:反馈|运动|感知|控制|策略)|动作(?:块|表示|空间)|正运动学|逆运动学|关节动作|闭环控制|灵巧手|状态估计|相机标定|\b(?:slam|vio|imu|ik|fk|urdf|kinematics|robotics|robot control|action representation)\b/},
  'systems-eng': {legacy: 'systems-eng', scope: '多部件集成、验收、端到端诊断。区分离线处理与整机运行。',
    test: /整机|验收|联调|系统(?:集成|测试|诊断)|时延预算|总响应时间|端到端(?:时延|延迟)|\b(?:system integration|acceptance criteria|end to end latency)\b/},
};

export function readingDefinitions(snapshot) {
  return (snapshot?.architecture?.reading_domains || []).map(({id, name, en, summary}) =>
    ({id, name, en, summary, scope: rules[id]?.scope || summary}));
}

const activeLegacy = (snapshot, id) => snapshot?.domains?.some(d => !d.auxiliary && d.id === id) ? id : null;
export function legacyDomainForReading(snapshot, ids) {
  const views = snapshot?.architecture?.reading_domains || [];
  for (const id of ids || []) {
    const legacy = views.some(d => d.id === id) && activeLegacy(snapshot, rules[id]?.legacy);
    if (legacy) return legacy;
  }
  return null;
}

const normalize = value => typeof value === 'string' ?
  value.normalize('NFKC').toLowerCase().replace(/[\s_‐‑–—-]+/gu, ' ').trim() : '';
function mentions(source, term) {
  const key = normalize(term);
  if (key.length < 2) return false;
  for (let i = source.indexOf(key); i !== -1; i = source.indexOf(key, i + 1)) {
    // Avoid matching IK in "bike", or TF in "platform".
    if (/^[a-z0-9]/.test(key) && i && /[a-z0-9]/.test(source[i - 1])) continue;
    if (/[a-z0-9]$/.test(key) && /[a-z0-9]/.test(source[i + key.length] || '')) continue;
    return true;
  }
  return false;
}

const translations = {vio:'视觉惯性里程计', imu:'惯性测量单元', 'flow-matching':'流匹配',
  'reinforcement-learning':'强化学习', 'action-representation':'动作表示', 'world-model':'世界模型',
  'diffusion-policy':'扩散策略', 'data-quality':'数据质量'};
function names(topic) {
  const terms = [topic.title, ...(topic.aliases || [])];
  if (topic.anchor || topic.kind === 'section') {
    terms.push(topic.heading, topic.id, topic.title?.split(' (')[0], translations[topic.id]);
    for (const group of (topic.heading || '').matchAll(/[（(]([^）)]+)[）)]/gu)) terms.push(group[1]);
  }
  return terms;
}

// A version-specific research question is scoped to its case. Mentioning a
// vendor in a general algorithm explanation is insufficient to classify it.
function researchTarget(snapshot, subject) {
  const cases = snapshot.articles.filter(a => a.primary_domain === 'industry');
  if (/为例|举例|(?:for )?example/.test(subject)) return null;
  if (/π\s*(?:[0-9]|系列|模型)|\bpi[0-9]/.test(subject)) return cases.find(a => a.id === 'company-pi');
  if (!/版本|某一版|报告|用了什么|实验结果|论文|路线|\b(?:release|benchmark|version)\b/.test(subject)) return null;
  const matches = cases.filter(a => a.id.startsWith('company-') &&
    a.title.split(/ · | \/ /).some(name => mentions(subject, name)));
  return matches.length === 1 ? matches[0] : null;
}

export function classifyReading(snapshot, candidate, placement = {}) {
  const domains = snapshot?.architecture?.reading_domains;
  const original = activeLegacy(snapshot, placement.primary_domain);
  const selected = snapshot?.articles?.find(a => a.id === placement.article_id);
  const legacy = {reading_domains: [], primary_domain: original, article_id: selected?.id || null,
    topic_id: null, comparison_ids: [], needs_review: false, reason: '保留原有归属。'};
  if (!domains?.length && (original || !snapshot?.articles || !snapshot.topics)) return legacy;
  const title = normalize(candidate.title).replace(/^\d+\/\d+ · /u, ''), body = normalize(candidate.draft_markdown);
  const focus = /^(?:学习笔记|文档|草稿|材料|笔记|未命名)?$/u.test(title)
    ? normalize(candidate.draft_markdown?.split(/[\n。！？?]/u)[0]).replace(/^#+\s*/, '') : title;
  const research = researchTarget(snapshot, focus);
  const matches = [], central = [];
  for (const topic of snapshot.topics) {
    const terms = names(topic);
    if (terms.some(term => mentions(focus, term))) central.push(topic);
    else if (terms.some(term => mentions(body, term))) matches.push(topic);
  }
  const preferred = research ? [research.id] : [...new Set(central.map(t => t.article))];
  const comparison_ids = [...new Set([...preferred, ...central.map(t => t.article), ...matches.map(t => t.article)])];
  const article = selected || (preferred.length === 1 && snapshot.articles.find(a => a.id === preferred[0]));
  const topic = central.find(t => t.article === article?.id);
  // During rollout an older index has no reading views. In that case keep the
  // previous editor and only suggest a domain for one unambiguous identity.
  if (!domains?.length) return {...legacy, primary_domain:activeLegacy(snapshot, article?.primary_domain)};
  const manual = Array.isArray(placement.reading_domains);
  const isCase = article?.primary_domain === 'industry' || (!article && original === 'industry' && placement.owner_edited);
  const bySubject = domains.filter(d => rules[d.id]?.test.test(focus) || mentions(focus,d.name) || mentions(focus,d.en));
  const signed = domains.filter(d => bySubject.includes(d) || rules[d.id]?.test.test(body));
  const ids = manual ? placement.reading_domains : isCase ? [] :
    domains.filter(d => (article && d.entries.some(e => e.article === article.id)) || signed.includes(d)).map(d => d.id);
  const primary_domain = article?.primary_domain || (placement.owner_edited && original) ||
    (!manual && legacyDomainForReading(snapshot, bySubject.map(d => d.id))) || legacyDomainForReading(snapshot, ids) || original;
  let problem = '';
  if (placement.article_id && !selected) problem = '原目标文章已变化，请先核对。';
  else if (preferred.length && (selected ? !preferred.includes(selected.id) : !article))
    problem = '正文可能指向其他已登记的知识，请先确定要修改的文章。';
  else if (placement.document_source?.incomplete && normalize(placement.document_source.text) === body)
    problem = '分段处可能缺少上下文，请合并或摘选完整材料后再整理。';
  else if ([focus,body].some(value => /^(?:#+\s*)?(?:\[私人\]|仅供私人|请勿公开|禁止公开|private only\b)/.test(value)))
    problem = '材料标明仅供私人使用，先保留笔记。';
  else if (manual && (new Set(ids).size !== ids.length || ids.some(id => !domains.some(d => d.id === id))))
    problem = '原来选择的阅读分类已变化，请核对。';
  const reason = problem || (manual ? '保留你选择的阅读入口。' :
    isCase ? '特定机构或版本的结论，先核对研究案例。' :
    article ? '先比对《' + article.title + '》，保留这篇文章已有的阅读入口。' :
    ids.length ? '按材料中的问题推荐阅读入口，成稿时再比对相关原文。' : '材料的主要问题尚不明确，保留私人笔记。');
  return {reading_domains: ids, primary_domain, article_id: article?.id || null, topic_id: topic?.id || null,
    comparison_ids, needs_review: !!problem, reason};
}
