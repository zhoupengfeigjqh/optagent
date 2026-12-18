import path from 'node:path';
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  PLATFORM_DATA_DIR: z.string().min(1),
  OPT_AGENT_ROOT: z.string().min(1),
  /**
   * 运行环境（agent-backend）只读端点基址（`GET /api/builtin-tools`、`GET /api/mcp-call-stats`）。
   * 平台是独立服务，故必须显式声明运行环境位置（`plan.md` R2/R4）。
   * 仅用于运行观测的只读采集（`RuntimeClient`），不承载配置数据流。
   */
  OPT_AGENT_BACKEND_URL: z.string().min(1).default('http://127.0.0.1:3000'),
  /** 运行环境只读端点超时（毫秒） */
  RUNTIME_TIMEOUT_MS: z.coerce.number().int().min(100).default(5000),
  /** MCP 客户端超时（毫秒） */
  MCP_TIMEOUT_MS: z.coerce.number().int().min(100).default(10_000),
  ONTO_MARKET_DIR: z.string().min(1).optional(),
  UPLOAD_MAX_MB: z.coerce.number().int().min(1).default(5),
  LOG_LEVEL: z.string().default('info'),
  /**
   * 024：登录凭据签名密钥（`AUTH_SECRET`，≥16 字符）。
   * 必须与运行环境（agent-backend）同值；缺失即拒绝启动（签发方不能静默失败）。
   */
  AUTH_SECRET: z.string().min(16),
  AUTH_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).default(604_800),
  /**
   * 028 阶段 1：账号域存储驱动。
   * `file` = `.platform-data/accounts/{users,sessions}/*.json`（缺省，行为与 024 完全一致；
   * 2026-11-27 结构收敛，完整路径见 `domain/account/paths.ts`）；
   * `mysql` = 账号域五表（见 specs/028-account-mysql-binding/schema.sql）。
   * 设计态不受此开关影响（D4：始终在 `.platform-data`）。
   */
  STORAGE_DRIVER: z.enum(['file', 'mysql']).default('file'),
  /** MySQL 连接（`STORAGE_DRIVER=mysql` 时必填，缺省给本地形态常用值） */
  MYSQL_HOST: z.string().min(1).default('127.0.0.1'),
  MYSQL_PORT: z.coerce.number().int().min(1).max(65535).default(3306),
  MYSQL_USER: z.string().min(1).optional(),
  MYSQL_PASSWORD: z.string().optional(),
  MYSQL_DATABASE: z.string().min(1).optional(),
  MYSQL_POOL_SIZE: z.coerce.number().int().min(1).max(100).default(10),
  /**
   * 028 阶段 2：注册链接默认有效期（秒）；`0` = 长期有效。
   */
  REGISTER_LINK_DEFAULT_TTL_SECONDS: z.coerce.number().int().min(0).default(604_800),
  /**
   * 028 阶段 2：注册链接对外展示的基址（如 `http://ops.example.com/register`）。
   * 缺省空串 → 生成的 `url` 用相对路径 `/register?link=…`（仅供前端拼接展示）。
   */
  REGISTER_LINK_PUBLIC_BASE_URL: z.string().default(''),

  /**
   * ===== 知识库 POC（2026-12-15；2026-12-17 上传目录并入知识库数据目录）=====
   *
   * 知识库数据根目录（相对 admin-backend 工作目录解析）。
   * 默认 `./.platform-data/knowledge` → 与知识库元数据同目录，即
   * `<admin-backend>/.platform-data/knowledge`；容器内即 `/app/.platform-data/knowledge`（已在挂载卷里）。
   * 每个知识库一个同名子目录，原始文件落在：`<根目录>/<知识库名称>/upload/<原始文件名>`。
   */
  KB_UPLOAD_ROOT: z.string().min(1).default('./.platform-data/knowledge'),
  /**
   * 外部检索/向量服务地址（Python 侧，负责 Milvus 读写 / embedding / 检索）。
   * 留空 = 用内置本地兜底引擎（BM25 + 本地哈希向量 + RRF），POC 演示不依赖外部服务。
   * 注意：留空时**必须整行删除**（空字符串会触发 min(1) 校验失败）。
   */
  VECTOR_SERVICE_URL: z.string().min(1).optional(),
  VECTOR_SERVICE_TIMEOUT_MS: z.coerce.number().int().min(100).default(15_000),
  /** 切片完成后推送向量入库（`POST /ingest`）的超时；CPU 侧批量 embedding 较慢，默认 120s */
  KB_INGEST_TIMEOUT_MS: z.coerce.number().int().min(100).default(120_000),
  /** 外部文档解析服务地址（PDF / 图片 OCR 等本地抽不出文本的格式） */
  KB_PARSE_SERVICE_URL: z.string().min(1).optional(),
  KB_PARSE_SERVICE_TIMEOUT_MS: z.coerce.number().int().min(100).default(60_000),
  /** LLM 标签生成（OpenAI 兼容 /chat/completions 完整地址）；留空 = 本地规则兜底 */
  KB_LLM_API_URL: z.string().min(1).optional(),
  KB_LLM_API_KEY: z.string().min(1).optional(),
  KB_LLM_MODEL: z.string().min(1).default('deepseek-chat'),
  KB_LLM_TIMEOUT_MS: z.coerce.number().int().min(100).default(30_000),
  /** 向量检索相似度阈值（摘要路径 / 切片路径分别配置） */
  KB_VECTOR_SUMMARY_THRESHOLD: z.coerce.number().min(0).max(1).default(0.15),
  KB_VECTOR_TEXT_THRESHOLD: z.coerce.number().min(0).max(1).default(0.1),
});

