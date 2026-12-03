// Collezione MongoDB minimale in memoria (solo le operazioni usate dal server), per i test.
function match(doc, filter) {
  return Object.entries(filter).every(([k, v]) => {
    if (v && typeof v === 'object') {
      if ('$gt' in v) return doc[k] > v.$gt;
      if ('$lt' in v) return doc[k] < v.$lt;
    }
    return doc[k] === v;
  });
}
class FakeCollection {
  constructor() { this.docs = []; }
  async createIndex() {}
  find(filter, { projection = {} } = {}) {
    const res = this.docs.filter((d) => match(d, filter)).map((d) => {
      const c = { ...d };
      for (const [k, v] of Object.entries(projection)) if (v === 0) delete c[k];
      return c;
    });
    return { toArray: async () => res };
  }
  async updateOne(filter, { $set }) {
    const d = this.docs.find((x) => match(x, filter));
    if (!d) return { matchedCount: 0 };
    Object.assign(d, $set);
    return { matchedCount: 1 };
  }
  async insertOne(doc) {
    if (this.docs.some((d) => d.id === doc.id)) { const e = new Error('dup'); e.code = 11000; throw e; }
    this.docs.push({ ...doc });
  }
}
module.exports = { FakeCollection };
