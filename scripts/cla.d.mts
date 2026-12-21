export interface ClaUser {
  id: number;
  login: string;
  type?: string;
}
export type ClaApi = (method: string, path: string, body?: unknown, allowed?: number[]) => Promise<unknown>;
export const SIGN_PHRASE: string;
export const BRANCH: string;
export const FILE: string;
export function isSigning(body: string | null | undefined): boolean;
export function contributors(
  pr: { user: ClaUser },
  commits: { sha: string; author: ClaUser | null }[],
  ownerId: number,
): { people: { id: number; login: string }[]; unlinked: string[] };
export function runCla(event: unknown, api: ClaApi, now?: () => string): Promise<{ ok: boolean; missing: string[]; unlinked: string[] }>;
