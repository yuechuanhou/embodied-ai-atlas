import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {publicationFixture} from './publication-helpers.js';
import {ROOT} from './helpers.js';
import {decidePlacement, comparisonArticles, newArticleFiles} from '../src/article-placement.js';
import {publicProjection} from '../src/publication-projection.js';

const automatic = t => publicationFixture(t, {}, {simple:true, releaseScope:'merge_and_deploy', newArticle:true});

test('automatic new-article preparation binds one canonical article and only additive existing-system registrations', async t => {
  const h = await automatic(t);
  const detail = (await h.request('/api/proposals/' + h.candidate + '?version=1')).data;
  assert.equal(detail.review.operation,'new_article');
  assert.equal(detail.files[0].before_utf8,null);
  assert.equal(detail.files.length,5);
  const projection = h.preview.preview;
  for (const secret of [h.candidate,h.sessionId,'Private model reason','Private editorial notes']) assert(!JSON.stringify(projection).includes(secret));
  const manifest = JSON.parse(projection.files.find(f=>f.path==='content/manifest.json').after_utf8);
  assert.equal(manifest.pages.at(-1).primary_domain,h.article.primary_domain);
  assert.equal(manifest.pages.at(-1).id,'synthetic-new-mechanism');
  const gate = spawnSync('python',['-c','import json,sys; from agent.change_validation import validate_change_set; p=json.load(sys.stdin); print(validate_change_set(p,root=".",current_head=p["base_commit"]))'],
    {cwd:ROOT,input:JSON.stringify(detail.proposal),encoding:'utf8'});
  assert.equal(gate.status,0,gate.stdout+gate.stderr);
  assert.equal(h.world.publication.writes.length,0);
  assert.equal(h.world.modelCalls.length,1);
  assert(h.world.modelCalls[0].request.system.includes('ARTICLE_PLACEMENT_STANDARD') || h.world.modelCalls[0].request.system.includes('文章追加与新建标准'));
});

test('one confirmation publishes all new-article files in one commit and verifies the deployed registrations', async t => {
  const h = await automatic(t);
  let requests = h.world.httpCalls;
  const start = await h.start(); assert.equal(start.data.status,'pending',JSON.stringify(start.data));
  assert(h.world.httpCalls - requests <= 45, 'new article creation must leave headroom below the 50 external subrequest limit');
  assert.equal(h.world.publication.writes.filter(w=>w.path==='/git/commits').length,1);
  assert.equal(h.world.publication.writes.filter(w=>w.method==='PATCH').length,1);
  assert.equal(h.world.publication.writes.filter(w=>w.path==='/pulls').length,1);
  const tree = h.world.publication.writes.find(w=>w.path==='/git/trees').body;
  assert.equal(tree.tree.length,h.preview.preview.files.length);
  assert(tree.tree.every(f=>f.mode==='100644'&&f.type==='blob'));
  h.world.publication.checks='success';
  requests = h.world.httpCalls;
  assert.equal((await h.read()).data.status,'deploying');
  assert(h.world.httpCalls - requests <= 45, 'verified merge must leave subrequest headroom');
  h.deploy();
  const final = await h.read(); assert.equal(final.data.status,'published',JSON.stringify(final.data));
  const writes = h.world.publication.writes.length;
  await h.read(); assert.equal(h.world.publication.writes.length,writes);
  assert.equal(h.world.modelCalls.length,1);
});

for (const changed of ['approval','candidate']) test('a changed '+changed+' stops the remaining atomic publication writes', async t => {
  const h = await automatic(t);
  h.world.publication.beforeWrite = async path => {
    if (path !== '/git/blobs') return;
    if (changed === 'approval') await h.db.prepare('UPDATE approvals SET revoked_at=created_at').run();
    else await h.db.prepare('UPDATE knowledge_candidates SET version=version+1').run();
  };
  await h.start();
  assert.equal(h.world.publication.writes.filter(w=>w.path==='/git/blobs').length,1);
  assert(!h.world.publication.writes.some(w=>w.path==='/git/trees'||w.path==='/pulls'||w.method==='PATCH'));
  assert.equal((await h.db.prepare('SELECT error_code FROM jobs').first()).error_code,
    changed === 'approval' ? 'publication_approval_expired' : 'publication_basis_changed');
});

