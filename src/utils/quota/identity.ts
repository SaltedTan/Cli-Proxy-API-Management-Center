import type { AuthFileItem } from '@/types';
import { normalizeRecentRequestAuthIndex } from '@/utils/recentRequests';
import { isDevinFile, isPluginQuotaFile } from './validators';

const QUOTA_IDENTITY_SEPARATOR = '\0';

/**
 * Devin and backend quota providers can expose multiple credential identities
 * from one physical file, distinguished by auth_index.
 */
export function getQuotaCacheKey(file: AuthFileItem): string {
  if (!isDevinFile(file) && !isPluginQuotaFile(file)) return file.name;
  const authIndex = normalizeRecentRequestAuthIndex(file.authIndex);
  return `${file.name}${QUOTA_IDENTITY_SEPARATOR}${authIndex ?? ''}`;
}

const readLabelText = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/**
 * "Organization · email" for credentials whose backend entry names an organization,
 * otherwise null. One email can join several organizations, each with its own quota,
 * and their filenames differ only by a hash. The organization leads so that it
 * survives truncation; the email is dropped when the name already contains it, as
 * in the default "<email>'s Organization" of a personal account.
 */
export function getQuotaAccountLabel(file: AuthFileItem): string | null {
  if (isDevinFile(file) || isPluginQuotaFile(file)) return null;
  const organization = readLabelText(file.organizationName);
  if (!organization) return null;
  const email = readLabelText(file.email);
  return email && !organization.toLowerCase().includes(email.toLowerCase())
    ? `${organization} · ${email}`
    : organization;
}

/** Disambiguate same-name cards without ever falling back to account (a secret). */
export function getQuotaDisplayName(file: AuthFileItem): string {
  if (!isDevinFile(file) && !isPluginQuotaFile(file)) {
    return getQuotaAccountLabel(file) ?? file.name;
  }
  const identity = file.email?.trim() || normalizeRecentRequestAuthIndex(file.authIndex);
  return identity ? `${file.name} · ${identity}` : file.name;
}

/** Resolve a cache identity back to the physical filename used by file mutations. */
export function getQuotaCacheFileName(key: string): string {
  const separatorIndex = key.indexOf(QUOTA_IDENTITY_SEPARATOR);
  return separatorIndex === -1 ? key : key.slice(0, separatorIndex);
}
