import { createStore, useStore } from './createStore';

interface UiState {
  /** The Excel trip import dialog is open. */
  importOpen: boolean;
  /** Bumped to ask the export panel to start exporting (after an import is confirmed). */
  exportRequest: number;
}

export const uiStore = createStore<UiState>({ importOpen: false, exportRequest: 0 });

export const useUi = <S>(selector: (s: UiState) => S) => useStore(uiStore, selector);

export const uiActions = {
  openImport: () => uiStore.set({ importOpen: true }),
  closeImport: () => uiStore.set({ importOpen: false }),
  requestExport: () => uiStore.set((s) => ({ exportRequest: s.exportRequest + 1 })),
};
