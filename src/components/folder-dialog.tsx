import { type FormEvent, useRef, useState } from "react"
import { IconPicker } from "@/components/item-icon"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import type { SavedFolder } from "@/lib/backend"
import { isInside, joinFolder, sortFolders } from "@/lib/sessions"

/** `folder` est absent pour une création. */
export type FolderEdit = { folder?: SavedFolder; parent: string[] }

export function FolderDialog(props: {
  edit: FolderEdit
  folders: SavedFolder[]
  onClose: () => void
  onSubmit: (from: string[] | null, folder: SavedFolder) => Promise<void>
}) {
  const { folder } = props.edit
  const [name, setName] = useState(folder?.path.at(-1) ?? "")
  const [icon, setIcon] = useState(folder?.icon ?? "")
  const [parent, setParent] = useState(props.edit.parent)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  // Un dossier ne peut pas aller dans lui-même.
  const parents = sortFolders(props.folders).filter(
    (path) => !folder || !isInside(path, folder.path),
  )

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!name.trim()) return setError("Il manque le nom du dossier")
    props
      .onSubmit(folder?.path ?? null, { path: [...parent, name.trim()], icon })
      .then(props.onClose)
      .catch((reason) => setError(String(reason)))
  }

  return (
    <Dialog onOpenChange={(open) => !open && props.onClose()} open>
      <DialogPopup initialFocus={input} showCloseButton={false}>
        <form className="contents" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>
              {folder ? "Modifier le dossier" : "Nouveau dossier"}
            </DialogTitle>
          </DialogHeader>
          <DialogPanel className="flex flex-col gap-4">
            <div className="flex items-end gap-2">
              <IconPicker icon={icon} kind="folder" onChange={setIcon} />
              <Field className="flex-1">
                <FieldLabel>Nom</FieldLabel>
                <Input
                  autoComplete="off"
                  onChange={(e) => setName(e.target.value)}
                  ref={input}
                  spellCheck={false}
                  value={name}
                />
              </Field>
            </div>
            <label className="flex flex-col gap-2 font-medium text-sm/4">
              Emplacement
              <select
                className="h-8 rounded-lg border border-input bg-popover px-2 font-normal text-sm outline-none focus-visible:border-ring"
                onChange={(e) => setParent(JSON.parse(e.target.value))}
                value={JSON.stringify(parent)}
              >
                <option value="[]">Premier niveau</option>
                {parents.map((path) => (
                  <option
                    key={JSON.stringify(path)}
                    value={JSON.stringify(path)}
                  >
                    {joinFolder(path)}
                  </option>
                ))}
              </select>
            </label>
            {error && (
              <p className="text-destructive-foreground text-sm" role="alert">
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button onClick={props.onClose} variant="ghost">
              Annuler
            </Button>
            <Button type="submit">{folder ? "Enregistrer" : "Créer"}</Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  )
}
