import { House, Sparkles, Workflow, Package, CreditCard, Layers3, Users, ClipboardList, ChartNoAxesCombined, FileClock, Settings2 } from 'lucide-react'

export const sections = [
  { slug: '', label: 'Overview', icon: House, group: 'Workspace', description: "Don't navigate the web. Command it." },
  { slug: 'intent', label: 'Intent Command Center', icon: Sparkles, group: 'Workspace', description: 'Turn an objective into a verifiable sequence of actions.' },
  { slug: 'workflows', label: 'Workflow Studio', icon: Workflow, group: 'Workspace', description: 'Inspect dependencies, execution history, and recovery.' },
  { slug: 'orders', label: 'Orders', icon: Package, group: 'Operations', description: 'Review orders, payment status, and fulfillment.' },
  { slug: 'transactions', label: 'Transactions', icon: CreditCard, group: 'Operations', description: 'Analyze payments and investigate failures.' },
  { slug: 'inventory', label: 'Inventory', icon: Layers3, group: 'Operations', description: 'Track stock thresholds and coordinate replenishment.' },
  { slug: 'customers', label: 'Customers', icon: Users, group: 'Operations', description: 'Explore customer profiles and account activity.' },
  { slug: 'tasks', label: 'Tasks', icon: ClipboardList, group: 'Operations', description: 'Manage manual tasks and work created by IntentOS.' },
  { slug: 'reports', label: 'Reports & Analytics', icon: ChartNoAxesCombined, group: 'Intelligence', description: 'Measure business performance and workflow efficiency.' },
  { slug: 'audit', label: 'Audit History', icon: FileClock, group: 'Intelligence', description: 'Trace permission decisions, state changes, and verification.' },
  { slug: 'settings', label: 'Settings & Permissions', icon: Settings2, group: 'System', description: 'Manage preferences, integrations, and role access.' },
] as const

export type Section = typeof sections[number]['slug']
export const suggestions = [
  "Investigate today's failed payments.",
  "Generate last month's sales report.",
  'Find low-stock products and create restocking tasks.',
  'Show pending orders requiring attention.',
]
