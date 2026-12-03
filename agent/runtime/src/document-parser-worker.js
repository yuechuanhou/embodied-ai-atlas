import {extractPdf} from './document-pdf.js';
self.onmessage = async event => {
  try {self.postMessage({value:await extractPdf(event.data)});}
  catch (error) {self.postMessage({error:/^document_[a-z_]+$/.test(error.message) ? error.message : 'document_file_invalid'});}
};
