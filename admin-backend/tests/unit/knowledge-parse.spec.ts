import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extractText,
  fileKindOf,
  htmlToText,
  isLocalParseKind,
  KIND_LABEL,
  ParseRequiredError,
} from '../../src/domain/knowledge/parse.js';

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buf) {
    crc ^= byte;
    for (let i = 0; i < 8; i += 1) crc = (crc >>> 1) ^ ((crc & 1) === 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** 构造最小 stored ZIP（不依赖第三方写库，yauzl 可直接读取） */
function makeZip(files: Record<string, string>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    locals.push(local, nameBuf, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, nameBuf);

    offset += local.length + nameBuf.length + data.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

const localOptions = { parseServiceUrl: null, parseServiceTimeoutMs: 100 };
const serviceOptions = { parseServiceUrl: 'http://parse.test/', parseServiceTimeoutMs: 100 };

afterEach(() => vi.unstubAllGlobals());

describe('knowledge/parse —— 格式归类与 HTML', () => {
  it('扩展名归类大小写不敏感，未知返回 null', () => {
    expect(fileKindOf('MD')).toBe('text');
    expect(fileKindOf('DOCX')).toBe('docx');
    expect(fileKindOf('pdf')).toBe('pdf');
    expect(fileKindOf('png')).toBe('image');
    expect(fileKindOf('xls')).toBe('office_legacy');
    expect(fileKindOf('exe')).toBeNull();
    expect(isLocalParseKind('text')).toBe(true);
    expect(isLocalParseKind('html')).toBe(true);
    expect(isLocalParseKind('pdf')).toBe(false);
    expect(isLocalParseKind('office_legacy')).toBe(false);
    expect(KIND_LABEL.pdf).toBe('PDF');
  });

  it('HTML 去脚本/样式/注释、实体解码、块级换行与空白压缩', () => {
    const html = '<html><head><script>bad()</script><style>a{}</style><!-- c --></head>'
      + '<body><h1>标题</h1><p>第一&amp;行&nbsp;内容</p><br><div>第二行</div></body></html>';
    const text = htmlToText(html);
    expect(text).toContain('标题');
    expect(text).toContain('第一&行 内容');
    expect(text).toContain('第二行');
    expect(text).not.toContain('bad()');
    expect(text).not.toContain('a{}');
    expect(htmlToText('<p>&#x4E2D;&#25991;&#39;&quot;&lt;&gt;&apos;</p>')).toBe("中文'\"<>'");
    expect(htmlToText('<p>第一段</p><p>第二段<br>同段换行</p>')).toBe('第一段\n\n第二段\n同段换行');
  });
});

describe('knowledge/parse —— 本地格式抽取', () => {
  it('text 去 BOM；html 走 htmlToText', async () => {
    expect(await extractText(Buffer.from('\uFEFF纯文本'), 'a.txt', 'txt', 'text', localOptions)).toBe('纯文本');
    expect(await extractText(Buffer.from('<p>网页</p>'), 'a.html', 'html', 'html', localOptions)).toBe('网页');
  });

  it('docx：抽取段落、制表符与换行；缺 document.xml 抛错', async () => {
    const xml = '<w:document><w:body><w:p>第一段<w:tab/>制表</w:p><w:p>第二段<w:br/>换行</w:p></w:body></w:document>';
    const text = await extractText(makeZip({ 'word/document.xml': xml }), 'a.docx', 'docx', 'docx', localOptions);
    expect(text).toContain('第一段\t制表');
    expect(text).toContain('第二段\n换行');
    expect(text).toContain('第一段\t制表\n\n第二段');

    await expect(
      extractText(makeZip({ 'word/other.xml': 'x' }), 'bad.docx', 'docx', 'docx', localOptions),
    ).rejects.toThrow('docx 缺少 word/document.xml');
  });

  it('pptx：按 slide 编号排序并拼接', async () => {
    const zip = makeZip({
      'ppt/slides/slide2.xml': '<p:sp><a:p>第二页</a:p></p:sp>',
      'ppt/slides/slide1.xml': '<p:sp><a:p>第一页</a:p><a:br/><a:p>补充</a:p></p:sp>',
      'ppt/slides/slide10.xml': '',
      'ppt/slides/slide3.xml': '<a:p>第三页</a:p>',
    });
    const text = await extractText(zip, 'a.pptx', 'pptx', 'pptx', localOptions);
    expect(text.indexOf('第一页')).toBeLessThan(text.indexOf('第二页'));
    expect(text.indexOf('第二页')).toBeLessThan(text.indexOf('第三页'));
    expect(text).toContain('补充');
  });

  it('xlsx：sharedStrings / inlineStr / 数值单元格与多 sheet 排序', async () => {
    const shared = '<sst><si><t>共享甲</t></si><si><t><r><t>共享</t></r><r><t>乙</t></r></t></si></sst>';
    const sheet1 = '<worksheet><sheetData>'
      + '<row><c t="s"><v>0</v></c><c t="inlineStr"><is><t>内联</t></is></c></row>'
      + '<row><c><v>42</v></c></row>'
      + '</sheetData></worksheet>';
    const sheet2 = '<worksheet><sheetData><row><c t="s"><v>1</v></c></row></sheetData></worksheet>';
    const text = await extractText(makeZip({
      'xl/sharedStrings.xml': shared,
      'xl/worksheets/sheet2.xml': sheet2,
      'xl/worksheets/sheet1.xml': sheet1,
    }), 'a.xlsx', 'xlsx', 'xlsx', localOptions);
    expect(text).toContain('共享甲\t内联');
    expect(text).toContain('42');
    expect(text).toContain('共享甲\t内联\n\n42');
    expect(text.indexOf('共享甲')).toBeLessThan(text.indexOf('共享乙'));
  });

  it('损坏压缩包给出可读错误', async () => {
    await expect(extractText(Buffer.from('not a zip'), 'bad.docx', 'docx', 'docx', localOptions)).rejects.toThrow('压缩包无法打开');
  });
});

describe('knowledge/parse —— 外部解析服务', () => {
  it('未配置服务时抛 ParseRequiredError 并带格式提示', async () => {
    await expect(extractText(Buffer.from('x'), 'a.pdf', 'pdf', 'pdf', localOptions)).rejects.toBeInstanceOf(ParseRequiredError);
    await expect(
      extractText(Buffer.from('x'), 'a.pdf', 'pdf', 'pdf', { ...localOptions, parseServiceUrl: '' }),
    ).rejects.toThrow('KB_PARSE_SERVICE_URL');
  });

  it('POST /parse 携带 base64，成功返回 text', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ text: '外部解析正文' }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const text = await extractText(Buffer.from('abc'), 'a.pdf', 'pdf', 'pdf', serviceOptions);
    expect(text).toBe('外部解析正文');
    expect(fetchMock).toHaveBeenCalledWith('http://parse.test/parse', expect.objectContaining({ method: 'POST' }));
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({ file_name: 'a.pdf', ext: 'pdf', content_base64: Buffer.from('abc').toString('base64') });
  });

  it('非 2xx / 缺 text / 网络错误均抛出，不静默返回空', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    await expect(extractText(Buffer.from('x'), 'a.pdf', 'pdf', 'pdf', serviceOptions)).rejects.toThrow('HTTP 500');

    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
    await expect(extractText(Buffer.from('x'), 'a.pdf', 'pdf', 'pdf', serviceOptions)).rejects.toThrow('缺少 text');

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('连接失败'); }));
    await expect(extractText(Buffer.from('x'), 'a.pdf', 'pdf', 'pdf', serviceOptions)).rejects.toThrow('连接失败');
  });
});
