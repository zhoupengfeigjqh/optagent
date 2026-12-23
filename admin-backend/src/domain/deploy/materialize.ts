import type { AgentDesignDocument } from '../config-center/agent-design.js';
import { scenarioFields, scenarioUploads, type AgentScenario } from '../config-center/scenario.js';
import { renderSoulMd } from '../config-center/soul-design.js';
import type { Logger } from 'pino';
import type { McpServiceConfigService } from '../mcp/service-config.js';
import type { SkillLibraryService } from '../skill-library/install.js';
import { ONTOLOGY_FILE, SECURITIES_FILE, type OntologyStore } from '../ontology/store.js';
import {
  MERGED_TERM_MAPPING_REL,
  extractTermTable,
  mergeTermTables,
  renderTermMapping,
} from '../ontology/term-mapping.js';
import { readKnowledgeSearchDefault } from '../config-center/agent-knowledge.js';
import type { AgentArtifact, MaterializeFile } from '../../infra/opt-agent-writer.js';

export interface MaterializeContext {
  mcpConfigs: McpServiceConfigService;
  skills: SkillLibraryService;
  ontologies: OntologyStore;
  /** 017：术语字典降级时记一条结构化 warning（缺省不记，纯函数结果本身仍可测） */
  logger?: Logger;
}

export function buildMcpServerEntry(name: string, ctx: MaterializeContext): Record<string, unknown> | null {
  const config = ctx.mcpConfigs.readOrNull(name);
  if (!config) return null;

  const entry: Record<string, unknown> = { name, transport: config.transport };
  // 展示元数据：仅非空时写入，存量空配置的物化产物字节不变
  const title = config.title.trim();
  if (title !== '') entry.title = title;
  const description = config.description.trim();
  if (description !== '') entry.description = description;
  if (config.transport === 'stdio') {
    entry.command = config.command ?? '';
    if (config.args && config.args.length > 0) entry.args = config.args;
  } else {
    if (!config.url) return null;
    entry.url = config.url;
  }
  if (Object.keys(config.headers).length > 0) entry.headers = config.headers;
  if (Object.keys(config.file_args).length > 0) entry.file_args = config.file_args;
  if (config.confirmation !== 'never') entry.confirmation = config.confirmation;
  if (Object.keys(config.rules_fields).length > 0) entry.rules_fields = config.rules_fields;
  // 运行环境据此只把白名单里的工具挂给数字人，其余工具对模型不可见。
  if (config.allowed_tools.length > 0) entry.allowed_tools = config.allowed_tools;
  const toolLabels = Object.fromEntries(
    Object.entries(config.tool_labels).filter(
      ([tool]) => config.allowed_tools.length === 0 || config.allowed_tools.includes(tool),
    ),
  );
  if (Object.keys(toolLabels).length > 0) entry.tool_labels = toolLabels;
  return entry;
}

export function buildScenarioDocument(scenario: AgentScenario): Record<string, unknown> {
  const doc: Record<string, unknown> = {
    scenario: scenario.scenario,
    data_prep_dirs: scenario.data_prep_dirs,
  };
  const fields = scenarioFields(scenario);
  if (Object.keys(fields).length > 0) doc.data_prep_fields = fields;
  const uploads = scenarioUploads(scenario);
  if (uploads && Object.keys(uploads).length > 0) doc.data_prep_uploads = uploads;
  return doc;
}

export function buildAgentArtifact(design: AgentDesignDocument, ctx: MaterializeContext): AgentArtifact {
  const files: MaterializeFile[] = [
    { relPath: 'SOUL.md', content: renderSoulMd(design.soul) },
    {
      relPath: 'MCP.json',
      content: `${JSON.stringify(
        {
          servers: design.mcp_services
            .map((name) => buildMcpServerEntry(name, ctx))
            .filter((entry): entry is Record<string, unknown> => entry !== null),
        },
        null,
        2,
      )}\n`,
    },
    {
      relPath: 'scenario.json',
      content: `${JSON.stringify(buildScenarioDocument(design.scenario), null, 2)}\n`,
    },
  ];

  for (const skillName of design.skills) {
    for (const file of ctx.skills.readFiles(skillName)) {
      files.push({ relPath: `skills/${skillName}/${file.path}`, content: file.content });
    }
  }

  // 与 `skills/` 平级。形状非法的引用在保存期已拒；这里再判一次，避免拼出
  // 三段路径（存量手改文件的兜底）。
  const termTables: Array<{
    scenario: string;
    ontologyName: string;
    table: Record<string, string>;
  }> = [];
  for (const ref of design.ontologies) {
    const parts = ref.split('/');
    if (parts.length !== 2) continue;
    const [scenario, ontologyName] = parts as [string, string];
    const detail = ctx.ontologies.read(scenario, ontologyName);
    const dir = `ontology/${scenario}/${ontologyName}`;
    files.push({ relPath: `${dir}/${ONTOLOGY_FILE}`, content: detail.content });
    files.push({ relPath: `${dir}/${SECURITIES_FILE}`, content: detail.securities_content });
    // 017：术语字典不再按本体单独落盘，只提取各本体表，部署末期合并为一张表。
    const { table, warnings } = extractTermTable(detail.content);
    termTables.push({ scenario, ontologyName, table });
    if (warnings.length > 0) {
      ctx.logger?.warn(
        {
          event: 'deploy.term_mapping.degraded',
          agent_name: design.name,
          ontology: ref,
          warnings,
        },
        '术语字典生成降级（本体与安全管控照常物化）',
      );
    }
  }

  // 跨本体合并：按场景名 → 本体名排序后合并，保证同一配置产物逐字节稳定。
  if (termTables.length > 0) {
    termTables.sort((a, b) => {
      if (a.scenario !== b.scenario) return a.scenario < b.scenario ? -1 : 1;
      if (a.ontologyName !== b.ontologyName) return a.ontologyName < b.ontologyName ? -1 : 1;
      return 0;
    });
    const merged = mergeTermTables(termTables.map((item) => item.table));
    files.push({ relPath: MERGED_TERM_MAPPING_REL, content: renderTermMapping(merged) });
  }

  if ((design.knowledge_bases?.length ?? 0) > 0) {
    const search = readKnowledgeSearchDefault(design.knowledge_search);
    files.push({
      relPath: 'KNOWLEDGE.json',
      content: `${JSON.stringify(
        {
          bases: design.knowledge_bases,
          mode: search.mode,
          top_k: search.top_k,
          summary_threshold: search.summary_threshold,
          text_threshold: search.text_threshold,
        },
        null,
        2,
      )}\n`,
    });
  }

  return { name: design.name, files };
}

export function buildUserArtifacts(designs: AgentDesignDocument[], ctx: MaterializeContext): AgentArtifact[] {
  return designs.map((design) => buildAgentArtifact(design, ctx));
}
