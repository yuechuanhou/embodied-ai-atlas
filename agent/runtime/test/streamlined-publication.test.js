import {test} from 'node:test';
import assert from 'node:assert/strict';
import {publicationFixture} from './publication-helpers.js';

const automatic = t => publicationFixture(t, {}, {releaseScope: 'merge_and_deploy'});
test('one exact release confirmation reaches PR, CI, merge and verified deployed index without another model call', async t => {
  const h = await automatic(t);
  assert.equal((await h.start({...h.body, release_scope: 'open_pr'})).data.error, 'publication_release_scope_required');
  assert.equal(h.world.publication.writes.length, 0);
  assert.equal((await h.start()).data.status, 'pending');
  const approval = await h.db.prepare('SELECT * FROM approvals').first();
  assert.equal(approval.release_scope, 'merge_and_deploy');
  h.world.publication.checks = 'success';
  const merged = await h.read(); assert.equal(merged.data.status, 'deploying', JSON.stringify(merged.data));
  assert.equal(merged.data.merge_revision, h.mergeSha);
  assert.equal(h.world.publication.writes.filter(w => w.path.endsWith('/merge')).length, 1);
  h.deploy();
  assert.equal((await h.read()).data.status, 'published');
  assert.equal((await h.db.prepare('SELECT milestone FROM jobs').first()).milestone, 'indexed');
  await h.read(); assert.equal(h.world.publication.writes.length, 4); assert.equal(h.world.modelCalls.length, 1);
});

test('legacy and test-only PR approvals cannot be upgraded or auto-merged after passing CI', async t => {
  const h = await publicationFixture(t); await h.start(); h.world.publication.checks = 'success';
  assert.equal((await h.read()).data.status, 'passed');
  const upgrade = await h.request('/api/proposals/' + h.candidate + '/release-scope', {method: 'POST',
    body: {...h.preview.binding, release_scope: 'merge_and_deploy'}});
  assert.equal(upgrade.status, 409); assert.equal(h.world.publication.writes.length, 3);
});

test('private scope selection creates a new immutable version without model calls or public writes', async t => {
  const h = await automatic(t);
  const scope = await h.request('/api/proposals/' + h.candidate + '/release-scope', {method: 'POST',
    body: {...h.preview.binding, release_scope: 'open_pr'}});
  assert.equal(scope.status, 200, JSON.stringify(scope.data)); assert.equal(scope.data.version, 2);
  const next = (await h.request('/api/proposals/' + h.candidate + '?version=2')).data;
  assert.equal(next.proposal.publication.release_scope, 'open_pr');
  assert.equal(next.files[0].after_utf8, h.preview.preview.file.after_utf8);
  assert.notEqual(next.proposal.patch_digest, h.preview.binding.patch_digest);
  assert.equal(h.world.modelCalls.length, 1); assert.equal(h.world.publication.writes.length, 0);
});

test('failed or skipped CI, changed main and changed candidate never authorize an automatic merge', async t => {
  for (const kind of ['failed','skipped','main','candidate','revoked','expired']) {
    const h = await automatic(t); await h.start(); h.world.publication.checks = 'success';
    if (kind === 'failed') h.world.publication.checks = 'failed';
    if (kind === 'skipped') h.world.publication.job = {conclusion: 'skipped'};
    if (kind === 'main') h.world.main = 'e'.repeat(40);
    if (kind === 'candidate') await h.db.prepare('UPDATE knowledge_candidates SET version=version+1 WHERE id=?').bind(h.candidate).run();
    if (kind === 'revoked') await h.db.prepare('UPDATE approvals SET revoked_at=created_at').run();
    if (kind === 'expired') {await h.db.prepare('DROP TRIGGER immutable_approval').run(); await h.db.prepare('UPDATE approvals SET created_at=1,expires_at=2').run();}
    await h.read(); assert(!h.world.publication.writes.some(w => w.path.endsWith('/merge')), kind);
  }
});

test('lost merge responses reconcile the exact merge without replaying a write', async t => {
  const h = await automatic(t); await h.start(); h.world.publication.checks = 'success'; h.world.publication.loseAt = '/pulls/41/merge';
  const first = await h.read(); assert.equal(first.data.status, 'outcome_unknown');
  assert.equal((await h.read()).data.status, 'deploying'); h.deploy();
  assert.equal((await h.read()).data.status, 'published');
  assert.equal(h.world.publication.writes.filter(w => w.path.endsWith('/merge')).length, 1);
});

test('a rejected or ambiguous merge is never blindly retried and concurrent checks send at most one merge', async t => {
  const h = await automatic(t); await h.start(); h.world.publication.checks = 'success'; h.world.publication.rejectAt = '/pulls/41/merge';
  await h.read(); await h.read(); assert.equal(h.world.publication.writes.filter(w => w.path.endsWith('/merge')).length, 1);
  const concurrent = await automatic(t); await concurrent.start(); concurrent.world.publication.checks = 'success';
  await Promise.all([concurrent.read(), concurrent.read()]);
  assert.equal(concurrent.world.publication.writes.filter(w => w.path.endsWith('/merge')).length, 1);
});

test('a scheduled tick progresses an approved release with the page closed and never picks legacy test PRs', async t => {
  const h = await automatic(t); await h.start(); h.world.publication.checks = 'success';
  const worker = await h.mf.getWorker();
  const tick = () => worker.scheduled({cron: '*/5 * * * *'});
  await tick();
  assert.equal(h.world.publication.writes.filter(w => w.path.endsWith('/merge')).length, 1);
  h.deploy(); await tick();
  assert.equal((await h.db.prepare('SELECT milestone FROM jobs').first()).milestone, 'indexed');
  assert.equal(h.world.modelCalls.length, 1);
  const legacy = await publicationFixture(t); await legacy.start(); legacy.world.publication.checks = 'success';
  await (await legacy.mf.getWorker()).scheduled({cron: '*/5 * * * *'});
  assert.equal(legacy.world.publication.writes.length, 3);
});


test('background checks retry only pre-write merge readiness and pause once real rules are satisfied', async t => {
  const h = await automatic(t); await h.start(); h.world.publication.checks = 'success';
  h.world.publication.pull = {mergeable: null, mergeable_state: 'unknown'};
  const worker = await h.mf.getWorker(); await worker.scheduled({cron: '*/5 * * * *'});
  assert.equal((await h.db.prepare('SELECT error_code FROM jobs').first()).error_code, 'publication_merge_not_ready');
  assert.equal(h.world.publication.writes.length, 3);
  h.world.publication.pull = {}; await worker.scheduled({cron: '*/5 * * * *'});
  assert.equal(h.world.publication.writes.length, 4);
});
