import { Business, MemberRole } from './models';

/**
 * Which business to open for a signed-in person. Their own finished books come first,
 * then a business they were invited to, then their own unfinished setup. (A person who
 * is both an owner and an assistant sees their own books; switching is not built.)
 */
export function pickBusiness(userId: string, visible: Business[]): Business | null {
  return (
    visible.find((b) => b.owner_id === userId && b.setup_completed_at) ??
    visible.find((b) => b.owner_id !== userId) ??
    visible.find((b) => b.owner_id === userId) ??
    null
  );
}

export function roleIn(userId: string | undefined, business: Business | null): MemberRole | null {
  if (!userId || !business) return null;
  return business.owner_id === userId ? 'owner' : 'assistant';
}

export const ROLE_LABEL: Record<MemberRole, string> = {
  owner: 'Owner',
  assistant: 'Assistant',
};

/** Invitations match on a lower-case address, so store it that way. */
export function normalizeEmail(input: string): string {
  return input.trim().toLowerCase();
}

export function isEmail(input: string): boolean {
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(input);
}

/** Why an address can't be invited, or '' when it can. */
export function inviteProblem(input: string, ownerEmail: string | null, taken: string[]): string {
  const email = normalizeEmail(input);
  if (!email) return 'Enter an email address';
  if (!isEmail(email)) return 'That doesn’t look like an email address';
  if (email === normalizeEmail(ownerEmail ?? '')) return 'That is your own address';
  if (taken.map(normalizeEmail).includes(email))
    return 'That person already has access or an open invitation';
  return '';
}
