import mongoose from "mongoose";
import { loadEnv } from "./loadEnv.mjs";

loadEnv();

await mongoose.connect(process.env.MONGODB_URI);
const db = mongoose.connection.db;

const cols = await db.listCollections().toArray();
console.log("collections:", cols.map((c) => c.name).join(", "));

const rows = await db.collection("campsettings").find({}).toArray();
rows.forEach((s) => {
  console.log(
    [
      s.ownerKey,
      `isRunning=${s.isRunning}`,
      `monitored=${(s.monitored || []).length}`,
      `autoPaused=${(s.autoPaused || []).length}`,
      `lastRunAt=${s.lastRunAt ? new Date(s.lastRunAt).toISOString() : "null"}`,
      `metaReads=${JSON.stringify(s.metaReads || {})}`,
    ].join(" | ")
  );
});

await mongoose.disconnect();
