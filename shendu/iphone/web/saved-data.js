// Only confirmed server snapshots go through the account-scoped native cache.
// An incomplete snapshot is a cache miss. Never reconstruct a writable journal
// from partially sanitized text, an optimistic edit, or a failed network write.
const journalKey = 'journal-v1';
const epochKey = 'restore-v1';
// Match the canonical IDs and opaque aliases issued by server.mjs clientRecord().
const routeUUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const partSize = 2 * 1024 * 1024; // UTF-16 units, at most 6 MiB of UTF-8 per bridge message.
const privateFields = /"(?:[^"]*(?:password|secret|token|signature|credentials?|authorization|cookie|urls?|accesskey|privatekey)|endpoint|objectkey|storage)"\s*:|[?&](?:x-amz-|x-goog-|signature=|token=)/i;
const validStats = stats => ['total','week','pending'].every(key => Number.isSafeInteger(stats?.[key]) && stats[key] >= 0);
const validRecords = (records, id) => Array.isArray(records) && records.length <= 10000 &&
  records.every(row => row?.user_id === id && typeof row.id === 'string' && row.id &&
    Number.isSafeInteger(row.version) && row.version > 0 && typeof row.updated_at === 'string' &&
    typeof row.period === 'string' && row.data && typeof row.data === 'object' &&
    ['draft','completed','verified'].includes(row.status) &&
    ['daily','weekly','monthly','quarterly','yearly','decision'].includes(row.type)) &&
  new Set(records.map(row => row.id)).size === records.length;

