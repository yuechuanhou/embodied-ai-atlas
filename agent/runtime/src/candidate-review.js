import {canonical, epoch, exactKeys, hex40, requireValue, sha256, text, uid} from './common.js';
import {candidateViews} from './session-view.js';
import {reviewBasis} from './review-basis.js';
import {architectureDiscussion, organizationView} from './candidate-organization.js';
import {knowledgeOnlyNote} from './article-body.js';
import {classifyReading, legacyDomainForReading} from './reading-classification.js';

export const candidateStatuses = {captured: '学习笔记', researching: '学习笔记', drafting: '整理中', ready: '已选择整理', dismissed: '暂不采用'};
const fields = ['version', 'snapshot_revision', 'title', 'draft_markdown', 'primary_domain', 'article_id', 'status', 'evidence'];

export async function candidateFor(db, id, owner) {
  const candidate = await db.prepare('SELECT * FROM knowledge_candidates WHERE id=? AND owner_id=?').bind(id, owner).first();
  requireValue(candidate, 404, 'candidate_not_found'); return candidate;
}
export async function candidateDetail(db, candidate, snapshot) {
  const placement = JSON.parse(candidate.placement_json), review = placement.review;
  const reading = snapshot?.architecture?.reading_domains;
  const source = review ? await db.prepare('SELECT s.* FROM source_records s JOIN candidate_sources c ON c.source_id=s.id AND c.owner_id=s.owner_id WHERE c.candidate_id=? AND s.id=? AND s.owner_id=?')
    .bind(candidate.id, review.source_id, candidate.owner_id).first() : null;
  const messages = (await db.prepare("SELECT body FROM messages WHERE session_id=? AND role='user' ORDER BY sequence DESC LIMIT 8").bind(candidate.session_id).all()).results;
  const references = [...new Set([...messages.map(m => m.body), candidate.draft_markdown].join('\n').match(/https:\/\/[^\s<>\[\]()]+/gu) || [])].filter(value => {
    try {const url = new URL(value); return !url.username && !url.password && value.length <= 2000;} catch {return false;}
  }).slice(0, 5);
  return {suggested_references: references, references: placement.references || (source?.reference.startsWith('https://') ? [source.reference] : []), candidate: (await candidateViews(db, [candidate], snapshot))[0], evidence: source ? {...source, metadata: JSON.parse(source.metadata_json)} : null,
    snapshot_revision: snapshot?.revision || null,
    domains: (snapshot?.domains || []).filter(d => !d.auxiliary).map(d => ({id: d.id, title: d.name || d.title || d.id})),
    ...(reading?.length ? {reading_domains: reading.map(({id, en, name, summary}) => ({id, en, name, summary}))} : {}),
    articles: (snapshot?.articles || []).map(a => ({id: a.id, title: a.title, primary_domain: a.primary_domain,
      ...(reading?.length ? {reading_domains: reading.filter(d => d.entries.some(e => e.article === a.id)).map(d => d.id)} : {})}))};
}
function readingSelection(body, snapshot, previous) {
  const domains = snapshot.architecture?.reading_domains;
  const sameTarget = body.article_id === previous.article_id;
  const chosen = body.reading_domains ?? (sameTarget && previous.reading_manual ? previous.reading_domains : undefined);
  if (Object.hasOwn(body, 'reading_domains'))
    requireValue(Array.isArray(body.reading_domains), 400, 'invalid_candidate_reading_domains');
  if (chosen !== undefined) {
    requireValue(Array.isArray(chosen) && chosen.length && chosen.length <= domains?.length &&
      new Set(chosen).size === chosen.length && chosen.every(id => domains.some(d => d.id === id)),
    400, 'invalid_candidate_reading_domains');
    // One stable order keeps retries idempotent and ties approval to a set of choices.
    body.reading_domains = domains.filter(d => chosen.includes(d.id)).map(d => d.id);
  }
  if (!domains?.length) return;
  if (body.primary_domain === null) {
    const selected = snapshot.articles.find(a => a.id === body.article_id);
    if (selected) body.primary_domain = selected.primary_domain;
    else if (chosen) body.primary_domain = legacyDomainForReading(snapshot, body.reading_domains);
    // A legacy source attestation without a target must still name its domain.
    // Only an ordinary note may take an automatically inferred default here.
    else if (!body.evidence) {
      const placement = sameTarget ? previous : {article_id: body.article_id, primary_domain: null};
      body.primary_domain = classifyReading(snapshot, body, placement).primary_domain;
    }
  }
  if (chosen) requireValue(!['industry', 'reference'].includes(body.primary_domain), 400, 'invalid_candidate_reading_domains');
}
function validate(body, snapshot, previous) {
  requireValue(exactKeys(body, [...fields, 'reading_domains', 'architecture_reviewed', 'source_draft', 'inclusion_confirmed', 'references']) && fields.every(f => Object.hasOwn(body, f)) &&
    (body.inclusion_confirmed === undefined || typeof body.inclusion_confirmed === 'boolean') &&
    (body.architecture_reviewed === undefined || typeof body.architecture_reviewed === 'boolean') && Number.isSafeInteger(body.version) && body.version > 0 &&
    hex40(body.snapshot_revision) && text(body.title, 160) && !/[\u0000-\u001f\u007f]/u.test(body.title) && text(body.draft_markdown, 12000) &&
    Object.hasOwn(candidateStatuses, body.status), 400, 'invalid_candidate_review');
  requireValue(snapshot && body.snapshot_revision === snapshot.revision, 409, 'candidate_snapshot_changed');
  if (body.references !== undefined) requireValue(Array.isArray(body.references) && body.references.length <= 10 && body.references.every(value => {
    if (!text(value, 2000)) return false;
    try {const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password && !/[\s<>]/u.test(value);} catch {return false;}
  }), 400, 'invalid_candidate_references');
  if (body.source_draft !== undefined && body.source_draft !== null) requireValue(exactKeys(body.source_draft, ['kind','reference','supports']) &&
    ['', 'official','paper','experience'].includes(body.source_draft.kind) && typeof body.source_draft.reference === 'string' && body.source_draft.reference.length <= 2000 &&
    typeof body.source_draft.supports === 'string' && body.source_draft.supports.length <= 3000, 400, 'invalid_candidate_review');
  body = {...body};
  readingSelection(body, snapshot, previous);
  requireValue(body.primary_domain === null || snapshot.domains.some(d => !d.auxiliary && d.id === body.primary_domain), 400, 'invalid_candidate_placement');
  requireValue(body.article_id === null || snapshot.articles.some(a => a.id === body.article_id && a.primary_domain === body.primary_domain), 400, 'invalid_candidate_placement');
  if (body.architecture_reviewed) requireValue(body.primary_domain, 400, 'invalid_candidate_placement');
  if (body.evidence !== null) {
    const e = body.evidence;
    requireValue(exactKeys(e, ['kind', 'reference', 'supports', 'owner_confirmed']) && ['official', 'paper', 'experience'].includes(e.kind) &&
      text(e.reference, 2000) && text(e.supports, 3000) && e.owner_confirmed === true, 400, 'candidate_evidence_required');
    requireValue(![e.reference, e.supports].some(value => /^(test|测试|待补充|todo|tbd|n\/a)$/iu.test(value.trim())), 400, 'candidate_evidence_placeholder');
    if (e.kind !== 'experience') {
      let url; try {url = new URL(e.reference);} catch {}
      // This is an Owner-supplied reference, never fetched by this endpoint.
      requireValue(url?.protocol === 'https:' && !url.username && !url.password && !/[\s<>]/u.test(e.reference), 400, 'invalid_evidence_reference');
    }
  }
  if (body.status === 'ready') requireValue(body.primary_domain && (body.inclusion_confirmed === true || body.evidence), 400, 'candidate_content_required');
  return body;
}
export async function saveCandidate({db, owner, candidate, body, snapshot, sync}) {
  const previous = JSON.parse(candidate.placement_json);
  body = validate(body, snapshot, previous);
  requireValue(candidate.version === body.version, 409, 'candidate_version_changed');
  if (body.status === 'ready') requireValue(sync && !sync.error_code && sync.checked_at >= epoch() - 60 &&
    sync.repo_head === snapshot.revision && sync.published_revision === snapshot.revision, 409, 'candidate_sync_required');
  const session = await db.prepare('SELECT active_request_id,lease_until FROM sessions WHERE id=? AND owner_id=?').bind(candidate.session_id, owner).first();
  requireValue(session && (!session.active_request_id || session.lease_until <= epoch()), 409, 'candidate_review_conflict');
  const prior = await candidateDetail(db, candidate, snapshot);
  const sameEvidence = body.evidence === null ? !prior.evidence : prior.evidence &&
    body.evidence.kind === prior.evidence.kind && body.evidence.reference.trim() === prior.evidence.reference &&
    body.evidence.supports.trim() === prior.evidence.metadata.supports && prior.candidate.placement_view.review_is_current;
  if (body.title.trim() === candidate.title && body.draft_markdown === candidate.draft_markdown && body.status === candidate.status &&
      body.article_id === previous.article_id && body.primary_domain === previous.primary_domain && sameEvidence && !body.architecture_reviewed &&
      (!body.reading_domains || previous.reading_manual && canonical(body.reading_domains) === canonical(previous.reading_domains)) &&
      (!body.source_draft || canonical(body.source_draft) === canonical(previous.source_draft)) &&
      (body.references === undefined || canonical(body.references) === canonical(previous.references || [])) &&
      (!body.inclusion_confirmed || prior.candidate.placement_view.selection_is_current))
    return {...prior, unchanged: true};
  const now = epoch(), placement = {...previous, article_id: body.article_id,
    primary_domain: body.primary_domain, owner_edited: true, unverified: !body.evidence};
  if (body.reading_domains) {
    placement.reading_domains = body.reading_domains;
    placement.reading_manual = true;
  } else if (previous.article_id !== body.article_id) {
    // Never apply removals intended for another article to a newly selected target.
    delete placement.reading_domains;
    delete placement.reading_manual;
  }
  delete placement.review;
  delete placement.selection;
  if (body.inclusion_confirmed !== undefined || body.references !== undefined) placement.material_mode = 'owner_selected';
  if (body.references !== undefined) placement.references = body.references;
  if (body.source_draft) placement.source_draft = body.source_draft;
  if (body.evidence) delete placement.source_draft;
  delete placement.organization_resolution;
  if (body.architecture_reviewed) placement.organization_resolution = {snapshot_revision: snapshot.revision, basis: reviewBasis(placement, snapshot), candidate_version: body.version + 1,
    primary_domain: body.primary_domain, article_id: body.article_id};
  if (body.status === 'ready') requireValue(!organizationView(placement, snapshot, body.version + 1).blocks_proposal, 409, 'candidate_architecture_review_required');
  const statements = [], evidence = body.evidence, sourceId = evidence ? uid() : null;
  if (body.inclusion_confirmed && body.status === 'ready') {
    placement.selection = {candidate_version: body.version + 1, selected_at: now, snapshot_revision: snapshot.revision,
      basis: reviewBasis(placement, snapshot), draft_digest: await sha256(canonical({title: body.title.trim(), markdown: body.draft_markdown,
        article_id: body.article_id, primary_domain: body.primary_domain, snapshot_revision: snapshot.revision}))};
  }
  if (evidence) {
    const digest = await sha256(canonical({title: body.title.trim(), markdown: body.draft_markdown,
      article_id: body.article_id, primary_domain: body.primary_domain, snapshot_revision: snapshot.revision}));
    placement.review = {source_id: sourceId, draft_digest: digest, snapshot_revision: snapshot.revision,
      candidate_version: body.version + 1, basis: reviewBasis(placement, snapshot)};
  }
  // Conditional evidence inserts follow the CAS update in the same transaction.
  // A failed CAS writes nothing; a lost response cannot duplicate a review.
  statements.push(db.prepare('UPDATE knowledge_candidates SET title=?,draft_markdown=?,placement_json=?,status=?,evidence_status=?,version=version+1,updated_at=? WHERE id=? AND owner_id=? AND version=? AND EXISTS(SELECT 1 FROM sessions s WHERE s.id=knowledge_candidates.session_id AND s.owner_id=? AND (s.active_request_id IS NULL OR s.lease_until<=?)) AND EXISTS(SELECT 1 FROM knowledge_snapshots WHERE status=\'active\' AND revision=?) RETURNING id')
    .bind(body.title.trim(), body.draft_markdown, canonical(placement), body.status, evidence ? evidence.kind === 'experience' ? 'owner_experience' : 'checked' : 'insufficient', now, candidate.id, owner, body.version, owner, now, snapshot.revision));
  if (evidence) {
    statements.push(db.prepare('INSERT INTO source_records(id,owner_id,kind,reference,content_digest,revision,visibility,checked_at,metadata_json) SELECT ?,?,?,?,?,?,\'private\',?,? WHERE changes()=1')
      .bind(sourceId, owner, evidence.kind, evidence.reference.trim(), placement.review.draft_digest, snapshot.revision, now,
        canonical({verification: 'owner_attested', supports: evidence.supports.trim(), candidate_version: body.version + 1, fetched_by_agent: false})));
    statements.push(db.prepare('INSERT INTO candidate_sources(candidate_id,source_id,owner_id,supports) SELECT ?,?,?,? WHERE changes()=1').bind(candidate.id, sourceId, owner, evidence.supports.trim()));
  }
  const results = await db.batch(statements);
  requireValue(results[0].meta.changes === 1, 409, 'candidate_review_conflict');
  return candidateDetail(db, await candidateFor(db, candidate.id, owner), snapshot);
}
export async function exportCandidate(db, candidate, snapshot, version) {
  requireValue(Number.isSafeInteger(version) && version === candidate.version, 409, 'candidate_version_changed');
  const {candidate: view, evidence, references} = await candidateDetail(db, candidate, snapshot), placement = view.placement_view;
  const checked = placement.review_is_current;
  const lines = ['# ' + candidate.title, '', '> 私人知识整理稿 · 尚未入库或发布', '',
    '- 状态：' + candidateStatuses[candidate.status], '- Primary Domain：' + (placement.domain?.title || '待归类'),
    ...(placement.reading_labels?.length ? ['- ' + (placement.reading_manual ? '已选阅读入口' : '建议阅读入口') + '：' + placement.reading_labels.join(' · ')] : []),
    '- 目标文章：' + (placement.article ? '[' + placement.article.title + '](' + placement.article.url + ')' : '待正式提案决定'),
    '- 候选版本：v' + candidate.version, '- 原始知识快照：' + (candidate.source_revision || '未知'),
    '- 内容选择：' + (placement.selection_is_current ? '已选择本版内容，尚未授权公开' : checked ? '保留历史整理记录' : '尚未整理成稿'), '',
    '## 整理正文', '', knowledgeOnlyNote(candidate.draft_markdown), '', '## 参考资料（选填）', '',
    ...references.map(reference => '- ' + reference),
    ...(evidence ? ['- 历史参考：' + evidence.reference] : []), '',
    ...(placement.organization.advice || placement.organization.status !== 'fits' ? [architectureDiscussion(candidate, placement.organization), ''] : []),
    '正式提案仍需检查 Topic、关系、完整文件差异及公开范围。此导出不会修改 GitHub。', ''];
  return new Response(lines.join('\n'), {headers: {'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Disposition': 'attachment; filename="atlas-candidate-' + candidate.id + '-v' + candidate.version + '.md"'}});
}
