import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '../../src/domain/api-error.js';
import { ERROR_CODES } from '../../src/domain/error-codes.js';
import {
  importOntoMarketOntology,
  listOntoMarketOntologies,
  updateOntoMarketOntology,
} from '../../src/domain/ontology/market.js';
import {
  ONTO_MARKET_DIR,
  ONTOLOGY_FILE,
  SECURITIES_FILE,
  OntologyStore,
} from '../../src/domain/ontology/store.js';
import { PlatformStore } from '../../src/infra/platform-store.js';

const SCENARIO = '生产调度';
const ONTOLOGY = '原材料采购和库存';
const REF = { scenario: SCENARIO, ontology_dir: ONTOLOGY };

const YAML = `metadata:
  created_at: '2026-07-15 16:05:02'
  deployed_version: v1.0
  scenario_name: ${SCENARIO}
  scenario_id: 1
  ontology_name: ${ONTOLOGY}
  ontology_id: 1
concepts: []
`;
const SECURITIES = 'securities: []\n';

let root: string;
let market: string;
let dataDir: string;
let ontologies: OntologyStore;

/** 根层遗留正文（旧布局）用于验证版本目录优先 */
function writeLegacyMarket(content: string): void {
  const dir = path.join(market, SCENARIO, ONTOLOGY);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, ONTOLOGY_FILE), content);
  fs.writeFileSync(path.join(dir, SECURITIES_FILE), SECURITIES);
}

/** optonto 新布局：本体根目录只留 meta.json，正文在 versions/<版本>/ 下 */
function writeVersionedMarket(version: string, content: string): void {
  const base = path.join(market, SCENARIO, ONTOLOGY);
  const dir = path.join(base, 'versions', version);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(base, 'meta.json'), JSON.stringify({ active_version: version }));
  fs.writeFileSync(path.join(dir, ONTOLOGY_FILE), content);
  fs.writeFileSync(path.join(dir, SECURITIES_FILE), SECURITIES);
}

function statusOf(): string {
  return listOntoMarketOntologies(market, ontologies).items[0]!.status;
}

function errorCodeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    return err instanceof ApiError ? err.code : undefined;
  }
  return undefined;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'onto-market-versions-'));
  market = path.join(root, 'market');
  dataDir = path.join(root, 'data');
  const store = new PlatformStore(dataDir);
  store.ensureLayout();
  ontologies = new OntologyStore(store);
  writeLegacyMarket(YAML);
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('optonto 版本化市场布局', () => {
  it('active_version 指向 versions/<版本>：扫描/导入/更新读版本目录，落盘仍为平台扁平结构', () => {
    const v11 = YAML.replace('deployed_version: v1.0', 'deployed_version: v1.1');
    writeVersionedMarket('v1.1', v11);

    const item = listOntoMarketOntologies(market, ontologies).items[0]!;
    expect(item.status).toBe('new');
    expect(item.metadata?.deployed_version).toBe('v1.1');

    importOntoMarketOntology(market, ontologies, REF);
    const saved = path.join(dataDir, ONTO_MARKET_DIR, SCENARIO, ONTOLOGY, ONTOLOGY_FILE);
    expect(fs.readFileSync(saved, 'utf8')).toBe(v11);
    expect(statusOf()).toBe('unchanged');

    const v12 = v11.replace('v1.1', 'v1.2');
    writeVersionedMarket('v1.2', v12);
    expect(statusOf()).toBe('changed');
    updateOntoMarketOntology(market, ontologies, REF);
    expect(fs.readFileSync(saved, 'utf8')).toBe(v12);
  });

  it('生效版本不可用 → 该条 invalid（原因可读），导入被拒', () => {
    fs.writeFileSync(
      path.join(market, SCENARIO, ONTOLOGY, 'meta.json'),
      JSON.stringify({ active_version: null }),
    );

    const item = listOntoMarketOntologies(market, ontologies).items[0]!;
    expect(item.status).toBe('invalid');
    expect(item.invalid_reason).toContain('生效版本');
    expect(errorCodeOf(() => importOntoMarketOntology(market, ontologies, REF))).toBe(
      ERROR_CODES.VALIDATION_FAILED,
    );
  });
});
