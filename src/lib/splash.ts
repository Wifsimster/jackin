/**
 * Fin de l'animation de lancement, dessinée par `index.html` et `splash.css`. À appeler une fois
 * l'interface affichée : la fiche ne se branche que si l'application est vraiment prête.
 */
export async function openSplash() {
  const splash = document.getElementById("splash")
  if (!splash) return
  const played = () =>
    Promise.allSettled(
      splash.getAnimations({ subtree: true }).map((a) => a.finished),
    )
  // Au premier geste, l'animation laisse la place : elle ne doit jamais faire attendre.
  const listening = new AbortController()
  for (const gesture of ["keydown", "pointerdown", "wheel"])
    window.addEventListener(gesture, () => splash.remove(), {
      capture: true,
      signal: listening.signal,
    })
  await played()
  splash.dataset.open = ""
  await played()
  splash.remove()
  listening.abort()
}
