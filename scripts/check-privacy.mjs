#!/usr/bin/env node
// 提交前隐私自检。
// 用法：node scripts/check-privacy.mjs [目录]
// 发现可疑内容直接退出码 1，不要绕过。

import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.argv[2] ? path.resolve(process.argv[2]) : process.cwd();

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'cache', 'runs']);
const SKIP_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.mp4', '.webp', '.ico', '.zip', '.tgz']);

// 需要拦截的模式。宁可误报，不可漏报。
const RULES = [
  { name: 'Windows 绝对路径', re: /[A-Za-z]:\\[^\s"'`]+/g },
  { name: '用户目录路径', re: /(?:Users\\[A-Za-z0-9._-]+|Users\\[A-Za-z0-9._-]+)/g },
  { name: '疑似 API Key', re: /\b(?:sk-[A-Za-z0-9_-]{16,}|gw_[a-f0-9-]{20,}|Bearer\s+[A-Za-z0-9_.-]{20,})\b/g },
  { name: '邮箱地址', re: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  { name: '内网 IP', re: /\b(?:10|127|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/g },
  { name: '密钥赋值', re: /(?:api[_-]?key|secret|token|password)\s*[:=]\s*["'][^"'\s]{8,}["']/gi },
];

// 额外需要人工确认的个人标识，按需在下方追加
const PERSONAL_MARKERS = [];

const problems = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.git')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full);
      continue;
    }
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
      // 文档里写「示例」的占位不算，但保留人工可见的提示
      problems.push({ file: rel, rule: rule.name, hit: m[0].slice(0, 80) });
      if (problems.length > 200) return;
    }
  }

  for (const marker of PERSONAL_MARKERS) {
    if (text.includes(marker)) problems.push({ file: rel, rule: '个人标识', hit: marker });
  }
}

console.log('扫描目录: ' + ROOT);
walk(ROOT);

if (problems.length === 0) {
  console.log('通过：没有发现路径、密钥、邮箱等敏感内容。');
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
  for (const p of list.slice(0, 8)) console.error('    - [' + p.rule + '] ' + p.hit);
  if (list.length > 8) console.error('    …还有 ' + (list.length - 8) + ' 处');
}
console.error('\n请清理后再提交。切勿用 --no-verify 之类的方式绕过。');
process.exit(1);
