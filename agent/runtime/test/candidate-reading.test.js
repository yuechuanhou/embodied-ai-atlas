import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {sqliteFixture} from './sqlite-fixture.js';
import {candidateDetail, candidateFor, saveCandidate} from '../src/candidate-review.js';
import {candidateView} from '../src/session-view.js';
import {selectedMaterial, selectionIsCurrent} from '../src/candidate-selection.js';
import {importDocument} from '../src/document-import.js';
import {sendMessage} from '../src/chat.js';
import {epoch} from '../src/common.js';

const owner = 'fixture-owner';
const dist = new URL('../../../dist/', import.meta.url);
const read = path => JSON.parse(readFileSync(new URL(path, dist), 'utf8'));
const site = read(read('knowledge-manifest.json').index_path);

async function setup(t, options = {}) {
  const db = sqliteFixture(t), snapshot = structuredClone(site);
  const {title = 'Flow Matching', body = '解释 Flow Matching 如何生成动作。', placement = {article_id: null, primary_domain: null}} = options;
  const revision = snapshot.revision = 'a'.repeat(40);
  const sync = {checked_at: epoch(), repo_head: revision, published_revision: revision};
  await db.prepare("INSERT INTO knowledge_snapshots(revision,manifest_digest,contract_digest,status,imported_at,activated_at) VALUES(?,?,?,'active',0,0)")
    .bind(revision, 'b'.repeat(64), snapshot.contract_digest).run();
  await db.prepare("INSERT INTO sessions(id,owner_id,created_at,updated_at) VALUES('session',?,0,0)").bind(owner).run();
  await db.prepare(`INSERT INTO knowledge_candidates
    (id,owner_id,session_id,title,dedup_key,status,evidence_status,draft_markdown,placement_json,source_revision,created_at,updated_at)
    VALUES('note',?,'session',?,'note','captured','insufficient',?,?,?,0,0)`)
    .bind(owner, title, body, JSON.stringify(placement), revision).run();
  const load = () => candidateFor(db, 'note', owner);
  const detail = async () => candidateDetail(db, await load(), snapshot);
  const save = async patch => {
    const candidate = await load();
    const before = JSON.parse(candidate.placement_json);
    return saveCandidate({db, owner, candidate, snapshot, sync, body: {
      version: candidate.version, snapshot_revision: revision, title: candidate.title,
      draft_markdown: candidate.draft_markdown, article_id: before.article_id, primary_domain: null,
      status: 'drafting', evidence: null, ...patch,
    }});
  };
  return {db, snapshot, load, save, detail};
}

test('chat, pasted text and document imports suggest the same empty reading domain without rewriting notes', async t => {
  const title = 'N-gram 语言模型', body = title + '\n\n如何统计下一个词的概率？';
  const h = await setup(t, {title, body});
  const ai = h.snapshot.architecture.reading_domains.find(d => d.id === 'ai');
  ai.entries = [];
  const before = await h.load(), detail = await h.detail();
  assert.deepEqual(detail.candidate.placement_view.reading_domains, ['ai']);
  assert.equal(detail.candidate.placement_view.reading_manual, false);
  assert.deepEqual(detail.candidate.placement_view.reading_labels, [ai.name]);
  assert.deepEqual(await h.load(), before);
  for (const format of ['paste', 'md']) {
    const input = {name: format === 'md' ? 'private.md' : '', format, text: body + (format === 'md' ? '\n' : '')};
    const {session_id} = await importDocument(h.db, owner, input, h.snapshot);
    const note = await h.db.prepare('SELECT * FROM knowledge_candidates WHERE session_id=?').bind(session_id).first();
    const imported = (await candidateDetail(h.db, note, h.snapshot)).candidate;
    assert.deepEqual(imported.placement_view.reading_domains, ['ai']);
    assert.equal(imported.placement_view.reading_article_id, null);
    assert.equal(JSON.parse(note.placement_json).document_source.text, input.text);
  }
  const draft = await h.save({});
  assert.equal(draft.candidate.placement_view.domain.id, 'learning');
  assert.equal(draft.candidate.placement_view.reading_manual, false);
});

