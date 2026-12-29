import { expect, test } from "vitest"
import type { Tab } from "@/components/status"
import { afterLoss, planRetry } from "@/lib/retry"
import { emptySession } from "@/lib/sessions"

const tab: Tab = {
  id: 1,
  attempt: 0,
  opened: true,
  session: emptySession,
  status: "connected",
  prompt: null,
  connectedAt: 0,
  retries: 0,
  retryAt: null,
}

test("les essais s'espacent, puis s'arrêtent", () => {
  const delay = (retries: number) => planRetry({ ...tab, retries }, 0).retryAt
  expect([0, 1, 2, 6, 7, 64].map(delay)).toEqual([
    1000, 2000, 5000, 60_000, 60_000, 60_000,
  ])
  expect(delay(65)).toBeNull()
})

test("jamais ouverte, elle n'est pas « coupée »", () => {
  expect(planRetry(tab, 0).message).toBe("Connexion coupée")
  expect(planRetry({ ...tab, opened: false }, 0).message).toBe(
    "Connexion impossible",
  )
})

test("une session qui retombe aussitôt garde ses délais", () => {
  const cut = { ...tab, retries: 4 }
  expect(afterLoss(cut, 5000).retries).toBe(4)
  expect(afterLoss(cut, 31_000).retries).toBe(0)
})
