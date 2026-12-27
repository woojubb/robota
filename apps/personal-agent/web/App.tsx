import {
  ProductIdentityProvider,
  SessionSurface,
  useWsSession,
} from '@robota-sdk/agent-ui-web/client';
import { Globe, MessageCircle, Menu as MenuIcon } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { BrowseView } from './tasks/Browse.js';
import { ConnectorsView } from './connectors/Connectors.js';
import { FeedView } from './feed/Feed.js';
import { GoalsView } from './goals/Goals.js';
import { IdeasView } from './ideas/Ideas.js';
import { BrowserPanel } from './browser/BrowserPanel.js';
import { SideChat, recentTurns } from './conversations/SideChat.js';
import { CreateSpaceView, SpaceView } from './spaces/Spaces.js';
import { Menu, initialTab, orderTabs, spaceTab } from './shell/menu.js';
import { savesInTurn } from './shell/saves-in-turn.js';
import { openQuestionCount, usePageNotifications } from './delivery/page-notifications.js';
import { LibraryView } from './knowledge/Library.js';
import { SearchView } from './knowledge/Search.js';
import { SettingsView } from './settings/Settings.js';

import type { IWebProductIdentity } from '@robota-sdk/agent-ui-web/client';
import type { IPersonalApi } from './shell/client.js';
import type { ISideChatView } from '../src/conversations/contract.js';
import type { IFeedItemView } from '../src/goals/contract.js';
import type { ISpaceView } from '../src/spaces/contract.js';
import type { TTab } from './shell/menu.js';

/** The personal agent's identity for the shared surface: its name, and the browser storage it owns. */
export const PERSONAL_IDENTITY: IWebProductIdentity = {
  identity: { displayName: 'Personal agent', cliName: 'personal-agent' },
  storage: { browserNamespace: 'robota-personal-agent' },
};

/** The title the side chat record gives a question it does not keep. */
const SIDE_CHAT_FALLBACK_TITLE = 'Side chat';

/**
 * The shell: the menu (a drawer on narrow screens) beside the current view. The chat stays mounted while
 * another view is open, so its session and draft survive a trip to the library.
 */
export function App({
  wsUrl,
  hosted = false,
  api,
}: {
  readonly wsUrl: string;
  readonly hosted?: boolean;
  readonly api: IPersonalApi;
}): React.ReactElement {
  // The shared surface's hooks read the product identity, so everything sits inside its provider.
  return (
    <ProductIdentityProvider value={PERSONAL_IDENTITY}>
      <Shell wsUrl={wsUrl} hosted={hosted} api={api} />
    </ProductIdentityProvider>
  );
}

/** Whether the screen is narrow enough for the menu to be a drawer (Tailwind's `md` breakpoint). */
function useNarrowScreen(): boolean {
  const query = '(max-width: 767px)';
  const [narrow, setNarrow] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = (): void => setNarrow(media.matches);
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  return narrow;
}

/** What the main area shows: a tab, or one of the views the menu's other controls open. */
type TView = TTab | 'search' | 'settings' | 'create-space';

type TSpaceOpening =
  | { readonly kind: 'local'; readonly prompt: string }
  | {
      readonly kind: 'hosted';
      readonly prompt: string;
      readonly epoch: number;
      readonly sessionId?: string;
    };

