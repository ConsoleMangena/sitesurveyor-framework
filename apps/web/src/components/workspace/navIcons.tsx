import { BrandMark } from "@/components/brand/BrandMark.tsx";
import RustLogo from "@/features/workbench/RustLogo.tsx";
import {
  Activity,
  Bell,
  Boxes,
  Briefcase,
  Building2,
  CalendarDays,
  ClipboardList,
  Clock,
  CreditCard,
  FileText,
  FolderOpen,
  FolderTree,
  Gauge,
  GraduationCap,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  type LucideIcon,
  MessageSquare,
  Package,
  Satellite,
  Settings,
  Shield,
  Truck,
  User,
  UserPlus,
  Users,
  BarChart3,
} from "lucide-react";

/**
 * Maps the string icon keys used by `WorkspaceNavItem.icon` to Lucide icons.
 *
 * Keeping the map here (rather than inline SVG per icon) means the sidebar,
 * the command palette and any future surface all render the same glyph.
 */
const NAV_ICONS: Record<string, LucideIcon> = {
  dashboard: LayoutDashboard,
  chat: MessageSquare,
  calendar: CalendarDays,
  clock: Clock,
  folder: FolderOpen,
  "file-manager": FolderTree,
  document: FileText,
  billing: CreditCard,
  report: BarChart3,
  people: Users,
  "person-plus": UserPlus,
  person: User,
  briefcase: Briefcase,
  asset: Package,
  shield: Shield,
  "admin-grid": LayoutGrid,
  activity: Activity,
  users: Users,
  building: Building2,
  clipboard: ClipboardList,
  key: KeyRound,
  notifications: Bell,
  settings: Settings,
  gauge: Gauge,
  boxes: Boxes,
  satellite: Satellite,
  academy: GraduationCap,
  truck: Truck,
};

/** The glyph for a workspace nav item, keyed by `WorkspaceNavItem.icon`. */
export function NavIcon({ icon }: { icon: string }) {
  if (icon === "bot") {
    // SiteSurveyor agent brand mark — the official logo instead of a glyph.
    return <BrandMark className="size-4 shrink-0" />;
  }

  if (icon === "sandbox") {
    // The Sandbox's own mark — the engine logo it opens, not a glyph. It is
    // decorative here: the row's label already says "Sandbox", and a satellite
    // would name the wrong thing (the admin's EO Surveys keep that one).
    return <RustLogo className="size-4" label="" />;
  }

  const Icon = NAV_ICONS[icon] ?? LayoutDashboard;
  return <Icon className="size-4" aria-hidden="true" />;
}
