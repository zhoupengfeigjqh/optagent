/**
 * 聊天区的 Esc 中断瀑布（2026-12-01，从 ChatPanel.vue 抽出）。
 *
 * Esc = 点「终止」。按下一律走同一条**优先级瀑布**，顺序错了就是灾难
 * （该关的弹窗没关、反而把正在输出的回答掐了）：
 *
 * 1. 打开的原生 `<dialog>` → 让路。弹窗的 Esc 语义是"关掉它"
 *    （`BaseDialog` 系全部基于原生 dialog），此时中断本轮属于误伤；
 * 2. `@引用`面板 / 技能面板 / 会话内搜索 → 它们各自已有 Esc 处理，这里不重复消费；
 * 3. 本轮正在流式 → 中断（复用「终止」按钮同一条链路）；
 * 4. 其余 → 不拦。
 *
 * 监听挂在 `window` 而非输入框上：用户此刻可能正把焦点放在消息列表或右侧预览区，
 * 要求"必须先点回输入框才能停"没有道理（键盘可达性，宪章原则四）。
 */
import { onBeforeUnmount, onMounted } from 'vue'

export interface ChatEscapeDeps {
  /** `@引用` 面板是否打开 */
  mentionOpen: () => boolean
  /** `/技能` 面板是否打开 */
  skillOpen: () => boolean
  /** 会话内搜索是否打开 */
  searchOpen: () => boolean
  /** 本轮是否正在流式 */
  sending: () => boolean
  /** 中断本轮 */
  onStop: () => void
}

export function useChatEscape(deps: ChatEscapeDeps): void {  function onEscapeKey(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    if (document.querySelector('dialog[open]')) return
    if (deps.mentionOpen() || deps.skillOpen() || deps.searchOpen()) return
    if (!deps.sending()) return
    event.preventDefault()
    deps.onStop()
  }

  onMounted(() => {
    window.addEventListener('keydown', onEscapeKey)
  })
  onBeforeUnmount(() => {
    window.removeEventListener('keydown', onEscapeKey)
  })
}