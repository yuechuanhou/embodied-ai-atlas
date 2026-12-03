import {test} from 'node:test';
import assert from 'node:assert/strict';
import {publicationFixture} from './publication-helpers.js';

async function expire(h) {
  await h.db.prepare('DROP TRIGGER immutable_approval').run();
  await h.db.prepare('UPDATE approvals SET created_at=1,expires_at=2').run();
  await h.db.prepare('UPDATE jobs SET created_at=1').run();
}
const confirm = (h, review, action = 'renew') => h.request(h.path + '/' + action, {method: 'POST',
  body: {...review.binding, digest: review.renewal.digest, confirmed: true}});

for (const newArticle of [false, true]) for (const moved of [false, true]) test('renew the same PR after expiration, new article: ' + newArticle + ', advanced main: ' + moved, async t => {
  const h = await publicationFixture(t, {}, {releaseScope: 'merge_and_deploy', simple: true, newArticle});
  const initial = await h.start();
  await expire(h);
  if (moved) {
    h.world.main = h.world.snapshot.revision = 'e'.repeat(40);
    await h.sync();
    const beforeSync = (await h.read()).data;
    assert.equal(beforeSync.status, 'renewal_sync_required', JSON.stringify(beforeSync));
    assert.equal((await confirm(h, beforeSync)).status, 409);
    assert.equal((await confirm(h, beforeSync, 'sync-branch')).status, 200);
  }
  const review = (await h.read()).data;
  assert.equal(review.status, 'renewal_required', JSON.stringify(review));
  assert.equal(review.preview.file.after_utf8, h.preview.preview.file.after_utf8);
  const result = await confirm(h, review);
  assert.equal(result.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.version, 2);
  assert.equal((await confirm(h, review)).data.version, 2);
  const saved = await h.db.prepare('SELECT id,created_at FROM jobs').first();
  assert.equal(saved.id, initial.data.job_id);
  assert.equal(saved.created_at, 1);
  assert.equal((await h.db.prepare('SELECT COUNT(*) AS n FROM approvals WHERE revoked_at IS NULL').first()).n, 1);
  h.world.publication.checks = 'success';
  await (await h.mf.getWorker()).scheduled({cron: '*/5 * * * *'});
  assert.equal(h.world.publication.writes.filter(w => w.path.endsWith('/merge')).length, 1);
  h.deploy();
  const final = await h.request(h.path + '?version=2');
  assert.equal(final.data.status, 'published', JSON.stringify(final.data));
  assert.equal(final.data.pr.number, 41);
  assert.equal(h.world.publication.writes.filter(w => w.path.endsWith('/pulls')).length, 1);
  assert.equal(h.world.modelCalls.length, 1);
});

test('a changed candidate or revoked approval cannot be renewed from an old preview', async t => {
  const h = await publicationFixture(t, {}, {releaseScope: 'merge_and_deploy', simple: true});
  await h.start(); await expire(h);
  const review = (await h.read()).data;
  await h.db.prepare('UPDATE knowledge_candidates SET version=version+1').run();
  assert.equal((await confirm(h, review)).status, 409);
  await h.db.prepare('UPDATE approvals SET revoked_at=2').run();
  assert.equal((await confirm(h, review)).status, 409);
  assert.equal(h.world.publication.writes.length, 3);
});
