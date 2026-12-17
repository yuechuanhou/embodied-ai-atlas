import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {classifyReading, legacyDomainForReading} from '../src/reading-classification.js';
import {importDocument} from '../src/document-import.js';
import {comparisonArticles, decidePlacement} from '../src/article-placement.js';
import {proposalInput} from '../src/proposal-context.js';

const built = name => JSON.parse(readFileSync(new URL('../../../dist/' + name, import.meta.url), 'utf8'));
const snapshot = built(built('knowledge-manifest.json').index_path);
const material = (title, body = title, placement = {}) => ({title, draft_markdown:body, placement_json:JSON.stringify(placement)});

// Exercise the actual private import boundary without requiring an external
// model, a Worker, a real database or access to any personal notes.
async function imported(text, format, index = snapshot) {
  const db = {
    prepare(sql) {
      return {bind(...params) {return {sql, params, first:async () => null};}};
    },
    async batch(statements) {this.rows = statements.slice(1).map(({params}) =>
      ({title:params[3], draft_markdown:params[5], placement_json:params[6]}));},
  };
  await importDocument(db, 'fixture-owner', {text,format,name:format === 'paste' ? '' : 'private-file.md'}, index);
  return db.rows;
}

const cases = [
  ['在“左手抓起齿轮”的语料中，N-gram 如何选择下一个词？',['ai'],null],
  ['Attention 如何根据 Q、K、V 计算表示？',['ai'],null],
  ['想深入推导 Flow Matching，AI 领域是否应该另开一篇？',snapshot.architecture.reading_domains
    .filter(d=>d.id==='ai'||d.entries.some(e=>e.article==='model-architecture')).map(d=>d.id),'model-architecture'],
  ['模型怎样选择工具，如何检查调用后任务是否完成？',['ai'],null],
  ['如何降低推理服务的显存占用？',['computing'],null],
  ['示范中为什么需要记录动作和传感器的时间戳？',['data'],null],
  ['换一种采样配比，是否改善了真实抓取？',['data'],null],
  ['某一版 π 模型用了什么数据、采用哪种动作生成方式？',[],'company-pi'],
  ['一篇文档同时讲训练语料、模型结构和生产部署怎么办？',['computing','data','ai'],null],
];

for (const [title, ids, target] of cases) test('chat, paste and upload agree on ' + title, async () => {
  const note = material(title), result = classifyReading(snapshot, note);
  assert.deepEqual(result.reading_domains, ids);
  assert.equal(result.article_id,target);
  assert.equal(result.needs_review,false);
  for (const format of ['paste','md']) {
    const [candidate] = await imported(title,format);
    const stored = JSON.parse(candidate.placement_json);
    assert.equal(stored.owner_edited,undefined);
    assert.equal(stored.article_id,null);
    assert.equal(stored.primary_domain,result.primary_domain);
    assert.deepEqual(classifyReading(snapshot,candidate,stored),result);
  }
});

test('an empty domain remains eligible even after a long introduction, with no pinned search result', async () => {
  const empty = structuredClone(snapshot);
  for (const d of empty.architecture.reading_domains) d.entries = [];
  const text = '实验笔记\n' + '测试样本。'.repeat(500) + '\n用 KV Cache 优化推理服务。';
  const [candidate] = await imported(text,'txt',empty);
  const choice = classifyReading(empty,candidate);
  assert.deepEqual(choice.reading_domains,['computing']);
  assert.equal(choice.primary_domain,'foundations');
  assert.equal(choice.article_id,null);
  assert.equal(legacyDomainForReading(empty,['ai']),'learning');
  const legacy = structuredClone(snapshot);
  delete legacy.architecture.reading_domains;
  const previous = classifyReading(legacy,material('VIO'),{primary_domain:'perception',article_id:'sensors-and-estimation'});
  assert.equal(previous.article_id,'sensors-and-estimation');
  assert.deepEqual(previous.reading_domains,[]);
  const [legacyNote] = await imported('VIO','paste',legacy);
  assert.equal(JSON.parse(legacyNote.placement_json).primary_domain,'perception');
});

test('a first independent article can use an empty domain, but a missing related original cannot be ignored', () => {
  const empty = structuredClone(snapshot);
  for (const d of empty.architecture.reading_domains) d.entries = [];
  empty.articles = [{id:'prior',title:'Prior concept',primary_domain:'motion',text:'Other teaching material',
    markdown:'# Prior concept',sections:[]}];
  empty.topics = [];
  const candidate = material('KV Cache','KV Cache',{primary_domain:'foundations',reading_domains:['computing']});
  const value = {decision:'new_article',new_article:{title:'KV Cache'},assessment:{
    target_article_id:null,canonical_topic_id:null,same_topic:false,independent_topic:true,
    sufficient_material:true,has_increment:true,conflict:false,migration_required:false,compared_article_ids:[]}};
  const context = () => ({snapshot:empty,candidate,article:null,compared:comparisonArticles(empty,candidate,null)});
  assert.equal(context().compared.length,0);
  assert.equal(decidePlacement(value,context()).decision,'new_article');
  const missing = empty.articles[0];
  missing.markdown = '';
  missing.text = 'KV Cache';
  missing.sections = [];
  assert.equal(context().compared.length,0);
  assert.equal(decidePlacement(value,context()).decision,'needs_review');
});

