// Collezione MongoDB minimale in memoria (solo le operazioni usate dal server), per i test.
function match(doc, filter) {
  return Object.entries(filter).every(([k, v]) => {
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('$gt' in v) return doc[k] > v.$gt;
      if ('$lt' in v) return doc[k] < v.$lt;
      if ('$ne' in v) return doc[k] !== v.$ne;
    }
    return doc[k] === v;
  });
}
class FakeCollection {
  constructor(unique = ['id']) { this.docs = []; this.unique = unique; }
  async createIndex() {}
  async dropIndex() {}
  find(filter, { projection = {} } = {}) {
    const res = this.docs.filter((d) => match(d, filter)).map((d) => {
      const c = { ...d };
      for (const [k, v] of Object.entries(projection)) if (v === 0) delete c[k];
      return c;
    });
    return { toArray: async () => res };
  }
  async findOne(filter) { const d = this.docs.find((x) => match(x, filter)); return d ? { ...d } : null; }
  async updateOne(filter, { $set }) {
    const d = this.docs.find((x) => match(x, filter));
    if (!d) return { matchedCount: 0 };
    Object.assign(d, $set);
    return { matchedCount: 1 };
  }
  async insertOne(doc) {
    if (this.docs.some((d) => this.unique.every((k) => d[k] === doc[k]))) { const e = new Error('dup'); e.code = 11000; throw e; }
    this.docs.push({ ...doc });
  }
  async deleteOne(filter) { const i = this.docs.findIndex((x) => match(x, filter)); if (i >= 0) this.docs.splice(i, 1); }
  async deleteMany(filter) { this.docs = this.docs.filter((x) => !match(x, filter)); }
}
const fakeCollections = () => ({
  songs: new FakeCollection(['userId', 'id']),
  libraries: new FakeCollection(['userId', 'id']),
  users: new FakeCollection(['email']),
  sessions: new FakeCollection(['tokenHash']),
});
module.exports = { FakeCollection, fakeCollections };