test('a learning turn sees empty domains and protects imported sources and manually chosen entries', async t => {
  const {db, snapshot, save, load} = await setup(t);
  await save({article_id: 'model-architecture', reading_domains: ['ai'],
    source_draft: {kind: 'experience', reference: 'private-source-draft', supports: 'private-support-text'}});
  const saved = await load();
  const imported = await importDocument(db, owner, {format: 'md', name: 'private-name.md', text: '# private-material'}, snapshot);
  snapshot.architecture.reading_domains.find(d => d.id === 'ai').entries = [];
  const env = {DB: db, MODEL_PROVIDER: 'anthropic', MODEL_NAME: 'synthetic', MODEL_API_KEY: 'synthetic',
    DAILY_CALL_LIMIT: '5', DAILY_TOKEN_LIMIT: '200000'};
  const questions = [];
  const send = (sessionId, candidate_id) => sendMessage({env, ownerId: owner, sessionId, snapshot, fresh: true,
    body: {request_id: crypto.randomUUID(), message: '解释 N-gram 语言模型', reading_context: {}},
    fetchImpl: async (_url, init) => {
      const request = JSON.parse(init.body);
      questions.push(JSON.parse(request.messages[0].content));
      const candidate = {candidate_id, article_id: null, primary_domain: null,
        title: 'N-gram 语言模型', markdown: '推断下一个词的条件概率。'};
      return Response.json({stop_reason: 'end_turn', usage: {input_tokens: 100, output_tokens: 50},
        content: [{type: 'text', text: JSON.stringify({answer: '示例', cited_source_ids: [], candidate})}]});
    }});
  await send('session', 'note');
  assert.deepEqual(await load(), saved);
  assert.equal(questions[0].existing_candidates[0].placement_json.owner_edited, true);
  const generated = await send(imported.session_id, null);
  const fresh = candidateView(await candidateFor(db, generated.candidate_id, owner), snapshot);
  assert(fresh.placement_view.reading_domains.includes('ai'));
  assert.deepEqual(questions[1].existing_candidates, []);
  assert.equal(questions.length, 2);
  for (const q of questions) {
    assert.equal(q.reading_domains.length, 6);
    assert(q.reading_domains.some(d => d.id === 'ai' && d.summary));
    assert.doesNotMatch(JSON.stringify(q), /private-name|private-material|private-support-text|private-source-draft/);
  }
});

test('manual reading choices are scoped, versioned, idempotent and bound to the selected content', async t => {
  const h = await setup(t), detail = await h.detail(), article = detail.articles.find(a => a.id === 'model-architecture');
  assert.equal(detail.reading_domains.length, 6);
  assert.deepEqual(article.reading_domains, ['ai', 'robotics', 'systems-eng']);
  assert.equal(detail.candidate.placement_view.article, null);
  assert.equal(detail.candidate.placement_view.reading_article_id, article.id);
  const ready = {status: 'ready', inclusion_confirmed: true, article_id: article.id};
  const first = await h.save({...ready, reading_domains: ['robotics', 'ai']});
  assert.equal(first.candidate.version, 2);
  const saved = JSON.parse(first.candidate.placement_json);
  assert.equal(saved.primary_domain, article.primary_domain);
  assert.equal(saved.reading_manual, true);
  assert.deepEqual(saved.reading_domains, ['ai', 'robotics']);
  assert.deepEqual(first.candidate.placement_view.reading_domains, saved.reading_domains);
  assert.equal((await selectedMaterial(first.candidate, h.snapshot)).kind, 'owner_selected');
  assert.equal((await h.save({...ready, reading_domains: ['ai', 'robotics']})).unchanged, true);
  assert.equal((await h.save(ready)).unchanged, true);
  const tampered = {...first.candidate, placement_json: JSON.stringify({...saved, reading_domains: ['data']})};
  assert.equal(selectionIsCurrent(tampered, h.snapshot), false);
  assert.equal(selectionIsCurrent(first.candidate, {...h.snapshot, contract_digest: 'e'.repeat(64)}), false);
  const second = await h.save({...ready, reading_domains: ['math']});
  assert.equal(second.candidate.version, 3);
  assert.deepEqual(second.candidate.placement_view.reading_domains, ['math']);
  const draft = await h.save({draft_markdown: '有变化的草稿'});
  assert.deepEqual(draft.candidate.placement_view.reading_domains, ['math']);
  assert.equal(draft.candidate.placement_view.selection_is_current, false);
  assert.equal((await h.save({article_id: 'data-taxonomy'})).candidate.placement_view.reading_manual, false);
  for (const table of ['approvals', 'jobs', 'proposal_versions', 'source_records'])
    assert.equal((await h.db.prepare('SELECT count(*) AS n FROM ' + table).first()).n, 0);
});

