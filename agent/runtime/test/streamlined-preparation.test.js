import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {publicationFixture} from './publication-helpers.js';

const requestBody = h => ({request_id: randomUUID(), candidate_version: 2, snapshot_revision: h.world.snapshot.revision, release_scope: 'open_pr'});
const generate = (h, extra = {}) => h.request('/api/candidates/' + h.candidate + '/proposals', {method: 'POST', body: {...requestBody(h), ...extra}});
test('preparation extracts current original rules, sends one article representation and excludes overlapping retrieval', async t => {
  const h = await publicationFixture(t), request = h.world.modelCalls[0].request;
  const fullRules = ['ARCHITECTURE.md','AGENT_ARCHITECTURE.md','CONTENT_WORKFLOW.md','CONTENT_STYLE_GUIDE.md','CONTENT_CHANGE_POLICY.md']
    .map(name => h.world.snapshot.proposal_context[name]).join('\n\n');
  assert(Buffer.byteLength(request.system) < Buffer.byteLength(fullRules) * 0.25);
  const data = JSON.parse(request.messages[0].content);
  assert.equal(data.target_article.markdown, h.article.markdown);
  assert.equal(data.target_article.text, undefined); assert.equal(data.target_article.sections, undefined);
  assert(data.related_knowledge.every(hit => hit.article_id !== h.article.id));
  assert(request.system.includes('共同语言与表达'));
  assert(request.system.includes('参考链接选填'));
  assert(request.system.includes('不因没有引用或未经外部核验而返回 needs_review'));
});

test('different request IDs reuse unchanged successful and needs-review results, while explicit regeneration is billed once', async t => {
  const h = await publicationFixture(t);
  const repeated = await generate(h); assert.equal(repeated.data.reused, true); assert.equal(repeated.data.proposal_version, 1);
  assert.equal(h.world.modelCalls.length, 1);
  h.world.modelResponse = {...h.world.modelResponse, decision: 'needs_review', addition_markdown: ''};
  const second = await generate(h, {regenerate: true}); assert.equal(second.data.decision, 'needs_review');
  const reopened = await h.request('/api/candidates/' + h.candidate + '/proposals');
  assert.equal(reopened.data.saved_result.decision, 'needs_review');
  assert.equal((await generate(h)).data.reused, true); assert.equal(h.world.modelCalls.length, 2);
  assert.equal((await h.db.prepare('SELECT COUNT(*) n FROM proposal_versions').first()).n, 1);
});

test('unchanged saves preserve candidate version, evidence and prepared results without billing', async t => {
  const h = await publicationFixture(t);
  const before = (await h.request('/api/candidates/' + h.candidate)).data;
  const saved = await h.request('/api/candidates/' + h.candidate, {method: 'PATCH', body: {version: 2,
    snapshot_revision: h.world.snapshot.revision, title: before.candidate.title, draft_markdown: before.candidate.draft_markdown,
    primary_domain: h.article.primary_domain, article_id: h.article.id, status: 'ready',
    evidence: {kind: before.evidence.kind, reference: before.evidence.reference, supports: before.evidence.metadata.supports, owner_confirmed: true}}});
  assert.equal(saved.data.unchanged, true); assert.equal(saved.data.candidate.version, 2);
  assert.equal((await generate(h)).data.reused, true); assert.equal(h.world.modelCalls.length, 1);
});

test('unverified source notes can be saved privately, and placeholder evidence fails before model execution', async t => {
  const h = await publicationFixture(t), candidate = (await h.request('/api/candidates/' + h.candidate)).data.candidate;
  const body = {version: 2, snapshot_revision: h.world.snapshot.revision, title: candidate.title, draft_markdown: candidate.draft_markdown,
    primary_domain: h.article.primary_domain, article_id: h.article.id, status: 'ready',
    evidence: {kind: 'experience', reference: 'test', supports: 'test', owner_confirmed: true}};
  assert.equal((await h.request('/api/candidates/' + h.candidate, {method: 'PATCH', body})).data.error, 'candidate_evidence_placeholder');
  body.status = 'drafting'; body.evidence = null;
  body.source_draft = {kind: 'official', reference: 'https://example.test/unread', supports: ''};
  const saved = await h.request('/api/candidates/' + h.candidate, {method: 'PATCH', body});
  assert.equal(saved.status, 200); assert.equal(saved.data.evidence, null);
  assert.equal(saved.data.candidate.placement_view.review_is_current, false);
  assert.equal(JSON.parse(saved.data.candidate.placement_json).source_draft.reference, body.source_draft.reference);
  assert.equal(h.world.modelCalls.length, 1);
});

test('known usage is settled on truncated output and remains visible without a pretend successful proposal', async t => {
  const h = await publicationFixture(t); h.world.modelStop = 'max_tokens';
  assert.equal((await generate(h, {regenerate: true})).data.error, 'model_output_truncated');
  const status = (await h.request('/api/status')).data;
  assert.equal(status.usage.calls, 2); assert.equal(status.usage.reserved_tokens, 200);
  const failed = await h.db.prepare("SELECT response_json FROM runtime_requests WHERE status='failed'").first();
  const usage = JSON.parse(failed.response_json).model_usage;
  assert.equal(usage.status, 'measured'); assert.equal(usage.input_tokens, 60); assert.equal(usage.output_tokens, 40);
  assert.equal((await h.db.prepare('SELECT COUNT(*) n FROM proposal_versions').first()).n, 1);
});
