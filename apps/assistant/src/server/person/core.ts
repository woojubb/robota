/** The core of a person's object, with the lists this app's pages read again when they changed. */
import type { IObjectCore, IObjectCoreHandle } from '@robota-sdk/service-kit';

/** They are columns of every object there is: none can be added or renamed here alone. */
export const LISTS = ['agenda', 'memory', 'profile'] as const;
type TList = (typeof LISTS)[number];

export type ICore = IObjectCore<TList>;
export type ICoreHandle = IObjectCoreHandle<TList>;
