import {extractPdf} from './document-pdf.js';
self.onmessage = async event => {
  try {self.postMessage({type:'document-result',value:await extractPdf(event.data)});}
  catch (error) {self.postMessage({type:'document-result',error:/^document_[a-z_]+$/.test(error.message) ? error.message : 'document_file_invalid'});}
};
