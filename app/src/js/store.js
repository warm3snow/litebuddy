export function createStore() {
  const state = {
    sessions: [],
    activeSessionId: null,
    selectedProvider: null,
    providers: [],
    config: { appearance: 'system', defaultProvider: 'codebuddy' },
    memory: { soul: '', entries: [] },
    running: false,
  };
  return { state };
}
