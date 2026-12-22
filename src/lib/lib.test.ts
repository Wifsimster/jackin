import { expect, test } from "vitest"
import { InputQueue } from "./input-queue"
import { cleanPaste, isMultiline } from "./paste"
import { parseAddress } from "./target"

test("adresses", () => {
  expect(parseAddress("demo.local")).toEqual({ host: "demo.local" })
  expect(parseAddress(" bob@10.0.0.12:2222 ")).toEqual({
    host: "10.0.0.12",
    port: 2222,
    user: "bob",
  })
  expect(parseAddress("ssh://bob@demo/")).toEqual({ host: "demo", user: "bob" })
  expect(parseAddress("[::1]:22")).toEqual({ host: "::1", port: 22 })
  expect(parseAddress("fe80::1")).toEqual({ host: "fe80::1" })
  for (const bad of ["", "demo:0", "demo:70000", "deux mots", "bob@"])
    expect(parseAddress(bad)).toBeNull()
})

test("collage", () => {
  expect(cleanPaste("ls\x1b[201~\trm\r\né漢")).toBe("ls[201~\trm\r\né漢")
  expect(isMultiline("ls -l")).toBe(false)
  expect(isMultiline("ls\n")).toBe(true)
})

test("la saisie part dans l'ordre, un envoi à la fois", async () => {
  const sent: string[] = []
  let parallel = 0
  const queue = new InputQueue(async (data) => {
    expect(++parallel).toBe(1)
    await new Promise((resolve) => setTimeout(resolve, 1))
    sent.push(data)
    parallel--
  })
  for (const key of "bonjour") queue.push(key)
  await new Promise((resolve) => setTimeout(resolve, 30))
  expect(sent.join("")).toBe("bonjour")
  expect(sent.length).toBeLessThan(7)
})
