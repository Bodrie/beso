import { cn } from 'cn';
import { NavLink } from 'react-router';

export type NavTab = { to: string; label: string; end?: boolean };

/** A row of tabs that are addresses: the sections of a profile, the lists of a post. */
export function NavTabs({ label, tabs }: { label: string; tabs: readonly NavTab[] }) {
  return (
    <nav aria-label={label} className="bg-card flex rounded-xl border p-1 text-sm font-medium">
      {tabs.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          end={tab.end ?? false}
          className={({ isActive }) =>
            cn(
              'flex-1 rounded-lg px-3 py-2 text-center transition-colors',
              isActive
                ? 'bg-accent text-accent-foreground'
                : 'text-muted-foreground hover:text-foreground',
            )
          }
        >
          {tab.label}
        </NavLink>
      ))}
    </nav>
  );
}
