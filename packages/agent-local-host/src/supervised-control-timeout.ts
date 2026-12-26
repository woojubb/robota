/** A peer that is there did not do its part in time, unlike one that refused or is gone. */
export class SupervisedControlTimeoutError extends Error {
  constructor() {
    super('Supervised session control timed out.');
    this.name = 'SupervisedControlTimeoutError';
  }
}
