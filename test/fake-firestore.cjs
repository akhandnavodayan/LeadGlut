"use strict";

function copy(value) {
  return value === undefined ? undefined : structuredClone(value);
}

class DocumentSnapshot {
  constructor(ref, data) {
    this.ref = ref;
    this.id = ref.id;
    this.exists = data !== undefined;
    this._data = copy(data);
  }

  data() {
    return copy(this._data);
  }

  get(field) {
    return this._data?.[field];
  }
}

class QuerySnapshot {
  constructor(docs) {
    this.docs = docs;
    this.empty = docs.length === 0;
    this.size = docs.length;
  }
}

class DocumentReference {
  constructor(db, path) {
    this.db = db;
    this.path = path;
    this.id = path.split("/").at(-1);
  }

  collection(name) {
    return new CollectionReference(this.db, `${this.path}/${name}`);
  }

  async get() {
    return new DocumentSnapshot(this, this.db.records.get(this.path));
  }

  async set(data, options = {}) {
    const current = this.db.records.get(this.path);
    this.db.records.set(this.path, options.merge ? { ...copy(current || {}), ...copy(data) } : copy(data));
  }

  async update(data) {
    const current = this.db.records.get(this.path);
    if (!current) throw new Error("Document does not exist.");
    this.db.records.set(this.path, { ...copy(current), ...copy(data) });
  }
}

class Query {
  constructor(collection, filters = [], ordering = null, max = Infinity) {
    this.collection = collection;
    this.filters = filters;
    this.ordering = ordering;
    this.max = max;
  }

  where(field, operator, value) {
    return new Query(this.collection, [...this.filters, { field, operator, value }], this.ordering, this.max);
  }

  orderBy(field, direction = "asc") {
    return new Query(this.collection, this.filters, { field, direction }, this.max);
  }

  limit(max) {
    return new Query(this.collection, this.filters, this.ordering, max);
  }

  async get() {
    let docs = [...this.collection.db.records.entries()]
      .filter(([path]) => path.startsWith(`${this.collection.path}/`) && path.slice(this.collection.path.length + 1).indexOf("/") === -1)
      .map(([path, data]) => new DocumentSnapshot(new DocumentReference(this.collection.db, path), data));
    docs = docs.filter((snapshot) => this.filters.every(({ field, operator, value }) => {
      const current = snapshot.get(field);
      if (operator === "==") return current === value;
      if (operator === "in") return value.includes(current);
      if (operator === "<=") return current <= value;
      return false;
    }));
    if (this.ordering) {
      const { field, direction } = this.ordering;
      docs.sort((left, right) => {
        const a = left.get(field)?.getTime?.() ?? left.get(field) ?? 0;
        const b = right.get(field)?.getTime?.() ?? right.get(field) ?? 0;
        return (a < b ? -1 : a > b ? 1 : 0) * (direction === "desc" ? -1 : 1);
      });
    }
    return new QuerySnapshot(docs.slice(0, this.max));
  }
}

class CollectionReference extends Query {
  constructor(db, path) {
    super({ db, path });
    this.db = db;
    this.path = path;
  }

  doc(id) {
    return new DocumentReference(this.db, `${this.path}/${id}`);
  }
}

class Transaction {
  constructor(db) {
    this.db = db;
    this.writes = [];
  }

  async get(reference) {
    return reference instanceof Query ? reference.get() : reference.get();
  }

  set(reference, data, options = {}) {
    this.writes.push({ type: "set", reference, data: copy(data), options });
  }

  create(reference, data) {
    this.writes.push({ type: "create", reference, data: copy(data) });
  }

  update(reference, data) {
    this.writes.push({ type: "update", reference, data: copy(data) });
  }

  commit() {
    for (const write of this.writes) {
      const current = this.db.records.get(write.reference.path);
      if (write.type === "create" && current) throw new Error("Document already exists.");
      if (write.type === "update" && !current) throw new Error("Document does not exist.");
      const next = write.type === "set" && !write.options.merge
        ? copy(write.data)
        : { ...copy(current || {}), ...copy(write.data) };
      this.db.records.set(write.reference.path, next);
    }
  }
}

class FakeFirestore {
  constructor() {
    this.records = new Map();
    this.tail = Promise.resolve();
  }

  collection(name) {
    return new CollectionReference(this, name);
  }

  seed(path, data) {
    this.records.set(path, copy(data));
  }

  read(path) {
    return copy(this.records.get(path));
  }

  runTransaction(callback) {
    const current = this.tail.then(async () => {
      const transaction = new Transaction(this);
      const result = await callback(transaction);
      transaction.commit();
      return result;
    });
    this.tail = current.catch(() => undefined);
    return current;
  }
}

module.exports = { FakeFirestore };
