let counter = 0;

export function newEventId(): string {
  counter = (counter + 1) % Number.MAX_SAFE_INTEGER;
  return `ev_${Date.now().toString(36)}_${counter.toString(36)}`;
}

export function now(): number {
  return Date.now();
}

export function newId(prefix = 'task'): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}
