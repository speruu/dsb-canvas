#!/usr/bin/env node
// 提交前隐私自检。
// 用法：node scripts/check-privacy.mjs [目录]
// 发现可疑内容直接退出码 1，不要绕过。

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const ROOT = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'cache', 'runs', '.data', '.test-data', 'evidence']);
const SKIP_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.mp4', '.webp', '.ico', '.zip', '.tgz']);

// 需要拦截的模式。宁可误报，不可漏报。
const RULES = [
  { name: 'Windows 绝对路径', re: /(?<![\w/])[A-Za-z]:[\\/](?!\/)[^\s"'`]+/g },
  { name: '用户目录路径', re: /(?:Users\\[A-Za-z0-9._-]+|Users\\[A-Za-z0-9._-]+)/g },
  { name: '疑似 API Key', re: /\b(?:sk-[A-Za-z0-9_-]{16,}|gw_[a-f0-9-]{20,}|Bearer\s+[A-Za-z0-9_.-]{20,})\b/g },
  { name: '邮箱地址', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { name: '内网 IP', re: /\b(?:10|127|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g },
  { name: '密钥赋值', re: /(?:api[_-]?key|secret|token|password)\s*[:=]\s*["'][^"'\s]{8,}["']/gi },
  { name: '真实 API 域名', re: /\bapi\.(?:[a-z0-9-]+\.)*[a-z]{2,63}\b/gi,
    allowed: domain => /(?:\.(?:test|invalid|example|localhost)|\.example\.(?:com|net|org))$/i.test(domain) },
  { name: '硬编码金额', re: /(?:[¥￥$€£]|\b(?:CNY|RMB|USD|EUR)\b|人民币|美元)\s*\d+(?:[.,]\d+)*|\d+(?:[.,]\d+)*\s*(?:元(?:\b|(?=[^\w])|$)|美元|\b(?:CNY|RMB|USD|EUR)\b)/gi },
];

// 对已知私有标记和常见生成渠道做规范化词匹配。仓库只保存 SHA-256 前缀。
const markerFingerprints = new Set([
  '0906d2f9ae88923306f24048bb0ee997', '9ba2827204791ed85334d9169cfdc756', '925a2645ff1750110e949ad8d89af8fd',
  '01291cfa86491ed637d0e31db6de4642', '0de0687fb97b5b600fad1ba27cbdd2cd', '29554d4e1c721bcc1793dbc42934fae5',
  '5ebfd3c6eeaa293a3d4750d1b7bbf4f6', '79f693b32582c7af6b2c98950f79effb', '7d3194f79e645c42e4396dda38be0476',
  'e1517be14d06cdb72af7bb52a289a0d5', '9a79f7ea506e6aa1585e71a55a2d95a6', '6f7ac1823da81d2e52d1a1549ee69c85',
  '5d72436256ada53828b51895a94bb848', '1472950b8ae0b5cd97884c0e9b58314d', '611f9708e31c66b0647d1dc22f8f7b9a',
  'ae679821f0649c15f6c5181130efecf6', '8a105898989c6e17a605bdf926376050', 'b1e79532d5b97c775ed657e6aea1de1c',
  'b23b068c8142639b4246e0e924954869', '2834e64f3da4f1eb41677ad96d9205c4', 'c70eca6b0f88f44d81a41311647e50fd',
  'a2e10207c7be30e1d07b0b7e353ecc1a', 'af759d1d0ef004842397a0c2b86e4b61', '3559fb35e3328cffef7f38fb08562f74',
  'add92b9cde2bdbf3daaf65a0db79e9b1', 'd931372ba7f836a0bf8405601b0a2939',
  '053ea4804ef1bb33d4a3d6fb024a614b', '61b77e47289aa9c2436ad1f7fb3c6e3d', 'c857d09db23e6822e3600bc06ad8d58f',
  'fc5a1047f5919892fcdf8aa79ea5d6bb', '920510199770f4d65cb8aaa2cd12bdb2', 'fb49d6d5dd712290f262eafa7238e32e',
  '3669ffb921cca6ee1edfe0f1e620fc23', '67f2d22514622d1be30c14ee9f3cb104', '26db51d5ee421dc56038073034b335be',
  '663ff898aa8bfe1defe0666ebdd1bde1', '53009c20073f1d96f75d46db1f6f25bc', '5982776464b2533a0bd175fd4ec4bdd5',
  'ff6fd86e5da95dd7a12120102be16882', '36ff8ac8f80c3289a82546cc4d69f938', '60965168ce762e949600281ba6d01fee',
  '8dc29ffd3c9f64b63e147adf071435c6', 'f64660efbe61dd28d59620b9cad6dc44', 'cbf8d7db3e2d0b6caca0abb34b341016',
  'b33b1345570e7b7a0887abb12c8a1247', '41a8d6a98fcf0b6174af152a28fcc14d', '8bcef51236d613cdd248155127922053',
]);
const fingerprint = word => createHash('sha256').update(word).digest('hex').slice(0, 32);
const publicSlotPackages = new Set(['2a7df23539c8a9df58fe1e562604578c', '2a68fd9c8c152f9afa27b3077d5c0561']);

const problems = [];
const scannedWords = new Map();
function knownMarker(word) {
  if (!scannedWords.has(word)) scannedWords.set(word, markerFingerprints.has(fingerprint(word)));
  return scannedWords.get(word);
}

function scanMarkers(text, file, rule) {
  for (const { 0: raw } of text.matchAll(/[a-zA-Z0-9]+(?:[._-][a-zA-Z0-9]+)*/g)) {
    const word = raw.toLowerCase();
    if ([word, ...word.split(/[._-]/)].some(knownMarker)) {
      problems.push({ file, rule });
      if (problems.length > 200) return;
    }
  }
  for (const { 0: word } of text.matchAll(/\p{Script=Han}{2,}/gu)) {
    for (let i = 0; i < word.length - 1; i += 1) {
      if (knownMarker(word.slice(i, i + 2))) problems.push({ file, rule });
      if (problems.length > 200) return;
    }
  }
}

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'config.local.json' || entry.isSymbolicLink()) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      scanMarkers(entry.name, path.relative(ROOT, full), '目录含渠道或模型标识');
      walk(full);
      continue;
    }
    scanMarkers(entry.name, path.relative(ROOT, full), '文件名含渠道或模型标识');
    if (SKIP_EXT.has(path.extname(entry.name).toLowerCase())) continue;
    scan(full);
  }
}

