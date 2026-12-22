import {
  ActivityIcon,
  ArchiveIcon,
  BellIcon,
  BookmarkIcon,
  BotIcon,
  BoxesIcon,
  BoxIcon,
  BriefcaseIcon,
  BugIcon,
  Building2Icon,
  CableIcon,
  CameraIcon,
  ChartLineIcon,
  CloudIcon,
  CodeIcon,
  CoffeeIcon,
  ContainerIcon,
  CpuIcon,
  DatabaseIcon,
  EthernetPortIcon,
  FactoryIcon,
  FilmIcon,
  FlameIcon,
  FlaskConicalIcon,
  FolderCodeIcon,
  FolderCogIcon,
  FolderGit2Icon,
  FolderHeartIcon,
  FolderIcon,
  FolderLockIcon,
  Gamepad2Icon,
  GaugeIcon,
  GhostIcon,
  GitBranchIcon,
  GlobeIcon,
  GraduationCapIcon,
  HardDriveIcon,
  HeartIcon,
  HospitalIcon,
  HouseIcon,
  ImageIcon,
  KeyRoundIcon,
  LaptopIcon,
  LayersIcon,
  LeafIcon,
  LockIcon,
  type LucideIcon,
  MailIcon,
  MonitorIcon,
  MusicIcon,
  NetworkIcon,
  PackageIcon,
  PrinterIcon,
  RadioTowerIcon,
  RocketIcon,
  RouterIcon,
  ServerCogIcon,
  ServerIcon,
  SettingsIcon,
  ShieldIcon,
  SmartphoneIcon,
  SquareTerminalIcon,
  StarIcon,
  StoreIcon,
  TagIcon,
  TvIcon,
  UserIcon,
  UsersIcon,
  WebhookIcon,
  WifiIcon,
  WorkflowIcon,
  WrenchIcon,
  ZapIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxList,
  ComboboxPopup,
  ComboboxPrimitive,
  ComboboxRow,
  ComboboxTrigger,
} from "@/components/ui/combobox"

type Choice = { id: string; label: string; Icon: LucideIcon }

/** Les identifiants sont enregistrés avec les sessions : ne pas les renommer. */
const CHOICES: Choice[] = (
  [
    ["server", "Serveur", ServerIcon],
    ["folder", "Dossier", FolderIcon],
    ["folder-git", "Dossier Git", FolderGit2Icon],
    ["folder-code", "Dossier de code", FolderCodeIcon],
    ["folder-cog", "Dossier technique", FolderCogIcon],
    ["folder-lock", "Dossier protégé", FolderLockIcon],
    ["folder-heart", "Dossier favori", FolderHeartIcon],
    ["archive", "Archive", ArchiveIcon],
    ["server-cog", "Serveur d'administration", ServerCogIcon],
    ["database", "Base de données", DatabaseIcon],
    ["container", "Conteneur Docker", ContainerIcon],
    ["box", "Machine virtuelle", BoxIcon],
    ["boxes", "Hyperviseur, grappe", BoxesIcon],
    ["hard-drive", "Disque, NAS", HardDriveIcon],
    ["cloud", "Cloud", CloudIcon],
    ["cpu", "Processeur", CpuIcon],
    ["terminal", "Terminal", SquareTerminalIcon],
    ["monitor", "Écran", MonitorIcon],
    ["laptop", "Portable", LaptopIcon],
    ["smartphone", "Téléphone", SmartphoneIcon],
    ["tv", "Télévision", TvIcon],
    ["camera", "Caméra", CameraIcon],
    ["printer", "Imprimante", PrinterIcon],
    ["gamepad", "Jeu", Gamepad2Icon],
    ["network", "Réseau", NetworkIcon],
    ["router", "Routeur, passerelle", RouterIcon],
    ["ethernet", "Commutateur, port Ethernet", EthernetPortIcon],
    ["cable", "Câble", CableIcon],
    ["wifi", "Wi-Fi", WifiIcon],
    ["antenna", "Antenne", RadioTowerIcon],
    ["globe", "Web", GlobeIcon],
    ["mail", "Messagerie", MailIcon],
    ["shield", "Sécurité, pare-feu", ShieldIcon],
    ["lock", "Cadenas", LockIcon],
    ["key", "Clé", KeyRoundIcon],
    ["user", "Personne", UserIcon],
    ["users", "Équipe", UsersIcon],
    ["house", "Maison", HouseIcon],
    ["building", "Entreprise", Building2Icon],
    ["briefcase", "Travail", BriefcaseIcon],
    ["factory", "Usine, production", FactoryIcon],
    ["store", "Boutique", StoreIcon],
    ["hospital", "Hôpital", HospitalIcon],
    ["school", "Formation", GraduationCapIcon],
    ["git", "Branche Git", GitBranchIcon],
    ["code", "Code", CodeIcon],
    ["workflow", "Flux, intégration continue", WorkflowIcon],
    ["webhook", "Webhook, API", WebhookIcon],
    ["flask", "Test, laboratoire", FlaskConicalIcon],
    ["bug", "Débogage", BugIcon],
    ["rocket", "Déploiement", RocketIcon],
    ["package", "Paquet", PackageIcon],
    ["wrench", "Maintenance", WrenchIcon],
    ["settings", "Réglages", SettingsIcon],
    ["activity", "Supervision", ActivityIcon],
    ["gauge", "Performance", GaugeIcon],
    ["chart", "Statistiques", ChartLineIcon],
    ["bell", "Alerte", BellIcon],
    ["bot", "Robot, IA", BotIcon],
    ["zap", "Éclair", ZapIcon],
    ["flame", "Critique, feu", FlameIcon],
    ["layers", "Couches", LayersIcon],
    ["tag", "Étiquette", TagIcon],
    ["bookmark", "Marque-page", BookmarkIcon],
    ["star", "Étoile", StarIcon],
    ["heart", "Cœur", HeartIcon],
    ["film", "Vidéo", FilmIcon],
    ["music", "Musique", MusicIcon],
    ["image", "Image", ImageIcon],
    ["coffee", "Café", CoffeeIcon],
    ["leaf", "Feuille", LeafIcon],
    ["ghost", "Fantôme", GhostIcon],
  ] as const
).map(([id, label, Icon]) => ({ id, label, Icon }))

