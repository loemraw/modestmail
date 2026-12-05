// Live updates: the server's event source (JMAP push, RFC 8620, section 7.3) says when the
// account's emails change, and each change refreshes what the page shows, one refresh at a time.

/** How long to wait before connecting again the first time the event source closes. */
export const RETRY_FIRST_MS = 1000;

/** The longest wait before connecting again; each wait doubles up to it. */
export const RETRY_MAX_MS = 60_000;

const CLOSED = 2;

/**
 * Listens to the server's event source and calls refresh whenever the account's emails may have
 * changed: each time the source opens, since changes made before it did went unheard, and on each
 * state change that names the account's Email type.
 *
 * Only one refresh runs at a time. Changes heard while one runs cause one more after it, however
 * many there were. When the source closes, it is opened again after a wait that starts at
 * RETRY_FIRST_MS and doubles each time, up to RETRY_MAX_MS, until a connection opens.
 *
 * @param {Object} options
 * @param {string} options.url The event source's URL, its template filled in.
 * @param {string} options.accountId The account whose changes count.
 * @param {(url: string) => EventSource} options.createEventSource Opens an event source, as
 *   `new EventSource(url)` does: it has addEventListener, readyState (0 connecting, 1 open, 2
 *   closed) and close().
 * @param {(callback: () => void, delay: number) => any} options.setTimeout
 * @param {(timer: any) => void} options.clearTimeout
 * @param {() => Promise<void>} options.refresh Brings what the page shows up to date. It handles its
 *   own errors: a rejection is ignored.
 * @returns {{ stop: () => void }} stop closes the event source and cancels a pending reconnection;
 *   refresh isn't called again after it.
 */
export function startLiveUpdates({ url, accountId, createEventSource, setTimeout, clearTimeout, refresh }) {
  let source = null;
  let reconnectTimer = null;
  let retryDelay = RETRY_FIRST_MS;
  let stopped = false;
  let refreshing = false;
  let refreshAgain = false;

  async function refreshUntilCurrent() {
    refreshing = true;
    do {
      refreshAgain = false;
      try {
        await refresh();
      } catch {
        // The caller handles its own errors; the next change or reconnection refreshes again.
      }
    } while (refreshAgain && !stopped);
    refreshing = false;
  }

  function requestRefresh() {
    if (refreshing) {
      refreshAgain = true;
    } else {
      refreshUntilCurrent();
    }
  }

  function connect() {
    reconnectTimer = null;
    const current = createEventSource(url);
    source = current;
    current.addEventListener("open", () => {
      if (current !== source) {
        return;
      }
      retryDelay = RETRY_FIRST_MS;
      requestRefresh();
    });
    current.addEventListener("state", (event) => {
      if (current === source && namesEmailChange(event.data, accountId)) {
        requestRefresh();
      }
    });
    current.addEventListener("error", () => {
      // While connecting, the event source is already trying again by itself.
      if (current !== source || current.readyState !== CLOSED) {
        return;
      }
      current.close();
      source = null;
      reconnectTimer = setTimeout(connect, retryDelay);
      retryDelay = Math.min(retryDelay * 2, RETRY_MAX_MS);
    });
  }

  connect();

  return {
    stop() {
      stopped = true;
      source?.close();
      source = null;
      if (reconnectTimer !== null) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    },
  };
}

function namesEmailChange(data, accountId) {
  let change;
  try {
    change = JSON.parse(data);
  } catch {
    return false;
  }
  const accountChanges = change?.["@type"] === "StateChange" ? change.changed?.[accountId] : undefined;
  return typeof accountChanges === "object" && accountChanges !== null && Object.hasOwn(accountChanges, "Email");
}
