import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentDesignDocument } from '../../src/domain/config-center/agent-design.js';
import { buildAgentArtifact } from '../../src/domain/deploy/materialize.js';
import { McpServiceConfigService } from '../../src/domain/mcp/service-config.js';
import { OntologyStore } from '../../src/domain/ontology/store.js';
import { SkillLibraryService } from '../../src/domain/skill-library/install.js';
import { PlatformStore } from '../../src/infra/platform-store.js';
import { soulDesign } from '../helpers/soul.js';

let root: string;
let mcpConfigs: McpServiceConfigService;
let skills: SkillLibraryService;
let ontologies: OntologyStore;

function design(overrides: Partial<AgentDesignDocument> = {}): AgentDesignDocument {
  return {
    name: 'demo',
    soul: soulDesign('s'),
    mcp_services: [],
    skills: [],
    ontologies: [],
    knowledge_bases: [],
    knowledge_search: {
      mode: 'vector',
      top_k: 5,
      summary_threshold: 0.5,
      text_threshold: 0.5,
    },
    scenario: { scenario: 'x', data_prep_dirs: ['算法规则'] },
    updated_at: '2026-09-15T00:00:00.000Z',
    ...overrides,
  };
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'materialize-kb-'));
  const store = new PlatformStore(root);
  store.ensureLayout();
  mcpConfigs = new McpServiceConfigService(store);
  skills = new SkillLibraryService(store);
  ontologies = new OntologyStore(store);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('buildAgentArtifact —— KNOWLEDGE.json', () => {
  it('knowledge_bases 非空时生成（含阈值，2 空格缩进 + 末尾换行）', () => {
    const artifact = buildAgentArtifact(
      design({
        knowledge_bases: ['产品手册', '故障排查'],
        knowledge_search: { mode: 'hybrid', top_k: 8, summary_threshold: 0.6, text_threshold: 0.4 },
      }),
      { mcpConfigs, skills, ontologies },
    );
    const file = artifact.files.find((f) => f.relPath === 'KNOWLEDGE.json');
    expect(file).toBeDefined();
    expect(JSON.parse(String(file?.content))).toEqual({
      bases: ['产品手册', '故障排查'],
      mode: 'hybrid',
      top_k: 8,
      summary_threshold: 0.6,
      text_threshold: 0.4,
    });
    expect(String(file?.content)).toMatch(/\n$/);
  });

  it('存量设计缺少阈值字段时物化补默认 0.5/0.5', () => {
    const legacy = design({
      knowledge_bases: ['手册'],
      knowledge_search: { mode: 'vector', top_k: 5 } as never,
    });
    const artifact = buildAgentArtifact(legacy, { mcpConfigs, skills, ontologies });
    const file = artifact.files.find((f) => f.relPath === 'KNOWLEDGE.json');
    expect(JSON.parse(String(file?.content))).toEqual({
      bases: ['手册'],
      mode: 'vector',
      top_k: 5,
      summary_threshold: 0.5,
      text_threshold: 0.5,
    });
  });

  it('空挂载不生成 KNOWLEDGE.json', () => {
    const artifact = buildAgentArtifact(design(), { mcpConfigs, skills, ontologies });
    expect(artifact.files.map((f) => f.relPath)).not.toContain('KNOWLEDGE.json');
  });
});