function scan(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  if (text.length > 2 * 1024 * 1024) return;
  const rel = path.relative(ROOT, file);

  for (const rule of RULES) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(text)) !== null) {
      if (rule.allowed?.(m[0])) continue;
      problems.push({ file: rel, rule: rule.name });
      if (problems.length > 200) return;
    }
  }

  // Public DSH slot dependencies are npm package names. Only the two quoted
  // literals in the build manifest are exempt from the provider-word check.
  const markers = rel.split(path.sep).join('/') === 'scripts/build-plugin.mjs'
    ? text.replace(/'(@[a-z-]+\/dsh-client-ui-(?:layout|sidebar))'/g,
        (literal, id) => publicSlotPackages.has(fingerprint(id)) ? "''" : literal)
    : text;
  scanMarkers(markers, rel, '内容含渠道、模型或历史金额标识');
}

if (fs.existsSync(path.join(ROOT, '.git'))) {
  const trackedLocal = execFileSync('git', ['ls-files', '-z', '--', 'config.local.json', ':(glob)**/config.local.json', ':(glob)**/config.local.json.*'],
    { cwd: ROOT, encoding: 'utf8' });
  for (const file of trackedLocal.split('\0').filter(Boolean)) problems.push({ file, rule: '私有渠道配置已被 Git 跟踪' });
}
console.log('扫描工作区');
walk(ROOT);

if (problems.length === 0) {
  console.log('通过：0 处命中。');
  process.exit(0);
}

console.error('\n发现 ' + problems.length + ' 处可疑内容：\n');
const byFile = new Map();
for (const p of problems) {
  if (!byFile.has(p.file)) byFile.set(p.file, []);
  byFile.get(p.file).push(p);
}
for (const [file, list] of byFile) {
  console.error('  ' + file);
  for (const p of list.slice(0, 8)) console.error('    - [' + p.rule + ']');
  if (list.length > 8) console.error('    …还有 ' + (list.length - 8) + ' 处');
}
console.error('\n请清理后再提交。切勿用 --no-verify 之类的方式绕过。');
process.exit(1);