export function createSavedData(cache) {
  let writing = Promise.resolve(), latest, previousParts = 0, verified;
  const active = (id, generation) => Boolean(id) && cache.account === id && cache.generation === generation;

  // The restore marker changes even when imported rows retain old dates or IDs.
  async function sync(profile, current) {
    const id = profile.user?.id;
    let generation = cache.generation;
    if (!active(id, generation) || !current()) return false;
    try {
      const epoch = typeof profile.cacheEpoch === 'string' && profile.cacheEpoch || 'legacy';
      const previous = await cache.get(epochKey);
      // A missing marker with surviving files means we can no longer prove
      // that those files still belong to the current restored dataset.
      const stale = previous ? previous !== epoch : (await cache.stats?.())?.bytes !== 0;
      if (!current() || !active(id, generation)) return false;
      if (stale) {
        verified = null;
        previousParts = 0;
        // clear retires the old generation synchronously. Do not publish a
        // restore marker into a new binding or over a failed native purge.
        const clearing = cache.clear();
        generation = cache.generation;
        if (!await clearing) throw new Error('本机缓存清除失败');
      }
      if (!current() || !active(id, generation)) return false;
      if (previous !== epoch && !await cache.put(epochKey, epoch)) return stale;
      if (current() && active(id, generation)) verified = {id, generation, epoch};
      return stale;
    } catch {
      // Disconnect only the local cache. The server session and reads remain usable.
      if (active(id, generation)) await cache.logout().catch(() => {});
      return true;
    }
  }

  async function open(profile, current) {
    const id = profile.user?.id;
    try {
      if (!id || !current()) return null;
      if (cache.account && cache.account !== id) await cache.logout();
      if (!current() || !await cache.open(id) || !current()) return null;
      const generation = cache.generation;
      if (await sync(profile, current)) return null;
      const owner = latest;
      const readable = () => owner === latest && current() && active(id, generation);
      await writing;
      if (!readable()) return null;
      let snapshot = JSON.parse(await cache.get(journalKey));
      if (!readable()) return null;
      previousParts = 0;
      if (snapshot?.parts) {
        const {parts, revision} = snapshot;
        if (!Number.isInteger(parts) || parts < 2 || parts > 32 || !revision) return null;
        previousParts = parts;
        const chunks = [];
        for (let i=0; i<parts; i++) {
          if (!readable()) return null;
          const chunk = await cache.get(journalKey + ':' + i);
          if (!chunk?.startsWith(revision + ':')) return null;
          chunks.push(chunk.slice(revision.length + 1));
        }
        snapshot = JSON.parse(chunks.join(''));
      }
      if (!readable() || snapshot?.account !== id ||
          !validRecords(snapshot.records, id) || !validStats(snapshot.stats) ||
          !snapshot.stage || !snapshot.theme) return null;
      const {stage, theme, records, stats} = snapshot;
      // The version/time index cannot reveal newly assigned legacy aliases.
      // Refresh once, including when a slow older server still omits them.
      const needsRefresh = records.some(row => row.routeId == null
        ? snapshot.routeVersion !== 1 && !routeUUID.test(row.id)
        : typeof row.routeId !== 'string' || !routeUUID.test(row.routeId));
      if (needsRefresh) {
        writing = writing.then(async () => {
          if (!readable()) return;
          await cache.remove(journalKey);
          while (readable() && previousParts > 0) await cache.remove(journalKey + ':' + --previousParts);
        }).catch(() => {});
        await writing;
        return null;
      }
      return {stage, theme, records, stats};
    } catch { return null; }
  }

  function save({user, stage, theme, stats, records, cacheEpoch}) {
    const account = user?.id, generation = cache.generation;
    // /me can confirm a restore before /records succeeds. A preference save
    // in the meantime must not copy the old in-memory journal into that cache.
    if (!active(account, generation) || verified?.id !== account || verified.generation !== generation ||
        verified.epoch !== (cacheEpoch || 'legacy') || !stage || !theme ||
        !validStats(stats) || !validRecords(records, account)) return;
    // Record arrays are mutated in place. Capture exactly the confirmed values
    // before queueing, even when a previous multipart write is still running.
    const {total, week, pending} = stats;
    let text;
    try { text = JSON.stringify({account, routeVersion:1, stage, theme, stats:{total, week, pending}, records}); }
    catch { return; }
    const owner = latest = {};
    const current = () => owner === latest && active(account, generation);
    // Serialize writes so a pending older snapshot cannot win a race with a save.
    writing = writing.then(async () => {
      if (!current()) return;
      // A deletion can shrink a multipart journal. Remove its obsolete tail
      // after committing the new manifest instead of waiting for LRU eviction.
      const commit = async (value, count = 0) => {
        if (!current()) return;
        // A failed replacement must not let an older, now deleted record
        // reappear at the next launch. Retire a partial manifest and its tail.
        if (!value || !await cache.put(journalKey, value)) {
          if (!current()) return;
          await cache.remove(journalKey);
          count = 0;
        }
        while (current() && previousParts > count) await cache.remove(journalKey + ':' + --previousParts);
        if (current()) previousParts = count;
      };
      if (text.length > partSize * 32 || privateFields.test(text)) return commit(null);
      if (text.length <= partSize) return commit(text);
      const revision = crypto.randomUUID();
      let parts = 0;
      for (let start = 0; start < text.length; ) {
        if (!current()) return;
        if (parts >= 32) return commit(null);
        let end = Math.min(start + partSize, text.length);
        if (/[\uD800-\uDBFF]/.test(text[end-1])) end--;
        previousParts = Math.max(previousParts, parts + 1);
        if (!await cache.put(journalKey + ':' + parts++, revision + ':' + text.slice(start, end))) return commit(null);
        start = end;
      }
      return commit(JSON.stringify({revision, parts}), parts);
    }).catch(() => {});
    return writing;
  }

  // New versions and inserts require the individual rows. Deleted IDs disappear
  // when reconstructing the server order. Large changes use one full read.
  async function reconcile(index, records, read, current) {
    if (!Array.isArray(index) || !records.length || index.length > 10000 ||
        new Set(index.map(row => row?.id)).size !== index.length) return null;
    const byId = new Map(records.map(row => [row.id, row]));
    const changed = index.filter(row => row && (byId.get(row.id)?.version !== row.version ||
      byId.get(row.id)?.updated_at !== row.updated_at));
    if (changed.length > 6 || index.some(row => !row?.id) ||
        changed.some(row => !/^[a-zA-Z0-9_-]{1,100}$/.test(row.id))) return null;
    try {
      const rows = await Promise.all(changed.map(row => read('/api/records/' + row.id)));
      if (!current()) return null;
      for (const [i, {record}] of rows.entries()) {
        const expected = changed[i];
        if (record?.id !== expected.id || record.version !== expected.version ||
            record.updated_at !== expected.updated_at) return null;
        byId.set(record.id, record);
      }
      return index.map(row => byId.get(row.id));
    } catch (error) {
      if (error.status !== 404) throw error;
      return null; // A concurrent deletion or an older server without individual reads.
    }
  }

  // Only first pages for unfiltered periods. Do not retain searches, cursors as
  // keys, storage settings, upload responses, receipt URLs or edit form state.
  function ledger(params) {
    const period = String(params), id = cache.account, generation = cache.generation;
    if (!id || !/^(?:month=\d{4}-\d\d|year=\d{4})$/.test(period)) return null;
    const current = () => active(id, generation);
    const key = 'ledger-v1:' + period.replace('=', ':');
    return {
      current,
      async get() {
        try {
          const saved = JSON.parse(await cache.get(key));
          if (current() && saved?.id === id && saved.period === period &&
              Array.isArray(saved.data?.entries) && Array.isArray(saved.data.categories) &&
              saved.data.summary) return saved.data;
        } catch {}
        return null;
      },
      async put(result) {
        try {
          if (!current() || !Array.isArray(result?.entries) || !Array.isArray(result.categories) ||
              !result.summary) return;
          const {entries, categories, summary, expenseCategoryTotals, trend, categoryTotals, nextCursor,
            partialDate, monthSummaries} = result;
          const data = {entries, categories, summary, expenseCategoryTotals, trend, categoryTotals,
            nextCursor, partialDate, monthSummaries};
          const text = JSON.stringify({id, period, data});
          if (privateFields.test(text)) return await cache.remove(key);
          if (!await cache.put(key, text) && current()) await cache.remove(key);
        } catch {}
      }
    };
  }

  return {open, sync, save, reconcile, ledger};
}
