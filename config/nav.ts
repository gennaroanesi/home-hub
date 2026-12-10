// Single source of truth for app navigation. The sidebar renders these
// sections; anything that needs "where can I go" (dashboard shortcuts,
// command palette later) should read from here rather than keep its
// own list.

import type { IconType } from "react-icons";
import { FINANCE_GROUPS } from "./finance-nav";
import {
  FaCalendarWeek,
  FaHome,
  FaComments,
  FaTasks,
  FaShoppingCart,
  FaCalendarAlt,
  FaPlane,
  FaCheckSquare,
  FaPaperclip,
  FaStickyNote,
  FaBell,
  FaHeartbeat,
  FaImages,
  FaFolder,
  FaSmile,
  FaLightbulb,
  FaVideo,
  FaFileAlt,
  FaUsers,
  FaAddressBook,
  FaChartBar,
  FaCog,
  FaLock,
  FaBoxOpen,
  FaFileInvoiceDollar,
  FaMap,
  FaTshirt,
  FaMapMarkerAlt,
} from "react-icons/fa";

export interface NavLink {
  name: string;
  href: string;
  icon: IconType;
  coming?: boolean;
  // Active only on this exact path, not its children (/finance would
  // otherwise light up on every finance page).
  exact?: boolean;
  /** Also active on these routes and their children (a group's other pages). */
  activeOn?: string[];
}

export interface NavSection {
  // Omitted for the top, unlabeled section (Home, Janet, Week planner).
  label?: string;
  items: NavLink[];
}

export const NAV_SECTIONS: NavSection[] = [
  {
    items: [
      { name: "Home", href: "/", icon: FaHome },
      { name: "Janet", href: "/agent", icon: FaComments },
      { name: "Week planner", href: "/week", icon: FaCalendarWeek },
    ],
  },
  {
    label: "To-do",
    items: [
      { name: "Tasks", href: "/tasks", icon: FaTasks },
      { name: "Shopping", href: "/shopping", icon: FaShoppingCart },
      { name: "Checklists", href: "/checklists", icon: FaCheckSquare },
      { name: "Reminders", href: "/reminders", icon: FaBell },
    ],
  },
  {
    label: "Events",
    items: [
      { name: "Calendar", href: "/calendar", icon: FaCalendarAlt },
      { name: "Trips", href: "/trips", icon: FaPlane },
    ],
  },
  {
    label: "People",
    items: [
      { name: "Health", href: "/health", icon: FaHeartbeat },
      { name: "Household", href: "/admin/people", icon: FaUsers },
      { name: "Contacts", href: "/contacts", icon: FaAddressBook },
      { name: "Places", href: "/places", icon: FaMapMarkerAlt },
    ],
  },
  {
    label: "Home",
    items: [
      { name: "Map", href: "/map", icon: FaMap },
      { name: "Devices", href: "/devices", icon: FaLightbulb },
      { name: "Cameras", href: "/cameras", icon: FaVideo },
      { name: "Inventory", href: "/inventory", icon: FaBoxOpen },
      { name: "Invoices", href: "/invoices", icon: FaFileInvoiceDollar },
      { name: "Wardrobe", href: "/wardrobe", icon: FaTshirt },
    ],
  },
  {
    // One entry per group; each finance page shows its group's pages as tabs (config/finance-nav.ts).
    label: "Finance",
    items: FINANCE_GROUPS.map((g) => ({
      name: g.name,
      href: g.pages[0].href,
      icon: g.icon,
      exact: g.key === "overview",
      activeOn: g.key === "overview" ? [] : [...g.pages.map((p) => p.href), ...(g.also ?? [])],
    })),
  },
  {
    label: "Files",
    items: [
      { name: "Documents", href: "/documents", icon: FaFileAlt },
      { name: "Artifacts", href: "/notes", icon: FaStickyNote },
      { name: "Attachments", href: "/attachments", icon: FaPaperclip },
    ],
  },
  {
    label: "Media",
    items: [
      { name: "Photos", href: "/photos", icon: FaImages },
      { name: "Albums", href: "/albums", icon: FaFolder },
      { name: "Faces", href: "/admin/faces", icon: FaSmile },
    ],
  },
];

// Pinned to the bottom of the sidebar, above Sign out.
export const ACCOUNT_LINKS: NavLink[] = [
  { name: "Settings", href: "/admin/settings", icon: FaCog },
  { name: "Calendar feeds", href: "/admin/calendar-feeds", icon: FaCalendarAlt },
  { name: "Security", href: "/security", icon: FaLock },
  { name: "Usage", href: "/admin/usage", icon: FaChartBar },
];

// Active when on the page itself or one of its children (/trips/[id]).
// "/" only matches exactly, or it'd light up everywhere.
export function isNavActive(href: string, pathname: string, exact = false, activeOn: string[] = []): boolean {
  if (activeOn.some((h) => pathname === h || pathname.startsWith(`${h}/`))) return true;
  if (href === "/" || exact) return pathname === href;
  return pathname === href || pathname.startsWith(`${href}/`);
}
