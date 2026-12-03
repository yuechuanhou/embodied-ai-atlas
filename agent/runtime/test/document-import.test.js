import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {JSDOM} from 'jsdom';
import {zipSync,strToU8} from 'fflate';
import {harness} from './helpers.js';
import {documentParts} from '../src/document-limits.js';
import {readDocumentFile} from '../src/document-file.js';
import {learningRetrieval} from '../src/knowledge.js';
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
  assert.equal(session.messages.length,0);assert.equal(session.candidates.length,3);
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

test('Chrome uploads a PDF through the deployed client and its authenticated parser under the real CSP',
  {skip:process.platform !== 'linux' || !process.env.GITHUB_ACTIONS},async t=>{
    const h=await harness({MODEL_PROVIDER:'anthropic',MODEL_NAME:'synthetic-test-model',MODEL_API_KEY:'synthetic-key',DAILY_TOKEN_LIMIT:'300000',DAILY_CALL_LIMIT:'5'});
    t.after(h.dispose);await h.sync();
    const question='Encoder counterexample', source=learningRetrieval(h.world.snapshot,question,{}).sources[0];
    h.world.modelResponse={answer:'A scoped answer.',cited_source_ids:[source.source_id],candidate:null,
      conflict:{article_id:source.article_id,original:source.excerpt.slice(0,20),other:'counterexample',reason:'Check scope.'}};
    const pdf=Buffer.from(pdfFixture('BT /F1 12 Tf 10 100 Td (Synthetic encoder note) Tj ET')).toString('base64');
    let finish, lastStage='starting browser';
    const requests=[];
    const result=new Promise(resolve=>{finish=resolve;});
    // A test-only nonce script selects a synthetic file using the ordinary UI.
    // The workbench and worker resources, CSP and application API come from the build.
    const driver=`(async()=>{
      const get=id=>document.getElementById(id);
      const stage=name=>fetch('/test-stage',{method:'POST',body:name});
      async function until(f){for(let i=0;i<300;i++){if(f())return;await new Promise(r=>setTimeout(r,40));}
        throw Error(get('import-error')?.textContent || get('candidate-error')?.textContent || 'UI timed out');}
      try{
        await stage('loading workbench');await until(()=>!get('open-import').disabled);get('open-import').click();
        const transfer=new DataTransfer();transfer.items.add(new File([Uint8Array.from(atob('${pdf}'),c=>c.charCodeAt(0))],'fixture.pdf'));
        get('import-file').files=transfer.files;get('import-file').dispatchEvent(new Event('change'));
        await stage('extracting PDF');await until(()=>!get('import-submit').disabled);
        if(!get('import-text').value.includes('Synthetic encoder note'))throw Error('wrong PDF preview');
        await stage('opening imported note');get('import-submit').click();await until(()=>get('candidate-dialog').open && get('candidate-body').value.includes('Synthetic encoder note'));
        await stage('reading conflict');get('candidate-cancel').click();
        get('question').value='Encoder counterexample';get('form').requestSubmit();
        await until(()=>document.querySelector('.conflict-note') && !get('send').disabled);
        const note=document.querySelector('.conflict-note');if(note.open)throw Error('notice interrupts reading');
        note.querySelector('summary').click();get('question').value='Unsent next question';note.querySelector('button').click();
        const verify=get('verify-dialog');
        if(!verify.open || !get('verify-query').value.includes('counterexample') || verify.scrollWidth>verify.clientWidth+2)throw Error('verification layout');
        get('verify-cancel').click();if(get('question').value!=='Unsent next question')throw Error('draft lost');
        await fetch('/result',{method:'POST',body:'passed'});
      }catch(e){await fetch('/result',{method:'POST',body:'UI: '+e.message});}
    })();`;
    const server=createServer(async(req,res)=>{
      try {
        let bytes='';for await(const chunk of req)bytes+=chunk;
        if(req.url==='/test-stage'){lastStage=bytes;res.end();return;}
        requests.push((req.url || '').split('?')[0]);
        if(req.url==='/result'){res.end();finish(bytes);return;}
        const response=await h.request(req.url,{method:req.method,...(bytes?{body:JSON.parse(bytes)}:{})});
        const headers=Object.fromEntries(response.headers); delete headers['content-length'];delete headers['content-encoding'];
        let body=typeof response.data==='string'?response.data:JSON.stringify(response.data);
        if(req.url==='/'){
          const nonce=headers['content-security-policy'].match(/'nonce-([^']+)'/)[1];
          body=body.replace('</body>','<script nonce="'+nonce+'">'+driver+'</script></body>');
        }
        res.writeHead(response.status,headers);res.end(body);
      }catch(error){res.writeHead(500);res.end();finish(String(error));}
    });
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const profile=await mkdtemp(path.join(tmpdir(),'orbit-fixture-'));
    const browser=spawn('google-chrome',['--headless=new','--window-size=420,850','--no-first-run','--disable-background-networking','--disable-extensions',
      '--user-data-dir='+profile,'http://127.0.0.1:'+server.address().port+'/'],{stdio:'ignore'});
    const exited=new Promise(resolve=>{browser.on('close',code=>{finish('Chrome exited '+code);resolve();});});
    browser.on('error',error=>finish(error.message));
    const timer=setTimeout(()=>finish('Chrome fixture timed out at '+lastStage+'; resources: '+requests.slice(-15).join(' ')),75000);
    try{assert.equal(await result,'passed');}
    finally{clearTimeout(timer);browser.kill();await exited;server.closeAllConnections();server.close();await rm(profile,{force:true,recursive:true,maxRetries:3});}
  });
