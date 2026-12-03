import {getDocument} from 'unpdf/pdfjs';
import {DOCUMENT_BYTE_LIMIT, DOCUMENT_CHAR_LIMIT} from './document-limits.js';

export async function extractPdf(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length > DOCUMENT_BYTE_LIMIT) throw Error('document_file_limit');
  const task = getDocument({data:bytes, useWasm:false, useWorkerFetch:false, disableWorkerRendering:true, isOffscreenCanvasSupported:false, isImageDecoderSupported:false, isEvalSupported:false, disableFontFace:true, verbosity:0});
  try {
    const doc = await task.promise;
    if (doc.numPages > 250) throw Error('document_page_limit');
    const paragraphs = [], emptyPages = []; let length = 0;
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i), stream = page.streamTextContent().getReader();
      const parts = [];
      try {
        for (;;) {
          const {done,value} = await stream.read(); if (done) break;
          for (const item of value.items) if (typeof item.str === 'string') {
            length += item.str.length + 1;
            if (length > DOCUMENT_CHAR_LIMIT) throw Error('document_too_long');
            parts.push(item.str + (item.hasEOL ? '\n' : ' '));
          }
        }
      } finally {stream.releaseLock(); page.cleanup();}
      const line = parts.join('').trim();
      if (line) paragraphs.push(line); else emptyPages.push(i);
    }
    if (!paragraphs.length) throw Error('document_no_text');
    return {text:paragraphs.join('\n\n'),emptyPages};
  } catch (e) {if (e.name === 'PasswordException') throw Error('document_password'); throw e;}
  finally {await task.destroy();}
}
