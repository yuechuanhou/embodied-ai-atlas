import {test} from 'node:test';
import assert from 'node:assert/strict';
import {publicationFixture} from './publication-helpers.js';
import {hash} from './helpers.js';

const automatic = t => publicationFixture(t, {}, {releaseScope: 'merge_and_deploy', simple: true});

test('a missing merge revision recovers through the supported PR schema without republishing', async t => {
  const h = await automatic(t);
  await h.start();
  h.world.publication.checks = 'success';
  h.world.publication.pull = {merge_commit_sha: undefined};
  assert.equal((await h.read()).data.status, 'outcome_unknown');
  assert.equal((await h.read()).data.status, 'publication_merge_revision_invalid');
  const before = await h.db.prepare('SELECT id,result_json FROM jobs').first();
  assert.equal(JSON.parse(before.result_json).pending_action, 'merge');
  const writes = h.world.publication.writes.length;
  delete h.world.publication.pull;
  h.deploy();
  await h.sync();
  const result = await h.read();
  assert.equal(result.data.status, 'published', JSON.stringify(result.data));
  assert.equal(result.data.merge_revision, h.mergeSha);
  assert.equal(result.data.stale, false);
  const saved = await h.db.prepare('SELECT id,error_code,milestone FROM jobs').first();
  assert.equal(saved.id, before.id);
  assert.equal(saved.error_code, null);
  assert.equal(saved.milestone, 'indexed');
  const prReads = h.world.publication.reads.filter(r => r.path === '/pulls/41');
  assert.ok(prReads.length > 0);
  assert.ok(prReads.every(r => r.api_version === '2022-11-28'));
  assert.equal(h.world.publication.writes.length, writes);
  assert.equal(h.world.publication.writes.filter(w => w.path.endsWith('/merge')).length, 1);
  assert.equal(h.world.modelCalls.length, 1);
});

test('a blocked merge reconciles after approval expiration and a later deployment without replaying a write', async t => {
  const h = await automatic(t);
  await h.start();
  h.world.publication.checks = 'success';
  h.world.publication.mergeCommit = {tree: {sha: '8'.repeat(40)}};
  assert.equal((await h.read()).data.status, 'outcome_unknown');
  assert.equal((await h.read()).data.status, 'publication_merge_tree_mismatch');
  const before = await h.db.prepare('SELECT id,result_json FROM jobs').first();
  assert.equal(JSON.parse(before.result_json).pending_action, 'merge');
  delete h.world.publication.mergeCommit;
  h.deploy();
  const later = '7'.repeat(40);
  h.world.main = h.world.snapshot.revision = later;
  await h.sync();
  // Expiration only changes the synthetic fixture, never production approvals.
  await h.db.prepare('DROP TRIGGER immutable_approval').run();
  await h.db.prepare('UPDATE approvals SET created_at=1,expires_at=2').run();
  await (await h.mf.getWorker()).scheduled({cron: '*/5 * * * *'});
  const saved = await h.db.prepare('SELECT id,result_json,error_code,milestone FROM jobs').first();
  assert.equal(saved.id, before.id);
  assert.equal(saved.milestone, 'indexed');
  assert.equal(saved.error_code, null);
  const final = await h.read();
  assert.equal(final.data.status, 'published', JSON.stringify(final.data));
  assert.equal(final.data.stale, false);
  assert.equal(final.data.merge_revision, h.mergeSha);
  assert.equal(final.data.published_revision, later);
  assert.equal(h.world.publication.writes.filter(w => w.path.endsWith('/merge')).length, 1);
  assert.equal(h.world.publication.writes.filter(w => w.path.endsWith('/pulls')).length, 1);
  assert.equal(h.world.modelCalls.length, 1);
});

for (const kind of ['parents', 'tree', 'content', 'ancestry', 'current_article']) {
  test('publication reconciliation rejects a mismatching ' + kind + ' without another merge', async t => {
    const h = await automatic(t);
    await h.start();
    h.world.publication.checks = 'success';
    if (kind === 'parents') h.world.publication.mergeCommit = {parents: [{sha: '8'.repeat(40)}, {sha: 'c'.repeat(40)}]};
    if (kind === 'tree') h.world.publication.mergeCommit = {tree: {sha: '8'.repeat(40)}};
    if (kind === 'content') h.world.publication.mergeFile = {content: Buffer.from('Unapproved body').toString('base64')};
    await h.read();
    h.deploy();
    if (kind === 'ancestry') {
      h.world.main = h.world.snapshot.revision = '7'.repeat(40);
      h.world.publication.ancestry = {merge_base_commit: {sha: '8'.repeat(40)}};
    }
    if (kind === 'current_article') {
      h.world.main = h.world.snapshot.revision = '7'.repeat(40);
      h.article.markdown += '\nUnapproved replacement.\n';
      h.article.content_digest = hash(h.article.markdown);
    }
    await h.sync();
    const expected = {parents: 'publication_merge_parents_mismatch', tree: 'publication_merge_tree_mismatch',
      content: 'publication_merge_content_mismatch', ancestry: 'deployment_changed', current_article: 'publication_index_mismatch'}[kind];
    const result = await h.read();
    assert.equal(result.data.status, expected, JSON.stringify(result));
    await (await h.mf.getWorker()).scheduled({cron: '*/5 * * * *'});
    assert.notEqual((await h.db.prepare('SELECT milestone FROM jobs').first()).milestone, 'indexed');
    assert.equal(h.world.publication.writes.filter(w => w.path.endsWith('/merge')).length, 1);
  });
}
