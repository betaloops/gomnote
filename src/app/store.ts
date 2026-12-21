/**
 * The app state main shows the window (ipc/views.ts AppState), in one place. Controllers change
 * `state` and call `changed()`; subscribers (the window, the tray title) redraw. Nothing else pushes.
 */
import type { AppState } from "../electron/ipc/views.js";

export type Listener = (s: AppState) => void;

export class Store {
  private readonly listeners = new Set<Listener>();

  constructor(readonly state: AppState) {}

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** The state changed (in place): tell every subscriber. */
  changed(): void {
    for (const fn of this.listeners) fn(this.state);
  }
}
