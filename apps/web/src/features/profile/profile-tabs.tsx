import { type NavTab, NavTabs } from '@/components/nav-tabs';

const TABS: NavTab[] = [
  { to: '.', label: 'Posts', end: true },
  { to: 'followers', label: 'Followers' },
  { to: 'following', label: 'Following' },
  { to: 'badges', label: 'Badges' },
];

export function ProfileTabs() {
  return <NavTabs label="Profile sections" tabs={TABS} />;
}
