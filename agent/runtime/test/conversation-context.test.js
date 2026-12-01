import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {conversationContext, conversationExcerpt, HISTORY_SCAN_LIMIT} from '../src/conversation-context.js';
import {modelInput} from '../src/model.js';
import {harness} from './helpers.js';
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const message = (sequence, role, body, revision = 'a'.repeat(40)) => ({id: 'message-' + sequence, sequence, role, body, revision});
const snapshot = {revision: 'b'.repeat(40), contract_digest: 'c'.repeat(64), domains: [{id: 'foundations', name: '基础'}],
  articles: [{id: 'reference', title: '统一参考', primary_domain: 'foundations'}]};

test('ordinary recent explanations retain complete middle examples and final assumptions beyond the former prefix', () => {
  const body = '一般解释。'.repeat(180) + '\n\n例子：signal-lag 取 37 ms。\n\n' + '必要过程。'.repeat(100) + '\n\n限制：仅用于给定采样假设。';
  const messages = [message(1, 'user', '学习信号处理。'), message(2, 'assistant', body)];
  const result = conversationContext(messages, '继续解释刚才的例子');
  assert.equal(result.history[1].body, body); assert.equal(result.history[1].context_complete, true);
  assert.deepEqual(result.history[1].retained_ranges, [[0, body.length]]);
  assert.deepEqual(result.history.map(m => m.id), ['message-1', 'message-2']);
  assert.equal(result.coverage.excerpted_messages, 0);
  assert.equal(result.coverage.scan_limit_reached, false);
});

test('oversized explanations keep original example passages and ending limits with explicit gaps', () => {
  const body = '前置解释。'.repeat(1500) + '\n\n## 一个贯穿案例\n测量 alpha-signal 的数值为 17。\n\n' +
    '中间推演。'.repeat(1500) + '\n\n最终限制：需要重新校准。';
  const part = conversationExcerpt(body, '把刚才的例子再解释一遍', 3600);
  assert.equal(part.context_complete, false); assert(part.body.includes('alpha-signal')); assert(part.body.includes('需要重新校准'));
  assert(Buffer.byteLength(part.body) <= 3600); assert(part.body.includes('[... omitted'));
  for (const [start, end] of part.retained_ranges) assert(part.body.includes(body.slice(start, end)));
  assert.equal(part.body, part.retained_ranges.map(([a, b]) => body.slice(a, b)).join('\n\n[... omitted from this message ...]\n\n'));
});

test('section references and mathematical examples work across unrelated subjects', () => {
  for (const [question, heading, marker] of [
    ['第三步为什么成立？', '3. 条件检查', 'mechanism-third'],
    ['Explain step 2 again', '2. Constraint test', 'mechanism-second'],
    ['Continue the example', '## Worked example', 'finance-example'],
  ]) {
    const body = '背景。'.repeat(1500) + '\n' + heading + '\n' + marker + '\n' + '推演。'.repeat(1500) + '\n最后需要验证条件。';
    const part = conversationExcerpt(body, question, 3000);
    assert(part.body.includes(marker), question); assert.equal(part.context_complete, false);
  }
});

test('a matching passage inside a long unbroken paragraph survives context compression', () => {
  const body = '前段内容。'.repeat(1200) + 'critical-parameter 等于 29。' + '后段内容。'.repeat(1200);
  const part = conversationExcerpt(body, 'critical-parameter 是多少？', 2400);
  assert(part.body.includes('critical-parameter 等于 29'));
  assert(Buffer.byteLength(part.body) <= 2400);
});

test('relevant older exchanges are recovered beyond eight messages and retain their eliciting questions', () => {
  const messages = [message(1, 'user', '为什么 covariance 会改变？'), message(2, 'assistant', 'covariance 的前提是 independently-sampled；这是当时的假设。')];
  for (let i = 3; i <= 24; i++) messages.push(message(i, i % 2 ? 'user' : 'assistant', '一个无关的历史主题。'));
  const result = conversationContext(messages, '回到 covariance，它依赖什么假设？');
  assert(result.history.some(m => m.id === 'message-1')); assert(result.history.some(m => m.body.includes('independently-sampled')));
  assert.equal(result.history.find(m => m.id === 'message-2').selection, 'relevant');
  assert.deepEqual(result.history.map(m => m.sequence), result.history.map(m => m.sequence).sort((a, b) => a - b));
  assert(result.coverage.omitted_messages > 0); assert(result.history.length <= 8);
});

test('recent exchanges retain priority over older keyword matches when the history budget is tight', () => {
  const messages = [message(1, 'user', 'context-priority older one'), message(2, 'assistant', 'context-priority '.repeat(1000)),
    message(3, 'user', 'context-priority older two'), message(4, 'assistant', 'context-priority '.repeat(1000)),
    message(5, 'user', 'First recent choice'), message(6, 'assistant', 'recent-first-condition'),
    message(7, 'user', 'Second recent choice'), message(8, 'assistant', 'Recent explanation. '.repeat(1000) + '\nrecent-last-condition')];
  const result = conversationContext(messages, 'Compare the context-priority choices', 6000);
  assert(result.history.some(m => m.id === 'message-6' && m.body.includes('recent-first-condition')));
  assert(result.history.some(m => m.id === 'message-8' && m.body.includes('recent-last-condition')));
  assert(bytes(result.history) <= 6000);
});

