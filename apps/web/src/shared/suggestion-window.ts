// Mount-local cooldown. No questions, model outputs or accounting values retained.
export class SuggestionWindow {
  private after = 0;
  private coldStart = true;
  cold(now = performance.now()) {
    if (!this.coldStart) {
      this.failed(now);
      return;
    }
    this.coldStart = false;
    this.after = now + 1200;
  }
  succeeded() {
    this.coldStart = true;
    this.after = 0;
  }
  ready(now = performance.now()) {
    return now >= this.after;
  }
  failed(now = performance.now()) {
    this.after = now + 30000;
  }
}
// Server actions can complete even after cancellation. Release the interface on time
// and discard late results instead of letting them replace a newer reply.
export function withinWindow<T>(signal: AbortSignal, task: Promise<T>): Promise<T | undefined> {
  return new Promise((resolve) => {
    const finish = (value?: T) => {
      signal.removeEventListener('abort', abort);
      resolve(value);
    };
    const abort = () => {
      finish();
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void task.then(finish, abort);
  });
}
