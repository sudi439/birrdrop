import test from "node:test";
import assert from "node:assert/strict";

// Strictly local mock Upstash URL — never hits the real network or live Upstash Redis.
process.env.UPSTASH_REDIS_REST_URL = "https://mock-upstash.local";
process.env.UPSTASH_REDIS_REST_TOKEN = "mock-token-only";
delete process.env.ALLOW_EMPTY_DB_SEED;

const {
  CATALOG_BACKUP_REDIS_KEY,
  CATALOG_REDIS_KEY,
  REDIS_BACKUP_KEY,
  REDIS_VERSION_KEY,
  STATE_CAS_LUA_SCRIPT,
  invalidateDbCache,
  loadDb,
  mutateCatalog,
  mutateDb,
  saveDb,
  writeUpstashDb
} = await import("./db.js");

function makeJsonResponse(body, status = 200) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return text;
    },
    async json() {
      return JSON.parse(text);
    }
  };
}

function withMockUpstash(handler, fn) {
  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    const isPipeline = String(url).endsWith("/pipeline");
    const isWrite =
      isPipeline || (Array.isArray(body) && ["SET", "DEL", "HSET", "EVAL"].includes(body[0]));
    calls.push({ url: String(url), method: opts.method || "GET", body, isPipeline, isWrite });
    return handler({ url: String(url), method: opts.method || "GET", body, isPipeline, isWrite });
  };
  return Promise.resolve()
    .then(() => fn(calls))
    .finally(() => {
      globalThis.fetch = origFetch;
      invalidateDbCache();
    });
}

const LIVE_STATE = {
  users: [{ telegramId: "1001" }, { telegramId: "1002" }],
  orders: [{ id: "ORD-1" }, { id: "ORD-2" }, { id: "ORD-3" }],
  deposits: [{ id: "DEP-1" }, { id: "DEP-2" }],
  reseller_cdks: [],
  redemptions: [],
  productViews: {},
  migrations: { geminiSeededV1: true, cheaptoolsSeededV1: true, autoImportDisabled: true }
};

const LIVE_CATALOG = {
  products: [
    { id: "p1", name: "PUBG Mobile" },
    { id: "p2", name: "Blood Strike" },
    { id: "p3", name: "Genshin Impact" }
  ],
  settings: { paymentAccounts: {}, categories: [], storefrontFilters: [] },
  geminiConfig: {},
  fazercardsConfig: {}
};

test("Guard #1: malformed, truncated, or non-array Upstash MGET responses throw UPSTASH_READ_ERROR with zero writes", async () => {
  const badPayloads = [
    "<html>502 Bad Gateway</html>",
    {},
    { result: null },
    { result: ["only-one-element"] },
    { result: ["{corrupted-json", JSON.stringify(LIVE_CATALOG)] }
  ];

  for (const payload of badPayloads) {
    invalidateDbCache();
    await withMockUpstash(
      () => makeJsonResponse(payload, 200),
      async (calls) => {
        await assert.rejects(
          () => loadDb({ bypassCache: true }),
          (err) => err?.code === "UPSTASH_READ_ERROR"
        );
        const writes = calls.filter((c) => c.isWrite);
        assert.equal(writes.length, 0, "loadDb must never write on malformed read");
      }
    );
  }
});

test("Guard #2: loadDb() never writes SEED_DATA on [null, null] or partial null state reads", async () => {
  // Case A: Both keys null -> throws STORAGE_EMPTY_OR_UNAVAILABLE, zero writes
  invalidateDbCache();
  await withMockUpstash(
    () => makeJsonResponse({ result: [null, null] }, 200),
    async (calls) => {
      await assert.rejects(
        () => loadDb({ bypassCache: true }),
        (err) => err?.code === "STORAGE_EMPTY_OR_UNAVAILABLE"
      );
      assert.equal(calls.filter((c) => c.isWrite).length, 0);
    }
  );

  // Case B: Missing state key (null) + valid catalog -> returns normalized in-memory object, zero writes
  invalidateDbCache();
  await withMockUpstash(
    () => makeJsonResponse({ result: [null, JSON.stringify(LIVE_CATALOG)] }, 200),
    async (calls) => {
      const db = await loadDb({ bypassCache: true });
      assert.equal(db.products.length, 3);
      assert.deepEqual(db.users, []);
      assert.equal(calls.filter((c) => c.isWrite).length, 0);
    }
  );
});

