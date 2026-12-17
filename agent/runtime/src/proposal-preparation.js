import {correctedParagraph, conflictSchema} from './conflicts.js';
import {withReadingEntries} from './reading-entries.js';
import {classifyReading} from './reading-classification.js';
import {marked} from 'marked';
import {ApiError, canonical, epoch, exactKeys, hex40, json, readJSONRequest, record, requireValue, sha256, text} from './common.js';
import {candidateDetail, candidateFor} from './candidate-review.js';
import {proposalInput, narratives} from './proposal-context.js';
export {narratives} from './proposal-context.js';
import {callMeteredModel, modelConfiguration} from './model.js';
import {hasWorkflowContent, knowledgeOnlyNote} from './article-body.js';
import {selectedMaterial} from './candidate-selection.js';
import {assessmentSchema, newArticleSchema, comparisonArticles, decidePlacement, newArticleFiles} from './article-placement.js';

const rules = ['ARCHITECTURE.md', 'AGENT_ARCHITECTURE.md', 'CONTENT_WORKFLOW.md', 'CONTENT_STYLE_GUIDE.md', 'CONTENT_CHANGE_POLICY.md', 'ARTICLE_PLACEMENT_STANDARD.md'];
const resultSchema = {type: 'object', additionalProperties: false, required: ['decision', 'narrative', 'addition_markdown', 'reason', 'editorial_notes', 'assessment', 'new_article','conflict_review'], properties: {
  decision: {type: 'string', enum: ['extend','correct', 'new_article', 'duplicate', 'needs_review']}, narrative: {type: 'string', enum: Object.keys(narratives)},
  addition_markdown: {type: 'string'}, reason: {type: 'string'}, editorial_notes: {type: 'string'},
  conflict_review: conflictSchema, assessment: assessmentSchema, new_article: newArticleSchema,
}};
// Old snapshots can still be reviewed without reference to v0.4-only fields.
function responseSchema(snapshot) {
  const domains = snapshot.architecture?.reading_domains;
  if (!domains) return resultSchema;
  return {...resultSchema, required: [...resultSchema.required, 'reading_domains'],
    properties: {...resultSchema.properties, reading_domains: {type:'array', items:{type:'string', enum:domains.map(d=>d.id)}}}};
}

function readingReview(snapshot, article, placement, value) {
  const domains = snapshot.architecture?.reading_domains;
  if (!domains || ['industry','reference'].includes(article.primary_domain)) return {};
  const prior = domains.filter(d=>d.entries.some(e=>e.article===article.id)).map(d=>d.id);
  // Suggestions may add a route. Removing a curated route always requires an explicit edit.
  const manual = placement.reading_manual === true;
  const ids = manual ? placement.reading_domains : [...new Set([...prior, ...(value.reading_domains || [])])];
  if (!manual && !ids.length && value.reading_domains === undefined) return {}; // historic model responses
  requireValue(Array.isArray(ids) && ids.length && ids.every(id=>domains.some(d=>d.id===id)) &&
    new Set(ids).size === ids.length, 409, 'invalid_reading_domains');
  return {reading_domains:ids, previous_reading_domains:prior,
    reading_labels:domains.map(({id,name,en})=>({id,name,en}))};
}

const current = (snapshot, sync) => snapshot && sync && !sync.error_code && !sync.lock_token && sync.checked_at >= epoch() - 60 &&
  sync.repo_head === snapshot.revision && sync.published_revision === snapshot.revision;
const syncRow = db => db.prepare('SELECT * FROM runtime_sync WHERE id=1').first();

async function verifiedContext(snapshot) {
  const files = snapshot.proposal_context;
  requireValue(record(files) && Object.keys(files).length > 5 && Object.keys(files).length <= 32 &&
    rules.every(name => text(files[name], 100000)) && text(files['content/manifest.json'], 100000), 409, 'proposal_rules_unavailable');
  const digests = {};
  for (const [name, body] of Object.entries(files)) {
    requireValue(typeof body === 'string', 409, 'proposal_rules_unavailable'); digests[name] = await sha256(body);
  }
  requireValue(await sha256(canonical(digests)) === snapshot.contract_digest, 409, 'proposal_contract_changed');
  return files;
}

