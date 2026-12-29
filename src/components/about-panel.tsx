import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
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

/** Onglet des réglages : version, mises à jour, mesures et journal. */
export function AboutPanel({ portable }: { portable: boolean }) {
  const [measures, setMeasures] = useState<Measures | null>(null)
  const [status, setStatus] = useState("")
  const [searching, setSearching] = useState(false)

  useEffect(() => {
    const refresh = () => void measure().then(setMeasures)
    refresh()
    const timer = setInterval(refresh, 2000)
    return () => clearInterval(timer)
  }, [])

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
          ? `Version ${version} ${portable ? "disponible" : "téléchargée, prête à installer"}.`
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
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-3">
        <h3 className="font-semibold text-base">JackIn {measures?.version}</h3>
        <Button
          disabled={searching}
          onClick={search}
          size="sm"
          variant="outline"
        >
          Rechercher une mise à jour
        </Button>
      </div>
      <dl className="divide-y rounded-lg border">
        {rows.map(([label, value]) => (
          <div className="flex justify-between gap-4 px-3 py-2" key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="font-mono tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="text-muted-foreground text-xs">
        Mesures en direct. Pour le débit, affiche un gros fichier dans le
        terminal.
      </p>
      <div className="flex gap-2">
        <Button
          onClick={() =>
            void showJournal().catch((error) => setStatus(String(error)))
          }
          size="sm"
          variant="outline"
        >
          Ouvrir le journal
        </Button>
        <Button disabled={!measures} onClick={copy} size="sm" variant="outline">
          Copier les mesures
        </Button>
      </div>
      <p aria-live="polite" className="min-h-5">
        {status}
      </p>
    </div>
  )
}
