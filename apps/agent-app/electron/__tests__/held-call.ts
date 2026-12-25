export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * A mocked call the test holds open: give `call` to the mock, follow `made` to the moment the product
 * makes the call, and `resolve` the answer the product then goes on with.
 */
export function heldCall<T>() {
  const made = deferred<void>();
  const answer = deferred<T>();
  const call = (): Promise<T> => {
    made.resolve();
    return answer.promise;
  };
  return { call, made: made.promise, resolve: answer.resolve };
}
