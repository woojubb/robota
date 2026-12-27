interface IMessageKey {
  readonly key: string;
  readonly keyCode: number;
  readonly isComposing: boolean;
  readonly shiftKey: boolean;
}

/** Some input methods finish composition just before reporting the same Enter with key code 229. */
export function messageKey(event: IMessageKey): 'composing' | 'send' | 'edit' {
  if (event.key !== 'Enter') return 'edit';
  if (event.isComposing || event.keyCode === 229) return 'composing';
  return event.shiftKey ? 'edit' : 'send';
}
