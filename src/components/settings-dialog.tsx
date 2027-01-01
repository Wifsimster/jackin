import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import { Tabs } from "@base-ui/react/tabs"
import { MinusIcon, PlusIcon } from "lucide-react"
import { type ReactNode, useEffect, useEffectEvent, useState } from "react"
import { AboutPanel } from "@/components/about-panel"
import { SuggestInput } from "@/components/suggest-input"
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
  SegmentedControl,
  SegmentedControlItem,
} from "@/components/ui/segmented-control"
import { Switch } from "@/components/ui/switch"
import { type Agents, agentConfig, claudeCommand } from "@/lib/agents"
import { writeClipboard } from "@/lib/backend"
import { FONT_SIZES, fontFamily, type Settings, themeOf } from "@/lib/settings"
import {
  isModifier,
  pressedKeys,
  refuseShortcut,
  SHORTCUT_NAMES,
  type Shortcut,
} from "@/lib/shortcuts"
import { THEMES, type ThemeName } from "@/lib/themes"

/** La première est fournie avec JackIn, les autres avec Windows. */
const FONTS = [
  "JetBrains Mono",
  "Cascadia Mono",
  "Cascadia Code",
  "Consolas",
  "Courier New",
  "Lucida Console",
]
const TABS = [
  "Terminal",
  "Comportement",
  "Raccourcis",
  "Agents",
  "À propos",
] as const
export type SettingsTab = (typeof TABS)[number]
const NUMBER = new Intl.NumberFormat("fr")

type Props = {
  settings: Settings
  onChange: (part: Partial<Settings>) => void
}

/** Chaque réglage s'applique tout de suite, y compris aux terminaux ouverts. */
export function SettingsDialog(
  props: Props & {
    /** Onglet montré à l'ouverture. */
    tab: SettingsTab
    portable: boolean
    agents: Agents
    onHistory: () => void
    onReset: () => void
    onClose: () => void
  },
) {
  const { settings, onChange } = props
  const [tab, setTab] = useState(props.tab)
  return (
    <Dialog onOpenChange={(open) => !open && props.onClose()} open>
      <DialogPopup className="max-w-xl" closeProps={{ "aria-label": "Fermer" }}>
        <DialogHeader>
          <DialogTitle>Réglages</DialogTitle>
          <DialogDescription>
            Chaque changement s'applique tout de suite.
          </DialogDescription>
        </DialogHeader>
        <Tabs.Root
          className="flex min-h-0 flex-col"
          onValueChange={setTab}
          // Hauteur fixe : les boutons ne bougent pas d'un onglet à l'autre.
          style={{ height: "30rem" }}
          value={tab}
        >
          <Tabs.List className="mx-6 mb-4 w-auto" render={<SegmentedControl />}>
            {TABS.map((tab) => (
              <SegmentedControlItem
                className="flex-1"
                key={tab}
                render={<Tabs.Tab value={tab} />}
              >
                {tab}
              </SegmentedControlItem>
            ))}
          </Tabs.List>
          <DialogPanel className="text-sm">
            <Tabs.Panel className="outline-none" value="Terminal">
              <Look onChange={onChange} settings={settings} />
            </Tabs.Panel>
            <Tabs.Panel className="outline-none" value="Comportement">
              <Behavior onChange={onChange} settings={settings} />
            </Tabs.Panel>
            <Tabs.Panel className="outline-none" value="Raccourcis">
              <Keys onChange={onChange} settings={settings} />
            </Tabs.Panel>
            <Tabs.Panel className="outline-none" value="Agents">
              <AgentAccess
                agents={props.agents}
                onChange={onChange}
                onHistory={props.onHistory}
                settings={settings}
              />
            </Tabs.Panel>
            <Tabs.Panel className="outline-none" value="À propos">
              <AboutPanel portable={props.portable} />
            </Tabs.Panel>
          </DialogPanel>
        </Tabs.Root>
        <DialogFooter>
          {tab !== "À propos" && (
            <Button onClick={props.onReset} variant="ghost">
              Tout rétablir
            </Button>
          )}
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
    <div className="flex flex-col gap-4">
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
      <Rows>
        <Choice
          label="Couleurs"
          onChange={(theme) => onChange({ theme })}
          options={(Object.keys(THEMES) as ThemeName[]).map((theme) => [
            theme,
            THEMES[theme].name,
          ])}
          value={settings.theme}
        />
        <Row
          hint="Choisis-la, ou écris le nom d'une police installée."
          label="Police"
        >
          <div className="w-52">
            <SuggestInput
              label="Police"
              onChange={(font) => onChange({ font })}
              options={FONTS}
              placeholder={FONTS[0]}
              styleOf={(font) => ({ fontFamily: fontFamily({ font }) })}
              value={settings.font}
            />
          </div>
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
        <Toggle
          checked={settings.cursorBlink}
          onChange={(cursorBlink) => onChange({ cursorBlink })}
        >
          Faire clignoter le curseur
        </Toggle>
      </Rows>
    </div>
  )
}

