import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {publicationFixture} from './publication-helpers.js';
import {ROOT} from './helpers.js';
import {knowledgeOnlyNote} from '../src/article-body.js';

test('Owner-selected material prepares a valid source-free proposal without claiming verification', async t => {
  const h = await publicationFixture(t, {}, {simple: true});
  const detail = (await h.request('/api/proposals/' + h.candidate + '?version=1')).data;
  assert.deepEqual(detail.proposal.evidence, []);
  assert.equal(detail.proposal.material_selection.kind, 'owner_selected');
  assert.equal(detail.review.source_verification, 'not_requested');
  assert.equal(detail.checks.technical_review, 'not_requested');
  const candidate = (await h.request('/api/candidates/' + h.candidate)).data;
  assert.equal(candidate.candidate.placement_view.selection_is_current, true);
  assert.equal(candidate.candidate.placement_view.review_is_current, false);
  assert.equal(candidate.candidate.evidence_status, 'insufficient');
  assert.equal(candidate.evidence, null);
  assert.equal((await h.db.prepare('SELECT COUNT(*) n FROM source_records').first()).n, 0);
  const input = JSON.parse(h.world.modelCalls[0].request.messages[0].content);
  assert.equal(input.evidence, null); assert.equal(input.material_selection.source_verification, 'not_requested');
  assert(h.world.modelCalls[0].request.system.includes('不因没有引用或未经外部核验而返回 needs_review'));
  const gate = spawnSync('python', ['-c', 'import json,sys; from agent.change_validation import validate_change_set; p=json.load(sys.stdin); print(validate_change_set(p,root=".",current_head=p["base_commit"]))'],
    {cwd: ROOT, input: JSON.stringify(detail.proposal), encoding: 'utf8'});
  assert.equal(gate.status, 0, gate.stdout + gate.stderr);
  assert.equal(h.world.modelCalls.length, 1); assert.equal(h.world.publication.writes.length, 0);
});

test('one content confirmation can complete the source-free PR/CI/merge/index flow without rebilling', async t => {
  const h = await publicationFixture(t, {}, {simple: true, releaseScope: 'merge_and_deploy'});
  assert.equal((await h.start({...h.body, content_confirmed: false})).status, 400);
  assert.equal(h.world.publication.writes.length, 0);
  assert.equal((await h.start()).data.status, 'pending');
  assert.equal((await h.start()).data.status, 'pending');
  h.world.publication.checks = 'success';
  assert.equal((await h.read()).data.status, 'deploying'); h.deploy();
  assert.equal((await h.read()).data.status, 'published');
  assert.equal(h.world.publication.writes.length, 4); assert.equal(h.world.modelCalls.length, 1);
  assert(!h.world.publication.writes.some(write => JSON.stringify(write.body).includes('owner_selected')));
});

test('optional links and unchanged material reuse do not create source attestations or new paid requests', async t => {
  const h = await publicationFixture(t, {}, {simple: true, references: ['https://reference.example.test/manual']});
  const detail = (await h.request('/api/candidates/' + h.candidate)).data, c = detail.candidate;
  const placement = JSON.parse(c.placement_json);
  const body = {version: c.version, snapshot_revision: detail.snapshot_revision, title: c.title, draft_markdown: c.draft_markdown,
    primary_domain: placement.primary_domain, article_id: placement.article_id, status: 'ready', evidence: null,
    inclusion_confirmed: true, references: detail.references};
  const saved = await h.request('/api/candidates/' + h.candidate, {method: 'PATCH', body});
  assert.equal(saved.status, 200); assert.equal(saved.data.unchanged, true); assert.equal(saved.data.candidate.version, c.version);
  assert.equal((await h.request('/api/candidates/' + h.candidate, {method: 'PATCH', body: {...body, references: ['https://user:secret@example.test']}})).status, 400);
  const next = await h.request('/api/candidates/' + h.candidate + '/proposals', {method: 'POST', body: {
    request_id: randomUUID(), candidate_version: c.version, snapshot_revision: detail.snapshot_revision, release_scope: 'open_pr'}});
  assert.equal(next.status, 200); assert.equal(next.data.reused, true); assert.equal(h.world.modelCalls.length, 1);
  assert.deepEqual(JSON.parse(h.world.modelCalls[0].request.messages[0].content).material_selection.references, detail.references);
  const exported = (await h.request('/api/candidates/' + h.candidate + '/export?version=' + c.version)).data;
  assert(exported.includes('https://reference.example.test/manual'));
  assert(exported.includes('已选择本版内容，尚未授权公开'));
});

test('editing selected material invalidates its exact version and never grants publication rights', async t => {
  const h = await publicationFixture(t, {}, {simple: true});
  const detail = (await h.request('/api/candidates/' + h.candidate)).data, c = detail.candidate, p = JSON.parse(c.placement_json);
  const changed = await h.request('/api/candidates/' + h.candidate, {method: 'PATCH', body: {version: c.version, snapshot_revision: detail.snapshot_revision,
    title: c.title, draft_markdown: 'Changed material.', primary_domain: p.primary_domain, article_id: p.article_id, status: 'drafting', evidence: null, references: []}});
  assert.equal(changed.status, 200); assert.equal(changed.data.candidate.placement_view.selection_is_current, false);
  assert.equal((await h.start()).status, 409); assert.equal(h.world.publication.writes.length, 0);
  assert.equal((await h.request('/api/candidates/' + h.candidate + '/proposals', {method: 'POST', body: {
    request_id: randomUUID(), candidate_version: changed.data.candidate.version, snapshot_revision: detail.snapshot_revision}})).data.error, 'proposal_content_required');
  assert.equal(h.world.modelCalls.length, 1);
});

test('standalone source-verification disclaimers disappear while actual scientific limits remain', () => {
  const knowledge = '## 控制原理\n\n状态反馈形成闭环。\n\n（控制部分为模型提供的通用工程解释，未经 Atlas 来源验证。）\n\n实验结果尚未经独立复现，时间偏移需要标定。';
  const cleaned = knowledgeOnlyNote(knowledge);
  assert(!cleaned.includes('未经 Atlas 来源验证'));
  assert(cleaned.includes('状态反馈形成闭环')); assert(cleaned.includes('尚未经独立复现，时间偏移需要标定'));
});
