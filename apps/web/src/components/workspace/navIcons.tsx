/* eslint-disable react-refresh/only-export-components -- icon lookup helper, not a fast-refresh component module */
import type { ReactNode } from "react";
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
  ShoppingBag,
  Store,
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
  marketplace: Store,
  shopping: ShoppingBag,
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

export function getNavIcon(icon: string): ReactNode {
  if (icon === "bot") {
    // SiteSurveyor agent brand mark — the official logo instead of a glyph.
    return (
      <img
        src="/logo.svg"
        alt=""
        aria-hidden="true"
        className="size-4 shrink-0"
      />
    );
  }

  const Icon = NAV_ICONS[icon] ?? LayoutDashboard;
  return <Icon className="size-4" aria-hidden="true" />;
}
