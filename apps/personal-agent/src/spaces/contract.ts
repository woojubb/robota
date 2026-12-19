/** The spaces' routes: named rooms for the person's work, with the pages pinned to them. */
import { answers, get, post, takes } from '../base/contract/route.js';

export interface ISpaceView {
  readonly id: string;
  readonly name: string;
  readonly instructions: string;
  readonly tag: string;
  /** Library pages pinned to the space that still exist. */
  readonly pinned: readonly { readonly id: string; readonly title: string }[];
  /** The first message of a chat started in the space. */
  readonly opening: string;
}

export interface ISpaceInput {
  readonly name: string;
  readonly instructions?: string;
}

export interface IPinInput {
  readonly pageId: string;
}

export const SPACE_ROUTES = {
  list: get('spaces', answers<{ readonly spaces: readonly ISpaceView[] }>()),
  create: post('spaces', answers<{ readonly space: ISpaceView }>(), takes<ISpaceInput>()),
  update: post(
    'spaces/:spaceId/update',
    answers<{ readonly space: ISpaceView }>(),
    takes<ISpaceInput>(),
  ),
  pin: post('spaces/:spaceId/pin', answers<{ readonly space: ISpaceView }>(), takes<IPinInput>()),
  unpin: post(
    'spaces/:spaceId/unpin',
    answers<{ readonly space: ISpaceView }>(),
    takes<IPinInput>(),
  ),
  remove: post('spaces/:spaceId/remove', answers<{ readonly removed: string }>()),
};
