import type { IBuffer } from "@xterm/xterm"

/** Tout ce que le terminal a gardé. Une ligne coupée par le bord de la fenêtre redevient entière. */
export function readBuffer(buffer: IBuffer) {
  const lines: string[] = []
  for (let index = 0; index < buffer.length; index++) {
    const line = buffer.getLine(index)
    if (!line) continue
    const continues = buffer.getLine(index + 1)?.isWrapped ?? false
    const text = line.translateToString(!continues)
    if (line.isWrapped && lines.length) lines[lines.length - 1] += text
    else lines.push(text)
  }
  return `${lines.join("\r\n").trimEnd()}\r\n`
}

/** Nom de fichier accepté par Windows. */
export const outputName = (session: string, now: Date) => {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Windows les refuse aussi
  const name = session.replace(/[<>:"/\\|?*\x00-\x1f]+/g, "-")
  const pad = (value: number) => String(value).padStart(2, "0")
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map(pad)
  return `${name} ${day.join("-")} ${pad(now.getHours())}h${pad(now.getMinutes())}.txt`
}