test('lost atomic branch-update responses recover the exact tree without making a second commit', async t => {
  const h = await automatic(t);
  h.world.publication.loseAt='/git/refs/heads/'+h.preview.preview.branch;
  await h.start();
  const recovered = await h.read();
  assert.equal(recovered.data.status,'awaiting_resume',JSON.stringify(recovered.data));
  assert.equal(recovered.data.resume_available,true);
  delete h.world.publication.loseAt;
  assert.equal((await h.start({...h.body,resume:true})).data.status,'pending');
  assert.equal(h.world.publication.writes.filter(w=>w.path==='/git/commits').length,1);
  assert.equal(h.world.publication.writes.filter(w=>w.method==='PATCH').length,1);
});

test('an incomplete tree write never opens a PR or silently replays public writes', async t => {
  const h = await automatic(t); h.world.publication.rejectAt='/git/trees';
  await h.start(); const writes=h.world.publication.writes.length;
  await h.read(); await h.read();
  assert.equal(h.world.publication.writes.length,writes);
  assert(!h.world.publication.writes.some(w=>w.path==='/pulls'||w.method==='PATCH'));
});

test('new-article preview and deployed index reject hidden or altered registry changes', async t => {
  const h = await automatic(t);
  const detail = (await h.request('/api/proposals/'+h.candidate+'?version=1')).data;
  const tampered = structuredClone(detail);
  tampered.files.find(f=>f.path==='content/manifest.json').after_utf8+='\n';
  await assert.rejects(publicProjection(tampered,h.world.snapshot),/publication_projection_invalid/);
  await h.start(); h.world.publication.checks='success'; await h.read(); h.deploy();
  h.world.snapshot.proposal_context['content/manifest.json']+='\n';
  assert.equal((await h.read()).data.status,'publication_index_mismatch');
  assert.notEqual((await h.db.prepare('SELECT milestone FROM jobs').first()).milestone,'indexed');
});

test('placement decisions favor the existing canonical topic and hold contradictions, migration and thin material', async t => {
  const h = await automatic(t), candidate=await h.db.prepare('SELECT * FROM knowledge_candidates WHERE id=?').bind(h.candidate).first();
  const compared=comparisonArticles(h.world.snapshot,candidate,null), target=compared[0];
  const context={snapshot:h.world.snapshot,candidate,article:null,compared};
  const value=structuredClone(h.world.modelResponse);
  for(const change of [{same_topic:true},{canonical_topic_id:target.id,target_article_id:target.id},{conflict:true},{migration_required:true},{sufficient_material:false}]) {
    const result=decidePlacement({...value,assessment:{...value.assessment,...change}},context);
    assert.equal(result.decision,'needs_review');
  }
  const assessment={...value.assessment,target_article_id:target.id,canonical_topic_id:target.id,same_topic:true,independent_topic:false};
  assert.equal(decidePlacement({...value,decision:'extend',assessment},context).article.id,target.id);
  assert.equal(decidePlacement({...value,assessment:{...assessment,has_increment:false}},context).decision,'duplicate');
  assert.throws(()=>decidePlacement({...value,assessment:{...assessment,compared_article_ids:[]}},context),/invalid_placement_decision/);
  await assert.rejects(newArticleFiles({...value.new_article,slug:target.id},h.article.primary_domain,value.addition_markdown,h.world.snapshot),/article_identity_exists/);
  await assert.rejects(newArticleFiles({...value.new_article,views:[{id:'stage_topic:99.1',reason:'unknown'}]},h.article.primary_domain,value.addition_markdown,h.world.snapshot),/invalid_new_article_view/);
});
