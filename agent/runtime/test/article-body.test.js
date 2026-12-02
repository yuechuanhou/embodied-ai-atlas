import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {hasWorkflowContent, knowledgeOnlyAddition} from '../src/article-body.js';
import {checkAddition} from '../src/proposal-preparation.js';
import {publicProjection} from '../src/publication-projection.js';
import {sha256} from '../src/common.js';

const cases = JSON.parse(await readFile(new URL('./fixtures/article-body.json', import.meta.url), 'utf8'));
test('article preparation removes only clear workflow labels and preserves scientific qualifications', () => {
  for (const item of cases) {
    assert.equal(hasWorkflowContent(item.markdown), item.raw_blocked, item.name);
    const clean = knowledgeOnlyAddition(item.markdown);
    assert.equal(clean, item.cleaned ?? item.markdown, item.name);
    assert.equal(hasWorkflowContent(clean), item.blocked, item.name);
    if (item.blocked) assert.throws(() => checkAddition(clean), error => error.code === 'proposal_workflow_content', item.name);
    else assert.doesNotThrow(() => checkAddition(clean), item.name);
  }
});

test('an older proposal with workflow text is blocked before any public projection is emitted', async () => {
  const article = {id: 'reference', file: 'reference.md', primary_domain: 'foundations', title: '参考', markdown: '## 原文\n\n原知识。\n'};
  const addition = '\n## 新知识（私人草稿，未经验证）\n\n适用条件应保留。\n';
  const beforeHash = await sha256(article.markdown);
  const detail = {proposal: {publication: {release_scope: 'merge_and_deploy'}, file_changes: [{before_sha256: beforeHash}]},
    review: {operation: 'extend_article', graph_changes: 'none', topic_assignment: 'unchanged', article_id: article.id, primary_domain: article.primary_domain},
    files: [{path: 'content/' + article.file, before_utf8: article.markdown, after_utf8: article.markdown + addition, addition}]};
  await assert.rejects(publicProjection(detail, {articles: [article]}), error => error.code === 'proposal_workflow_content');
  assert.equal(detail.files[0].addition, addition); // Publication never silently sanitizes an approved version.
});
