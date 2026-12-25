import { describe, expect, it } from 'vitest';
import { ApiError } from '../../src/domain/api-error.js';
import { validateAgentInput } from '../../src/domain/config-center/agent-design.js';
import { createReferenceIndex } from '../../src/domain/config-center/reference-index.js';
import { ERROR_CODES } from '../../src/domain/error-codes.js';
import { soulDesign } from '../helpers/soul.js';

const index = createReferenceIndex({
  mcpServices: [],
  skills: [],
  knowledgeBases: ['产品手册', '故障排查', '带 空格 手册'],
});

const base = {
  name: 'demo',
  soul: soulDesign('s'),
  mcp_services: [],
  skills: [],
  scenario: { scenario: 'x', data_prep_dirs: ['算法规则'] },
};

function expectCode(fn: () => unknown, code: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ApiError);
  expect((caught as ApiError).code).toBe(code);
}

describe('validateAgentInput —— 知识库字段', () => {
  it('缺省：knowledge_bases=[]、knowledge_search={vector,5,0.5,0.5}', () => {
    const out = validateAgentInput(base, { index, takenNames: new Set() });
    expect(out.knowledge_bases).toEqual([]);
    expect(out.knowledge_search).toEqual({
      mode: 'vector',
      top_k: 5,
      summary_threshold: 0.5,
      text_threshold: 0.5,
    });
  });

  it('正向：合法挂载与检索参数（含阈值）原样保留', () => {
    const out = validateAgentInput(
      {
        ...base,
        knowledge_bases: ['产品手册', '故障排查'],
        knowledge_search: { mode: 'hybrid', top_k: 8, summary_threshold: 0.7, text_threshold: 0.3 },
      },
      { index, takenNames: new Set() },
    );
    expect(out.knowledge_bases).toEqual(['产品手册', '故障排查']);
    expect(out.knowledge_search).toEqual({
      mode: 'hybrid',
      top_k: 8,
      summary_threshold: 0.7,
      text_threshold: 0.3,
    });
  });

  it('正向：召回数上界 30、阈值边界 0/1 原样保留', () => {
    const out = validateAgentInput(
      { ...base, knowledge_search: { mode: 'vector', top_k: 30, summary_threshold: 0, text_threshold: 1 } },
      { index, takenNames: new Set() },
    );
    expect(out.knowledge_search).toEqual({
      mode: 'vector',
      top_k: 30,
      summary_threshold: 0,
      text_threshold: 1,
    });
  });

  it('异常：阈值非数字/越界被拒（VALIDATION_FAILED）', () => {
    const cases = [
      { summary_threshold: '0.5', text_threshold: 0.5 },
      { summary_threshold: -0.1, text_threshold: 0.5 },
      { summary_threshold: 1.1, text_threshold: 0.5 },
      { summary_threshold: 0.5, text_threshold: -1 },
      { summary_threshold: 0.5, text_threshold: 1.01 },
      { summary_threshold: Number.NaN, text_threshold: 0.5 },
    ];
    for (const overrides of cases) {
      expectCode(
        () =>
          validateAgentInput(
            { ...base, knowledge_search: { mode: 'vector', top_k: 5, ...overrides } },
            { index, takenNames: new Set() },
          ),
        ERROR_CODES.VALIDATION_FAILED,
      );
    }
  });

  it('边界：中文/内部空格知识库名可挂载', () => {
    const out = validateAgentInput(
      { ...base, knowledge_bases: ['带 空格 手册'] },
      { index, takenNames: new Set() },
    );
    expect(out.knowledge_bases).toEqual(['带 空格 手册']);
  });

  it('异常：重复引用被拒（VALIDATION_FAILED）', () => {
    expectCode(
      () =>
        validateAgentInput(
          { ...base, knowledge_bases: ['产品手册', '产品手册'] },
          { index, takenNames: new Set() },
        ),
      ERROR_CODES.VALIDATION_FAILED,
    );
  });

  it('异常：空项被拒（VALIDATION_FAILED）', () => {
    expectCode(
      () => validateAgentInput({ ...base, knowledge_bases: [''] }, { index, takenNames: new Set() }),
      ERROR_CODES.VALIDATION_FAILED,
    );
  });

  it('异常：超过 20 个被拒（VALIDATION_FAILED）', () => {
    const many = Array.from({ length: 21 }, (_, i) => `kb-${i}`);
    expectCode(
      () => validateAgentInput({ ...base, knowledge_bases: many }, { index, takenNames: new Set() }),
      ERROR_CODES.VALIDATION_FAILED,
    );
  });

  it('异常：引用清单外知识库被拒（ADM_AGENT_INVALID_REF）', () => {
    expectCode(
      () => validateAgentInput({ ...base, knowledge_bases: ['不存在'] }, { index, takenNames: new Set() }),
      ERROR_CODES.ADM_AGENT_INVALID_REF,
    );
  });

  it('异常：mode 非法被拒（VALIDATION_FAILED）', () => {
    expectCode(
      () =>
        validateAgentInput(
          { ...base, knowledge_search: { mode: 'bad', top_k: 5 } },
          { index, takenNames: new Set() },
        ),
      ERROR_CODES.VALIDATION_FAILED,
    );
  });

  it('异常：top_k 非整数/越界被拒（VALIDATION_FAILED）', () => {
    for (const topK of ['5', 0, 31, 1.5]) {
      expectCode(
        () =>
          validateAgentInput(
            { ...base, knowledge_search: { mode: 'vector', top_k: topK } },
            { index, takenNames: new Set() },
          ),
        ERROR_CODES.VALIDATION_FAILED,
      );
    }
  });
});
