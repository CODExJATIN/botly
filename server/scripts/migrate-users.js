import mongoose from "mongoose";
import { User } from "../dist/modules/auth/repository.js";
import { hashPassword } from "../dist/modules/auth/service.js";
import {connect as connectDB} from "../dist/config/database.js";

await connectDB();
try {
  const users = User.collection;
  const existing = await users.find({}, { projection: { email: 1 } }).toArray();
  const seen = new Set();
  for (const record of existing) {
    const email = record.email?.trim().toLowerCase();
    if (!email || seen.has(email))
      throw Error(
        "Resolve missing or duplicate email addresses before migration",
      );
    seen.add(email);
  }
  if (process.argv[2]) {
    const email = process.argv[2].trim().toLowerCase();
    if (process.stdin.isTTY)
      throw Error("Supply the verified user's password on stdin");
    let password = "";
    for await (const chunk of process.stdin) password += chunk;
    password = password.replace(/\r?\n$/, "");
    if (password.length < 12 || password.length > 128)
      throw Error("Password must be 12–128 characters");
    const result = await users.updateOne(
      { email, googleId: { $exists: false }, passwordHash: { $exists: false } },
      {
        $set: { passwordHash: await hashPassword(password), sessionVersion: 0 },
      },
    );
    if (!result.modifiedCount) throw Error("No unclaimed user found");
  } else {
    for (const { _id, email } of existing) {
      if (email !== email.trim().toLowerCase())
        await users.updateOne(
          { _id, email },
          { $set: { email: email.trim().toLowerCase() } },
        );
    }
    const oldIndex = (await users.indexes()).find(
      (i) => i.unique && Object.keys(i.key).length === 1 && i.key.clerkid === 1,
    );
    if (oldIndex) await users.dropIndex(oldIndex.name);
    await User.createIndexes();
  }
} finally {
  await mongoose.disconnect();
}