export interface AppConfig {
  port: number;
  platformDataDir: string;
  optAgentRoot: string;
  optAgentBackendUrl: string;
  runtimeTimeoutMs: number;
  mcpTimeoutMs: number;
  uploadMaxMb: number;
  /** 本体市场根目录（绝对路径）；未配置为 null = 导入功能不可用 */
  ontoMarketDir: string | null;
  logLevel: string;
  authSecret: string;
  authTokenTtlSeconds: number;
  /** 028：账号域存储驱动（`file` | `mysql`），缺省 `file` */
  storageDriver: 'file' | 'mysql';
  /** 028：MySQL 连接配置；仅 `storageDriver === 'mysql'` 时非空 */
  mysql: MysqlConfig | null;
  /** 028 阶段 2：注册链接默认有效期（秒）；0 = 长期有效 */
  registerLinkTtlSeconds: number;
  /** 028 阶段 2：注册链接对外基址；空串 = 相对路径 */
  registerLinkPublicBaseUrl: string;
  /** 知识库上传根目录（绝对路径） */
  kbUploadRoot: string;
  /** 外部检索/向量服务地址；`null` = 使用内置本地兜底引擎 */
  vectorServiceUrl: string | null;
  vectorServiceTimeoutMs: number;
  kbIngestTimeoutMs: number;
  /** 外部解析服务地址（PDF / 图片）；`null` = 该类文件标「待解析」 */
  kbParseServiceUrl: string | null;
  kbParseServiceTimeoutMs: number;
  /** LLM 标签生成配置；`apiUrl === null` 时走本地规则 */
  kbLlmApiUrl: string | null;
  kbLlmApiKey: string | null;
  kbLlmModel: string;
  kbLlmTimeoutMs: number;
  kbVectorSummaryThreshold: number;
  kbVectorTextThreshold: number;
}

