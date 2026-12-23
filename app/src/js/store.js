export function createStore() {
  const state = {
    sessions: [],
    activeSessionId: null,
    selectedProvider: null,
    selectedModels: {},
    providers: [],
    config: { appearance: 'system', defaultProvider: 'codebuddy' },
    memory: { soul: '', entries: [], lastDream: null, pendingDecisions: 0 },
    running: false,
  };
  return { state };
}