export function checkAddition(markdown) {
  requireValue(text(markdown, 12000), 502, 'invalid_proposal_output');
  requireValue(!hasWorkflowContent(markdown), 502, 'proposal_workflow_content');
  const tokens = marked.lexer(markdown);
  marked.walkTokens(tokens, token => {
    requireValue(token.type !== 'html' && !(token.type === 'heading' && token.depth === 1), 502, 'unsafe_proposal_content');
    if (['link', 'image'].includes(token.type)) {
      const href = token.href.replace(/[\u0000-\u0020]/g, '');
      requireValue(!href.includes('\\') && !href.startsWith('//') && !/^(?!https?:)[a-z][a-z0-9+.-]*:/i.test(href), 502, 'unsafe_proposal_content');
    }
  });
}

export async function proposalDetail(db, owner, id, version, snapshot, sync) {
  const query = 'SELECT * FROM proposal_versions WHERE proposal_id=? AND owner_id=?';
  const row = version === null ? await db.prepare(query + ' ORDER BY proposal_version DESC LIMIT 1').bind(id, owner).first() :
    await db.prepare(query + ' AND proposal_version=?').bind(id, owner, version).first();
  requireValue(row, 404, 'proposal_not_found');
  const proposal = JSON.parse(row.envelope_json), review = JSON.parse(proposal.publication.review_note);
  const {patch_digest, ...unsigned} = proposal;
  requireValue(patch_digest === row.patch_digest && await sha256(canonical(unsigned)) === patch_digest &&
    proposal.base_commit === row.base_commit && proposal.contract_digest === row.contract_digest &&
    proposal.proposal_version === row.proposal_version && proposal.proposal_id === row.proposal_id, 503, 'proposal_integrity_failed');
  const files = [];
  for (const file of proposal.file_changes) {
    const before = review.file_bases ? review.file_bases.find(b => b.path === file.path)?.before_utf8 :
      review.operation === 'correct_article' ? review.before_utf8 : file.after_utf8.slice(0, review.before_characters);
    requireValue((before === null ? null : typeof before === 'string' ? await sha256(before) : undefined) === file.before_sha256, 503, 'proposal_integrity_failed');
    files.push({path: file.path, before_utf8: before, after_utf8: file.after_utf8,
      addition: !file.path.endsWith('.md') ? '' : review.operation === 'correct_article' ? review.replacement : file.after_utf8.slice(before?.length || 0)});
  }
  const candidate = await db.prepare('SELECT version,status,placement_json FROM knowledge_candidates WHERE id=? AND owner_id=?').bind(review.candidate_id, owner).first();
  const versionNumber=proposal.proposal_version;
  const stale = !current(snapshot, sync) || snapshot.contract_digest !== proposal.contract_digest || snapshot.revision !== proposal.base_commit ||
    !candidate || (JSON.parse(candidate.placement_json).held_through_version || 0) >= versionNumber || candidate.version !== review.candidate_version || candidate.status !== 'ready';
  return {proposal, review, files, stale, status: 'private_draft', publishable: false,
    checks: {exact_append: review.operation !== 'extend_article' ? 'not_applicable' : 'passed', envelope: 'prepared_v1', repository_build: 'not_run', semantic_validation: 'not_run',
      technical_review: proposal.material_selection ? 'not_requested' : 'pending', editorial_review: 'pending', public_scope_review: 'pending'},
    versions: (await db.prepare('SELECT proposal_version,created_at FROM proposal_versions WHERE proposal_id=? AND owner_id=? ORDER BY proposal_version DESC LIMIT 20').bind(id, owner).all()).results};
}