test("Guard #3: writeUpstashDb() refuses shrinking users, orders, deposits, or products unless allowShrink: true", async () => {
  const upstash = { url: "https://mock-upstash.local", token: "mock-token-only" };

  const mgetLiveHandler = ({ isPipeline, body }) => {
    if (!isPipeline && Array.isArray(body) && body[0] === "MGET") {
      return makeJsonResponse(
        { result: [JSON.stringify(LIVE_STATE), JSON.stringify(LIVE_CATALOG), "5"] },
        200
      );
    }
    if (!isPipeline && Array.isArray(body) && body[0] === "EVAL") {
      return makeJsonResponse({ result: [1, "6"] }, 200);
    }
    if (!isPipeline && Array.isArray(body) && (body[0] === "SCAN" || body[0] === "DEL")) {
      return makeJsonResponse({ result: body[0] === "SCAN" ? ["0", []] : 1 }, 200);
    }
    return makeJsonResponse(body.map(() => ({ result: "OK" })), 200);
  };

  // 1. Shrinking users (2 -> 1) refused
  await withMockUpstash(mgetLiveHandler, async (calls) => {
    const shrunk = { ...structuredClone(LIVE_STATE), ...structuredClone(LIVE_CATALOG), users: [{ telegramId: "1001" }] };
    await assert.rejects(
      () => writeUpstashDb(upstash, shrunk),
      (err) => err?.code === "REFUSED_DESTRUCTIVE_DB_WRITE"
    );
    assert.equal(calls.filter((c) => c.isWrite).length, 0);
  });

  // 2. Shrinking orders (3 -> 0) refused
  await withMockUpstash(mgetLiveHandler, async (calls) => {
    const shrunk = { ...structuredClone(LIVE_STATE), ...structuredClone(LIVE_CATALOG), orders: [] };
    await assert.rejects(
      () => writeUpstashDb(upstash, shrunk),
      (err) => err?.code === "REFUSED_DESTRUCTIVE_DB_WRITE"
    );
    assert.equal(calls.filter((c) => c.isWrite).length, 0);
  });

  // 3. Shrinking deposits (2 -> 1) refused
  await withMockUpstash(mgetLiveHandler, async (calls) => {
    const shrunk = { ...structuredClone(LIVE_STATE), ...structuredClone(LIVE_CATALOG), deposits: [{ id: "DEP-1" }] };
    await assert.rejects(
      () => writeUpstashDb(upstash, shrunk),
      (err) => err?.code === "REFUSED_DESTRUCTIVE_DB_WRITE"
    );
    assert.equal(calls.filter((c) => c.isWrite).length, 0);
  });

  // 4. Shrinking products (3 -> 0 or 3 -> 2) refused
  await withMockUpstash(mgetLiveHandler, async (calls) => {
    const shrunk = { ...structuredClone(LIVE_STATE), ...structuredClone(LIVE_CATALOG), products: [] };
    await assert.rejects(
      () => writeUpstashDb(upstash, shrunk),
      (err) => err?.code === "REFUSED_DESTRUCTIVE_CATALOG_WRITE"
    );
    assert.equal(calls.filter((c) => c.isWrite).length, 0);
  });

  // 5. Explicit allowShrink: true succeeds
  await withMockUpstash(mgetLiveHandler, async (calls) => {
    const shrunk = { ...structuredClone(LIVE_STATE), ...structuredClone(LIVE_CATALOG), orders: [], deposits: [] };
    await saveDb(shrunk, { allowShrink: true });
    const evalCall = calls.find((c) => !c.isPipeline && Array.isArray(c.body) && c.body[0] === "EVAL");
    assert.ok(evalCall, "Expected atomic EVAL CAS write for state when allowShrink: true");
  });
});

