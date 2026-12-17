import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {sqliteFixture} from './sqlite-fixture.js';
import {candidateFor, saveCandidate} from '../src/candidate-review.js';
import {importDocument} from '../src/document-import.js';
import {proposalDetail, prepareProposal} from '../src/proposal-preparation.js';
import {comparisonArticles} from '../src/article-placement.js';
import {publicProjection, publicationFiles} from '../src/publication-projection.js';
import {epoch, uid, canonical, sha256} from '../src/common.js';

const read = name=>JSON.parse(readFileSync(new URL('../../../dist/'+name,import.meta.url),'utf8'));
const index = read(read('knowledge-manifest.json').index_path);
const owner = 'local-test-owner';
const routes = ['math','ai','robotics','systems-eng'];

async function fixture(t, options={}) {
  const db = sqliteFixture(t), snapshot = structuredClone(index), revision = snapshot.revision = 'c'.repeat(40);
  // A user can remove a route at any time. Pin the sample's starting set
  // without editing the public index, then bind this private test snapshot.
  const path='content/architecture.json', raw=JSON.parse(snapshot.proposal_context[path]);
  for (const group of raw.reading_domains) {
    const keep = routes.slice(1).includes(group.id);
    if (!keep) group.entries=group.entries.filter(e=>e.article!=='model-architecture');
    else if (!group.entries.some(e=>e.article==='model-architecture'))
      group.entries.push({article:'model-architecture',reason:group.summary});
  }
  snapshot.architecture.reading_domains=raw.reading_domains;
  snapshot.proposal_context[path]=JSON.stringify(raw,null,2)+'\n';
  const hashes={};
  for (const [file,body] of Object.entries(snapshot.proposal_context)) hashes[file]=await sha256(body);
  snapshot.contract_digest=await sha256(canonical(hashes));
  const articleId = options.fresh ? null : 'model-architecture';
  const sync = {repo_head:revision,published_revision:revision,checked_at:epoch()};
  await db.prepare("INSERT INTO knowledge_snapshots(revision,manifest_digest,contract_digest,status,imported_at,activated_at) VALUES(?,?,?,'active',0,0)")
    .bind(revision, 'e'.repeat(64), snapshot.contract_digest).run();
  await db.prepare('UPDATE runtime_sync SET repo_head=?,published_revision=?,checked_at=? WHERE id=1')
    .bind(revision,revision,sync.checked_at).run();
  const content = options.private ? '# 仅供私人记录\nFlow Matching 推导' : options.fresh ? '# N-gram 语言模型\n用语料计数估计下一个词的条件概率，说明零频词平滑与假设。' :
    '# Flow Matching\n这是一段不应出现在公开目录的私人笔记。';
  const session = await importDocument(db,owner,{format:options.format || 'paste',text:content,name:'private-file-name.md'},snapshot);
  const id = await db.prepare('SELECT id FROM knowledge_candidates WHERE session_id=?').bind(session.session_id).first('id');
  const load = ()=>candidateFor(db,id,owner);
  async function edit(domains) {
    const c = await load();
    await saveCandidate({db,owner,candidate:c,snapshot,sync,body:{version:c.version, snapshot_revision:revision,
      title:c.title,draft_markdown:c.draft_markdown,article_id:articleId,primary_domain:null,
      status:'ready',evidence:null,inclusion_confirmed:true,...(domains?{reading_domains:domains}:{})}});
    return load();
  }
  const candidate = await edit(options.domains), target = snapshot.articles.find(a=>a.id===articleId);
  const env = {DB:db};
  let calls=0;
  async function fetchImpl(url,request) {
    calls++;
    const payload = JSON.parse(request.body);
    assert.equal(payload.text.format.schema.properties.reading_domains.items.enum.length,6);
    const input = JSON.parse(payload.input);
    assert.equal(input.reading_definitions.length,6);
    const fresh=!!options.fresh;
    const output = {decision:fresh?'new_article':'extend',narrative:'concept',reason:'仅供审阅的归类依据',editorial_notes:'私人整理备注',
      addition_markdown:fresh?'## 计数过程\n\n对长度为 N 的词序列计数，再用前缀出现次数归一化。':'## 一维速度场示例\n\n令两个端点间的位移为 3，线性插值路径的速度为常数 3。',
      new_article:fresh?{slug:'count-language-models',title:'N-gram 统计语言模型',summary:'说明条件概率的计数估计。',tags:['N-gram'],relations:[],views:[]}:null,
      reading_domains:options.modelIds || ['ai'], conflict_review:null,
      assessment:{target_article_id:articleId,canonical_topic_id:fresh?null:'flow-matching',same_topic:!fresh,independent_topic:fresh,
        sufficient_material:true,has_increment:true,conflict:false,migration_required:false,
        compared_article_ids:comparisonArticles(snapshot,candidate,target).map(a=>a.id)}};
    return Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(output)}]}]});
  }
  const prepare = async (readingOnly=true,request_id=uid())=>{
    if (!readingOnly) Object.assign(env,{MODEL_NAME:'local-test',MODEL_PROVIDER:'openai',MODEL_API_KEY:'fixture',
      DAILY_CALL_LIMIT:'5',DAILY_TOKEN_LIMIT:'500000'});
    return prepareProposal({candidate,owner,env,snapshot,synchronize:async()=>snapshot,fetchImpl,body:{
      request_id,candidate_version:candidate.version,snapshot_revision:revision,reading_only:readingOnly}});
  };
  return {db,snapshot,prepare,edit,calls:()=>calls,detail:()=>proposalDetail(db,owner,id,null,snapshot,sync)};
}

