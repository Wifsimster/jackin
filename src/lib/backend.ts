import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { getCurrentWindow } from "@tauri-apps/api/window"
import { InputQueue } from "@/lib/input-queue"

export type Auth =
  { kind: "password" } | { kind: "key"; path: string } | { kind: "agent" }

export type Hop = { host: string; port: number; user: string; auth: Auth }

/** Ce qu'une session du Bureau à distance a de plus. */
export type Rdp = {
  /** Le serveur vérifie le mot de passe avant d'ouvrir l'écran. */
  nla: boolean
  /** Lancé à la place du bureau ; vide pour le bureau. */
  program: string
  /** Le texte copié passe d'un côté à l'autre. */
  clipboard: boolean
}

export type SavedSession = Hop & {
  /** Vide tant que la session n'est pas enregistrée. */
  id: string
  name: string
  /** Vide pour l'icône par défaut. */
  icon: string
  folder: string[]
  /** Place dans le dossier, absente tant que son ordre n'a pas été choisi. */
  position?: number
  jumps: Hop[]
  /** Absent pour une session SSH. */
  rdp?: Rdp
}

export type SavedFolder = { path: string[]; icon: string; position?: number }

/** Une session par son identifiant, ou un dossier par son chemin. */
export type Item = { session: string } | { folder: string[] }

/** Les dossiers y sont tous, y compris vides. */
export type Library = { folders: SavedFolder[]; sessions: SavedSession[] }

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

export type SecretPrompt = {
  type: "secret"
  id: number
  label: string
  refused: boolean
}

/** Bureau à distance dont ce PC ne reconnaît pas le certificat. */
export type CertificatePrompt = {
  type: "certificate"
  id: number
  host: string
  port: number
  fingerprint: string
  /** Celle acceptée jusqu'ici, si le certificat a changé. */
  known: string | null
}

export type Prompt =
  HostKeyPrompt | CertificatePrompt | QuestionsPrompt | SecretPrompt

/** Pointeur du Bureau à distance ; sans image, la flèche habituelle. */
export type Pointer = {
  type: "pointer"
  visible: boolean
  image: {
    width: number
    height: number
    x: number
    y: number
    rgba: number[]
  } | null
}

/** Mesures du serveur : octets, octets par seconde, et parts de 0 à 1. */
export type Reading = {
  host: string
  os: string | null
  cores: number | null
  cpu: number | null
  load: [number, number, number] | null
  memory: { total: number; used: number; swapTotal: number; swapUsed: number }
  network: { interface: string; down: number; up: number } | null
  /** En secondes. */
  uptime: number
  disks: { mount: string; total: number; used: number; percent: number }[]
}

export type MonitorEvent =
  | ({ type: "reading" } & Reading)
  /** Le serveur ne se prête pas aux mesures. */
  | { type: "monitorUnavailable" }

export type SessionEvent =
  | Prompt
  | { type: "notice"; message: string }
  | { type: "connected" }
  /** `temporary` : réessayer plus tard peut suffire. */
  | { type: "failed"; message: string; temporary?: boolean }
  /**
   * `lost` : connexion coupée, personne n'a quitté le shell. `message` : ce qu'en dit un Bureau à
   * distance.
   */
  | {
      type: "closed"
      status: number | null
      lost?: boolean
      message?: string | null
    }

export type ImportReport = {
  added: number
  known: number
  skipped: Record<string, number>
}

export type Backup = {
  id: string
  /** En millisecondes. */
  at: number
  reason: "daily" | "precaution"
  sessions: number
}

export type KeyInfo = {
  path: string
  name: string
  format: "openssh" | "pem" | "putty"
  /** Protégée par une passphrase. */
  locked: boolean
  /** Inconnue pour une clé PEM protégée et sans fichier `.pub`. */
  public: {
    algorithm: string
    fingerprint: string
    comment: string
    /** Ligne à déposer sur un serveur. */
    line: string
  } | null
}

