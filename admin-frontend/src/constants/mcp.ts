
/** 用途描述的输入提示（弹窗新建与详情页表单共用，避免文案漂移） */
export const MCP_DESCRIPTION_PLACEHOLDER = '展示在卡片上的用途说明'

/** 中文名输入提示（037：展示在 Agent 能力全景弹窗标题；留空回退服务名称） */
export const MCP_DISPLAY_NAME_PLACEHOLDER = '如：排产决策助手'
export const MCP_DISPLAY_NAME_HINT = '展示在 Agent 能力全景弹窗标题的中文名；留空时显示服务名称'

export const MCP_NAME_HINT =
  '字母、数字、单个下划线或连字符，且不得出现连续两个下划线'
export const MCP_URL_HINT = 'http(s):// 开头的可达地址，如 http://192.168.1.2:8000/mcp'

export const MCP_HEADERS_HINT =
  '请求头为「头名 → 值」的 JSON 对象，例如 {"X-MCP-Token":"…"}；值为单行字符串'
export const MCP_HEADERS_PLACEHOLDER = '{"X-MCP-Token":"你的访问令牌"}'
