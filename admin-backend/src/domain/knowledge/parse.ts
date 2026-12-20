/**
 * 上传文件 → 纯文本（`FR-D1` 多格式导入）。
 *
 * 本地可解析：txt / md / csv / json / html + docx / xlsx / pptx（解 ZIP 取 XML 文本）。
 * PDF、图片（OCR）、旧版 doc/xls/ppt 需要外部解析服务（`KB_PARSE_SERVICE_URL`）；
 * 未配置时抛 `ParseRequiredError`，任务侧把文件标为「待解析」而不拖垮其它文件。
 */
import { Readable } from 'node:stream';
import yauzl from 'yauzl';
import type { KbFileKind } from './types.js';

/** 需要外部解析服务、当前未配置 → 文件标「待解析」 */
export class ParseRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ParseRequiredError';
  }
}

const EXT_KIND: Readonly<Record<string, KbFileKind>> = {
  txt: 'text',
  md: 'text',
  markdown: 'text',
  csv: 'text',
  tsv: 'text',
  json: 'text',
  log: 'text',
  html: 'html',
  htm: 'html',
  docx: 'docx',
  xlsx: 'xlsx',
  pptx: 'pptx',
  pdf: 'pdf',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  bmp: 'image',
  webp: 'image',
  tif: 'image',
  tiff: 'image',
  doc: 'office_legacy',
  xls: 'office_legacy',
  ppt: 'office_legacy',
};

/** 扩展名 → 格式归类；`null` = 不在 POC 支持范围 */
export function fileKindOf(ext: string): KbFileKind | null {
  return EXT_KIND[ext.toLowerCase()] ?? null;
}

/** 本地能直接抽出文本的格式 */
export function isLocalParseKind(kind: KbFileKind): boolean {
  return kind === 'text' || kind === 'html' || kind === 'docx' || kind === 'xlsx' || kind === 'pptx';
}

export const KIND_LABEL: Readonly<Record<KbFileKind, string>> = {
  text: '文本',
  html: 'HTML',
  docx: 'Word',
  xlsx: 'Excel',
  pptx: 'PPT',
  pdf: 'PDF',
  image: '图片',
  office_legacy: '旧版 Office',
};

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_m, dec: string) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<\/(p|div|li|tr|h[1-6]|section|article)>/gi, '\n\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[ \t\u00a0]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
}

/* ---------- ZIP（docx / xlsx / pptx 都是 ZIP 容器） ---------- */

function openZip(buffer: Buffer): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, strictFileNames: false }, (err, zip) => {
      if (err || !zip) {
        reject(new Error(`压缩包无法打开：${err ? err.message : '未知原因'}`));
        return;
      }
      resolve(zip);
    });
  });
}

function readZipEntries(
  zip: yauzl.ZipFile,
  wanted: (fileName: string) => boolean,
): Promise<Map<string, string>> {
  return new Promise((resolve, reject) => {
    const out = new Map<string, string>();
    let settled = false;
    const fail = (err: unknown): void => {
      if (settled) return;
      settled = true;
      try {
        zip.close();
      } catch {
        /* 关闭失败不影响报错语义 */
      }
      reject(err instanceof Error ? err : new Error(String(err)));
    };
    zip.on('error', fail);
    zip.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(out);
    });
    zip.on('entry', (entry: yauzl.Entry) => {
      if (entry.fileName.endsWith('/') || !wanted(entry.fileName)) {
        zip.readEntry();
        return;
      }
      zip.openReadStream(entry, (err, stream: Readable) => {
        if (err) {
          fail(new Error(`条目 ${entry.fileName} 读取失败：${err.message}`));
          return;
        }
        const chunks: Buffer[] = [];
        stream.on('data', (chunk: Buffer) => chunks.push(chunk));
        stream.on('error', (readErr: Error) => fail(readErr));
        stream.on('end', () => {
          out.set(entry.fileName, Buffer.concat(chunks).toString('utf8'));
          zip.readEntry();
        });
      });
    });
    zip.readEntry();
  });
}

async function parseDocx(buffer: Buffer): Promise<string> {
  const files = await readZipEntries(await openZip(buffer), (name) => name === 'word/document.xml');
  const xml = files.get('word/document.xml');
  if (xml === undefined) throw new Error('docx 缺少 word/document.xml（文件可能损坏）');
  const text = xml
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>|<w:cr\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(text);
}

