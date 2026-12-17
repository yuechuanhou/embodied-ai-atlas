import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {readingContext, search} from '../src/knowledge.js';
import {readerURL, sourceContext} from '../src/reading-view.js';
import {classifyReading} from '../src/reading-classification.js';

const load = file=>JSON.parse(readFileSync(new URL('../../../dist/'+file,import.meta.url),'utf8'));
const snapshot=load(load('knowledge-manifest.json').index_path);

test('only known public IDs cross the reader bridge for every domain and learning path', ()=>{
  for (const [kind,groups] of [['reading',snapshot.architecture.reading_domains],['path',snapshot.architecture.reading_paths]]) {
    for (const group of groups) for (const entry of group.entries) {
      const article_id=entry.article, view=kind+':'+group.id;
      const url=readerURL('?page='+article_id+'&context='+encodeURIComponent(view));
      const context=sourceContext({article_id, private_material:'not in context'},url);
      assert.deepEqual(context,{article_id,view});
      assert.deepEqual(readingContext(context,snapshot),context);
    }
  }
  assert.equal(readerURL('?page=x&private=secret'),null);
  assert.deepEqual(sourceContext({},readerURL('?view=reading&id=ai')), {view:'reading:ai'});
  assert.throws(()=>readingContext({view:'reading:ai:extra'},snapshot),/unknown_view/);
  assert.deepEqual(sourceContext({article_id:'model-architecture'},readerURL('?page=another&context=reading:ai')),
    {article_id:'model-architecture'});
});

test('removing a route leaves the article readable and an unrelated query does not match on domain alone', ()=>{
  const copy=structuredClone(snapshot), domain=copy.architecture.reading_domains.find(d=>d.id==='ai');
  domain.entries=[];
  const article_id='model-architecture';
  assert.deepEqual(readingContext({article_id,view:'reading:ai'},copy),{article_id});
  assert.equal(search(snapshot,'zzzzqqqqxxxx',4,{view:'reading:ai'}).length,0);
});

test('general AI study notes can start outside a robot or an industry case', ()=>{
  for(const title of ['AI 幻觉','知识蒸馏','LLM Agents','N-gram 语言建模']) {
    const result=classifyReading(snapshot,{title,draft_markdown:title});
    assert(result.reading_domains.includes('ai'),title);
    assert(!result.reading_domains.includes('robotics'),title);
  }
});
