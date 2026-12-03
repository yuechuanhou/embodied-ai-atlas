import {marked} from 'marked';
import {canonical, exactKeys, requireValue, sha256, text} from './common.js';
import {correctedParagraph} from './conflicts.js';
import {search} from './knowledge.js';

export const relationTypes = ['depends_on', 'part_of', 'enables', 'compares_with', 'illustrated_by', 'related'];
const object = properties => ({type: 'object', additionalProperties: false, required: Object.keys(properties), properties});
const string = {type: 'string'}, nullable = {anyOf: [string, {type: 'null'}]};
export const assessmentSchema = object({target_article_id: nullable, canonical_topic_id: nullable,
  same_topic: {type: 'boolean'}, independent_topic: {type: 'boolean'}, sufficient_material: {type: 'boolean'},
  has_increment: {type: 'boolean'}, conflict: {type: 'boolean'}, migration_required: {type: 'boolean'},
  compared_article_ids: {type: 'array', items: string}});
export const newArticleSchema = {anyOf: [{type: 'null'}, object({slug: string, title: string, summary: string,
  tags: {type: 'array', items: string}, relations: {type: 'array', items: object({type: {type: 'string', enum: relationTypes}, target: string, reason: string})},
  views: {type: 'array', items: object({id: string, reason: string})}})]};

// Ranking selects text to compare, not the final semantic decision.
export function comparisonArticles(snapshot, candidate, preferred) {
  const hits = search(snapshot, candidate.title + ' ' + candidate.draft_markdown.slice(0, 1800), 12);
  const ids = [...new Set([preferred?.id, ...hits.map(h => h.article_id),
    ...snapshot.articles.filter(a => a.primary_domain === JSON.parse(candidate.placement_json).primary_domain).map(a => a.id)].filter(Boolean))].slice(0, 4);
  return ids.map(id => snapshot.articles.find(a => a.id === id));
}

export function decidePlacement(value, {snapshot, candidate, article, compared}) {
  const explicitCorrection=JSON.parse(candidate.placement_json).correction_requested;
  if (explicitCorrection && !['correct','needs_review','duplicate'].includes(value.decision))
    return {decision:'needs_review',article,reason:'已保留纠错请求。请定位原句和可支持的改法，再准备替换预览。'};
  // Retain compatibility with previously supported append-only model fixtures.
  // The current provider schema always requires the explicit assessment.
  if (value.assessment === undefined) {
    requireValue(!['new_article','correct'].includes(value.decision) && (article || value.decision !== 'extend'), 502, 'invalid_placement_decision');
    return {decision: value.decision, article};
  }
  const a = value.assessment, keys = Object.keys(assessmentSchema.properties);
  requireValue(exactKeys(a, keys) && Object.keys(a).length === keys.length &&
    ['same_topic', 'independent_topic', 'sufficient_material', 'has_increment', 'conflict', 'migration_required'].every(k => typeof a[k] === 'boolean') &&
    Array.isArray(a.compared_article_ids) && a.compared_article_ids.length === compared.length &&
    new Set(a.compared_article_ids).size === compared.length && compared.every(x => a.compared_article_ids.includes(x.id)), 502, 'invalid_placement_decision');
  const target = a.target_article_id === null ? null : snapshot.articles.find(x => x.id === a.target_article_id);
  const topic = a.canonical_topic_id === null ? null : snapshot.topics.find(x => x.id === a.canonical_topic_id);
  requireValue((a.target_article_id === null || target) && (a.canonical_topic_id === null || topic) &&
    (!target || compared.some(x => x.id === target.id)) && (!topic || topic.article === target?.id), 502, 'invalid_placement_decision');
  const hold = reason => ({decision: 'needs_review', reason, article: target});
  const c = value.conflict_review;
  if (c && !a.migration_required) {
    if (!target || !['keep_both','keep_original','replace','narrow','unresolved'].includes(c.outcome) ||
        !text(c.reason,2000) || !text(c.original,2000) || !target.markdown.includes(c.original) ||
        !text(c.material,2000) || !candidate.draft_markdown.includes(c.material)) return hold('无法从原文和本次材料定位两种说法，先保留疑点。');
    if (c.outcome === 'unresolved') return hold(c.reason);
    if (c.outcome === 'keep_original') return {decision:'duplicate',article:target,reason:c.reason};
    if (value.decision === 'correct' && a.same_topic && a.sufficient_material && !a.independent_topic &&
        target.primary_domain === JSON.parse(candidate.placement_json).primary_domain &&
        correctedParagraph(target.markdown,c.original,value.addition_markdown))
      return {decision:'correct',article:target,reason:c.reason};
    if (c.outcome !== 'keep_both' || value.decision !== 'extend') return hold(c.reason);
  }
  if (value.decision === 'correct') return hold('修订范围或依据尚未明确，原文与材料已保留。');
  if ((a.conflict && c?.outcome !== 'keep_both') || a.migration_required) return hold('材料涉及冲突、实质修订或知识位置迁移，已保留私人判断，暂不发布。');
  if (!a.has_increment) return {decision: target ? 'duplicate' : 'needs_review', article: target};
  if (!a.sufficient_material) return hold('当前材料不足以构成完整知识增量，先保留私人笔记。');
  if (value.decision === 'extend') {
    if (!target || !a.same_topic || a.independent_topic || target.primary_domain !== JSON.parse(candidate.placement_json).primary_domain)
      return hold('追加目标与知识主题或当前分类不一致，请核对已有正式位置。');
  } else if (value.decision === 'new_article') {
    if (a.same_topic || topic || !a.independent_topic || target)
      return hold('该知识已有正式位置或独立边界尚不明确，不能另建重复文章。');
  }
  return {decision: value.decision, article: target};
}

