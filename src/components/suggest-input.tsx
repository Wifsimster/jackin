import { type CSSProperties, useState } from "react"
import {
  Autocomplete,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
  useAutocompleteFilter,
} from "@/components/ui/autocomplete"

/**
 * Un champ libre et ses propositions. Contrairement à une `datalist`, elles s'affichent toutes à
 * l'ouverture, même si le champ est déjà rempli : seule la frappe les filtre.
 */
export function SuggestInput(props: {
  value: string
  options: string[]
  onChange: (value: string) => void
  /** À donner si aucun `FieldLabel` ne nomme le champ. */
  label?: string
  name?: string
  placeholder?: string
  styleOf?: (option: string) => CSSProperties
}) {
  const { contains } = useAutocompleteFilter()
  const [open, setOpen] = useState(false)
  const [typed, setTyped] = useState(false)
  const found = typed
    ? props.options.filter((option) => contains(option, props.value))
    : props.options
  return (
    <Autocomplete
      filter={null}
      items={found}
      onOpenChange={(next, { reason }) => {
        if (next && reason !== "input-change") setTyped(false)
        setOpen(next)
      }}
      onValueChange={(value, { reason }) => {
        if (reason === "input-change") setTyped(true)
        props.onChange(value)
      }}
      // Rien à proposer : pas de cadre vide, qui retiendrait la touche Échap.
      open={open && found.length > 0}
      openOnInputClick
      value={props.value}
    >
      <AutocompleteInput
        aria-label={props.label}
        autoComplete="off"
        name={props.name}
        onBlur={() => found.length === 0 && setOpen(false)}
        placeholder={props.placeholder}
        showTrigger={props.options.length > 0}
        spellCheck={false}
        triggerProps={{
          "aria-label": "Voir les choix",
          // Sinon le bouton prend aussi le nom du champ.
          "aria-labelledby": undefined,
          tabIndex: -1,
        }}
      />
      <AutocompletePopup>
        <AutocompleteList>
          {(option: string) => (
            <AutocompleteItem
              key={option}
              style={props.styleOf?.(option)}
              value={option}
            >
              {option}
            </AutocompleteItem>
          )}
        </AutocompleteList>
      </AutocompletePopup>
    </Autocomplete>
  )
}
