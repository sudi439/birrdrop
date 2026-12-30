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
  invalidateDbCache,
  loadDb,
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
    const isWrite = isPipeline || (Array.isArray(body) && ["SET", "DEL", "HSET"].includes(body[0]));
    calls.push({ url: String(url), body, isPipeline, isWrite });
    return handler({ url: String(url), body, isPipeline, isWrite });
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
        { result: [JSON.stringify(LIVE_STATE), JSON.stringify(LIVE_CATALOG)] },
        200
      );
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
    const pipe = calls.find((c) => c.isPipeline);
    assert.ok(pipe, "Expected pipeline write when allowShrink: true");
  });
});

test("Guard #4: valid non-empty writes save both rolling backup keys (birrdrop:db:v1:backup & birrdrop:catalog:backup)", async () => {
  await withMockUpstash(
    ({ isPipeline, body }) => {
      if (!isPipeline && Array.isArray(body) && body[0] === "MGET") {
        return makeJsonResponse(
          { result: [JSON.stringify(LIVE_STATE), JSON.stringify(LIVE_CATALOG)] },
          200
        );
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

      const pipe = calls.find((c) => c.isPipeline);
      assert.ok(pipe, "Expected pipeline write");
      const setKeys = pipe.body.filter((cmd) => cmd[0] === "SET").map((cmd) => cmd[1]);
      assert.ok(setKeys.includes("birrdrop:db:v1"), "Expected birrdrop:db:v1 SET");
      assert.ok(setKeys.includes(REDIS_BACKUP_KEY), "Expected birrdrop:db:v1:backup SET");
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
          { result: [JSON.stringify(LIVE_STATE), JSON.stringify(LIVE_CATALOG)] },
          200
        );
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
          { result: [JSON.stringify(LIVE_STATE), JSON.stringify(LIVE_CATALOG)] },
          200
        );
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
            telebirr: { accountName: "BirrDrop Live", phoneNumber: "0940534865" },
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
      assert.ok(setCat[2].includes("0940534865"), "Expected updated Telebirr phone number in catalog JSON");
      const setCatBak = pipe.body.find((cmd) => cmd[0] === "SET" && cmd[1] === CATALOG_BACKUP_REDIS_KEY);
      assert.ok(setCatBak, "Expected birrdrop:catalog:backup SET");
      const delCmd = pipe.body.find((cmd) => cmd[0] === "DEL");
      assert.ok(delCmd, "Expected atomic cache DEL in pipeline");
    }
  );
});