export type Keys = {
  folder: string
  keys: KeyInfo[]
  /** Empreintes que l'agent SSH détient, `null` s'il ne tourne pas. */
  agent: string[] | null
  comment: string
}

export type NewKey = {
  name: string
  kind: "ed25519" | "rsa"
  comment: string
  passphrase: string
}

export type Installed = {
  /** Faux si le serveur connaissait déjà la clé. */
  added: boolean
  /** Pourquoi le serveur refuse encore la clé, malgré le dépôt. */
  refused: string | null
}

export type Measures = {
  version: string
  startupMs: number | null
  appBytes: number
  totalBytes: number
  processes: number
}

/** Ce qu'un agent doit connaître pour entrer. */
export type AgentAccess = { url: string; token: string }

/** Une action d'un agent. Dates en millisecondes depuis 1970. */
export type AgentAction = {
  id: string
  at: number
  /** Nom que l'agent se donne, parfois vide. */
  agent: string
  tool: string
  server?: string
  address?: string
  command?: string
  /** Absente tant que l'action dure, ou si JackIn s'est arrêté entre-temps. */
  end?: {
    at: number
    error?: string
    status?: number
    stopped: boolean
  } | null
}

export type WindowButton = "minimize" | "maximize" | "close"

const ACK_STEP = 128 * 1024

export class Session {
  readonly id = crypto.randomUUID()
  private unacknowledged = 0
  private started: Promise<unknown> | undefined
  /**
   * Sans `invoke` : ses en-têtes obligent le navigateur à demander d'abord une autorisation, toutes
   * les 5 s. Sous Windows, cette demande a retenu Ctrl+C plusieurs secondes.
   */
  private readonly input = new InputQueue((data) =>
    fetch(convertFileSrc(this.id, "input"), {
      method: "POST",
      mode: "no-cors",
      body: data,
    }),
  )

