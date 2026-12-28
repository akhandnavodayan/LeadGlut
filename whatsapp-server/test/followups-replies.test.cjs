"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  isUserOutreachBlockedNow,
  loadBlockedOutreachUserIds,
  recordIncomingWhatsAppReply,
} = require("../followups-service");

function makeFakeMongo(initialCollections = {}) {
  const store = new Map();
  for (const [name, docs] of Object.entries(initialCollections)) {
    store.set(name, docs.map((doc) => ({ ...doc })));
  }
  const getArr = (name) => {
    if (!store.has(name)) store.set(name, []);
    return store.get(name);
  };
  const matches = (doc, query = {}) =>
    Object.entries(query).every(([key, val]) => {
      if (val && typeof val === "object" && "$exists" in val) {
        return val.$exists ? doc[key] !== undefined : doc[key] === undefined;
      }
      if (val && typeof val === "object" && "$in" in val) {
        return val.$in.includes(doc[key]);
      }
      if (key === "$or" && Array.isArray(val)) {
        return val.some((sub) => matches(doc, sub));
      }
      return doc[key] === val;
    });

  return {
    _store: store,
    collection(name) {
      const arr = getArr(name);
      return {
        async findOne(query) {
          return arr.find((d) => matches(d, query)) || null;
        },
        find(query = {}) {
          const filtered = arr.filter((d) => matches(d, query));
          return {
            project() {
              return this;
            },
            limit(n) {
              return {
                async toArray() {
                  return filtered.slice(0, n);
                },
              };
            },
            async toArray() {
              return filtered;
            },
          };
        },
        async insertOne(doc) {
          arr.push({ ...doc });
        },
        async updateOne(filter, update, opts = {}) {
          const found = arr.find((d) => matches(d, filter));
          if (found) {
            if (update.$set) Object.assign(found, update.$set);
          } else if (opts.upsert) {
            arr.push({ ...filter, ...(update.$setOnInsert || {}), ...(update.$set || {}) });
          }
        },
        async updateMany(filter, update) {
          for (const d of arr) {
            if (matches(d, filter) && update.$set) {
              Object.assign(d, update.$set);
            }
          }
        },
      };
    },
  };
}

test("recordIncomingWhatsAppReply matches phone tail, upgrades stage safely, and stops active sequences", async () => {
  const mongoDb = makeFakeMongo({
    saved_leads: [
      { _id: "u1:lead_1", userId: "u1", leadId: "lead_1", id: "lead_1", name: "Star Medicos", phone: "+919876543210", crmStage: "contacted" },
      { _id: "u1:lead_2", userId: "u1", leadId: "lead_2", id: "lead_2", name: "Won Lead", phone: "+919111111111", crmStage: "won" },
    ],
    outreach_sequences: [
      { _id: "u1:lead_1", userId: "u1", leadId: "lead_1", status: "active" },
    ],
  });

  // Ignores group messages
  const groupRes = await recordIncomingWhatsAppReply(mongoDb, null, "u1", {
    from: "123456@g.us",
    fromMe: false,
    body: "Group chat",
  });
  assert.equal(groupRes.matchedCount, 0);

  // Matches direct incoming reply
  const res = await recordIncomingWhatsAppReply(mongoDb, null, "u1", {
    from: "919876543210@c.us",
    fromMe: false,
    body: "Yes, send demo link on WhatsApp",
  });
  assert.equal(res.matchedCount, 1);

  const savedLead = mongoDb._store.get("saved_leads")[0];
  assert.equal(savedLead.whatsappReplied, true);
  assert.equal(savedLead.unreadReply, true);
  assert.equal(savedLead.crmStage, "replied");
  assert.match(savedLead.lastReplyText, /send demo link/);

  const seq = mongoDb._store.get("outreach_sequences")[0];
  assert.equal(seq.status, "replied_stopped");

  // Does not overwrite "won" stage if won lead replies
  await recordIncomingWhatsAppReply(mongoDb, null, "u1", {
    from: "919111111111@c.us",
    fromMe: false,
    body: "Thanks!",
  });
  const wonLead = mongoDb._store.get("saved_leads")[1];
  assert.equal(wonLead.crmStage, "won");
  assert.equal(wonLead.whatsappReplied, true);
});

test("isUserOutreachBlockedNow and loadBlockedOutreachUserIds enforce pause & IST window", async () => {
  const mongoDb = makeFakeMongo({
    user_outreach_automation: [
      { _id: "u_paused", uid: "u_paused", pauseAllOutreach: true },
      { _id: "u_window", uid: "u_window", respectSendWindow: true, sendWindowStartHour: 9, sendWindowEndHour: 18 },
      { _id: "u_open", uid: "u_open", pauseAllOutreach: false, respectSendWindow: false },
    ],
  });

  // 16:00 UTC = 21:30 IST (outside 9..18 window)
  const nightUtc = new Date("2026-12-28T16:00:00.000Z");
  const pausedState = await isUserOutreachBlockedNow(mongoDb, "u_paused", nightUtc);
  assert.equal(pausedState.blocked, true);
  assert.equal(pausedState.reason, "paused");

  const blockedSet = await loadBlockedOutreachUserIds(mongoDb, nightUtc);
  assert.equal(blockedSet.has("u_paused"), true);
  assert.equal(blockedSet.has("u_window"), true);
  assert.equal(blockedSet.has("u_open"), false);
});
