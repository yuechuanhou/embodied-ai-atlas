import {excerptForQuery, queryTerms} from './knowledge.js';

export const HISTORY_SCAN_LIMIT = 80;
export const HISTORY_CONTEXT_BYTES = 12_000;
export const CONVERSATION_CONTEXT_VERSION = 'recent-relevant-v1';
const encoder = new TextEncoder();
const bytes = value => encoder.encode(value).length;
const size = value => bytes(JSON.stringify(value));
const omitted = '\n\n[... omitted from this message ...]\n\n';
const referenceWords = new Set(['刚才', '刚刚', '之前', '前面', '上面', '继续', '详细', '深入', '例子', '示例', '那个', '这个', 'please', 'previous', 'earlier', 'example', 'again']);
function termsFor(question) {
  return [...new Set([...queryTerms(question), ...(question.toLowerCase().match(/\b\d+(?:\.\d+)?(?:hz|ms|cm|mm|s|m)?\b/g) || [])])]
    .filter(term => !referenceWords.has(term)).slice(0, 64);
}
function relevance(body, terms) {
  const value = body.normalize('NFKC').toLowerCase();
  return terms.reduce((sum, term) => sum + (value.includes(term) ? (/^[a-z]/.test(term) ? 6 : 2) : 0), 0);
}

// UTF-16 offsets refer to the original D1 message. Never cut a surrogate pair.
function take(value, limit, tail = false) {
  let low = 0, high = value.length;
  while (low < high) {
    const n = Math.ceil((low + high) / 2), part = tail ? value.slice(-n) : value.slice(0, n);
    if (bytes(part) <= limit) low = n; else high = n - 1;
  }
  let start = tail ? value.length - low : 0, end = tail ? value.length : low;
  if (start && /[\uDC00-\uDFFF]/.test(value[start])) start++;
  if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end--;
  return {start, end};
}
function focusAt(body, question, terms) {
  if (/例子|案例|示例|example|worked case/i.test(question)) {
    const match = /(?:^|\n)[^\n]{0,80}(?:例子|案例|示例|example|worked case)[^\n]*/im.exec(body);
    if (match) return match.index;
  }
  const ordinal = /第\s*([一二三四五六七八九十]|\d{1,2})\s*(?:步|点|部分|节)|\bstep\s+(\d{1,2})\b/i.exec(question);
  if (ordinal) {
    const number = ordinal[1] || ordinal[2], n = '一二三四五六七八九十'.indexOf(number) + 1 || Number(number);
    const match = new RegExp('(?:^|\\n)\\s*(?:#{1,6}\\s*)?(?:\\*\\*)?' + n + '[.、)\\s]').exec(body);
    if (match) return match.index;
  }
  // Select the strongest original paragraph rather than synthesizing a summary.
  let best = 0, index = null;
  for (const match of body.matchAll(/[^\n]+(?:\n|$)/g)) {
    const score = relevance(match[0], terms);
    if (score > best) {
      best = score;
      const excerpt = excerptForQuery(match[0], question, 400);
      index = match.index + match[0].indexOf(excerpt);
    }
  }
  return index;
}

export function conversationExcerpt(body, question, budget) {
  if (bytes(body) <= budget) return {body, context_complete: true, retained_ranges: [[0, body.length]]};
  const terms = termsFor(question), focus = focusAt(body, question, terms);
  const available = Math.max(0, budget - bytes(omitted) * 2), ranges = [];
  const head = take(body, Math.floor(available * (focus === null ? 0.4 : 0.2)));
  const tail = take(body, Math.floor(available * (focus === null ? 0.6 : 0.2)), true);
  ranges.push(head, tail);
  if (focus !== null) {
    const start = Math.max(0, focus), part = take(body.slice(start), Math.floor(available * 0.6));
    ranges.push({start: start + part.start, end: start + part.end});
  }
  const merged = [];
  for (const range of ranges.filter(r => r.end > r.start).sort((a, b) => a.start - b.start)) {
    const prior = merged.at(-1);
    if (prior && range.start <= prior.end) prior.end = Math.max(prior.end, range.end); else merged.push({...range});
  }
  return {body: merged.map(r => body.slice(r.start, r.end)).join(omitted), context_complete: false,
    retained_ranges: merged.map(r => [r.start, r.end])};
}