test('entry-only review changes the map once, does not call a provider, and expires when choices change', async t=>{
  const f=await fixture(t,{domains:routes});
  const key=uid(), result=await f.prepare(true,key);
  assert.equal(result.decision,'reading_entries');
  assert.equal((await f.prepare(true,key)).proposal_version,1);
  assert.equal((await f.prepare()).reused,true);
  const detail=await f.detail();
  assert.equal(detail.stale,false);
  assert.deepEqual(detail.files.map(x=>x.path),['content/architecture.json']);
  assert.deepEqual(detail.review.reading_domains,routes);
  assert.equal(detail.proposal.intents[0].kind,'reading_entries');
  const projection=await publicProjection(detail,f.snapshot);
  assert.equal(publicationFiles(projection).length,1);
  assert(!JSON.stringify(projection).includes('私人笔记'));
  assert(!JSON.stringify(projection).includes('private-file-name'));
  assert.equal(await f.db.prepare('SELECT count(*) AS n FROM usage_daily').first('n'),0);
  assert.equal(await f.db.prepare('SELECT count(*) AS n FROM approvals').first('n'),0);
  assert.equal(f.calls(),0);
  await f.edit(['ai']);
  assert.equal((await f.detail()).stale,true);
});

test('no entry-only proposal without manual edits or without a real difference', async t=>{
  for (const [domains,code] of [[undefined,'proposal_reading_target_required'],[routes.slice(1),'reading_entries_unchanged']]) {
    const f=await fixture(t,{domains});
    await assert.rejects(f.prepare(),e=>e.code===code);
    assert.equal(f.calls(),0);
    assert.equal(await f.db.prepare('SELECT count(*) AS n FROM proposal_versions').first('n'),0);
  }
});

test('a manual removal wins over the model and stays bound to the same reviewed extension', async t=>{
  const f=await fixture(t,{format:'md',domains:['math','ai'],modelIds:['robotics']});
  const result=await f.prepare(false);
  assert.equal(result.decision,'extend',result.reason);
  const detail=await f.detail(), projection=await publicProjection(detail,f.snapshot);
  assert.deepEqual(detail.review.reading_domains,['math','ai']);
  assert.deepEqual(publicationFiles(projection).map(x=>x.path),['content/model-architecture.md','content/architecture.json']);
  assert.equal(f.calls(),1);
  assert(!JSON.stringify(projection).includes('私人整理备注'));
});

test('a model suggestion alone can add a route but cannot delete curated routes', async t=>{
  const f=await fixture(t,{modelIds:['math']});
  assert.equal((await f.prepare(false)).decision,'extend');
  const detail=await f.detail();
  assert.deepEqual(new Set(detail.review.reading_domains),new Set(routes));
  assert.equal(detail.files.length,2);
  assert.equal(f.calls(),1);
});

test('N-gram creates one article with a reading route and no copied private source', async t=>{
  const f=await fixture(t,{fresh:true,format:'md'});
  const result=await f.prepare(false);
  assert.equal(result.decision,'new_article',result.reason);
  const detail=await f.detail(), projection=await publicProjection(detail,f.snapshot);
  const files=publicationFiles(projection);
  assert.equal(files.filter(x=>x.path.endsWith('.md')).length,1);
  const map=JSON.parse(files.find(x=>x.path==='content/architecture.json').after_utf8);
  assert.equal(map.reading_domains.find(d=>d.id==='ai').entries.at(-1).article,'count-language-models');
  assert(!JSON.stringify(projection).includes('private-file-name'));
});

test('an unregistered classification cannot create an approval target',async t=>{
  const f=await fixture(t,{modelIds:['unknown']});
  await assert.rejects(f.prepare(false),e=>e.code==='invalid_proposal_output');
  assert.equal(await f.db.prepare('SELECT count(*) AS n FROM proposal_versions').first('n'),0);
});

test('private material remains on hold with no metered request or release, including a route-only retry', async t=>{
  const f=await fixture(t,{private:true,domains:routes});
  for (const only of [true,false]) {
    const result = await f.prepare(only);
    assert.equal(result.decision,'needs_review');
    assert.equal(result.proposal_version,undefined);
  }
  assert.equal(f.calls(),0);
  assert.equal(await f.db.prepare('SELECT count(*) AS n FROM approvals').first('n'),0);
});
