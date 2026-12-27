import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import { MinusIcon, PlusIcon } from "lucide-react"
import { type ReactNode, useEffect, useEffectEvent, useState } from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control"
import { FONT_SIZES, fontFamily, type Settings, themeOf } from "@/lib/settings"
import {
  isModifier,
  pressedKeys,
  refuseShortcut,
  SHORTCUT_NAMES,
  type Shortcut,
} from "@/lib/shortcuts"
import { THEMES, type ThemeName } from "@/lib/themes"

const FONTS = ["Cascadia Mono", "Cascadia Code", "Consolas", "Courier New"]
const NUMBER = new Intl.NumberFormat("fr")

type Props = {
  settings: Settings
  onChange: (part: Partial<Settings>) => void
}

/** Chaque réglage s'applique tout de suite, y compris aux terminaux ouverts. */
export function SettingsDialog(
  props: Props & { onReset: () => void; onClose: () => void },
) {
  const { settings, onChange } = props
  return (
    <Dialog onOpenChange={(open) => !open && props.onClose()} open>
      <DialogPopup className="max-w-xl" closeProps={{ "aria-label": "Fermer" }}>
        <DialogHeader>
          <DialogTitle>Réglages</DialogTitle>
          <DialogDescription>
            Chaque changement s'applique tout de suite.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-6 text-sm">
          <Look onChange={onChange} settings={settings} />
          <Section title="Comportement">
            <Check
              checked={settings.copyOnSelect}
              onChange={(copyOnSelect) => onChange({ copyOnSelect })}
            >
              Copier le texte dès qu'il est sélectionné à la souris
            </Check>
            <Check
              checked={settings.reconnect}
              onChange={(reconnect) => onChange({ reconnect })}
            >
              Se reconnecter automatiquement après une coupure
            </Check>
            <Check
              checked={settings.restoreTabs}
              onChange={(restoreTabs) => onChange({ restoreTabs })}
            >
              Retrouver au lancement les sessions ouvertes la dernière fois
            </Check>
            <Choice
              label="Lignes gardées par terminal"
              onChange={(scrollback) => onChange({ scrollback })}
              options={[1000, 10_000, 50_000].map((n) => [n, NUMBER.format(n)])}
              value={settings.scrollback}
            />
          </Section>
          <Keys onChange={onChange} settings={settings} />
        </DialogPanel>
        <DialogFooter>
          <Button onClick={props.onReset} variant="ghost">
            Tout rétablir
          </Button>
          <Button onClick={props.onClose}>Terminé</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  )
}

function Look({ settings, onChange }: Props) {
  const colors = themeOf(settings)
  const { fontSize } = settings
  return (
    <Section title="Terminal">
      <Choice
        label="Couleurs"
        onChange={(theme) => onChange({ theme })}
        options={(Object.keys(THEMES) as ThemeName[]).map((theme) => [
          theme,
          THEMES[theme].name,
        ])}
        value={settings.theme}
      />
      <Row label="Police installée sur ce PC">
        <div className="w-56">
          <Input
            aria-label="Police"
            list="polices"
            onChange={(e) => onChange({ font: e.target.value })}
            placeholder="JetBrains Mono"
            spellCheck={false}
            value={settings.font}
          />
        </div>
        <datalist id="polices">
          {FONTS.map((font) => (
            <option key={font} value={font} />
          ))}
        </datalist>
      </Row>
      <Row label="Taille">
        <Button
          aria-label="Réduire la taille"
          disabled={fontSize <= FONT_SIZES.min}
          onClick={() => onChange({ fontSize: fontSize - 1 })}
          size="icon-sm"
          variant="outline"
        >
          <MinusIcon />
        </Button>
        <output aria-label="Taille" className="w-8 text-center tabular-nums">
          {fontSize}
        </output>
        <Button
          aria-label="Augmenter la taille"
          disabled={fontSize >= FONT_SIZES.max}
          onClick={() => onChange({ fontSize: fontSize + 1 })}
          size="icon-sm"
          variant="outline"
        >
          <PlusIcon />
        </Button>
      </Row>
      <div
        aria-hidden
        className="overflow-hidden whitespace-pre rounded-lg border p-3"
        style={{
          background: colors.background,
          color: colors.foreground,
          fontFamily: fontFamily(settings),
          fontSize,
        }}
      >
        <span style={{ color: colors.green }}>bob@serveur</span>:
        <span style={{ color: colors.blue }}>~</span>$ tail journal{"\n"}
        <span style={{ color: colors.red }}>erreur</span>{" "}
        <span style={{ color: colors.yellow }}>alerte</span>{" "}
        <span style={{ color: colors.cyan }}>0O 1lI</span>
      </div>
      <Check
        checked={settings.cursorBlink}
        onChange={(cursorBlink) => onChange({ cursorBlink })}
      >
        Faire clignoter le curseur
      </Check>
    </Section>
  )
}