test("Guard #4: valid non-empty writes save both rolling backup keys (birrdrop:db:v1:backup & birrdrop:catalog:backup)", async () => {
  await withMockUpstash(
    ({ isPipeline, body }) => {
      if (!isPipeline && Array.isArray(body) && body[0] === "MGET") {
        return makeJsonResponse(
          { result: [JSON.stringify(LIVE_STATE), JSON.stringify(LIVE_CATALOG), "2"] },
          200
        );
      }
      if (!isPipeline && Array.isArray(body) && body[0] === "EVAL") {
        return makeJsonResponse({ result: [1, "3"] }, 200);
      }
      if (!isPipeline && Array.isArray(body) && body[0] === "SCAN") {
        return makeJsonResponse({ result: ["0", []] }, 200);
      }
      if (!isPipeline && Array.isArray(body) && body[0] === "DEL") {
        return makeJsonResponse({ result: 1 }, 200);
      }
      return makeJsonResponse(body.map(() => ({ result: "OK" })), 200);
    },
    async (calls) => {
      const grown = {
        ...structuredClone(LIVE_STATE),
        ...structuredClone(LIVE_CATALOG),
        users: [...LIVE_STATE.users, { telegramId: "1003" }],
        products: [...LIVE_CATALOG.products, { id: "p4", name: "Delta Force" }]
      };
      await saveDb(grown);

      const evalCall = calls.find((c) => !c.isPipeline && Array.isArray(c.body) && c.body[0] === "EVAL");
      assert.ok(evalCall, "Expected atomic EVAL POST JSON write for birrdrop:db:v1");
      assert.equal(evalCall.url, "https://mock-upstash.local", "EVAL must be sent via POST JSON body, never URL path segments");
      assert.equal(evalCall.method, "POST");
      assert.equal(evalCall.body[1], STATE_CAS_LUA_SCRIPT);
      assert.equal(evalCall.body[3], "birrdrop:db:v1");
      assert.equal(evalCall.body[4], REDIS_BACKUP_KEY);
      assert.equal(evalCall.body[5], REDIS_VERSION_KEY);
      assert.equal(evalCall.body[8], "1", "Expected rolling state backup enabled");

      const pipe = calls.find((c) => c.isPipeline);
      assert.ok(pipe, "Expected pipeline write for catalog");
      const setKeys = pipe.body.filter((cmd) => cmd[0] === "SET").map((cmd) => cmd[1]);
      assert.ok(setKeys.includes(CATALOG_REDIS_KEY), "Expected birrdrop:catalog SET");
      assert.ok(setKeys.includes(CATALOG_BACKUP_REDIS_KEY), "Expected birrdrop:catalog:backup SET");
      const delCmd = pipe.body.find((cmd) => cmd[0] === "DEL");
      assert.ok(delCmd && delCmd.includes("birrdrop:cache:categories:v1"), "Expected atomic cache DEL in pipeline");
      assert.ok(delCmd.includes("birrdrop:cache:products:v1:all"), "Expected products:v1:all DEL in pipeline");
    }
  );
});

test("Guard #5: catalog price edit or product delete synchronously clears dynamic birrdrop:cache:* keys", async () => {
  await withMockUpstash(
    ({ isPipeline, body }) => {
      if (!isPipeline && Array.isArray(body) && body[0] === "MGET") {
        return makeJsonResponse(
          { result: [JSON.stringify(LIVE_STATE), JSON.stringify(LIVE_CATALOG), "2"] },
          200
        );
      }
      if (!isPipeline && Array.isArray(body) && body[0] === "EVAL") {
        return makeJsonResponse({ result: [1, "3"] }, 200);
      }
      if (!isPipeline && Array.isArray(body) && body[0] === "SCAN") {
        return makeJsonResponse(
          {
            result: [
              "0",
              [
                "birrdrop:cache:categories:v1",
                "birrdrop:cache:products:v1:all",
                "birrdrop:cache:products:v1:cat:custom-games"
              ]
            ]
          },
          200
        );
      }
      if (!isPipeline && Array.isArray(body) && body[0] === "DEL") {
        return makeJsonResponse({ result: body.length - 1 }, 200);
      }
      return makeJsonResponse(body.map(() => ({ result: "OK" })), 200);
    },
    async (calls) => {
      const deletedOne = {
        ...structuredClone(LIVE_STATE),
        ...structuredClone(LIVE_CATALOG),
        products: LIVE_CATALOG.products.slice(0, 2)
      };
      await saveDb(deletedOne, { allowShrink: true });

      const scanCall = calls.find((c) => !c.isPipeline && Array.isArray(c.body) && c.body[0] === "SCAN");
      assert.ok(scanCall, "Expected synchronous SCAN for birrdrop:cache:*");
      const delCall = calls.find((c) => !c.isPipeline && Array.isArray(c.body) && c.body[0] === "DEL");
      assert.ok(delCall, "Expected synchronous DEL after catalog write");
      assert.ok(
        delCall.body.includes("birrdrop:cache:products:v1:cat:custom-games"),
        "Expected dynamic category cache key to be deleted"
      );
    }
  );
});

