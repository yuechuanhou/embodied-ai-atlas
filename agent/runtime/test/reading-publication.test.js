import {test} from 'node:test';
import assert from 'node:assert/strict';
import {canonical, sha256} from '../src/common.js';
import {newArticleFiles} from '../src/article-placement.js';
import {READING_PATH, withReadingEntries} from '../src/reading-entries.js';
import {publicProjection, verifyIndexedProjection} from '../src/publication-projection.js';
import {reviewRenewal} from '../src/publication-renewal.js';

const article = {id:'policy', file:'policy.md', title:'Policy', primary_domain:'learning', markdown:'# Policy\n\nOriginal claim.\n'};
const format = data => JSON.stringify(data, null, 2) + '\n';
function fixture() {
  const domains = ['math','computing','ai','data','robotics','systems-eng'].map(id => ({id, summary:'Read ' + id, entries:[]}));
  domains[2].entries = [{article:'policy',anchor:'policy-focus',topic_id:'registered',reason:'Curated'}];
  domains[3].entries = [{article:'other',reason:'Already here'},{article:'policy',reason:'Data'}];
  const architecture = {reading_domains:domains, lifecycle:[], loops:[], contexts:[{id:'demo',title:'Demo',articles:[]}]};
  return {architecture, articles:[{...article}], topics:[], domains:[{id:'learning'},{id:'industry'}],
    revision:'a'.repeat(40), contract_digest:'b'.repeat(64),
    proposal_context:{[READING_PATH]:format(architecture),'content/manifest.json':format({pages:[article]}),
      'content/topics.json':format({relations:[]}), 'content/anchors.json':'[]\n'}};
}
const change = ({path,before_sha256,after_utf8}) => ({path,before_sha256,after_utf8});
const receipt = p => JSON.parse(p.commit_message.split('Atlas-Publication: ')[1]);
async function proposed(snapshot, operation, ids) {
  const review = {operation, primary_domain:'learning', article_id:'policy', graph_changes:'none',
    topic_assignment:'unchanged', reading_domains:ids, candidate_id:'PRIVATE_ID', candidate_version:2, editorial_notes:'PRIVATE_NOTE'};
  let files = [];
  if (operation === 'new_article') {
    review.new_article = {slug:'fresh-topic',title:'Fresh topic',summary:'Public topic',tags:[],
      relations:[],views:[{id:'context:demo',reason:'Public relationship'}]};
    review.article_id = review.new_article.slug;
    files = (await newArticleFiles(review.new_article, 'learning', '## Intro\n\nContent.', snapshot)).files;
  } else if (operation !== 'reading_entries') {
    const before = article.markdown;
    if (operation === 'correct_article') Object.assign(review,{original:'Original claim.',replacement:'Correction.'});
    const addition = review.replacement || '\n## More\n\nNew condition.\n';
    files = [{path:'content/' + article.file, before_utf8:before, before_sha256:await sha256(before), addition,
      after_utf8:review.original ? before.replace(review.original,addition) : before + addition}];
  }
  files = await withReadingEntries(files, snapshot, review.article_id, ids);
  const proposal = {base_commit:snapshot.revision,contract_digest:snapshot.contract_digest,proposal_id:'PRIVATE_ID',
    proposal_version:1,publication:{release_scope:'merge_and_deploy',review_note:canonical(review)},file_changes:files.map(change)};
  proposal.patch_digest = await sha256(canonical(proposal));
  return {proposal,review,files};
}

test('reading memberships preserve curated anchors, unrelated entries and the exact bytes of no-op changes', async () => {
  const snapshot = fixture();
  assert.deepEqual(await withReadingEntries([], snapshot, 'policy', ['data','ai']), []);
  const [file] = await withReadingEntries([], snapshot, 'policy', ['ai','robotics']);
  assert.equal(file.path, READING_PATH);
  const expected = structuredClone(snapshot.architecture);
  expected.reading_domains[3].entries.pop();
  expected.reading_domains[4].entries.push({article:'policy',reason:'Read robotics'});
  assert.equal(file.after_utf8,format(expected));
  assert.deepEqual(snapshot,fixture());
  for (const ids of [[],['ai','ai'],['invalid'],['industry'],null,'data'])
    await assert.rejects(withReadingEntries([],snapshot,'policy',ids),/invalid_reading_domains/);
  await assert.rejects(withReadingEntries([],snapshot,'unknown',['ai']),/invalid_reading_article/);
  snapshot.articles[0].primary_domain = 'industry';
  await assert.rejects(withReadingEntries([],snapshot,'policy',['ai']),/invalid_reading_article/);
});

