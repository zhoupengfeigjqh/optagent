<script setup lang="ts">
/**
 * 普通用户注册/登录页。
 *
 * 专属注册链接落在 `/register?link=<token>`。注册成功后自动获得链接对应数字人的权限，
 * 随后切到登录页签；登录成功直接进入现有对话工作台。
 */
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { EyeInvisibleOutlined, EyeOutlined } from '@ant-design/icons-vue'
import type { RegisterResult } from '@/api/auth'
import LoginForm from '@/components/auth/LoginForm.vue'
import { getAuthStore } from '@/composables/useAuth'
import { toErrorInfo, toUserMessage } from '@/utils/error-message'

const route = useRoute()
const router = useRouter()
const auth = getAuthStore()

const link = computed(() => (typeof route.query.link === 'string' ? route.query.link : ''))

/** 页面阶段：校验链接 → 无效（只有警告）/ 可用（表单） */
const phase = ref<'loading' | 'invalid' | 'ready'>('loading')
const agent = ref<{ code: string; name: string } | null>(null)
const lookupMessage = ref('')

const mode = ref<'register' | 'login'>('register')

const rPhone = ref('')
const rName = ref('')
const rPwd = ref('')
const rPhoneErr = ref('')
const rNameErr = ref('')
const rPwdErr = ref('')

const rShowPwd = ref(false)

/** 登录页签的预填标识（注册成功后填入刚注册的手机号） */
const loginAccount = ref('')

const existAlert = ref(false)
const okMessage = ref('')
const formMessage = ref('')
const submitting = ref(false)

const avatarChar = computed(() => (agent.value?.name ?? '数').slice(0, 1))

watch(
  link,
  async (token) => {
    phase.value = 'loading'
    agent.value = null
    if (!token) {
      lookupMessage.value = '请通过数字人的「专属注册链接」进入本页（链接缺少 token）。'
      phase.value = 'invalid'
      return
    }
    try {
      const result = await auth.lookupRegisterLink(token)
      agent.value = result.agent
      phase.value = 'ready'
    } catch (err) {
      lookupMessage.value = toUserMessage(toErrorInfo(err))
      phase.value = 'invalid'
    }
  },
  { immediate: true },
)

function switchMode(next: 'register' | 'login'): void {
  mode.value = next
  existAlert.value = false
  formMessage.value = ''
  if (next === 'login' && loginAccount.value === '' && /^1\d{10}$/.test(rPhone.value.trim())) {
    loginAccount.value = rPhone.value.trim()
  }
}

function validateRegister(): boolean {
  rPhoneErr.value = ''
  rNameErr.value = ''
  rPwdErr.value = ''
  let ok = true
  const phone = rPhone.value.trim()
  if (phone === '') {
    rPhoneErr.value = '请输入手机号'
    ok = false
  } else if (!/^1\d{10}$/.test(phone)) {
    // 与后端 `normalizePhone` / 管理台「新建用户」同一规则（2026-11-27 统一）：
    // 只校验"1 开头 11 位"，不再额外收窄号段，否则管理员建的号在前台认不出来
    rPhoneErr.value = '手机号格式不正确，需为 1 开头的 11 位数字'
    ok = false
  }
  const name = rName.value.trim()
  if (name === '') {
    rNameErr.value = '请输入用户名'
    ok = false
  } else if (name.length < 2) {
    rNameErr.value = '用户名至少 2 个字符'
    ok = false
  }
  if (rPwd.value === '') {
    rPwdErr.value = '请输入密码'
    ok = false
  } else if (rPwd.value.length < 6 || rPwd.value.length > 128) {
    // 与后端 `PASSWORD_MIN/MAX_LENGTH`、管理台建号/重置同一区间（2026-11-27 统一）
    rPwdErr.value = '密码长度须为 6~128 个字符'
    ok = false
  }
  return ok
}

async function submitRegister(): Promise<void> {
  okMessage.value = ''
  formMessage.value = ''
  existAlert.value = false
  if (!validateRegister()) return
  submitting.value = true
  try {
    const created: RegisterResult = await auth.register({
      link_token: link.value,
      phone: rPhone.value.trim(),
      display_name: rName.value.trim(),
      password: rPwd.value,
    })
    okMessage.value = `注册成功！已自动获得「${created.granted_agent.name}」的使用权限，请登录。`
    rPwd.value = ''
    loginAccount.value = created.phone
    mode.value = 'login'
  } catch (err) {
    const info = toErrorInfo(err)
    if (info.code === 'ADM_PHONE_TAKEN') existAlert.value = true
    else formMessage.value = toUserMessage(info)
  } finally {
    submitting.value = false
  }
}

