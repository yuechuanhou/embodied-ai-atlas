import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {excerptForQuery, learningRetrieval, search, SITE} from '../src/knowledge.js';
import {modelConfiguration, modelInput, validateModelResult} from '../src/model.js';
import {LEARNING_POLICY_VERSION} from '../src/learning-policy.js';
import {harness} from './helpers.js';

const section = (anchor, title, text) => ({anchor, title, text});
function article(id, sections, text = sections.map(s => s.text).join(' ')) {
  return {id, title: id, primary_domain: 'foundations', text, sections, content_digest: 'b'.repeat(64)};
}
function fixture() {
  return {revision: 'a'.repeat(40), contract_digest: 'b'.repeat(64), domains: [{id: 'foundations', name: '基础'}],
    articles: [article('sensor', [section('vio', 'VIO', 'VIO estimates motion.'), section('imu', 'IMU', 'IMU measures inertial signals.')]),
      article('geometry', [section('frames', 'Frames', 'Coordinate frame conventions and transforms.')]),
      article('other', [section('unrelated', 'Unrelated', 'A separate unrelated subject.')])],
    topics: [{id: 'vio', article: 'sensor', anchor: 'vio', title: 'VIO'},
      {id: 'imu', article: 'sensor', anchor: 'imu', title: 'IMU'},
      {id: 'frames', article: 'geometry', anchor: 'frames', title: 'Coordinate Frames'},
      {id: 'unrelated', article: 'other', anchor: 'unrelated', title: 'Unrelated'}],
    relations: [{from: 'vio', type: 'depends_on', to: 'imu'}, {from: 'vio', type: 'depends_on', to: 'frames'}]};
}

test('a query hit late in a long section is retained as a bounded original excerpt', () => {
  const text = '无关的章节开场。'.repeat(600) + 'retargeting requires a concrete correspondence. ' + '后续说明。'.repeat(300);
  const snapshot = {articles: [article('data', [section('teleop', '遥操', text)])], topics: []};
  const results = search(snapshot, 'retargeting');
  assert.equal(results.length, 1); assert(results[0].excerpt.includes('retargeting'));
  assert(results[0].excerpt.length <= 1200); assert(text.includes(results[0].excerpt));
  assert.equal(results[0].url, SITE + '?page=data#teleop');
  const shorter = excerptForQuery(results[0].excerpt, 'retargeting', 150);
  assert(shorter.includes('retargeting')); assert.equal(shorter.length, 150);
  assert(results[0].excerpt.includes(shorter));
});

test('duplicate whole-article and section excerpts do not crowd out other relevant articles', () => {
  const sections = Array.from({length: 4}, (_, i) => section('part-' + i, 'Calibration ' + i, 'calibration '.repeat(10) + i));
  const snapshot = {articles: [article('one', sections), article('two', [section('cal', 'Calibration', 'calibration in another system')])], topics: []};
  const results = search(snapshot, 'calibration', 3);
  assert.equal(results.length, 3); assert(results.some(hit => hit.article_id === 'two'));
  assert(results.every(hit => hit.anchor));
  const identical = {articles: [article('one', [section('a', 'A', 'calibration repeated'), section('b', 'B', 'calibration repeated')])], topics: []};
  assert.equal(search(identical, 'calibration').length, 1);
});

test('technical topic identity outranks generic question wording on the published knowledge fixture', async () => {
  const root = new URL('../../../dist/', import.meta.url);
  const manifest = JSON.parse(await readFile(new URL('knowledge-manifest.json', root), 'utf8'));
  const snapshot = JSON.parse(await readFile(new URL(manifest.index_path, root), 'utf8'));
  const compared = learningRetrieval(snapshot, 'FK 与 IK 有什么关系？');
  assert(compared.sources.slice(0, 2).every(source => ['fk', 'ik'].includes(source.topic_id)));
  const sensor = learningRetrieval(snapshot, '相机与 IMU 时间不同步为什么影响 VIO？');
  assert(sensor.sources.slice(0, 2).some(source => source.topic_id === 'vio'));
  assert(sensor.connections.some(c => c.from.topic_id === 'vio' && c.to.topic_id === 'camera-calibration'));
  assert(search(snapshot, 'What is VIO and how does it work?').slice(0, 2).some(source => source.topic_id === 'vio'));
  const retarget = learningRetrieval(snapshot, '真机遥操数据是如何做的retargeting的呢？');
  assert(retarget.sources.some(source => /retargeting/i.test(source.excerpt)));
});

test('an explicit question is not replaced by unrelated reading context; section-only reading still works', () => {
  const snapshot = fixture(), context = {article_id: 'other', topic_id: 'unrelated', anchor: 'unrelated'};
  const explicit = learningRetrieval(snapshot, 'VIO', context);
  assert.equal(explicit.sources[0].topic_id, 'vio');
  assert(explicit.connections.every(c => c.from.topic_id === 'vio'));
  const reading = search(snapshot, '解释这一段', 6, context);
  assert.equal(reading[0].topic_id, 'unrelated');
});

test('related topics preserve relation direction and receive independent canonical source excerpts', () => {
  const snapshot = fixture(), {sources, connections} = learningRetrieval(snapshot, 'VIO');
  assert.equal(connections.length, 2);
  assert(connections.every(c => c.from.topic_id === 'vio' && c.type === 'depends_on'));
  assert.equal(connections.find(c => c.to.topic_id === 'frames').to.url, SITE + '?page=geometry#frames');
  const related = sources.filter(source => source.retrieval_kind === 'related');
  assert.equal(related.length, 2); assert(related.some(source => source.topic_id === 'frames' && source.excerpt.includes('Coordinate frame')));
  const inverse = learningRetrieval(snapshot, 'IMU');
  assert.equal(inverse.connections[0].from.topic_id, 'vio'); assert.equal(inverse.connections[0].to.topic_id, 'imu');
  assert(inverse.connections[0].meaning.includes('from depends on to'));
});

