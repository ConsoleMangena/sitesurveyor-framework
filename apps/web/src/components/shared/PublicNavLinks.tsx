import { Link, useLocation } from "react-router-dom";

import {
  Download,
  FileText,
  GraduationCap,
  Home,
  Info,
  LifeBuoy,
  Newspaper,
  Store,
  Truck,
  type LucideIcon,
} from "lucide-react";

const PUBLIC_LINKS: { to: string; label: string; title: string; icon: LucideIcon }[] = [
  { to: "/", label: "Home", title: "SiteSurveyor home", icon: Home },
  { to: "/market", label: "Marketplace", title: "Instruments, people, jobs and training from the market", icon: Store },
  { to: "/transport", label: "Transport", title: "Runs and routes for what you hire or buy", icon: Truck },
  { to: "/academy", label: "Academy", title: "Master SiteSurveyor's modern tools — free modules, quizzes and a verifiable certificate", icon: GraduationCap },
  { to: "/downloads", label: "Desktop", title: "Installers for the native desktop app", icon: Download },
  { to: "/journal", label: "Blogs", title: "Working notes on the product and the trade", icon: Newspaper },
  { to: "/paper", label: "Paper", title: "The preprint manuscript and its Zenodo DOI", icon: FileText },
  { to: "/help", label: "Help", title: "How the workspace works, from sign-in to settlement", icon: LifeBuoy },
  { to: "/about", label: "About", title: "What SiteSurveyor is and how the project fits together", icon: Info },
];

interface PublicNavLinksProps {
  onNavigate?: () => void;
  /** Kept for the mobile disclosure call site; the bar and the flat list now render the same inline row. */
  flat?: boolean;
}

/**
 * Public destinations: every link sits inline in the topbar — no More
 * dropdown. On narrow screens the header swaps this for the same row inside
 * its disclosure panel.
 */
export function PublicNavLinks({ onNavigate }: PublicNavLinksProps) {
  const { pathname } = useLocation();

  const isCurrent = (to: string) =>
    pathname === to || (to !== "/" && pathname.startsWith(`${to}/`));

  return (
    <nav className="public-site-nav" aria-label="Main navigation">
      {PUBLIC_LINKS.map(({ to, label, title, icon: Icon }) => (
        <Link
          key={to}
          to={to}
          title={title}
          aria-label={label}
          className="public-site-nav-link"
          onClick={onNavigate}
          aria-current={isCurrent(to) ? "page" : undefined}
        >
          <Icon aria-hidden="true" />
          <span className="public-site-nav-label">{label}</span>
        </Link>
      ))}
    </nav>
  );
}