  start(
    session: SavedSession,
    size: { cols: number; rows: number },
    onOutput: (data: Uint8Array) => void,
    onEvent: (event: SessionEvent | MonitorEvent) => void,
  ) {
    const output = new Channel<ArrayBuffer>((data) =>
      onOutput(new Uint8Array(data)),
    )
    const events = new Channel<SessionEvent | MonitorEvent>(onEvent)
    this.started = invoke("start_session", {
      id: this.id,
      session,
      ...size,
      output,
      events,
    })
    return this.started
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

  /** Le serveur n'est mesuré que si le moniteur est à l'écran. */
  setMonitor(visible: boolean) {
    // En échec, `start` a déjà prévenu.
    this.started?.then(
      () => invoke("set_monitor", { id: this.id, visible }),
      () => {},
    )
  }

  openLink(url: string) {
    return invoke<number | null>("open_link", { id: this.id, url })
  }

  end() {
    return invoke("end_session", { id: this.id })
  }
}

/** Se connecte puis raccroche, sans enregistrer la session. */
export const testSession = (
  session: SavedSession,
  onEvent: (event: SessionEvent) => void,
) => invoke("test_session", { session, events: new Channel(onEvent) })

/** `null` refuse ou annule. */
export const answerPrompt = (
  id: number,
  answers: string[] | null,
  remember = false,
) => invoke("answer_prompt", { id, answers, remember })

export const readLibrary = () => invoke<Library>("read_library")
export const saveSession = (session: SavedSession) =>
  invoke<SavedSession>("save_session", { session })
export const deleteSession = (id: string) => invoke("delete_session", { id })
/** `from` est l'emplacement actuel du dossier, `null` pour le créer. */
export const saveFolder = (from: string[] | null, folder: SavedFolder) =>
  invoke("save_folder", { from, folder })
/** `order` range tout le dossier d'arrivée ; vide, il garde son ordre. */
export const moveItem = (item: Item, folder: string[], order: Item[]) =>
  invoke("move_item", { item, folder, order })
/** Avec `keepContent`, le contenu remonte d'un niveau. */
export const deleteFolder = (path: string[], keepContent: boolean) =>
  invoke("delete_folder", { path, keepContent })
export const listBackups = () => invoke<Backup[]>("list_backups")
/** Remplace toutes les sessions et tous les dossiers. */
export const restoreBackup = (id: string) => invoke("restore_backup", { id })
/** `null` si l'utilisateur renonce à choisir un fichier. */
export const exportLibrary = () => invoke<string | null>("export_library")
export const importBackup = () => invoke<ImportReport | null>("import_backup")
export const pickImport = () => invoke<string | null>("pick_import")
export const importSessions = (path: string) =>
  invoke<ImportReport>("import_sessions", { path })
/** Serveurs de `~/.ssh/config`. */
export const importSshConfig = () => invoke<ImportReport>("import_ssh_config")

export const listKeys = () => invoke<Keys>("list_keys")
export const describeKey = (path: string) =>
  invoke<KeyInfo>("describe_key", { path })
export const generateKey = (key: NewKey) => invoke<KeyInfo>("generate_key", key)
export const importKey = (source: string, name: string, passphrase: string) =>
  invoke<KeyInfo>("import_key", { source, name, passphrase })
/** `next` vide retire la protection. */
export const changePassphrase = (path: string, current: string, next: string) =>
  invoke("change_passphrase", { path, current, next })
export const keyToAgent = (
  path: string,
  onEvent: (event: SessionEvent) => void,
) => invoke("key_to_agent", { path, events: new Channel(onEvent) })
export const keyFromAgent = (line: string) =>
  invoke("key_from_agent", { public: line })
export const revealKey = (path: string) => invoke("reveal_key", { path })
export const installKey = (
  path: string,
  session: string,
  onEvent: (event: SessionEvent) => void,
) =>
  invoke<Installed>("install_key", {
    path,
    session,
    events: new Channel(onEvent),
  })

export const readClipboard = () => invoke<string>("read_clipboard")
export const writeClipboard = (text: string) =>
  invoke("write_clipboard", { text })
export const defaultKey = () => invoke<string | null>("default_key")
export const pickKey = () => invoke<string | null>("pick_key")
/** `null` si l'utilisateur renonce à choisir un fichier. */
export const saveText = (name: string, text: string) =>
  invoke<string | null>("save_text", { name, text })
export const interfaceReady = () => invoke("interface_ready")
export const measure = () => invoke<Measures>("measure")
export const showJournal = () => invoke("show_journal")
export const checkUpdate = () => invoke<string | null>("check_update")
/** Version sans installation : sa mise à jour se télécharge à la main. */
export const isPortable = () => invoke<boolean>("is_portable")
export const installUpdate = () => invoke("install_update")
export const onUpdateReady = (handler: (version: string) => void) =>
  listen<string>("update-ready", (event) => handler(event.payload))

/** Ouvre ou ferme l'accès des agents ; `renew` change le jeton. */
export const setAgents = (enabled: boolean, renew = false) =>
  invoke<AgentAccess | null>("set_agents", { enabled, renew })
/** De la plus récente à la plus ancienne. */
export const listAgentActions = () =>
  invoke<AgentAction[]>("list_agent_actions")
export const showAgentHistory = () => invoke("show_agent_history")
/** Un agent commence ou finit une action. */
export const onAgentAction = (handler: () => void) =>
  listen("agent-action", handler)
/** Un agent veut lire le terminal de cette session. */
export const onAgentRead = (
  handler: (question: { id: number; session: string }) => void,
) =>
  listen<{ id: number; session: string }>("agent-read", (event) =>
    handler(event.payload),
  )

export const isMaximized = () => getCurrentWindow().isMaximized()
export const pressWindowButton = (button: WindowButton) =>
  invoke("press_window_button", { button })
/** Taille des trois boutons, collés au coin de la fenêtre, en pixels de l'écran. */
export const placeWindowButtons = (width: number, height: number) =>
  invoke("place_window_buttons", { width, height })
export const onWindowButtonHover = (
  handler: (button: WindowButton | null) => void,
) =>
  listen<WindowButton | null>("window-button-hover", (event) =>
    handler(event.payload),
  )
