export type EventHandler = (payload: any) => void;

export class EventBus {
  private listeners = new Map<string, Set<EventHandler>>();

  on(event: string, fn: EventHandler): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(fn);
    return () => set!.delete(fn);
  }

  emit(event: string, payload?: any): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of Array.from(set)) {
      try {
        fn(payload);
      } catch (err) {
        console.error(`[EventBus] handler error for "${event}":`, err);
      }
    }
  }

  clear(): void {
    this.listeners.clear();
  }
}

export const bus = new EventBus();