test('a topic switch retrieves the matching old context rather than unrelated older assertions', () => {
  const messages = [message(1, 'user', 'Explain Bayesian inference'), message(2, 'assistant', 'Bayesian inference assumes a stated likelihood.'),
    message(3, 'user', 'Explain nutrition'), message(4, 'assistant', 'Nutrition-example-unrelated'),
    message(5, 'user', 'A different topic'), message(6, 'assistant', 'recent context'), message(7, 'user', 'Another subject'), message(8, 'assistant', 'latest context')];
  const result = conversationContext(messages, 'Return to Bayesian inference and its likelihood');
  assert(result.history.some(m => m.body.includes('stated likelihood')));
  assert(!result.history.some(m => m.body.includes('Nutrition-example-unrelated')));
});

test('unanswered and partial histories are not manufactured into assistant answers or verified knowledge', () => {
  const messages = [message(1, 'user', 'This question had no successful answer.')];
  const result = conversationContext(messages, '继续');
  assert.deepEqual(result.history.map(m => m.role), ['user']);
  assert.equal(result.history[0].revision, 'a'.repeat(40));
  assert.equal(result.coverage.mode, 'bounded_same_session');
});

test('large multilingual contexts stay byte bounded, preserve Unicode, provenance and immutable original messages', () => {
  const messages = Array.from({length: 100}, (_, i) => message(i + 1, i % 2 ? 'assistant' : 'user',
    ('条件🙂 scenario-' + i + '。\n').repeat(300)));
  const before = JSON.stringify(messages);
  for (const budget of [1200, 3000, 6000, 12_000]) {
    const result = conversationContext(messages, 'Continue scenario-99', budget);
    assert(bytes(result.history) <= budget, String(budget));
    assert.equal(result.coverage.scanned_messages, HISTORY_SCAN_LIMIT);
    assert.equal(result.coverage.scan_limit_reached, true);
    assert(result.history.every(m => m.sequence > 20));
    assert(result.history.every(m => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(m.body)));
    assert(result.history.every(m => m.id && m.revision));
  }
  assert.equal(JSON.stringify(messages), before);
});

test('overall input budget preserves current question, primary evidence and available recent context together', () => {
  const history = [message(1, 'user', 'Earlier question'), message(2, 'assistant', '前提。'.repeat(1000) + '\n\n## 示例\nexample-marker 19。\n\n' + '推演。'.repeat(1000) + '\n限制成立。')];
  const sources = Array.from({length: 6}, (_, i) => ({source_id: 'evidence-' + i, excerpt: '当前依据。'.repeat(240)}));
  const question = '继续刚才的例子';
  const result = modelInput({question, selectedText: '', context: {}, history, sources, candidates: [], snapshot,
    connections: Array.from({length: 4}, () => ({description: '关系'.repeat(300)}))});
  const data = JSON.parse(result.input);
  assert(Buffer.byteLength(result.instructions + result.input) <= 24_000);
  assert.equal(data.question, question); assert.equal(data.sources[0].source_id, 'evidence-0');
  assert(data.history.some(m => m.body.includes('example-marker')));
  assert(data.history.some(m => m.body.includes('限制成立')));
  assert.deepEqual(result.context_usage, data.history_coverage);
});

test('budget pressure can compress conversation without immediately discarding all core knowledge connections', () => {
  const history = [message(1, 'user', 'Earlier example'), message(2, 'assistant', '可用上下文。'.repeat(1500) + '\n最后保留必要条件。')];
  const connections = [{from: {title: '前置知识'}, to: {title: '当前概念'}, type: 'depends_on'},
    {from: {title: '当前概念'}, to: {title: '下游应用'}, type: 'enables'}];
  const result = modelInput({question: '解释刚才的例子', selectedText: '', context: {}, history,
    sources: [{source_id: 'current', excerpt: '权威依据。'.repeat(250)}], candidates: [], snapshot, connections});
  const data = JSON.parse(result.input);
  assert(Buffer.byteLength(result.instructions + result.input) <= 24_000);
  assert.equal(data.knowledge_connections.length, 2); assert(data.history.some(m => m.body.includes('必要条件')));
});

test('empty and out-of-window context report limits without a pretend memory record', () => {
  const empty = conversationContext([], 'Any question'); assert.deepEqual(empty.history, []); assert.equal(empty.coverage.scanned_messages, 0);
  const messages = Array.from({length: 84}, (_, i) => message(i, i % 2 ? 'assistant' : 'user', i < 4 ? 'ancient-marker' : 'new context'));
  const bounded = conversationContext(messages, 'ancient-marker');
  assert.equal(bounded.coverage.scanned_messages, 80); assert(!bounded.history.some(m => m.body.includes('ancient-marker')));
});

