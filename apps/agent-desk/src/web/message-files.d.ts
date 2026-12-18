/** A message file with only the sections one of the two pages shows; see `vite.config.ts`. */
declare module '*.json?chat' {
  const messages: Pick<
    typeof import('./messages/en.json'),
    'common' | 'errors' | 'chat' | 'visitor'
  >;
  export default messages;
}
declare module '*.json?site' {
  const messages: typeof import('./messages/en.json');
  export default messages;
}