async function parsePptx(buffer: Buffer): Promise<string> {
  const zip = await openZip(buffer);
  const files = await readZipEntries(zip, (name) => /^ppt\/slides\/slide\d+\.xml$/.test(name));
  const names = [...files.keys()].sort((a, b) => {
    const na = Number(a.match(/slide(\d+)\.xml$/)?.[1] ?? 0);
    const nb = Number(b.match(/slide(\d+)\.xml$/)?.[1] ?? 0);
    return na - nb;
  });
  const slides = names.map((name) => {
    const xml = files.get(name) ?? '';
    const text = xml
      .replace(/<\/a:p>/g, '\n\n')
      .replace(/<a:br\/>/g, '\n')
      .replace(/<[^>]+>/g, '');
    return decodeEntities(text).trim();
  });
  return slides.filter((s) => s !== '').join('\n\n');
}

async function parseXlsx(buffer: Buffer): Promise<string> {
  const zip = await openZip(buffer);
  const files = await readZipEntries(
    zip,
    (name) => name === 'xl/sharedStrings.xml' || /^xl\/worksheets\/sheet\d+\.xml$/.test(name),
  );

  const shared: string[] = [];
  const sharedXml = files.get('xl/sharedStrings.xml');
  if (sharedXml !== undefined) {
    for (const match of sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      const inner = match[1] ?? '';
      const pieces = [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1] ?? '');
      shared.push(decodeEntities(pieces.join('')));
    }
  }

  const sheetNames = [...files.keys()]
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort((a, b) => {
      const na = Number(a.match(/sheet(\d+)\.xml$/)?.[1] ?? 0);
      const nb = Number(b.match(/sheet(\d+)\.xml$/)?.[1] ?? 0);
      return na - nb;
    });

  const lines: string[] = [];
  for (const name of sheetNames) {
    const xml = files.get(name) ?? '';
    for (const rowMatch of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
      const row = rowMatch[1] ?? '';
      const cells: string[] = [];
      for (const cellMatch of row.matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attrs = cellMatch[1] ?? '';
        const body = cellMatch[2] ?? '';
        const type = attrs.match(/\bt="([^"]*)"/)?.[1] ?? '';
        if (type === 's') {
          const idx = Number(body.match(/<v>(\d+)<\/v>/)?.[1] ?? '-1');
          cells.push(shared[idx] ?? '');
        } else if (type === 'inlineStr') {
          const pieces = [...body.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1] ?? '');
          cells.push(decodeEntities(pieces.join('')));
        } else {
          cells.push(decodeEntities(body.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? ''));
        }
      }
      const line = cells.join('\t').trim();
      if (line !== '') lines.push(line);
    }
  }
  return lines.join('\n\n');
}

/* ---------- 外部解析服务 ---------- */

interface ParseServiceResponse {
  text?: unknown;
}

async function parseViaService(
  buffer: Buffer,
  fileName: string,
  ext: string,
  serviceUrl: string,
  timeoutMs: number,
): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${serviceUrl.replace(/\/+$/, '')}/parse`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        file_name: fileName,
        ext,
        content_base64: buffer.toString('base64'),
      }),
    });
    if (!response.ok) {
      throw new Error(`解析服务返回 HTTP ${response.status}`);
    }
    const payload = (await response.json()) as ParseServiceResponse;
    if (typeof payload.text !== 'string') {
      throw new Error('解析服务响应缺少 text 字段');
    }
    return payload.text;
  } finally {
    clearTimeout(timer);
  }
}

export interface ExtractTextOptions {
  parseServiceUrl: string | null;
  parseServiceTimeoutMs: number;
}

/** 抽文本：本地格式直接解析；其它格式需要外部解析服务 */
export async function extractText(
  buffer: Buffer,
  fileName: string,
  ext: string,
  kind: KbFileKind,
  options: ExtractTextOptions,
): Promise<string> {
  if (isLocalParseKind(kind)) {
    switch (kind) {
      case 'text':
        return buffer.toString('utf8').replace(/^\uFEFF/, '');
      case 'html':
        return htmlToText(buffer.toString('utf8'));
      case 'docx':
        return parseDocx(buffer);
      case 'xlsx':
        return parseXlsx(buffer);
      case 'pptx':
        return parsePptx(buffer);
      default:
        break;
    }
  }

  if (options.parseServiceUrl === null || options.parseServiceUrl === '') {
    throw new ParseRequiredError(
      `「${KIND_LABEL[kind]}」格式需外部解析服务：请配置 KB_PARSE_SERVICE_URL 后重试（当前未配置）`,
    );
  }
  return parseViaService(buffer, fileName, ext, options.parseServiceUrl, options.parseServiceTimeoutMs);
}
