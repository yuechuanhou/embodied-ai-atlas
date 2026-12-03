import {readDocumentFile} from './document-file.js';
import {DOCUMENT_CHAR_LIMIT, documentParts} from './document-limits.js';

const messages = {
  document_format:'支持 TXT、Markdown、DOCX 和 PDF。其他格式可复制正文粘贴。',
  document_file_limit:'文件过大。请选择不超过 10 MiB 的文件，或按章节粘贴正文。',
  document_too_long:'每次最多导入 120,000 个字符，请分章节导入。',
  document_page_limit:'单份 PDF 最多 250 页，请按章节拆分。',
  document_encoding:'请将文本另存为 UTF-8，或直接粘贴正文。',
  document_no_text:'没有提取到文字。扫描件请先做 OCR，再导入识别后的正文。',
  document_password:'请先在本机打开并另存一份可读取的 PDF。',
  document_file_invalid:'无法提取文档正文，请检查文件，或直接粘贴文字。',
  invalid_document:'请检查正文中的异常字符，或重新粘贴纯文本。',
  knowledge_not_ready:'请先同步 Atlas 知识快照，然后重新导入。',
  authentication_required:'登录已失效，请重新登录。',
};

export function createDocumentImport({get, api, onImported, isBusy}) {
  const dialog=get('import-dialog'), input=get('import-file'), body=get('import-text'), submit=get('import-submit');
  let loading=false, saving=false, version=0, fileFailed=false, format='paste', name='', notice='', cancelPdf;
  function sync() {
    submit.disabled = saving || loading || fileFailed || !body.value.trim() || body.value.length > DOCUMENT_CHAR_LIMIT;
    input.disabled = saving || loading;
    get('import-reset').disabled = saving;
    get('import-close').disabled = saving;
    body.readOnly = saving || loading || format !== 'paste';
    const n=body.value.length, parts=n && n <= DOCUMENT_CHAR_LIMIT ? documentParts(body.value).length : 0;
    get('import-count').textContent = (notice ? notice+' ' : '') + (n > DOCUMENT_CHAR_LIMIT ? messages.document_too_long :
      n ? n.toLocaleString()+' 个字符'+(parts>1 ? '，将分为 '+parts+' 条可分别整理的笔记。' : '') : '');
  }
  function clear() {
    ++version; cancelPdf?.(); loading=false; fileFailed=false; format='paste'; name=''; notice='';
    input.value=''; body.value=''; get('import-error').textContent=''; sync();
  }
  function pdf(bytes) {
    return new Promise((resolve,reject)=>{
      const worker=new Worker('/document-parser.js');
      const finish=(callback,value)=>{clearTimeout(timer); worker.terminate(); cancelPdf=null; callback(value);};
      const timer=setTimeout(()=>finish(reject,Error('document_file_invalid')),45000);
      cancelPdf=()=>finish(reject,Error('cancelled'));
      worker.onmessage=({data})=>{
        if(data?.type !== 'document-result')return;
        if(data.error)finish(reject,Error(data.error));
        else finish(resolve,data.value);
      };
      worker.onerror=()=>finish(reject,Error('document_file_invalid'));
      worker.postMessage(bytes,[bytes.buffer]);
    });
  }
  get('open-import').onclick = () => {if (isBusy()) return; dialog.showModal(); sync(); body.focus();};
  get('import-close').onclick = () => dialog.close();
  dialog.addEventListener('cancel',e=>{if(saving)e.preventDefault();});
  dialog.addEventListener('close',()=>{if(loading)clear();});
  get('import-reset').onclick=()=>{clear();body.focus();};
  body.oninput=()=>{fileFailed=false;get('import-error').textContent='';sync();};
  input.onchange=async()=>{
    const file=input.files?.[0]; if (!file) return;
    const current=++version; loading=true; get('import-error').textContent='';notice='正在提取正文…';sync();
    try {
      const result=await readDocumentFile(file,pdf);
      if(current!==version)return;
      fileFailed=false; body.value=result.text; format=result.format; name=file.name;
      notice=result.emptyPages?.length ? '第 '+result.emptyPages.join('、')+' 页未提取到文字，请核对下方正文。' : '';
    } catch(error) {
      if(current!==version)return;
      fileFailed=true;input.value='';notice='';get('import-error').textContent=messages[error.message] || messages.document_file_invalid;
    } finally {if(current===version){loading=false;sync();}}
  };
  get('import-form').onsubmit=async event=>{
    event.preventDefault();if(submit.disabled || isBusy())return;
    saving=true;sync();get('import-error').textContent='';
    try {
      const result=await api('/api/document-imports','POST',{text:body.value,format,name});
      // Keep the source for an idempotent retry if refreshing the saved session fails.
      await onImported(result,()=>{dialog.close();clear();});
    } catch(error){get('import-error').textContent=messages[error.message] || '暂时无法确认导入结果，原文仍保留。可以再次导入同一份正文。';}
    finally {saving=false;sync();}
  };
}
