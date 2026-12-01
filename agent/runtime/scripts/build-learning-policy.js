import {readFile, writeFile} from 'node:fs/promises';

const guide = new URL('../LEARNING_RESPONSE_GUIDE.md', import.meta.url);
const target = new URL('../src/learning-policy.js', import.meta.url);
const marker = '<!-- orbit-learning-runtime:';
const source = await readFile(guide, 'utf8');
const version = source.match(/^# Orbit 学习回答规范 v([1-9][0-9]*)$/m)?.[1];
if (!version) throw new Error('invalid_learning_policy_version');
const matches = [...source.matchAll(/<!-- orbit-learning-runtime:start -->\s*([\s\S]*?)\s*<!-- orbit-learning-runtime:end -->/g)];
if (matches.length !== 1 || source.split(marker).length !== 3) throw new Error('invalid_learning_policy_markers');
const policy = matches[0][1].trim();
if (policy.length < 500 || policy.length > 6000) throw new Error('invalid_learning_policy_size');
const generated = '// Generated from LEARNING_RESPONSE_GUIDE.md; run npm run policy:build.\n' +
  'export const LEARNING_POLICY_VERSION = ' + JSON.stringify('learning-v' + version) + ';\n' +
  'export const LEARNING_POLICY = ' + JSON.stringify(policy) + ';\n';
if (process.argv.length === 3 && process.argv[2] === '--check') {
  if (await readFile(target, 'utf8') !== generated) throw new Error('learning_policy_out_of_date_run_npm_run_policy_build');
} else {
  if (process.argv.length !== 2) throw new Error('invalid_arguments');
  await writeFile(target, generated);
}
