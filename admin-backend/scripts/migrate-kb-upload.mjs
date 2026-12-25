#!/usr/bin/env node
/**
 * 迁移知识库上传目录（2026-12-17）：
 *   旧：<仓库上级>/upload/<知识库名称>/<原始文件名>
 *   新：admin-backend/.platform-data/knowledge/<知识库名称>/upload/<原始文件名>
 *
 * 做两件事：① 把旧目录里的原始文件搬到新目录；② 把 files.json 里的
 * stored_path 从 `<库名>/<文件名>` 改成 `<库名>/upload/<文件名>`。
 *
 * 幂等：旧目录不存在 / 已搬过（目标已存在且旧处无文件）时安全跳过。
 * 用法（在 admin-backend 目录下）：node scripts/migrate-kb-upload.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(here, '..');
const oldRoot = path.resolve(backendDir, '../../upload');
const newRoot = path.resolve(backendDir, './.platform-data/knowledge');

let movedFiles = 0;
let patchedFiles = 0;

function moveFile(from, to) {
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch {
    // 跨盘符 rename 会失败（EXDEV）：退回复制后删除
    fs.copyFileSync(from, to);
    fs.unlinkSync(from);
  }
  movedFiles += 1;
}

function patchStoredPaths(kbDir, kbName) {
  const filesJson = path.join(kbDir, 'files.json');
  if (!fs.existsSync(filesJson)) return;
  const doc = JSON.parse(fs.readFileSync(filesJson, 'utf8'));
  if (!Array.isArray(doc?.items)) return;
  let changed = false;
  for (const item of doc.items) {
    if (typeof item?.stored_path !== 'string') continue;
    const prefix = `${kbName}/`;
    if (item.stored_path.startsWith(prefix) && !item.stored_path.startsWith(`${prefix}upload/`)) {
      item.stored_path = `${prefix}upload/${item.stored_path.slice(prefix.length)}`;
      changed = true;
    }
  }
  if (changed) {
    fs.writeFileSync(filesJson, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
    patchedFiles += 1;
  }
}

if (!fs.existsSync(oldRoot)) {
  console.log(`旧上传目录不存在，无需迁移：${oldRoot}`);
  process.exit(0);
}

for (const kbName of fs.readdirSync(oldRoot)) {
  const oldKbDir = path.join(oldRoot, kbName);
  if (!fs.statSync(oldKbDir).isDirectory()) continue;
  const kbDir = path.join(newRoot, kbName);
  const uploadDir = path.join(kbDir, 'upload');
  fs.mkdirSync(uploadDir, { recursive: true });
  for (const fileName of fs.readdirSync(oldKbDir)) {
    const from = path.join(oldKbDir, fileName);
    if (!fs.statSync(from).isFile()) continue;
    const to = path.join(uploadDir, fileName);
    if (fs.existsSync(to)) {
      console.warn(`目标已存在，跳过（请人工核对）：${to}`);
      continue;
    }
    moveFile(from, to);
  }
  // 旧库目录空了就删掉
  if (fs.readdirSync(oldKbDir).length === 0) fs.rmdirSync(oldKbDir);
  patchStoredPaths(kbDir, kbName);
}

// 旧根目录空了就删掉
if (fs.existsSync(oldRoot) && fs.readdirSync(oldRoot).length === 0) fs.rmdirSync(oldRoot);

console.log(`迁移完成：移动原始文件 ${movedFiles} 个，更新 files.json ${patchedFiles} 个`);
console.log(`  旧目录：${oldRoot}（${fs.existsSync(oldRoot) ? '仍有残留，请核对' : '已清空移除'}）`);
console.log(`  新目录：${newRoot}`);