test('the Worker uses only current Owner/session completed messages and replays without another model call', async t => {
  const h = await harness({MODEL_PROVIDER: 'anthropic', MODEL_NAME: 'synthetic-test-model', MODEL_API_KEY: 'synthetic-private-key',
    DAILY_CALL_LIMIT: '10', DAILY_TOKEN_LIMIT: '200000'}); t.after(h.dispose); await h.sync();
  const session = await h.session(), other = await h.session();
  const owner = (await h.db.prepare('SELECT owner_id FROM sessions WHERE id=?').bind(session).first()).owner_id;
  const insert = (id, sid, sequence, role, body, status = 'complete') => h.db.prepare('INSERT INTO messages(id,session_id,sequence,role,body,status,metadata_json,created_at) VALUES(?,?,?,?,?,?,?,1)')
    .bind(id, sid, sequence, role, body, status, JSON.stringify({revision: 'a'.repeat(40)}));
  const long = '前提。'.repeat(400) + '\n\n## 一次示例\narchived-example 31。\n\n' + '过程。'.repeat(200) + '\n尾部假设：sample-boundary。';
  const writes = [insert('older-user', session, 1, 'user', 'Explain oldtopic-marker'), insert('older-answer', session, 2, 'assistant', 'oldtopic-marker requires an original-condition.')];
  for (let i = 3; i <= 22; i++) writes.push(insert('filler-' + i, session, i, i % 2 ? 'user' : 'assistant', '无关短消息。'));
  writes.push(insert('recent-user', session, 23, 'user', '说明另一个过程'), insert('recent-answer', session, 24, 'assistant', long),
    insert('failed-answer', session, 25, 'assistant', 'failed-message-never-context', 'failed'),
    insert('different-session', other, 1, 'assistant', 'oldtopic-marker secret-other-session'));
  const foreignSession = randomUUID();
  await h.db.prepare("INSERT INTO sessions(id,owner_id,status,created_at,updated_at) VALUES(?,?,'active',1,1)").bind(foreignSession, 'foreign-owner').run();
  writes.push(insert('different-owner', foreignSession, 1, 'assistant', 'oldtopic-marker secret-foreign-owner'));
  await h.db.batch(writes);
  const body = {request_id: randomUUID(), message: '回到 oldtopic-marker，再解释刚才的例子', reading_context: {}};
  const route = '/api/sessions/' + session + '/messages';
  const first = await h.request(route, {method: 'POST', body}); assert.equal(first.status, 200);
  assert.equal(h.world.modelCalls.length, 1);
  const input = JSON.parse(h.world.modelCalls[0].request.messages[0].content);
  assert(input.history.some(m => m.body.includes('original-condition')));
  assert(input.history.some(m => m.body.includes('archived-example')));
  assert(input.history.some(m => m.body.includes('sample-boundary')));
  assert(!JSON.stringify(input).includes('secret-other-session')); assert(!JSON.stringify(input).includes('secret-foreign-owner'));
  assert(!JSON.stringify(input).includes('failed-message-never-context'));
  assert.equal(input.learning_policy_version, 'learning-v2');
  assert.equal(input.history_coverage.scanned_messages, 24); assert.equal(input.history.find(m => m.id === 'older-answer').revision, 'a'.repeat(40));
  assert.deepEqual((await h.request(route, {method: 'POST', body})).data, first.data); assert.equal(h.world.modelCalls.length, 1);
  const restored = (await h.request('/api/sessions/' + session)).data;
  assert.equal(restored.messages.find(m => m.id === 'recent-answer').body, long);
  assert.equal(JSON.parse(restored.messages.at(-1).metadata_json).context_usage.selector, 'recent-relevant-v1');
  assert.equal(owner, (await h.db.prepare('SELECT owner_id FROM sessions WHERE id=?').bind(session).first()).owner_id);
});

test('deleting a conversation leaves no separately persisted context memory', async t => {
  const h = await harness(); t.after(h.dispose); await h.sync(); const session = await h.session();
  await h.db.prepare("INSERT INTO messages(id,session_id,sequence,role,body,status,metadata_json,created_at) VALUES(?,?,1,'user','private-example','complete','{}',1)").bind('delete-context-message', session).run();
  assert.equal((await h.request('/api/sessions/' + session, {method: 'DELETE'})).status, 200);
  assert.equal((await h.db.prepare('SELECT COUNT(*) n FROM messages WHERE session_id=?').bind(session).first()).n, 0);
});

test('canonical navigation links have human titles without claiming unseen article text as evidence', () => {
  const result = modelInput({question: 'Explain a new topic', selectedText: '', context: {}, history: [], sources: [], candidates: [], snapshot});
  const data = JSON.parse(result.input);
  assert.equal(data.article_catalog[0].title, '统一参考');
  assert.equal(data.article_catalog[0].url, 'https://www.yuechuanhou.com/embodied-ai-atlas/?page=reference');
  assert.deepEqual(data.sources, []);
});