function Shell({
  wsUrl,
  hosted,
  api,
}: {
  readonly wsUrl: string;
  readonly hosted: boolean;
  readonly api: IPersonalApi;
}): React.ReactElement {
  const [view, setView] = useState<TView>(() => initialTab(window.location.hash));
  const [drawerOpen, setDrawerOpen] = useState(false);
  // The suggestion the Feed sent the person to; it opens in Browse until they go elsewhere.
  const [focusOffer, setFocusOffer] = useState<string | undefined>(undefined);
  // On a narrow screen the closed drawer is off screen: it leaves the focus order and the
  // accessibility tree until it opens.
  const trigger = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDivElement>(null);
  const narrow = useNarrowScreen();
  useEffect(() => {
    const element = drawer.current;
    if (element === null) return;
    element.inert = narrow && !drawerOpen;
    if (narrow && drawerOpen)
      element.querySelector<HTMLElement>('[aria-current="page"],button')?.focus();
  }, [narrow, drawerOpen]);
  const closeDrawer = (): void => {
    setDrawerOpen(false);
    trigger.current?.focus();
  };
  const show = (next: TView): void => {
    setView(next);
    if (drawerOpen) closeDrawer();
    // A suggestion's card stays open only for the visit the Feed sent the person on.
    setFocusOffer(undefined);
  };
  // The chat connection lives here, so the menu can start a new chat as well as the chat list can.
  const chat = useWsSession(wsUrl, { hosted });
  const chatReady = chat.status === 'connected' && chat.sessionReady !== false;
  // The menu is the navigation: the chat's own session list starts closed, one toggle away.
  const compact = useRef(false);
  useEffect(() => {
    if (compact.current || chat.status !== 'connected') return;
    compact.current = true;
    chat.setSessionSidebarOpen(false);
  }, [chat.status, chat.setSessionSidebarOpen]);

  // The person's tabs: the fixed menus and their spaces, in the order they chose.
  const [spaces, setSpaces] = useState<readonly ISpaceView[]>([]);
  const [savedOrder, setSavedOrder] = useState<readonly string[]>([]);
  // Moving a tab is held until the saved order has loaded once, so a move never starts from a guess,
  // and a load that started before the person's latest move was stored does not undo it.
  const [orderLoaded, setOrderLoaded] = useState(false);
  const [orderPending, setOrderPending] = useState(true);
  const moves = useRef(0);
  const orders = useMemo(
    () => savesInTurn((next: TTab[], signal) => api.saveTabs(next, signal)),
    [api],
  );
  const reloadTabs = useCallback(async () => {
    const movesAtStart = moves.current;
    const stored = !orders.underWay();
    const [nextSpaces, nextOrder] = await Promise.allSettled([api.spaces(), api.tabs()]);
    if (nextSpaces.status === 'fulfilled') setSpaces(nextSpaces.value);
    if (nextOrder.status === 'fulfilled' && stored && moves.current === movesAtStart) {
      setSavedOrder(nextOrder.value);
      setOrderLoaded(true);
    }
    setOrderPending(false);
  }, [api, orders]);
  useEffect(() => {
    void reloadTabs();
  }, [reloadTabs]);
  const order = orderTabs(savedOrder, spaces);
  const reorder = (next: TTab[]): void => {
    if (!orderLoaded) return;
    moves.current += 1;
    setSavedOrder(next);
    orders.save(next);
  };

  // The open side chat: a new one (with the main chat's latest turns to offer) or a listed one.
  const mainSessionId = chat.sessionStatus?.sessionId;
  const sideKey = useRef(0);
  const [side, setSide] = useState<
    | {
        readonly key: number;
        readonly resumeId?: string;
        readonly context?: string;
        readonly parentId?: string;
      }
    | undefined
  >(undefined);
  const [sideChats, setSideChats] = useState<readonly ISideChatView[]>([]);
  const reloadSideChats = useCallback(async () => {
    try {
      setSideChats(await api.sideChats());
    } catch {
      // The list is a convenience; the side chats themselves stay in the chat list.
    }
  }, [api]);
  useEffect(() => {
    void reloadSideChats();
  }, [reloadSideChats]);
  // One panel beside the chat at a time: a side chat, or the agent's browser.
  const [browserOpen, setBrowserOpen] = useState(false);
  const openSide = (resumeId?: string): void => {
    if (hosted && resumeId === undefined && !chatReady) return;
    show('chat');
    setBrowserOpen(false);
    const savedParent = sideChats.find((entry) => entry.id === resumeId)?.parentId;
    const parentId = resumeId === undefined ? mainSessionId : savedParent;
    const context =
      resumeId === undefined && mainSessionId !== undefined
        ? recentTurns(chat.messages)
        : undefined;
    setSide({
      key: ++sideKey.current,
      ...(resumeId !== undefined && { resumeId }),
      ...(context !== undefined && { context }),
      ...(parentId !== undefined && { parentId }),
    });
  };
  const sideParentId = side?.parentId;
  const canBringBack = sideParentId !== undefined && mainSessionId === sideParentId;
  const sideStarted = useCallback(
    async (sessionId: string, title: string): Promise<string | undefined> => {
      try {
        const { sideChat } = await api.recordSideChat({
          id: sessionId,
          title,
          ...(sideParentId !== undefined && { parentId: sideParentId }),
        });
        await reloadSideChats();
        // The record's fallback title marks a question it would not keep: the session keeps its name.
        return sideChat.title === SIDE_CHAT_FALLBACK_TITLE ? undefined : sideChat.title;
      } catch {
        return undefined;
      }
    },
    [api, sideParentId, reloadSideChats],
  );
  // A space's opening goes into an empty chat: the current one if it is empty, else a new one, sent
  // once the new chat is current (its conversation starts empty).
  const [opening, setOpening] = useState<TSpaceOpening>();
  const chatIsEmpty = chat.messages.length === 0;
  const { boundSessionId, transcriptReady } = chat;
  useEffect(() => {
    if (opening === undefined) return;
    if (opening.kind === 'hosted') {
      const { epoch, sessionId } = opening;
      if (
        chat.status !== 'connected' ||
        epoch !== chat.connectionEpoch ||
        (sessionId !== undefined && !chat.isBoundToSession(sessionId))
      ) {
        setOpening(undefined);
        return;
      }
      if (
        sessionId === undefined ||
        chat.sessionReady !== true ||
        transcriptReady !== true ||
        boundSessionId !== sessionId
      ) {
        return;
      }
      setOpening(undefined);
      if (mainSessionId === sessionId && chatIsEmpty) {
        chat.send({ type: 'submit', prompt: opening.prompt, sessionId });
      }
    } else if (chatIsEmpty && chatReady) {
      setOpening(undefined);
      chat.send({ type: 'submit', prompt: opening.prompt });
    }
  }, [boundSessionId, chatIsEmpty, chat, chatReady, mainSessionId, opening, transcriptReady]);
  const startChat = (text: string): void => {
    if (hosted) {
      if (
        !chatReady ||
        chat.sessionReady !== true ||
        transcriptReady !== true ||
        mainSessionId === undefined ||
        !chat.isBoundToSession(mainSessionId)
      ) {
        return;
      }
      show('chat');
      if (chatIsEmpty) {
        chat.send({ type: 'submit', prompt: text, sessionId: mainSessionId });
        return;
      }
      const request = { kind: 'hosted', prompt: text, epoch: chat.connectionEpoch } as const;
      setOpening(request);
      void chat.selectSession().then(
        (sessionId) =>
          setOpening((current) => (current === request ? { ...request, sessionId } : current)),
        () => setOpening((current) => (current === request ? undefined : current)),
      );
      return;
    }
    show('chat');
    if (chatIsEmpty) {
      chat.send({ type: 'submit', prompt: text });
      return;
    }
    setOpening({ kind: 'local', prompt: text });
    chat.newSession?.();
  };
  const bringBack = (text: string): void => {
    if (
      sideParentId === undefined ||
      !canBringBack ||
      (hosted && !chatReady) ||
      chat.isBoundToSession?.(sideParentId) !== true
    )
      return;
    show('chat');
    chat.send({ type: 'submit', sessionId: sideParentId, prompt: `From my side chat:\n\n${text}` });
  };
  const [openPage, setOpenPage] = useState<string | undefined>(undefined);
  const [openGoal, setOpenGoal] = useState<string | undefined>(undefined);
  // The launch whose card in Browse and report in the Feed point at each other.
  const [focusLaunch, setFocusLaunch] = useState<string | undefined>(undefined);
  const [searchQuery, setSearchQuery] = useState<{ readonly text: string; readonly at: number }>();
  const showGoal = (goalId: string): void => {
    setOpenGoal(goalId);
    show('goals');
  };
  const showReport = (launchId: string): void => {
    setFocusLaunch(launchId);
    show('feed');
  };
  const showTask = (launchId: string): void => {
    setFocusLaunch(launchId);
    show('browse');
  };
  const showOffer = (offerId: string): void => {
    show('browse');
    setFocusOffer(offerId);
  };
  const showPage = (pageId: string): void => {
    setOpenPage(pageId);
    show('library');
  };
  const openSpace = view.startsWith('space:') ? view.slice('space:'.length) : undefined;
  // The agent's messages for the person and the count of questions waiting, whichever tab is showing.
  const { waiting, setWaiting } = usePageNotifications(api, () => show('feed'));
  const countWaiting = useCallback(
    (items: readonly IFeedItemView[]) => setWaiting(openQuestionCount(items)),
    [setWaiting],
  );
  return (
    <div className="personal-shell relative flex h-full w-full overflow-hidden bg-background text-foreground">
      {drawerOpen && (
        <button
          type="button"
          aria-label="Close menu"
          onClick={closeDrawer}
          className="fixed inset-0 z-30 bg-black/40 md:hidden"
        />
      )}
      <div
        id="personal-navigation"
        ref={drawer}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) closeDrawer();
        }}
        className={`fixed inset-y-0 left-0 z-40 border-r border-border transition-transform md:static md:translate-x-0 ${drawerOpen ? 'translate-x-0' : '-translate-x-full'}`}
      >
        <Menu
          waiting={waiting}
          order={order}
          loading={orderPending}
          spaces={spaces}
          current={view}
          sideChats={sideChats}
          openSideChatId={side?.resumeId}
          onOpen={show}
          onReorder={reorder}
          onCreateSpace={() => show('create-space')}
          onOpenSideChat={(id) => openSide(id)}
          onRemoveSideChat={(id) =>
            void api.removeSideChat(id).then(reloadSideChats, () => undefined)
          }
          onSettings={() => show('settings')}
          settingsOpen={view === 'settings'}
          onSearch={(text) => {
            setSearchQuery({ text, at: Date.now() });
            show('search');
          }}
          onNewChat={() => {
            show('chat');
            chat.newSession?.();
          }}
        />
      </div>
      <main className="relative flex min-w-0 flex-1 flex-col">
        <header className="personal-tools" data-chat={view === 'chat'}>
          <button
            ref={trigger}
            type="button"
            aria-label="Open menu"
            aria-controls="personal-navigation"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen(true)}
            className="md:hidden"
          >
            <MenuIcon aria-hidden size={20} />
          </button>
          <span className="personal-location">{view === 'chat' ? 'Chat' : 'Personal agent'}</span>
          {view === 'chat' && side === undefined && !browserOpen && (
            <>
              <button
                type="button"
                aria-label="Agent browser"
                title="Watch your agent's browser"
                onClick={() => setBrowserOpen(true)}
              >
                <Globe aria-hidden size={17} />
                <span>Browser</span>
              </button>
              <button
                type="button"
                aria-label="Side chat"
                title="Ask something on the side"
                disabled={hosted && !chatReady}
                onClick={() => openSide()}
              >
                <MessageCircle aria-hidden size={17} />
                <span>Side chat</span>
              </button>
            </>
          )}
        </header>
        <div className="relative min-h-0 flex-1" inert={narrow && drawerOpen}>
          <div className={view === 'chat' ? 'relative flex h-full min-h-0' : 'hidden'}>
            <div className="relative min-w-0 flex-1">
              <SessionSurface
                state={
                  hosted && !chatReady && chat.status === 'connected'
                    ? { ...chat, status: 'connecting' }
                    : chat
                }
                surface="web"
                draftMode="persistent"
                onOpenModelSettings={() => show('settings')}
                {...(hosted && { onHostedRetry: chat.retryConnection })}
                browserTextAttachments
                sessionBoundComposer
              />
            </div>
            {side !== undefined && (
              <SideChat
                key={side.key}
                wsUrl={wsUrl}
                hosted={hosted}
                {...(mainSessionId !== undefined && { mainSessionId })}
                {...(side.resumeId !== undefined && { resumeId: side.resumeId })}
                {...(side.context !== undefined && { context: side.context })}
                canBringBack={canBringBack && chatReady}
                onStarted={sideStarted}
                onBringBack={bringBack}
                onClose={() => setSide(undefined)}
                onOpenModelSettings={() => show('settings')}
              />
            )}
            {browserOpen && side === undefined && (
              <BrowserPanel
                api={api}
                onStop={() => chat.send({ type: 'abort' })}
                onClose={() => setBrowserOpen(false)}
              />
            )}
          </div>
          {view === 'feed' && (
            <FeedView
              api={api}
              onOpenGoal={showGoal}
              onOpenTask={showTask}
              onOpenOffer={showOffer}
              {...(focusLaunch !== undefined && { focusLaunch })}
              onItems={countWaiting}
            />
          )}
          {view === 'connectors' && <ConnectorsView api={api} />}
          {view === 'browse' && (
            <BrowseView
              api={api}
              onOpenGoal={showGoal}
              onOpenFeed={showReport}
              {...(focusLaunch !== undefined && { focusLaunch })}
              {...(focusOffer !== undefined && { focusOffer })}
            />
          )}
          {view === 'ideas' && <IdeasView api={api} onOpenGoal={showGoal} />}
          {view === 'goals' && <GoalsView api={api} openGoal={openGoal} onOpenGoal={setOpenGoal} />}
          {view === 'library' && (
            <LibraryView api={api} openPage={openPage} onOpenPage={setOpenPage} />
          )}
          {openSpace !== undefined && (
            <SpaceView
              key={openSpace}
              api={api}
              spaceId={openSpace}
              onStartChat={startChat}
              canStartChat={!hosted || (chatReady && transcriptReady === true)}
              onChanged={() => void reloadTabs()}
              onRemoved={() => {
                void reloadTabs();
                show('chat');
              }}
            />
          )}
          {view === 'create-space' && (
            <CreateSpaceView
              api={api}
              onCreated={(space) => {
                setSpaces((current) => [...current, space]);
                void reloadTabs();
                show(spaceTab(space.id));
              }}
              onCancel={() => show('chat')}
            />
          )}
          {view === 'search' && (
            <SearchView
              key={searchQuery?.at}
              api={api}
              {...(searchQuery !== undefined && { initialQuery: searchQuery.text })}
              onOpenPage={showPage}
            />
          )}
          {view === 'settings' && <SettingsView api={api} />}
        </div>
      </main>
    </div>
  );
}
