import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KnowledgeStore } from '../../src/domain/knowledge/store.js';
import { PlatformStore } from '../../src/infra/platform-store.js';

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-store-list-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function buildStore(): KnowledgeStore {
  const platform = new PlatformStore(path.join(root, '.platform-data'));
  platform.ensureLayout();
  return new KnowledgeStore(platform, { uploadRoot: path.join(root, 'upload') });
}

describe('KnowledgeStore.listKnowledge', () => {
  it('超过 8 条知识库全量返回（不分页/不截断）', () => {
    const store = buildStore();
    for (let i = 1; i <= 12; i += 1) {
      store.createKb({ name: `知识库${i}`, description: `d${i}` });
    }
    expect(store.listKnowledge()).toHaveLength(12);
  });

  it('候选含统计字段（file_count/ready_file_count/chunk_count/active_task_count）', () => {
    const store = buildStore();
    store.createKb({ name: '手册' });
    const [item] = store.listKnowledge();
    expect(item).toMatchObject({
      name: '手册',
      file_count: 0,
      ready_file_count: 0,
      chunk_count: 0,
      active_task_count: 0,
    });
  });
});
