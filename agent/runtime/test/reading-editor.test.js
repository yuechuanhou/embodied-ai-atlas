import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {JSDOM} from 'jsdom';
import {createCandidateEditor} from '../src/candidate-editor.js';
import {createProposalEditor} from '../src/proposal-editor.js';

// Use the production dialog templates without booting or authenticating a Worker.
const template = readFileSync(new URL('../src/workbench.js', import.meta.url), 'utf8');
const dialogs = template.match(/<dialog id="(?:candidate|proposal)-dialog"[\s\S]*?<\/dialog>/g).join('');
const labels = [['math','数学'],['computing','计算系统'],['data','数据工程'],['ai','人工智能'],['robotics','机器人学'],['systems-eng','系统工程']]
  .map(([id,name]) => ({id,name,en:id,summary:name}));
const article = {id:'model-architecture',title:'VLA、Diffusion 与 Flow Matching',primary_domain:'learning',reading_domains:['ai','robotics']};
const note = {id:'private-note',version:3,status:'captured',title:'Flow Matching',draft_markdown:'怎样学习速度场？',
  placement_json:JSON.stringify({article_id:null,primary_domain:null}),
  placement_view:{reading_domains:['ai','robotics'],reading_article_id:article.id,reading_reason:'这篇文章已有相关小节。',
    organization:{status:'fits',label:'可按现有架构归档',reason:'已有相关正文。'}}};

function fixture(t, {savedResult, version=4, legacy=false}={}) {
  const dom = new JSDOM('<button id="close-candidates"></button><div id="candidates"></div>'+dialogs);
  const prior = globalThis.document;
  globalThis.document = dom.window.document;
  t.after(() => {dom.window.close(); if (prior) globalThis.document = prior; else delete globalThis.document;});
  const get = id => document.getElementById(id);
  for (const dialog of document.querySelectorAll('dialog')) {
    dialog.showModal = () => {dialog.open = true;};
    dialog.close = () => {dialog.open = false; dialog.dispatchEvent(new dom.window.Event('close'));};
  }
  const files=[{path:'content/architecture.json',before_utf8:'{}',after_utf8:'{"reading_domains":[]}'}];
  const writes=[];
  const api = async (path, method='GET', body) => {
    if (method !== 'GET') writes.push({method,path,body});
    if (method === 'PATCH') return {candidate:{...note,version:4}};
    if (method === 'POST' && path.endsWith('/proposals')) return {decision:'reading_entries', proposal_version:2};
    if (path.endsWith('/proposals')) return {candidate_version:version,snapshot_revision:'revision',saved_result:savedResult};
    if (path.endsWith('/publication?version=2')) return {status:'private_review',release_scope:'merge_and_deploy',binding:{patch_digest:'patch'}};
    if (path.endsWith('/private-note?version=2')) return {
      proposal:{proposal_id:note.id,proposal_version:2,patch_digest:'patch',summary:'入口调整',evidence:[]},versions:[{proposal_version:2}],files,
      review:{operation:'reading_entries',article_title:article.title,reading_labels:labels,previous_reading_domains:article.reading_domains,
        reading_domains:['math','robotics'],reason:'按阅读目标调整文章入口。'}};
    if (path.endsWith('/private-note')) return {candidate:note, snapshot_revision:'revision',reading_domains:legacy ? undefined : labels,
      domains:[{id:'motion',title:'运动控制'},{id:'learning',title:'机器人学习'},{id:'industry',title:'研究'}],
      articles:[article,{id:'geometry',primary_domain:'motion',title:'逆运动学',reading_domains:['math']},
        {id:'case',primary_domain:'industry',title:'研究案例',reading_domains:[]}]};
    throw Error('Unexpected API request '+path);
  };
  const options = {get,api,isBusy:()=>false,announce:()=>{},onBusy:()=>{},onSaved:()=>{}};
  const proposals = createProposalEditor({...options, editReadings:(id,source,target)=>candidates.open(id,source,target)});
  const candidates = createCandidateEditor({...options,onPrepare:(item,opts)=>proposals.open(item,null,{prepare:true,...opts})});
  const choose = id => {get('candidate-article').value=id;get('candidate-article').dispatchEvent(new dom.window.Event('change'));};
  const chip = id => document.querySelector('[data-reading-id="'+id+'"]');
  const submit = id => get('candidate-form').onsubmit({submitter:get(id),preventDefault:()=>{}});
  return {get,chip,writes,choose,submit,candidates,proposals};
}

