import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../../src/domain/api-error.js';
import { UnifiedCatalog } from '../../src/domain/config-center/unified-catalog.js';
import { ERROR_CODES } from '../../src/domain/error-codes.js';
import { KnowledgeStore } from '../../src/domain/knowledge/store.js';
import { McpServiceConfigService } from '../../src/domain/mcp/service-config.js';
import { OntologyStore } from '../../src/domain/ontology/store.js';
import { SkillLibraryService } from '../../src/domain/skill-library/install.js';
import { RuntimeClient } from '../../src/infra/runtime-client.js';
import { PlatformStore } from '../../src/infra/platform-store.js';

/** 可切换"不可达"的运行环境桩 */
class FlakyRuntime extends RuntimeClient {
  unreachable = true;

  constructor() {
    super({ baseUrl: 'http://127.0.0.1:1', timeoutMs: 5 });
  }

  override async builtinTools(): Promise<never[]> {
    if (this.unreachable) {
      throw new ApiError(ERROR_CODES.ADM_RUNTIME_UNREACHABLE, '运行环境不可达');
    }
    return [{ name: 'read_file' }] as never[];
  }
}

let root: string;

function buildCatalog(runtime: FlakyRuntime): UnifiedCatalog {
  const store = new PlatformStore(path.join(root, '.platform-data'));
  store.ensureLayout();
  const mcpConfigs = new McpServiceConfigService(store);
  mcpConfigs.create({
    name: 'ocr',
    transport: 'http',
    url: 'http://ocr:8000/mcp',
    allowed_tools: ['ocr_image'],
  });
  return new UnifiedCatalog({
    runtime,
    mcpConfigs,
    skills: new SkillLibraryService(store),
    ontologies: new OntologyStore(store),
  });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'unified-catalog-'));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('UnifiedCatalog —— 不依赖运行环境', () => {
  it('运行环境不可达时快照照常构建（内置工具已不再参与保存校验）', async () => {
    const catalog = buildCatalog(new FlakyRuntime());

    const snapshot = await catalog.snapshot();
    expect([...snapshot.index.mcpServices]).toEqual(['ocr']);
    expect([...snapshot.index.skills]).toEqual([]);
    expect([...snapshot.index.ontologies]).toEqual([]);
    expect(snapshot.index).not.toHaveProperty('builtinTools');
  });

  it('注入 KnowledgeStore 后快照索引包含知识库名，并提供全量候选', async () => {
    const store = new PlatformStore(path.join(root, '.platform-data'));
    store.ensureLayout();
    const knowledgeStore = new KnowledgeStore(store, { uploadRoot: path.join(root, 'upload') });
    knowledgeStore.createKb({ name: '手册' });
    knowledgeStore.createKb({ name: '规章制度' });
    const catalog = new UnifiedCatalog({
      runtime: new FlakyRuntime(),
      mcpConfigs: new McpServiceConfigService(store),
      skills: new SkillLibraryService(store),
      ontologies: new OntologyStore(store),
      knowledgeStore,
    });

    const snapshot = await catalog.snapshot();
    expect([...snapshot.index.knowledgeBases].sort()).toEqual(['手册', '规章制度']);
    expect(catalog.knowledgeList().map((item) => item.name).sort()).toEqual(['手册', '规章制度']);
  });

  it('builtinTools() 仍向运行环境取只读目录，不可达时如实抛错', async () => {
    const runtime = new FlakyRuntime();
    const catalog = buildCatalog(runtime);

    await expect(catalog.builtinTools()).rejects.toMatchObject({
      code: ERROR_CODES.ADM_RUNTIME_UNREACHABLE,
    });

    runtime.unreachable = false;
    expect(await catalog.builtinTools()).toEqual([{ name: 'read_file' }]);
  });
});
