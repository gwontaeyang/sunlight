// The constant system prompt and the version stored with every run.
import { readFileSync } from 'node:fs';
import { sha256 } from './paperContext';

export const SYSTEM_PROMPT = readFileSync(new URL('./prompts/system.md', import.meta.url), 'utf8');
export const SYSTEM_SHA256 = sha256(SYSTEM_PROMPT);
export const PROMPT_VERSION = SYSTEM_SHA256.slice(0, 8);
