import { listedRole } from './admin-role.js';

describe('listedRole', () => {
  const list = ['owner@example.com'];
  const confirmed = new Date('2026-12-18T10:00:00Z');

  it('makes a listed, confirmed address an admin, whatever its case', () => {
    expect(listedRole(list, { email: 'owner@example.com', emailVerifiedAt: confirmed })).toBe(
      'admin',
    );
    expect(listedRole(list, { email: 'Owner@Example.com', emailVerifiedAt: confirmed })).toBe(
      'admin',
    );
  });

  it('leaves a listed address that was never confirmed a member', () => {
    expect(listedRole(list, { email: 'owner@example.com', emailVerifiedAt: null })).toBe('member');
  });

  it('makes every other address a member', () => {
    expect(listedRole(list, { email: 'someone@example.com', emailVerifiedAt: confirmed })).toBe(
      'member',
    );
  });

  it('says nothing while the list is empty', () => {
    expect(listedRole([], { email: 'owner@example.com', emailVerifiedAt: confirmed })).toBeNull();
  });
});