test('graph context is one hop, deduplicated, bounded and tolerant of absent or invalid edges', () => {
  const snapshot = fixture();
  snapshot.relations.push(snapshot.relations[0], null, {from: 'vio', type: 'invented', to: 'frames'},
    {from: 'vio', type: 'enables', to: 'missing'}, {from: 'vio', type: 'part_of', to: 'vio'},
    {from: 'frames', type: 'depends_on', to: 'unrelated'});
  const result = learningRetrieval(snapshot, 'VIO');
  assert.equal(result.connections.length, 2);
  assert(!result.connections.some(c => c.to.topic_id === 'unrelated'));
  snapshot.relations = undefined; assert.deepEqual(learningRetrieval(snapshot, 'VIO').connections, []);
  const many = fixture();
  for (let i = 0; i < 8; i++) {
    many.articles.push(article('n' + i, [section('topic', 'Neighbor ' + i, 'independent source ' + i)]));
    many.topics.push({id: 'n' + i, article: 'n' + i, title: 'Neighbor ' + i, anchor: 'topic'});
    many.relations.push({from: 'vio', type: 'enables', to: 'n' + i});
  }
  const bounded = learningRetrieval(many, 'VIO');
  assert.equal(bounded.connections.length, 4); assert(bounded.sources.length <= 6);
  assert.equal(bounded.sources.filter(source => source.retrieval_kind === 'related').length, 2);
});

test('learning and article proposal output budgets are independent for both providers', () => {
  for (const [provider, learning, proposal] of [['anthropic', 6144, 4096], ['openai', 4096, 1536]]) {
    const env = {MODEL_PROVIDER: provider};
    assert.equal(modelConfiguration(env).outputTokens, learning);
    assert.equal(modelConfiguration(env, 'proposal').outputTokens, proposal);
  }
  const snapshot = fixture();
  assert.doesNotThrow(() => validateModelResult({answer: 'a'.repeat(20_000), cited_source_ids: [], candidate: null}, snapshot, [], []));
  assert.throws(() => validateModelResult({answer: 'a'.repeat(24_001), cited_source_ids: [], candidate: null}, snapshot, [], []));
});

test('bounded model context preserves the question and current evidence without mutating its inputs', () => {
  const snapshot = fixture(), question = '当前问题'.repeat(1000);
  const sources = [{source_id: 'current', excerpt: '原文'.repeat(1200)}];
  const connections = Array.from({length: 8}, () => ({description: '关联'.repeat(1000)}));
  const before = JSON.stringify({sources, connections});
  const input = modelInput({question, selectedText: '选文'.repeat(1000), context: {},
    history: Array.from({length: 8}, () => ({role: 'user', body: '历史'.repeat(400)})), sources, candidates: [], snapshot, connections});
  const data = JSON.parse(input.input);
  assert(new TextEncoder().encode(input.instructions + input.input).length <= 24_000);
  assert.equal(data.question, question); assert.equal(data.sources[0].source_id, 'current');
  assert.equal(data.learning_policy_version, LEARNING_POLICY_VERSION);
  assert.equal(JSON.stringify({sources, connections}), before);
});

test('a real Worker turn supplies graph evidence in one call, persists the full answer and replays without billing again', async t => {
  const h = await harness({MODEL_PROVIDER: 'anthropic', MODEL_NAME: 'claude-sonnet-5-5', MODEL_API_KEY: 'synthetic-key',
    DAILY_CALL_LIMIT: '10', DAILY_TOKEN_LIMIT: '200000'}); t.after(h.dispose);
  assert.equal((await h.sync()).status, 200);
  const sessionId = await h.session(), body = {request_id: randomUUID(), message: 'VIO 的组成是什么？', reading_context: {}};
  const answer = 'A complete synthetic learning explanation. '.repeat(450);
  h.world.modelResponse = {answer, cited_source_ids: [], candidate: null};
  const path = '/api/sessions/' + sessionId + '/messages';
  const response = await h.request(path, {method: 'POST', body});
  assert.equal(response.status, 200); assert.equal(h.world.modelCalls.length, 1);
  const request = h.world.modelCalls[0].request, input = JSON.parse(request.messages[0].content);
  assert.equal(request.max_tokens, 6144); assert.equal(input.learning_policy_version, 'learning-v1');
  assert(input.knowledge_connections.some(c => c.from.topic_id === 'vio' && c.to.topic_id === 'imu'));
  assert(input.sources.every(source => source.url.startsWith(SITE) && ['matched', 'related'].includes(source.retrieval_kind)));
  const restored = (await h.request('/api/sessions/' + sessionId)).data;
  assert.equal(restored.messages.find(message => message.role === 'assistant').body, answer);
  assert.deepEqual((await h.request(path, {method: 'POST', body})).data, response.data);
  assert.equal(h.world.modelCalls.length, 1);
  const status = (await h.request('/api/status')).data;
  assert.equal(status.learning.policy_version, 'learning-v1'); assert.equal(status.learning.output_token_limit, 6144);
  assert.equal(status.usage.calls, 1);
});