function Behavior({ settings, onChange }: Props) {
  return (
    <Rows>
      <Toggle
        checked={settings.copyOnSelect}
        onChange={(copyOnSelect) => onChange({ copyOnSelect })}
      >
        Copier le texte dès qu'il est sélectionné à la souris
      </Toggle>
      <Toggle
        checked={settings.reconnect}
        onChange={(reconnect) => onChange({ reconnect })}
      >
        Se reconnecter automatiquement après une coupure
      </Toggle>
      <Toggle
        checked={settings.restoreTabs}
        onChange={(restoreTabs) => onChange({ restoreTabs })}
      >
        Reconnecter au lancement les sessions ouvertes la dernière fois
      </Toggle>
      <Choice
        label="Lignes gardées par terminal"
        onChange={(scrollback) => onChange({ scrollback })}
        options={[1000, 10_000, 50_000].map((n) => [n, NUMBER.format(n)])}
        value={settings.scrollback}
      />
    </Rows>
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
    <div className="flex flex-col gap-3">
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
    </div>
  )
}

function AgentAccess({
  settings,
  onChange,
  onHistory,
  agents: { access, error, renew },
}: Props & { agents: Agents; onHistory: () => void }) {
  const [status, setStatus] = useState("")
  const copy = (text: string, done: string) => () =>
    void writeClipboard(text).then(
      () => setStatus(done),
      (reason) => setStatus(String(reason)),
    )
  return (
    <div className="flex flex-col gap-3">
      <Rows>
        <Toggle
          checked={settings.agents}
          onChange={(agents) => {
            setStatus("")
            onChange({ agents })
          }}
        >
          Laisser les agents de ce PC se servir de JackIn (MCP)
        </Toggle>
        {settings.agents && access && (
          <>
            <Row
              hint="À coller une fois dans un terminal de ce PC."
              label="Claude Code"
            >
              <Button
                onClick={copy(claudeCommand(access), "Commande copiée.")}
                size="sm"
                variant="outline"
              >
                Copier la commande
              </Button>
            </Row>
            <Row hint={access.url} label="Autre agent">
              <Button
                onClick={copy(agentConfig(access), "Configuration copiée.")}
                size="sm"
                variant="outline"
              >
                Copier la configuration
              </Button>
            </Row>
            <Row
              hint="Les agents déjà réglés n'entreront plus : il faudra recopier."
              label="Jeton d'accès"
            >
              <Button
                onClick={() => {
                  renew()
                  setStatus("Jeton changé.")
                }}
                size="sm"
                variant="outline"
              >
                Changer
              </Button>
            </Row>
          </>
        )}
        <Row
          hint="Tout ce que les agents ont fait dans JackIn."
          label="Historique"
        >
          <Button onClick={onHistory} size="sm" variant="outline">
            Voir l'historique
          </Button>
        </Row>
      </Rows>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-muted-foreground text-xs">
        <li>
          Un agent voit la liste de tes serveurs, leurs mesures et ce
          qu'affichent les terminaux ouverts. Ce qu'il lit part chez son
          fournisseur.
        </li>
        <li>
          Il exécute ses commandes sur les sessions ouvertes, avec tes droits et
          sans te demander ton accord.
        </li>
        <li>Il ne reçoit jamais tes mots de passe ni tes clés.</li>
      </ul>
      <p aria-live="polite" className="min-h-5">
        {settings.agents && error ? (
          <span className="text-destructive-foreground">{error}</span>
        ) : (
          status
        )}
      </p>
    </div>
  )
}

const Rows = (props: { children: ReactNode }) => (
  <div className="divide-y rounded-lg border">{props.children}</div>
)

const rowClass = "flex min-h-12 items-center gap-2 px-3 py-2"

function Row(props: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className={rowClass}>
      <div className="flex-1">
        {props.label}
        {props.hint && (
          <p className="text-muted-foreground text-xs">{props.hint}</p>
        )}
      </div>
      {props.children}
    </div>
  )
}

function Toggle(props: {
  checked: boolean
  onChange: (checked: boolean) => void
  children: string
}) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: l'interrupteur est dans le libellé
    <label className={`${rowClass} cursor-pointer`}>
      <span className="flex-1">{props.children}</span>
      <Switch
        checked={props.checked}
        onCheckedChange={(checked) => props.onChange(checked)}
      />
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