function renderGroup(group, question, cap, selection) {
  const base = group.map(({message}) => ({role: message.role, id: message.id || null,
    sequence: message.sequence ?? null, revision: message.revision || null, selection}));
  let textBudget = Math.max(0, cap - size(base) - 240 * group.length);
  for (let attempt = 0; attempt < 6; attempt++) {
    // Keep the question that elicited an answer, with most space for its explanation.
    const userBudget = group.length > 1 ? Math.min(1200, Math.floor(textBudget / 4)) : textBudget;
    const userBytes = group.length > 1 ? Math.min(bytes(group[0].message.body), userBudget) : 0;
    const views = group.map(({message}, i) => ({...base[i], ...conversationExcerpt(message.body, question,
      group.length > 1 ? (i === 0 ? userBudget : textBudget - userBytes) : textBudget)}));
    const excess = size(views) - cap;
    if (excess <= 0) return views;
    textBudget = Math.max(0, textBudget - excess - 32);
  }
  return [];
}

export function conversationContext(messages, question, budget = HISTORY_CONTEXT_BYTES) {
  const scanned = messages.filter(m => ['user', 'assistant'].includes(m.role) && typeof m.body === 'string' && m.body.length)
    .slice(-HISTORY_SCAN_LIMIT);
  const groups = [];
  for (const [index, message] of scanned.entries()) {
    const last = groups.at(-1);
    if (message.role === 'assistant' && last?.length === 1 && last[0].message.role === 'user') last.push({message, index});
    else groups.push([{message, index}]);
  }
  const recent = groups.slice(-2), latest = recent.at(-1), prior = recent.length > 1 ? recent[0] : null;
  const terms = termsFor(question);
  const related = groups.slice(0, -recent.length || undefined).map(group => ({group,
    score: Math.max(...group.map(({message}) => relevance(message.body, terms)))}))
    .filter(item => item.score >= 4).sort((a, b) => b.score - a.score || b.group[0].index - a.group[0].index).slice(0, 2);
  const selected = [], fixed = 2;
  let used = fixed;
  if (latest) {
    const reserve = Math.min(budget * 0.4, related.length * 1800 + (prior ? 1200 : 0));
    const cap = Math.max(600, budget - reserve - fixed);
    const views = renderGroup(latest, question, cap, 'recent');
    selected.push({group: latest, views, cap}); used += size(views) + 1;
  }
  for (const {group} of related) {
    const cap = Math.min(2400, budget - used - 1);
    if (cap < 600) break;
    const views = renderGroup(group, question, cap, 'relevant');
    selected.push({group, views, cap}); used += size(views) + 1;
  }
  if (prior && budget - used > 600) {
    const cap = Math.min(2400, budget - used - 1), views = renderGroup(prior, question, cap, 'recent');
    selected.push({group: prior, views, cap}); used += size(views) + 1;
  }
  const unused = budget - used;
  if (selected.length && unused > 100) {
    const item = selected[0]; item.views = renderGroup(item.group, question, item.cap + unused, 'recent');
  }
  const history = selected.sort((a, b) => a.group[0].index - b.group[0].index).flatMap(item => item.views);
  return {history, coverage: {mode: 'bounded_same_session', selector: CONVERSATION_CONTEXT_VERSION,
    scan_limit: HISTORY_SCAN_LIMIT, scanned_messages: scanned.length, selected_messages: history.length,
    scan_limit_reached: scanned.length === HISTORY_SCAN_LIMIT,
    omitted_messages: scanned.length - history.length, excerpted_messages: history.filter(m => !m.context_complete).length}};
}