test('aliases, exact manual choices and ambiguous targets preserve their different meanings', () => {
  const data = structuredClone(snapshot);
  data.topics.find(t => t.id === 'flow-matching').aliases = ['Flow Tutor'];
  for (const name of ['Flow Tutor','流匹配','Flow-Matching']) {
    const result = classifyReading(data,material(name),{reading_domains:['math'],owner_edited:true});
    assert.equal(result.topic_id,'flow-matching');
    assert.equal(result.article_id,'model-architecture');
    assert.deepEqual(result.reading_domains,['math']);
  }
  assert.equal(classifyReading(data, material('Flow Matching 与 VIO')).needs_review,true);
  assert.equal(classifyReading(data,material('VIO'),{article_id:'data-taxonomy'}).needs_review,true);
  assert.equal(classifyReading(data,material('bike and platform')).article_id,null);
  assert.equal(classifyReading(data,material('仅供私人使用的 LLM 记录')).needs_review,true);
  assert.equal(classifyReading(data,material('Flow Matching 原理，以 π0 为例')).article_id,'model-architecture');
  assert.equal(classifyReading(data,material('N-gram','讨论马尔可夫假设')).primary_domain,'learning');
  assert.deepEqual(classifyReading(data,material('LLM','额外推导条件概率')).reading_domains,['math','ai']);
});

test('a physical cut through an unfinished statement is retained for owner review', async () => {
  const text = 'Flow Matching\n' + '一'.repeat(13000);
  const rows = await imported(text,'paste');
  assert.equal(rows.map(row=>row.draft_markdown).join(''),text);
  for (const row of rows) assert.equal(classifyReading(snapshot,row,JSON.parse(row.placement_json)).needs_review,true);
});

test('registered targets are compared across storage domains and cannot be bypassed or silently reassigned', () => {
  const candidate = material('Flow Matching','流匹配的推导',{primary_domain:'foundations',reading_domains:['math']});
  const compared = comparisonArticles(snapshot,candidate,null);
  assert.equal(compared[0].id,'model-architecture');
  const request = {snapshot,candidate,compared,article:null};
  const assessment = {target_article_id:'model-architecture',canonical_topic_id:'flow-matching',
    same_topic:true,independent_topic:false,sufficient_material:true,has_increment:true,conflict:false,
    migration_required:false,compared_article_ids:compared.map(a=>a.id)};
  assert.equal(decidePlacement({assessment,decision:'extend'},request).decision,'extend');
  assert.equal(decidePlacement({assessment,decision:'extend'},{...request,compared:[]}).decision,'needs_review');
  const create = {decision:'new_article',assessment:{...assessment,target_article_id:null,canonical_topic_id:null,
    same_topic:false,independent_topic:true}};
  assert.equal(decidePlacement(create,request).decision,'needs_review');
  const changed = {...assessment,target_article_id:compared[1].id,canonical_topic_id:null};
  assert.equal(decidePlacement({assessment:changed,decision:'extend'},request).decision,'needs_review');
  assert.equal(decidePlacement({decision:'extend',assessment:{...assessment,has_increment:false}},request).decision,'duplicate');
});

test('model comparison gets every definition, full canonical text and source order without private import metadata', async () => {
  const [candidate] = await imported('Flow Matching\n\n补充案例。','md');
  const files = Object.fromEntries(Object.entries(snapshot.proposal_context).map(([name, body])=>[name,body.replaceAll('\r\n','\n')]));
  const {input,instructions} = proposalInput({files,candidate,snapshot,catalog:[]});
  for (const heading of ['判断顺序','新建条件','阅读入口与正式位置','判定示例'])
    assert(instructions.includes('## '+heading));
  assert(!instructions.includes('## 输出与执行'));
  const payload = JSON.parse(input);
  assert.equal(payload.reading_definitions.length,6);
  assert.equal(payload.suggested_topic,'flow-matching');
  assert.deepEqual(payload.document_part,{part:1,total:1});
  assert(!input.includes('private-file.md'));
  assert.equal(payload.comparison_articles[0].markdown,snapshot.articles.find(a=>a.id==='model-architecture').markdown);
});

test('only legacy snapshots can omit the canonical reading placement section', () => {
  const files = Object.fromEntries(Object.entries(snapshot.proposal_context).map(([name,body])=>[name,body.replaceAll('\r\n','\n')]));
  const path = 'ARTICLE_PLACEMENT_STANDARD.md';
  files[path] = files[path].replace(/\n## 阅读入口与正式位置\n[\s\S]*?(?=\n## )/, '');
  const args = {files,candidate:material('VIO'),snapshot,catalog:[]};
  assert.throws(() => proposalInput(args), {code:'proposal_rules_unavailable'});
  const legacy = structuredClone(snapshot);
  delete legacy.architecture.reading_domains;
  const {instructions,input} = proposalInput({...args,snapshot:legacy});
  assert(instructions.includes('## 判断顺序'));
  assert(!instructions.includes('## 阅读入口与正式位置'));
  assert.equal(JSON.parse(input).reading_definitions,undefined);
});