for (const operation of ['reading_entries','extend_article','correct_article','new_article']) {
  test(operation + ' binds reviewed memberships and is published only after matching content and index', async () => {
    const snapshot = fixture(), detail = await proposed(snapshot,operation,['math','ai']);
    const projection = await publicProjection(detail,snapshot);
    const proof = receipt(projection);
    assert.equal(proof.operation,operation);
    assert.equal(proof.schema_version,operation === 'new_article' ? 2 : 4);
    assert.equal(proof.article_id,detail.review.article_id);
    assert.deepEqual(proof.files,projection.files.map(({path,before_sha256,after_sha256}) => ({path,before_sha256,after_sha256})));
    assert.equal(projection.files.filter(f=>f.path === READING_PATH).length,1);
    assert.equal(projection.files[0].path.endsWith('.md'),operation !== 'reading_entries');
    assert.doesNotMatch(JSON.stringify(projection), /PRIVATE_/);
    const tampered = structuredClone(detail);
    const registry = tampered.files.find(f=>f.path === READING_PATH);
    const changed = JSON.parse(registry.after_utf8);
    changed.reading_domains[0].entries[0].reason = 'Private model detail';
    registry.after_utf8 = format(changed);
    tampered.proposal.file_changes = tampered.files.map(change);
    await assert.rejects(publicProjection(tampered,snapshot),/publication_projection_invalid/);
    const different = structuredClone(detail);
    different.review.reading_domains = ['math'];
    await assert.rejects(publicProjection(different,snapshot),/publication_projection_invalid/);
    if (operation === 'new_article') {
      assert.equal(changed.contexts[0].articles[0].article,detail.review.article_id);
      snapshot.articles.push({id:detail.review.article_id,file:detail.review.article_id+'.md'});
    }
    for (const file of projection.files) {
      if (file.path.endsWith('.json')) snapshot.proposal_context[file.path] = file.after_utf8;
      else Object.assign(snapshot.articles.at(-1), {content_digest:file.after_sha256, markdown:file.after_utf8});
    }
    await assert.rejects(verifyIndexedProjection(projection,snapshot),/publication_index_mismatch/);
    snapshot.architecture = JSON.parse(snapshot.proposal_context[READING_PATH]);
    await verifyIndexedProjection(projection,snapshot);
    if (operation !== 'reading_entries') {
      snapshot.articles.at(-1).markdown += 'unreviewed';
      await assert.rejects(verifyIndexedProjection(projection,snapshot),/publication_index_mismatch/);
      snapshot.articles.at(-1).markdown = projection.file.after_utf8;
    }
    snapshot.proposal_context[READING_PATH] += ' ';
    await assert.rejects(verifyIndexedProjection(projection,snapshot),/publication_index_mismatch/);
  });
}

test('unchanged memberships retain legacy append and correction receipts, duplicate reading-only work cannot publish', async () => {
  const snapshot = fixture();
  for (const [operation,version] of [['extend_article',1],['correct_article',3]]) {
    const legacy = await publicProjection(await proposed(snapshot,operation,undefined),snapshot);
    const same = await publicProjection(await proposed(snapshot,operation,['ai','data']),snapshot);
    assert.equal(receipt(same).schema_version,version);
    assert.deepEqual(receipt(same),receipt(legacy));
    assert.equal(same.files,undefined);
  }
  await assert.rejects(publicProjection(await proposed(snapshot,'reading_entries',['ai','data']),snapshot),/publication_projection_invalid/);
});

test('renewal keeps the exact approved registry bytes and rejects any change to their baseline', async () => {
  const snapshot = fixture(), detail = await proposed(snapshot,'reading_entries',['math']);
  const config = {repository:'test'}, projection = await publicProjection(detail,snapshot);
  const row = {approval_id:'approval',status:'succeeded',result:{phase:'pr_open',pr:{number:1}},
    input:{release_scope:'merge_and_deploy', public:projection,configuration_digest:await sha256(canonical(config))}};
  const active = {revoked_at:null, expires_at:1, proposal_id:detail.proposal.proposal_id, proposal_version:1,
    patch_digest:detail.proposal.patch_digest, release_scope:'merge_and_deploy',repo_head:snapshot.revision,
    published_revision:snapshot.revision, version:2,status:'ready',placement_json:'{}',n:1};
  const db = {prepare:()=>({bind(){return this;},first:async()=>active})};
  let reads = 0;
  const api = {renewalHead:async () => {reads++; return {number:1,head:'c'.repeat(40)};}};
  const renew = () => reviewRenewal(db,'owner',row,detail,snapshot,config,api);
  const renewed = await renew();
  assert.equal(renewed.next.proposal_version,2);
  assert.deepEqual(renewed.target.files,projection.files);
  assert.equal(renewed.target.branch,projection.branch);
  snapshot.proposal_context[READING_PATH] += ' ';
  await assert.rejects(renew(),/publication_projection_invalid/);
  assert.equal(reads,1);
});