function Keys({ settings: { shortcuts }, onChange }: Props) {
  const [recorded, setRecorded] = useState<Shortcut | null>(null)
  const [refusal, setRefusal] = useState<string | null>(null)

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    // Ni la fenêtre ni le navigateur ne doivent réagir à la touche choisie.
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!recorded || isModifier(event)) return
    if (event.key !== "Escape") {
      const refused = refuseShortcut(event, recorded, shortcuts)
      if (refused) return setRefusal(refused)
      onChange({
        shortcuts: {
          ...shortcuts,
          [recorded]: pressedKeys(event) ?? shortcuts[recorded],
        },
      })
    }
    setRefusal(null)
    setRecorded(null)
  })
  useEffect(() => {
    if (!recorded) return
    const listening = new AbortController()
    window.addEventListener("keydown", (event) => onKeyDown(event), {
      capture: true,
      signal: listening.signal,
    })
    return () => listening.abort()
  }, [recorded])

  const hint = recorded
    ? "Appuie sur les nouvelles touches, ou sur Échap pour garder les anciennes."
    : "Clique sur un raccourci pour le changer. Ses touches ne sont jamais envoyées au serveur."
  return (
    <Section title="Raccourcis">
      <p aria-live="polite" className="text-muted-foreground">
        {refusal ?? hint}
      </p>
      <ul className="divide-y rounded-lg border">
        {(Object.keys(SHORTCUT_NAMES) as Shortcut[]).map((name) => (
          <li
            className="flex items-center justify-between gap-3 px-3 py-1.5"
            key={name}
          >
            {SHORTCUT_NAMES[name]}
            <Button
              aria-label={`${SHORTCUT_NAMES[name]} : ${shortcuts[name]}`}
              aria-pressed={recorded === name}
              className="font-mono"
              onBlur={() => setRecorded(null)}
              onClick={() => {
                setRefusal(null)
                setRecorded(name)
              }}
              size="xs"
              variant="outline"
            >
              {recorded === name ? "…" : shortcuts[name]}
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  )
}

function Section(props: { title: string; children: ReactNode }) {
  return (
    <section aria-label={props.title} className="flex flex-col gap-3">
      <h2 className="font-medium">{props.title}</h2>
      {props.children}
    </section>
  )
}

function Row(props: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-8 items-center gap-2">
      <span className="flex-1">{props.label}</span>
      {props.children}
    </div>
  )
}

function Check(props: {
  checked: boolean
  onChange: (checked: boolean) => void
  children: string
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: la case est dans le libellé
    <label className="flex items-center gap-2">
      <Checkbox
        checked={props.checked}
        onCheckedChange={(checked) => props.onChange(checked)}
      />
      {props.children}
    </label>
  )
}

function Choice<T extends string | number>(props: {
  label: string
  value: T
  options: [T, string][]
  onChange: (value: T) => void
}) {
  return (
    <Row label={props.label}>
      <RadioGroup
        aria-label={props.label}
        onValueChange={(value) => props.onChange(value as T)}
        render={<SegmentedControl />}
        value={props.value}
      >
        {props.options.map(([value, name]) => (
          <SegmentedControlItem
            key={value}
            render={<Radio.Root value={value} />}
          >
            {name}
          </SegmentedControlItem>
        ))}
      </RadioGroup>
    </Row>
  )
}
