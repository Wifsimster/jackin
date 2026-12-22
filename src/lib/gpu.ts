/**
 * Vrai seulement avec une carte graphique : émulé par le processeur (bureau à distance, machine
 * virtuelle), WebGL est bien plus lent que le rendu classique du terminal.
 */
function detect() {
  const gl = document
    .createElement("canvas")
    .getContext("webgl2", { failIfMajorPerformanceCaveat: true })
  if (!gl) return false
  const info = gl.getExtension("WEBGL_debug_renderer_info")
  const renderer = String(
    gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER),
  )
  gl.getExtension("WEBGL_lose_context")?.loseContext()
  return !/swiftshader|basic render|llvmpipe|software/i.test(renderer)
}

let known: boolean | undefined

export const hasFastWebgl = () => {
  known ??= detect()
  return known
}
