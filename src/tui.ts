import { Plugin } from "@opencode/plugin/tui"
import { AutoTitleRpc } from "./rpc.ts"

type TitleMode = "local" | "custom"
type ReasoningEffort = "off" | "low" | "medium" | "high"

interface CustomConfig {
  url: string
  apiKey: string
  model: string
  reasoningEffort: ReasoningEffort
}

interface Options {
  mode: TitleMode
  enabled: boolean
  includeChildren: boolean
  autoUpdate: boolean
  custom: CustomConfig
}

interface ConfigResponse {
  options: Options
  saved: boolean
}

interface SessionRow {
  id: string
  title: string
  status: "auto" | "manual" | "untracked" | "untitled"
}

interface PreviewResult {
  mode: TitleMode
  action: "title" | "error"
  before: string
  title: string
  icon: string
  subject: string
  goal: string
  error: string
  model: string
  latencyMs: number
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function statusLabel(status: SessionRow["status"]): string {
  if (status === "auto") return "自动"
  if (status === "manual") return "手动保护"
  if (status === "untitled") return "未命名"
  return "旧格式/未纳入"
}

export default Plugin.define({
  id: "opencode-auto-title.tui",
  setup(context) {
    const rpc = context.client.rpc(AutoTitleRpc)
    const scoped = () => (context.location ? { location: context.location } : undefined)

    const toastError = (title: string, error: unknown) => {
      context.ui.toast.show({ title, message: message(error), variant: "error", duration: 6000 })
    }

    const readConfig = async (): Promise<ConfigResponse> => {
      return (await rpc.getConfig({}, scoped())) as ConfigResponse
    }

    const saveOptions = async (next: Options): Promise<Options> => {
      const res = (await rpc.updateConfig({ options: next }, scoped())) as { options: Options }
      return res.options
    }

    const showSessions = async () => {
      try {
        const res = (await rpc.listSessions({ limit: 8 }, scoped())) as { sessions: SessionRow[] }
        const lines = res.sessions.map(
          (session, index) => `${index + 1}. ${session.title || "未命名会话"}  [${statusLabel(session.status)}]`,
        )
        await context.ui.dialog.alert({
          title: "最近会话状态",
          message: lines.length > 0 ? lines.join("\n") : "当前工作区暂无会话。",
        })
      } catch (error) {
        toastError("读取会话失败", error)
      }
    }

    const renameSession = async () => {
      try {
        const res = (await rpc.listSessions({ limit: 10 }, scoped())) as { sessions: SessionRow[] }
        if (!res.sessions.length) {
          await context.ui.dialog.alert({ title: "重新命名会话", message: "当前工作区没有会话。" })
          return
        }
        const sessionID = await context.ui.dialog.select<string>({
          title: "重新命名某个会话（使用已保存的命名方式）",
          options: res.sessions.map((session) => ({
            title: session.title || "未命名会话",
            value: session.id,
            description: statusLabel(session.status),
          })),
        })
        if (!sessionID) return
        const out = (await rpc.normalizeSession({ sessionID }, scoped())) as {
          action: "title" | "keep" | "error"
          title: string
          error: string
        }
        if (out.action === "error") {
          await context.ui.dialog.alert({ title: "命名失败", message: out.error || "未能更新标题" })
          return
        }
        context.ui.toast.show({
          title: out.action === "keep" ? "标题保持不变" : "标题已更新",
          message: out.title,
          variant: "success",
        })
      } catch (error) {
        toastError("重新命名失败", error)
      }
    }

    const showPreview = async (current: Options) => {
      const text = await context.ui.dialog.prompt({
        title: "预览效果",
        description:
          current.mode === "custom"
            ? `使用已保存的自定义模型 ${current.custom.model || "（未配置）"}；会发起 1 次请求，不写入会话。`
            : "本地规范化：不调用模型、不产生费用。",
        placeholder: "登录接口 500｜鉴权中间件排查",
      })
      if (text === undefined || !text.trim()) return
      try {
        const preview = (await rpc.previewTitle({ text: text.trim() }, scoped())) as PreviewResult
        if (preview.action === "error" || !preview.title) {
          await context.ui.dialog.alert({
            title: "预览失败",
            message: preview.error || "未能生成标题",
          })
          return
        }
        const source =
          preview.mode === "custom"
            ? `自定义模型 ${preview.model || "—"} · ${preview.latencyMs} ms`
            : "本地规则 · 0 次模型调用"
        await context.ui.dialog.alert({
          title: "预览结果",
          message: [
            `来源：${source}`,
            "",
            `变化前：${preview.before}`,
            `变化后：${preview.title}`,
            "",
            `图标：${preview.icon || "—"}`,
            `对象：${preview.subject || "—"}`,
            `目标：${preview.goal || "—"}`,
          ].join("\n"),
        })
      } catch (error) {
        toastError("预览失败", error)
      }
    }

    const configureMode = async (current: Options) => {
      const mode = await context.ui.dialog.select<TitleMode>({
        title: "命名方式",
        current: current.mode,
        options: [
          {
            title: "本地 · 原生零额外调用",
            value: "local",
            description: "复用 OpenCode 原生 title 调用并替换为更短格式提示，不新增模型请求",
          },
          {
            title: "自定义大模型（OpenAI 兼容）",
            value: "custom",
            description: "可配置模型 URL、API Key、模型 ID、思考强度，不依赖 OpenCode 模型配置",
          },
        ],
      })
      if (!mode) return

      if (mode === "local") {
        try {
          await saveOptions({ ...current, mode: "local" })
          context.ui.toast.show({ title: "已切换到本地模式", message: "复用 OpenCode 原生标题调用。", variant: "success" })
        } catch (error) {
          toastError("保存失败", error)
        }
        return
      }

      const url = await context.ui.dialog.prompt({
        title: "模型 URL",
        description: "OpenAI 兼容的 /chat/completions 完整地址或 Base URL，例如 https://api.openai.com/v1",
        placeholder: "https://api.openai.com/v1",
        value: current.custom.url,
      })
      if (url === undefined) return
      if (!url.trim()) {
        context.ui.toast.show({ title: "缺少模型 URL", message: "自定义模式需要填写模型 URL。", variant: "warning" })
        return
      }

      const apiKey = await context.ui.dialog.prompt({
        title: "API Key（可选）",
        description: current.custom.apiKey
          ? "已有保存的 Key。留空保持不变；输入新值则覆盖。"
          : "以 Authorization: Bearer 发送；本地服务可留空。",
        placeholder: current.custom.apiKey ? "留空保留当前 Key" : "sk-…（可留空）",
      })
      if (apiKey === undefined) return

      const model = await context.ui.dialog.prompt({
        title: "模型 ID",
        description: "请求体里的 model 字段，可填写该服务支持的任意模型。",
        placeholder: "gpt-5.4 / deepseek-chat / …",
        value: current.custom.model,
      })
      if (model === undefined) return
      if (!model.trim()) {
        context.ui.toast.show({ title: "缺少模型 ID", message: "自定义模式需要填写模型 ID。", variant: "warning" })
        return
      }

      const effort = await context.ui.dialog.select<ReasoningEffort>({
        title: "思考强度",
        current: current.custom.reasoningEffort,
        options: [
          { title: "关闭（默认）", value: "off", description: "不发送 reasoning_effort" },
          { title: "低 (low)", value: "low" },
          { title: "中 (medium)", value: "medium" },
          { title: "高 (high)", value: "high" },
        ],
      })
      if (!effort) return

      const next: Options = {
        ...current,
        mode: "custom",
        custom: {
          url: url.trim(),
          apiKey: apiKey.trim() ? apiKey.trim() : current.custom.apiKey,
          model: model.trim(),
          reasoningEffort: effort,
        },
      }
      try {
        const saved = await saveOptions(next)
        context.ui.toast.show({
          title: "已切换到自定义模型",
          message: `${saved.custom.model} · 思考强度 ${saved.custom.reasoningEffort}`,
          variant: "success",
        })
      } catch (error) {
        toastError("保存失败", error)
      }
    }

    const showMenu = async () => {
      let config: ConfigResponse
      try {
        config = await readConfig()
      } catch (error) {
        toastError("读取自动标题设置失败", error)
        return
      }

      const modeLabel =
        config.options.mode === "custom"
          ? `自定义模型 · ${config.options.custom.model || "未配置"}`
          : "本地 · 原生零额外调用"
      const choice = await context.ui.dialog.select<string>({
        title: "自动标题",
        current: "menu",
        options: [
          {
            title: `命名方式：${modeLabel}`,
            value: "mode",
            description: "切换本地原生模式或自定义大模型（URL / API Key / 模型 ID / 思考强度）",
          },
          {
            title: `启用自动命名：${config.options.enabled ? "开" : "关"}`,
            value: "enabled",
            description: "切换后立即保存",
          },
          {
            title: `子会话自动命名：${config.options.includeChildren ? "开" : "关"}`,
            value: "children",
            description: "自动模式使用首条消息生成子会话标题",
          },
          {
            title: `任务结束自动更新（自定义模式）：${config.options.autoUpdate ? "开" : "关"}`,
            value: "autoupdate",
            description: "自定义模式下每个任务结束用模型判断是否更新标题；本地模式不生效",
          },
          {
            title: "预览效果",
            value: "preview",
            description:
              config.options.mode === "custom" ? "调用自定义模型生成一次预览（1 次请求）" : "本地规范化，零模型调用",
          },
          {
            title: "重新命名某个会话…",
            value: "rename",
            description: "按当前已保存模式更新指定会话的标题",
          },
          {
            title: "查看最近会话状态",
            value: "sessions",
            description: "当前工作区最近会话与标题状态",
          },
        ],
      })
      if (!choice) return

      if (choice === "mode") {
        await configureMode(config.options)
        return
      }
      if (choice === "preview") {
        await showPreview(config.options)
        return
      }
      if (choice === "rename") {
        await renameSession()
        return
      }
      if (choice === "sessions") {
        await showSessions()
        return
      }

      try {
        const next: Options = {
          ...config.options,
          enabled: choice === "enabled" ? !config.options.enabled : config.options.enabled,
          includeChildren: choice === "children" ? !config.options.includeChildren : config.options.includeChildren,
          autoUpdate: choice === "autoupdate" ? !config.options.autoUpdate : config.options.autoUpdate,
        }
        const saved = await saveOptions(next)
        context.ui.toast.show({
          title: "自动标题已保存",
          message: `自动命名：${saved.enabled ? "开" : "关"} · 子会话自动命名：${saved.includeChildren ? "开" : "关"} · 任务结束自动更新：${saved.autoUpdate ? "开" : "关"}`,
          variant: "success",
        })
      } catch (error) {
        toastError("保存设置失败", error)
      }
    }

    context.keymap.layer(() => ({
      mode: "global",
      commands: [
        {
          id: "opencode-auto-title.menu",
          title: "自动标题：设置与预览",
          description: "切换本地 / 自定义模型、配置模型 URL 与思考强度，并预览分段标题",
          group: "自动标题",
          palette: true,
          slash: { name: "auto-title" },
          run: () => showMenu(),
        },
      ],
    }))
  },
})
