import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {publicationFixture} from './publication-helpers.js';
import {hash} from './helpers.js';

const route = h => '/api/candidates/' + h.candidate;
const detail = async h => (await h.request(route(h))).data;
async function advance(h, revision = 'b'.repeat(40)) {
  h.world.main = revision; h.world.snapshot.revision = revision;
  assert.equal((await h.sync()).status, 200);
}
async function legacy(h) {
  const candidate = (await detail(h)).candidate, placement = JSON.parse(candidate.placement_json);
  delete placement.review.basis;
  await h.db.prepare('UPDATE knowledge_candidates SET placement_json=? WHERE id=?').bind(JSON.stringify(placement), h.candidate).run();
}
const generate = h => h.request(route(h) + '/proposals', {method: 'POST', body: {
  request_id: randomUUID(), candidate_version: 2, snapshot_revision: h.world.snapshot.revision, release_scope: 'open_pr'}});

for (const old of [false, true]) test((old ? 'legacy' : 'new') + ' source review survives code-only updates in detail, session and export without mutations or billing', async t => {
  const h = await publicationFixture(t), original = await detail(h);
  if (old) await legacy(h);
  const stored = await h.db.prepare('SELECT placement_json,version FROM knowledge_candidates WHERE id=?').bind(h.candidate).first();
  const records = await h.db.prepare('SELECT COUNT(*) n FROM source_records').first();
  await advance(h);
  const current = await detail(h);
  assert.equal(current.candidate.placement_view.review_is_current, true);
  assert.equal(current.candidate.placement_view.source_is_current, false); // Provenance stays exact.
  assert.equal(current.evidence.id, original.evidence.id);
  assert.equal((await h.request('/api/sessions/' + h.sessionId)).data.candidates[0].placement_view.review_is_current, true);
  const exported = (await h.request(route(h) + '/export?version=2')).data;
  assert.match(exported, /保留历史整理记录/);
  assert.match(exported, /历史参考：Private source record must not be published/);
  assert.deepEqual(await h.db.prepare('SELECT placement_json,version FROM knowledge_candidates WHERE id=?').bind(h.candidate).first(), stored);
  assert.deepEqual(await h.db.prepare('SELECT COUNT(*) n FROM source_records').first(), records);
  assert.equal(h.world.modelCalls.length, 1);
  // Reading reviews never re-authorizes an existing draft on a new base.
  const proposal = (await h.request('/api/proposals/' + h.candidate + '?version=1')).data;
  assert.equal(proposal.stale, true);
  assert.equal((await h.start()).status, 409);
  assert.equal((await h.db.prepare('SELECT COUNT(*) n FROM approvals').first()).n, 0);
});

test('an unchanged save retains a legacy attestation and a new proposal uses the current base with the original evidence digest', async t => {
  const h = await publicationFixture(t); await legacy(h); await advance(h);
  const c = await detail(h), placement = JSON.parse(c.candidate.placement_json);
  const saved = await h.request(route(h), {method: 'PATCH', body: {version: 2, snapshot_revision: h.world.snapshot.revision,
    title: c.candidate.title, draft_markdown: c.candidate.draft_markdown, primary_domain: placement.primary_domain,
    article_id: placement.article_id, status: 'ready', evidence: {kind: c.evidence.kind, reference: c.evidence.reference,
      supports: c.evidence.metadata.supports, owner_confirmed: true}}});
  assert.equal(saved.data.unchanged, true); assert.equal(saved.data.candidate.version, 2);
  assert.equal(saved.data.evidence.id, c.evidence.id);
  const next = await generate(h); assert.equal(next.status, 200, JSON.stringify(next.data));
  assert.equal(next.data.proposal_version, 2); assert.equal(h.world.modelCalls.length, 2);
  const proposal = (await h.request('/api/proposals/' + h.candidate + '?version=2')).data;
  assert.equal(proposal.proposal.base_commit, h.world.main); assert.equal(proposal.stale, false);
  assert.equal((await h.db.prepare('SELECT COUNT(*) n FROM approvals').first()).n, 0);
  assert.equal((await h.db.prepare('SELECT COUNT(*) n FROM jobs').first()).n, 0);
});

for (const old of [false, true]) test((old ? 'legacy' : 'new') + ' review invalidates on relevant article or contract changes before any paid model call', async t => {
  const h = await publicationFixture(t);
  if (old) await legacy(h);
  const original = structuredClone(h.world.snapshot), article = h.world.snapshot.articles.find(a => a.id === h.article.id);
  article.markdown += '\nA changed reading basis.\n'; article.content_digest = hash(article.markdown);
  await advance(h);
  assert.equal((await detail(h)).candidate.placement_view.review_is_current, false);
  assert.equal((await generate(h)).data.error, 'proposal_evidence_required');
  h.world.snapshot = {...original, contract_digest: 'd'.repeat(64)}; await advance(h, 'c'.repeat(40));
  assert.equal((await detail(h)).candidate.placement_view.review_is_current, false);
  assert.equal(h.world.modelCalls.length, 1);
});

test('an unrelated article body update retains source review, but target identity changes require another review', async t => {
  const h = await publicationFixture(t), article = h.world.snapshot.articles.find(a => a.id !== h.article.id);
  article.markdown += '\nUnrelated synthetic detail.\n'; article.content_digest = hash(article.markdown); await advance(h);
  assert.equal((await detail(h)).candidate.placement_view.review_is_current, true);
  h.world.snapshot.articles.find(a => a.id === h.article.id).file = 'different-location.md'; await advance(h, 'c'.repeat(40));
  assert.equal((await detail(h)).candidate.placement_view.review_is_current, false);
  assert.equal((await generate(h)).data.error, 'proposal_evidence_required');
  assert.equal(h.world.modelCalls.length, 1);
});

for (const old of [false, true]) test((old ? 'missing legacy history requires review' : 'modern material records remain usable without retired snapshot payloads'), async t => {
  const h = await publicationFixture(t); if (old) await legacy(h); await advance(h);
  await h.db.prepare('DELETE FROM knowledge_snapshots WHERE revision=?').bind('a'.repeat(40)).run();
  assert.equal((await detail(h)).candidate.placement_view.review_is_current, !old);
  if (old) assert.equal((await generate(h)).data.error, 'proposal_evidence_required');
  assert.equal(h.world.modelCalls.length, 1);
});

test('a forged draft body with an unchanged version cannot reuse an attestation during preparation', async t => {
  const h = await publicationFixture(t); await advance(h);
  await h.db.prepare('UPDATE knowledge_candidates SET draft_markdown=? WHERE id=?').bind('Changed outside the review endpoint', h.candidate).run();
  assert.equal((await generate(h)).data.error, 'proposal_evidence_required');
  assert.equal(h.world.modelCalls.length, 1);
});
