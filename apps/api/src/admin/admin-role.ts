type Role = 'member' | 'admin';

/**
 * The role `ADMIN_EMAILS` gives an account (ADR 0016, ADR 0033): admin when its address is on the
 * list **and confirmed**, member otherwise. The list names inboxes, and only a confirmed address
 * proves one: an address anybody may type into the registration form proves nothing. Null while
 * the list is empty, which leaves the roles as they are (the seed's, for one).
 *
 * Startup applies it to everyone (`AdminService.onApplicationBootstrap`, the same rule in SQL),
 * every sign-in and every confirmed change of address to the account in question.
 */
export function listedRole(
  adminEmails: readonly string[],
  account: { email: string; emailVerifiedAt: Date | null },
): Role | null {
  if (adminEmails.length === 0) return null;
  return account.emailVerifiedAt !== null && adminEmails.includes(account.email.toLowerCase())
    ? 'admin'
    : 'member';
}
