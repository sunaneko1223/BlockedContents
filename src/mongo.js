import { MongoClient } from 'mongodb';

// ほかのアプリと同じDBを使っても混ざらない名前にする
const COLLECTION = 'blocked_contents_links';

export async function openMongo(connectionString) {
  const client = new MongoClient(connectionString, {
    maxPoolSize: 5,
    serverSelectionTimeoutMS: 10_000,
    // DBが無反応になったとき、訪問者を待たせ続けない(自動で1回再試行されるので、合計は10〜15秒)
    socketTimeoutMS: 5_000,
    waitQueueTimeoutMS: 10_000,
  });
  try {
    await client.connect();
    await client.db().command({ ping: 1 });
  } catch (error) {
    await client.close();
    throw error;
  }
  const links = client.db().collection(COLLECTION);
  const set = (id, fields) => links.updateOne({ _id: id }, { $set: fields });
  const increment = (id, field) => links.updateOne({ _id: id }, { $inc: { [field]: 1 } });

  return {
    close: () => client.close(),
    async get(id) {
      const doc = await links.findOne({ _id: id });
      return doc && { id: doc._id, manageHash: doc.manageHash, data: doc.data, active: doc.active, views: doc.views, unlocks: doc.unlocks };
    },
    create: (id, manageHash, data) =>
      links.insertOne({ _id: id, manageHash, data, active: true, views: 0, unlocks: 0, createdAt: new Date() }),
    update: (id, data) => set(id, { data }),
    setActive: (id, active) => set(id, { active }),
    remove: (id) => links.deleteOne({ _id: id }),
    countView: (id) => increment(id, 'views'),
    countUnlock: (id) => increment(id, 'unlocks'),
  };
}
