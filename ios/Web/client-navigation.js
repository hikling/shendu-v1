import {createBrowserNavigator as sharedNavigator} from '../../shendu/public/browser-navigation.js';

// Keep the shared URL validation, indexed back/forward stack and dirty guard.
// Persist the previous offset on departure (the shared navigator already reads
// scrollY then). Writing History on every scroll frame can exhaust WebKit's
// quota before the user even taps the next tab.
export function createBrowserNavigator({window: win, ...options}) {
  const history = win.history;
  let pending;
  let active = false, coalescing = false;

  function write(method, state, title, path) {
    // At most one entry may be missing. While the system refuses writes,
    // further transitions replace that entry instead of advancing its index.
    if (pending?.method === 'pushState') method = 'pushState';
    if (coalescing) {
      pending = {method, state, path};
      return;
    }
    if (!pending && method === 'replaceState' && win.location.pathname + win.location.search === path) {
      const old = history.state?.shendu;
      const next = state.shendu;
      if (old?.session === next.session && old.index === next.index && old.scrollY === next.scrollY) return;
    }
    try {
      history[method](state, title, path);
      pending = undefined;
    } catch (error) {
      if (error.name !== 'SecurityError' && error.name !== 'QuotaExceededError') throw error;
      // Recording the URL must never interrupt a guarded route or a completed
      // save. Do not build up phantom history indexes or replay user actions.
      pending = {method, state, path};
    }
  }

  const client = sharedNavigator({
    ...options,
    window: {
      crypto: win.crypto,
      get location() { return pending ? new URL(pending.path, win.location.href) : win.location; },
      get scrollY() { return win.scrollY; },
      scrollTo: options => win.scrollTo(options),
      requestAnimationFrame: callback => win.requestAnimationFrame(callback),
      addEventListener(type, ...args) {
        if (type !== 'scroll') win.addEventListener(type, ...args);
      },
      removeEventListener(type, ...args) {
        if (type !== 'scroll') win.removeEventListener(type, ...args);
      },
      history: {
        set scrollRestoration(value) { history.scrollRestoration = value; },
        get state() { return pending?.state ?? history.state; },
        go: delta => history.go(delta),
        replaceState: (...args) => write('replaceState', ...args),
        pushState: (...args) => write('pushState', ...args)
      }
    }
  });
  return {
    start() { active = true; client.start(); },
    suspend() { active = false; client.suspend(); },
    dispose() { active = false; client.dispose(); },
    commit(target, options) {
      if (!active) return;
      // The shared navigator remembers the departing page before pushing.
      // If a missing entry can now be recorded, give the destination its
      // own index. Otherwise coalesce both writes into one in-memory entry.
      if (pending?.method === 'pushState' && !options?.replace) {
        write('pushState', pending.state, '', pending.path);
        coalescing = !!pending;
      }
      try {
        client.commit(target, coalescing ? {replace: true} : options);
      } finally {
        coalescing = false;
      }
    },
    reset() {
      active = false;
      pending = undefined;
      client.reset();
    }
  };
}
