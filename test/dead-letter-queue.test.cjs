const test = require("node:test");
const assert = require("node:assert/strict");
const {
  enqueueDeadLetterJob,
  listDeadLetterJobs,
  replayDeadLetterJob,
} = require("../lib/dead-letter-queue");

function createMemoryCol() {
  const map = new Map();
  return {
    async findOne(filter) {
      if (filter._id) return map.get(filter._id) ? { ...map.get(filter._id) } : null;
      return null;
    },
    find(filter = {}) {
      const rows = [...map.values()].filter((row) =>
        filter.status ? row.status === filter.status : true,
      );
      return {
        sort() { return this; },
        limit(n) {
          rows.splice(n);
          return this;
        },
        async toArray() { return rows.map((r) => ({ ...r })); },
      };
    },
    async updateOne(filter, update, options = {}) {
      const key = String(filter._id);
      const existing = map.get(key);
      if (!existing && !options.upsert) {
        return { matchedCount: 0, modifiedCount: 0 };
      }
      const next = {
        ...(existing || {}),
        ...(update.$setOnInsert && !existing ? update.$setOnInsert : {}),
        ...(update.$set || {}),
      };
      if (update.$inc) {
        for (const [k, v] of Object.entries(update.$inc)) {
          next[k] = Number(next[k] || 0) + Number(v);
        }
      }
      map.set(key, next);
      return { matchedCount: existing ? 1 : 0, modifiedCount: 1 };
    },
    _map: map,
  };
}

test("failed queue jobs land in readable dead-letter queue and can be replayed cleanly", async () => {
  const dlqCol = createMemoryCol();
  const waJobsCol = createMemoryCol();
  waJobsCol._map.set("job_99", {
    _id: "job_99",
    userId: "u1",
    leadId: "l1",
    status: "failed",
    attemptCount: 5,
    error: "Temporary browser disconnect",
  });

  const dlqId = await enqueueDeadLetterJob({
    dlqCol,
    sourceQueue: "whatsapp_send_jobs",
    sourceJobId: "job_99",
    userId: "u1",
    payload: { leadId: "l1" },
    errorMessage: "Temporary browser disconnect",
    attemptCount: 5,
  });
  assert.equal(dlqId, "whatsapp_send_jobs:job_99");

  const list = await listDeadLetterJobs({ dlqCol, status: "dead_letter" });
  assert.equal(list.length, 1);
  assert.equal(list[0].sourceJobId, "job_99");

  const replayed = await replayDeadLetterJob({
    dlqId,
    dlqCol,
    getQueueCol: async () => waJobsCol,
  });
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.matchedSourceJob, true);

  const sourceAfter = waJobsCol._map.get("job_99");
  assert.equal(sourceAfter.status, "queued");
  assert.equal(sourceAfter.attemptCount, 0);
  assert.equal(sourceAfter.error, null);

  const dlqAfter = dlqCol._map.get(dlqId);
  assert.equal(dlqAfter.status, "replayed");
  assert.equal(dlqAfter.replayCount, 1);
});
