import {correctionRequested,groundedNotice} from './conflicts.js';
import {verificationInstructions,verificationQuery} from './research.js';
import {ApiError, canonical, epoch, exactKeys, requireValue, sha256, text, uid} from './common.js';
import {modelConfiguration, modelInput, callMeteredModel, validateModelResult} from './model.js';
import {learningRetrieval, readingContext} from './knowledge.js';
import {defaultOrganization} from './candidate-organization.js';
import {HISTORY_SCAN_LIMIT} from './conversation-context.js';
import {knowledgeOnlyNote} from './article-body.js';

export async function sendMessage({body, sessionId, ownerId, env, snapshot, fresh, fetchImpl}) {
  requireValue(exactKeys(body, ['request_id', 'message', 'reading_context', 'selected_text']) &&
    typeof body.request_id === 'string' && body.request_id.length === 36 && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(body.request_id) && text(body.message, 4000) &&
    (body.selected_text === undefined || typeof body.selected_text === 'string' && body.selected_text.length <= 2000), 400, 'invalid_message');
  const db = env.DB, requestId = body.request_id, now = epoch(), inputDigest = await sha256(canonical(body));
  const session = await db.prepare('SELECT * FROM sessions WHERE id=? AND owner_id=?').bind(sessionId, ownerId).first();
  requireValue(session, 404, 'session_not_found'); requireValue(session.status === 'active', 409, 'session_archived');
  const existing = await db.prepare('SELECT * FROM runtime_requests WHERE id=? AND owner_id=? AND session_id=?')
    .bind(requestId, ownerId, sessionId).first();
  if (existing) {
    requireValue(existing.input_digest === inputDigest, 409, 'request_id_reused');
    if (existing.status === 'completed') return JSON.parse(existing.response_json);
    throw new ApiError(409, existing.status === 'failed' ? existing.error_code : 'request_in_progress');
  }
  const context = readingContext(body.reading_context, snapshot), selected = body.selected_text || '';
  let claim;
  try {
    claim = await db.batch([
      db.prepare("INSERT INTO runtime_requests(id,owner_id,session_id,input_digest,status,created_at,updated_at) VALUES(?,?,?,?,'pending',?,?)")
        .bind(requestId, ownerId, sessionId, inputDigest, now, now),
      db.prepare('UPDATE sessions SET active_request_id=?,lease_until=?,updated_at=?,reading_context_json=? WHERE id=? AND owner_id=? AND (active_request_id IS NULL OR lease_until<=?) RETURNING id')
        .bind(requestId, now + 90, now, canonical(context), sessionId, ownerId, now),
    ]);
  } catch { throw new ApiError(409, 'request_in_progress'); }
  if (!claim[1].results.length) {
    await db.prepare("UPDATE runtime_requests SET status='failed',error_code='session_busy' WHERE id=? AND owner_id=?").bind(requestId, ownerId).run();
    throw new ApiError(409, 'session_busy');
  }
  try {
    const max = await db.prepare('SELECT COALESCE(MAX(sequence),0) AS value FROM messages WHERE session_id=?').bind(sessionId).first();
    const sequence = max.value + 1;
    await db.batch([
      db.prepare("UPDATE runtime_requests SET status='processing' WHERE id=? AND owner_id=?").bind(requestId, ownerId),
      db.prepare("INSERT INTO messages(id,session_id,sequence,role,body,status,metadata_json,created_at) VALUES(?,?,?,'user',?,'complete',?,?)")
        .bind(requestId + ':user', sessionId, sequence, body.message, canonical({reading_context: context, selected_text: selected, revision: snapshot.revision}), now),
    ]);
    const {sources, connections} = learningRetrieval(snapshot, body.message, context), config = modelConfiguration(env);
    // Keep imported documents, source drafts and private review notes out of ordinary chat context.
    const catalog = (await db.prepare("SELECT id,title,placement_json FROM knowledge_candidates WHERE session_id=? AND owner_id=? AND status!='dismissed' AND json_type(placement_json,'$.document_source') IS NULL ORDER BY updated_at DESC LIMIT 12")
      .bind(sessionId, ownerId).all()).results.map(({id, title, placement_json}) => {
        const {article_id, primary_domain, owner_edited} = JSON.parse(placement_json);
        return {id, title, placement_json: {article_id, primary_domain, owner_edited: owner_edited === true}};
      });
    let result, modelUsage = null, contextUsage = null, mode = 'retrieval';
    let query=verificationQuery(body.message);
    if (query!==null && (!query || /^(?:一下)?(?:这个|这条|此处|上面|刚才|这点)(?:的)?(?:分歧|冲突|说法|问题|结论)?[。！!]?$/u.test(query))) {
      const last=await db.prepare("SELECT metadata_json FROM messages WHERE session_id=? AND role='assistant' ORDER BY sequence DESC LIMIT 1").bind(sessionId).first();
      const previous=last && JSON.parse(last.metadata_json).conflict;
      query=previous ? [previous.original, previous.other].join('；对照说法：').slice(0,1800) : '';
    }
    if (query !== null && (!query || !config.ready || !fresh)) {
      result={answer:!query?'请写明要核实的说法，或从分歧提示打开核实问题。':'暂时无法进行联网核实，分歧已保留。',cited_source_ids:[],candidate:null};
    } else if (config.ready && fresh) {
      const history = (await db.prepare("SELECT m.id,m.sequence,m.role,m.body,m.metadata_json FROM messages m JOIN sessions s ON s.id=m.session_id WHERE m.session_id=? AND s.owner_id=? AND m.sequence<? AND m.status='complete' ORDER BY m.sequence DESC LIMIT ?")
        .bind(sessionId, ownerId, sequence, HISTORY_SCAN_LIMIT).all()).results.reverse().map(message => ({id: message.id,
          sequence: message.sequence, role: message.role, body: message.body, revision: JSON.parse(message.metadata_json).revision || null}));
      const input = query !== null ? {instructions:verificationInstructions,input:query,context_usage:null} : modelInput({question: body.message, selectedText: selected, context, history,
        sources: sources.map(s => ({source_id: s.source_id, article_id: s.article_id, topic_id: s.topic_id,
          primary_domain: s.primary_domain, anchor: s.anchor, title: s.title, excerpt: s.excerpt,
          url: s.url, retrieval_kind: s.retrieval_kind})), candidates: catalog, snapshot, connections});
      contextUsage = input.context_usage;
      const reservation = new TextEncoder().encode(input.instructions + input.input).length + config.outputTokens + 1024;
      requireValue(reservation <= config.tokenLimit, 429, 'daily_model_budget_exceeded');
      const day = new Date(now * 1000).toISOString().slice(0, 10);
      const budget = await db.prepare('INSERT INTO usage_daily(owner_id,day,calls,reserved_tokens) VALUES(?,?,1,?) ON CONFLICT(owner_id,day) DO UPDATE SET calls=calls+1,reserved_tokens=reserved_tokens+excluded.reserved_tokens WHERE calls<? AND reserved_tokens+excluded.reserved_tokens<=? RETURNING calls')
        .bind(ownerId, day, reservation, config.callLimit, config.tokenLimit).first();
      requireValue(budget, 429, 'daily_model_budget_exceeded');
      const response = await callMeteredModel({db, owner: ownerId, requestId, day, reservation, env, config, input, fetchImpl, output:{research:query!==null}});
      modelUsage = response.usage;
      mode=query!==null?'research':'model';
      result=query!==null ? response.value : validateModelResult(response.value,snapshot,sources,catalog);
      if (query===null && result.conflict) {
        const reported=groundedNotice(result.conflict,JSON.parse(input.input).sources,body.message,selected);
        result.conflict=reported;
        result.candidate=null;
      }
    } else {
      result = {answer: (fresh ? '模型尚未配置，当前提供站内检索。' : '暂时无法核对最新部署；以下引用来自最近可用快照。') +
        (sources.length ? '已找到相关原文，可从下方入口继续阅读。' : '尚未找到直接内容，已把问题保留为需要查证的私人候选。'),
      cited_source_ids: sources.map(s => s.source_id), candidate: sources.length ? null : {
        candidate_id: null, title: body.message.slice(0, 120), markdown: '待学习的问题：' + body.message,
        article_id: context.article_id || null,
        primary_domain: context.article_id ? snapshot.articles.find(a => a.id === context.article_id).primary_domain : null,
      }};
    }
    const direct = query===null && correctionRequested(body.message);
    if(direct) {
      const original=result.conflict?.original || selected;
      const article=snapshot.articles.find(a=>a.id===(result.conflict?.article_id || context.article_id || result.candidate?.article_id));
      result.candidate={candidate_id:null,title:('纠错 · '+(article?.title || '待定位原文')+' · '+(original || body.message).slice(0,45)).slice(0,160),
        markdown:[original,body.message].filter(Boolean).join('\n\n'),article_id:article?.id || null,primary_domain:article?.primary_domain || null};
    }
    const citations = sources.filter(source => result.cited_source_ids.includes(source.source_id));
    const statements = [], candidate = result.candidate;
    let candidateId = null;
    if (candidate) {
      const dedup = direct ? await sha256('correction:'+requestId) : await sha256(candidate.title.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' '));
      const prior = candidate.candidate_id ? await db.prepare('SELECT * FROM knowledge_candidates WHERE id=? AND owner_id=? AND session_id=?').bind(candidate.candidate_id, ownerId, sessionId).first() :
        await db.prepare('SELECT * FROM knowledge_candidates WHERE session_id=? AND owner_id=? AND dedup_key=?').bind(sessionId, ownerId, dedup).first();
      candidateId = prior?.id || uid();
      // Owner edits and reviews are never silently rewritten by later learning
      // turns. The original draft remains available for explicit Owner review.
      const stored = prior && JSON.parse(prior.placement_json);
      if (!prior || !stored.document_source && stored.owner_edited !== true && !['ready', 'dismissed'].includes(prior.status)) {
      statements.push(db.prepare("INSERT INTO knowledge_candidates(id,owner_id,session_id,title,dedup_key,status,evidence_status,draft_markdown,placement_json,source_revision,created_at,updated_at) VALUES(?,?,?,?,?,'researching','insufficient',?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title,draft_markdown=excluded.draft_markdown,placement_json=excluded.placement_json,source_revision=excluded.source_revision,version=version+1,updated_at=excluded.updated_at")
        .bind(candidateId, ownerId, sessionId, candidate.title, prior?.dedup_key || dedup, knowledgeOnlyNote(candidate.markdown),
          canonical({article_id: candidate.article_id, primary_domain: candidate.primary_domain, unverified: true, ...(direct ? {correction_requested:true, owner_edited:true} : {}),
            organization: candidate.organization || defaultOrganization(candidate.primary_domain)}), snapshot.revision, now, now));
      const sourceId = await sha256(ownerId + ':' + requestId + ':inference');
      statements.push(db.prepare("INSERT INTO source_records(id,owner_id,kind,reference,revision,visibility,checked_at,metadata_json) VALUES(?,?,'inference',?,?,'private',?,?)")
        .bind(sourceId, ownerId, 'session:' + sessionId + '/message:' + requestId, snapshot.revision, now, canonical({verification: 'unverified', mode})));
      statements.push(db.prepare('INSERT INTO candidate_sources(candidate_id,source_id,owner_id,supports) VALUES(?,?,?,?)')
        .bind(candidateId, sourceId, ownerId, 'Conversation provenance only; new technical claims require verification'));
      }
    }
    const output = {request_id: requestId, answer: result.answer, citations, candidate_id: candidateId,
      conflict:result.conflict || null, references:result.references || [], model_usage: modelUsage, context_usage: contextUsage, mode, revision: snapshot.revision, freshness: fresh ? 'current' : 'stale'};
    statements.unshift(db.prepare('INSERT INTO runtime_commit_guards(request_id,valid) SELECT ?,CASE WHEN active_request_id=? AND lease_until>=? THEN 1 ELSE 0 END FROM sessions WHERE id=? AND owner_id=?')
      .bind(requestId, requestId, epoch(), sessionId, ownerId));
    statements.push(db.prepare("INSERT INTO messages(id,session_id,sequence,role,body,status,citations_json,metadata_json,created_at) VALUES(?,?,?,'assistant',?,'complete',?,?,?)")
      .bind(requestId + ':assistant', sessionId, sequence + 1, result.answer, canonical(citations), canonical({revision: snapshot.revision, mode, candidate_id: candidateId, correction_requested:direct, conflict:result.conflict || null, references:result.references || [], model_usage: modelUsage, context_usage: contextUsage}), epoch()));
    statements.push(db.prepare("UPDATE runtime_requests SET status='completed',response_json=?,updated_at=? WHERE id=? AND owner_id=?").bind(canonical(output), epoch(), requestId, ownerId));
    statements.push(db.prepare('UPDATE sessions SET active_request_id=NULL,lease_until=NULL,updated_at=? WHERE id=? AND owner_id=? AND active_request_id=?').bind(epoch(), sessionId, ownerId, requestId));
    statements.push(db.prepare('DELETE FROM runtime_commit_guards WHERE request_id=?').bind(requestId));
    await db.batch(statements); return output;
  } catch (error) {
    const code = error instanceof ApiError ? error.code : 'request_failed';
    await db.batch([
      db.prepare("UPDATE runtime_requests SET status='failed',error_code=?,updated_at=? WHERE id=? AND owner_id=?").bind(code, epoch(), requestId, ownerId),
      db.prepare('UPDATE sessions SET active_request_id=NULL,lease_until=NULL WHERE id=? AND owner_id=? AND active_request_id=?').bind(sessionId, ownerId, requestId),
    ]);
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, code);
  }
}
