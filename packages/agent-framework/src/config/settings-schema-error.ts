/** An existing settings layer that is JSON but does not hold valid settings, so no session can start on it. */
export class SettingsSchemaError extends Error {
  constructor(displayName: string, schemaMessage: string | undefined) {
    super(`Invalid settings in ${displayName}: ${schemaMessage}`);
    this.name = 'SettingsSchemaError';
  }
}
