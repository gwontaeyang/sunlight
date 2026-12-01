import { envKey } from './platform';

const blocked = new Set([
  'SP_SECRETS_DIR', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS',
  'ANTHROPIC_MODEL', 'ANTHROPIC_SMALL_FAST_MODEL', 'CLAUDE_CODE_SUBAGENT_MODEL',
]);

/** Inherited variables and managed settings must leave the subscription identity, endpoint and model intact. */
export function blocksSubscriptionEnv(name: string): boolean {
  const key = envKey(name);
  return blocked.has(key) || key.startsWith('CLAUDE_CODE_USE_') || /^ANTHROPIC_DEFAULT_.*_MODEL$/.test(key);
}

/** Use the same subscription environment for version checks and model calls. */
export function childEnv(env: Record<string, string | undefined>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && !blocksSubscriptionEnv(key)) out[key] = value;
  }
  return out;
}
