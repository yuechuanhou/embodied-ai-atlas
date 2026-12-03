import {unzipSync} from 'fflate/browser';
import {DOCUMENT_BYTE_LIMIT, DOCUMENT_CHAR_LIMIT} from './document-limits.js';

function fail(code) {throw new Error(code);}
function decode(bytes) {
  try {return new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
  catch {fail('document_encoding');}
}
function wordText(bytes) {
  let count = 0;
  const entries = unzipSync(bytes,{filter(entry) {
    if (entry.name !== 'word/document.xml') return false;
    if (++count > 1 || entry.originalSize > 8 * 1024 * 1024) fail('document_file_limit');
    return true;
  }});
  const xml = entries['word/document.xml'];
  if (!xml) fail('document_file_invalid');
  const source = decode(xml);
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) fail('document_file_invalid');
  const doc = new DOMParser().parseFromString(source,'application/xml');
  const ns = doc.documentElement.namespaceURI;
  if (doc.documentElement.localName !== 'document' || !['http://schemas.openxmlformats.org/wordprocessingml/2006/main','http://purl.oclc.org/ooxml/wordprocessingml/main'].includes(ns)) fail('document_file_invalid');
  const lines = [];
  for (const p of doc.getElementsByTagNameNS(ns,'p')) {
    const tokens = [];
    for (const el of p.getElementsByTagNameNS(ns,'*')) {
      if (el.localName==='t') tokens.push(el.textContent);
      else if (el.localName==='tab') tokens.push('\t');
      else if (el.localName==='br' || el.localName==='cr') tokens.push('\n');
    }
    if (tokens.length) lines.push(tokens.join(''));
  }
  return lines.join('\n\n');
}

export async function readDocumentFile(file, readPdf) {
  if (file.size > DOCUMENT_BYTE_LIMIT) fail('document_file_limit');
  const ext = file.name.split('.').at(-1).toLowerCase();
  const format = ext === 'markdown' ? 'md' : ext;
  if (!['txt','md','docx','pdf'].includes(format)) fail('document_format');
  const bytes = new Uint8Array(await file.arrayBuffer());
  let result;
  if (format==='pdf') result = await readPdf(bytes);
  else if (format==='docx') result = {text:wordText(bytes)};
  else result = {text:decode(bytes)};
  if (!result.text.trim()) fail('document_no_text');
  if (/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/u.test(result.text)) fail('invalid_document');
  if (result.text.length > DOCUMENT_CHAR_LIMIT) fail('document_too_long');
  return {...result,format};
}