test("Guard #6: settings-only paymentAccounts update persists to birrdrop:catalog & backup and clears caches", async () => {
  await withMockUpstash(
    ({ isPipeline, body }) => {
      if (!isPipeline && Array.isArray(body) && body[0] === "MGET") {
        return makeJsonResponse(
          { result: [JSON.stringify(LIVE_STATE), JSON.stringify(LIVE_CATALOG), "2"] },
          200
        );
      }
      if (!isPipeline && Array.isArray(body) && body[0] === "EVAL") {
        return makeJsonResponse({ result: [1, "3"] }, 200);
      }
      if (!isPipeline && Array.isArray(body) && body[0] === "SCAN") {
        return makeJsonResponse({ result: ["0", []] }, 200);
      }
      if (!isPipeline && Array.isArray(body) && body[0] === "DEL") {
        return makeJsonResponse({ result: 1 }, 200);
      }
      return makeJsonResponse(body.map(() => ({ result: "OK" })), 200);
    },
    async (calls) => {
      const updatedSettings = {
        ...structuredClone(LIVE_STATE),
        ...structuredClone(LIVE_CATALOG),
        settings: {
          ...LIVE_CATALOG.settings,
          paymentAccounts: {
            telebirr: { accountName: "Sudeis", phoneNumber: "0951047070" },
            cbe: { accountName: "BirrDrop CBE", accountNumber: "1000482910457" },
            updatedAt: "2026-12-30T05:00:00.000Z"
          }
        }
      };
      await saveDb(updatedSettings);

      const pipe = calls.find((c) => c.isPipeline);
      assert.ok(pipe, "Expected pipeline write for settings-only update");
      const setCat = pipe.body.find((cmd) => cmd[0] === "SET" && cmd[1] === CATALOG_REDIS_KEY);
      assert.ok(setCat, "Expected birrdrop:catalog SET for settings-only update");
      assert.ok(setCat[2].includes("0951047070"), "Expected updated Telebirr phone number in catalog JSON");
      const setCatBak = pipe.body.find((cmd) => cmd[0] === "SET" && cmd[1] === CATALOG_BACKUP_REDIS_KEY);
      assert.ok(setCatBak, "Expected birrdrop:catalog:backup SET");
      const delCmd = pipe.body.find((cmd) => cmd[0] === "DEL");
      assert.ok(delCmd, "Expected atomic cache DEL in pipeline");
    }
  );
});

