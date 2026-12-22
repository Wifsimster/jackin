import type { Terminal } from "@xterm/xterm"

/**
 * Prépare le terminal à un nouveau shell sans rien effacer. Coupé au milieu de tmux ou de vim, il
 * resterait sinon sur leur écran, avec la souris et le collage dans leur mode.
 */
export async function prepareNewShell(term: Terminal) {
  // CAN abandonne une séquence coupée en deux, puis attend que tout soit affiché.
  await new Promise<void>((resolve) => term.write("\x18", resolve))
  const fullScreen = term.buffer.active.type === "alternate"
  term.write(
    [
      fullScreen ? "\x1b[?1049l" : "",
      // Souris, suivi du focus, collage encadré.
      "\x1b[?1000;1002;1003;1004;1006;1016;2004l",
      // Couleurs, curseur, touches, marges.
      "\x1b[!p\x1b[0 q\x1b]8;;\x07",
      "\r\n\x1b[2m── Reconnexion ──\x1b[0m\r\n",
    ].join(""),
  )
  // OpenSSH pour Windows efface l'écran à l'ouverture : ce qu'il montrait passe dans l'historique.
  // Rétabli à la première touche, sinon `docker stats` et consorts rempliraient l'historique.
  term.options.scrollOnEraseInDisplay = true
  const typing = term.onKey(() => {
    term.options.scrollOnEraseInDisplay = false
    typing.dispose()
  })
}
