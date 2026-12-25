import type { AgentProvider } from './types';
import { codebuddyProvider } from './codebuddy';
import { claudeProvider } from './claude';
import { codexProvider } from './codex';
import { geminiProvider } from './gemini';
import { piProvider } from './pi';
import { acpProviders } from './acp';

const providers = new Map<string, AgentProvider>();

function registerProvider(p: AgentProvider): void {
  providers.set(p.id, p);
}

export function getProvider(id: string): AgentProvider | undefined {
  return providers.get(id);
}

export function listProviders(): AgentProvider[] {
  return [...providers.values()];
}

registerProvider(codebuddyProvider);
registerProvider(claudeProvider);
registerProvider(codexProvider);
registerProvider(geminiProvider);
registerProvider(piProvider);
for (const provider of acpProviders) registerProvider(provider);