export async function prepareProposal({body, candidate, owner, env, snapshot, synchronize, fetchImpl}) {
  requireValue(exactKeys(body, ['request_id', 'candidate_version', 'snapshot_revision', 'regenerate', 'release_scope', 'reading_only']) &&
    (body.reading_only === undefined || typeof body.reading_only === 'boolean') &&
    (body.regenerate === undefined || typeof body.regenerate === 'boolean') &&
    (body.release_scope === undefined || ['open_pr', 'merge_and_deploy'].includes(body.release_scope)) &&
    typeof body.request_id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(body.request_id) &&
    Number.isSafeInteger(body.candidate_version) && body.candidate_version > 0 && hex40(body.snapshot_revision), 400, 'invalid_proposal_request');
  const db = env.DB, now = epoch(), requestId = body.request_id;
  const inputDigest = await sha256(canonical({kind: 'proposal_preparation', candidate_id: candidate.id, ...body}));
  const existing = await db.prepare('SELECT * FROM runtime_requests WHERE id=? AND owner_id=? AND session_id=?').bind(requestId, owner, candidate.session_id).first();
  if (existing) {
    requireValue(existing.input_digest === inputDigest, 409, 'request_id_reused');
    if (existing.status === 'completed') return JSON.parse(existing.response_json);
    throw new ApiError(409, existing.status === 'failed' ? existing.error_code : 'request_in_progress');
  }
  requireValue(candidate.version === body.candidate_version, 409, 'candidate_version_changed');
  requireValue(snapshot?.revision === body.snapshot_revision && current(snapshot, await syncRow(db)), 409, 'proposal_sync_required');
  const files = await verifiedContext(snapshot);
  const detail = await candidateDetail(db, candidate, snapshot), placement = detail.candidate.placement_view, evidence = detail.evidence;
  requireValue(!placement.organization.blocks_proposal, 409, 'proposal_placement_review_required');
  const selection = placement.selection_is_current ? await selectedMaterial(candidate, snapshot) : null;
  requireValue(candidate.status === 'ready' && (selection || placement.review_is_current && evidence && ['official', 'paper', 'experience'].includes(evidence.kind)), 409,
    JSON.parse(candidate.placement_json).material_mode === 'owner_selected' ? 'proposal_content_required' : 'proposal_evidence_required');
  let article = snapshot.articles.find(a => a.id === placement.article?.id && a.primary_domain === placement.domain?.id);
  requireValue((article && /^[a-z0-9][a-z0-9_-]*\.md$/.test(article.file)) || selection && placement.domain, 409, 'proposal_existing_article_required');
  const source = JSON.parse(candidate.placement_json), attestation = source.review;
  const readingOnly = body.reading_only === true;
  if (readingOnly) requireValue(snapshot.architecture.reading_domains && selection && article && source.owner_edited &&
    source.article_id === article.id && source.reading_manual === true && !['industry','reference'].includes(article.primary_domain),
  409, 'proposal_reading_target_required');
  if (!selection) {
  const draftDigest = await sha256(canonical({title: candidate.title, markdown: candidate.draft_markdown,
    article_id: article.id, primary_domain: article.primary_domain, snapshot_revision: attestation.snapshot_revision}));
  requireValue(draftDigest === evidence.content_digest && draftDigest === attestation.draft_digest &&
    evidence.revision === attestation.snapshot_revision && evidence.metadata.candidate_version === candidate.version &&
    evidence.metadata.verification === 'owner_attested', 409, 'proposal_evidence_required');
  }
  const routing = classifyReading(snapshot, candidate, source);
  const local = readingOnly || routing.needs_review;
  const config = modelConfiguration(env, 'proposal');
  requireValue(local || config.ready, 409, 'proposal_model_required');
  const catalog = local ? [] : (await db.prepare("SELECT id,title FROM knowledge_candidates WHERE owner_id=? AND status!='dismissed' ORDER BY updated_at DESC LIMIT 30").bind(owner).all()).results;
  const input = local ? {reading_only:readingOnly, article_id:article?.id || null, reading_domains:routing.reading_domains,
    revision:snapshot.revision, contract:snapshot.contract_digest} : proposalInput({files, candidate, evidence: selection ? null : evidence, selection, article, snapshot, catalog});
  const reuseKey = await sha256(canonical({kind: 'proposal_preparation_v2', candidate_id: candidate.id,
    candidate_version: candidate.version, release_scope: body.release_scope || 'merge_and_deploy', input, provider: config.provider, model: env.MODEL_NAME}));
  const reusable = await db.prepare("SELECT status,response_json,error_code FROM runtime_requests WHERE owner_id=? AND session_id=? AND json_extract(response_json,'$.reuse_key')=? ORDER BY rowid DESC LIMIT 1")
    .bind(owner, candidate.session_id, reuseKey).first();
  if (reusable && !body.regenerate) {
    if (reusable.status === 'completed') return {...JSON.parse(reusable.response_json), reused: true};
    if (['pending','processing'].includes(reusable.status)) throw new ApiError(409, 'request_outcome_unknown');
  }
  const reservation = local ? 0 : new TextEncoder().encode(input.instructions + input.input).length + config.outputTokens + 1024;
  requireValue(local || (reservation <= 150000 && reservation <= config.tokenLimit), 413, 'proposal_context_too_large');
  let claim;
  try {
    claim = await db.batch([
      db.prepare("INSERT INTO runtime_requests(id,owner_id,session_id,input_digest,status,response_json,created_at,updated_at) VALUES(?,?,?,?,'pending',?,?,?)").bind(requestId, owner, candidate.session_id, inputDigest, canonical({kind: 'proposal_preparation', candidate_id: candidate.id, reuse_key: reuseKey}), now, now),
      db.prepare("UPDATE sessions SET active_request_id=?,lease_until=? WHERE id=? AND owner_id=? AND status='active' AND (active_request_id IS NULL OR lease_until<=?) RETURNING id")
        .bind(requestId, now + 120, candidate.session_id, owner, now),
    ]);
  } catch {throw new ApiError(409, 'request_in_progress');}
  if (!claim[1].results.length) {
    await db.prepare("UPDATE runtime_requests SET status='failed',error_code='session_busy' WHERE id=? AND owner_id=?").bind(requestId, owner).run();
    throw new ApiError(409, 'session_busy');
  }
  try {
    let value, decision, usage = null;
    if (routing.needs_review) {
      value = {decision:'needs_review', reason:routing.reason, editorial_notes:''};
      decision = {decision:value.decision, article};
    } else if (readingOnly) {
      // This explicit route never asks a provider to rewrite existing material.
      value = {decision:'reading_entries', narrative:'reference', reason:'按本人选择调整阅读入口，保留文章与已有章节。', editorial_notes:''};
      decision = {decision:value.decision, article};
    } else {
      const day = new Date(now * 1000).toISOString().slice(0, 10);
      // Pre-create zero usage so the first call obeys the same cap as subsequent calls.
      await db.prepare('INSERT OR IGNORE INTO usage_daily(owner_id,day,calls,reserved_tokens) VALUES(?,?,0,0)').bind(owner, day).run();
      const budget = await db.prepare('UPDATE usage_daily SET calls=calls+1,reserved_tokens=reserved_tokens+? WHERE owner_id=? AND day=? AND calls<? AND reserved_tokens+?<=? RETURNING calls')
        .bind(reservation, owner, day, config.callLimit, reservation, config.tokenLimit).first();
      requireValue(budget, 429, 'daily_model_budget_exceeded');
      await db.prepare("UPDATE runtime_requests SET status='processing' WHERE id=? AND owner_id=?").bind(requestId, owner).run();
      const response = await callMeteredModel({db, owner, requestId, day, reservation, env, config, input, fetchImpl,
        output: {schema: responseSchema(snapshot), name: 'atlas_private_proposal'}});
      value = response.value;
      usage = response.usage;
      requireValue(exactKeys(value, ['decision', 'narrative', 'addition_markdown', 'reason', 'editorial_notes', 'assessment', 'new_article','conflict_review','reading_domains']) &&
        [5,7,8].includes(Object.keys(value).filter(k=>k!=='reading_domains').length) &&
        ['extend','correct', 'new_article', 'duplicate', 'needs_review'].includes(value.decision) && Object.hasOwn(narratives, value.narrative) &&
        typeof value.addition_markdown === 'string' && value.addition_markdown.length <= 12000 && text(value.reason, 3000) && text(value.editorial_notes, 4000), 502, 'invalid_proposal_output');
      if (value.reading_domains !== undefined) {
        const ids = value.reading_domains;
        requireValue(Array.isArray(ids) && new Set(ids).size === ids.length &&
          ids.every(id=>snapshot.architecture.reading_domains?.some(d=>d.id===id)),502,'invalid_proposal_output');
      }
      decision = decidePlacement(value, {snapshot, candidate, article, compared: comparisonArticles(snapshot, candidate, article)});
      if (snapshot.architecture.reading_domains && decision.decision === 'new_article' &&
          placement.domain.id !== 'industry' && !source.reading_manual && !value.reading_domains?.length) {
        decision = {decision:'needs_review',reason:'新文章尚无可确认的阅读入口，先保留私人材料。'};
      }
      value.decision = decision.decision;
      if (decision.reason) value.reason = decision.reason;
      if (['extend','correct'].includes(value.decision)) article = decision.article;
    }
    const latest = await synchronize(env, true), sync = await syncRow(db);
    requireValue(current(latest, sync) && latest.revision === snapshot.revision && latest.contract_digest === snapshot.contract_digest, 409, 'proposal_base_changed');
    const statements = [db.prepare('INSERT INTO runtime_commit_guards(request_id,valid) SELECT ?,CASE WHEN active_request_id=? AND lease_until>=? AND EXISTS(SELECT 1 FROM knowledge_candidates WHERE id=? AND owner_id=? AND version=? AND status=\'ready\') AND EXISTS(SELECT 1 FROM knowledge_snapshots WHERE status=\'active\' AND revision=? AND contract_digest=?) AND EXISTS(SELECT 1 FROM runtime_sync WHERE id=1 AND repo_head=? AND published_revision=? AND error_code IS NULL AND lock_token IS NULL) THEN 1 ELSE 0 END FROM sessions WHERE id=? AND owner_id=?')
      .bind(requestId, requestId, epoch(), candidate.id, owner, candidate.version, snapshot.revision, snapshot.contract_digest, snapshot.revision, snapshot.revision, candidate.session_id, owner)];
    let result = {kind: 'proposal_preparation', candidate_id: candidate.id, reuse_key: reuseKey, candidate_version: candidate.version, snapshot_revision: snapshot.revision, contract_digest: snapshot.contract_digest, model_name: env.MODEL_NAME || '', model_provider: env.MODEL_PROVIDER || '', model_usage: usage, decision: value.decision, reason: value.reason, editorial_notes: value.editorial_notes};
    if (decision.article) result.existing_article = {id: decision.article.id, title: decision.article.title};
    if (value.conflict_review && decision.article && typeof value.conflict_review.original==='string' && decision.article.markdown.includes(value.conflict_review.original)) result.conflict_review = value.conflict_review;
    if (['reading_entries','extend','correct','new_article'].includes(value.decision)) {
      const correcting = value.decision === 'correct';
      if (!readingOnly) {
        if (!correcting) value.addition_markdown = knowledgeOnlyNote(value.addition_markdown);
        checkAddition(value.addition_markdown);
        requireValue(!value.addition_markdown.includes(candidate.id) && !value.addition_markdown.includes(candidate.session_id) &&
          !snapshot.articles.some(a => a.markdown.normalize('NFKC').includes(value.addition_markdown.trim().normalize('NFKC'))), 502, 'proposal_duplicate_or_private_content');
      }
      const isNew = value.decision === 'new_article';
      if (isNew) requireValue(!JSON.stringify(value.new_article).includes(candidate.id) && !JSON.stringify(value.new_article).includes(candidate.session_id), 502, 'proposal_duplicate_or_private_content');
      const created = isNew ? await newArticleFiles(value.new_article, placement.domain.id, value.addition_markdown, snapshot) : null;
      if (created) article = created.article;
      const before = isNew ? '' : article.markdown;
      requireValue(isNew || await sha256(before) === article.content_digest && before.length < 120000, 409, 'proposal_before_changed');
      // A correction is a single verified replacement against this exact before-image.
      const after = readingOnly ? before : created ? created.files[0].after_utf8 : correcting ? correctedParagraph(before,value.conflict_review.original,value.addition_markdown) : before + (before.endsWith('\n') ? '\n' : '\n\n') + value.addition_markdown.trim() + '\n';
      requireValue(typeof after==='string',409,'proposal_before_changed');
      const operation = readingOnly ? 'reading_entries' : isNew ? 'new_article' : correcting ? 'correct_article' : 'extend_article';
      const reading = readingReview(snapshot, article, source, value);
      const baseFiles = readingOnly ? [] : created ? created.files :
        [{path:'content/' + article.file, before_utf8:before, before_sha256:await sha256(before), after_utf8:after}];
      const changes = await withReadingEntries(baseFiles, snapshot, article.id, reading.reading_domains);
      requireValue(changes.length, 409, 'reading_entries_unchanged');
      const domain = snapshot.domains.find(d=>d.id===article.primary_domain);
      const version = (await db.prepare('SELECT COALESCE(MAX(proposal_version),0)+1 AS n FROM proposal_versions WHERE proposal_id=? AND owner_id=?').bind(candidate.id, owner).first()).n;
      const review = {operation, article_title:article.title, ...reading, ...(correcting && changes.length===1 ? {before_utf8:before} : {}),
        ...(correcting ? {original:value.conflict_review.original, replacement:value.addition_markdown} : {}), candidate_id: candidate.id, candidate_version: candidate.version, article_id: article.id,
        primary_domain: article.primary_domain, primary_domain_title: domain.name || domain.title || domain.id, narrative: value.narrative, narrative_title: readingOnly ? '仅调整阅读入口' : narratives[value.narrative],
        before_characters: before.length, source_verification: selection ? 'not_requested' : 'owner_attested', fetched_by_agent: false,
        editorial_notes: value.editorial_notes, reason: value.reason, topic_assignment: isNew ? 'derived_article' : 'unchanged', graph_changes: isNew ? 'additive' : 'none',
        ...(value.assessment ? {assessment: value.assessment} : {}),
        ...(created ? {new_article:value.new_article} : {}),
        ...(readingOnly || created || changes.length > 1 ? {file_bases:changes.map(({path,before_utf8})=>({path,before_utf8}))} : {}),
        validation: 'private_draft_requires_repository_build_and_owner_review'};
      const envelope = {schema_version: 1, proposal_id: candidate.id, proposal_version: version, base_commit: snapshot.revision,
        published_revision: snapshot.revision, index_revision: snapshot.revision, contract_digest: snapshot.contract_digest,
        candidate_ids: [candidate.id], summary: readingOnly ? '调整阅读入口 · ' + article.title : correcting ? '局部纠错 · '+article.title : isNew ? '新文章：' + article.title : '为《' + article.title + '》补充：' + candidate.title,
        intents: [{kind: operation, target_id: article.id, reason: value.reason}],
        ...(selection ? {material_selection: selection} : {}),
        evidence: selection ? [] : [{source_id: evidence.id, kind: evidence.kind, reference: evidence.reference,
          checked_at: new Date(evidence.checked_at * 1000).toISOString().replace('.000Z', 'Z'),
          verification: evidence.kind === 'experience' ? 'owner_experience' : 'verified', visibility: 'private', supports: [evidence.metadata.supports]}],
        file_changes: changes.map(({path,before_sha256,after_utf8})=>({path,before_sha256,after_utf8})),
        publication: {visibility: 'public', release_scope: body.release_scope || 'merge_and_deploy', review_note: canonical(review)}};
      envelope.patch_digest = await sha256(canonical(envelope));
      const encoded = canonical(envelope);
      requireValue(new TextEncoder().encode(encoded).length < 300000, 413, 'proposal_too_large');
      statements.push(db.prepare("INSERT OR IGNORE INTO change_proposals(id,owner_id,status,created_at,updated_at) VALUES(?,?,'draft',?,?)").bind(candidate.id, owner, now, now),
        db.prepare('INSERT INTO proposal_versions(proposal_id,proposal_version,owner_id,schema_version,patch_digest,base_commit,contract_digest,release_scope,envelope_json,created_at) VALUES(?,?,?,1,?,?,?,?,?,?)')
          .bind(candidate.id, version, owner, envelope.patch_digest, snapshot.revision, snapshot.contract_digest, envelope.publication.release_scope, encoded, now),
        db.prepare('INSERT INTO proposal_candidates(proposal_id,proposal_version,candidate_id,owner_id) VALUES(?,?,?,?)').bind(candidate.id, version, candidate.id, owner));
      result = {...result, proposal_id: candidate.id, proposal_version: version};
    }
    if (!result.proposal_version) {
      // Make superseded versions ineligible even in another open tab.
      statements.push(db.prepare("UPDATE knowledge_candidates SET placement_json=json_set(placement_json,'$.held_through_version',(SELECT COALESCE(MAX(proposal_version),0) FROM proposal_versions WHERE proposal_id=? AND owner_id=?),'$.last_conflict',json(?)) WHERE id=? AND owner_id=? AND version=?")
        .bind(candidate.id,owner,canonical(value.decision==='needs_review' && result.conflict_review ? {...result.conflict_review,revision:snapshot.revision} : null),candidate.id,owner,candidate.version));
    } else {
      statements.push(db.prepare("UPDATE knowledge_candidates SET placement_json=json_remove(placement_json,'$.last_conflict') WHERE id=? AND owner_id=?").bind(candidate.id,owner));
    }
    statements.push(db.prepare("UPDATE runtime_requests SET status='completed',response_json=?,updated_at=? WHERE id=? AND owner_id=?").bind(canonical(result), epoch(), requestId, owner),
      db.prepare('UPDATE sessions SET active_request_id=NULL,lease_until=NULL WHERE id=? AND owner_id=? AND active_request_id=?').bind(candidate.session_id, owner, requestId),
      db.prepare('DELETE FROM runtime_commit_guards WHERE request_id=?').bind(requestId));
    await db.batch(statements); return result;
  } catch (error) {
    const code = error instanceof ApiError ? error.code : 'proposal_preparation_failed';
    await db.batch([db.prepare("UPDATE runtime_requests SET status='failed',error_code=?,updated_at=? WHERE id=? AND owner_id=?").bind(code, epoch(), requestId, owner),
      db.prepare('UPDATE sessions SET active_request_id=NULL,lease_until=NULL WHERE id=? AND owner_id=? AND active_request_id=?').bind(candidate.session_id, owner, requestId)]);
    throw error instanceof ApiError ? error : new ApiError(502, code);
  }
}