function createStatefulMockRedis(initialStore = {}) {
  const kv = new Map(Object.entries(initialStore));
  return ({ isPipeline, body }) => {
    const execCmd = (cmd) => {
      const op = String(cmd[0] || "").toUpperCase();
      if (op === "GET") {
        return { result: kv.has(cmd[1]) ? kv.get(cmd[1]) : null };
      }
      if (op === "MGET") {
        return { result: cmd.slice(1).map((k) => (kv.has(k) ? kv.get(k) : null)) };
      }
      if (op === "SET") {
        const key = cmd[1];
        const val = cmd[2];
        const hasNx = cmd.slice(3).some((x) => String(x).toUpperCase() === "NX");
        if (hasNx && kv.has(key)) return { result: null };
        kv.set(key, val);
        return { result: "OK" };
      }
      if (op === "DEL") {
        let deleted = 0;
        for (const k of cmd.slice(1)) {
          if (kv.delete(k)) deleted++;
        }
        return { result: deleted };
      }
      if (op === "SCAN") {
        return { result: ["0", []] };
      }
      if (op === "EVAL") {
        const script = String(cmd[1] || "");
        const numKeys = Number(cmd[2] || 0);
        const keys = cmd.slice(3, 3 + numKeys);
        const argv = cmd.slice(3 + numKeys);
        // Lock release script
        if (script.includes("redis.call('del', KEYS[1])")) {
          if (kv.get(keys[0]) === argv[0]) {
            kv.delete(keys[0]);
            return { result: 1 };
          }
          return { result: 0 };
        }
        // State CAS script (matches STATE_CAS_LUA_SCRIPT semantics exactly: nil -> "0")
        const rawCur = kv.has(keys[2]) ? kv.get(keys[2]) : null;
        const cur = !rawCur ? "0" : String(rawCur);
        const expected = String(argv[0]);
        if (expected !== "*" && cur !== expected) {
          return { result: [0, cur] };
        }
        const nextVer = String((Number(cur) || 0) + 1);
        kv.set(keys[0], argv[1]);
        if (argv[2] === "1") kv.set(keys[1], argv[1]);
        kv.set(keys[2], nextVer);
        return { result: [1, nextVer] };
      }
      return { result: "OK" };
    };

    if (isPipeline) {
      return makeJsonResponse(body.map((cmd) => execCmd(cmd)), 200);
    }
    return makeJsonResponse(execCmd(body), 200);
  };
}

test("Guard #7: Lua CAS treats missing/nil birrdrop:db:v1:ver as '0' on first deploy write and uses POST JSON body", async () => {
  const initialState = structuredClone(LIVE_STATE);
  const initialCatalog = structuredClone(LIVE_CATALOG);
  const store = {
    "birrdrop:db:v1": JSON.stringify(initialState),
    [CATALOG_REDIS_KEY]: JSON.stringify(initialCatalog)
    // Intentionally NO birrdrop:db:v1:ver key (first write after deploy!)
  };
  const handler = createStatefulMockRedis(store);

  await withMockUpstash(handler, async (calls) => {
    const out = await mutateDb((db) => {
      db.orders.unshift({ id: "ORD-FIRST-DEPLOY" });
      return { save: true, count: db.orders.length };
    });
    assert.equal(out.count, 4);

    const evalCalls = calls.filter(
      (c) => !c.isPipeline && Array.isArray(c.body) && c.body[0] === "EVAL" && c.body[1] === STATE_CAS_LUA_SCRIPT
    );
    assert.equal(evalCalls.length, 1, "Expected exactly one atomic CAS EVAL call");
    assert.equal(evalCalls[0].url, "https://mock-upstash.local", "Must use POST JSON body, never URL path segments");
    assert.equal(evalCalls[0].method, "POST");
    assert.equal(evalCalls[0].body[6], "0", "Missing/nil version must be treated as expected version '0'");

    // Subsequent mutateDb must now pass expected version '1' and bump to '2'
    await mutateDb((db) => {
      db.orders.unshift({ id: "ORD-SECOND" });
      return { save: true };
    });
    const secondEval = calls.filter(
      (c) => !c.isPipeline && Array.isArray(c.body) && c.body[0] === "EVAL" && c.body[1] === STATE_CAS_LUA_SCRIPT
    )[1];
    assert.equal(secondEval.body[6], "1", "Second write must pass expected version '1'");
  });
});

