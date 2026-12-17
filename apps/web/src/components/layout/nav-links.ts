import {
  ActivityIcon,
  BellIcon,
  ChessKnightIcon,
  CompassIcon,
  HomeIcon,
  type LucideIcon,
  MessageCircleIcon,
  UsersIcon,
} from 'lucide-react';

export type NavLinkItem = { to: string; label: string; icon: LucideIcon; end?: boolean };

export const NAV_LINKS: NavLinkItem[] = [
  { to: '/', label: 'Home', icon: HomeIcon, end: true },
  { to: '/explore', label: 'Explore', icon: CompassIcon },
  { to: '/users', label: 'People', icon: UsersIcon },
  { to: '/activity', label: 'Activity', icon: ActivityIcon },
  { to: '/notifications', label: 'Notifications', icon: BellIcon },
  { to: '/messages', label: 'Messages', icon: MessageCircleIcon },
  { to: '/games', label: 'Games', icon: ChessKnightIcon },
];
