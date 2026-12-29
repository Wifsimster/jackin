import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core"
import type { Pointer, SavedSession, SessionEvent } from "@/lib/backend"
import { SCANCODES } from "@/lib/scancodes"

/** Zone de mémoire que Rust écrit et que la page lit : `place` × `slot` octets. */
type Memory = { buffer: ArrayBuffer; slot: number }
type SharedEvent = {
  getBuffer(): ArrayBuffer
  additionalData: { id: string; generation: number; slot: number }
}
/** Ce que WebView2 ajoute à la page. Absent ailleurs : les images passent alors par le canal. */
type WebView = {
  addEventListener(
    type: "sharedbufferreceived",
    listener: (event: SharedEvent) => void,
  ): void
  releaseBuffer(buffer: ArrayBuffer): void
}
const webview = (globalThis as { chrome?: { webview?: Partial<WebView> } })
  .chrome?.webview as WebView | undefined

const live = new Map<string, RemoteScreen>()
webview?.addEventListener?.("sharedbufferreceived", (event) => {
  const { id, generation, slot } = event.additionalData
  const buffer = event.getBuffer()
  const screen = live.get(id)
  if (screen) screen.share(generation, { buffer, slot })
  else webview.releaseBuffer(buffer)
})

/** Genres de gestes, lus par `rdp.rs`. */
const Kind = {
  Drawn: 0,
  Key: 1,
  Move: 2,
  Button: 3,
  Wheel: 4,
  Release: 5,
  Resize: 6,
  Locks: 7,
} as const

/** En-tête d'une image : taille de l'écran, position, taille, en `u16`. */
const HEADER = 12
/**
 * Image rangée dans la mémoire partagée : seul son emplacement suit l'en-tête. Une image envoyée
 * entière fait un multiple de quatre octets, jamais dix-huit.
 */
const DESIGNATED = 18

