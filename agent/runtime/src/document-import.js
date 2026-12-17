import {epoch, exactKeys, requireValue, sha256, uid} from './common.js';
import {classifyReading} from './reading-classification.js';
import {DOCUMENT_CHAR_LIMIT, documentParts} from './document-limits.js';

export async function importDocument(db, owner, body, snapshot) {
  requireValue(exactKeys(body, ['text', 'format', 'name']) && ['paste','txt','md','docx','pdf'].includes(body.format) &&
    typeof body.name === 'string' && body.name.length <= 255 && !/[\u0000-\u001f\u007f]/u.test(body.name) &&
    typeof body.text === 'string' && body.text.trim() && !/[\u0000-\u0008\u000b\u000e-\u001f\u007f]/u.test(body.text), 400, 'invalid_document');
  requireValue(body.text.length <= DOCUMENT_CHAR_LIMIT, 413, 'document_too_long');
  requireValue(snapshot, 409, 'knowledge_not_ready');
  const source = body.text.replace(/\r\n?/g, '\n');
  const digest = await sha256(source);
  const key = await sha256('atlas-import-v1:' + owner + ':' + digest);
  const id = [key.slice(0,8), key.slice(8,12), key.slice(12,16), key.slice(16,20), key.slice(20,32)].join('-');
  const existing = () => db.prepare('SELECT summary_json FROM sessions WHERE id=? AND owner_id=?').bind(id, owner).first();
  const reused = row => {
    const info = JSON.parse(row.summary_json).document_import;
    requireValue(info?.digest === digest, 409, 'document_import_conflict');
    return {session_id:id, parts:info.parts, reused:true};
  };
  const previous = await existing();
  if (previous) return reused(previous);
  const parts = documentParts(source);
  // A mechanical split in mid-sentence cannot justify a separate article.
  const cut = i => i > 0 && i < parts.length && !/[。！？.!?]\s*$/u.test(parts[i-1]) &&
    !/\n\s*\n|^\s*#/u.test(parts[i-1].slice(-1) + parts[i].slice(0,4));
  const firstLine = value => value.split('\n').find(line=>line.trim())?.replace(/^\s*#+\s*/, '').trim() || '文档';
  const safeTitle = (value, n) => Array.from(value.replace(/[\u0000-\u001f\u007f]/gu, ' ')).slice(0,n).join('').trim();
  const title = safeTitle(firstLine(source), 60), now = epoch();
  const summary = {title:'导入 · ' + title, document_import:{digest, name:body.name, format:body.format, parts:parts.length}};
  const statements = [db.prepare('INSERT INTO sessions(id,owner_id,summary_json,created_at,updated_at) VALUES(?,?,?,?,?)')
    .bind(id, owner, JSON.stringify(summary), now, now)];
  for (const [i, part] of parts.entries()) {
    const heading = safeTitle(firstLine(part), 65);
    const recommendation = classifyReading(snapshot, {title:heading, draft_markdown:part});
    const placement = {primary_domain:recommendation.primary_domain, article_id:null,
      document_source:{text:part, part:i+1, total:parts.length, name:body.name, format:body.format,
        ...((cut(i) || cut(i+1)) ? {incomplete:true} : {})}};
    statements.push(db.prepare(`INSERT INTO knowledge_candidates
      (id,owner_id,session_id,title,dedup_key,status,evidence_status,draft_markdown,placement_json,source_revision,created_at,updated_at)
      VALUES(?,?,?,?,?,'captured','insufficient',?,?,?,?,?)`).bind(uid(), owner, id,
      parts.length > 1 ? (i+1) + '/' + parts.length + ' · ' + heading : heading,
      'import:' + digest + ':' + i, part, JSON.stringify(placement), snapshot.revision, now+i, now+i));
  }
  try {await db.batch(statements);}
  catch (error) {const concurrent = await existing(); if (concurrent) return reused(concurrent); throw error;}
  return {session_id:id, parts:parts.length, reused:false};
}
