import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { Logo } from '@/components/logo';
import { ThemeToggle } from '@/components/layout/theme-toggle';
import { usePageTitle } from '@/lib/use-page-title';

type AuthLayoutProps = {
  title: string;
  subtitle: string;
  children: ReactNode;
  /** Link to the other auth page. */
  footer: ReactNode;
};

/**
 * Sign in / sign up: the form on a card, next to the brand's poster (under it below `lg`).
 * The poster is a drawing placed by the stylesheet (`.auth-poster` in `index.css`) and purely
 * visual, so nothing in it is required to use the page.
 */
export function AuthLayout({ title, subtitle, children, footer }: AuthLayoutProps) {
  usePageTitle(title);
  return (
    <div className="auth-page">
      <div className="auth-main">
        <div className="auth-card bg-card space-y-7 rounded-lg border px-5 pt-3.5 pb-5 lg:px-10 lg:pt-8 lg:pb-7">
          <header className="flex items-center justify-between">
            <Logo />
            {/* The icon, not the button's box, lines up with the fields' right edge. */}
            <div className="-mr-2">
              <ThemeToggle />
            </div>
          </header>
          <main className="space-y-7">
            <div className="space-y-1.5">
              <h1 id="auth-title" tabIndex={-1} className="text-3xl font-semibold tracking-tight">
                {title}
              </h1>
              <p className="text-muted-foreground text-sm/6">{subtitle}</p>
            </div>
            {children}
            <div className="space-y-3.5">
              <p className="text-muted-foreground text-center text-sm">{footer}</p>
              <p className="text-muted-foreground text-center text-xs">
                <Link
                  to="/privacy"
                  className="hover:text-foreground underline-offset-4 hover:underline"
                >
                  Privacy notice
                </Link>
                {' · '}
                <Link
                  to="/terms"
                  className="hover:text-foreground underline-offset-4 hover:underline"
                >
                  Terms of use
                </Link>
              </p>
            </div>
          </main>
        </div>
      </div>
      <aside aria-hidden="true" className="auth-poster">
        <p className="auth-poster-line">Posts, people and messages in one place.</p>
      </aside>
    </div>
  );
}