/** Une session du Bureau à distance, dessinée dans un canvas. */
export class RemoteScreen {
  readonly id = crypto.randomUUID()
  private readonly canvas: HTMLCanvasElement
  private readonly context: CanvasRenderingContext2D | null
  private readonly memory = new Map<number, Memory>()
  /** Images arrivées avant la mémoire qui les contient. */
  private waiting: ArrayBuffer[] = []
  private gestures: number[] = []
  private sending = false
  private locks = ""
  private visible = true
  /** Images dessinées dont Rust n'est pas prévenu, tant que l'écran est caché. */
  private owed = 0
  /** Taille demandée au serveur : le canvas ne la prend qu'à la première image. */
  private asked = { width: 0, height: 0 }
  private resizing: ReturnType<typeof setTimeout> | undefined

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.context = canvas.getContext("2d", {
      alpha: false,
      desynchronized: true,
    })
    live.set(this.id, this)
  }

  start(session: SavedSession, onEvent: (event: SessionEvent) => void) {
    const size = this.room()
    this.asked = size
    return invoke("start_screen", {
      id: this.id,
      session,
      size,
      output: new Channel<ArrayBuffer>((tile) => this.draw(tile)),
      events: new Channel<SessionEvent | Pointer>((event) => {
        if (event.type === "pointer") return this.point(event)
        if (event.type === "connected") {
          this.fit()
          this.offerClipboard()
        }
        onEvent(event)
      }),
    })
  }

  end() {
    live.delete(this.id)
    clearTimeout(this.resizing)
    for (const { buffer } of this.memory.values())
      webview?.releaseBuffer(buffer)
    this.memory.clear()
    this.waiting = []
    return invoke("end_screen", { id: this.id })
  }

  /** Caché, l'écran ne demande plus d'images : Rust ne garde que ce qui a changé. */
  show(visible: boolean) {
    this.visible = visible
    if (visible) for (; this.owed > 0; this.owed--) this.send(Kind.Drawn)
  }

  /** Le tampon et les messages qui le désignent n'arrivent pas dans un ordre garanti. */
  share(generation: number, memory: Memory) {
    this.memory.set(generation, memory)
    const tiles = this.waiting
    this.waiting = []
    for (const tile of tiles) this.draw(tile)
  }

  private draw(tile: ArrayBuffer) {
    if (!live.has(this.id)) return
    const [width, height, x, y, w, h, place, generation] = new Uint16Array(
      tile,
      0,
      Math.min(DESIGNATED, tile.byteLength) / 2,
    )
    const designated = tile.byteLength === DESIGNATED
    const memory = designated ? this.memory.get(generation) : undefined
    if (this.waiting.length || (designated && !memory)) {
      this.waiting.push(tile)
      return
    }
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width
      this.canvas.height = height
      this.place()
    }
    const pixels = memory
      ? new Uint8ClampedArray(memory.buffer, place * memory.slot, w * h * 4)
      : new Uint8ClampedArray(tile, HEADER)
    this.context?.putImageData(new ImageData(pixels, w, h), x, y)
    // L'image suivante part au rythme de l'écran, pas plus vite.
    requestAnimationFrame(() => {
      if (this.visible) this.send(Kind.Drawn)
      else this.owed++
    })
  }

  private point({ visible, image }: Pointer) {
    const { style } = this.canvas
    if (!image) {
      style.cursor = visible ? "default" : "none"
      return
    }
    const drawn = document.createElement("canvas")
    drawn.width = image.width
    drawn.height = image.height
    drawn
      .getContext("2d")
      ?.putImageData(
        new ImageData(new Uint8ClampedArray(image.rgba), image.width),
        0,
        0,
      )
    const ratio = window.devicePixelRatio
    const [x, y] = [image.x, image.y].map((at) => Math.round(at / ratio))
    style.cursor = `image-set(url(${drawn.toDataURL()}) ${ratio}x) ${x} ${y}, default`
  }

  /** Place disponible, en pixels de l'écran. */
  private room() {
    const ratio = window.devicePixelRatio
    let area = this.canvas.parentElement
    // Caché, il s'ouvre à la taille de ce qui l'entoure : celle qu'il aura une fois affiché.
    while (area?.parentElement && !area.clientWidth) area = area.parentElement
    const { clientWidth = 0, clientHeight = 0 } = area ?? {}
    return {
      // Bornes du protocole, qui veut aussi une largeur paire.
      width: clamp(Math.floor(clientWidth * ratio), 200, 8192) & ~1,
      height: clamp(Math.floor(clientHeight * ratio), 200, 8192),
      scale: clamp(Math.round(ratio * 100), 100, 500),
    }
  }

  /** Au pixel près, ou réduit tant que l'écran distant n'a pas pris la taille de la place. */
  private place() {
    const { width, height } = this.room()
    const fit = Math.min(
      1,
      width / this.canvas.width,
      height / this.canvas.height,
    )
    this.canvas.style.transform = `scale(${fit / window.devicePixelRatio})`
  }

  /** À appeler quand la place change : l'écran distant en prend la taille. */
  fit() {
    // Caché, il n'a pas de place : garder la dernière.
    if (!this.canvas.parentElement?.clientWidth) return
    if (this.canvas.width) this.place()
    clearTimeout(this.resizing)
    this.resizing = setTimeout(() => {
      const size = this.room()
      if (size.width === this.asked.width && size.height === this.asked.height)
        return
      this.asked = size
      this.send(Kind.Resize, size.width, size.height, size.scale)
    }, 300)
  }

  key(event: KeyboardEvent, down: boolean) {
    // Comme le client de Windows : Ctrl+Alt+Suppr ne quitte jamais ce PC.
    if (event.code === "End" && event.ctrlKey && event.altKey) {
      if (down) this.press("ControlLeft", "AltLeft", "Delete")
      return
    }
    // Ces touches basculent : seul l'état obtenu ici compte, au relâchement.
    if (/^(Caps|Num|Scroll)Lock$/.test(event.code)) {
      if (!down) this.syncLocks(event)
      return
    }
    if (down) this.syncLocks(event)
    const code = SCANCODES[event.code]
    if (code) this.send(Kind.Key, code, down ? 1 : 0)
  }

  /** L'écran a le clavier : ce qui a été copié sur ce PC peut s'y coller. */
  offerClipboard() {
    if (document.activeElement === this.canvas)
      void invoke("offer_clipboard", { id: this.id })
  }

  /** Appuie sur ces touches ensemble, puis les relâche. */
  press(...codes: string[]) {
    for (const code of codes) this.send(Kind.Key, SCANCODES[code], 1)
    for (const code of codes.toReversed())
      this.send(Kind.Key, SCANCODES[code], 0)
  }

  private syncLocks(event: KeyboardEvent) {
    const states = ["ScrollLock", "NumLock", "CapsLock"].map((key) =>
      Number(event.getModifierState(key)),
    )
    if (states.join() === this.locks) return
    this.locks = states.join()
    this.send(Kind.Locks, ...states)
  }

  move(event: MouseEvent) {
    // `offsetX` ignore la mise à l'échelle du canvas : il est déjà dans ses pixels.
    this.send(
      Kind.Move,
      clamp(Math.round(event.offsetX), 0, this.canvas.width - 1),
      clamp(Math.round(event.offsetY), 0, this.canvas.height - 1),
    )
  }

  button(event: MouseEvent, down: boolean) {
    this.move(event)
    this.send(Kind.Button, event.button, down ? 1 : 0)
  }

  wheel({ deltaX, deltaY }: WheelEvent) {
    // Même signe que Windows : positif vers le haut, et vers la droite.
    if (deltaY) this.send(Kind.Wheel, wheelUnits(-deltaY), 1)
    if (deltaX) this.send(Kind.Wheel, wheelUnits(deltaX), 0)
  }

  /** Le clavier part ailleurs : aucune touche ne doit rester enfoncée là-bas. */
  release() {
    // Les verrouillages peuvent changer pendant l'absence.
    this.locks = ""
    this.send(Kind.Release)
  }

  /** Un seul envoi à la fois : l'ordre est gardé, et les gestes en attente se groupent. */
  private send(kind: number, a = 0, b = 0, c = 0) {
    if (!live.has(this.id)) return
    this.gestures.push(kind, a, b, c)
    if (!this.sending) void this.flush()
  }

  private async flush() {
    this.sending = true
    while (this.gestures.length) {
      const body = Uint16Array.from(this.gestures)
      this.gestures = []
      // `no-cors` : voir `Session` dans backend.ts.
      await fetch(convertFileSrc(this.id, "input"), {
        method: "POST",
        mode: "no-cors",
        body,
      }).catch(() => {})
    }
    this.sending = false
  }
}

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value))
/** Le protocole ne va pas au-delà de deux crans à la fois. */
const wheelUnits = (delta: number) => clamp(Math.round(delta), -255, 255)