test('reading chips are scoped per article and protect the final discoverable entry', async t => {
  const {candidates,choose,chip,get,submit,writes}=fixture(t);
  await candidates.open(note.id);
  assert.equal(get('candidate-primary').hidden,true);
  assert.equal(get('candidate-article').value,'');
  assert.equal(get('candidate-prepare').disabled,false);
  assert.equal(get('candidate-reading-options').childElementCount,6);
  get('candidate-reading-target').click();
  assert.equal(get('candidate-article').value,article.id);
  assert.equal(get('candidate-reading-only').hidden,true);
  chip('ai').click(); chip('robotics').click();
  assert.equal(chip('robotics').getAttribute('aria-pressed'),'true');
  assert.match(get('candidate-reading-hint').textContent,/至少保留/);
  choose('geometry');
  assert.equal(chip('math').getAttribute('aria-pressed'),'true');
  assert.equal(chip('robotics').getAttribute('aria-pressed'),'false');
  choose('case'); assert.equal(get('candidate-readings').hidden,true);
  choose(article.id);
  assert.equal(chip('ai').getAttribute('aria-pressed'),'false');
  chip('math').click();
  assert.equal(get('candidate-reading-only').hidden,false);
  await submit('candidate-reading-only');
  assert.equal(writes.length,2);
  const [save,preview]=writes;
  assert.equal(save.body.primary_domain,'learning');
  assert.equal(save.body.status,'ready');
  assert.equal(save.body.inclusion_confirmed,true);
  assert.deepEqual(save.body.reading_domains,['math','robotics']);
  assert.equal(preview.body.reading_only,true);
  assert.equal(preview.body.candidate_version,4);
  assert(!('regenerate' in preview.body));
  const content=get('proposal-content').textContent;
  assert.match(content,/新增 · 数学/); assert.match(content,/移除 · 人工智能/);
  assert.match(content,/仅调整阅读入口/);
  assert(!/拟新增正文|追加已有文章|本稿生成用量/.test(content));
  assert(get('proposal-generate').hidden);
});

test('opening and saving an automatic reading suggestion does not silently lock its placement',async t=>{
  const {candidates,submit,writes}=fixture(t);
  await candidates.open(note.id);
  await submit('candidate-save');
  assert.equal(writes.length,1);
  assert(!('reading_domains' in writes[0].body));
  assert.equal(writes[0].body.primary_domain,null);
  assert.equal(writes[0].body.article_id,null);
});

test('confirming a recommended target keeps manual choices but never applies them to a different article',async t=>{
  const {candidates,choose,chip,get,submit,writes}=fixture(t);
  await candidates.open(note.id);
  chip('data').click();
  get('candidate-reading-target').click();
  assert.equal(chip('data').getAttribute('aria-pressed'),'true');
  choose('geometry');
  assert.equal(chip('data').getAttribute('aria-pressed'),'false');
  choose(article.id);
  await submit('candidate-save');
  assert.deepEqual(writes[0].body.reading_domains,['data','ai','robotics']);
});

test('a duplicate can be read or reopened for entry editing without billing or publishing',async t=>{
  const {proposals,get,writes}=fixture(t,{savedResult:{decision:'duplicate',existing_article:article,reason:'已有相同讲解。',editorial_notes:''}});
  await proposals.open(note);
  assert(get('proposal-content').querySelector('a').href.endsWith('?page='+article.id));
  document.querySelector('.proposal-edit-entries').click();
  await Promise.resolve();
  assert.equal(get('candidate-article').value,article.id);
  assert.equal(get('candidate-dialog').open,true);
  assert.equal(writes.length,0);
});

test('a changed candidate cannot silently replace an explicit reading-only preview', async t=>{
  const {proposals,get,writes}=fixture(t,{version:5});
  await proposals.open(note,null,{prepare:true,readingOnly:true});
  assert.match(get('proposal-error').textContent,/候选已更新/);
  assert.equal(writes.length,0);
});

test('legacy snapshots keep the original editor and domain restriction',async t=>{
  const {candidates,get}=fixture(t,{legacy:true});
  await candidates.open(note.id);
  assert.equal(get('candidate-primary').hidden,false);
  assert.equal(get('candidate-readings').hidden,true);
  assert.equal(get('candidate-prepare').disabled,true);
  get('candidate-domain').value='motion';get('candidate-domain').onchange();
  assert.deepEqual([...get('candidate-article').options].map(o=>o.value),['','geometry']);
});