test('invalid choices, orphaning, stale saves and missing owner intent fail closed', async t => {
  const h = await setup(t);
  for (const reading_domains of [[], null, 'ai', ['other'], ['ai', 'ai'], ['reference'], [null], ['__proto__']])
    await assert.rejects(h.save({reading_domains}), /invalid_candidate_reading_domains/);
  await assert.rejects(h.save({article_id: 'company-pi', reading_domains: ['ai']}), /invalid_candidate_reading_domains/);
  await assert.rejects(h.save({reading_domains: ['ai'], status: 'ready'}), /candidate_content_required/);
  await assert.rejects(h.save({reading_domains: ['ai'], snapshot_revision: 'e'.repeat(40)}), /candidate_snapshot_changed/);
  await assert.rejects(h.save({reading_domains: ['ai'], version: 2}), /candidate_version_changed/);
  assert.equal((await h.load()).version, 1);
});

test('older append and new-article clients retain their reviewed article and storage domain', async t => {
  const h = await setup(t, {title: 'Synthetic private title', body: 'Synthetic private draft.', placement: {}});
  const article = h.snapshot.articles.find(a => a.id === 'sensors-and-estimation');
  const review = {primary_domain: article.primary_domain, status: 'ready', evidence: {kind: 'experience',
    reference: 'Private source record', supports: 'Synthetic private evidence scope', owner_confirmed: true}};
  for (const article_id of [article.id, null]) {
    const saved = await h.save({...review, article_id});
    assert.equal(saved.candidate.placement_view.review_is_current, true);
    const placement = JSON.parse(saved.candidate.placement_json);
    assert.equal(placement.article_id, article_id);
    assert.equal(placement.primary_domain, article.primary_domain);
    assert.equal(placement.review.basis.schema_version, 1);
    assert.equal(placement.reading_domains, undefined);
    assert.equal((await h.save({...review, article_id})).unchanged, true);
  }
  await assert.rejects(h.save({...review, article_id: article.id, primary_domain: 'foundations'}), /invalid_candidate_placement/);
  await assert.rejects(h.save({...review, primary_domain: null}), /candidate_content_required/);
});

test('legacy targets and notes survive a reading upgrade and a missing target remains unresolved', async t => {
  const placement = {owner_edited: true, article_id: 'model-architecture', primary_domain: 'learning'};
  const h = await setup(t, {placement}), note = await h.load();
  const upgraded = candidateView(note, h.snapshot);
  assert.equal(upgraded.placement_view.article.id, placement.article_id);
  assert.deepEqual(upgraded.placement_view.reading_domains, h.snapshot.architecture.reading_domains
    .filter(d=>d.id==='ai' || d.entries.some(e=>e.article===placement.article_id)).map(d=>d.id));
  assert.equal(upgraded.placement_view.reading_manual, false);
  const withoutTarget = {...h.snapshot, articles: h.snapshot.articles.filter(a => a.id !== placement.article_id)};
  const missing = candidateView(note, withoutTarget);
  assert.equal(missing.placement_view.unresolved, true);
  assert.equal(missing.placement_view.reading_needs_review, true);
  delete h.snapshot.architecture.reading_domains;
  assert.equal((await h.detail()).reading_domains, undefined);
  await assert.rejects(h.save({reading_domains: ['ai']}), /invalid_candidate_reading_domains/);
  await assert.rejects(h.save({primary_domain: null}), /invalid_candidate_placement/);
  assert.deepEqual(await h.load(), note);
});
