import policy from '../../contracts/article-body-policy.json' with {type: 'json'};

const normalized = value => value.normalize('NFKC').toLowerCase().replace(/[\u200b-\u200d\ufeff]/g, '');
const labels = new Set(policy.metadata_labels.map(normalized));
const patterns = policy.forbidden_patterns.map(source => new RegExp(source, 'iu'));
function workflowLabel(line) {
  const plain = normalized(line).replace(/[*_`#>]/g, '').trim().replace(/^(?:状态|整理状态|说明|status|note)\s*[:：]\s*/, '')
    .replace(/[。.!！]$/, '').trim();
  if (labels.has(plain)) return true;
  const parts = plain.split(/[，,、/·;；]+/).map(s => s.trim()).filter(Boolean);
  return parts.length > 1 && parts.every(part => labels.has(part) || /^v\d+$/.test(part)) && parts.some(part => labels.has(part));
}
const removableLabel = line => workflowLabel(line) && /私人|私有|入库|正式提案|private|(?:状态|status)\s*[:：]|[·，,]\s*v\d+\b/i.test(line);

export function hasWorkflowContent(markdown) {
  const plain = normalized(markdown).replace(/[*_`]/g, '');
  return patterns.some(pattern => pattern.test(plain)) || plain.split(/\r?\n/).some(workflowLabel) ||
    plain.split(/\r?\n/).some(line => /^\s*#{1,6}\s+/.test(line) && [...line.matchAll(/[（(]([^()（）]*)[）)]/g)].some(match => workflowLabel(match[1])));
}

// Only remove standalone workflow metadata or a heading's metadata suffix,
// before the immutable proposal/preview is created. Never edit approved files,
// source notes, candidates, technical qualifications or entire paragraphs.
export function knowledgeOnlyAddition(markdown) {
  let fence = null;
  return markdown.split(/\r?\n/).map(line => {
    const match = /^\s*(`{3,}|~{3,})/.exec(line);
    if (match) {
      if (!fence) fence = {char: match[1][0], length: match[1].length};
      else if (match[1][0] === fence.char && match[1].length >= fence.length) fence = null;
      return line;
    }
    if (fence) return line;
    if (removableLabel(line)) return '';
    if (/^\s*#{1,6}\s+/.test(line)) {
      const suffix = /[（(]([^()（）]*)[）)]\s*$/.exec(line);
      if (suffix && removableLabel(suffix[1])) {
        const heading = line.slice(0, suffix.index).trimEnd();
        return /^\s*#+\s*$/.test(heading) ? '' : heading;
      }
    }
    return line;
  }).join('\n');
}

// Standalone source-verification disclaimers belong to workflow metadata.
// Preserve scientific limitations about methods, experiments and observations.
export function knowledgeOnlyNote(markdown) {
  return knowledgeOnlyAddition(markdown).split(/\r?\n/).filter(line => {
    const parenthetic = /^\s*[（(]([^()（）\n]{1,400})[）)]\s*$/.exec(line);
    return !parenthetic || !(/模型(?:提供|生成|补充)|由\s*(?:ai|orbit|claude|chatgpt)/iu.test(parenthetic[1]) &&
      /(?:未经|未获|尚未).*(?:atlas|orbit|来源|站内).*(?:验证|核验|核实)/iu.test(parenthetic[1]));
  }).join('\n');
}
