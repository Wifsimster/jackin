import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  checkUpdate,
  type Measures,
  measure,
  showJournal,
  writeClipboard,
} from "@/lib/backend"
import { rate } from "@/lib/monitor"
import { peakThroughput } from "@/lib/throughput"

const megabytes = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} Mo`

export function AboutDialog(props: {
  open: boolean
  portable: boolean
  onClose: () => void
}) {
  const [measures, setMeasures] = useState<Measures | null>(null)
  const [status, setStatus] = useState("")
  const [searching, setSearching] = useState(false)

  useEffect(() => {
    if (!props.open) return
    setStatus("")
    const refresh = () => void measure().then(setMeasures)
    refresh()
    const timer = setInterval(refresh, 2000)
    return () => clearInterval(timer)
  }, [props.open])

  const peak = peakThroughput()
  const rows: [string, string][] = measures
    ? [
        [
          "Démarrage",
          measures.startupMs === null ? "—" : `${measures.startupMs} ms`,
        ],
        ["Mémoire, JackIn seul", megabytes(measures.appBytes)],
        [
          `Mémoire, avec WebView2 (${measures.processes} processus)`,
          megabytes(measures.totalBytes),
        ],
        ["Débit maximal affiché", peak ? rate(peak) : "pas encore mesuré"],
      ]
    : []

  const search = async () => {
    setSearching(true)
    setStatus("Recherche…")
    try {
      const version = await checkUpdate()
      setStatus(
        version
          ? `Version ${version} ${props.portable ? "disponible" : "téléchargée, prête à installer"}.`
          : "JackIn est à jour.",
      )
    } catch (error) {
      setStatus(`Recherche impossible : ${error}`)
    }
    setSearching(false)
  }

  const copy = () => {
    const report = [`JackIn ${measures?.version}`]
      .concat(rows.map(([label, value]) => `${label} : ${value}`))
      .join("\n")
    void writeClipboard(report).then(() => setStatus("Mesures copiées."))
  }

  return (
    <Dialog onOpenChange={(open) => !open && props.onClose()} open={props.open}>
      {/* Les trois boutons du bas ne tiennent pas dans la largeur habituelle. */}
      <DialogPopup className="max-w-xl" closeProps={{ "aria-label": "Fermer" }}>
        <DialogHeader>
          <DialogTitle>JackIn {measures?.version}</DialogTitle>
          <DialogDescription>
            Mesures en direct. Pour le débit, affiche un gros fichier dans le
            terminal.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-3">
          <dl className="divide-y rounded-lg border text-sm">
            {rows.map(([label, value]) => (
              <div className="flex justify-between gap-4 px-3 py-2" key={label}>
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="font-mono tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          <p aria-live="polite" className="min-h-5 text-sm">
            {status}
          </p>
        </DialogPanel>
        <DialogFooter>
          <Button
            onClick={() =>
              void showJournal().catch((error) => setStatus(String(error)))
            }
            variant="ghost"
          >
            Ouvrir le journal
          </Button>
          <Button disabled={!measures} onClick={copy} variant="ghost">
            Copier les mesures
          </Button>
          <Button disabled={searching} onClick={search} variant="outline">
            Rechercher une mise à jour
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  )
}