test("Guard #8: expired-lock stale write is atomically rejected by Lua CAS and mutateDb retries without losing orders or reverting wallets", async () => {
  const initialState = {
    ...structuredClone(LIVE_STATE),
    users: [{ telegramId: "1048065156", walletBalance: 750 }],
    orders: [{ id: "ORD-EXISTING-1" }]
  };
  const store = {
    "birrdrop:db:v1": JSON.stringify(initialState),
    [CATALOG_REDIS_KEY]: JSON.stringify(LIVE_CATALOG),
    [REDIS_VERSION_KEY]: "10"
  };
  const baseHandler = createStatefulMockRedis(store);
  const upstash = { url: "https://mock-upstash.local", token: "mock-token-only" };

  // Part A: Direct stale write simulating a stalled worker whose 25s lock expired after a new order committed
  let simulatedConcurrentOrderInserted = false;
  await withMockUpstash(
    (req) => {
      // Simulate another worker committing ORD-FA49AB + deducting 500 ETB RIGHT BEFORE our stalled EVAL lands
      if (
        !simulatedConcurrentOrderInserted &&
        !req.isPipeline &&
        Array.isArray(req.body) &&
        req.body[0] === "EVAL" &&
        req.body[1] === STATE_CAS_LUA_SCRIPT
      ) {
        simulatedConcurrentOrderInserted = true;
        baseHandler({
          isPipeline: false,
          body: [
            "EVAL",
            STATE_CAS_LUA_SCRIPT,
            "3",
            "birrdrop:db:v1",
            REDIS_BACKUP_KEY,
            REDIS_VERSION_KEY,
            "10",
            JSON.stringify({
              ...initialState,
              users: [{ telegramId: "1048065156", walletBalance: 250 }],
              orders: [{ id: "ORD-FA49AB" }, { id: "ORD-EXISTING-1" }]
            }),
            "1"
          ]
        });
      }
      return baseHandler(req);
    },
    async () => {
      // Stale writer still holds ver "10" and old balance 750 -> MUST be rejected with DB_WRITE_CONFLICT
      const staleSnapshot = {
        ...structuredClone(initialState),
        ...structuredClone(LIVE_CATALOG)
      };
      await assert.rejects(
        () =>
          writeUpstashDb(upstash, staleSnapshot, {
            allowShrink: true,
            expectedStateVer: "10"
          }),
        (err) => err?.code === "DB_WRITE_CONFLICT"
      );

      // Verify ORD-FA49AB and the 250 ETB balance were NOT overwritten!
      const liveAfter = await loadDb({ bypassCache: true });
      assert.ok(
        liveAfter.orders.some((o) => o.id === "ORD-FA49AB"),
        "ORD-FA49AB must survive a stalled writer's expired-lock attempt"
      );
      assert.equal(
        liveAfter.users.find((u) => u.telegramId === "1048065156").walletBalance,
        250,
        "Wallet deduction must never be reverted by a stale write"
      );
    }
  );

  // Part B: mutateDb() automatically retries on DB_WRITE_CONFLICT and merges cleanly on fresh state
  let injectedOnce = false;
  await withMockUpstash(
    (req) => {
      if (
        !injectedOnce &&
        !req.isPipeline &&
        Array.isArray(req.body) &&
        req.body[0] === "EVAL" &&
        req.body[1] === STATE_CAS_LUA_SCRIPT
      ) {
        injectedOnce = true;
        // Slip in a concurrent order commit right before the first attempt's EVAL
        const curState = JSON.parse(
          baseHandler({ isPipeline: false, body: ["GET", "birrdrop:db:v1"] }).text
            ? "{}"
            : "{}"
        );
        void curState;
        baseHandler({
          isPipeline: false,
          body: [
            "EVAL",
            STATE_CAS_LUA_SCRIPT,
            "3",
            "birrdrop:db:v1",
            REDIS_BACKUP_KEY,
            REDIS_VERSION_KEY,
            "11",
            JSON.stringify({
              ...initialState,
              users: [{ telegramId: "1048065156", walletBalance: 250 }],
              orders: [{ id: "ORD-CONCURRENT-WIN" }, { id: "ORD-FA49AB" }, { id: "ORD-EXISTING-1" }]
            }),
            "1"
          ]
        });
      }
      return baseHandler(req);
    },
    async () => {
      let mutatorRuns = 0;
      await mutateDb((db) => {
        mutatorRuns++;
        db.orders.unshift({ id: "ORD-RETRIED-CLEAN" });
        return { save: true };
      });
      assert.equal(mutatorRuns, 2, "mutateDb must re-run mutator on fresh state after CAS conflict");
      const finalDb = await loadDb({ bypassCache: true });
      const ids = finalDb.orders.map((o) => o.id);
      assert.ok(ids.includes("ORD-CONCURRENT-WIN"), "Concurrent order must be preserved");
      assert.ok(ids.includes("ORD-RETRIED-CLEAN"), "Retried order must be persisted");
      assert.ok(ids.includes("ORD-FA49AB"), "Earlier order must still be preserved");
    }
  );
});

