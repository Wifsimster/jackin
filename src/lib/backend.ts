import { Channel, invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { InputQueue } from "@/lib/input-queue"

export type Auth =
  | { kind: "password"; password: string }
  | { kind: "key"; path: string; passphrase: string }
  | { kind: "agent" }

export type Target = { host: string; port: number; user: string; auth: Auth }

export type HostKeyPrompt = {
  type: "hostKey"
  id: number
  host: string
  port: number
  algorithm: string
  fingerprint: string
  knownWithOtherType: boolean
}

export type QuestionsPrompt = {
  type: "questions"
  id: number
  title: string
  instructions: string
  questions: { label: string; echo: boolean }[]
}

export type SessionEvent =
  | HostKeyPrompt
  | QuestionsPrompt
  | { type: "connected" }
  | { type: "failed"; message: string }
  | { type: "closed"; status: number | null }

export type Measures = {
  version: string
  startupMs: number | null
  appBytes: number
  totalBytes: number
  processes: number
}

const ACK_STEP = 128 * 1024

export class Session {
  readonly id = crypto.randomUUID()
  private unacknowledged = 0
  private readonly input = new InputQueue((data) =>
    invoke("send_input", { id: this.id, data }),
  )

  start(
    target: Target,
    size: { cols: number; rows: number },
    onOutput: (data: Uint8Array) => void,
    onEvent: (event: SessionEvent) => void,
  ) {
    const output = new Channel<ArrayBuffer>((data) =>
      onOutput(new Uint8Array(data)),
    )
    const events = new Channel<SessionEvent>(onEvent)
    return invoke("start_session", {
      id: this.id,
      request: { ...target, ...size },
      output,
      events,
    })
  }

  send(data: string) {
    this.input.push(data)
  }

  /** À appeler quand le terminal a fini d'afficher : c'est ce qui régule le débit. */
  displayed(bytes: number) {
    this.unacknowledged += bytes
    if (this.unacknowledged < ACK_STEP) return
    void invoke("acknowledge", { id: this.id, bytes: this.unacknowledged })
    this.unacknowledged = 0
  }

  resize(cols: number, rows: number) {
    void invoke("resize", { id: this.id, cols, rows })
  }

  openLink(url: string) {
    return invoke<number | null>("open_link", { id: this.id, url })
  }

  end() {
    return invoke("end_session", { id: this.id })
  }
}

/** `null` refuse ou annule. */
export const answerPrompt = (id: number, answers: string[] | null) =>
  invoke("answer_prompt", { id, answers })

export const readClipboard = () => invoke<string>("read_clipboard")
export const writeClipboard = (text: string) =>
  invoke("write_clipboard", { text })
export const defaultKey = () => invoke<string | null>("default_key")
export const pickKey = () => invoke<string | null>("pick_key")
export const interfaceReady = () => invoke("interface_ready")
export const measure = () => invoke<Measures>("measure")
export const checkUpdate = () => invoke<string | null>("check_update")
export const installUpdate = () => invoke("install_update")
export const onUpdateReady = (handler: (version: string) => void) =>
  listen<string>("update-ready", (event) => handler(event.payload))
