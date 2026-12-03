import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {JSDOM} from 'jsdom';
import {zipSync,strToU8} from 'fflate';
import {harness} from './helpers.js';
import {documentParts} from '../src/document-limits.js';
import {readDocumentFile} from '../src/document-file.js';
import {extractPdf} from '../src/document-pdf.js';

function pdfFixture(contents) {
  const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>','<< /Length '+contents.length+' >>\nstream\n'+contents+'\nendstream'];
  let value='%PDF-1.4\n';const offsets=[0];
  for(const [i,object] of objects.entries()){offsets.push(value.length);value+=(i+1)+' 0 obj\n'+object+'\nendobj\n';}
  const start=value.length;value+='xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n';
  return new TextEncoder().encode(value);
}

test('real PDF text layer and DOCX paragraphs become editable Unicode source text',async t=>{
  const parser=new JSDOM().window; t.after(()=>parser.close());
  t.mock.method(globalThis,'fetch',()=>{throw Error('extractors may not access a network');});
  const prior=globalThis.DOMParser;globalThis.DOMParser=parser.DOMParser;t.after(()=>{globalThis.DOMParser=prior;});
  const docx=zipSync({'word/document.xml':strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>夹爪</w:t><w:tab/><w:t>标定</w:t></w:r></w:p><w:p><w:r><w:t>第二段</w:t></w:r></w:p></w:body></w:document>')});
  const file=(bytes,name)=>new File([bytes],name);
  assert.equal((await readDocumentFile(file(docx,'中文.docx'))).text,'夹爪\t标定\n\n第二段');
  assert.match((await readDocumentFile(file(pdfFixture('BT /F1 12 Tf 10 100 Td (encoder offset) Tj ET'),'note.pdf'),extractPdf)).text,/encoder offset/);
  await assert.rejects(readDocumentFile(file(pdfFixture(''),'scan.pdf'),extractPdf),/document_no_text/);
  await assert.rejects(readDocumentFile(file(strToU8('sample'),'x.bin')),/document_format/);
  assert.equal((await readDocumentFile(file(strToU8('# 示例'),'note.md'))).text,'# 示例');
});

test('import is owner-only, lossless across long sections, repeatable across formats and private',async t=>{
  const h=await harness();t.after(h.dispose);await h.sync();
  const input={format:'paste',name:'',text:'# VIO\n\n'+('测量误差😀'.repeat(4000))+'\n\n结束。'};
  const post=(body,extra={})=>h.request('/api/document-imports',{method:'POST',body,...extra});
  assert.equal((await post(input,{jwtOverride:null})).status,401);
  assert.equal((await post(input,{headers:{Origin:'https://example.org'}})).status,403);
  assert.equal((await post({...input,text:'x'.repeat(120001)})).status,413);
  const [first,second]=await Promise.all([post(input),post({...input,format:'txt',name:'fixture.txt'})]);
  assert.deepEqual([first.status,second.status].sort(),[200,201]);
  assert.equal(first.data.session_id,second.data.session_id);
  const id=first.data.session_id, session=(await h.request('/api/sessions/'+id)).data;
  assert.equal(session.messages.length,0);assert.equal(session.candidates.length,2);
  assert.equal(session.candidates.map(c=>JSON.parse(c.placement_json).document_source.text).join(''),input.text);
  for(const c of session.candidates)assert(c.draft_markdown.length<=12000);
  assert.equal(documentParts('a'.repeat(11999)+'😀b').join(''),'a'.repeat(11999)+'😀b');
  assert.equal(h.world.modelCalls.length,0);
  assert.equal((await h.db.prepare('SELECT count(*) n FROM jobs').first()).n,0);
  assert.equal((await h.request('/api/sessions/'+id,{method:'DELETE'})).status,200);
  assert.equal((await h.db.prepare('SELECT count(*) n FROM knowledge_candidates WHERE session_id=?').bind(id).first()).n,0);
});

test('imported document material enters the same immutable proposal preparation as an ordinary note',async t=>{
  const h=await harness({MODEL_PROVIDER:'anthropic', MODEL_NAME:'synthetic-test-model',MODEL_API_KEY:'synthetic-key',DAILY_TOKEN_LIMIT:'300000',DAILY_CALL_LIMIT:'10'});
  t.after(h.dispose);await h.sync();
  const imported=await h.request('/api/document-imports',{method:'POST',body:{name:'private-source-name.md',format:'md',text:'# VIO\n\nBounded material about a measurement.'}});
  assert.equal(imported.status,201,JSON.stringify(imported.data));
  const [c]=(await h.request('/api/sessions/'+imported.data.session_id)).data.candidates;
  const snapshot=h.world.snapshot, article=snapshot.articles.find(a=>a.id==='sensors-and-estimation');
  const saved=await h.request('/api/candidates/'+c.id,{method:'PATCH',body:{version:c.version,snapshot_revision:snapshot.revision,
    title:c.title,draft_markdown:c.draft_markdown,primary_domain:article.primary_domain,article_id:article.id,status:'ready',evidence:null,inclusion_confirmed:true,references:[]}});
  assert.equal(saved.status,200,JSON.stringify(saved.data));
  h.world.modelResponse={decision:'extend',narrative:'concept',addition_markdown:'## Synthetic imported note\n\nA calibrated measurement example.',reason:'Matches existing topic.',editorial_notes:'Scope is clear.'};
  const result=await h.request('/api/candidates/'+c.id+'/proposals',{method:'POST',body:{request_id:randomUUID(),candidate_version:saved.data.candidate.version,snapshot_revision:snapshot.revision}});
  assert.equal(result.status,200,JSON.stringify(result.data));assert.equal(result.data.decision,'extend');
  assert.equal(result.data.proposal_version,1);assert.equal(h.world.modelCalls.length,1);
  assert(!JSON.stringify(h.world.modelCalls[0].request).includes('private-source-name.md'));
  const proposal=(await h.request('/api/proposals/'+c.id+'?version=1')).data.proposal;
  assert.equal(proposal.file_changes.length,1);assert(!proposal.file_changes[0].after_utf8.includes('private-source-name'));
});
