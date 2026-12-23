export function createStore() {
  const state = {
    sessions: [],
    activeSessionId: null,
    selectedProvider: null,
    providers: [],
    config: { appearance: 'system', defaultProvider: 'codebuddy' },
    running: false,
  };
  return { state };
}
