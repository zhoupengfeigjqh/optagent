import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig } from '../../src/config.js';

const baseEnv = {
  PLATFORM_DATA_DIR: './.platform-data',
  OPT_AGENT_ROOT: '../agent-backend/.opt-agent',
  AUTH_SECRET: 'test-secret-0123456789',
};

describe('loadConfig —— VECTOR_SERVICE_URL 必填', () => {
  it('缺失时拒绝启动（ConfigError 指明 VECTOR_SERVICE_URL）', () => {
    expect(() => loadConfig({ env: { ...baseEnv }, cwd: process.cwd() })).toThrow(ConfigError);
    expect(() => loadConfig({ env: { ...baseEnv }, cwd: process.cwd() })).toThrow(/VECTOR_SERVICE_URL/);
  });

  it('配置后装配为非空地址', () => {
    const config = loadConfig({
      env: { ...baseEnv, VECTOR_SERVICE_URL: 'http://knowledge:8105' },
      cwd: process.cwd(),
    });
    expect(config.vectorServiceUrl).toBe('http://knowledge:8105');
  });
});
