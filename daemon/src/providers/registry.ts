import type { AgentProvider } from './types';
import { codebuddyProvider } from './codebuddy';

const providers = new Map<string, AgentProvider>();

export function registerProvider(p: AgentProvider): void {
  providers.set(p.id, p);
}

export function getProvider(id: string): AgentProvider | undefined {
  return providers.get(id);
}

export function listProviders(): AgentProvider[] {
  return [...providers.values()];
}

registerProvider(codebuddyProvider);
