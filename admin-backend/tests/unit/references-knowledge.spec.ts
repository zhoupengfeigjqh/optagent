import { describe, expect, it } from 'vitest';
import { createReferenceIndex } from '../../src/domain/config-center/reference-index.js';
import {
  agentsReferencingKnowledge,
  anomalyReason,
  detectAnomalies,
  type AgentRefSource,
} from '../../src/domain/config-center/references.js';

const index = createReferenceIndex({ mcpServices: [], skills: [], knowledgeBases: ['A', 'B'] });

const source: AgentRefSource = {
  name: 'x',
  mcp_services: [],
  skills: [],
  ontologies: [],
  knowledge_bases: ['A', '消失'],
};

describe('references —— 知识库引用', () => {
  it('缺失引用产生 knowledge 异常，anomalyReason 输出「知识库「消失」已失效」', () => {
    const anomalies = detectAnomalies(source, index);
    expect(anomalies).toContainEqual({
      category: 'knowledge',
      target_name: '消失',
      detail: '引用的知识库 消失 不在平台知识库列表中（可能已被删除）',
    });
    expect(anomalyReason(anomalies)).toBe('知识库「消失」已失效');
  });

  it('agentsReferencingKnowledge 返回去重升序数字人名', () => {
    const agents: AgentRefSource[] = [
      { name: 'z', mcp_services: [], skills: [], ontologies: [], knowledge_bases: ['A'] },
      { name: 'a', mcp_services: [], skills: [], ontologies: [], knowledge_bases: ['A'] },
      { name: 'm', mcp_services: [], skills: [], ontologies: [], knowledge_bases: ['B'] },
    ];
    expect(agentsReferencingKnowledge(agents, 'A')).toEqual(['a', 'z']);
  });
});
