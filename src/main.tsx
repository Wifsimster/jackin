import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { App } from "@/app"
import { interfaceReady } from "@/lib/backend"
import { openSplash } from "@/lib/splash"
import "./index.css"

// Raccourcis de navigateur de WebView2 : F5 rechargerait la page et couperait la session.
window.addEventListener("keydown", (event) => {
  const key = event.key.toLowerCase()
  const browserKey = ["f3", "f5", "f7"].includes(key)
  const browserCombo =
    event.ctrlKey &&
    !event.altKey &&
    ["r", "p", "f", "g", "j", "u", "s", "o"].includes(key)
  if (browserKey || browserCombo) event.preventDefault()
})
window.addEventListener("contextmenu", (event) => {
  if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
})

const root = document.getElementById("root")
if (!root) throw new Error("#root introuvable")
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
requestAnimationFrame(() =>
  requestAnimationFrame(() => {
    void interfaceReady()
    void openSplash()
  }),
)