export async function proposalRoute({request, env, owner, pathname, searchParams, synchronize, fetchImpl, validation}) {
  const candidateRoute = pathname.match(/^\/api\/candidates\/([a-f0-9-]{36})\/proposals$/);
  const proposalRoute = pathname.match(/^\/api\/proposals\/([a-f0-9-]{36})(\/export)?$/);
  if (!candidateRoute && !proposalRoute) return null;
  const db = env.DB, snapshot = await synchronize(env, request.method === 'POST');
  if (candidateRoute) {
    const candidate = await candidateFor(db, candidateRoute[1], owner);
    if (request.method === 'POST') {
      const result = await prepareProposal({body: await readJSONRequest(request), candidate, owner, env, snapshot, synchronize, fetchImpl});
      // The paid generation result is already durable. A failed check dispatch
      // must never turn it into a lost/failed model call or cause regeneration.
      if (result.proposal_version && validation) {
        try {result.validation = await validation.start(env, owner, result.proposal_id, result.proposal_version);}
        catch {result.validation = {enabled: true, status: 'unavailable', retryable: false};}
      }
      return json(result);
    }
    if (request.method === 'GET') {
      const requestId = searchParams.get('request_id');
      if (requestId) {
        requireValue(/^[a-f0-9-]{36}$/.test(requestId), 400, 'invalid_request_id');
        const prior = await db.prepare('SELECT r.status,r.response_json,r.error_code,s.active_request_id,s.lease_until FROM runtime_requests r JOIN sessions s ON s.id=r.session_id WHERE r.id=? AND r.owner_id=? AND r.session_id=?').bind(requestId, owner, candidate.session_id).first();
        requireValue(prior, 404, 'request_not_found');
        const result = prior.status === 'completed' ? JSON.parse(prior.response_json) : null;
        if (result) requireValue(result.kind === 'proposal_preparation' && result.candidate_id === candidate.id, 404, 'request_not_found');
        const unknown = ['pending', 'processing'].includes(prior.status) && (prior.active_request_id !== requestId || prior.lease_until < epoch());
        return json({request: {status: unknown ? 'failed' : prior.status, error_code: unknown ? 'request_outcome_unknown' : prior.error_code, result}});
      }
      const savedResult = await db.prepare("SELECT response_json FROM runtime_requests WHERE owner_id=? AND session_id=? AND status='completed' AND json_extract(response_json,'$.kind')='proposal_preparation' AND json_extract(response_json,'$.candidate_id')=? AND json_extract(response_json,'$.candidate_version')=? AND json_extract(response_json,'$.snapshot_revision')=? AND json_extract(response_json,'$.contract_digest')=? AND json_extract(response_json,'$.model_name')=? AND json_extract(response_json,'$.model_provider')=? ORDER BY rowid DESC LIMIT 1")
        .bind(owner, candidate.session_id, candidate.id, candidate.version, snapshot?.revision || '', snapshot?.contract_digest || '', env.MODEL_NAME || '', env.MODEL_PROVIDER || '').first();
      return json({candidate_version: candidate.version, snapshot_revision: snapshot?.revision,
        saved_result: savedResult ? JSON.parse(savedResult.response_json) : null,
        latest: (await db.prepare('SELECT proposal_version FROM proposal_versions WHERE proposal_id=? AND owner_id=? ORDER BY proposal_version DESC LIMIT 1').bind(candidate.id, owner).first())?.proposal_version || null});
    }
  }
  if (proposalRoute && request.method === 'GET') {
    const raw = searchParams.get('version'), version = raw === null ? null : Number(raw);
    requireValue(version === null || Number.isSafeInteger(version) && version > 0 && version <= 1000000, 400, 'invalid_proposal_version');
    const detail = await proposalDetail(db, owner, proposalRoute[1], version, snapshot, await syncRow(db));
    if (proposalRoute[2]) return new Response(JSON.stringify(detail.proposal, null, 2) + '\n', {headers: {
      'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      'Content-Disposition': 'attachment; filename="atlas-proposal-' + proposalRoute[1] + '-v' + detail.proposal.proposal_version + '.json"'}});
    return json(validation ? await validation.decorate(env, owner, detail) : detail);
  }
  throw new ApiError(405, 'method_not_allowed');
}