/** 028：MySQL 连接配置（`STORAGE_DRIVER=mysql` 时由 `loadConfig` 装配） */
export interface MysqlConfig {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  poolSize: number;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export interface LoadConfigOptions {
  env?: Record<string, string | undefined>;
  cwd?: string;
}

export function loadConfig(options: LoadConfigOptions = {}): AppConfig {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();

  const parsed = envSchema.safeParse(env);
  if (!parsed.success) {
    const missing = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || '(根)'}: ${issue.message}`)
      .join('；');
    throw new ConfigError(
      `管理服务环境变量校验失败 → ${missing}。` +
        '必填：PLATFORM_DATA_DIR / OPT_AGENT_ROOT（见 docker-compose.yml 的 admin-backend 服务）。',
    );
  }

  const e = parsed.data;

  // 028：mysql 驱动的连接项必填（在 zod schema 之外做条件校验，给出可读报错）
  if (e.STORAGE_DRIVER === 'mysql') {
    const missingMysql = (
      [
        ['MYSQL_USER', e.MYSQL_USER],
        ['MYSQL_PASSWORD', e.MYSQL_PASSWORD],
        ['MYSQL_DATABASE', e.MYSQL_DATABASE],
      ] as const
    )
      .filter(([, value]) => value === undefined || value === '')
      .map(([name]) => name);
    if (missingMysql.length > 0) {
      throw new ConfigError(
        `STORAGE_DRIVER=mysql 时必填：${missingMysql.join(' / ')}（见 specs/028-account-mysql-binding/方案与契约.md §7）`,
      );
    }
  }

  const config: AppConfig = {
    port: e.PORT,
    platformDataDir: path.resolve(cwd, e.PLATFORM_DATA_DIR),
    optAgentRoot: path.resolve(cwd, e.OPT_AGENT_ROOT),
    optAgentBackendUrl: e.OPT_AGENT_BACKEND_URL.replace(/\/+$/, ''),
    runtimeTimeoutMs: e.RUNTIME_TIMEOUT_MS,
    mcpTimeoutMs: e.MCP_TIMEOUT_MS,
    uploadMaxMb: e.UPLOAD_MAX_MB,
    ontoMarketDir: e.ONTO_MARKET_DIR ? path.resolve(cwd, e.ONTO_MARKET_DIR) : null,
    logLevel: e.LOG_LEVEL,
    authSecret: e.AUTH_SECRET,
    authTokenTtlSeconds: e.AUTH_TOKEN_TTL_SECONDS,
    storageDriver: e.STORAGE_DRIVER,
    mysql:
      e.STORAGE_DRIVER === 'mysql' && e.MYSQL_USER && e.MYSQL_PASSWORD && e.MYSQL_DATABASE
        ? {
            host: e.MYSQL_HOST,
            port: e.MYSQL_PORT,
            user: e.MYSQL_USER,
            password: e.MYSQL_PASSWORD,
            database: e.MYSQL_DATABASE,
            poolSize: e.MYSQL_POOL_SIZE,
          }
        : null,
    registerLinkTtlSeconds: e.REGISTER_LINK_DEFAULT_TTL_SECONDS,
    registerLinkPublicBaseUrl: e.REGISTER_LINK_PUBLIC_BASE_URL,
    kbUploadRoot: path.resolve(cwd, e.KB_UPLOAD_ROOT),
    vectorServiceUrl: e.VECTOR_SERVICE_URL ?? null,
    vectorServiceTimeoutMs: e.VECTOR_SERVICE_TIMEOUT_MS,
    kbIngestTimeoutMs: e.KB_INGEST_TIMEOUT_MS,
    kbParseServiceUrl: e.KB_PARSE_SERVICE_URL ?? null,
    kbParseServiceTimeoutMs: e.KB_PARSE_SERVICE_TIMEOUT_MS,
    kbLlmApiUrl: e.KB_LLM_API_URL ?? null,
    kbLlmApiKey: e.KB_LLM_API_KEY ?? null,
    kbLlmModel: e.KB_LLM_MODEL,
    kbLlmTimeoutMs: e.KB_LLM_TIMEOUT_MS,
    kbVectorSummaryThreshold: e.KB_VECTOR_SUMMARY_THRESHOLD,
    kbVectorTextThreshold: e.KB_VECTOR_TEXT_THRESHOLD,
  };
  return Object.freeze(config);
}