export function viewContainers(architecture) {
  return [...architecture.lifecycle.flatMap(stage => stage.topics.map(t => ({id: 'stage_topic:' + t.id, title: t.title, value: t}))),
    ...architecture.loops.flatMap(loop => loop.steps.map(s => ({id: 'loop_step:' + loop.id + ':' + s.id, title: loop.title + ' / ' + s.title, value: s}))),
    ...architecture.contexts.map(c => ({id: 'context:' + c.id, title: c.title, value: c}))];
}
const normalized = value => value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
const label = (value, limit) => text(value, limit) && !/[\u0000-\u001f<>]/u.test(value);

// Construct a narrow addition from existing registries. Models never emit paths
// or complete metadata files, and cannot rewrite existing definitions.
export async function newArticleFiles(spec, primaryDomain, body, snapshot) {
  requireValue(exactKeys(spec, ['slug','title','summary','tags','relations','views']) && Object.keys(spec).length === 6 &&
    typeof spec.slug === 'string' && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(spec.slug) && spec.slug.length <= 64 && spec.slug !== 'home' &&
    label(spec.title, 160) && label(spec.summary, 500) && Array.isArray(spec.tags) && spec.tags.length <= 8 && spec.tags.every(t => label(t, 60)) &&
    Array.isArray(spec.relations) && spec.relations.length <= 4 && Array.isArray(spec.views) && spec.views.length <= 6 &&
    snapshot.domains.some(d => !d.auxiliary && d.id === primaryDomain), 502, 'invalid_new_article');
  const identities = [...snapshot.articles.map(a => ({id: a.id, title: a.title})), ...snapshot.topics];
  requireValue(!identities.some(t => t.id === spec.slug || [t.title, ...(t.aliases || [])].some(n => normalized(n) === normalized(spec.title))) &&
    !snapshot.articles.some(a => a.file === spec.slug + '.md'), 409, 'article_identity_exists');
  const files = snapshot.proposal_context, parse = name => JSON.parse(files['content/' + name + '.json']);
  const manifest = parse('manifest'), topics = parse('topics'), anchors = parse('anchors'), architecture = parse('architecture');
  const article = {id: spec.slug, file: spec.slug + '.md', title: spec.title, summary: spec.summary,
    section: primaryDomain, primary_domain: primaryDomain, tags: spec.tags, related: [], maturity: '已整理', kind: 'concept'};
  const headings = marked.lexer(body).filter(t => t.type === 'heading' && t.depth <= 3).map(t => t.text);
  requireValue(headings.length > 0 && new Set(headings).size === headings.length, 502, 'invalid_new_article');
  const markdown = '# ' + spec.title + '\n\n' + body.trim() + '\n';
  manifest.pages.push(article);
  headings.forEach((heading, i) => anchors.push({article: article.id, heading, id: 'topic-section-' + (i + 1), aliases: []}));
  const edgeKeys = new Set();
  for (const edge of spec.relations) {
    requireValue(exactKeys(edge, ['type','target','reason']) && Object.keys(edge).length === 3 && relationTypes.includes(edge.type) &&
      snapshot.topics.some(t => t.id === edge.target) && label(edge.reason, 500) && !edgeKeys.has(edge.type + ':' + edge.target), 502, 'invalid_new_article_relation');
    edgeKeys.add(edge.type + ':' + edge.target);
    topics.relations.push({from: article.id, type: edge.type, to: edge.target, reason: edge.reason});
  }
  const containers = viewContainers(architecture), viewIds = new Set();
  for (const ref of spec.views) {
    const container = containers.find(c => c.id === ref.id);
    requireValue(exactKeys(ref, ['id','reason']) && Object.keys(ref).length === 2 && container && label(ref.reason, 500) && !viewIds.has(ref.id), 502, 'invalid_new_article_view');
    viewIds.add(ref.id); container.value.articles.push({article: article.id, reason: ref.reason});
  }
  const result = [{path: 'content/' + article.file, before_utf8: null, after_utf8: markdown, addition: markdown}];
  for (const [name, value] of Object.entries({manifest, topics, anchors, architecture})) {
    const path = 'content/' + name + '.json', before = files[path];
    if (canonical(JSON.parse(before)) === canonical(value)) continue;
    result.push({path, before_utf8: before, after_utf8: JSON.stringify(value, null, 2) + '\n', addition: ''});
  }
  for (const file of result) file.before_sha256 = file.before_utf8 === null ? null : await sha256(file.before_utf8);
  return {article, files: result};
}
