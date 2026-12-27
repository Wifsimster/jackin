import { DownloadIcon, ImportIcon } from "lucide-react"
import { useEffect, useState } from "react"
import { ErrorMessage } from "@/components/error-message"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  type Backup,
  exportLibrary,
  type ImportReport,
  importBackup,
  listBackups,
  restoreBackup,
} from "@/lib/backend"

const day = new Intl.DateTimeFormat("fr", { dateStyle: "full" })
const time = new Intl.DateTimeFormat("fr", { timeStyle: "short" })
const REASONS = {
  daily: "avant le premier changement du jour",
  precaution: "avant une suppression, un import ou une restauration",
}

export function BackupsDialog(props: {
  /** Pourquoi les sessions sont illisibles, si elles le sont. */
  problem: string | null
  onClose: () => void
  onNotice: (text: string) => void
  onImported: (report: ImportReport) => void
  /** La bibliothèque a changé : à relire. */
  onRestored: () => Promise<void>
}) {
  const [backups, setBackups] = useState<Backup[] | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    listBackups().then(setBackups, (reason) => {
      setBackups([])
      setError(String(reason))
    })
  }, [])

  /** Reste ouvert en cas d'erreur, ou si l'utilisateur renonce à choisir un fichier. */
  const run = (action: () => Promise<boolean>) => async () => {
    setBusy(true)
    setError(null)
    try {
      if (await action()) return props.onClose()
    } catch (reason) {
      setError(String(reason))
    }
    setBusy(false)
  }
  const save = run(async () => {
    const path = await exportLibrary()
    if (path) props.onNotice(`Connexions exportées dans ${path}`)
    return path !== null
  })
  const load = run(async () => {
    const report = await importBackup()
    if (report) props.onImported(report)
    return report !== null
  })
  const restore = (backup: Backup) =>
    run(async () => {
      await restoreBackup(backup.id)
      await props.onRestored()
      return true
    })

  return (
    <Dialog onOpenChange={(open) => !open && props.onClose()} open>
      <DialogPopup className="max-w-xl" closeProps={{ "aria-label": "Fermer" }}>
        <DialogHeader>
          <DialogTitle>Sauvegardes des connexions</DialogTitle>
          <DialogDescription>
            Serveurs, dossiers et icônes. Ni les mots de passe ni les clés
            privées n'en font partie : copie toi-même le dossier .ssh pour
            changer de PC.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-4 text-sm">
          {props.problem && (
            <ErrorMessage>{`${props.problem}\nRestaure une copie : le fichier abîmé sera mis de côté.`}</ErrorMessage>
          )}
          {error && <ErrorMessage>{error}</ErrorMessage>}
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={busy || props.problem !== null}
              onClick={save}
              variant="outline"
            >
              <DownloadIcon />
              Exporter dans un fichier
            </Button>
            <Button
              disabled={busy || props.problem !== null}
              onClick={load}
              variant="outline"
            >
              <ImportIcon />
              Importer un export
            </Button>
          </div>
          <section aria-label="Copies automatiques">
            <h2 className="mb-1 font-medium">Copies automatiques</h2>
            {backups?.length === 0 && (
              <p className="text-muted-foreground">
                Aucune pour l'instant. JackIn en garde une par jour de
                changement, et une avant chaque suppression.
              </p>
            )}
            <ul className="divide-y rounded-lg border empty:hidden">
              {backups?.map((backup) => (
                <li
                  className="flex items-center gap-3 px-3 py-2"
                  key={backup.id}
                >
                  <div className="min-w-0 flex-1">
                    <p className="first-letter:uppercase">
                      {day.format(backup.at)} à {time.format(backup.at)}
                    </p>
                    <p className="text-muted-foreground text-xs">
                      {backup.sessions} session{backup.sessions > 1 ? "s" : ""}{" "}
                      · {REASONS[backup.reason]}
                    </p>
                  </div>
                  {chosen === backup.id ? (
                    <>
                      <Button
                        onClick={() => setChosen(null)}
                        size="sm"
                        variant="ghost"
                      >
                        Annuler
                      </Button>
                      <Button
                        disabled={busy}
                        onClick={restore(backup)}
                        size="sm"
                      >
                        Tout remplacer
                      </Button>
                    </>
                  ) : (
                    <Button
                      disabled={busy}
                      onClick={() => setChosen(backup.id)}
                      size="sm"
                      variant="outline"
                    >
                      Restaurer
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  )
}
