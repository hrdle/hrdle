import type { HerdrIntegrationIssue } from '../../../shared/types';
import { getRexIntegrationIssues, installRexIntegrations } from './rex/rex-integrations';

// The dashboard polls often, and each read stats several agents' config files.
const CACHE_MS = 60_000;

let cached: { at: number; value: HerdrIntegrationIssue[] | undefined } | null = null;

/** Undefined when the list could not be read: say nothing rather than guess. */
export async function getIntegrationIssues(): Promise<HerdrIntegrationIssue[] | undefined> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  const value = await getRexIntegrationIssues().catch(() => undefined);
  cached = { at: Date.now(), value };
  return value;
}

/** Install every integration that currently needs it. */
export async function installIntegrationIssues(): Promise<{
  installed: string[];
  failed: { target: string; error: string }[];
}> {
  cached = null;
  const result = await installRexIntegrations();
  cached = null;
  return result;
}
