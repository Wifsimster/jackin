import {
  ArrowDownIcon,
  ArrowUpIcon,
  ClockIcon,
  CpuIcon,
  HardDriveIcon,
  MemoryStickIcon,
  ServerIcon,
  SlidersHorizontalIcon,
  TriangleAlertIcon,
  UserIcon,
} from "lucide-react"
import type { ReactNode } from "react"
import { Button } from "@/components/ui/button"
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu"
import {
  Tooltip,
  TooltipPopup,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import type { Reading } from "@/lib/backend"
import {
  curve,
  duration,
  type Level,
  level,
  load,
  percent,
  rate,
  size,
} from "@/lib/monitor"

const ITEMS = {
  host: "Nom du serveur",
  cpu: "Processeur",
  memory: "Mémoire",
  network: "Réseau",
  disks: "Disques",
  uptime: "Durée de fonctionnement",
  user: "Utilisateur",
}
type Item = keyof typeof ITEMS

export type MonitorSettings = { enabled: boolean; hidden: string[] }

/** Au-delà, les autres disques sont dans la bulle. */
const SHOWN_DISKS = 3

const FILLS: Record<Level, string> = {
  normal: "bg-primary",
  warning: "bg-warning",
  critical: "bg-destructive",
}
const TRACKS: Record<Level, string> = {
  normal: "bg-primary/20",
  warning: "bg-warning/20",
  critical: "bg-destructive/20",
}

type Props = {
  readings: Reading[]
  user: string
  settings: MonitorSettings
  onSettings: (settings: MonitorSettings) => void
  onSettingsClosed: () => void
}

export function MonitorBar(props: Props) {
  const { readings, user, settings } = props
  const last = readings.at(-1)
  const shown = (item: Item) => !settings.hidden.includes(item)
  const toggle = (item: Item, visible: boolean) =>
    props.onSettings({
      ...settings,
      hidden: visible
        ? settings.hidden.filter((hidden) => hidden !== item)
        : [...settings.hidden, item],
    })

  return (
    <section
      aria-label="Moniteur"
      className="flex h-7 shrink-0 items-center border-t bg-card pr-2 pl-3 text-xs tabular-nums"
      // Un clic ici ne doit pas retirer le clavier au terminal.
      onMouseDown={(event) => event.preventDefault()}
    >
      <TooltipProvider delay={200}>
        {/* Ce qui ne tient pas passe à la ligne, donc disparaît en entier plutôt que coupé. */}
        <div className="flex h-7 min-w-0 flex-1 flex-wrap items-center gap-x-3.5 overflow-hidden *:h-7">
          {last ? (
            <Items last={last} readings={readings} shown={shown} user={user} />
          ) : (
            <span className="flex items-center text-muted-foreground">
              Mesures en attente…
            </span>
          )}
        </div>
      </TooltipProvider>
      <Menu>
        <MenuTrigger
          render={
            <Button
              aria-label="Régler le moniteur"
              size="icon-xs"
              variant="ghost"
            />
          }
        >
          <SlidersHorizontalIcon />
        </MenuTrigger>
        <MenuPopup
          align="end"
          finalFocus={() => {
            props.onSettingsClosed()
            return false
          }}
          side="top"
        >
          <MenuGroup>
            <MenuGroupLabel>Afficher</MenuGroupLabel>
            {(Object.keys(ITEMS) as Item[]).map((item) => (
              <MenuCheckboxItem
                checked={shown(item)}
                key={item}
                onCheckedChange={(visible) => toggle(item, visible)}
              >
                {ITEMS[item]}
              </MenuCheckboxItem>
            ))}
          </MenuGroup>
          <MenuSeparator />
          <MenuItem
            onClick={() => props.onSettings({ ...settings, enabled: false })}
          >
            Masquer le moniteur
          </MenuItem>
        </MenuPopup>
      </Menu>
    </section>
  )
}

function Items(props: {
  last: Reading
  readings: Reading[]
  user: string
  shown: (item: Item) => boolean
}) {
  const { last, readings, shown } = props
  const { memory, network, disks } = last
  const cpus = readings.flatMap(({ cpu }) => (cpu === null ? [] : [cpu]))
  const cpu = cpus.at(-1)
  const used = memory.total ? memory.used / memory.total : 0
  return (
    <>
      {shown("host") && last.host && (
        <Metric
          details={
            <Rows
              rows={[
                ["Serveur", last.host],
                ["Système", last.os],
              ]}
            />
          }
          icon={<ServerIcon />}
          label="Hôte"
        >
          <span className="max-w-48 truncate font-medium">{last.host}</span>
        </Metric>
      )}
      {shown("cpu") && (
        <Metric
          details={
            <div className="flex flex-col gap-2">
              <Curve height={56} shares={cpus} width={236} />
              <div className="flex justify-between text-muted-foreground">
                <span>il y a 2 min</span>
                <span>maintenant</span>
              </div>
              <Rows
                rows={[
                  ["Processeur", cpu === undefined ? null : percent(cpu)],
                  ["Maximum", cpus.length ? percent(Math.max(...cpus)) : null],
                  ["Charge 1, 5, 15 min", last.load && load(last.load)],
                  ["Cœurs", last.cores?.toString()],
                ]}
              />
            </div>
          }
          icon={<CpuIcon />}
          label="Processeur"
        >
          <Curve height={14} shares={cpus} width={59} />
          <Value
            className="w-9"
            level={level(cpu ?? 0)}
            text={cpu === undefined ? "—" : percent(cpu)}
          />
        </Metric>
      )}
      {shown("memory") && (
        <Metric
          details={
            <Rows
              rows={[
                ["Mémoire utilisée", `${size(memory.used)}, ${percent(used)}`],
                ["Disponible", size(memory.total - memory.used)],
                ["Total", size(memory.total)],
                [
                  "Swap",
                  memory.swapTotal
                    ? `${size(memory.swapUsed)} / ${size(memory.swapTotal)}`
                    : "aucun",
                ],
              ]}
            />
          }
          icon={<MemoryStickIcon />}
          label="Mémoire"
        >
          <Meter share={used} />
          <Value
            level={level(used)}
            text={`${size(memory.used)} / ${size(memory.total)}`}
          />
        </Metric>
      )}
      {shown("network") && network && (
        <Metric
          details={
            <Rows
              rows={[
                ["Interface", network.interface],
                ["Réception", rate(network.down)],
                ["Envoi", rate(network.up)],
              ]}
            />
          }
          label="Réseau"
        >
          <ArrowDownIcon aria-label="Réception" />
          <span className="w-15">{rate(network.down)}</span>
          <ArrowUpIcon aria-label="Envoi" />
          <span className="w-15">{rate(network.up)}</span>
        </Metric>
      )}
      {shown("disks") &&
        disks.slice(0, SHOWN_DISKS).map((disk, index) => (
          <Metric
            details={
              <Rows
                rows={disks.map((each) => [
                  each.mount,
                  `${size(each.used)} / ${size(each.total)}, ${percent(each.percent / 100)}`,
                ])}
              />
            }
            icon={index === 0 && <HardDriveIcon />}
            key={disk.mount}
            label={`Disque ${disk.mount}`}
          >
            <span className="max-w-28 truncate text-muted-foreground">
              {disk.mount}
            </span>
            <Value
              level={level(disk.percent / 100)}
              text={percent(disk.percent / 100)}
            />
          </Metric>
        ))}
      {shown("uptime") && (
        <Metric
          details={
            <Rows
              rows={[
                [
                  "Démarré le",
                  new Date(Date.now() - last.uptime * 1000).toLocaleString(
                    "fr",
                    { dateStyle: "long", timeStyle: "short" },
                  ),
                ],
              ]}
            />
          }
          icon={<ClockIcon />}
          label="Durée de fonctionnement"
        >
          {duration(last.uptime)}
        </Metric>
      )}
      {shown("user") && (
        <Metric
          details="Utilisateur de cette session"
          icon={<UserIcon />}
          label="Utilisateur"
        >
          <span className="max-w-32 truncate">{props.user}</span>
        </Metric>
      )}
    </>
  )
}

function Metric(props: {
  label: string
  icon?: ReactNode
  details: ReactNode
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        aria-label={props.label}
        className="flex items-center gap-1.5 whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring [&_svg.lucide]:size-3.5 [&_svg.lucide]:shrink-0 [&_svg.lucide]:text-muted-foreground"
        closeOnClick={false}
        // biome-ignore lint/a11y/useSemanticElements: groupe d'une barre d'état, pas un champ
        render={<div role="group" />}
      >
        {props.icon}
        {props.children}
      </TooltipTrigger>
      <TooltipPopup side="top">{props.details}</TooltipPopup>
    </Tooltip>
  )
}

/** La couleur ne suffit pas : au-delà d'un seuil, un symbole la double. */
function Value(props: { text: string; level: Level; className?: string }) {
  return (
    <span className="flex items-center gap-1">
      {props.level !== "normal" && (
        <TriangleAlertIcon
          aria-label={props.level === "critical" ? "Critique" : "Élevé"}
          className={
            props.level === "critical" ? "text-destructive!" : "text-warning!"
          }
        />
      )}
      <span className={props.className}>{props.text}</span>
    </span>
  )
}

function Meter({ share }: { share: number }) {
  const current = level(share)
  return (
    <span
      aria-hidden
      className={`h-1.5 w-12 overflow-hidden rounded-full ${TRACKS[current]}`}
    >
      <span
        className={`block h-full rounded-full ${FILLS[current]}`}
        style={{ width: `${share * 100}%` }}
      />
    </span>
  )
}

function Curve(props: { shares: number[]; width: number; height: number }) {
  const { width, height } = props
  const points = curve(props.shares, { width, height })
  const line = points.map(({ x, y }) => `${x},${y}`).join(" ")
  const [first] = points
  return (
    <svg
      aria-hidden="true"
      className="shrink-0 text-primary"
      height={height}
      width={width}
    >
      <line
        className="stroke-border"
        x2={width}
        y1={height - 0.5}
        y2={height - 0.5}
      />
      {first && (
        <polygon
          fill="currentColor"
          fillOpacity={0.15}
          points={`${first.x},${height} ${line} ${width},${height}`}
        />
      )}
      <polyline
        fill="none"
        points={line}
        stroke="currentColor"
        strokeLinejoin="round"
        strokeWidth={1.5}
      />
    </svg>
  )
}

function Rows(props: { rows: [string, string | null | undefined][] }) {
  return (
    <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-1 tabular-nums">
      {props.rows.map(
        ([name, value]) =>
          value && (
            <div className="contents" key={name}>
              <dt className="text-muted-foreground">{name}</dt>
              <dd className="text-right">{value}</dd>
            </div>
          ),
      )}
    </dl>
  )
}
