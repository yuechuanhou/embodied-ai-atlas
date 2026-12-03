import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {harness} from './helpers.js';
import {learningRetrieval} from '../src/knowledge.js';
import {publicationFixture} from './publication-helpers.js';
import {correctedParagraph,groundedNotice,correctionRequested} from '../src/conflicts.js';
import {researchResult,verificationQuery} from '../src/research.js';

test('approved correction replaces one paragraph and keeps all private evidence outside the public PR',async t=>{
  const h=await publicationFixture(t,{},{simple:true,releaseScope:'merge_and_deploy',correction:true});
  const d=(await h.request('/api/proposals/'+h.candidate+'?version=1')).data;
  assert.equal(d.review.operation,'correct_article'); assert.equal(d.files[0].before_utf8,h.article.markdown);
  const p=h.preview.preview;
  assert.equal(p.file.after_utf8,correctedParagraph(h.article.markdown,d.review.original,d.review.replacement));
  assert.equal(JSON.parse(p.commit_message.split('Atlas-Publication: ')[1]).schema_version,3);
  assert(!JSON.stringify(p).includes('Synthetic private draft.'));
  await h.start();h.world.publication.checks='success';assert.equal((await h.read()).data.status,'deploying');
  h.deploy();assert.equal((await h.read()).data.status,'published');
});

test('an ordinary conflict only persists a notice, an owner correction creates a private note, and only verification enables search',async t=>{
  const h=await harness({MODEL_PROVIDER:'anthropic',MODEL_NAME:'synthetic-test-model',MODEL_API_KEY:'synthetic-key',DAILY_TOKEN_LIMIT:'200000',DAILY_CALL_LIMIT:'10'});
  t.after(h.dispose);await h.sync();const id=await h.session();
  const ask=message=>h.request('/api/sessions/'+id+'/messages',{method:'POST',body:{request_id:randomUUID(),message,reading_context:{article_id:'sensors-and-estimation'}}});
  const question='Encoder counterexample', context={article_id:'sensors-and-estimation'};
  const source=learningRetrieval(h.world.snapshot,question,context).sources[0];
  const original=source.excerpt.slice(0,16);
  h.world.modelResponse={answer:'Scoped answer',cited_source_ids:[source.source_id],candidate:null,
    conflict:{article_id:source.article_id,original,other:'counterexample',reason:'Compare operating conditions.'}};
  const ordinary=await ask(question);assert.equal(ordinary.status,200,JSON.stringify(ordinary.data));assert.equal(ordinary.data.conflict.original,original);assert.equal(ordinary.data.candidate_id,null);
  assert.equal(h.world.modelCalls[0].request.tools,undefined);
  const explicit=await ask('请把这句话改成仅适用于 Encoder counterexample');assert.equal(explicit.status,200,JSON.stringify(explicit.data));assert(explicit.data.candidate_id);
  const stored=(await h.request('/api/sessions/'+id)).data;assert.equal(stored.candidates.length,1);
  assert.equal(JSON.parse(stored.messages[1].metadata_json).conflict.original,original);
  h.world.researchResponse={stop_reason:'end_turn',content:[{type:'web_search_tool_result',content:[{type:'web_search_result',url:'https://example.org/paper'}]},
    {type:'text',text:'Scoped result',citations:[{type:'web_search_result_location',url:'https://example.org/paper',title:'Primary source'}]}],usage:{input_tokens:50,output_tokens:20}};
  const verified=await ask('请联网核实：public query');assert.equal(verified.status,200,JSON.stringify(verified.data));assert.equal(verified.data.references[0].title,'Primary source');
  const req=h.world.modelCalls.at(-1).request;assert.equal(req.tools[0].name,'web_search');assert.equal(req.messages[0].content,'public query');assert.equal(verified.data.candidate_id,null);
  assert.equal((await h.db.prepare('SELECT count(*) n FROM jobs').first()).n,0);
});

test('correction boundaries, grounded notices and explicit research',()=>{
  const md='# Title\n\nA scoped statement.\n\nOther content.\n';
  assert.equal(correctedParagraph(md,'A scoped statement.','A better statement.'),md.replace('scoped','better'));
  for(const [before,from,to] of [[md,'# Title','New title'],[md,'Other','B'],[md,'Other content.','## heading'],[md+'\nOther content.\n','Other content.','Changed.'],['# T\n\n~~~\n\nA plain line\n\n~~~\n','A plain line','Changed.']])
    assert.equal(correctedParagraph(before,from,to),null);
  const sources=[{article_id:'vio',title:'VIO',excerpt:'This is the original claim.'}];
  const notice={article_id:'vio',original:'original claim',other:'counterexample',reason:'conditions differ'};
  assert(groundedNotice(notice,sources,'counterexample','')); assert.equal(groundedNotice(notice,sources,'unrelated',''),null);
  assert(correctionRequested('请把这句话改成仅适用于系统 A。'));assert(!correctionRequested('这里写错了吗？'));
  assert.equal(verificationQuery('暂时不用核实。'),null);assert.equal(verificationQuery('请联网核实：example'),'example');
  assert.deepEqual(researchResult({content:[{type:'text',text:'unsupported'}]},'anthropic').references,[]);
  const citation={type:'web_search_result_location',url:'https://example.org/paper',title:'Original paper'};
  const report=researchResult({content:[{type:'web_search_tool_result',content:[{type:'web_search_result'}]},{type:'text',text:'Scoped conclusion',citations:[citation]}]},'anthropic');
  assert.equal(report.references[0].url,citation.url);
});
