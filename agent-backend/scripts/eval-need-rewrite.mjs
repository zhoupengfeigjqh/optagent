#!/usr/bin/env node
/**
 * 027（2026-11-29）：输入改写触发规则的离线评测。
 *
 * Laya 判定下线后，"这轮要不要改写"完全由 `intent_focus.rewrite_keywords` 决定，
 * 因此评测不再需要任何服务：读一份 config.yaml 的词表 + 标注集，直接算准确率。
 * 用途是**上线前验证候选词表**（改词表不需要改代码，但需要先看这张表）。
 *
 * 口径与 `src/domain/intent-focus/rewrite-rule.ts` 一致：
 * 中文按子串、英文按词边界、大小写不敏感、按配置顺序取第一条。
 */
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { parse as parseYaml } from 'yaml';

const FIXTURE = path.join('tests', 'fixtures', 'rewrite-labeled-set.json');
const CATEGORIES = ['anaphora', 'standalone', 'short', 'long_paste'];
const MIN_PER_CATEGORY = 6;
const MIN_TOTAL = 30;
const MIN_ACCURACY = 0.9;
const MAX_FALSE_POSITIVE = 0.1;
const MIN_RECALL = 0.85;

const ASCII_ONLY = /^[\x20-\x7e]+$/;

function die(message, code = 1) {
  console.error(`\n[失败] ${message}`);
  process.exit(code);
}

function argValue(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function loadKeywords() {
  const configPath = argValue('--config') ?? (fs.existsSync('config.yaml') ? 'config.yaml' : '');
  if (!configPath) {
    die('未找到词表：请用 --config <config.yaml> 指向含 intent_focus.rewrite_keywords 的配置', 2);
  }
  if (!fs.existsSync(configPath)) die(`找不到配置文件：${configPath}`, 2);
  const parsed = parseYaml(fs.readFileSync(configPath, 'utf8'));
  const keywords = parsed?.intent_focus?.rewrite_keywords;
  if (!Array.isArray(keywords) || keywords.length === 0) {
    die(`${configPath} 里没有可用的 intent_focus.rewrite_keywords（空表 = 永不改写）`, 2);
  }
  return { configPath, keywords: keywords.map((item) => String(item).trim()).filter(Boolean) };
}

function loadFixture() {
  if (!fs.existsSync(FIXTURE)) die(`找不到标注集：${FIXTURE}`);
  const payload = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
  const items = Array.isArray(payload.items) ? payload.items : [];
  if (items.length < MIN_TOTAL) die(`标注集不足：${items.length} < ${MIN_TOTAL}`);
  for (const category of CATEGORIES) {
    const count = items.filter((item) => item.category === category).length;
    if (count < MIN_PER_CATEGORY) die(`类别 ${category} 不足：${count} < ${MIN_PER_CATEGORY}`);
  }
  for (const item of items) {
    if (typeof item.text !== 'string' || item.text.trim() === '') die(`条目 ${item.id} 缺少 text`);
    if (typeof item.expect_need_rewrite !== 'boolean') die(`条目 ${item.id} 缺少 expect_need_rewrite`);
  }
  return items;
}

function wordBoundaryPattern(keyword) {
  const escaped = keyword.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`);
}

function matchKeyword(state, keywords) {
  const haystack = state.toLowerCase();
  for (const keyword of keywords) {
    if (ASCII_ONLY.test(keyword)) {
      if (wordBoundaryPattern(keyword).test(haystack)) return keyword;
      continue;
    }
    if (state.includes(keyword)) return keyword;
  }
  return null;
}

function main() {
  const { configPath, keywords } = loadKeywords();
  const items = loadFixture();
  console.log(`配置 ${configPath}：${keywords.length} 条关键词；标注集 ${items.length} 条`);

  const rows = items.map((item) => {
    const matched = matchKeyword(item.text, keywords);
    const predicted = matched !== null;
    return { ...item, matched, predicted, correct: predicted === item.expect_need_rewrite };
  });

  for (const row of rows) {
    const mark = row.correct ? '✓' : '✗';
    const hit = row.matched ? `命中「${row.matched}」` : '未命中';
    console.log(`${mark} ${row.id}\t${row.category}\t${hit}\t${row.text.slice(0, 32)}`);
  }

  const total = rows.length;
  const correct = rows.filter((row) => row.correct).length;
  const accuracy = correct / total;
  const negatives = rows.filter((row) => row.expect_need_rewrite === false);
  const falsePositives = negatives.filter((row) => row.predicted);
  const fpRate = negatives.length === 0 ? 0 : falsePositives.length / negatives.length;
  const positives = rows.filter((row) => row.expect_need_rewrite === true);
  const falseNegatives = positives.filter((row) => !row.predicted);
  const recall = positives.length === 0 ? 0 : (positives.length - falseNegatives.length) / positives.length;

  console.log('\n=== 结果 ===');
  console.log(`总准确率      ${(accuracy * 100).toFixed(1)}%  (${correct}/${total})`);
  console.log(`独立问句误判率 ${(fpRate * 100).toFixed(1)}%  (${falsePositives.length}/${negatives.length})`);
  console.log(`代指召回率    ${(recall * 100).toFixed(1)}%  (${positives.length - falseNegatives.length}/${positives.length})`);
  for (const category of CATEGORIES) {
    const subset = rows.filter((row) => row.category === category);
    const ok = subset.filter((row) => row.correct).length;
    console.log(`  ${category.padEnd(12)} ${ok}/${subset.length}`);
  }
  if (falsePositives.length > 0) {
    console.log('\n误判明细（期望不改写、却被词表命中）：');
    for (const row of falsePositives) console.log(`  ${row.id}\t「${row.matched}」\t${row.text}`);
  }
  if (falseNegatives.length > 0) {
    console.log('\n漏判明细（期望改写、却没命中任何关键词）：');
    for (const row of falseNegatives) console.log(`  ${row.id}\t${row.text}`);
  }

  if (accuracy < MIN_ACCURACY || fpRate > MAX_FALSE_POSITIVE || recall < MIN_RECALL) {
    console.error(
      `\n[未达标] SC-001 要求：准确率 ≥ ${MIN_ACCURACY * 100}%、误判率 ≤ ${MAX_FALSE_POSITIVE * 100}%、召回率 ≥ ${MIN_RECALL * 100}%`,
    );
    process.exit(1);
  }
  console.log('\n[达标] 词表可用于线上（阈值见 rewrite-rule.spec.ts 的同一口径）');
}

main();
