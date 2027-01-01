import { describe, expect, it } from "vitest"
import { actionEnd, revealHidden } from "./agents"

describe("historique des agents", () => {
  const action = { id: "1", at: 1000, agent: "", tool: "run_command" }
  const ended = (end: object) =>
    actionEnd({ ...action, end: { at: 3500, stopped: false, ...end } }, 9000)

  it("dit comment une action s'est finie", () => {
    expect(ended({ status: 0 })).toEqual({
      text: "Réussie en 2,5 s",
      failed: false,
    })
    expect(ended({ status: 3 })).toEqual({
      text: "Code 3 en 2,5 s",
      failed: true,
    })
    expect(ended({ stopped: true }).text).toBe("Arrêtée après 2,5 s")
    expect(ended({ error: "Connexion perdue" }).text).toBe("Échec en 2,5 s")
    // Lecture ou mesure : pas de code de sortie.
    expect(ended({}).failed).toBe(false)
  })

  it("ne croit pas en cours une action oubliée", () => {
    expect(actionEnd(action, 2000).text).toBe("En cours")
    expect(actionEnd(action, 3_600_000).text).toBe("Fin inconnue")
  })

  it("montre les caractères invisibles d'une commande", () => {
    expect(revealHidden("ls \u202efr\tmr\nété\u200b")).toBe(
      "ls ⟨U+202E⟩fr\tmr\nété⟨U+200B⟩",
    )
  })
})
