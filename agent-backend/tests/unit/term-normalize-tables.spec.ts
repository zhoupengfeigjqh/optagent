import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  TERM_MAPPING_FILE,
  clearTermTableCache,
  loadTermTable,
} from '../../src/domain/term-normalize/tables.js';

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'optagent-terms-'));
  clearTermTableCache();
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  clearTermTableCache();
});

function tablePath(): string {
  return path.join(root, 'ontology', TERM_MAPPING_FILE);
}

function writeTable(content: string): void {
  const dir = path.join(root, 'ontology');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(tablePath(), content, 'utf8');
}

describe('loadTermTable', () => {
  it('读部署期生成的合并术语表 ontology/term_mapping.json', () => {
    writeTable(
      JSON.stringify({ 供应商信息: '供应方；供应商', 物料: '原材料' }),
    );

    const result = loadTermTable(root);

    expect(result.files).toBe(1);
    expect(result.warnings).toEqual([]);
    expect(result.table).toEqual({
      供应商信息: '供应方；供应商',
      物料: '原材料',
    });
  });

  it('不读单本体目录下的 term_mapping.json（部署产物已不再生成）', () => {
    const dir = path.join(root, 'ontology', '生产调度', '原材料采购和库存');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, TERM_MAPPING_FILE), JSON.stringify({ 物料: '原材料' }), 'utf8');

    const result = loadTermTable(root);

    expect(result.files).toBe(0);
    expect(result.table).toEqual({});
    expect(result.warnings).toEqual([]);
  });

  it('缺合并术语表 → 空表（不影响发送）', () => {
    expect(loadTermTable(root)).toEqual({ table: {}, warnings: [], files: 0 });
  });

  it('坏 JSON 降级为空表并记 warning', () => {
    writeTable('{ not json');

    const result = loadTermTable(root);

    expect(result.files).toBe(0);
    expect(result.table).toEqual({});
    expect(result.warnings[0]).toContain('不是合法 JSON');
  });

  it('内容不是对象（数组 / 标量）→ 降级并告警', () => {
    writeTable('["物料"]');

    const result = loadTermTable(root);

    expect(result.files).toBe(0);
    expect(result.table).toEqual({});
    expect(result.warnings[0]).toContain('不是对象');
  });

  it('空对象字典 → 文件存在但无条目', () => {
    writeTable('{}\n');

    const result = loadTermTable(root);

    expect(result.files).toBe(1);
    expect(result.table).toEqual({});
    expect(result.warnings).toEqual([]);
  });
});

describe('loadTermTable · mtime 缓存', () => {
  it('文件内容变化（mtime 变化）后缓存失效并读到新表', () => {
    writeTable(JSON.stringify({ 物料: '原材料' }));
    expect(loadTermTable(root).table).toEqual({ 物料: '原材料' });

    // 同长度不同内容，确保即使 size 相同也能靠 mtimeNs/ino 失效
    fs.writeFileSync(tablePath(), JSON.stringify({ 物料: '供应方' }), 'utf8');
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(tablePath(), future, future);

    expect(loadTermTable(root).table).toEqual({ 物料: '供应方' });
  });

  it('缓存命中返回上次结果；文件被删除后返回空表并清缓存', () => {
    writeTable(JSON.stringify({ 物料: '原材料' }));
    expect(loadTermTable(root).files).toBe(1);

    fs.rmSync(tablePath());

    const afterDelete = loadTermTable(root);
    expect(afterDelete).toEqual({ table: {}, warnings: [], files: 0 });
  });

  it('坏文件被缓存，修复后重新读取并覆盖缓存（不再告警）', () => {
    writeTable('{ not json');
    expect(loadTermTable(root).warnings[0]).toContain('不是合法 JSON');

    writeTable(JSON.stringify({ 物料: '原材料' }));
    const future = new Date(Date.now() + 5000);
    fs.utimesSync(tablePath(), future, future);

    const fixed = loadTermTable(root);
    expect(fixed.warnings).toEqual([]);
    expect(fixed.table).toEqual({ 物料: '原材料' });
  });
});