test("Guard #9: mutateCatalog() and stockSync updates NEVER write to birrdrop:db:v1, backup, or version keys", async () => {
  const store = {
    "birrdrop:db:v1": JSON.stringify(LIVE_STATE),
    [CATALOG_REDIS_KEY]: JSON.stringify({
      ...LIVE_CATALOG,
      cheaptoolsConfig: { exchangeRateEtb: 205, markupMode: "percent", markupValue: 25 },
      bulkepinConfig: { exchangeRateEtb: 205, markupMode: "percent", markupValue: 20 }
    }),
    [REDIS_VERSION_KEY]: "7"
  };
  const handler = createStatefulMockRedis(store);

  await withMockUpstash(handler, async (calls) => {
    await mutateCatalog((db) => {
      db.products[0].stock = 42;
      db.settings.stockSync = {
        lastSyncedAt: "2027-01-01T13:00:00.000Z",
        suppliers: { cheaptools: { status: "ok", matched: 1, updated: 1 } },
        warnings: []
      };
      return { save: true };
    });

    const stateCasWrites = calls.filter(
      (c) => !c.isPipeline && Array.isArray(c.body) && c.body[0] === "EVAL" && c.body[1] === STATE_CAS_LUA_SCRIPT
    );
    assert.equal(stateCasWrites.length, 0, "mutateCatalog must NEVER run state CAS EVAL on birrdrop:db:v1");

    const anyStateSet = calls.filter(
      (c) =>
        (c.isPipeline &&
          c.body.some(
            (cmd) =>
              cmd[0] === "SET" &&
              [("birrdrop:db:v1"), REDIS_BACKUP_KEY, REDIS_VERSION_KEY].includes(cmd[1])
          )) ||
        (!c.isPipeline &&
          Array.isArray(c.body) &&
          c.body[0] === "SET" &&
          ["birrdrop:db:v1", REDIS_BACKUP_KEY, REDIS_VERSION_KEY].includes(c.body[1]))
    );
    assert.equal(anyStateSet.length, 0, "mutateCatalog must NEVER SET birrdrop:db:v1, backup, or version");

    const catalogLockUsed = calls.some(
      (c) => !c.isPipeline && Array.isArray(c.body) && c.body[0] === "SET" && c.body[1] === "birrdrop:lock:catalog"
    );
    assert.ok(catalogLockUsed, "mutateCatalog must use dedicated birrdrop:lock:catalog mutex");

    const dbLockUsed = calls.some(
      (c) => !c.isPipeline && Array.isArray(c.body) && c.body[0] === "SET" && c.body[1] === "birrdrop:lock:db"
    );
    assert.equal(dbLockUsed, false, "mutateCatalog must NOT contend on birrdrop:lock:db");

    const pipe = calls.find((c) => c.isPipeline);
    assert.ok(pipe, "Expected catalog pipeline write");
    const catSet = pipe.body.find((cmd) => cmd[0] === "SET" && cmd[1] === CATALOG_REDIS_KEY);
    assert.ok(catSet, "Expected birrdrop:catalog SET");
    const savedCat = JSON.parse(catSet[2]);
    assert.equal(savedCat.products[0].stock, 42);
    assert.equal(savedCat.settings.stockSync.lastSyncedAt, "2027-01-01T13:00:00.000Z");
  });

  // Also verify mutateDb() skips writing birrdrop:db:v1 when a mutator only changes catalog fields
  await withMockUpstash(handler, async (calls) => {
    await mutateDb((db) => {
      db.products[0].stock = 99;
      return { save: true };
    });
    const stateCasWrites = calls.filter(
      (c) => !c.isPipeline && Array.isArray(c.body) && c.body[0] === "EVAL" && c.body[1] === STATE_CAS_LUA_SCRIPT
    );
    assert.equal(stateCasWrites.length, 0, "Catalog-only mutateDb must skip birrdrop:db:v1 write completely");
  });
});