function gotoLogin(): void {
  existAlert.value = false
  mode.value = 'login'
  loginAccount.value = rPhone.value.trim()
}

function changePhone(): void {
  existAlert.value = false
  rPhone.value = ''
}

/** 登录成功：回工作台（`LoginForm` 内已写入登录态，此处只管去向） */
function goWorkbench(): void {
  void router.replace('/')
}
</script>

<template>
  <main class="flex min-h-screen items-center justify-center bg-[var(--color-bg-page)] p-4">
    <section
      class="w-full max-w-md rounded-xl bg-[var(--color-surface)] p-8 shadow-[var(--shadow-2)] ring-1 ring-[var(--color-border)]"
      aria-label="普通用户注册或登录"
    >
      <p v-if="phase === 'loading'" class="text-center text-sm text-[var(--color-text-muted)]" role="status">
        正在校验注册链接…
      </p>

      <!-- 链接失效只挡"注册"，不挡"登录"：token 是注册授权凭据，与登录无关 -->
      <template v-else-if="phase === 'invalid'">
        <div
          class="rounded-md bg-[var(--color-status-error-bg)] px-3 py-2 text-sm text-[var(--color-status-error)] ring-1 ring-[var(--color-status-error-border)]"
          role="alert"
        >
          {{ lookupMessage }}
        </div>
        <p class="mb-4 mt-4 text-sm text-[var(--color-text-secondary)]">
          注册链接不可用不影响登录：已注册的账号仍可从这里进入工作台。
        </p>
        <LoginForm @success="goWorkbench" />
      </template>

      <template v-else>
        <div class="mb-6 flex items-center gap-3 border-b border-[var(--color-border)] pb-5">
          <div
            class="flex h-10 w-10 flex-none items-center justify-center rounded-full bg-[var(--color-primary)] text-sm font-semibold text-[var(--color-text-inverse)]"
            aria-hidden="true"
          >
            {{ avatarChar }}
          </div>
          <div>
            <p class="text-base font-semibold text-[var(--color-text)]">{{ agent?.name }}</p>
            <p class="text-xs text-[var(--color-text-muted)]">专属注册链接 · {{ agent?.code }}</p>
          </div>
        </div>

        <div
          class="mb-5 flex gap-1 rounded-lg bg-[var(--color-bg-muted)] p-1"
          role="tablist"
          aria-label="注册或登录"
        >
          <button
            type="button"
            role="tab"
            :aria-selected="mode === 'register'"
            class="flex-1 rounded-md py-2 text-sm text-[var(--color-text-secondary)]"
            :class="
              mode === 'register'
                ? 'bg-[var(--color-surface)] font-semibold text-[var(--color-primary)] shadow-[var(--shadow-1)]'
                : ''
            "
            @click="switchMode('register')"
          >
            注册
          </button>
          <button
            type="button"
            role="tab"
            :aria-selected="mode === 'login'"
            class="flex-1 rounded-md py-2 text-sm text-[var(--color-text-secondary)]"
            :class="
              mode === 'login'
                ? 'bg-[var(--color-surface)] font-semibold text-[var(--color-primary)] shadow-[var(--shadow-1)]'
                : ''
            "
            @click="switchMode('login')"
          >
            登录
          </button>
        </div>

        <div
          v-if="existAlert"
          class="mb-4 rounded-md bg-[var(--color-status-error-bg)] px-3 py-2 text-sm text-[var(--color-status-error)] ring-1 ring-[var(--color-status-error-border)]"
          role="alert"
        >
          <span>该手机号已注册，无需重复注册。设置过密码可直接登录。</span>
          <span class="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              class="rounded-md bg-[var(--color-primary)] px-3 py-1.5 text-xs text-[var(--color-text-inverse)] hover:bg-[var(--color-primary-hover)]"
              @click="gotoLogin"
            >
              直接登录
            </button>
            <button
              type="button"
              class="rounded-md border border-[var(--color-border-strong)] px-3 py-1.5 text-xs text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-subtle)]"
              @click="changePhone"
            >
              换个手机号
            </button>
          </span>
        </div>
        <div
          v-if="okMessage"
          class="mb-4 rounded-md bg-[var(--color-status-success-bg)] px-3 py-2 text-sm text-[var(--color-status-success)] ring-1 ring-[var(--color-status-success-border)]"
          role="status"
        >
          {{ okMessage }}
        </div>
        <div
          v-if="formMessage"
          class="mb-4 rounded-md bg-[var(--color-status-error-bg)] px-3 py-2 text-sm text-[var(--color-status-error)] ring-1 ring-[var(--color-status-error-border)]"
          role="alert"
        >
          {{ formMessage }}
        </div>

        <form v-if="mode === 'register'" novalidate @submit.prevent="submitRegister">
          <label class="mb-4 block">
            <span class="mb-1 block text-sm text-[var(--color-text-secondary)]">手机号</span>
            <input
              id="register-phone"
              v-model="rPhone"
              class="w-full rounded-md border px-3 py-2 focus:outline-none focus:ring-2 focus:ring-[var(--color-focus-ring-soft)]"
              :class="
                rPhoneErr !== ''
                  ? 'border-[var(--color-status-error)] bg-[var(--color-status-error-bg)]'
                  : 'border-[var(--color-border-strong)] focus:border-[var(--color-primary)]'
              "
              type="tel"
              inputmode="numeric"
              maxlength="11"
              autocomplete="tel"
              placeholder="请输入 11 位手机号"
            />
            <span class="mt-1 block text-xs text-[var(--color-status-error)]" aria-live="polite">
              {{ rPhoneErr }}
            </span>
          </label>
          <label class="mb-4 block">
            <span class="mb-1 block text-sm text-[var(--color-text-secondary)]">用户名</span>
            <input
              id="register-name"
              v-model="rName"
              class="w-full rounded-md border px-3 py-2 focus:outline-none focus:ring-2 focus:ring-[var(--color-focus-ring-soft)]"
              :class="
                rNameErr !== ''
                  ? 'border-[var(--color-status-error)] bg-[var(--color-status-error-bg)]'
                  : 'border-[var(--color-border-strong)] focus:border-[var(--color-primary)]'
              "
              type="text"
              maxlength="20"
              autocomplete="nickname"
              placeholder="请输入用户名，2-20 个字符"
            />
            <span class="mt-1 block text-xs text-[var(--color-status-error)]" aria-live="polite">
              {{ rNameErr }}
            </span>
          </label>
          <label class="mb-4 block">
            <span class="mb-1 block text-sm text-[var(--color-text-secondary)]">密码</span>
            <span class="relative block">
              <input
                id="register-password"
                v-model="rPwd"
                class="w-full rounded-md border px-3 py-2 pr-11 focus:outline-none focus:ring-2 focus:ring-[var(--color-focus-ring-soft)]"
                :class="
                  rPwdErr !== ''
                    ? 'border-[var(--color-status-error)] bg-[var(--color-status-error-bg)]'
                    : 'border-[var(--color-border-strong)] focus:border-[var(--color-primary)]'
                "
                :type="rShowPwd ? 'text' : 'password'"
                maxlength="128"
                autocomplete="new-password"
                placeholder="请输入 6-128 位密码"
              />
              <button
                type="button"
                class="register-view__eye absolute right-1 top-1/2 flex h-8 w-9 -translate-y-1/2 items-center justify-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-bg-muted)] hover:text-[var(--color-text-secondary)]"
                :aria-label="rShowPwd ? '隐藏密码' : '显示密码'"
                :title="rShowPwd ? '隐藏密码' : '显示密码'"
                @click="rShowPwd = !rShowPwd"
              >
                <EyeInvisibleOutlined v-if="rShowPwd" />
                <EyeOutlined v-else />
              </button>
            </span>
            <span class="mt-1 block text-xs text-[var(--color-status-error)]" aria-live="polite">
              {{ rPwdErr }}
            </span>
          </label>
          <button
            type="submit"
            class="w-full rounded-md bg-[var(--color-primary)] px-4 py-2 text-[var(--color-text-inverse)] hover:bg-[var(--color-primary-hover)] disabled:opacity-60"
            :disabled="submitting"
          >
            {{ submitting ? '注册中…' : '注册' }}
          </button>
        </form>

        <!-- 登录表单与 `/login` 共用同一实现（账号或手机号，见 components/auth/LoginForm.vue） -->
        <LoginForm v-else :default-account="loginAccount" @success="goWorkbench" />

        <div
          class="mt-5 border-t border-dashed border-[var(--color-border)] pt-4 text-xs leading-relaxed text-[var(--color-text-muted)]"
        >
          通过本链接注册成功后，自动获得该数字人权限，无需后台审批；登录后直接进入对话窗口。
        </div>
      </template>
    </section>
  </main>
</template>
