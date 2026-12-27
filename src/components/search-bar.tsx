import type { SearchAddon } from "@xterm/addon-search"
import { ArrowDownIcon, ArrowUpIcon, XIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

const options = {
  decorations: {
    matchBackground: "#4a3d12",
    matchOverviewRuler: "#f5b13d",
    activeMatchBackground: "#8a6a10",
    activeMatchColorOverviewRuler: "#3dfc8a",
  },
}

/** Cherche dans tout ce que le terminal a gardé, en remontant depuis la fin. */
export function SearchBar(props: { addon: SearchAddon; onClose: () => void }) {
  const { addon, onClose } = props
  const [text, setText] = useState("")
  const [found, setFound] = useState({ index: -1, count: 0 })
  const input = useRef<HTMLInputElement>(null)

  useEffect(() => {
    input.current?.focus()
    const listening = addon.onDidChangeResults((event) =>
      setFound({ index: event.resultIndex, count: event.resultCount }),
    )
    return () => {
      listening.dispose()
      addon.clearDecorations()
    }
  }, [addon])

  const older = (searched: string) => addon.findPrevious(searched, options)
  const newer = () => addon.findNext(text, options)
  const count =
    found.index < 0 ? found.count : `${found.index + 1}/${found.count}`

  return (
    <search className="absolute top-2 right-4 z-10 flex items-center gap-1 rounded-lg border bg-popover p-1 shadow-lg">
      <Input
        aria-label="Rechercher dans le terminal"
        className="w-48"
        onChange={(e) => {
          setText(e.target.value)
          if (e.target.value) older(e.target.value)
          else {
            addon.clearDecorations()
            setFound({ index: -1, count: 0 })
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") onClose()
          if (e.key !== "Enter" || !text) return
          if (e.shiftKey) newer()
          else older(text)
        }}
        placeholder="Rechercher"
        ref={input}
        spellCheck={false}
        value={text}
      />
      <span
        aria-live="polite"
        className="min-w-16 text-center text-muted-foreground text-xs tabular-nums"
      >
        {text && (found.count ? count : "Aucun")}
      </span>
      <Button
        aria-label="Résultat précédent"
        disabled={!found.count}
        onClick={() => older(text)}
        size="icon-xs"
        title="Plus ancien (Entrée)"
        variant="ghost"
      >
        <ArrowUpIcon />
      </Button>
      <Button
        aria-label="Résultat suivant"
        disabled={!found.count}
        onClick={newer}
        size="icon-xs"
        title="Plus récent (Maj+Entrée)"
        variant="ghost"
      >
        <ArrowDownIcon />
      </Button>
      <Button
        aria-label="Fermer la recherche"
        onClick={onClose}
        size="icon-xs"
        title="Échap"
        variant="ghost"
      >
        <XIcon />
      </Button>
    </search>
  )
}