const BY_ID = new Map(CHOICES.map((choice) => [choice.id, choice]))

type Kind = "server" | "folder"

/** Sans icône choisie, ou avec celle d'une version plus récente : l'icône par défaut. */
const find = (id: string, kind: Kind) =>
  BY_ID.get(id) ?? (BY_ID.get(kind) as Choice)

export function ItemIcon(props: { icon: string; kind: Kind }) {
  const { Icon } = find(props.icon, props.kind)
  return <Icon className="size-3.5 shrink-0 text-muted-foreground" />
}

const COLUMNS = 8

export function IconPicker(props: {
  icon: string
  kind: Kind
  onChange: (icon: string) => void
}) {
  const current = find(props.icon, props.kind)
  return (
    <Combobox
      autoHighlight
      grid
      items={CHOICES}
      onValueChange={(choice) => choice && props.onChange(choice.id)}
      value={current}
    >
      <ComboboxTrigger
        aria-label="Icône"
        render={<Button size="icon" variant="outline" />}
        title={`Icône : ${current.label}`}
      >
        <current.Icon />
      </ComboboxTrigger>
      <ComboboxPopup aria-label="Choisir une icône">
        <div className="border-b p-2">
          <ComboboxInput
            aria-label="Rechercher une icône"
            placeholder="Rechercher une icône"
            showTrigger={false}
          />
        </div>
        <ComboboxEmpty>Aucune icône.</ComboboxEmpty>
        <ComboboxList>
          <Rows />
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  )
}

function Rows() {
  const found = ComboboxPrimitive.useFilteredItems<Choice>()
  const rows = Array.from(
    { length: Math.ceil(found.length / COLUMNS) },
    (_, row) => found.slice(row * COLUMNS, (row + 1) * COLUMNS),
  )
  return rows.map((row) => (
    <ComboboxRow className="flex" key={row[0]?.id}>
      {row.map((choice) => (
        <ComboboxPrimitive.Item
          aria-label={choice.label}
          className="grid size-8 cursor-pointer place-items-center rounded-md outline-none data-highlighted:bg-accent data-selected:text-primary"
          key={choice.id}
          title={choice.label}
          value={choice}
        >
          <choice.Icon className="size-4" />
        </ComboboxPrimitive.Item>
      ))}
    </ComboboxRow>
  ))
}
