import { connectDatabase, mongoose } from "../config/database.js";
import { DocumentModel } from "../models/documents/document.js";
import { GridFSStorage, LocalFileStorage } from "../services/documents/storage.js";

await connectDatabase();
if (mongoose.connection.readyState !== 1) throw new Error("Atlas connection required for original-file migration.");
const local = new LocalFileStorage();
const grid = new GridFSStorage();
let migrated = 0;
let missing = 0;
for await (const doc of DocumentModel.find().select("+storageKey extension").cursor()) {
  if (!doc.storageKey) continue;
  try {
    await grid.get(doc.storageKey);
    continue;
  } catch { /* Existing original may still be local. */ }
  let data: Buffer;
  try { data = await local.get(doc.storageKey); }
  catch { missing++; continue; }
  const key = await grid.put(data, doc.extension);
  const result = await DocumentModel.updateOne({ _id: doc._id, storageKey: doc.storageKey }, { $set: { storageKey: key } });
  if (result.modifiedCount) migrated++;
  else await grid.delete(key);
}
await mongoose.disconnect();
console.log(JSON.stringify({ migrated, missing }));
