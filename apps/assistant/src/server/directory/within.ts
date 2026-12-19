/** Gives up waiting for something outside after a time; what was started may still go on there. */
export class TookTooLong extends Error {
  constructor() {
    super('took too long');
    this.name = 'TookTooLong';
  }
}

export function within<T>(ms: number, work: Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new TookTooLong()), ms);
    work.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
