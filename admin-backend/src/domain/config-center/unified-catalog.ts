import type { McpServiceConfigService } from '../mcp/service-config.js';
import type { RuntimeClient, BuiltinToolProjection } from '../../infra/runtime-client.js';
import type { SkillLibraryService } from '../skill-library/install.js';
import type { OntologyStore } from '../ontology/store.js';
import type { KnowledgeStore } from '../knowledge/store.js';
import type { KnowledgeListItem } from '../knowledge/types.js';
import type { ReferenceIndex } from './reference-index.js';

export interface UnifiedCatalogDeps {
  runtime: RuntimeClient;
  mcpConfigs: McpServiceConfigService;
  skills: SkillLibraryService;
  ontologies: OntologyStore;
  knowledgeStore?: KnowledgeStore;
}

export interface CatalogSnapshot {
  index: ReferenceIndex;
}

export class UnifiedCatalog {
  constructor(private readonly deps: UnifiedCatalogDeps) {}

  mcpServiceNames(): string[] {
    return this.deps.mcpConfigs.listAll().map((config) => config.name);
  }

  skillNames(): string[] {
    return [...this.deps.skills.names()];
  }

  ontologyKeys(): string[] {
    return this.deps.ontologies
      .listAll()
      .map((item) => `${item.metadata.scenario_name}/${item.metadata.ontology_name}`);
  }

  knowledgeNames(): string[] {
    return this.deps.knowledgeStore?.listKnowledge().map((item) => item.name) ?? [];
  }

  /** 全量知识库候选投影（复用 `listKnowledge()`，不分页/不截断） */
  knowledgeList(): KnowledgeListItem[] {
    return this.deps.knowledgeStore?.listKnowledge() ?? [];
  }

  /** 内置工具目录（只读投影；不可达即抛 `ADM_RUNTIME_UNREACHABLE`） */
  async builtinTools(): Promise<BuiltinToolProjection[]> {
    return this.deps.runtime.builtinTools();
  }

  /**
   * 构建判据快照：仅覆盖平台自身的配置中心（MCP 服务 / SKILL / 本体），
   * 不再依赖运行环境的内置工具目录（内置工具默认全量具备，2026-12-16）。
   */
  async snapshot(): Promise<CatalogSnapshot> {
    return {
      index: {
        mcpServices: new Set(this.mcpServiceNames()),
        skills: new Set(this.skillNames()),
        ontologies: new Set(this.ontologyKeys()),
        knowledgeBases: new Set(this.knowledgeNames()),
        mcpTools: new Map(
          this.deps.mcpConfigs.listAll().map((config) => [config.name, new Set(config.allowed_tools)]),
        ),
      },
    };
  }
}
