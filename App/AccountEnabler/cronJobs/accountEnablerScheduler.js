import { connectToMongoDB } from "../../../config/connection.js";

export async function runAccountEnablerProcess() {
  try {
    const db = await connectToMongoDB();
    const col = db.collection(process.env.ACCOUNT_ENABLER);

    const now = new Date();

    const expired = await col.find({
      isActive: true,
      expiresAt: { $exists: true, $lte: now }
    }).toArray();

    if (expired.length > 0) {
      await col.updateMany(
        { _id: { $in: expired.map(r => r._id) } },
        {
          $set: {
            isActive: false,
            expiredAt: now
          }
        }
      );
    }

    console.log(`[AccountEnabler] Disabled ${expired.length} expired enablers at ${now.toISOString()}`);

  } catch (err) {
    console.error("[AccountEnabler Error]", err);
  }
}
