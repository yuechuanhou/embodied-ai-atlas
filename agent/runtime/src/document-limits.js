export const DOCUMENT_CHAR_LIMIT = 120_000;
export const DOCUMENT_BYTE_LIMIT = 10 * 1024 * 1024;
export const CANDIDATE_CHAR_LIMIT = 12_000;

// Keep every character, including paragraph separators, for the private source view.
export function documentParts(source) {
  const parts = [];
  let remaining = source;
  while (remaining.length > CANDIDATE_CHAR_LIMIT) {
    const window = remaining.slice(0, CANDIDATE_CHAR_LIMIT);
    const boundary = [window.lastIndexOf('\n#'), window.lastIndexOf('\n\n'), window.lastIndexOf('\n'), window.lastIndexOf(' ')]
      .find(position => position >= CANDIDATE_CHAR_LIMIT / 2);
    let end = boundary === undefined ? CANDIDATE_CHAR_LIMIT : boundary + 1;
    if (/[\uD800-\uDBFF]/u.test(remaining[end - 1])) end--;
    parts.push(remaining.slice(0, end)); remaining = remaining.slice(end);
  }
  if (remaining) parts.push(remaining);
  return parts;
}
